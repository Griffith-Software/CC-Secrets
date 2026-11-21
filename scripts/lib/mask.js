'use strict';
// Takes secret values out of text before Claude reads it: each value becomes
// [NAME], in its plain form and in the escaped and encoded forms commands
// commonly print it in (see forms()). A value changed some other way (split,
// reversed, hashed) isn't recognised. Very short values are left alone, because masking every "1234"
// would wreck ordinary output and such a value protects nothing.

const MIN_LENGTH = 6;

// The shortest piece of a value's base64 that is masked: shorter pieces turn
// up by chance in ordinary base64.
const MIN_BASE64 = 8;

const XML = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const XML_NUMERIC = { '"': '&#34;', "'": '&#39;' };

// The base64 of a value, where it sits inside a longer base64 text (as in
// "Authorization: Basic <base64 of user:password>"): for each of the three
// ways it can line up, the characters made only from the value's own bytes.
function base64Pieces(value) {
  const bytes = Buffer.from(value, 'utf8');
  const out = [];
  for (let lead = 0; lead < 3; lead++) {
    const padded = Buffer.concat([Buffer.alloc(lead), bytes]).toString('base64');
    const first = lead ? 1 : 0; // the first group holds the lead bytes
    const last = Math.floor((lead + bytes.length) / 3); // groups after this hold bytes that follow
    if (last > first) out.push(padded.slice(first * 4, last * 4));
  }
  // The whole value on its own, with its padding.
  out.push(bytes.toString('base64'));
  return out.filter((piece) => piece.length >= MIN_BASE64);
}

// Every way a value is likely to be printed: as it is, escaped for XML or
// HTML (PowerShell's error stream is XML when it is redirected), escaped for
// JSON (with <, >, & and ' as \u escapes too, as PowerShell 5.1 writes them),
// URL-encoded, and as base64.
function forms(value) {
  const out = new Set([value]);
  const xml = value.replace(/[&<>"']/g, (c) => XML[c]);
  out.add(xml);
  out.add(value.replace(/[&<>"']/g, (c) => XML_NUMERIC[c] || XML[c]));
  out.add(value.replace(/[&<>]/g, (c) => XML[c]));
  const json = JSON.stringify(value).slice(1, -1);
  out.add(json);
  const unicode = json.replace(/[<>&']/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  out.add(unicode);
  out.add(unicode.replace(/\\u([0-9a-f]{4})/g, (_, hex) => `\\u${hex.toUpperCase()}`));
  const url = encodeURIComponent(value);
  out.add(url);
  out.add(url.replace(/%20/g, '+'));
  for (const piece of base64Pieces(value)) out.add(piece);
  return [...out];
}

// [[text, name]], longest first, so a value that contains another is masked
// whole.
function pairs(values) {
  const list = [];
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string' || value.length < MIN_LENGTH) continue;
    for (const form of forms(value)) list.push([form, name]);
  }
  return list.sort((a, b) => b[0].length - a[0].length);
}

function maskText(text, list) {
  let out = text;
  for (const [value, name] of list) {
    if (out.includes(value)) out = out.split(value).join(`[${name}]`);
  }
  return out;
}

// Masks every string inside a value of any shape. Returns { value, changed };
// an untouched input comes back as the same object.
function maskDeep(input, values) {
  const list = pairs(values);
  let changed = false;
  const walk = (node) => {
    if (typeof node === 'string') {
      const masked = maskText(node, list);
      if (masked !== node) changed = true;
      return masked;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node && typeof node === 'object') {
      const out = {};
      for (const [key, value] of Object.entries(node)) out[key] = walk(value);
      return out;
    }
    return node;
  };
  if (!list.length) return { value: input, changed: false };
  const value = walk(input);
  return { value: changed ? value : input, changed };
}

// Masks text that arrives in pieces (a running command's output). A value
// split across two pieces is still caught: the end of what has arrived is
// held back until enough follows to know it isn't the start of a value.
//   const m = masker(values); out += m.push(piece); ...; out += m.end()
function masker(values) {
  const list = pairs(values);
  const hold = list.length ? list[0][0].length - 1 : 0;
  let pending = '';
  return {
    push(piece) {
      pending += piece;
      // A value that starts before `cut` has room to have arrived whole, even
      // the longest, so what is decided there is final.
      const cut = pending.length - hold;
      let out = '';
      let at = 0;
      while (at < cut) {
        let first = -1;
        let match = null;
        for (const pair of list) {
          const index = pending.indexOf(pair[0], at);
          // Longest first, so on a tie the longer value keeps the place.
          if (index !== -1 && (first === -1 || index < first)) {
            first = index;
            match = pair;
          }
        }
        if (!match || first >= cut) {
          out += pending.slice(at, cut);
          at = cut;
          break;
        }
        out += `${pending.slice(at, first)}[${match[1]}]`;
        at = first + match[0].length;
      }
      pending = pending.slice(at);
      return out;
    },
    end() {
      const rest = maskText(pending, list);
      pending = '';
      return rest;
    },
  };
}

module.exports = { MIN_LENGTH, maskDeep, masker, forms };
