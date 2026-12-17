import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { parsePartialJson } from '../shared/partial-json.js';
import { createSseParser, formatSseEvent, readSseStream } from '../shared/sse.js';

describe('parsePartialJson', () => {
  const full = JSON.stringify({
    title: 'Cells "and" more é',
    cards: [{ question: 'What is \\ a cell?', answer: 'Unit\nof life' }, { question: 'Q2', answer: 'A2' }],
    n: -12.5e3,
    ok: true,
    nothing: null,
    tags: ['a', 'b', [1, 2]],
    empty: {}
  }, null, 1);

  test('every prefix of a document parses to something once it has started', () => {
    for (let i = 2; i <= full.length; i += 1) {
      const value = parsePartialJson(full.slice(0, i));
      assert.notEqual(value, undefined, `prefix ${i}: ${JSON.stringify(full.slice(0, i))}`);
    }
  });

  test('a complete document parses exactly', () => {
    assert.deepEqual(parsePartialJson(full), JSON.parse(full));
  });

  test('keeps a partial string value, drops a partial key', () => {
    assert.deepEqual(parsePartialJson('{"title":"Hel'), { title: 'Hel' });
    assert.deepEqual(parsePartialJson('{"a":1,"ti'), { a: 1 });
    assert.deepEqual(parsePartialJson('{"a":1,"title":'), { a: 1 });
  });

  test('keeps the last complete string in an array', () => {
    assert.deepEqual(parsePartialJson('["a","b"'), ['a', 'b']);
  });

  test('waits for numbers and literals to finish', () => {
    assert.deepEqual(parsePartialJson('{"n":12'), {});
    assert.deepEqual(parsePartialJson('{"n":12,'), { n: 12 });
    assert.deepEqual(parsePartialJson('{"ok":tr'), {});
  });

  test('cuts unfinished escapes cleanly', () => {
    assert.deepEqual(parsePartialJson('{"a":"x\\'), { a: 'x' });
    assert.deepEqual(parsePartialJson('{"a":"x\\u00'), { a: 'x' });
    assert.deepEqual(parsePartialJson('{"a":"x\\\\'), { a: 'x\\' });
  });

  test('returns undefined for empty or non-string input', () => {
    assert.equal(parsePartialJson(''), undefined);
    assert.equal(parsePartialJson('   '), undefined);
    assert.equal(parsePartialJson(null), undefined);
  });
});

describe('SSE parser', () => {
  test('handles events split across chunks and mixed line endings', () => {
    const events = [];
    const parser = createSseParser((e) => events.push(e));
    const raw = ': comment\n' + formatSseEvent('delta', { text: 'a\nb' }) + 'data: plain\r\n\r\n' + 'event: done\rdata: {}\r\r';
    for (const ch of raw) parser.feed(ch);
    parser.end();
    assert.deepEqual(events, [
      { event: 'delta', data: '{"text":"a\\nb"}' },
      { event: 'message', data: 'plain' },
      { event: 'done', data: '{}' }
    ]);
  });

  test('joins multi-line data and flushes a final unterminated event', () => {
    const events = [];
    const parser = createSseParser((e) => events.push(e));
    parser.feed('data: one\ndata: two');
    parser.end();
    assert.deepEqual(events, [{ event: 'message', data: 'one\ntwo' }]);
  });

  test('readSseStream reads a byte stream with split UTF-8 characters', async () => {
    const bytes = new TextEncoder().encode(formatSseEvent('delta', { text: 'café ✓' }));
    const stream = new ReadableStream({
      start(c) {
        for (const b of bytes) c.enqueue(new Uint8Array([b]));
        c.close();
      }
    });
    const events = [];
    await readSseStream(stream, (e) => events.push(JSON.parse(e.data)));
    assert.deepEqual(events, [{ text: 'café ✓' }]);
  });
});
