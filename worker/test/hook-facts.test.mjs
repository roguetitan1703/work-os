// case: groundwork-s4 (R3a). The hook's own facts (the computer's name, the model, the account) go to Work OS in request headers of every
// hook MCP call, encoded, so the server never has to take them from a model's typed arguments. The start body stays as it is (no `host`).
// Every value below is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mcpCall, whereOf } from '../hook-lib.mjs';
import { sessionAccount, hashAccount } from '../claude-account.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-facts-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const ENV = ['HOME', 'USERPROFILE', 'WORK_OS_KEY', 'WORK_OS_URL', 'CLAUDE_CODE_USER_EMAIL', 'CLAUDE_CODE_ACCOUNT_UUID', 'CLAUDE_CONFIG_DIR'];
async function withStub(env, fetchImpl, fn) {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, { HOME: dir, USERPROFILE: dir, WORK_OS_KEY: 'wos_' + 'k'.repeat(40), WORK_OS_URL: 'http://127.0.0.1:9', ...env });
  globalThis.fetch = fetchImpl;
  try { return await fn(); } finally {
    globalThis.fetch = realFetch;
    for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  }
}
const ok = () => new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text: 'fine' }], isError: false } })}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });

test('an MCP call sends the computer\'s name in x-work-os-host, encoded', async () => {
  let h = null;
  const text = await withStub({ CLAUDE_CODE_USER_EMAIL: 'om@a.com' }, async (_u, init) => { h = init.headers; return ok(); }, () => mcpCall('start_work', { project: 'x' }));
  assert.equal(text, 'fine');
  assert.equal(h['x-work-os-host'], encodeURIComponent(os.hostname().slice(0, 40)));
  assert.equal(h['x-work-os-account'], 'om');
});

test('the model the hook passes goes in x-work-os-model; an empty value is dropped', async () => {
  let h = null;
  await withStub({}, async (_u, init) => { h = init.headers; return ok(); }, () => mcpCall('start_work', { model: 'Opus 4.8' }));
  assert.equal(h['x-work-os-model'], encodeURIComponent('Opus 4.8'));
  await withStub({}, async (_u, init) => { h = init.headers; return ok(); }, () => mcpCall('start_work', { model: '' }));
  assert.equal('x-work-os-model' in h, false);
});

test('a value outside Latin-1 does not throw: it is percent-encoded', async () => {
  let h = null;
  const text = await withStub({ CLAUDE_CODE_USER_EMAIL: 'ōm@a.com' }, async (_u, init) => { h = init.headers; return ok(); }, () => mcpCall('start_work', { model: 'Opus ✓' }));
  assert.equal(text, 'fine');
  assert.equal(h['x-work-os-account'], encodeURIComponent('ōm'));
  for (const v of Object.values(h)) assert.match(String(v), /^[\x20-\x7e]*$/);
});

test('a fetch that throws answers null, like a network failure', async () => {
  const text = await withStub({}, async () => { throw new TypeError('bad header value'); }, () => mcpCall('start_work', {}));
  assert.equal(text, null);
});

test('a fetch that throws leaves its message in the optional third argument; other failures leave none', async () => {
  const fail = {};
  assert.equal(await withStub({}, async () => { throw new TypeError('connect refused'); }, () => mcpCall('start_work', {}, fail)), null);
  assert.equal(fail.network, 'connect refused');
  const f2 = {};
  assert.equal(await withStub({}, async () => new Response('no', { status: 500 }), () => mcpCall('start_work', {}, f2)), null);
  assert.equal('network' in f2, false);
});

test('the test is hermetic: with an empty env the account file is not read from the real home', async () => {
  let h = null;
  await withStub({}, async (_u, init) => { h = init.headers; return ok(); }, () => mcpCall('start_work', {}));
  assert.equal('x-work-os-account' in h, false);
});

test('the start body carries no `host` key (an old server refuses fields it does not know)', () => {
  const { where } = whereOf(dir);
  assert.equal('host' in where, false);
  assert.equal(where.machine, os.hostname().slice(0, 40));
});

test('the account id fallback: the file\'s id for the same email in another case, none for another email', () => {
  const cfg = path.join(dir, 'cfg');
  fs.mkdirSync(cfg);
  fs.writeFileSync(path.join(cfg, '.claude.json'), JSON.stringify({ oauthAccount: { accountUuid: 'uuid-made-up-1', emailAddress: 'om@a.com' } }));
  const same = sessionAccount({ CLAUDE_CODE_USER_EMAIL: 'OM@a.com', CLAUDE_CONFIG_DIR: cfg });
  assert.equal(same.label, 'OM');
  assert.equal(same.id, hashAccount('uuid-made-up-1'));
  const other = sessionAccount({ CLAUDE_CODE_USER_EMAIL: 'om@b.com', CLAUDE_CONFIG_DIR: cfg });
  assert.equal(other.label, 'om');
  assert.equal(other.id, undefined);
  const given = sessionAccount({ CLAUDE_CODE_USER_EMAIL: 'om@a.com', CLAUDE_CODE_ACCOUNT_UUID: 'uuid-from-env', CLAUDE_CONFIG_DIR: cfg });
  assert.equal(given.id, hashAccount('uuid-from-env'));
});
