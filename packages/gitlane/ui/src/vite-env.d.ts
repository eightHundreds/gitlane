/// <reference types="svelte" />
/// <reference types="vite/client" />

interface Window {
	require?: ((deps: string[], cb: () => void, errback?: (err: unknown) => void) => void) & {
		config: (config: { paths: Record<string, string> }) => void;
		reset?: () => void;
	};
	__monacoLoader?: Promise<{ base: string; monaco: NonNullable<Window['monaco']> }>;
	__monacoCdnBase?: string;
	__monacoCdnError?: string;
	monaco?: {
		editor: {
			defineTheme: (name: string, def: unknown) => void;
			setTheme: (name: string) => void;
			create: (el: HTMLElement, opts: Record<string, unknown>) => { dispose: () => void; layout: () => void };
			createDiffEditor: (el: HTMLElement, opts: Record<string, unknown>) => {
				dispose: () => void;
				layout: () => void;
				setModel: (m: unknown) => void;
			};
			createModel: (value: string, lang: string) => { dispose: () => void };
			getModels?: () => { getValue: () => string }[];
		};
	};
	MonacoEnvironment?: { getWorkerUrl: () => string };
}
