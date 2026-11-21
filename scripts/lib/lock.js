'use strict';
// One change to the store at a time. The panel and Claude can both save at
// once; without this, the second write could drop the first one's secret, or
// two first saves could each make a key.
//
//   withLock(home, () => { ...read, change, write... })
//
// The lock is the file <home>/.lock, made with 'wx' so only one process gets
// it. A lock older than STALE_MS was left by a process that died and is taken
// over. Calls nest within one process.

const fs = require('node:fs');
const path = require('node:path');
const { SecretsError } = require('./where');

const WAIT_MS = 10000;
const STALE_MS = 30000;
const held = new Map(); // home -> depth

function pause(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function take(file) {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    try {
      fs.closeSync(fs.openSync(file, 'wx'));
      return;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    try {
      if (Date.now() - fs.statSync(file).mtimeMs > STALE_MS) {
        fs.rmSync(file, { force: true });
        continue;
      }
    } catch {
      continue; // released just now
    }
    if (Date.now() > until) throw new SecretsError('CC Secrets is busy with another change. Try again in a moment.');
    pause(25 + Math.floor(Math.random() * 25));
  }
}

function withLock(home, fn) {
  const key = path.resolve(home);
  const depth = held.get(key) || 0;
  const file = path.join(key, '.lock');
  if (!depth) {
    fs.mkdirSync(key, { recursive: true });
    take(file);
  }
  held.set(key, depth + 1);
  try {
    return fn();
  } finally {
    if (depth) held.set(key, depth);
    else {
      held.delete(key);
      fs.rmSync(file, { force: true });
    }
  }
}

module.exports = { withLock };
