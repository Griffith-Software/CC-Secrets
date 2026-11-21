'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { maskDeep, masker } = require('../scripts/lib/mask');

const values = { DEMO_KEY: 'made-up-key-12345', DEMO_LONG: 'made-up-key-12345-and-more', TINY: 'abc' };

test('values inside any shape of output are replaced by their names', () => {
  const input = { stdout: 'key is made-up-key-12345\n', stderr: '', nested: [{ text: 'x made-up-key-12345-and-more y' }], code: 0, ok: true };
  const { value, changed } = maskDeep(input, values);
  assert.equal(changed, true);
  assert.deepEqual(value, { stdout: 'key is [DEMO_KEY]\n', stderr: '', nested: [{ text: 'x [DEMO_LONG] y' }], code: 0, ok: true });
});

test('output without a value comes back untouched, and short values are left alone', () => {
  const input = { stdout: 'abc and nothing else' };
  const out = maskDeep(input, values);
  assert.equal(out.changed, false);
  assert.equal(out.value, input);
});

test('a value split across pieces of a stream is still caught', () => {
  const text = 'start made-up-key-12345 middle made-up-key-12345-and-more end';
  for (let size = 1; size <= 9; size++) {
    const mask = masker(values);
    let out = '';
    for (let i = 0; i < text.length; i += size) out += mask.push(text.slice(i, i + size));
    out += mask.end();
    assert.equal(out, 'start [DEMO_KEY] middle [DEMO_LONG] end', `pieces of ${size}`);
  }
});

test('a stream with no secrets passes straight through', () => {
  const mask = masker({});
  assert.equal(mask.push('hello ') + mask.push('world') + mask.end(), 'hello world');
});

test('a value is caught escaped for XML, JSON or a URL, and in base64', () => {
  const v = { DEMO_PW: 'made-up&value<99' };
  const cases = [
    ['PowerShell error XML', '<S S="Error">made-up&amp;value&lt;99_x000D__x000A_</S>'],
    ['PowerShell 5.1 JSON', '{"pw":"made-up\\u0026value\\u003c99"}'],
    ['JSON', '{"pw":"made-up\u0026value\u003c99"}'],
    ['URL', 'https://x.test/?pw=made-up%26value%3C99'],
  ];
  for (const [label, text] of cases) {
    const out = maskDeep(text, v).value;
    assert.ok(!/value/.test(out.replace(/\[DEMO_PW\]/g, '')), `${label}: ${out}`);
    assert.match(out, /\[DEMO_PW\]/, label);
  }
  // curl -v with Basic auth prints base64 of "user:password".
  for (const user of ['u', 'us', 'use']) {
    const header = `Authorization: Basic ${Buffer.from(`${user}:made-up&value<99`).toString('base64')}`;
    assert.match(maskDeep(header, v).value, /\[DEMO_PW\]/, `after "${user}:"`);
  }
  const stream = masker(v);
  assert.equal(stream.push('x made-up&amp;val') + stream.push('ue&lt;99 y') + stream.end(), 'x [DEMO_PW] y');
});
