/**
 * Public surface of `@gitlane/alma-plugin`.
 *
 * Alma imports `dist/main.js` (see `manifest.main`) and calls `activate()`; the
 * other exports exist so tests and hosts can drive the pieces directly.
 */
export {
	activate,
	readConfig,
	COMMAND_IDS,
	TOOL_ID,
	STATUS_BAR_ID,
	PLUGIN_ID,
	MANUAL_ENTRY_LABEL
} from './main.js';
export type { GitlaneConfig, OpenResult, RefreshResult, StopResult } from './main.js';

export { AlmaApiClient, DEFAULT_ALMA_API_URL, message } from './alma-client.js';
export type { AlmaApiClientOptions, AlmaThread, AlmaWorkspace, FetchLike, NavigateOptions } from './alma-client.js';

export {
	GitlaneServerManager,
	buildEmbedUrl,
	getRepoInfo,
	gitlaneBinary,
	resolveRepo
} from './server-manager.js';
export type {
	GitlaneServer,
	GitlaneServerManagerOptions,
	PluginLogger,
	StartedServer,
	ThemeName,
	ThemeSource
} from './server-manager.js';
