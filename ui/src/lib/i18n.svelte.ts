import { DEFAULT_LOCALE, isLocale, normalizeLocale, translate, type Locale } from '@gitlane/i18n';

const STORAGE_KEY = 'gitlane-locale';

function readLocale(): Locale {
	try {
		const stored = localStorage.getItem(STORAGE_KEY);
		if (isLocale(stored)) return stored;
	} catch {
		/* private mode */
	}
	const languages = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
	return normalizeLocale(languages[0]) || DEFAULT_LOCALE;
}

export const i18n = $state({ locale: readLocale() as Locale });

export function t(key: string, params?: Record<string, string | number>) {
	return translate(i18n.locale, key, params);
}

function syncDocumentLocale(locale: Locale) {
	if (typeof document === 'undefined') return;
	document.documentElement.lang = locale === 'zh-CN' ? 'zh-CN' : 'en';
}

export function setLocale(locale: Locale) {
	i18n.locale = locale;
	try {
		localStorage.setItem(STORAGE_KEY, locale);
	} catch {
		/* private mode */
	}
	syncDocumentLocale(locale);
}

export function initLocale() {
	syncDocumentLocale(i18n.locale);
}
