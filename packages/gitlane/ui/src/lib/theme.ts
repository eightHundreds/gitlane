import { embedMode, queryTheme } from './embed';

const STORAGE_KEY = 'gitlane-theme';

/**
 * `?theme=` overrides the saved/system theme for the initial paint (Alma passes
 * the app theme this way). Any explicit toggle clears it so the user's choice
 * wins from then on.
 */
let queryOverride = queryTheme();

type MonacoThemeDefinition = {
	base: 'vs' | 'vs-dark';
	inherit: true;
	rules: [];
	colors: Record<string, string>;
};

function probeColor(property: 'color' | 'backgroundColor', value: string): string | null {
	if (typeof document === 'undefined') return null;
	const host = document.body || document.documentElement;
	if (!host) return null;
	const probe = document.createElement('span');
	probe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:1px;height:1px;visibility:hidden;pointer-events:none;';
	probe.style[property] = value;
	host.appendChild(probe);
	const resolved = getComputedStyle(probe)[property];
	probe.remove();
	return resolved && resolved !== 'rgba(0, 0, 0, 0)' ? resolved : null;
}

function parseColor(value: string | null): { r: number; g: number; b: number; a: number } | null {
	if (!value) return null;
	let match = /^rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)$/i.exec(value.trim());
	if (match) return { r: Number(match[1]), g: Number(match[2]), b: Number(match[3]), a: match[4] === undefined ? 1 : Number(match[4]) };
	match = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/i.exec(value.trim());
	if (match) return { r: Number(match[1]) * 255, g: Number(match[2]) * 255, b: Number(match[3]) * 255, a: match[4] === undefined ? 1 : Number(match[4]) };
	return null;
}

function luminance(color: { r: number; g: number; b: number }): number {
	return (0.2126 * color.r + 0.7152 * color.g + 0.0722 * color.b) / 255;
}

function hostColorScheme(): 'light' | 'dark' | null {
	if (typeof document === 'undefined') return null;
	const background = parseColor(probeColor('backgroundColor', 'var(--panel-bg, var(--surface))'));
	if (background && background.a > 0.5) return luminance(background) > 0.5 ? 'light' : 'dark';
	const foreground = parseColor(probeColor('color', 'var(--text-primary)'));
	if (foreground && foreground.a > 0.5) return luminance(foreground) > 0.5 ? 'dark' : 'light';
	const rootScheme = getComputedStyle(document.documentElement).colorScheme?.trim();
	if (rootScheme === 'light' || rootScheme === 'dark') return rootScheme;
	if (document.body) {
		const bodyScheme = getComputedStyle(document.body).colorScheme?.trim();
		if (bodyScheme === 'light' || bodyScheme === 'dark') return bodyScheme;
	}
	return null;
}

export function resolvedTheme(): 'light' | 'dark' {
	if (embedMode() === 'cindy') return hostColorScheme() || 'dark';
	if (queryOverride) return queryOverride;
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (stored === 'light' || stored === 'dark') return stored;
	} catch {
		/* private mode */
	}
	return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

export function monacoThemeName(theme = resolvedTheme()) {
	return theme === 'light' ? 'gitgraph-light' : 'gitgraph-dark';
}

function colorHex(value: string | null, fallback: string): string {
	const parsed = parseColor(value);
	if (!parsed) return fallback;
	const channel = (part: number) => Math.max(0, Math.min(255, Math.round(part))).toString(16).padStart(2, '0');
	return `#${channel(parsed.r)}${channel(parsed.g)}${channel(parsed.b)}`;
}

function monacoThemeDefinition(theme: 'light' | 'dark'): MonacoThemeDefinition {
	if (embedMode() !== 'cindy') {
		if (theme === 'light') {
			return {
				base: 'vs',
				inherit: true,
				rules: [],
				colors: {
					'editor.background': '#ffffff',
					'editor.foreground': '#333333',
					'diffEditor.insertedTextBackground': '#2ea04333',
					'diffEditor.removedTextBackground': '#f8514933'
				}
			};
		}
		return {
			base: 'vs-dark',
			inherit: true,
			rules: [],
			colors: {
				'editor.background': '#1e1e1e',
				'editor.foreground': '#d4d4d4',
				'diffEditor.insertedTextBackground': '#2ea04340',
				'diffEditor.removedTextBackground': '#f8514940'
			}
		};
	}
	const background = colorHex(
		probeColor('backgroundColor', 'var(--bg, #1e1e1e)'),
		theme === 'light' ? '#ffffff' : '#1e1e1e'
	);
	const foreground = colorHex(
		probeColor('color', 'var(--fg, #cccccc)'),
		theme === 'light' ? '#333333' : '#d4d4d4'
	);
	const added = colorHex(
		probeColor('color', 'var(--added, #388a34)'),
		theme === 'light' ? '#388a34' : '#81b88b'
	);
	const deleted = colorHex(
		probeColor('color', 'var(--deleted, #a1260d)'),
		theme === 'light' ? '#a1260d' : '#c74e39'
	);
	const panel = colorHex(
		probeColor('backgroundColor', 'var(--bg-panel, var(--bg, #1e1e1e))'),
		background
	);
	const muted = colorHex(
		probeColor('color', 'var(--muted, #858585)'),
		theme === 'light' ? '#6e6e6e' : '#858585'
	);
	const diffAlpha = theme === 'light' ? '33' : '40';
	return {
		base: theme === 'light' ? 'vs' : 'vs-dark',
		inherit: true,
		rules: [],
		colors: {
			'editor.background': background,
			'editor.foreground': foreground,
			'editorGutter.background': background,
			'diffEditor.insertedTextBackground': added + diffAlpha,
			'diffEditor.removedTextBackground': deleted + diffAlpha,
			'diffEditor.unchangedRegionBackground': panel,
			'diffEditor.unchangedRegionForeground': muted
		}
	};
}

export function defineMonacoThemes(monaco = window.monaco) {
	if (!monaco) return;
	monaco.editor.defineTheme('gitgraph-dark', monacoThemeDefinition('dark'));
	monaco.editor.defineTheme('gitgraph-light', monacoThemeDefinition('light'));
}

export function applyTheme(theme = resolvedTheme()) {
	document.documentElement.setAttribute('data-theme', theme);
	if (embedMode() !== 'cindy') document.documentElement.style.colorScheme = theme;
	if (window.monaco) {
		if (embedMode() === 'cindy') defineMonacoThemes();
		window.monaco.editor.setTheme(monacoThemeName(theme));
	}
}

export function toggleTheme() {
	const next = resolvedTheme() === 'light' ? 'dark' : 'light';
	queryOverride = null;
	try {
		localStorage.setItem(STORAGE_KEY, next);
	} catch {
		/* private mode */
	}
	applyTheme(next);
	return next;
}

function watchHostTheme() {
	let frame = 0;
	const schedule = () => {
		if (frame) return;
		frame = requestAnimationFrame(() => {
			frame = 0;
			applyTheme();
		});
	};
	const rootObserver = new MutationObserver(schedule);
	rootObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
	if (document.body) {
		const bodyObserver = new MutationObserver(schedule);
		bodyObserver.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
	}
	if (document.head) {
		const headObserver = new MutationObserver(schedule);
		headObserver.observe(document.head, { childList: true, subtree: true, characterData: true });
	}
}

export function initTheme() {
	applyTheme();
	if (embedMode() === 'cindy') {
		watchHostTheme();
		return;
	}
	const mq = window.matchMedia('(prefers-color-scheme: light)');
	const onChange = () => {
		if (queryOverride) return;
		try {
			const stored = localStorage.getItem(STORAGE_KEY);
			if (stored === 'light' || stored === 'dark') return;
		} catch {
			/* private mode */
		}
		applyTheme();
	};
	if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
	else mq.addListener(onChange);
}
