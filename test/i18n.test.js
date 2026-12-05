import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LOCALE, LOCALES, MESSAGES, normalizeLocale, translate } from '../dist/i18n.js';

describe('i18n catalogue', () => {
	it('ships every locale with the same keys as English', () => {
		const reference = Object.keys(MESSAGES[DEFAULT_LOCALE]).sort();
		for (const locale of LOCALES) {
			assert.deepEqual(Object.keys(MESSAGES[locale]).sort(), reference, `${locale} keys drifted`);
		}
	});

	it('has no empty translations and keeps placeholders in sync', () => {
		const placeholders = (text) => (text.match(/\{\w+\}/g) || []).sort();
		for (const [key, en] of Object.entries(MESSAGES[DEFAULT_LOCALE])) {
			assert.ok(en.trim(), `en ${key} is empty`);
			for (const locale of LOCALES) {
				if (locale === DEFAULT_LOCALE) continue;
				const value = MESSAGES[locale][key];
				assert.ok(value.trim(), `${locale} ${key} is empty`);
				assert.deepEqual(placeholders(value), placeholders(en), `${locale} ${key} placeholders drifted`);
			}
		}
	});

	it('interpolates parameters and leaves unknown ones intact', () => {
		assert.equal(translate('en', 'commit.uncommitted', { count: 3 }), 'Uncommitted Changes (3)');
		assert.equal(translate('zh-CN', 'commit.uncommitted', { count: 3 }), '未提交的改动（3）');
		assert.equal(translate('zh-CN', 'menu.checkoutBranch', { name: 'main' }), '切换到分支“main”');
		assert.equal(translate('en', 'commit.uncommitted', {}), 'Uncommitted Changes ({count})');
	});

	it('falls back to English for unknown keys and locales', () => {
		assert.equal(translate('zh-CN', 'nope.missing'), 'nope.missing');
		assert.equal(translate('fr', 'cdv.list'), 'List');
	});

	it('normalizes browser languages to a supported locale', () => {
		assert.equal(normalizeLocale('zh-CN'), 'zh-CN');
		assert.equal(normalizeLocale('zh'), 'zh-CN');
		assert.equal(normalizeLocale('zh_TW'), 'zh-CN');
		assert.equal(normalizeLocale('en-GB'), 'en');
		assert.equal(normalizeLocale('ja-JP'), 'en');
		assert.equal(normalizeLocale(''), 'en');
		assert.equal(normalizeLocale(null), 'en');
	});
});
