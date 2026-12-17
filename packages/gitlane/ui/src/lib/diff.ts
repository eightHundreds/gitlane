import { UNCOMMITTED } from '@gitlane/constants';
import type { FileChange } from '@gitlane/types';
import { api } from './api';
import { abbrev } from './format';
import { t } from './i18n.svelte';
import { clearError, showError } from './overlays.svelte';
import { defineMonacoThemes, monacoThemeName } from './theme';

const els = {
	get diffOverlay() {
		return document.getElementById('diffOverlay') as HTMLElement;
	},
	get diffDrawer() {
		return document.getElementById('diffDrawer') as HTMLElement;
	},
	get diffFull() {
		return document.getElementById('diffFull') as HTMLButtonElement;
	},
	get diffClose() {
		return document.getElementById('diffClose') as HTMLButtonElement;
	},
	get diffLayout() {
		return document.getElementById('diffLayout') as HTMLButtonElement;
	},
	get diffBackdrop() {
		return document.getElementById('diffBackdrop') as HTMLElement;
	},
	get diffTitle() {
		return document.getElementById('diffTitle') as HTMLElement;
	},
	get monacoHost() {
		return document.getElementById('monacoHost') as HTMLElement;
	}
};

const editorState: { diffEditor: { dispose: () => void; layout: () => void; setModel?: (m: unknown) => void; updateOptions?: (options: Record<string, unknown>) => void } | null; models: { dispose: () => void }[] } = {
	diffEditor: null,
	models: []
};

const MODE = { closed: 'closed', sheet: 'sheet', fullscreen: 'fullscreen' };
const DIFF_LAYOUT_KEY = 'gitlane-diff-layout';

function readSplitView(): boolean {
	try {
		return localStorage.getItem(DIFF_LAYOUT_KEY) !== 'inline';
	} catch {
		return true;
	}
}

let splitView = readSplitView();
let diffActive = false;

function langFromPath(filePath: string) {
	const ext = (filePath.split('.').pop() || '').toLowerCase();
	const map = {
		js: 'javascript',
		mjs: 'javascript',
		cjs: 'javascript',
		ts: 'typescript',
		tsx: 'typescript',
		jsx: 'javascript',
		json: 'json',
		md: 'markdown',
		css: 'css',
		html: 'html',
		htm: 'html',
		py: 'python',
		rb: 'ruby',
		go: 'go',
		rs: 'rust',
		java: 'java',
		kt: 'kotlin',
		c: 'c',
		h: 'c',
		cpp: 'cpp',
		cc: 'cpp',
		sh: 'shell',
		yml: 'yaml',
		yaml: 'yaml',
		xml: 'xml',
		sql: 'sql'
	};
	return map[ext] || 'plaintext';
}

async function loadMonaco() {
	if (!window.monaco && window.__monacoLoader) {
		await window.__monacoLoader;
	}
	const monaco = window.monaco;
	if (!monaco) {
		throw new Error(window.__monacoCdnError || 'Monaco loader is missing');
	}
	defineMonacoThemes(monaco);
	monaco.editor.setTheme(monacoThemeName());
	return monaco;
}

function disposeEditors() {
	if (editorState.diffEditor) {
		editorState.diffEditor.dispose();
		editorState.diffEditor = null;
	}
	for (const m of editorState.models) m.dispose();
	editorState.models = [];
	els.monacoHost?.replaceChildren();
}

function layoutDiffEditor() {
	editorState.diffEditor?.layout?.();
}

function reducedMotion() {
	return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

let mode = MODE.closed;
let closing = null;
let loadSeq = 0;

function syncFullButton() {
	const full = mode === MODE.fullscreen;
	if (!els.diffFull) return;
	const label = full ? t('diff.exitFullScreen') : t('diff.fullScreen');
	els.diffFull.textContent = label;
	els.diffFull.title = label;
	els.diffFull.setAttribute('aria-pressed', full ? 'true' : 'false');
}

function syncDiffLayoutButton() {
	const button = els.diffLayout;
	if (!button) return;
	button.hidden = !diffActive;
	button.setAttribute('aria-pressed', splitView ? 'true' : 'false');
	button.title = t('diff.splitViewTitle');
}

function applyDiffLayout() {
	editorState.diffEditor?.updateOptions?.({
		renderSideBySide: splitView,
		useInlineViewWhenSpaceIsLimited: false
	});
	syncDiffLayoutButton();
	requestAnimationFrame(layoutDiffEditor);
}

function cancelClosing() {
	if (!closing) return;
	els.diffDrawer?.removeEventListener('transitionend', closing.onEnd);
	clearTimeout(closing.timer);
	closing = null;
}

function finishClose() {
	if (mode !== MODE.closed) return;
	cancelClosing();
	els.diffOverlay.classList.remove('fullscreen');
	els.diffOverlay.hidden = true;
	diffActive = false;
	syncFullButton();
	syncDiffLayoutButton();
	disposeEditors();
}

function applyMode(next) {
	const overlay = els.diffOverlay;
	const drawer = els.diffDrawer;
	const prev = mode;

	if (next === MODE.closed) {
		if (prev === MODE.closed) {
			if (overlay.hidden) disposeEditors();
			return;
		}
		mode = MODE.closed;
		overlay.classList.remove('open');
		syncFullButton();
		if (reducedMotion()) {
			finishClose();
			return;
		}
		const onEnd = (ev) => {
			if (ev.target !== drawer || ev.propertyName !== 'transform') return;
			finishClose();
		};
		drawer.addEventListener('transitionend', onEnd);
		closing = {
			onEnd,
			timer: window.setTimeout(finishClose, 400)
		};
		return;
	}

	cancelClosing();
	mode = next;
	overlay.hidden = false;
	overlay.classList.toggle('fullscreen', next === MODE.fullscreen);
	if (prev === MODE.closed) {
		overlay.classList.remove('open');
		void overlay.offsetWidth;
	}
	overlay.classList.add('open');
	syncFullButton();
	requestAnimationFrame(layoutDiffEditor);
	if (prev !== next && (prev === MODE.fullscreen || next === MODE.fullscreen) && !reducedMotion()) {
		const onEnd = (ev) => {
			if (ev.target !== drawer || ev.propertyName !== 'height') return;
			drawer.removeEventListener('transitionend', onEnd);
			layoutDiffEditor();
		};
		drawer.addEventListener('transitionend', onEnd);
	}
}

function showDrawer() {
	if (mode === MODE.sheet || mode === MODE.fullscreen) {
		requestAnimationFrame(layoutDiffEditor);
		return;
	}
	applyMode(MODE.sheet);
}

let titleFn: (() => string) | null = null;

function presentInDrawer(title: () => string, mount) {
	titleFn = title;
	els.diffTitle.textContent = title();
	disposeEditors();
	showDrawer();
	mount();
}

export function closeDiff() {
	applyMode(MODE.closed);
}

/** Re-render chrome text after a locale change. */
export function refreshDiffLabels() {
	syncFullButton();
	syncDiffLayoutButton();
	if (titleFn && els.diffTitle) els.diffTitle.textContent = titleFn();
}

export function isDiffDrawerOpen() {
	return mode === MODE.sheet || mode === MODE.fullscreen;
}

export function handleDiffEscape(ev) {
	if (ev.key !== 'Escape') return false;
	if (mode === MODE.fullscreen) {
		ev.preventDefault();
		applyMode(MODE.sheet);
		return true;
	}
	if (mode === MODE.sheet) {
		ev.preventDefault();
		applyMode(MODE.closed);
		return true;
	}
	if (els.diffOverlay && !els.diffOverlay.hidden) {
		ev.preventDefault();
		return true;
	}
	return false;
}

export function bindDiffOverlay() {
	if (els.diffOverlay) els.diffOverlay.hidden = true;
	els.diffClose.addEventListener('click', closeDiff);
	els.diffLayout?.addEventListener('click', () => {
		if (!diffActive) return;
		splitView = !splitView;
		try {
			localStorage.setItem(DIFF_LAYOUT_KEY, splitView ? 'split' : 'inline');
		} catch {
			/* private mode */
		}
		applyDiffLayout();
	});
	syncFullButton();
	syncDiffLayoutButton();
	els.diffFull.addEventListener('click', () => {
		if (mode === MODE.fullscreen) applyMode(MODE.sheet);
		else if (mode === MODE.sheet) applyMode(MODE.fullscreen);
	});
	els.diffBackdrop.addEventListener('click', closeDiff);
}

export async function openDiff(file: FileChange, fromHash: string | null, toHash: string | null) {
	const seq = ++loadSeq;
	const params = new URLSearchParams({
		from: fromHash || '',
		to: toHash || '',
		path: file.newFilePath,
		oldPath: file.oldFilePath || file.newFilePath,
		status: file.type
	});
	try {
		const data = await api(`/api/diff?${params.toString()}`);
		if (seq !== loadSeq) return;
		clearError();
		const monaco = await loadMonaco();
		if (seq !== loadSeq) return;
		const fromLabel = abbrev(fromHash) || '∅';
		presentInDrawer(
			() => `${file.type}  ${file.newFilePath}   ${fromLabel} → ${toHash === UNCOMMITTED ? t('cdv.workingTree') : abbrev(toHash)}`,
			() => {
				diffActive = true;
				syncDiffLayoutButton();
				const lang = langFromPath(file.newFilePath);
				const original = monaco.editor.createModel(data.left.content, lang);
				const modified = monaco.editor.createModel(data.right.content, lang);
				editorState.models = [original, modified];
				editorState.diffEditor = monaco.editor.createDiffEditor(els.monacoHost, {
					theme: monacoThemeName(),
					readOnly: true,
					automaticLayout: true,
					renderSideBySide: splitView,
					useInlineViewWhenSpaceIsLimited: false,
					hideUnchangedRegions: {
						enabled: true,
						contextLineCount: 3,
						minimumLineCount: 3,
						revealLineCount: 20
					},
					originalEditable: false,
					minimap: { enabled: false },
					ignoreTrimWhitespace: false,
					renderIndicators: true
				});
				editorState.diffEditor.setModel({ original, modified });
				editorState.diffEditor.layout();
			}
		);
	} catch (err) {
		if (seq !== loadSeq) return;
		showError(err.message);
	}
}

export async function openFileAtRevision(file: FileChange, rev: string | null) {
	const seq = ++loadSeq;
	try {
		const data = await api(
			`/api/file?rev=${encodeURIComponent(rev || '')}&path=${encodeURIComponent(file.newFilePath)}`
		);
		if (seq !== loadSeq) return;
		clearError();
		const monaco = await loadMonaco();
		if (seq !== loadSeq) return;
		presentInDrawer(
			() => `${file.newFilePath} @ ${rev === UNCOMMITTED ? t('cdv.workingTree') : abbrev(rev)}`,
			() => {
				diffActive = false;
				syncDiffLayoutButton();
				const model = monaco.editor.createModel(data.content, langFromPath(file.newFilePath));
				editorState.models = [model];
				const editor = monaco.editor.create(els.monacoHost, {
					model,
					theme: monacoThemeName(),
					readOnly: true,
					automaticLayout: true,
					minimap: { enabled: false }
				});
				editorState.diffEditor = editor;
				editor.layout();
			}
		);
	} catch (err) {
		if (seq !== loadSeq) return;
		showError(err.message);
	}
}
