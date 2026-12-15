import { UNCOMMITTED } from '@gitlane/constants';
import { escapeHtml } from '@gitlane/escape';
import type { Commit, FileChange } from '@gitlane/types';
import { api } from './api';
import { openDiff, openFileAtRevision } from './diff';
import { abbrev, copyText, formatDate } from './format';
import { t } from './i18n.svelte';
import { fieldChecked, fieldValue, promptDialog, showError, showMenu } from './overlays.svelte';
import { mutateAndReload } from './reload';
import { app } from './state.svelte';

function runOrError(fn: () => Promise<unknown>) {
	return async () => {
		try {
			await fn();
		} catch (err) {
			showError(err.message);
		}
	};
}

function remoteSelect(id: string, emptyLabel?: string | null) {
	const opts = app.remotes.map((r) => `<option value="${escapeHtml(r)}">${escapeHtml(r)}</option>`).join('');
	if (emptyLabel != null) {
		return `<select id="${id}"><option value="">${escapeHtml(emptyLabel)}</option>${opts}</select>`;
	}
	return `<select id="${id}">${opts}</select>`;
}

function mergeDialog(ref: string, label = ref) {
	promptDialog({
		title: t('dlg.merge.title'),
		bodyHtml: `<p>${escapeHtml(t('dlg.merge.body', { label }))}</p>
			<label><input id="mgNoff" type="checkbox"> ${escapeHtml(t('dlg.merge.noFastForward'))}</label>
			<label><input id="mgSquash" type="checkbox"> ${escapeHtml(t('dlg.merge.squash'))}</label>`,
		onOk: async () =>
			mutateAndReload('merge', {
				ref,
				noFastForward: fieldChecked('mgNoff'),
				squash: fieldChecked('mgSquash')
			})
	});
}

function rebaseDialog(ref: string, label = ref) {
	promptDialog({
		title: t('dlg.rebase.title'),
		bodyHtml: `<p>${escapeHtml(t('dlg.rebase.body', { label }))}</p>`,
		onOk: async () => mutateAndReload('rebase', { ref })
	});
}

function resetDialog(hash: string) {
	promptDialog({
		title: t('dlg.reset.title'),
		bodyHtml: `<p>${escapeHtml(t('dlg.reset.body', { hash: abbrev(hash) }))}</p>
			<label><input type="radio" name="rsMode" value="soft"> ${escapeHtml(t('dlg.reset.soft'))}</label>
			<label><input type="radio" name="rsMode" value="mixed" checked> ${escapeHtml(t('dlg.reset.mixed'))}</label>
			<label><input type="radio" name="rsMode" value="hard"> ${escapeHtml(t('dlg.reset.hard'))}</label>`,
		onOk: async () => {
			const mode = document.querySelector('input[name="rsMode"]:checked')?.value || 'mixed';
			await mutateAndReload('reset', { hash, mode });
		}
	});
}

function createBranchDialog(commitHash: string) {
	promptDialog({
		title: t('dlg.createBranch.title'),
		bodyHtml: `<label>${escapeHtml(t('dlg.createBranch.name'))}</label><input id="branchName" type="text" autofocus>
			<label><input id="branchCheckout" type="checkbox"> ${escapeHtml(t('dlg.createBranch.checkout'))}</label>`,
		onOk: async () => {
			const name = fieldValue('branchName').trim();
			if (!name) return;
			await mutateAndReload('createBranch', {
				name,
				commitHash,
				checkout: fieldChecked('branchCheckout')
			});
		}
	});
	queueMicrotask(() => document.getElementById('branchName')?.focus());
}

function renameBranchDialog(branches: string | string[]) {
	const names = (Array.isArray(branches) ? branches : [branches]).filter(Boolean);
	if (!names.length) return;
	if (names.length > 1 && app.branch && names.includes(app.branch)) {
		names.splice(names.indexOf(app.branch), 1);
		names.unshift(app.branch);
	}
	const picker =
		names.length > 1
			? `<label>${escapeHtml(t('dlg.renameBranch.branch'))}</label><select id="rnBranch">${names
					.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`)
					.join('')}</select>`
			: '';
	promptDialog({
		title: t('dlg.renameBranch.title'),
		bodyHtml: `${picker}<label>${escapeHtml(t('dlg.renameBranch.newName'))}</label><input id="rnName" type="text" value="${escapeHtml(names[0])}">`,
		onOk: async () => {
			const oldName = names.length > 1 ? fieldValue('rnBranch') : names[0];
			const newName = fieldValue('rnName').trim();
			if (!oldName || !newName || newName === oldName) return;
			await mutateAndReload('renameBranch', { oldName, newName });
		}
	});
	queueMicrotask(() => {
		const input = document.getElementById('rnName') as HTMLInputElement | null;
		const select = document.getElementById('rnBranch') as HTMLSelectElement | null;
		if (select && input) {
			select.addEventListener('change', () => {
				input.value = select.value;
			});
		}
		input?.focus();
		input?.select();
	});
}

export function checkoutTargetFor(commit: Commit) {
	if (commit.hash === UNCOMMITTED) return null;
	if (commit.heads && commit.heads.length) {
		if (app.branch && commit.heads.includes(app.branch)) return app.branch;
		return commit.heads[0];
	}
	return commit.hash;
}

export function openCommitMenu(ev: MouseEvent, commit: Commit) {
	ev.preventDefault();
	if (commit.hash === UNCOMMITTED) {
		openUncommittedMenu(ev);
		return;
	}
	if (commit.stash) {
		openStashMenu(ev, commit);
		return;
	}
	const target = checkoutTargetFor(commit);
	const checkoutLabel =
		commit.heads && commit.heads.includes(target)
			? t('menu.checkoutBranch', { name: target || '' })
			: t('menu.checkoutCommit', { hash: abbrev(target) });
	const isMerge = (commit.parents || []).length > 1;
	showMenu(ev.clientX, ev.clientY, [
		{
			label: t('menu.addTag'),
			run: () => {
				promptDialog({
					title: t('dlg.addTag.title'),
					bodyHtml: `<label>${escapeHtml(t('dlg.addTag.name'))}</label><input id="tagName" type="text" autofocus>
						<label>${escapeHtml(t('dlg.addTag.message'))}</label><input id="tagMessage" type="text">
						<label><input id="tagAnnotated" type="checkbox" checked> ${escapeHtml(t('dlg.addTag.annotated'))}</label>`,
					onOk: async () => {
						const name = fieldValue('tagName').trim();
						if (!name) return;
						await mutateAndReload('addTag', {
							name,
							hash: commit.hash,
							message: fieldValue('tagMessage'),
							annotated: fieldChecked('tagAnnotated')
						});
					}
				});
				queueMicrotask(() => document.getElementById('tagName')?.focus());
			}
		},
		{ label: t('menu.createBranch'), run: () => createBranchDialog(commit.hash) },
		...(commit.heads?.length
			? [{ label: t('menu.renameBranch'), run: () => renameBranchDialog(commit.heads) }]
			: []),
		{ separator: true },
		{
			label: checkoutLabel,
			run: runOrError(() => mutateAndReload('checkout', { target }))
		},
		{
			label: t('menu.cherryPick'),
			run: () => {
				promptDialog({
					title: t('dlg.cherryPick.title'),
					bodyHtml: `${isMerge ? `<label>${escapeHtml(t('dlg.cherryPick.parentIndex'))}</label><input id="cpParent" type="number" min="1" value="1">` : ''}
						<label><input id="cpOrigin" type="checkbox"> ${escapeHtml(t('dlg.cherryPick.recordOrigin'))}</label>
						<label><input id="cpNoCommit" type="checkbox"> ${escapeHtml(t('dlg.cherryPick.noCommit'))}</label>`,
					onOk: async () => {
						await mutateAndReload('cherryPick', {
							hash: commit.hash,
							recordOrigin: fieldChecked('cpOrigin'),
							noCommit: fieldChecked('cpNoCommit'),
							parentIndex: isMerge ? Number(fieldValue('cpParent') || 1) : 0
						});
					}
				});
			}
		},
		{
			label: t('menu.revert'),
			run: () => {
				promptDialog({
					title: t('dlg.revert.title'),
					bodyHtml: isMerge
						? `<label>${escapeHtml(t('dlg.revert.parentIndex'))}</label><input id="rvParent" type="number" min="1" value="1"><p>${escapeHtml(t('dlg.revert.mergeBody', { hash: abbrev(commit.hash) }))}</p>`
						: `<p>${escapeHtml(t('dlg.revert.body', { hash: abbrev(commit.hash) }))}</p>`,
					onOk: async () => {
						await mutateAndReload('revert', {
							hash: commit.hash,
							parentIndex: isMerge ? Number(fieldValue('rvParent') || 1) : 0
						});
					}
				});
			}
		},
		{
			label: t('menu.dropCommit'),
			run: () => {
				promptDialog({
					title: t('dlg.dropCommit.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.dropCommit.body', { hash: abbrev(commit.hash) }))}</p>`,
					onOk: async () => mutateAndReload('dropCommit', { hash: commit.hash })
				});
			}
		},
		{ separator: true },
		{
			label: t('menu.mergeIntoCurrent'),
			run: () => mergeDialog(commit.hash, abbrev(commit.hash))
		},
		{
			label: t('menu.rebaseOntoCommit'),
			run: () => rebaseDialog(commit.hash, abbrev(commit.hash))
		},
		{
			label: t('menu.resetToCommit'),
			run: () => resetDialog(commit.hash)
		},
		{ separator: true },
		{ label: t('menu.copyCommitHash'), run: () => copyText(commit.hash, t('copy.hash')) },
		{ label: t('menu.copyCommitSubject'), run: () => copyText(commit.message, t('copy.subject')) }
	]);
}

export function openUncommittedMenu(ev: MouseEvent) {
	showMenu(ev.clientX, ev.clientY, [
		{
			label: t('menu.stashUncommitted'),
			run: () => {
				promptDialog({
					title: t('dlg.stash.title'),
					bodyHtml: `<label>${escapeHtml(t('dlg.stash.message'))}</label><input id="stMsg" type="text">
						<label><input id="stUntracked" type="checkbox" checked> ${escapeHtml(t('dlg.stash.includeUntracked'))}</label>`,
					onOk: async () =>
						mutateAndReload('stash', {
							message: fieldValue('stMsg').trim(),
							includeUntracked: fieldChecked('stUntracked')
						})
				});
			}
		},
		{
			label: t('menu.resetUncommitted'),
			run: () => {
				promptDialog({
					title: t('dlg.resetUncommitted.title'),
					bodyHtml: `<label><input type="radio" name="rsu" value="mixed" checked> ${escapeHtml(t('dlg.reset.mixed'))}</label>
						<label><input type="radio" name="rsu" value="hard"> ${escapeHtml(t('dlg.reset.hard'))}</label>`,
					onOk: async () =>
						mutateAndReload('resetUncommitted', {
							mode: document.querySelector('input[name="rsu"]:checked')?.value || 'mixed'
						})
				});
			}
		},
		{
			label: t('menu.cleanUntracked'),
			run: () => {
				promptDialog({
					title: t('dlg.clean.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.clean.body'))}</p><label><input id="clDirs" type="checkbox" checked> ${escapeHtml(t('dlg.clean.includeDirs'))}</label>`,
					onOk: async () => mutateAndReload('clean', { directories: fieldChecked('clDirs') })
				});
			}
		}
	]);
}

export function openStashMenu(ev: MouseEvent, commit: Commit) {
	const selector = commit.stash!.selector;
	showMenu(ev.clientX, ev.clientY, [
		{
			label: t('menu.applyStash'),
			run: () => {
				promptDialog({
					title: t('dlg.applyStash.title'),
					bodyHtml: `<label><input id="stIdx" type="checkbox"> ${escapeHtml(t('dlg.applyStash.reinstateIndex'))}</label>`,
					onOk: async () =>
						mutateAndReload('stashApply', {
							selector,
							reinstateIndex: fieldChecked('stIdx')
						})
				});
			}
		},
		{
			label: t('menu.popStash'),
			run: () => {
				promptDialog({
					title: t('dlg.popStash.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.popStash.body', { selector }))}</p>`,
					onOk: async () => mutateAndReload('stashPop', { selector })
				});
			}
		},
		{
			label: t('menu.dropStash'),
			run: () => {
				promptDialog({
					title: t('dlg.dropStash.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.dropStash.body', { selector }))}</p>`,
					onOk: async () => mutateAndReload('stashDrop', { selector })
				});
			}
		},
		{
			label: t('menu.branchFromStash'),
			run: () => {
				promptDialog({
					title: t('dlg.stashBranch.title'),
					bodyHtml: `<label>${escapeHtml(t('dlg.stashBranch.name'))}</label><input id="stBranch" type="text" autofocus>`,
					onOk: async () => {
						const name = fieldValue('stBranch').trim();
						if (!name) return;
						await mutateAndReload('stashBranch', { name, selector });
					}
				});
			}
		},
		{ separator: true },
		{ label: t('menu.copyStashName'), run: () => copyText(selector, t('copy.stash')) }
	]);
}

export function openHeadMenu(ev: MouseEvent, name: string) {
	showMenu(ev.clientX, ev.clientY, [
		{ label: t('menu.checkoutBranch', { name }), run: runOrError(() => mutateAndReload('checkout', { target: name })) },
		{ label: t('menu.renameBranch'), run: () => renameBranchDialog(name) },
		{
			label: t('menu.deleteBranch'),
			run: () => {
				promptDialog({
					title: t('dlg.deleteBranch.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.deleteBranch.body', { name }))}</p><label><input id="delForce" type="checkbox"> ${escapeHtml(t('dlg.deleteBranch.force'))}</label>`,
					onOk: async () =>
						mutateAndReload('deleteBranch', { name, force: fieldChecked('delForce') })
				});
			}
		},
		{ label: t('menu.mergeIntoCurrent'), run: () => mergeDialog(name) },
		{ label: t('menu.rebaseOntoBranch'), run: () => rebaseDialog(name) },
		...(app.remotes.length
			? [
					{
						label: t('menu.pushBranch'),
						run: () => {
							promptDialog({
								title: t('dlg.pushBranch.title'),
								bodyHtml: `<label>${escapeHtml(t('dlg.pushBranch.remote'))}</label>${remoteSelect('pushRemote')}
									<label><input id="pushUp" type="checkbox" checked> ${escapeHtml(t('dlg.pushBranch.setUpstream'))}</label>
									<label><input id="pushForce" type="checkbox"> ${escapeHtml(t('dlg.pushBranch.force'))}</label>`,
								onOk: async () =>
									mutateAndReload('pushBranch', {
										name,
										remote: fieldValue('pushRemote'),
										setUpstream: fieldChecked('pushUp'),
										force: fieldChecked('pushForce')
									})
							});
						}
					}
				]
			: []),
		{ separator: true },
		{ label: t('menu.copyBranchName'), run: () => copyText(name, t('copy.branch')) }
	]);
}

export function openCurrentBranchMenu(ev: MouseEvent, name: string) {
	showMenu(ev.clientX, ev.clientY, [
		{ label: t('menu.renameBranch'), run: () => renameBranchDialog(name) },
		{ separator: true },
		{ label: t('menu.copyBranchName'), run: () => copyText(name, t('copy.branch')) }
	]);
}

export function openRemoteMenu(ev: MouseEvent, fullName: string) {
	const slash = fullName.indexOf('/');
	const remote = slash >= 0 ? fullName.slice(0, slash) : app.remotes[0] || 'origin';
	const branch = slash >= 0 ? fullName.slice(slash + 1) : fullName;
	showMenu(ev.clientX, ev.clientY, [
		{
			label: t('menu.checkoutRemote', { name: fullName }),
			run: runOrError(() => mutateAndReload('checkout', { target: fullName }))
		},
		{
			label: t('menu.deleteRemoteBranch'),
			run: () => {
				promptDialog({
					title: t('dlg.deleteRemoteBranch.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.deleteRemoteBranch.body', { name: fullName }))}</p>`,
					onOk: async () => mutateAndReload('deleteRemoteBranch', { remote, name: branch })
				});
			}
		},
		{
			label: t('menu.fetchIntoLocal'),
			run: () => {
				promptDialog({
					title: t('dlg.fetchIntoLocal.title'),
					bodyHtml: `<label>${escapeHtml(t('dlg.fetchIntoLocal.localBranch'))}</label><input id="filLocal" type="text" value="${escapeHtml(branch)}">
						<label><input id="filForce" type="checkbox"> ${escapeHtml(t('dlg.fetchIntoLocal.force'))}</label>`,
					onOk: async () =>
						mutateAndReload('fetchIntoLocal', {
							remote,
							remoteBranch: branch,
							localBranch: fieldValue('filLocal').trim() || branch,
							force: fieldChecked('filForce')
						})
				});
			}
		},
		{ label: t('menu.mergeIntoCurrent'), run: () => mergeDialog(fullName) },
		{
			label: t('menu.pullIntoCurrent'),
			run: () => {
				promptDialog({
					title: t('dlg.pull.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.pull.body', { name: fullName }))}</p>
						<label><input id="plNoff" type="checkbox"> ${escapeHtml(t('dlg.pull.noFastForward'))}</label>
						<label><input id="plSquash" type="checkbox"> ${escapeHtml(t('dlg.pull.squash'))}</label>`,
					onOk: async () =>
						mutateAndReload('pull', {
							remote,
							branch,
							noFastForward: fieldChecked('plNoff'),
							squash: fieldChecked('plSquash')
						})
				});
			}
		},
		{ separator: true },
		{ label: t('menu.copyBranchName'), run: () => copyText(fullName, t('copy.branch')) }
	]);
}

export function openTagMenu(ev: MouseEvent, name: string, annotated: boolean) {
	showMenu(ev.clientX, ev.clientY, [
		...(annotated
			? [
					{
						label: t('menu.viewDetails'),
						run: async () => {
							try {
								const details = await api(`/api/tag?name=${encodeURIComponent(name)}`);
								promptDialog({
									title: t('dlg.tag.title', { name }),
									bodyHtml: `<pre>${escapeHtml(
										`${t('dlg.tag.object')}${details.tagHash}\n${t('dlg.tag.commit')}${details.commitHash}\n${t('dlg.tag.tagger')}${details.tagger} <${details.email}>\n${t('dlg.tag.date')}${formatDate(details.date)}\n\n${details.message}`
									)}</pre>`,
									onOk: async () => {}
								});
							} catch (err) {
								showError(err.message);
							}
						}
					}
				]
			: []),
		{
			label: t('menu.deleteTag'),
			run: () => {
				promptDialog({
					title: t('dlg.deleteTag.title'),
					bodyHtml: `<p>${escapeHtml(t('dlg.deleteTag.body', { name }))}</p>
						${app.remotes.length ? `<label>${escapeHtml(t('dlg.deleteTag.alsoRemote'))}</label>${remoteSelect('delTagRemote', t('dlg.deleteTag.localOnly'))}` : ''}`,
					onOk: async () =>
						mutateAndReload('deleteTag', {
							name,
							remote: fieldValue('delTagRemote') || ''
						})
				});
			}
		},
		...(app.remotes.length
			? [
					{
						label: t('menu.pushTag'),
						run: () => {
							promptDialog({
								title: t('dlg.pushTag.title'),
								bodyHtml: `<label>${escapeHtml(t('dlg.pushTag.remote'))}</label>${remoteSelect('pushTagRemote')}`,
								onOk: async () =>
									mutateAndReload('pushTag', {
										name,
										remote: fieldValue('pushTagRemote')
									})
							});
						}
					}
				]
			: []),
		{ separator: true },
		{ label: t('menu.copyTagName'), run: () => copyText(name, t('copy.tag')) }
	]);
}

export function openFileMenu(ev: MouseEvent, file: FileChange, fromHash: string | null, toHash: string | null) {
	showMenu(ev.clientX, ev.clientY, [
		{ label: t('menu.viewDiff'), run: () => openDiff(file, fromHash, toHash) },
		{
			label: t('menu.viewFileAtRevision'),
			run: () => openFileAtRevision(file, toHash)
		},
		{ label: t('menu.copyFilePath'), run: () => copyText(file.newFilePath, t('copy.path')) }
	]);
}
