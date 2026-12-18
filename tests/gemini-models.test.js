import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  BYOK_MODEL_CATALOG,
  DEFAULT_BYOK_MODEL,
  LEGACY_BYOK_MODEL_MIGRATIONS,
  MODEL_PREFERENCE_STORAGE_KEY,
  isSupportedByokModel,
  normalizeByokModelPreference,
  loadByokModelPreference,
  saveByokModelPreference,
  normalizeGuestModelId,
  getThinkingConfigForModel,
  THINKING_LEVEL_BY_MODEL,
  formatGuestModelNote
} from '../shared/gemini-models.js';

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    writes: [],
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) { this.writes.push([key, value]); map.set(key, String(value)); }
  };
}

describe('BYOK model catalog', () => {
  test('offers exactly the three curated models, in order, with their labels', () => {
    assert.deepEqual(
      BYOK_MODEL_CATALOG.map(m => [m.id, m.label]),
      [
        ['gemini-3.5-flash-lite', 'Gemini 3.5 Flash-Lite — economical'],
        ['gemini-3.8-flash', 'Gemini 3.8 Flash — more capable'],
        ['gemini-4-hydrogen', 'Gemini 4 Hydrogen — newer generation']
      ]
    );
  });

  test('default is Flash-Lite and is part of the catalog', () => {
    assert.equal(DEFAULT_BYOK_MODEL, 'gemini-3.5-flash-lite');
    assert.ok(isSupportedByokModel(DEFAULT_BYOK_MODEL));
  });

  test('catalog is frozen', () => {
    assert.ok(Object.isFrozen(BYOK_MODEL_CATALOG));
    assert.ok(Object.isFrozen(BYOK_MODEL_CATALOG[0]));
  });

  test('every migration target is a catalog model', () => {
    for (const target of Object.values(LEGACY_BYOK_MODEL_MIGRATIONS)) {
      assert.ok(isSupportedByokModel(target), target);
    }
  });

  test('every catalog model has a documented thinking level, never MINIMAL except Flash-Lite', () => {
    for (const { id } of BYOK_MODEL_CATALOG) {
      assert.ok(THINKING_LEVEL_BY_MODEL[id], id);
    }
    assert.equal(THINKING_LEVEL_BY_MODEL['gemini-3.5-flash-lite'], 'MINIMAL');
    assert.equal(THINKING_LEVEL_BY_MODEL['gemini-3.8-flash'], 'LOW');
    assert.equal(THINKING_LEVEL_BY_MODEL['gemini-4-hydrogen'], 'LOW');
  });

  test('index.html static selector options match the catalog (and default is selected)', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const select = html.match(/<select id="model-selector"[^>]*>([\s\S]*?)<\/select>/);
    assert.ok(select, 'model selector present');
    const options = [...select[1].matchAll(/<option value="([^"]+)"( selected)?>([^<]+)<\/option>/g)];
    assert.deepEqual(options.map(o => [o[1], o[3]]), BYOK_MODEL_CATALOG.map(m => [m.id, m.label]));
    assert.deepEqual(options.filter(o => o[2]).map(o => o[1]), [DEFAULT_BYOK_MODEL]);
  });
});

describe('BYOK preference normalization and migration', () => {
  test('preserves supported selections', () => {
    for (const { id } of BYOK_MODEL_CATALOG) {
      assert.equal(normalizeByokModelPreference(id), id);
    }
  });

  test('migrates legacy values', () => {
    assert.equal(normalizeByokModelPreference('gemini-2.5-flash'), 'gemini-3.5-flash-lite');
    assert.equal(normalizeByokModelPreference('gemini-1.5-flash'), 'gemini-3.5-flash-lite');
    assert.equal(normalizeByokModelPreference('gemini-2.5-pro'), 'gemini-3.8-flash');
    assert.equal(normalizeByokModelPreference('gemini-3.5-flash'), 'gemini-3.8-flash');
  });

  test('missing, unknown or malformed values use the default', () => {
    for (const raw of [null, undefined, '', '   ', 'gemini-99-ultra', 'GEMINI-3.8-FLASH', '{"x":1}', 42, {}, [], 'gemini-3.8-flash?key=x', 'toString', '__proto__', 'constructor']) {
      assert.equal(normalizeByokModelPreference(raw), DEFAULT_BYOK_MODEL, String(raw));
    }
  });

  test('tolerates surrounding whitespace', () => {
    assert.equal(normalizeByokModelPreference('  gemini-4-hydrogen \n'), 'gemini-4-hydrogen');
  });
});

describe('loadByokModelPreference / saveByokModelPreference', () => {
  test('missing preference: returns and persists the default', () => {
    const storage = createStorage();
    assert.equal(loadByokModelPreference(storage), DEFAULT_BYOK_MODEL);
    assert.deepEqual(storage.writes, [[MODEL_PREFERENCE_STORAGE_KEY, DEFAULT_BYOK_MODEL]]);
  });

  test('supported preference: kept, no rewrite', () => {
    const storage = createStorage({ [MODEL_PREFERENCE_STORAGE_KEY]: 'gemini-3.8-flash' });
    assert.equal(loadByokModelPreference(storage), 'gemini-3.8-flash');
    assert.equal(storage.writes.length, 0);
  });

  for (const [legacy, target] of Object.entries(LEGACY_BYOK_MODEL_MIGRATIONS)) {
    test(`legacy ${legacy}: migrated to ${target} and persisted`, () => {
      const storage = createStorage({ [MODEL_PREFERENCE_STORAGE_KEY]: legacy });
      assert.equal(loadByokModelPreference(storage), target);
      assert.equal(storage.map.get(MODEL_PREFERENCE_STORAGE_KEY), target);
    });
  }

  test('unknown preference: replaced by the default', () => {
    const storage = createStorage({ [MODEL_PREFERENCE_STORAGE_KEY]: 'not-a-model' });
    assert.equal(loadByokModelPreference(storage), DEFAULT_BYOK_MODEL);
    assert.equal(storage.map.get(MODEL_PREFERENCE_STORAGE_KEY), DEFAULT_BYOK_MODEL);
  });

  test('does not touch saved decks or other preferences', () => {
    const storage = createStorage({
      [MODEL_PREFERENCE_STORAGE_KEY]: 'gemini-2.5-pro',
      openstudydeck_history: '[{"id":"deck_1"}]',
      openstudydeck_pref_theme: 'cyber-midnight',
      openstudydeck_pref_context: 'Anatomy'
    });
    loadByokModelPreference(storage);
    saveByokModelPreference(storage, 'gemini-4-hydrogen');
    assert.ok(storage.writes.every(([key]) => key === MODEL_PREFERENCE_STORAGE_KEY));
    assert.equal(storage.map.get('openstudydeck_history'), '[{"id":"deck_1"}]');
    assert.equal(storage.map.get('openstudydeck_pref_theme'), 'cyber-midnight');
    assert.equal(storage.map.get('openstudydeck_pref_context'), 'Anatomy');
  });

  test('throwing or absent storage never breaks loading or saving', () => {
    const throwing = {
      getItem() { throw new Error('denied'); },
      setItem() { throw new Error('denied'); }
    };
    assert.equal(loadByokModelPreference(throwing), DEFAULT_BYOK_MODEL);
    assert.equal(loadByokModelPreference(null), DEFAULT_BYOK_MODEL);
    assert.equal(saveByokModelPreference(throwing, 'gemini-3.8-flash'), 'gemini-3.8-flash');
    assert.equal(saveByokModelPreference(null, 'bogus'), DEFAULT_BYOK_MODEL);
  });

  test('save persists the normalized value', () => {
    const storage = createStorage();
    assert.equal(saveByokModelPreference(storage, 'gemini-1.5-flash'), 'gemini-3.5-flash-lite');
    assert.equal(storage.map.get(MODEL_PREFERENCE_STORAGE_KEY), 'gemini-3.5-flash-lite');
  });
});

describe('guest model ID validation', () => {
  test('trims and accepts plain model IDs', () => {
    assert.equal(normalizeGuestModelId('gemini-3.5-flash-lite'), 'gemini-3.5-flash-lite');
    assert.equal(normalizeGuestModelId('  gemini-3.5-flash-lite\n'), 'gemini-3.5-flash-lite');
    assert.equal(normalizeGuestModelId('gemini-2.5-flash-preview-09-2025'), 'gemini-2.5-flash-preview-09-2025');
  });

  test('rejects missing or malformed values', () => {
    for (const raw of [
      undefined, null, '', '   ', 42, {},
      'models/gemini-3.5-flash-lite',
      '../gemini-3.5-flash-lite',
      'gemini-3.5-flash-lite:generateContent',
      'gemini-3.5-flash-lite?key=abc',
      'gemini 3.5 flash lite',
      'Gemini-3.5-Flash-Lite',
      '-gemini',
      'gemini/3.5',
      'g'.repeat(200)
    ]) {
      assert.equal(normalizeGuestModelId(raw), null, String(raw));
    }
  });
});

describe('getThinkingConfigForModel', () => {
  test('uses documented levels and never MINIMAL for 3.8 Flash or Hydrogen', () => {
    assert.deepEqual(getThinkingConfigForModel('gemini-3.5-flash-lite'), { thinkingLevel: 'MINIMAL' });
    assert.deepEqual(getThinkingConfigForModel('gemini-3.8-flash'), { thinkingLevel: 'LOW' });
    assert.deepEqual(getThinkingConfigForModel('gemini-4-hydrogen'), { thinkingLevel: 'LOW' });
  });

  test('unknown models get no explicit thinking config', () => {
    assert.equal(getThinkingConfigForModel('test-guest-model'), null);
    assert.equal(getThinkingConfigForModel('toString'), null);
    assert.equal(getThinkingConfigForModel(undefined), null);
  });
});

describe('formatGuestModelNote', () => {
  test('names the configured model', () => {
    assert.match(formatGuestModelNote('gemini-3.5-flash-lite'), /^Guest model: gemini-3\.5-flash-lite\b/);
    assert.match(formatGuestModelNote('gemini-3.5-flash-lite'), /configured to request/);
  });

  test('neutral message when absent or invalid', () => {
    for (const raw of [null, undefined, '', 'bad id/../x']) {
      const note = formatGuestModelNote(raw);
      assert.ok(!note.startsWith('Guest model:'), note);
      assert.match(note, /unavailable/);
    }
  });

  test('index.html default guest note matches the unavailable message', () => {
    const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
    const note = html.match(/<p class="field-hint" id="model-selector-guest-note"[^>]*>([^<]*)<\/p>/);
    assert.ok(note);
    assert.equal(note[1], formatGuestModelNote(null));
  });
});
