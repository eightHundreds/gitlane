import { queryTheme } from './embed';

const STORAGE_KEY = 'gitlane-theme';

/**
 * `?theme=` overrides the saved/system theme for the initial paint (Alma passes
 * the app theme this way). Any explicit toggle clears it so the user's choice
 * wins from then on.
 */
let queryOverride = queryTheme();

export function resolvedTheme(): 'light' | 'dark' {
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

export function applyTheme(theme = resolvedTheme()) {
	document.documentElement.setAttribute('data-theme', theme);
	document.documentElement.style.colorScheme = theme;
	window.monaco?.editor?.setTheme(monacoThemeName(theme));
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

export function initTheme() {
	applyTheme();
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
