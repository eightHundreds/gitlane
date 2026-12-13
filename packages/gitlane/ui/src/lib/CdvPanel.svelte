<script lang="ts">
	import { UNCOMMITTED } from '@gitlane/constants';
	import { escapeHtml } from '@gitlane/escape';
	import { fileLabel } from '@gitlane/files';
	import { buildFileChangeTree } from '@gitlane/filetree';
	import type { CommitDetails, FileChange } from '@gitlane/types';
	import { formatDate, formatPerson, linkify } from './format';
	import FileRow from './FileRow.svelte';
	import FileTreeView from './FileTreeView.svelte';
	import { t } from './i18n.svelte';
	import { app, setFileView } from './state.svelte';

	let { details, compare, onClose }: {
		details: CommitDetails | null;
		compare: { fromHash: string; toHash: string; fileChanges: FileChange[] } | null;
		onClose: () => void;
	} = $props();

	const files = $derived(compare?.fileChanges || details?.fileChanges || []);
	const fromHash = $derived(compare?.fromHash ?? details?.fromHash ?? '');
	const toHash = $derived(compare?.toHash ?? details?.toHash ?? '');
	const tree = $derived(buildFileChangeTree(files));

	function parentKnown(hash: string) {
		return app.commits.some((c) => c.hash === hash);
	}

	function parentsHtml(parents: string[] | undefined) {
		if (!parents?.length) return escapeHtml(t('cdv.none'));
		return parents
			.map((p) =>
				parentKnown(p)
					? `<span class="cdvParent" data-hash="${escapeHtml(p)}">${escapeHtml(p)}</span>`
					: escapeHtml(p)
			)
			.join(', ');
	}
</script>

<section id="cdv">
	<div id="cdvSummary">
		<div id="cdvControls">
			<button type="button" id="cdvClose" onclick={onClose}>{t('cdv.close')}</button>
			<button type="button" id="cdvViewList" class:active={app.fileView === 'list'} onclick={() => setFileView('list')}>{t('cdv.list')}</button>
			<button type="button" id="cdvViewTree" class:active={app.fileView === 'tree'} onclick={() => setFileView('tree')}>{t('cdv.tree')}</button>
		</div>
		{#if compare}
			<h3>{t('cdv.compare')}</h3>
			<div class="cdvKeys">
				<div><b>{t('cdv.from')}</b><span class="cdvHash">{compare.fromHash}</span></div>
				<div><b>{t('cdv.to')}</b><span class="cdvHash">{compare.toHash === UNCOMMITTED ? t('cdv.workingTree') : compare.toHash}</span></div>
			</div>
		{:else if details && details.hash === UNCOMMITTED}
			<h3>{t('cdv.uncommittedTitle')}</h3>
			<div class="meta">{details.fromHash ? t('cdv.workingTreeVsHead') : t('cdv.unbornBody')}</div>
		{:else if details}
			<h3>{t('cdv.details')}</h3>
			<div class="cdvKeys">
				<div><b>{t('cdv.commit')}</b><span class="cdvHash">{details.hash}</span></div>
				<div>
					<b>{t('cdv.parents')}</b>{@html parentsHtml(details.parents)}
				</div>
				<div><b>{t('cdv.author')}</b>{@html formatPerson(details.author, details.email)}</div>
				{#if Number(details.committerDate) > 0 && Number(details.committerDate) !== Number(details.date)}
					<div><b>{t('cdv.authorDate')}</b>{formatDate(details.date)}</div>
					<div><b>{t('cdv.committer')}</b>{@html formatPerson(details.committer, details.committerEmail)}</div>
					<div><b>{t('cdv.committerDate')}</b>{formatDate(details.committerDate)}</div>
				{:else if (details.committer && details.committer !== details.author) || (details.committerEmail && details.committerEmail !== details.email)}
					<div><b>{t('cdv.date')}</b>{formatDate(details.date)}</div>
					<div><b>{t('cdv.committer')}</b>{@html formatPerson(details.committer, details.committerEmail)}</div>
				{:else}
					<div><b>{t('cdv.date')}</b>{formatDate(details.date)}</div>
				{/if}
			</div>
			<pre>{@html linkify(details.body || '')}</pre>
		{/if}
	</div>
	<div id="cdvFiles">
		{#if !files.length}
			<div class="empty">{t('cdv.noFileChanges')}</div>
		{:else if app.fileView === 'tree'}
			<div class="file-tree">
				<FileTreeView nodes={tree} {fromHash} {toHash} />
			</div>
		{:else}
			{#each files as f, i (f.newFilePath + i)}
				<FileRow file={f} index={i} label={fileLabel(f)} {fromHash} {toHash} />
			{/each}
		{/if}
	</div>
</section>
