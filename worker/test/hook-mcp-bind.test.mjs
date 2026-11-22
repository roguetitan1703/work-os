// The mcp-bind hook (PreToolUse on a Work OS tool): posts { event: 'mcp', tool } with the session token only when the call passes no session;
// prints nothing, never denies. And the unfiled start text carries the session id. An installed copy beside a throwaway worker config; a stub server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-hook-bind-'));
process.env.WORK_OS_HOOK_DIR = path.join(tmp, 'markers');
process.env.WORK_OS_WORKER_DIR = path.join(tmp, 'cfg');
delete process.env.WORK_OS_KEY;
delete process.env.WORK_OS_URL;
const { FILES } = await import('../hooks-install.mjs');
const { WORK_OS_TOOLS, bindHash } = await import('../hook-work-os-tools.mjs');

const TOKEN = 'wst_' + 't'.repeat(43);
const seen = [];
let mode = 'ok'; // ok | hang
const server = http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => {
    seen.push({ url: req.url, auth: req.headers.authorization, body: b ? JSON.parse(b) : {} });
    if (mode === 'hang') return;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
});
server.keepAliveTimeout = 1;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
after(() => { server.closeAllConnections?.(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const home = path.join(tmp, 'w');
fs.mkdirSync(path.join(home, 'hooks'), { recursive: true });
for (const f of FILES) fs.copyFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), path.join(home, 'hooks', f));
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ baseUrl: `http://127.0.0.1:${server.address().port}` }));
const dev = await import(pathToFileURL(path.join(home, 'hooks', 'hook.mjs')).href);
const lib = await import(pathToFileURL(path.join(home, 'hooks', 'hook-lib.mjs')).href);

const call = (input) => dev.main('mcp-bind', JSON.stringify(input));
const input = (extra = {}) => ({ session_id: 'bind-1', hook_event_name: 'PreToolUse', tool_name: 'mcp__work-os__set_doing', tool_input: { task: 12 }, ...extra });

test('mcp-bind is a sync PreToolUse row for the Work OS tools, local only', () => {
  const row = lib.EVENTS.find((e) => e.event === 'mcp-bind');
  assert.equal(row.claudeEvent, 'PreToolUse');
  assert.equal(row.async, undefined);
  assert.equal(row.localOnly, true);
  const re = new RegExp('^(?:' + row.matcher + ')$');
  assert.ok(re.test('mcp__work-os__start_work') && re.test('mcp__plugin_x_work-os__set_doing'));
  assert.ok(re.test('mcp__ff328601-8294-46fb-8f04-7de43bb42a37__get_state'), 'the claude.ai connector the desktop app shows to Claude Code: no "work-os" in its name');
  assert.ok(!re.test('Bash') && !re.test('mcp__other__thing') && !re.test('mcp__ff328601-8294-46fb-8f04-7de43bb42a37__not_a_work_os_tool'));
  assert.ok(FILES.includes('hook-mcp-bind.mjs') && FILES.includes('hook-work-os-tools.mjs'));
});

test('the tool list is the names in lib/mcp/docs.ts TOOLS', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('../../lib/mcp/docs.ts', import.meta.url)), 'utf8').split(/\r?\n/);
  const names = [];
  let on = false;
  for (const l of src) {
    if (/^(export )?const (MAIL_TOOLS|TOOLS)/.test(l)) { on = true; continue; }
    if (on && /^\};?$/.test(l)) { on = false; continue; }
    const mm = on && /^  ([a-z_]+): \{$/.exec(l);
    if (mm) names.push(mm[1]);
  }
  assert.ok(names.length > 40);
  assert.deepEqual([...names].sort(), [...WORK_OS_TOOLS].sort());
});

test('a call through the claude.ai connector (mcp__<uuid>__tool) posts too; a name that is not a Work OS tool does not', async () => {
  lib.keepToken('bind-1', TOKEN);
  lib.writeMarker('bind-1', { binds: true });
  seen.length = 0;
  assert.equal(await call(input({ tool_name: 'mcp__ff328601-8294-46fb-8f04-7de43bb42a37__start_work' })), '');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].body, { event: 'mcp', tool: 'start_work', hash: bindHash('start_work', { task: 12 }) });
  assert.equal(await call(input({ tool_name: 'mcp__other__rm_rf' })), '');
  assert.equal(seen.length, 1);
});

test('a call with no session posts the tool name with the session token, and prints nothing', async () => {
  lib.keepToken('bind-1', TOKEN);
  lib.writeMarker('bind-1', { binds: true });
  seen.length = 0;
  assert.equal(await call(input()), '');
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, '/api/agent/event');
  assert.equal(seen[0].auth, `Bearer ${TOKEN}`);
  assert.deepEqual(seen[0].body, { event: 'mcp', tool: 'set_doing', hash: bindHash('set_doing', { task: 12 }) });
  assert.match(seen[0].body.hash, /^[0-9a-f]{16}$/);
});

test('a call that passes session posts nothing; so does one with no token or no session id', async () => {
  seen.length = 0;
  assert.equal(await call(input({ tool_input: { task: 12, session: 'abc' } })), '');
  assert.equal(await call(input({ session_id: 'no-token' })), '');
  assert.equal(await call(input({ session_id: undefined })), '');
  assert.equal(await call(input({ tool_name: 'mcp__work-os__' })), '');
  assert.equal(seen.length, 0);
});

test('a slow server never holds the tool call: it answers nothing, within the post time', async () => {
  mode = 'hang';
  const t = Date.now();
  assert.equal(await call(input()), '');
  assert.ok(Date.now() - t < 2500);
  mode = 'ok';
});

test('unfiledText carries the session id first, only when the server gave one', () => {
  const a = { path: 'D:/code/app', remote: 'acme/app', folder: 'idApp001', machine: 'pc1' };
  const t = lib.unfiledText({ ...a, session: 'abc-123' });
  assert.match(t.split('\n')[0], /^Session id: abc-123 \(pass it as session on every Work OS call, including the start_work that files this folder\)\.$/);
  assert.doesNotMatch(lib.unfiledText(a), /Session id/);
  assert.doesNotMatch(lib.unfiledText({ ...a, session: 'bad id\nx' }), /Session id/);
});

test('the hash is of the tool and its arguments in canonical form, never the session; the same vector is in tests/bind-hash.test.mjs', () => {
  const a = { task: 12, note: 'x', nested: { z: 1, a: [2, null] }, gone: undefined, session: 's' };
  assert.equal(bindHash('set_doing', a), '67fee07864849bbb');
  assert.equal(bindHash('set_doing', { nested: { a: [2, null], z: 1 }, note: 'x', task: 12 }), '67fee07864849bbb', 'key order does not matter');
  assert.notEqual(bindHash('set_doing', { task: 13 }), bindHash('set_doing', { task: 12 }));
  assert.notEqual(bindHash('get_task', { task: 12 }), bindHash('set_doing', { task: 12 }));
});

test('an old server (no binds in the marker) never gets an mcp event', async () => {
  lib.keepToken('bind-old', TOKEN);
  lib.writeMarker('bind-old', { hadToken: true });
  seen.length = 0;
  assert.equal(await call(input({ session_id: 'bind-old' })), '');
  assert.equal(seen.length, 0);
});
