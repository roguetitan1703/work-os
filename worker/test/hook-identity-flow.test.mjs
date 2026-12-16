// Identity steps 3 and 4 through the installed hook: the start sends the session's name, Claude's title, the model and the tool
// (and no "Claude Code" label), keeps the transcript path and what it sent in the marker, writes the .proc file; a later prompt or stop
// sends the identity once when it changed; a tool event never does. An installed copy beside a throwaway worker config; a stub server.
// Every title and model is made up.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-hook-ident-'));
process.env.WORK_OS_HOOK_DIR = path.join(tmp, 'markers');
process.env.WORK_OS_WORKER_DIR = path.join(tmp, 'cfg');
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
delete process.env.WORK_OS_KEY;
delete process.env.WORK_OS_URL;
process.env.CLAUDE_CODE_ENTRYPOINT = 'claude-vscode';
process.env.CLAUDE_PID = String(process.pid); // stands for the claude process: any live process will do
process.env.CLAUDE_CODE_USER_EMAIL = 'made-up@example.com'; // the account label comes from here, never from the real ~/.claude.json
delete process.env.CLAUDE_CODE_ACCOUNT_UUID;
const { FILES } = await import('../hooks-install.mjs');

const WKR = 'wkr_' + 'D'.repeat(43);
const TOKEN = 'wst_' + 't'.repeat(43);
const seen = [];
const held = { name: null, eventName: null, strict: false }; // what the stub says Work OS holds: the brief's name and an event answer's name
const server = http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => {
    const body = b ? JSON.parse(b) : {};
    seen.push({ url: req.url, auth: req.headers.authorization, hook: req.headers['x-work-os-hook'], body });
    const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (held.strict && ((req.url === '/api/agent/start' && 'titleOurs' in body) || (req.url === '/api/agent/event' && body.identity && 'ours' in body.identity))) return json(400, { error: 'unknown key' });
    if (req.url === '/api/agent/start') {
      const brief = { project: { id: 'p1', name: 'Demo' }, session: 's-1', orders: 'none', state: { now: { text: 'x' } }, stateVersion: 2, ...(held.name ? { name: held.name } : {}) };
      return json(200, { brief, token: TOKEN, expiresAt: new Date(Date.now() + 3600e3).toISOString() });
    }
    if (req.url === '/api/mcp') {
      const args = body?.params?.arguments ?? {};
      const brief = { project: { id: 'p1', name: 'Demo' }, session: 's-1', orders: 'none', state: { now: { text: 'x' } }, stateVersion: 2, ...(held.name ? { name: held.name } : {}) };
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(brief) }], isError: false } }));
    }
    if (req.url === '/api/agent/event') return json(200, { state: 'working', ...(held.eventName ? { name: held.eventName } : {}) });
    json(404, {});
  });
});
server.keepAliveTimeout = 1;
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const URL_ = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const home = path.join(tmp, 'w');
fs.mkdirSync(path.join(home, 'hooks'), { recursive: true });
for (const f of FILES) fs.copyFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), path.join(home, 'hooks', f));
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ baseUrl: URL_ }));
const dev = await import(pathToFileURL(path.join(home, 'hooks', 'hook.mjs')).href);
dev.deps.deviceKey = (dir) => (dir === home ? WKR : null);

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });
const repo = path.join(tmp, 'repo');
fs.mkdirSync(repo);
sh(repo, 'init', '-q', '-b', 'main');
sh(repo, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
fs.writeFileSync(path.join(repo, 'a.txt'), '1');
sh(repo, 'add', '.');
sh(repo, 'commit', '-qm', 'init');
const SID = '0a0a0a0a-1111-4222-8333-444444444444';
const transcript = path.join(tmp, 't.jsonl');
const rec = (o) => JSON.stringify(o) + '\n';
fs.writeFileSync(transcript, rec({ type: 'user', message: 'hello' }) + rec({ type: 'ai-title', aiTitle: 'Made-up AI title' }) + rec({ type: 'custom-title', customTitle: 'Made-up own name' }) + rec({ type: 'assistant', message: { model: 'made-up-model-1', content: [] } }));
const event = (name, input = {}) => dev.main(name, JSON.stringify({ session_id: SID, cwd: repo, transcript_path: transcript, ...input }));
const events = () => seen.filter((s) => s.url === '/api/agent/event');

test('the start sends title, aiTitle, model and tool (no label), keeps the transcript and what it sent, and writes the .proc file', async () => {
  seen.length = 0;
  await event('session-start', { source: 'startup' });
  const b = seen[0].body;
  assert.equal(seen[0].url, '/api/agent/start');
  assert.equal(seen[0].hook, '7');
  assert.equal(b.title, 'Made-up own name');
  assert.equal(b.aiTitle, 'Made-up AI title');
  assert.equal(b.model, 'made-up-model-1');
  assert.equal(b.tool, 'vscode');
  assert.ok(!('label' in b), 'the old plain "Claude Code" label is gone');
  const marker = JSON.parse(fs.readFileSync(path.join(tmp, 'markers', `${SID}.json`), 'utf8'));
  assert.equal(marker.transcript, transcript);
  assert.ok(marker.ident && marker.ident.includes('Made-up own name'));
  const proc = JSON.parse(fs.readFileSync(path.join(home, 'hooks', 'sessions', `${SID}.proc`), 'utf8'));
  assert.equal(proc.pid, process.pid);
});

test('a prompt with nothing changed sends no identity; after a rename and a new model, one prompt sends it, the next does not', async () => {
  seen.length = 0;
  await event('user-prompt', { prompt: 'go on' });
  assert.equal(events().length, 1);
  assert.ok(!('identity' in events()[0].body));
  fs.appendFileSync(transcript, rec({ type: 'custom-title', customTitle: 'Renamed later' }) + rec({ type: 'assistant', message: { model: 'made-up-model-2', content: [] } }));
  seen.length = 0;
  await event('user-prompt', { prompt: 'again' });
  assert.deepEqual(events()[0].body.identity, { title: 'Renamed later', aiTitle: 'Made-up AI title', model: 'made-up-model-2', account: 'made-up' });
  seen.length = 0;
  await event('user-prompt', { prompt: 'and again' });
  assert.ok(!('identity' in events()[0].body), 'sent once per change');
});

test('a login switch mid-session sends the new account label once (hooks review M9)', async () => {
  process.env.CLAUDE_CODE_USER_EMAIL = 'other-made-up@example.com';
  try {
    seen.length = 0;
    await event('user-prompt', { prompt: 'after the switch' });
    assert.equal(events()[0].body.identity?.account, 'other-made-up');
    assert.ok(!JSON.stringify(events()[0].body).includes('example.com'), 'never the full email');
    seen.length = 0;
    await event('user-prompt', { prompt: 'once more' });
    assert.ok(!('identity' in events()[0].body), 'sent once per change');
  } finally { process.env.CLAUDE_CODE_USER_EMAIL = 'made-up@example.com'; }
});

test('a stop sends a changed identity too; a tool-batch event never does', async () => {
  fs.appendFileSync(transcript, rec({ type: 'ai-title', aiTitle: 'Newer made-up AI title' }));
  seen.length = 0;
  await event('tool-batch');
  assert.ok(events().every((e) => !('identity' in e.body)), 'a tool event carries no identity');
  seen.length = 0;
  await event('stop', { stop_hook_active: false });
  const stop = events().find((e) => e.body.event === 'stop');
  assert.equal(stop?.body.identity?.aiTitle, 'Newer made-up AI title');
});

// Continuing sessions take their Work OS name (docs/plans/session-title.md).
const SID2 = '0b0b0b0b-1111-4222-8333-555555555555';
const transcript2 = path.join(tmp, 't2.jsonl');
const event2 = (name, input = {}) => dev.main(name, JSON.stringify({ session_id: SID2, cwd: repo, transcript_path: transcript2, ...input }));
const titleOf = (out) => (out ? JSON.parse(out).hookSpecificOutput?.sessionTitle : undefined);

test('a) the brief carries a held name: a start with no custom-title (resume, clear, compact) sets it as sessionTitle; an equal title sets none', async () => {
  held.name = { label: 'Demo · builder · made-up work', source: 'label' };
  fs.writeFileSync(transcript2, rec({ type: 'user', message: 'hello' }));
  for (const source of ['resume', 'clear', 'compact']) {
    assert.equal(titleOf(await event2('session-start', { source })), 'Demo · builder · made-up work', `source ${source}`);
  }
  fs.appendFileSync(transcript2, rec({ type: 'custom-title', customTitle: 'Demo · builder · made-up work' }));
  assert.equal(titleOf(await event2('session-start', { source: 'resume' })), undefined, 'an equal title answers none');
  held.name = null;
  assert.equal(titleOf(await event2('session-start', { source: 'resume' })), undefined, 'no held name, no title');
});

test('b) a prompt answer that carries a new name sets sessionTitle once; the next prompt does not repeat it', async () => {
  held.name = null;
  fs.writeFileSync(transcript2, rec({ type: 'user', message: 'hello' }));
  await event2('session-start', { source: 'startup' });
  held.eventName = 'Demo · builder · renamed in Work OS';
  assert.equal(titleOf(await event2('user-prompt', { prompt: 'go' })), 'Demo · builder · renamed in Work OS');
  assert.equal(titleOf(await event2('user-prompt', { prompt: 'again' })), undefined, 'set once');
  held.eventName = null;
});

test('key path (no worker): the start sends only the person\'s own title as the label, never Claude\'s title', async () => {
  const SID3 = '0c0c0c0c-1111-4222-8333-666666666666';
  const tr = path.join(tmp, 't3.jsonl');
  const go = () => dev.main('session-start', JSON.stringify({ session_id: SID3, cwd: repo, transcript_path: tr, source: 'resume' }));
  const mcp = () => seen.filter((x) => x.url === '/api/mcp').at(-1)?.body?.params?.arguments;
  const was = { key: process.env.WORK_OS_KEY, url: process.env.WORK_OS_URL, dk: dev.deps.deviceKey };
  process.env.WORK_OS_KEY = 'wos_' + 'k'.repeat(40);
  process.env.WORK_OS_URL = URL_;
  dev.deps.deviceKey = () => null;
  try {
    fs.writeFileSync(tr, rec({ type: 'user', message: 'hello' }) + rec({ type: 'ai-title', aiTitle: 'Made-up AI title only' }));
    seen.length = 0;
    await go();
    assert.ok(mcp(), 'start_work was called: ' + JSON.stringify(seen.map((x) => x.url)));
    assert.ok(!('label' in mcp()), 'an AI title is never sent as the label: ' + JSON.stringify(mcp()));
    fs.appendFileSync(tr, rec({ type: 'custom-title', customTitle: 'Made-up own name' }));
    seen.length = 0;
    await go();
    assert.equal(mcp().label, 'Made-up own name');
  } finally {
    if (was.key === undefined) delete process.env.WORK_OS_KEY; else process.env.WORK_OS_KEY = was.key;
    if (was.url === undefined) delete process.env.WORK_OS_URL; else process.env.WORK_OS_URL = was.url;
    dev.deps.deviceKey = was.dk;
  }
});

// Review 1 of the session-title fix (15 Dec): the title the hook set is its own, never a /rename.
const lastEvent = (kind) => seen.filter((x) => x.url === '/api/agent/event' && x.body.event === kind).at(-1)?.body;
const lastStart = () => seen.filter((x) => x.url === '/api/agent/start').at(-1)?.body;

test('c) a title the hook set comes back flagged as its own (event identity and start body); a title the person gives later is not', async () => {
  held.name = { label: 'Demo · builder · hook set', source: 'label' };
  held.eventName = null;
  fs.writeFileSync(transcript2, rec({ type: 'user', message: 'hello' }));
  assert.equal(titleOf(await event2('session-start', { source: 'startup' })), 'Demo · builder · hook set');
  fs.appendFileSync(transcript2, rec({ type: 'custom-title', customTitle: 'Demo · builder · hook set' })); // Claude Code writes it
  held.name = null;
  await event2('user-prompt', { prompt: 'go' });
  assert.deepEqual(lastEvent('prompt')?.identity?.title, 'Demo · builder · hook set', 'the identity reports the title');
  assert.equal(lastEvent('prompt')?.identity?.ours, true, 'flagged as the hook\'s own');
  await event2('session-start', { source: 'resume' });
  assert.equal(lastStart()?.titleOurs, true, 'the start flags it too');
  fs.appendFileSync(transcript2, rec({ type: 'custom-title', customTitle: 'Demo · builder · person renamed' }));
  await event2('user-prompt', { prompt: 'next' });
  assert.equal(lastEvent('prompt')?.identity?.title, 'Demo · builder · person renamed');
  assert.ok(!lastEvent('prompt')?.identity?.ours, 'a /rename by the person is not flagged');
  await event2('session-start', { source: 'resume' });
  assert.ok(!lastStart()?.titleOurs, 'nor on the start');
});

test('d) key path: the hook\'s own title is not sent back as the label', async () => {
  const SID4 = '0d0d0d0d-1111-4222-8333-777777777777';
  const tr = path.join(tmp, 't4.jsonl');
  const go = () => dev.main('session-start', JSON.stringify({ session_id: SID4, cwd: repo, transcript_path: tr, source: 'resume' }));
  const mcp = () => seen.filter((x) => x.url === '/api/mcp').at(-1)?.body?.params?.arguments;
  const was = { key: process.env.WORK_OS_KEY, url: process.env.WORK_OS_URL, dk: dev.deps.deviceKey };
  process.env.WORK_OS_KEY = 'wos_' + 'k'.repeat(40);
  process.env.WORK_OS_URL = URL_;
  dev.deps.deviceKey = () => null;
  try {
    held.name = { label: 'Demo · builder · key A', source: 'label' };
    fs.writeFileSync(tr, rec({ type: 'user', message: 'hello' }));
    assert.equal(titleOf(await go()), 'Demo · builder · key A');
    fs.appendFileSync(tr, rec({ type: 'custom-title', customTitle: 'Demo · builder · key A' })); // Claude Code writes it
    held.name = { label: 'Demo · builder · key B', source: 'label' };
    seen.length = 0;
    await go();
    assert.ok(!('label' in mcp()), 'the hook\'s own title A is no label: ' + JSON.stringify(mcp()));
    fs.appendFileSync(tr, rec({ type: 'custom-title', customTitle: 'Demo · builder · typed by person' }));
    seen.length = 0;
    await go();
    assert.equal(mcp().label, 'Demo · builder · typed by person');
  } finally {
    held.name = null;
    if (was.key === undefined) delete process.env.WORK_OS_KEY; else process.env.WORK_OS_KEY = was.key;
    if (was.url === undefined) delete process.env.WORK_OS_URL; else process.env.WORK_OS_URL = was.url;
    dev.deps.deviceKey = was.dk;
  }
});

test('e) /clear resets the title after the start set it: the first prompt sets it again, once', async () => {
  held.name = { label: 'Demo · builder · cleared', source: 'label' };
  fs.writeFileSync(transcript2, rec({ type: 'user', message: 'hello' }));
  assert.equal(titleOf(await event2('session-start', { source: 'clear' })), 'Demo · builder · cleared');
  held.eventName = 'Demo · builder · cleared'; // the transcript still has no title: Claude Code's reset ran after the start
  assert.equal(titleOf(await event2('user-prompt', { prompt: 'go' })), 'Demo · builder · cleared');
  assert.equal(titleOf(await event2('user-prompt', { prompt: 'again' })), undefined, 'one retry only');
  held.eventName = null;
  held.name = null;
});

// Review 2: a server rolled back below the title release (strict schemas) refuses the flags; the hook retries without them.
test('f) an old server refuses titleOurs on the start and ours on an event: each is posted again without it, and the account is not blamed', async () => {
  held.name = { label: 'Demo · builder · rolled back', source: 'label' };
  held.eventName = null;
  fs.writeFileSync(transcript2, rec({ type: 'user', message: 'hello' }));
  await event2('session-start', { source: 'startup' });
  fs.appendFileSync(transcript2, rec({ type: 'custom-title', customTitle: 'Demo · builder · rolled back' }));
  held.name = null;
  held.strict = true;
  try {
    seen.length = 0;
    await event2('user-prompt', { prompt: 'go' });
    const posts = seen.filter((x) => x.url === '/api/agent/event' && x.body.event === 'prompt');
    assert.equal(posts.length, 2, 'posted again after the 400: ' + JSON.stringify(posts.map((p) => p.body.identity)));
    assert.ok(posts[0].body.identity.ours && !posts[1].body.identity.ours && posts[1].body.identity.account, 'second post: no ours, account kept');
    seen.length = 0;
    await event2('session-start', { source: 'resume' });
    const starts = seen.filter((x) => x.url === '/api/agent/start');
    assert.ok(starts.length >= 2 && starts[0].body.titleOurs === true && !('titleOurs' in starts.at(-1).body), 'start posted again without titleOurs: ' + JSON.stringify(starts.map((s) => s.body.titleOurs)));
  } finally { held.strict = false; }
});

test('g) a person\'s /rename to the title the start set: the prompt does not set the name again (the transcript has a title)', async () => {
  held.name = { label: 'Demo · builder · Y held', source: 'label' };
  fs.writeFileSync(transcript2, rec({ type: 'user', message: 'hello' }) + rec({ type: 'custom-title', customTitle: 'Demo · builder · X person' }));
  assert.equal(titleOf(await event2('session-start', { source: 'resume' })), 'Demo · builder · Y held');
  held.name = null;
  fs.appendFileSync(transcript2, rec({ type: 'custom-title', customTitle: 'Demo · builder · X person' })); // the person types /rename X at once
  held.eventName = 'Demo · builder · Y held';
  assert.equal(titleOf(await event2('user-prompt', { prompt: 'go' })), undefined);
  held.eventName = null;
});
