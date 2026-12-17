<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { GRAPH_COLOURS, DEFAULT_MAX_COMMITS, LOAD_MORE_COMMITS, UNCOMMITTED } from '@gitlane/constants';
	import { escapeHtml } from '@gitlane/escape';
	import { LOCALES, LOCALE_LABELS } from '@gitlane/i18n';
	import type { Commit } from '@gitlane/types';
	import { api } from './lib/api';
	import CdvPanel from './lib/CdvPanel.svelte';
	import { bindDiffOverlay, closeDiff, handleDiffEscape, isDiffDrawerOpen, refreshDiffLabels } from './lib/diff';
	import { embedMode } from './lib/embed';
	import { abbrev, colourVar, formatDate } from './lib/format';
	import { renderGraph } from './lib/graph';
	import { i18n, initLocale, setLocale, t } from './lib/i18n.svelte';
	import { openCommitMenu, openCurrentBranchMenu, openHeadMenu, openRemoteMenu, openStashMenu, openTagMenu } from './lib/menus';
	import { closeDialog, hideMenu, overlays } from './lib/overlays.svelte';
	import { refHtml, refsPopoverHtml } from './lib/refs';
	import { mutateAndReload, setLoadGraph } from './lib/reload';
	import { app, commitsQuery, readFileView, setFileView } from './lib/state.svelte';
	import { initTheme, resolvedTheme, toggleTheme } from './lib/theme';

	let graphEl: SVGSVGElement | undefined = $state();
	let rowsEl: HTMLTableSectionElement | undefined = $state();
	let headTableEl: HTMLTableElement | undefined = $state();
	let viewEl: HTMLDivElement | undefined = $state();
	let cdvHeight = $state(0);
	let loadError = $state('');
	let settingsOpen = $state(false);
	let refsPopup = $state<{ hash: string; x: number; y: number; html: string } | null>(null);
	let viewportWidth = $state(typeof window === 'undefined' ? 1280 : window.innerWidth);
	const GRAPH_WIDTH_KEY = 'gitlane.graphWidth';
	const MIN_GRAPH_WIDTH = 88;

	function readStoredGraphWidth(): number | null {
		try {
			if (typeof localStorage === 'undefined') return null;
			const raw = localStorage.getItem(GRAPH_WIDTH_KEY);
			if (!raw) return null;
			const value = Number(raw);
			return Number.isFinite(value) && value >= MIN_GRAPH_WIDTH ? value : null;
		} catch {
			return null;
		}
	}

	let storedGraphWidth = $state<number | null>(readStoredGraphWidth());
	let resizingGraph = $state(false);
	let resizeStartX = 0;
	let resizeStartWidth = 0;

	// `?embed=alma` (Alma's right-hand sidebar) is set before mount by main.ts.
	const embedded = embedMode() !== null;

	const naturalGraphWidth = $derived(Math.max(app.layout?.graphWidth || 48, MIN_GRAPH_WIDTH));
	const maxGraphWidth = $derived(Math.max(naturalGraphWidth, Math.min(600, viewportWidth - 120)));
	const graphWidth = $derived(
		Math.max(naturalGraphWidth, Math.min(maxGraphWidth, storedGraphWidth ?? naturalGraphWidth))
	);
	function clampGraphWidth(value: number) {
		return Math.max(naturalGraphWidth, Math.min(maxGraphWidth, Math.round(value)));
	}
	function setGraphWidth(value: number, persist = false) {
		const next = clampGraphWidth(value);
		storedGraphWidth = next;
		if (persist) {
			try {
				localStorage.setItem(GRAPH_WIDTH_KEY, String(next));
			} catch {
				/* private mode */
			}
		}
	}
	function resetGraphWidth() {
		storedGraphWidth = null;
		try {
			localStorage.removeItem(GRAPH_WIDTH_KEY);
		} catch {
			/* private mode */
		}
	}
	function startGraphResize(event: PointerEvent) {
		if (event.button !== 0) return;
		event.preventDefault();
		event.stopPropagation();
		resizingGraph = true;
		resizeStartX = event.clientX;
		resizeStartWidth = graphWidth;
		document.documentElement.classList.add('resizing-graph');
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
	}
	function moveGraphResize(event: PointerEvent) {
		if (!resizingGraph) return;
		event.preventDefault();
		setGraphWidth(resizeStartWidth + event.clientX - resizeStartX);
	}
	function endGraphResize(event: PointerEvent) {
		if (!resizingGraph) return;
		resizingGraph = false;
		document.documentElement.classList.remove('resizing-graph');
		setGraphWidth(storedGraphWidth ?? graphWidth, true);
		try {
			const target = event.currentTarget as HTMLElement;
			if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId);
		} catch {
			/* pointer capture already released */
		}
	}
	function onGraphResizeKey(event: KeyboardEvent) {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		setGraphWidth(graphWidth + (event.key === 'ArrowRight' ? 8 : -8), true);
	}
	// Secondary columns drop out as the viewport narrows so the lane graph and the
	// commit subject keep their space (Alma's sidebar is roughly 380–600px wide).
	const showAuthor = $derived(viewportWidth > 720);
	const showDate = $derived(viewportWidth > 560);
	const showHash = $derived(viewportWidth > 440);
	const columnCount = $derived(2 + (showDate ? 1 : 0) + (showAuthor ? 1 : 0) + (showHash ? 1 : 0));
	// Keep the description column readable even with many lanes or a narrow window;
	// the table then scrolls horizontally and the header follows it. Inside Alma's
	// sidebar the table fits instead, so the subject is never pushed off-screen.
	const tableMinWidth = $derived(graphWidth + (embedded && viewportWidth <= 720 ? 260 : 560));
	const expandAt = $derived(
		app.selected.length && (app.details || app.compare)
			? app.commits.findIndex((c) => c.hash === app.selected[0])
			: -1
	);

	function applyGraphColours() {
		GRAPH_COLOURS.forEach((c, i) => {
			document.documentElement.style.setProperty(`--git-graph-color${i}`, c);
		});
	}

	function commitSearchBlob(commit: Commit) {
		return [
			commit.message,
			rowMessage(commit),
			commit.author,
			commit.hash,
			...(commit.heads || []),
			...(commit.tags || []).map((t) => t.name),
			...(commit.remotes || []).map((r) => r.name),
			commit.stash?.selector || ''
		]
			.join(' ')
			.toLowerCase();
	}

	function rowMessage(commit: Commit) {
		if (commit.hash !== UNCOMMITTED) return commit.message;
		const count = commit.uncommittedCount ?? commit.message.match(/\((\d+)\)/)?.[1];
		return count ? t('commit.uncommitted', { count }) : t('commit.uncommittedShort');
	}

	function applyFind() {
		const q = app.findQuery.trim().toLowerCase();
		app.findHits = [];
		if (q) {
			app.commits.forEach((c, i) => {
				if (commitSearchBlob(c).includes(q)) app.findHits.push(i);
			});
		}
		if (app.findIndex >= app.findHits.length) app.findIndex = app.findHits.length - 1;
		if (app.findIndex >= 0 && app.findHits[app.findIndex] != null) {
			document.querySelector(`tr.commit[data-id="${app.findHits[app.findIndex]}"]`)?.scrollIntoView({ block: 'center' });
		}
	}

	function findStep(delta: number) {
		if (!app.findHits.length) return;
		app.findIndex = (app.findIndex + delta + app.findHits.length) % app.findHits.length;
		applyFind();
	}

	async function loadGraph() {
		try {
			const data = await api(commitsQuery());
			overlays.error = '';
			loadError = '';
			app.commits = data.commits;
			app.layout = data.layout;
			app.head = data.head;
			app.branch = data.branch;
			app.repo = data.repo;
			app.detached = Boolean(data.detached);
			app.moreCommitsAvailable = Boolean(data.moreCommitsAvailable);
			app.maxCommits = data.maxCommits || app.maxCommits;
			app.branches = data.branches || [];
			app.remotes = data.remotes || [];
			applyFind();
			if (app.selected.length === 1) await showDetails(app.selected[0]);
			else if (app.selected.length === 2) await showCompare(app.selected[0], app.selected[1]);
		} catch (err: unknown) {
			const message = err instanceof Error ? err.message : String(err);
			overlays.error = message;
			throw err;
		}
	}

	function orderHashes(a: string, b: string) {
		const ia = app.commits.findIndex((c) => c.hash === a);
		const ib = app.commits.findIndex((c) => c.hash === b);
		if (a === UNCOMMITTED) return { from: b, to: a };
		if (b === UNCOMMITTED) return { from: a, to: b };
		return ia <= ib ? { from: b, to: a } : { from: a, to: b };
	}

	// A slow details/compare response must never overwrite a newer selection.
	let detailsToken = 0;

	async function showDetails(hash: string) {
		const token = ++detailsToken;
		const details = await api(`/api/details?hash=${encodeURIComponent(hash)}`);
		if (token !== detailsToken) return;
		app.details = details;
		app.compare = null;
	}

	async function showCompare(a: string, b: string) {
		const { from, to } = orderHashes(a, b);
		const token = ++detailsToken;
		const cmp = await api(`/api/compare?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
		if (token !== detailsToken) return;
		app.compare = cmp;
		app.details = null;
	}

	async function onSelect(hash: string, ev: { metaKey?: boolean; ctrlKey?: boolean }) {
		hideMenu();
		const multi = Boolean(ev.metaKey || ev.ctrlKey);
		if (!multi && app.selected.length === 1 && app.selected[0] === hash) {
			app.selected = [];
			app.details = null;
			app.compare = null;
			return;
		}
		if (multi && app.selected.length === 1 && app.selected[0] !== hash) {
			app.selected = [app.selected[0], hash];
			try {
				await showCompare(app.selected[0], app.selected[1]);
			} catch (err: unknown) {
				overlays.error = err instanceof Error ? err.message : String(err);
			}
			return;
		}
		app.selected = [hash];
		try {
			await showDetails(hash);
		} catch (err: unknown) {
			overlays.error = err instanceof Error ? err.message : String(err);
		}
	}

	function closeCdv() {
		detailsToken++;
		app.selected = [];
		app.details = null;
		app.compare = null;
	}

	function onTableClick(ev: MouseEvent) {
		const more = (ev.target as HTMLElement).closest('.gitRef.more') as HTMLElement | null;
		if (more) {
			ev.stopPropagation();
			const tr = more.closest('tr.commit') as HTMLElement | null;
			const commit = tr ? app.commits[Number(tr.dataset.id)] : null;
			if (!tr?.dataset.hash || !commit) return;
			if (refsPopup?.hash === tr.dataset.hash) {
				refsPopup = null;
				return;
			}
			const rect = more.getBoundingClientRect();
			const width = 320;
			const x = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
			const y = Math.max(8, Math.min(rect.bottom + 4, window.innerHeight - 340));
			refsPopup = { hash: tr.dataset.hash, x, y, html: refsPopoverHtml(commit, Number(tr.dataset.color) || 0) };
			return;
		}
		refsPopup = null;
		const parent = (ev.target as HTMLElement).closest('#cdvSummary .cdvParent') as HTMLElement | null;
		if (parent?.dataset.hash) {
			ev.stopPropagation();
			onSelect(parent.dataset.hash, ev);
			return;
		}
		const tr = (ev.target as HTMLElement).closest('tr.commit') as HTMLElement | null;
		if (!tr?.dataset.hash) return;
		onSelect(tr.dataset.hash, ev);
	}

	function openRefContextMenu(ev: MouseEvent, ref: HTMLElement) {
		ev.preventDefault();
		const type = ref.dataset.refType;
		const name = ref.dataset.name || '';
		if (type === 'head') openHeadMenu(ev, name);
		else if (type === 'remote') openRemoteMenu(ev, name);
		else if (type === 'tag') openTagMenu(ev, name, ref.dataset.annotated === '1');
		else if (type === 'stash') {
			const tr = ref.closest('tr.commit') as HTMLElement | null;
			const commit = tr ? app.commits[Number(tr.dataset.id)] : null;
			if (commit) openStashMenu(ev, commit);
		}
	}

	function onRefsPopoverContext(ev: MouseEvent) {
		const ref = (ev.target as HTMLElement).closest('.gitRef') as HTMLElement | null;
		if (ref && ref.dataset.refType !== 'more') {
			openRefContextMenu(ev, ref);
			return;
		}
		ev.preventDefault();
	}

	function onTableContext(ev: MouseEvent) {
		const ref = (ev.target as HTMLElement).closest('.gitRef') as HTMLElement | null;
		// The "+N" fold pill has no ref of its own: fall through to the commit menu.
		if (ref && ref.dataset.refType !== 'more') {
			openRefContextMenu(ev, ref);
			return;
		}
		const tr = (ev.target as HTMLElement).closest('tr.commit') as HTMLElement | null;
		if (!tr) return;
		const commit = app.commits[Number(tr.dataset.id)];
		if (commit) openCommitMenu(ev, commit);
	}

	function drawGraph() {
		if (!graphEl || !app.layout) return;
		renderGraph(graphEl, app.layout, (id, ev) => {
			const commit = app.commits[id];
			if (commit) onSelect(commit.hash, ev);
		}, { at: expandAt, y: expandAt >= 0 ? cdvHeight || 280 : 0 });
	}

	// The header and the inline details row live outside the horizontally
	// scrolling body, so follow its scrollLeft instead of drifting apart.
	function syncScrollOffsets() {
		const left = viewEl?.scrollLeft ?? 0;
		if (headTableEl) headTableEl.style.transform = `translateX(${-left}px)`;
		const cdv = viewEl?.querySelector<HTMLElement>('#cdv');
		if (!cdv) return;
		// On phones #cdv is pinned to the viewport; sticky alone stops at the
		// cell edge, so shift it by the remaining distance.
		const pinned = window.matchMedia('(max-width: 560px)').matches;
		cdv.style.transform = pinned ? `translateX(${Math.max(0, left - graphWidth)}px)` : '';
	}

	$effect(() => {
		app.layout;
		app.commits;
		expandAt;
		cdvHeight;
		tick().then(drawGraph);
	});

	$effect(() => {
		expandAt;
		graphWidth;
		tick().then(syncScrollOffsets);
	});

	$effect(() => {
		i18n.locale;
		refreshDiffLabels();
	});

	$effect(() => {
		document.title = `Gitlane — ${app.branch || t('toolbar.repository')}`;
	});

	async function onDialogOk() {
		const dlg = overlays.dialog;
		if (!dlg) return;
		try {
			await dlg.onOk();
		} catch (err: unknown) {
			overlays.error = err instanceof Error ? err.message : String(err);
		}
		closeDialog();
	}

	function openSettings() {
		hideMenu();
		closeDialog();
		settingsOpen = true;
	}

	function closeSettings() {
		settingsOpen = false;
	}

	onMount(() => {
		applyGraphColours();
		initTheme();
		initLocale();
		app.theme = resolvedTheme();
		app.fileView = readFileView();
		setLoadGraph(loadGraph);
		bindDiffOverlay();
		loadGraph().catch((err: unknown) => {
			loadError = err instanceof Error ? err.message : String(err);
		});
		const onResize = () => {
			viewportWidth = window.innerWidth;
			syncScrollOffsets();
		};
		const onScroll = () => {
			syncScrollOffsets();
			refsPopup = null;
		};
		viewEl?.addEventListener('scroll', onScroll, { passive: true });
		window.addEventListener('resize', onResize);
		syncScrollOffsets();
		const onDocClick = (ev: MouseEvent) => {
			const menu = document.getElementById('contextMenu');
			if (menu && !menu.contains(ev.target as Node)) hideMenu();
			const refsPop = document.getElementById('refsPopover');
			if (refsPop && !refsPop.contains(ev.target as Node)) refsPopup = null;
		};
		const onKey = (ev: KeyboardEvent) => {
			const meta = ev.metaKey || ev.ctrlKey;
			if (meta && ev.key.toLowerCase() === 'f') {
				ev.preventDefault();
				app.findOpen = true;
				tick().then(() => (document.getElementById('findInput') as HTMLInputElement | null)?.focus());
				return;
			}
			if (meta && ev.key.toLowerCase() === 'r') {
				ev.preventDefault();
				loadGraph().catch(() => {});
				return;
			}
			if (meta && ev.key.toLowerCase() === 'h') {
				ev.preventDefault();
				const i = app.commits.findIndex((c) => c.hash === app.head);
				if (i >= 0) document.querySelector(`tr.commit[data-id="${i}"]`)?.scrollIntoView({ block: 'center' });
				return;
			}
			if (ev.key === 'Enter' && overlays.dialog) {
				ev.preventDefault();
				onDialogOk();
				return;
			}
			if (ev.key === 'ArrowDown' && app.selected.length === 1 && !overlays.dialog && !isDiffDrawerOpen()) {
				const i = app.commits.findIndex((c) => c.hash === app.selected[0]);
				if (i >= 0 && i + 1 < app.commits.length) onSelect(app.commits[i + 1].hash, {});
				return;
			}
			if (ev.key === 'ArrowUp' && app.selected.length === 1 && !overlays.dialog && !isDiffDrawerOpen()) {
				const i = app.commits.findIndex((c) => c.hash === app.selected[0]);
				if (i > 0) onSelect(app.commits[i - 1].hash, {});
				return;
			}
			if (ev.key === 'Escape') {
				if (settingsOpen) {
					settingsOpen = false;
					return;
				}
				if (handleDiffEscape(ev)) return;
				if (refsPopup) refsPopup = null;
				else if (overlays.dialog) closeDialog();
				else if (app.findOpen) {
					app.findOpen = false;
					app.findHits = [];
					app.findIndex = -1;
				} else if (expandAt >= 0) closeCdv();
				else hideMenu();
			}
		};
		document.addEventListener('click', onDocClick);
		document.addEventListener('keydown', onKey);
		return () => {
			viewEl?.removeEventListener('scroll', onScroll);
			window.removeEventListener('resize', onResize);
			document.removeEventListener('click', onDocClick);
			document.removeEventListener('keydown', onKey);
		};
	});
</script>

<div id="app">
	<header id="toolbar">
		<div class="brand">Gitlane</div>
		<div id="repoLabel" class="repo-label">{app.repo}</div>
		<div
			id="branchLabel"
			class="branch-label"
			role="presentation"
			oncontextmenu={(ev) => {
				if (app.detached || !app.branch) return;
				ev.preventDefault();
				openCurrentBranchMenu(ev, app.branch);
			}}
		>{app.detached ? t('toolbar.detached') : app.branch || ''}</div>
		<label class="toolbar-field">{t('toolbar.branches')}
			<select
				id="branchFilter"
				bind:value={app.branchFilter}
				onchange={() => {
					app.maxCommits = DEFAULT_MAX_COMMITS;
					loadGraph().catch(() => {});
				}}
			>
				<option value="">{t('toolbar.showAll')}</option>
				{#each app.branches as b}
					<option value={b}>{b}</option>
				{/each}
			</select>
		</label>
		<label class="toolbar-check">
			<input type="checkbox" id="showRemotes" bind:checked={app.showRemotes} onchange={() => loadGraph().catch(() => {})}>
			{t('toolbar.remotes')}
		</label>
		<label class="toolbar-check">
			<input type="checkbox" id="showStashes" bind:checked={app.showStashes} onchange={() => loadGraph().catch(() => {})}>
			{t('toolbar.stashes')}
		</label>
		<button type="button" id="fetchBtn" class="icon-btn" aria-label={t('toolbar.fetch')} data-tooltip={t('toolbar.fetchTitle')} hidden={app.remotes.length === 0} onclick={() => mutateAndReload('fetch', { prune: true }).catch((err) => (overlays.error = err.message))}>
			<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false"><path d="M8 2.5v7.5m0 0L5.2 7.2M8 10l2.8-2.8M3 12.5h10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
		</button>
		<button type="button" id="findBtn" class="icon-btn" aria-label={t('toolbar.find')} data-tooltip={t('toolbar.findTitle')} onclick={() => (app.findOpen = true)}>
			<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false"><circle cx="7" cy="7" r="4" fill="none" stroke="currentColor" stroke-width="1.4" /><path d="m10 10 3.3 3.3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" /></svg>
		</button>
		<button type="button" id="refreshBtn" class="icon-btn" aria-label={t('toolbar.refresh')} data-tooltip={t('toolbar.refreshTitle')} onclick={() => loadGraph().catch(() => {})}>
			<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false"><path d="M13.2 6.5A5.5 5.5 0 1 0 13.3 9M13.2 2.8v3.7H9.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" /></svg>
		</button>
		<button
			type="button"
			id="themeBtn"
			title={app.theme === 'light' ? t('toolbar.switchToDark') : t('toolbar.switchToLight')}
			aria-pressed={app.theme === 'dark' ? 'true' : 'false'}
			onclick={() => (app.theme = toggleTheme())}
		>{app.theme === 'light' ? t('toolbar.themeDark') : t('toolbar.themeLight')}</button>
		<button
			type="button"
			id="settingsBtn"
			class="icon-btn"
			aria-label={t('toolbar.settings')}
			data-tooltip={t('toolbar.settingsTitle')}
			onclick={openSettings}
		>
			<svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>
		</button>
	</header>
	<div id="findBar" hidden={!app.findOpen}>
		<input
			id="findInput"
			type="search"
			placeholder={t('find.placeholder')}
			bind:value={app.findQuery}
			oninput={() => {
				app.findIndex = 0;
				applyFind();
			}}
		>
		<span id="findCount">{app.findQuery.trim() ? (app.findHits.length ? `${app.findIndex + 1}/${app.findHits.length}` : '0/0') : ''}</span>
		<button type="button" id="findPrev" onclick={() => findStep(-1)}>{t('find.prev')}</button>
		<button type="button" id="findNext" onclick={() => findStep(1)}>{t('find.next')}</button>
		<button
			type="button"
			id="findClose"
			onclick={() => {
				app.findOpen = false;
				app.findHits = [];
				app.findIndex = -1;
			}}
		>{t('find.close')}</button>
	</div>
	<div id="errorBanner" hidden={!overlays.error} role="alert" aria-live="polite">{overlays.error}</div>
	<div id="tableHead">
		<table bind:this={headTableEl} style="min-width:{tableMinWidth}px">
			<colgroup>
				<col id="graphCol" class="graph-col" style="width:{graphWidth}px">
				<col>
			</colgroup>
			<thead>
				<tr>
				<th class="graph-head">
					<span>{t('table.graph')}</span>
					<button
						type="button"
						class="graph-resizer"
						class:active={resizingGraph}
						aria-label={t('table.resizeGraph')}
						title={t('table.resizeGraph')}
						onpointerdown={startGraphResize}
						onpointermove={moveGraphResize}
						onpointerup={endGraphResize}
						onpointercancel={endGraphResize}
						ondblclick={resetGraphWidth}
						onkeydown={onGraphResizeKey}
					></button>
				</th>
					<th>{t('table.description')}</th>
					{#if showDate}<th class="date-col">{t('table.date')}</th>{/if}
					{#if showAuthor}<th class="author-col">{t('table.author')}</th>{/if}
					{#if showHash}<th class="hash-col">{t('table.commit')}</th>{/if}
				</tr>
			</thead>
		</table>
	</div>
	<div id="view" bind:this={viewEl}>
		<svg id="commitGraph" xmlns="http://www.w3.org/2000/svg" bind:this={graphEl}></svg>
		<div id="commitTable" role="presentation" onclick={onTableClick} oncontextmenu={onTableContext}>
			<table style="min-width:{tableMinWidth}px">
				<colgroup>
					<col class="graph-col" style="width:{graphWidth}px">
					<col>
				</colgroup>
				<tbody id="commitRows" bind:this={rowsEl}>
					{#if loadError}
						<tr><td colspan={columnCount} class="empty">{loadError}</td></tr>
					{:else if app.commits.length === 0}
						<tr><td colspan={columnCount} class="empty">{t('table.empty')}</td></tr>
					{:else}
						{#each app.commits as commit, i (commit.hash)}
							{@const v = app.layout?.vertices[i]}
							{@const colourIndex = v ? v.colour : 0}
							{@const selected = app.selected.includes(commit.hash)}
							{@const isCompare = app.selected.length === 2 && selected}
							{@const current = commit.hash === app.head || commit.hash === UNCOMMITTED}
							{@const findHit = app.findHits.includes(i)}
							{@const findCurrent = findHit && app.findIndex >= 0 && app.findHits[app.findIndex] === i}
							<tr
								class="commit"
								class:current
								class:selected
								class:compare={isCompare && commit.hash === app.selected[1]}
								class:stash={Boolean(commit.stash)}
								class:find-hit={findHit}
								class:find-current={findCurrent}
								data-id={i}
								data-hash={commit.hash}
								data-color={colourIndex}
							>
								<td class="graph-cell"></td>
								<td>
									<span class="description">
										{#if commit.hash === app.head}
											<span class="commitHeadDot" style="--git-graph-color:{colourVar(colourIndex)}"></span>
										{/if}
										<span class="refs">{@html refHtml(commit, colourIndex)}</span>
										<span class="text">{rowMessage(commit)}</span>
									</span>
								</td>
								{#if showDate}<td class="date-col">{formatDate(commit.date)}</td>{/if}
								{#if showAuthor}<td class="author-col">{commit.author || ''}</td>{/if}
								{#if showHash}<td class="hash-col" title={commit.hash}>{commit.hash === UNCOMMITTED ? '*' : abbrev(commit.hash)}</td>{/if}
							</tr>
							{#if expandAt === i}
								<tr id="cdvRow">
									<td class="graph-cell"></td>
									<td colspan={columnCount - 1}>
										<div bind:clientHeight={cdvHeight}>
											<CdvPanel details={app.details} compare={app.compare} onClose={closeCdv} />
										</div>
									</td>
								</tr>
							{/if}
						{/each}
					{/if}
				</tbody>
			</table>
			<div id="loadMore" hidden={!app.moreCommitsAvailable}>
				<button
					type="button"
					id="loadMoreBtn"
					onclick={() => {
						app.maxCommits += LOAD_MORE_COMMITS;
						loadGraph().catch(() => {});
					}}
				>{t('table.loadMore')}</button>
			</div>
		</div>
	</div>
</div>

{#if refsPopup}
<div id="refsPopover" class="refs-popover" role="dialog" tabindex="-1" style="left:{refsPopup.x}px;top:{refsPopup.y}px" onclick={(ev) => { ev.stopPropagation(); if ((ev.target as HTMLElement).closest('.gitRef')) refsPopup = null; }} oncontextmenu={onRefsPopoverContext} onkeydown={(ev) => { if (ev.key === 'Escape') refsPopup = null; }}>
	{@html refsPopup.html}
</div>
{/if}

<div id="contextMenu" hidden={!overlays.menu} style={overlays.menu ? `left:${overlays.menu.x}px;top:${overlays.menu.y}px` : ''}>
	{#if overlays.menu}
		{#each overlays.menu.items as item, i}
			{#if item.separator}
				<div class="menu-sep"></div>
			{:else}
				<button type="button" data-i={i} onclick={() => { hideMenu(); item.run?.(); }}>{item.label}</button>
			{/if}
		{/each}
	{/if}
</div>

<div id="dialog" hidden={!overlays.dialog}>
	<div class="dialog-card">
		<h3 id="dialogTitle">{overlays.dialog?.title || ''}</h3>
		<div id="dialogBody">{@html overlays.dialog?.bodyHtml || ''}</div>
		<div class="dialog-actions">
			<button type="button" id="dialogCancel" onclick={closeDialog}>{t('dialog.cancel')}</button>
			<button type="button" class="primary" id="dialogOk" onclick={onDialogOk}>{t('dialog.ok')}</button>
		</div>
	</div>
</div>

<div
	id="settingsDialog"
	role="dialog"
	aria-modal="true"
	aria-labelledby="settingsTitle"
	tabindex="-1"
	hidden={!settingsOpen}
>
	<div class="dialog-card settings-card">
		<h3 id="settingsTitle">{t('settings.title')}</h3>
		<div class="settings-row">
			<label class="settings-label" for="langSelect">{t('toolbar.language')}</label>
			<select
				id="langSelect"
				value={i18n.locale}
				onchange={(ev) => setLocale((ev.currentTarget as HTMLSelectElement).value as typeof i18n.locale)}
			>
				{#each LOCALES as locale}
					<option value={locale}>{LOCALE_LABELS[locale]}</option>
				{/each}
			</select>
		</div>
		<div class="settings-row">
			<span class="settings-label">{t('settings.fileView')}</span>
			<div class="settings-options" role="group" aria-label={t('settings.fileView')}>
				<button type="button" id="cdvViewList" class:active={app.fileView === 'list'} aria-pressed={app.fileView === 'list' ? 'true' : 'false'} onclick={() => setFileView('list')}>{t('cdv.list')}</button>
				<button type="button" id="cdvViewTree" class:active={app.fileView === 'tree'} aria-pressed={app.fileView === 'tree' ? 'true' : 'false'} onclick={() => setFileView('tree')}>{t('cdv.tree')}</button>
			</div>
		</div>
		<div class="dialog-actions">
			<button type="button" class="primary" id="settingsClose" onclick={closeSettings}>{t('settings.close')}</button>
		</div>
	</div>
</div>

<div id="diffOverlay" role="dialog" aria-modal="true" aria-labelledby="diffTitle">
	<div id="diffBackdrop"></div>
	<div id="diffDrawer">
		<div id="diffBar">
			<div id="diffTitle"></div>
			<button type="button" id="diffLayout" title={t('diff.splitViewTitle')} aria-pressed="true" hidden>{t('diff.splitView')}</button>
			<button type="button" id="diffFull" title={t('diff.fullScreen')} aria-pressed="false">{t('diff.fullScreen')}</button>
			<button type="button" id="diffClose">{t('diff.close')}</button>
		</div>
		<div id="monacoHost" class="monaco-host"></div>
	</div>
</div>
