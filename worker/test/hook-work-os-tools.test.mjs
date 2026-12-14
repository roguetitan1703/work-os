// The Work OS tool list, the Work OS server test, and the hook that puts the session's own id into every Work OS call (no-session-id fix):
// Claude Code over OAuth carries no session id, so the PreToolUse hook writes the session's own Claude Code id (when the marker has a `wos`) into the call's `session` (updatedInput).
// A subagent has no session: its typed one is blanked, its start_work is refused, and its slot call gets `parent`. No server.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-hook-wos-'));
process.env.WORK_OS_HOOK_DIR = path.join(tmp, 'markers');
process.env.WORK_OS_WORKER_DIR = path.join(tmp, 'cfg');
delete process.env.WORK_OS_KEY;
delete process.env.WORK_OS_URL;
delete process.env.WORK_OS_DISPATCHED;
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const { WORK_OS_TOOLS, isWorkOsServer, readUserServer, serverNameOf } = await import('../hook-work-os-tools.mjs');
const lib = await import('../hook-lib.mjs');
lib.deps.userUrl = () => process.env.WORK_OS_URL || '';
const pre = await import('../hook-pre-tool.mjs');
const { otherServers } = await import('../dispatch-run.mjs');

// ccIds: the start answer said the server is new (it matches Claude Code's own session id): only then does the hook inject.
const mk = (sid, extra = {}) => lib.writeMarker(sid, { status: 's', offset: 0, stopped: false, project: 'Demo', wos: 'wos-id-1', ccIds: true, ...extra });
const call = (tool_name, tool_input, extra = {}) => ({ session_id: 's1', tool_name, tool_input, ...extra });
const upd = (r) => r?.hookSpecificOutput?.updatedInput;
const denied = (r) => r?.hookSpecificOutput?.permissionDecision === 'deny';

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

test('isWorkOsServer: by name, by the Work OS host, by a Work OS credential; never by a foreign name or a missing config', () => {
  const host = 'work.delpat.in';
  assert.equal(isWorkOsServer('work-os', null, host), true);
  assert.equal(isWorkOsServer('workos', null, host), true);
  assert.equal(isWorkOsServer('tools', null, host), false, 'a foreign server with a Work OS tool name');
  assert.equal(isWorkOsServer('mine', { url: 'https://work.delpat.in/api/mcp' }, host), true);
  assert.equal(isWorkOsServer('mine', { command: 'x', env: { K: 'wos_' + 'a'.repeat(20) } }, host), true);
  assert.equal(isWorkOsServer('stdio', { command: 'node' }, ''), false, 'no url, empty host');
  assert.equal(isWorkOsServer('mine', { url: 'not a url' }, ''), false);
  assert.equal(isWorkOsServer('0f1e2d3c', null, host), false, 'a uuid connector is not matched by name');
  assert.equal(isWorkOsServer('x', null, host), false, 'a null config does not throw');
  assert.equal(serverNameOf({ tool_name: 'mcp__plugin_x_work-os__slot' }), 'plugin_x_work-os');
  assert.equal(serverNameOf({ mcp_server: { name: 'abc' }, tool_name: 'mcp__zzz__slot' }), 'abc');
});

test('readUserServer reads the user-scope server of that name; dispatch-run otherServers drops the Work OS ones and a null entry', () => {
  const home = path.join(tmp, 'home');
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'work-os': { url: 'https://w.example/api/mcp' }, tools: { command: 'x' }, nul: null, same: { url: 'https://w.example/other' } } }));
  assert.deepEqual(readUserServer('tools', home), { command: 'x' });
  assert.equal(readUserServer('nope', home), null);
  assert.deepEqual(otherServers('https://w.example', home), { tools: { command: 'x' } });
});

test('injection: a main session Work OS call gets session = its own Claude Code id (the marker has a wos), with or without a typed other session', () => {
  mk('s1');
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__set_doing', { task: 12 })), { task: 12, session: 's1' });
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__set_doing', { task: 12, session: 'other' })), { task: 12, session: 's1' });
  assert.equal(pre.sessionInput(call('mcp__work-os__set_doing', { task: 12, session: 's1' })), null, 'already right');
  assert.deepEqual(pre.sessionInput(call('mcp__0f1e2d3c__slot', { action: 'release' }, { mcp_server: { name: 'work-os' } })), { action: 'release', session: 's1' });
});

test('no injection: a foreign server, a dispatched call, no wos, a non-Work-OS tool, a user server named tools with no url', () => {
  mk('s1');
  assert.equal(pre.sessionInput(call('mcp__tools__list_tasks', {}, { mcp_server: { name: 'tools' } })), null);
  assert.equal(pre.sessionInput(call('mcp__work-os__not_a_tool', {})), null);
  assert.equal(pre.sessionInput(call('Bash', { command: 'ls' })), null);
  mk('s2', { wos: undefined });
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__set_doing', {}, { session_id: 's2' })), { session: 's2' }, 'no wos and nothing typed: the session\'s own id still goes (the server is new)');
  mk('s4', { wos: undefined });
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__set_doing', { session: 'other-sessions-cc-id' }, { session_id: 's4' })), { session: 's4' }, 'no wos: a typed other id is replaced by the session\'s own');
  mk('s3', { dispatched: 5 });
  assert.equal(pre.sessionInput(call('mcp__work-os__set_doing', {}, { session_id: 's3' })), null);
  process.env.WORK_OS_URL = '';
  assert.equal(pre.sessionInput(call('mcp__tools__list_tasks', {})), null, 'empty base url: a url-less foreign server never matches');
});

test('no injection when the start answer did not say the server is new (no ccIds in the marker): an old server would file the id as a new session; what the model typed passes through', () => {
  mk('s6', { ccIds: undefined });
  assert.equal(pre.sessionInput(call('mcp__work-os__set_doing', { task: 12 }, { session_id: 's6' })), null, 'nothing typed');
  assert.equal(pre.sessionInput(call('mcp__work-os__set_doing', { task: 12, session: 'wos-id-1' }, { session_id: 's6' })), null, 'a typed record id goes as typed (an old server accepts it)');
  mk('s7', { ccIds: false });
  assert.equal(pre.sessionInput(call('mcp__work-os__slot', { action: 'acquire' }, { session_id: 's7' })), null);
  assert.equal(pre.sessionInput(call('mcp__work-os__set_doing', { task: 1 }, { session_id: 'no-marker-at-all' })), null, 'no marker: nothing');
});

test('a subagent: typed session blanked (also its own wos), nothing else changed; no session means no change', () => {
  mk('s1');
  const a = { agent_id: 'ag1' };
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__get_state', { project: 'x', session: 'wos-id-1' }, a)), { project: 'x', session: '' });
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__get_state', { project: 'x', session: 'zzz' }, a)), { project: 'x', session: '' });
  assert.equal(pre.sessionInput(call('mcp__work-os__get_state', { project: 'x' }, a)), null);
});

test('a subagent slot call gets parent = wos (a typed parent is overwritten, session blanked); a main slot call gets session and no parent', () => {
  mk('s1');
  const a = { agent_id: 'ag1' };
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__slot', { action: 'acquire' }, a)), { action: 'acquire', parent: 'wos-id-1' });
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__slot', { action: 'acquire', parent: 'evil', session: 'x' }, a)), { action: 'acquire', parent: 'wos-id-1', session: '' });
  assert.equal(pre.sessionInput(call('mcp__work-os__get_state', { project: 'x', session: 'q' }, a))?.parent, undefined, 'a non-slot call gets no parent');
  assert.deepEqual(pre.sessionInput(call('mcp__work-os__slot', { action: 'acquire' })), { action: 'acquire', session: 's1' });
});

test('a subagent start_work on Work OS is denied, but not on a foreign server; State writes and Orders denies still win', async () => {
  mk('s1', { orders: ['ordersNote1'] });
  const a = { agent_id: 'ag1' };
  assert.ok(denied(await pre.preTool(call('mcp__work-os__start_work', {}, a))));
  assert.ok(!denied(await pre.preTool(call('mcp__tools__start_work', {}, { ...a, mcp_server: { name: 'tools' } }))));
  assert.ok(denied(await pre.preTool(call('mcp__work-os__save_state', { project: 'x' }, a))));
});

test('timeoutAnswer: a main Work OS call returns the updatedInput; a subagent start_work returns the deny', () => {
  mk('s1');
  const r = pre.timeoutAnswer(JSON.stringify(call('mcp__work-os__set_doing', { task: 1 })));
  assert.deepEqual(upd(r), { task: 1, session: 's1' });
  assert.ok(denied(pre.timeoutAnswer(JSON.stringify(call('mcp__work-os__start_work', {}, { agent_id: 'ag1' })))));
});

test('preTool of a Work OS call carries updatedInput alone; a due context warning is not used up and the next Read gets it', async () => {
  const f = path.join(tmp, 't.jsonl');
  const rec = (n) => JSON.stringify({ type: 'assistant', message: { model: 'm', usage: { input_tokens: n, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens: 5 } } });
  fs.writeFileSync(f, rec(152_000) + '\n');
  mk('s1', { ctxWarn: 150, status: 'waiting' });
  const r = await pre.preTool({ ...call('mcp__work-os__set_doing', { task: 1 }), transcript_path: f });
  assert.deepEqual(upd(r), { task: 1, session: 's1' });
  assert.equal(r.hookSpecificOutput.additionalContext, undefined);
  assert.equal(lib.readMarker('s1').ctxSteps, undefined, 'no step recorded');
  const r2 = await pre.preTool({ ...call('Read', { file_path: 'x' }), transcript_path: f });
  assert.match(r2.hookSpecificOutput.additionalContext, /context at 152k/);
});

test('unfiledText carries the session id first, only when the server gave one', () => {
  const a = { path: 'D:/code/app', remote: 'acme/app', folder: 'idApp001', machine: 'pc1' };
  const t = lib.unfiledText({ ...a, session: 'abc-123' });
  assert.match(t.split('\n')[0], /^Session id: abc-123 /);
  assert.doesNotMatch(lib.unfiledText(a), /Session id/);
  assert.doesNotMatch(lib.unfiledText({ ...a, session: 'bad id\nx' }), /Session id/);
});
