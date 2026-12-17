/**
 * Embed mode: Alma's sidebar mounts the UI with `?embed=alma` and optionally
 * `?theme=dark|light`. Both are reflected on `<html>` so CSS can target them.
 */
export type EmbedMode = 'alma' | 'cindy' | null;

const EMBED_ATTR = 'data-embed';

function searchParams(): URLSearchParams {
	try {
		return new URLSearchParams(window.location.search);
	} catch {
		return new URLSearchParams();
	}
}

export function embedMode(): EmbedMode {
	const attr = typeof document === 'undefined' ? null : document.documentElement.getAttribute(EMBED_ATTR);
	if (attr === 'alma' || attr === 'cindy') return attr;
	const value = (searchParams().get('embed') || '').toLowerCase();
	return value === 'alma' || value === 'cindy' ? value : null;
}

/** Theme requested by the URL, if any. Only `light` and `dark` are honoured. */
export function queryTheme(): 'light' | 'dark' | null {
	const value = (searchParams().get('theme') || '').toLowerCase();
	return value === 'light' || value === 'dark' ? value : null;
}

export function applyEmbedMode(): EmbedMode {
	const mode = embedMode();
	const root = document.documentElement;
	if (mode) root.setAttribute(EMBED_ATTR, mode);
	else root.removeAttribute(EMBED_ATTR);
	return mode;
}
