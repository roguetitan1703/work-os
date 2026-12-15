// Part 2 of "production per project" (docs/plans/production-per-project.md, 6.5.4 and 7.2): the hook half. The marker keeps the project id and the
// person's last typed prompts; the prompt hook refreshes production by id; mark_live posts only a hash of the person's words; the release check
// sends the marker's project id and acts on `elsewhere` and `live`; the post-tool hook adds a mark_live answer's lists to the marker's.
// A stub server stands in for Work OS; no network beyond 127.0.0.1; nothing is pushed.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-hook-live-'));
process.env.WORK_OS_HOOK_DIR = path.join(tmp, 'markers');
process.env.WORK_OS_WORKER_DIR = path.join(tmp, 'cfg');
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' });
delete process.env.WORK_OS_KEY;
delete process.env.WORK_OS_URL;
delete process.env.WORK_OS_DISPATCHED;
const { FILES } = await import('../hooks-install.mjs');
const said = await import('../said.mjs');

const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'ignore' });
function mkRepo(name) {
  const d = path.join(tmp, name);
  fs.mkdirSync(d);
  sh(d, 'init', '-q', '-b', 'master');
  sh(d, 'remote', 'add', 'origin', 'https://github.com/acme/prod.git');
  fs.writeFileSync(path.join(d, 'a.txt'), '1');
  sh(d, 'add', '.');
  sh(d, 'commit', '-qm', 'init');
  sh(d, 'update-ref', 'refs/remotes/origin/master', 'HEAD');
  sh(d, 'config', 'branch.master.remote', 'origin');
  sh(d, 'config', 'branch.master.merge', 'refs/heads/master');
  return d;
}
const repo = mkRepo('repo');
const noRepo = path.join(tmp, 'plain'); // a folder with no repository: only CLI commands are guarded
fs.mkdirSync(noRepo);
const PROD = { remotes: ['acme/prod'], branches: ['main', 'master'], targets: [] };

const WKR = 'wkr_' + 'D'.repeat(43);
const TOKEN = 'wst_' + 't'.repeat(43);
const seen = [];
let briefOut = { project: { id: 'X', name: 'A' }, session: 's-1', orders: 'none', state: { now: { text: 'x' } }, stateVersion: 2, production: PROD };
let releaseAnswer = { allowed: false, owner: 'Om' };
let eventAnswer = { state: 'working' };
const server = http.createServer((req, res) => {
  let b = '';
  req.on('data', (d) => (b += d));
  req.on('end', () => {
    const body = b ? JSON.parse(b) : {};
    seen.push({ url: req.url, auth: req.headers.authorization, hook: req.headers['x-work-os-hook'], project: req.headers['x-work-os-project'], body });
    const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (req.url === '/api/agent/start') return json(200, { brief: briefOut, token: TOKEN, expiresAt: new Date(Date.now() + 3600e3).toISOString() });
    if (req.url === '/api/agent/release') return json(200, releaseAnswer);
    if (req.url === '/api/agent/event') return json(200, { ...eventAnswer, expiresAt: new Date(Date.now() + 3600e3).toISOString() });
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
const hookUrl = (f) => pathToFileURL(path.join(home, 'hooks', f)).href;
const dev = await import(hookUrl('hook.mjs'));
const preMod = await import(hookUrl('hook-pre-tool.mjs'));
const libMod = await import(hookUrl('hook-lib.mjs'));
const sessionMod = await import(hookUrl('hook-session-start.mjs'));
dev.deps.deviceKey = (dir) => (dir === home ? WKR : null);

const transcript = path.join(tmp, 't.jsonl');
fs.writeFileSync(transcript, '{"type":"user"}\n');
const startSid = (sid, cwd = repo, extra = {}) => dev.main('session-start', JSON.stringify({ session_id: sid, cwd, transcript_path: transcript, ...extra }));
const markerFile = (sid) => path.join(process.env.WORK_OS_HOOK_DIR, `${sid}.json`);
const marker = (sid) => JSON.parse(fs.readFileSync(markerFile(sid), 'utf8'));
const setMarker = (sid, patch) => fs.writeFileSync(markerFile(sid), JSON.stringify({ ...marker(sid), ...patch }));
const dropKey = (sid, key) => { const m = marker(sid); delete m[key]; fs.writeFileSync(markerFile(sid), JSON.stringify(m)); };
const up = (sid, prompt, extra = {}) => dev.main('user-prompt', JSON.stringify({ session_id: sid, cwd: repo, prompt, ...extra }));
const raw = async (sid, command, extra = {}) => {
  const out = await dev.main('pre-tool', JSON.stringify({ session_id: sid, cwd: repo, tool_name: 'Bash', tool_input: { command }, ...extra }));
  return out ? JSON.parse(out).hookSpecificOutput : null;
};
const releases = () => seen.filter((s) => s.url === '/api/agent/release');
const events = () => seen.filter((s) => s.url === '/api/agent/event');
const MIN = 60_000;
const answerText = (o) => [{ type: 'text', text: JSON.stringify(o) }];
const post = (sid, tool_name, o, extra = {}) => dev.main('post-tool', JSON.stringify({ session_id: sid, cwd: repo, tool_name, tool_input: { branch: 'dev', quote: 'finish it on dev today' }, tool_response: answerText(o), ...extra }));

test('briefMarker writes projectId from the brief; a brief with no id keeps the old name and id together', async () => {
  assert.ok(await startSid('b1'));
  assert.equal(marker('b1').projectId, 'X');
  assert.equal(marker('b1').project, 'A');
  const keep = briefOut;
  briefOut = { ...briefOut, project: { name: 'Renamed' } };
  assert.ok(await startSid('b1', repo, { source: 'compact' }));
  assert.equal(marker('b1').projectId, 'X', 'no id in the brief: the old id stays');
  assert.equal(marker('b1').project, 'A', 'and the old name stays with it, so a marker never pairs one name with another id');
  briefOut = { ...keep, project: { id: 'Z', name: 'B' } };
  assert.ok(await startSid('b1', repo, { source: 'compact' }));
  assert.equal(marker('b1').projectId, 'Z');
  assert.equal(marker('b1').project, 'B');
  briefOut = keep;
});

test('the prompt hook keeps typed prompts: typed only, the last 3, cut to 2,000 characters; a start keeps them', async () => {
  assert.ok(await startSid('t1'));
  await up('t1', '<task-notification>\n<task-id>x</task-id>');
  await up('t1', '   ');
  await up('t1', 'from a subagent', { agent_id: 'sub-1' });
  assert.equal(marker('t1').typed, undefined, 'a wrapper, an empty prompt and a subagent keep nothing');
  await up('t1', 'it is live on main');
  assert.equal(marker('t1').typed.length, 1);
  assert.equal(marker('t1').typed[0].text, 'it is live on main');
  assert.ok(Math.abs(marker('t1').typed[0].at - Date.now()) < 5000);
  for (const w of ['two', 'three', 'four']) await up('t1', `prompt ${w}`);
  assert.deepEqual(marker('t1').typed.map((x) => x.text), ['prompt two', 'prompt three', 'prompt four'], 'the last 3');
  await up('t1', 'x'.repeat(5000));
  assert.equal(marker('t1').typed.at(-1).text.length, 2000);
  setMarker('t1', { typed: marker('t1').typed.map((x, i) => (i === 0 ? { ...x, at: Date.now() - 31 * MIN } : x)) });
  await up('t1', 'fresh one');
  assert.ok(marker('t1').typed.every((x) => Date.now() - x.at < 30 * MIN), 'older than 30 minutes is dropped');
  const kept = marker('t1').typed;
  assert.ok(await startSid('t1', repo, { source: 'compact' }));
  assert.deepEqual(marker('t1').typed, kept, 'a compaction keeps typed');
  setMarker('t1', { wokeAt: Date.now() });
  await up('t1', 'the wake prompt');
  assert.ok(!marker('t1').typed.some((x) => x.text === 'the wake prompt'), 'the wake prompt is not typed');
});

test('mark_live: the pre-tool hook posts only a hash, and only when the quote is in a prompt the person typed', async () => {
  assert.ok(await startSid('m1'));
  const call = (sid, tool_input, extra = {}) => dev.main('pre-tool', JSON.stringify({ session_id: sid, cwd: repo, tool_name: 'mcp__work-os__mark_live', tool_input, ...extra }));
  const posted = () => events().map((e) => e.body).filter((b) => b.said !== undefined);
  seen.length = 0;
  await call('m1', { branch: 'main', quote: 'it is live on main' });
  assert.equal(posted().length, 0, 'no typed prompt: nothing posted');
  await up('m1', 'Hi, it is live on main. Thanks');
  seen.length = 0;
  await call('m1', { branch: 'main', quote: 'it is live on main' });
  assert.equal(posted().length, 1);
  assert.equal(posted()[0].said, said.quoteHash('it is live on main'));
  assert.equal(posted()[0].event, 'tool');
  assert.ok(!JSON.stringify(posted()[0]).includes('live on main'), 'only the hash leaves the PC');
  seen.length = 0;
  await call('m1', { branch: 'main', quote: 'it is live on main' }, { agent_id: 'sub-1' });
  assert.equal(posted().length, 0, 'a subagent posts nothing');
  await call('m1', { branch: 'main', quote: 'main' });
  assert.equal(posted().length, 0, 'a one-word quote');
  await call('m1', { branch: 'main', quote: 'it is live on mai' });
  assert.equal(posted().length, 0, 'not on word boundaries');
  await call('m1', { branch: 'main', quote: 'something else entirely' });
  assert.equal(posted().length, 0, 'not in a typed prompt');
  setMarker('m1', { dispatched: 7 });
  await call('m1', { branch: 'main', quote: 'it is live on main' });
  assert.equal(posted().length, 0, 'a dispatched run posts nothing');
  dropKey('m1', 'dispatched');
  assert.ok(await startSid('m2'));
  await up('m2', 'it is live on maintenance');
  seen.length = 0;
  await call('m2', { branch: 'main', quote: 'live on main' });
  assert.equal(posted().length, 0, '"live on main" is not found in "live on maintenance"');
  await call('m2', { branch: 'main', quote: 'it is live on maintenance' }, { tool_name: 'mcp__other__mark_live' });
  assert.equal(posted().length, 0, 'another server\'s mark_live posts nothing');
  const out = await dev.main('pre-tool', JSON.stringify({ session_id: 'm2', cwd: repo, tool_name: 'mcp__work-os__mark_live', tool_input: { branch: 'main', quote: 'it is live on maintenance' } }));
  assert.ok(!out || !JSON.parse(out).hookSpecificOutput?.permissionDecision, 'the hook never denies mark_live: the server words the refusal');
});

test('the prompt refresh applies an answer only for the marker\'s own project id', async () => {
  assert.ok(await startSid('r1'));
  const NEW = { remotes: ['acme/prod'], branches: ['dev', 'main', 'master'], targets: [] };
  eventAnswer = { state: 'working', production: NEW, productionProject: 'A', productionProjectId: 'X' };
  await up('r1', 'hello');
  assert.deepEqual(marker('r1').production, NEW, 'same id: applied');
  eventAnswer = { state: 'working', production: null, productionProject: 'B', productionProjectId: 'X' };
  await up('r1', 'hello');
  assert.equal('production' in marker('r1'), false, 'null clears it');
  assert.equal(marker('r1').project, 'B', 'a rename shows in the hook\'s texts');
  assert.equal(marker('r1').projectId, 'X');
  setMarker('r1', { production: PROD, project: 'A' });
  eventAnswer = { state: 'working', productionProject: 'A', productionProjectId: 'X' };
  await up('r1', 'hello');
  assert.deepEqual(marker('r1').production, PROD, 'no production key keeps the old one');
  eventAnswer = { state: 'working', production: null, productionProject: 'Other', productionProjectId: 'Y' };
  await up('r1', 'hello');
  assert.deepEqual(marker('r1').production, PROD, 'another project id leaves the marker');
  assert.equal(marker('r1').project, 'A');
  eventAnswer = { state: 'working', production: null };
  await up('r1', 'hello');
  assert.deepEqual(marker('r1').production, PROD, 'an answer with no id leaves the marker');
  dropKey('r1', 'projectId');
  eventAnswer = { state: 'working', production: null, productionProject: 'A', productionProjectId: 'X' };
  await up('r1', 'hello');
  assert.deepEqual(marker('r1').production, PROD, 'a marker with no projectId is never refreshed');
  eventAnswer = { state: 'working' };
});

const deny = (o) => (o?.permissionDecision === 'deny' ? o.permissionDecisionReason : null);
const passes = (o) => !o || o.permissionDecision === undefined; // a pass may still carry a note (the save_state reminder on a push to master)

test('productionBlock: the header, elsewhere, another id, not live for this project, a rename, and an answer with no id', async () => {
  assert.ok(await startSid('p1'));
  setMarker('p1', { project: 'A', projectId: 'X', production: PROD });
  seen.length = 0;
  releaseAnswer = { allowed: false, elsewhere: true, project: 'B', projectId: 'Y' };
  const r1 = deny(await raw('p1', 'git push origin master'));
  assert.equal(releases()[0].project, 'X', 'the header carries the marker id');
  assert.match(r1, /is not checked: this session is on B now/);
  assert.match(r1, /start_work \{project: "X"\}/);
  assert.doesNotMatch(r1, /Call ask/, 'a release Need on the marker\'s project would not open this push');
  releaseAnswer = { allowed: true, project: 'B', projectId: 'Y' };
  assert.match(deny(await raw('p1', 'git push origin master')), /is not checked/, 'an older server that ignored the header: allowed is refused when the id is not the marker\'s');
  const before = JSON.stringify(marker('p1'));
  releaseAnswer = { allowed: false, live: false, project: 'A', projectId: 'Y' };
  assert.match(deny(await raw('p1', 'git push origin master')), /is not checked/, 'same name, another id: refused');
  assert.equal(JSON.stringify(marker('p1')), before, 'the marker is unchanged');
  releaseAnswer = { allowed: false, live: false, project: 'A2', projectId: 'X' };
  libMod.run.prod = null;
  const n0 = releases().length;
  assert.ok(passes(await raw('p1', 'git push origin master')), 'not live for this project (renamed): passes');
  assert.equal(releases().length, n0 + 1, 'the route was asked once');
  assert.equal(libMod.run.prod, null, 'run.prod is cleared, so a timeout after the pass cannot refuse');
  assert.equal(preMod.timeoutAnswer(JSON.stringify({ session_id: 'p1', cwd: repo, tool_name: 'Bash', tool_input: { command: 'ls' } })), null);
  releaseAnswer = { allowed: true, project: 'A', projectId: 'X' };
  const n1 = releases().length;
  const ok1 = await raw('p1', 'git push origin master');
  assert.ok(passes(ok1), 'allowed for this project passes');
  assert.equal(releases().length, n1 + 1, 'the route was asked once');
  assert.doesNotMatch(JSON.stringify(ok1 ?? ''), /passes without a release Need/, 'passed on the grant, not as attended');
  releaseAnswer = { allowed: false, owner: 'Om' };
  const r2 = deny(await raw('p1', 'git push origin master'));
  assert.match(r2, /Call ask \{project: "X", kind: "approve", release: true/, 'an answer with no projectId refuses as today, naming the id');
});

test('productionBlock: a marker with no projectId sends no header and acts as today', async () => {
  assert.ok(await startSid('p2'));
  dropKey('p2', 'projectId');
  setMarker('p2', { project: 'A', production: PROD });
  seen.length = 0;
  releaseAnswer = { allowed: false, live: false, project: 'A', projectId: 'X' };
  const r = deny(await raw('p2', 'git push origin master'));
  assert.ok(r, 'refused as today');
  assert.match(r, /Call ask \{project: "A"/, 'the name, as today');
  assert.equal(releases()[0].project, undefined, 'no header');
  releaseAnswer = { allowed: true, project: 'B', projectId: 'Y' };
  const n2 = releases().length;
  const ok2 = await raw('p2', 'git push origin master');
  assert.ok(passes(ok2), 'allowed passes as today');
  assert.equal(releases().length, n2 + 1, 'the route was asked once');
  assert.doesNotMatch(JSON.stringify(ok2 ?? ''), /passes without a release Need/, 'passed on the grant, not as attended');
  releaseAnswer = { allowed: false, owner: 'Om' };
});

test('the attended note names save_state with the marker id', async () => {
  assert.ok(await startSid('a1'));
  setMarker('a1', { project: 'A', projectId: 'X', production: PROD, promptAt: Date.now() - MIN });
  seen.length = 0;
  const o = await raw('a1', 'git push origin master');
  assert.match(o.additionalContext, /save_state \{project: "X", add_decision\}/);
  assert.equal(releases().length, 0);
});

test('a marker production with no repository still catches vercel --prod', async () => {
  assert.ok(await startSid('v1', noRepo));
  setMarker('v1', { projectId: 'X', production: { remotes: [], branches: ['main', 'master'], targets: [] } });
  seen.length = 0;
  releaseAnswer = { allowed: false, owner: 'Om' };
  const o = await dev.main('pre-tool', JSON.stringify({ session_id: 'v1', cwd: noRepo, tool_name: 'Bash', tool_input: { command: 'vercel --prod' } }));
  assert.match(JSON.parse(o).hookSpecificOutput.permissionDecisionReason, /Production command \(vercel on production\)/);
  assert.equal(releases().length, 1);
});

test('the post-tool hook adds a mark_live answer\'s lists to the marker\'s, for its own session and project only', async () => {
  assert.ok(await startSid('u1'));
  const WIDER = { remotes: ['acme/prod', 'acme/site'], branches: ['dev', 'main', 'master'], targets: ['ref1'] };
  const good = { live: true, project: 'A', projectId: 'X', production: WIDER, productionFor: 's-1' };
  const tool = 'mcp__work-os__mark_live';
  const fresh = () => setMarker('u1', { project: 'A', projectId: 'X', production: PROD, wos: 's-1' });
  const prodOf = () => marker('u1').production;
  fresh();
  await post('u1', tool, { ...good, production: { remotes: [], branches: ['dev'], targets: [] } });
  assert.deepEqual(prodOf(), { remotes: ['acme/prod'], branches: ['main', 'master', 'dev'], targets: [] }, 'a union, in order: an answer with fewer entries removes none');
  fresh();
  await post('u1', tool, good);
  assert.deepEqual(prodOf(), { remotes: ['acme/prod', 'acme/site'], branches: ['main', 'master', 'dev'], targets: ['ref1'] });
  // the kept token's hash is not the record id: only `wos` counts
  const { createHash } = await import('node:crypto');
  assert.notEqual(createHash('sha256').update(TOKEN, 'utf8').digest('hex').slice(0, 32), 's-1');
  const none = [
    ['a subagent', tool, good, { agent_id: 'sub-1' }],
    ['another server name', 'mcp__other-server__mark_live', good, {}],
    ['another projectId (a same-named project included)', tool, { ...good, projectId: 'Y' }, {}],
    ['a productionFor that is not the marker wos', tool, { ...good, productionFor: 's-2' }, {}],
    ['the kept token hash as productionFor', tool, { ...good, productionFor: createHash('sha256').update(TOKEN, 'utf8').digest('hex').slice(0, 32) }, {}],
    ['an error answer', tool, { error: 'refused' }, {}],
    ['live not true', tool, { ...good, live: false }, {}],
    ['production null', tool, { ...good, production: null }, {}],
  ];
  for (const [what, t, o, extra] of none) {
    fresh();
    await post('u1', t, o, extra);
    assert.deepEqual(prodOf(), PROD, `nothing changes for ${what}`);
  }
  fresh();
  dropKey('u1', 'projectId');
  await post('u1', tool, good);
  assert.deepEqual(prodOf(), PROD, 'a marker with no projectId changes nothing');
});

test('formatBrief prints ## Production, and the owner text of about 700 characters keeps its link', () => {
  const link = 'https://work-os.example.test/projects/abcdef123456?tab=info#code';
  const ask = `Production is not set for Demo. ${'x'.repeat(640)} If it is not live, only they can say so, in the app: ${link}.`;
  const base = { project: { id: 'X', name: 'Demo' }, session: 's-1', orders: 'none', state: { now: { text: 'x' } } };
  const out = sessionMod.formatBrief({ ...base, productionAsk: ask });
  assert.match(out, /## Production\nProduction is not set for Demo\./);
  assert.ok(out.includes('?tab=info#code'));
  assert.ok(out.indexOf('## Production') < out.indexOf('## State'), 'before State');
  assert.ok(out.indexOf('## Production') > out.indexOf('## Orders'), 'after Orders');
  assert.doesNotMatch(sessionMod.formatBrief(base), /## Production/);
});

test('hook-work-os-tools.mjs loads alone, before hook-lib.mjs, and onWorkOsServer lives in hook-lib.mjs', () => {
  const file = path.join(home, 'hooks', 'hook-work-os-tools.mjs');
  const out = execFileSync(process.execPath, ['-e', `import(${JSON.stringify(pathToFileURL(file).href)}).then(m => console.log(m.WORK_OS_TOOLS.includes('mark_live')))`], { encoding: 'utf8' });
  assert.equal(out.trim(), 'true');
  assert.equal(typeof libMod.onWorkOsServer, 'function');
});
