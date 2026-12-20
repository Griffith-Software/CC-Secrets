'use strict';
// The desktop app's record of a chat, including a chat that is just starting.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const desktop = require('../scripts/lib/desktop');
const { world, desktopChat, where, cli, save, hook, canKeepKey, PLUGIN, SESSION, SESSION_START, PROMPT_CHECK, POST_TOOL } = require('./helpers');

// The variables the desktop app sets for the Claude Code it starts.
function appEnv(w, local = 'local_1') {
  return {
    ...w.env,
    CLAUDE_CODE_ENTRYPOINT: 'claude-desktop',
    CLAUDE_CODE_SESSION_ID: SESSION,
    CLAUDE_CODE_HOST_SESSION_ID: local,
    CLAUDE_CODE_ACCOUNT_UUID: 'acct',
    CLAUDE_CODE_ORGANIZATION_UUID: 'org',
  };
}

function recordFile(w, local = 'local_1') {
  return path.join(w.desktop, 'claude-code-sessions', 'acct', 'org', `${local}.json`);
}

test('a known chat is found with its name and sidebar group', (t) => {
  const w = world(t);
  desktopChat(w, { title: 'Billing work', group: 'cg-apps' });
  const info = desktop.lookup(SESSION, { env: appEnv(w) });
  assert.equal(info.title, 'Billing work');
  assert.deepEqual(info.group, { id: 'cg-apps', name: 'Apps' });
  assert.equal(info.warning, undefined);
});

test('a chat whose record does not have its session ID yet is still found, with no warning', (t) => {
  const w = world(t);
  desktopChat(w, { title: null, group: 'cg-web' });
  const file = recordFile(w);
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete record.cliSessionId;
  fs.writeFileSync(file, JSON.stringify(record));
  const info = desktop.lookup(SESSION, { env: appEnv(w) });
  assert.equal(info.warning, undefined);
  assert.equal(info.recordFile, file);
  assert.deepEqual(info.group, { id: 'cg-web', name: 'Websites' });
});

test('a chat whose record is not written yet uses its folder, with no warning', (t) => {
  const w = world(t);
  desktopChat(w, { local: 'local_other', sessionId: '99999999-2222-3333-4444-555555555555' });
  assert.equal(desktop.lookup(SESSION, { env: appEnv(w, 'local_new') }), null);
});

test('a record that names another chat is not taken for this one', (t) => {
  const w = world(t);
  desktopChat(w, { local: 'local_1', sessionId: '99999999-2222-3333-4444-555555555555', title: 'Other chat' });
  // Started from inside another chat (its shell): the variables are that chat's.
  const env = { ...appEnv(w), CLAUDE_CODE_SESSION_ID: '99999999-2222-3333-4444-555555555555' };
  assert.equal(desktop.lookup(SESSION, { env }), null);
});

test('inside the app, a chat with no record anywhere still gets the warning', (t) => {
  const w = world(t);
  desktopChat(w, { local: 'local_other', sessionId: '99999999-2222-3333-4444-555555555555' });
  const env = { ...appEnv(w, 'local_new'), CLAUDE_CODE_SESSION_ID: '' };
  assert.match(desktop.lookup(SESSION, { env }).warning, /couldn't find the desktop app's record/);
});

test('outside the app, the name a hook is given is saved for the panel and the command line', (t) => {
  const w = world(t);
  const title = () => JSON.parse(cli(w, ['list', '--json']).out).chatTitle;
  assert.equal(title(), null);
  hook(SESSION_START, w, { session_id: SESSION, cwd: w.root, session_title: 'First Name' });
  assert.equal(title(), 'First Name');
  assert.match(cli(w, ['list', '--no-snapshot']).out, /^this chat \(First Name\):/);
  // Renamed in the chat: picked up before the next message.
  hook(PROMPT_CHECK, w, { session_id: SESSION, cwd: w.root, session_title: 'Second  Name' });
  assert.equal(title(), 'Second Name');
  // Other hooks aren't given the name, and don't lose it.
  hook(POST_TOOL, w, { session_id: SESSION, cwd: w.root, tool_name: 'Read', tool_response: 'x' });
  assert.equal(title(), 'Second Name');
  // Another chat doesn't get it.
  assert.equal(JSON.parse(cli(w, ['list', '--json'], { session: '99999999-2222-3333-4444-555555555555' }).out).chatTitle, null);
});

test("the desktop app's name for a chat comes before the one a hook is given", (t) => {
  const w = world(t);
  desktopChat(w, { title: 'In the App' });
  assert.equal(where(w, { sessionTitle: 'From a Hook' }).chatTitle, 'In the App');
});

test("the chat's transcript is never opened", (t) => {
  const w = world(t);
  const file = path.join(w.base, 'chat.jsonl');
  fs.writeFileSync(file, `${JSON.stringify({ type: 'custom-title', customTitle: 'In the Transcript' })}\n`);
  for (const script of [SESSION_START, PROMPT_CHECK]) hook(script, w, { session_id: SESSION, cwd: w.root, transcript_path: file });
  assert.equal(JSON.parse(cli(w, ['list', '--json']).out).chatTitle, null);
  for (const dir of ['scripts', 'scripts/lib', 'hooks']) {
    for (const name of fs.readdirSync(path.join(PLUGIN, dir)).filter((n) => /\.(js|tsx|json)$/.test(n))) {
      assert.doesNotMatch(fs.readFileSync(path.join(PLUGIN, dir, name), 'utf8'), /transcript_?path|\.jsonl/i, name);
    }
  }
});

test('a name version 1.0.0 saved is kept', (t) => {
  const w = world(t);
  const file = path.join(w.home, '.sessions', `${SESSION}.cache.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ transcript: { file: 'C:/x/chat.jsonl', offset: 12, title: 'Old Name' } }));
  assert.equal(where(w).chatTitle, 'Old Name');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { title: 'Old Name' });
  assert.equal(where(w).chatTitle, 'Old Name');
});

test('saved secrets stay with their chat when its name changes', { skip: !canKeepKey }, (t) => {
  const w = world(t);
  save(w, 'DEMO_API_KEY', 'made-up-value-abc123', 'chat');
  for (const name of [undefined, 'One Name', 'Another Name']) {
    const out = hook(SESSION_START, w, { session_id: SESSION, cwd: w.root, session_title: name });
    assert.match(out.systemMessage, /1 secret available/);
  }
  assert.deepEqual(fs.readdirSync(path.join(w.home, 'chats')), [`${SESSION}.json`]);
});

test('the desktop record found once is looked up directly next time', (t) => {
  const w = world(t);
  desktopChat(w, { title: 'Billing work', group: 'cg-apps' });
  assert.equal(where(w).chatTitle, 'Billing work');
  const cache = JSON.parse(fs.readFileSync(path.join(w.home, '.sessions', `${SESSION}.cache.json`), 'utf8'));
  assert.equal(cache.record, recordFile(w));
  assert.equal(where(w).project.name, 'Apps');
});
