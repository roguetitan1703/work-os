// Backend checks for the session launcher: worker API auth, folder validation, job isolation, rate limit. Seed profile: none.
import { B, check, db, mkDevice, mkWos, api, mcp, MCP, finish } from './lib.mjs';
import { randomUUID, createHash, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { bundleFrom, readWorkerFiles } from '../../worker/bundle/build.mjs';
import { signRelease, verifyRelease, publicKeyText, releaseVersionAt } from '../../worker/release.mjs';

// The worker download: public (no cookie, no key), the same bytes every time, the sha256 the app shows, no secrets.
{
  const get = () => fetch(B + '/worker/work-os-worker.mjs', { redirect: 'manual' });
  const r = await get(), body = await r.text(), r2 = await (await get()).text();
  const latest = await (await fetch(B + '/worker/latest.json', { redirect: 'manual' })).json();
  check('worker download: public, 200, javascript, nosniff', r.status === 200 && /javascript/.test(r.headers.get('content-type') ?? '') && r.headers.get('x-content-type-options') === 'nosniff', r.status);
  check('worker download: sets no cookie', !r.headers.get('set-cookie'));
  check('worker download: same bytes every time, and its sha256 is the one in /worker/latest.json', body === r2 && createHash('sha256').update(body).digest('hex') === latest.sha256 && /^[0-9a-f]{64}$/.test(latest.sha256), latest.sha256);
  check('worker download: the worker and its loader, no tests, no keys or secrets', body.includes('worker unpacked') && body.includes('supervisor.mjs') && !/wkr_[A-Za-z0-9_-]{20,}|wos_[A-Za-z0-9_-]{20,}|BETTER_AUTH_SECRET=|mongodb\+srv/.test(body));
  const nm = await fetch(B + '/worker/work-os-worker.mjs', { headers: { 'if-none-match': `"${latest.sha256}"` } });
  check('worker download: ETag is the sha256 (304 when unchanged)', nm.status === 304, nm.status);
  const other = await fetch(B + '/worker/other.mjs', { redirect: 'manual' });
  check('worker download: only these two paths are public', other.status !== 200, other.status);
}

// Self-update (docs/ops/launcher.md "Self-update"): latest.json carries the release signature only when one was made for
// this very bundle, and a downloaded worker carrying the signing key's public half installs that release from the
// server. A throwaway key; the signature file sits where scripts/build-artifact.sh puts it (.next/worker-signature.json).
{
  const ROOT = fileURLToPath(new URL('../../', import.meta.url));
  const sigFile = path.join(ROOT, '.next', 'worker-signature.json');
  const saved = fs.existsSync(sigFile) ? fs.readFileSync(sigFile) : null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-e2e-selfupdate-'));
  try {
    fs.rmSync(sigFile, { force: true });
    const latest0 = await (await fetch(B + '/worker/latest.json')).json();
    check('self-update: an unsigned release has no signature in latest.json and carries the code version', !('signature' in latest0) && /^0\.\d+\.\d+$/.test(latest0.version), JSON.stringify(latest0).slice(0, 200));
    const key = generateKeyPairSync('ed25519');
    const pub = publicKeyText(key.publicKey);
    const write = (rec) => fs.writeFileSync(sigFile, JSON.stringify(rec));
    // What the signing step does: the release version from a time, the bundle of these files at that version, signed.
    const W = fileURLToPath(new URL('../../worker/', import.meta.url));
    const { files, loader } = readWorkerFiles(W); // the .mjs files and the skills, as the server reads them
    const V = releaseVersionAt(Date.UTC(2026, 10, 20, 12, 0, 0) / 1000);
    const rel = bundleFrom(files, loader, V);
    write({ version: V, sha256: 'a'.repeat(64), signature: signRelease({ version: V, sha256: 'a'.repeat(64) }, key.privateKey) });
    const other = await (await fetch(B + '/worker/latest.json')).json();
    check('self-update: a signature made for another bundle is not served', !('signature' in other) && other.sha256 === latest0.sha256);
    const signature = signRelease(rel, key.privateKey);
    write({ version: V, sha256: rel.sha256, signature });
    const latest = await (await fetch(B + '/worker/latest.json')).json();
    check('self-update: latest.json serves the signed release (its version, its bundle, its signature), and it verifies', latest.version === V && latest.sha256 === rel.sha256 && latest.signature === signature && verifyRelease(latest, [pub]), JSON.stringify(latest).slice(0, 200));
    const served = await (await fetch(B + '/worker/work-os-worker.mjs')).text();
    check('self-update: the download is that signed bundle', createHash('sha256').update(served).digest('hex') === rel.sha256);

    // A worker installed from an older signed release that carries the test key updates itself from the server.
    files['release-keys.mjs'] = `export const RELEASE_KEYS = ['${pub}'];\n`;
    const old = bundleFrom(files, loader, releaseVersionAt(Date.UTC(2026, 10, 19) / 1000));
    const file = path.join(tmp, 'work-os-worker.mjs');
    fs.writeFileSync(file, old.body);
    const unpacked = spawnSync(process.execPath, [file, 'unpack'], { encoding: 'utf8' });
    const probe = `const u = await import(${JSON.stringify(pathToFileURL(path.join(tmp, 'worker', 'update.mjs')).href)}); console.log(JSON.stringify(await u.selfUpdate({ baseUrl: ${JSON.stringify(B)}, file: ${JSON.stringify(path.join(tmp, 'status.json'))} })));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 120000 });
    const res = (() => { try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return null; } })();
    const read = (n) => { try { return fs.readFileSync(path.join(tmp, 'worker', n), 'utf8').trim(); } catch { return ''; } };
    check('self-update: a downloaded worker with the key installs the signed release from the server', unpacked.status === 0 && res?.result === 'updated' && res.version === V && read('BUNDLE') === rel.sha256 && read('RELEASE') === V, `${r.stderr.slice(0, 300)} ${r.stdout.slice(0, 300)}`);
    check('self-update: the new code is the server\'s', fs.readFileSync(file, 'utf8') === served);
    const again = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 120000 });
    check('self-update: the next check finds it current', /"result":"current"/.test(again.stdout), again.stdout.slice(0, 200));
    // The same worker without the key refuses the release.
    files['release-keys.mjs'] = `export const RELEASE_KEYS = ['${publicKeyText(generateKeyPairSync('ed25519').publicKey)}'];\n`;
    const old2 = bundleFrom(files, loader, releaseVersionAt(Date.UTC(2026, 10, 19) / 1000));
    fs.writeFileSync(file, old2.body);
    spawnSync(process.execPath, [file, 'unpack'], { encoding: 'utf8' });
    const r2 = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 120000 });
    const res2 = (() => { try { return JSON.parse(r2.stdout.trim().split('\n').pop()); } catch { return null; } })();
    check('self-update: a worker without that key refuses it and keeps its code', res2?.result === 'refused' && res2.reason === 'bad signature' && read('BUNDLE') === old2.sha256, r2.stdout.slice(0, 300));
    // A worker already on a later release refuses this one (no downgrade).
    files['release-keys.mjs'] = `export const RELEASE_KEYS = ['${pub}'];\n`;
    const newer = bundleFrom(files, loader, releaseVersionAt(Date.UTC(2026, 10, 21) / 1000));
    fs.writeFileSync(file, newer.body);
    spawnSync(process.execPath, [file, 'unpack'], { encoding: 'utf8' });
    const r3 = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', timeout: 120000 });
    check('self-update: a worker on a later release refuses an older one', /"result":"refused","reason":"version 20261120\.120000 is not newer than 20261121\.000000"/.test(r3.stdout) && read('BUNDLE') === newer.sha256, r3.stdout.slice(0, 300));
  } finally {
    if (saved) fs.writeFileSync(sigFile, saved); else fs.rmSync(sigFile, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const A = await mkDevice('dev-A'), Bd = await mkDevice('dev-B');

// The self-update block of a worker's status is kept only when it says it is on, each field checked and cut.
{
  const S = await mkDevice('dev-selfupdate'); // its own device: the per-device rate limit counts calls
  const su = async (selfUpdate) => { await api(S.key, 'POST', '/api/worker/status', { worker: { version: '0.5.0', os: 'win32', selfUpdate }, jobs: [], sessions: [] }); return (await db.collection('devices').findOne({ _id: S.id })).worker?.selfUpdate; };
  const ok = await su({ on: true, updatedAt: '2026-11-20T10:00:00.000Z', from: '0.4.0', problem: 'update refused: bad signature' });
  check('status: worker.selfUpdate kept (date, version, problem)', ok && ok.updatedAt instanceof Date && ok.updatedAt.toISOString() === '2026-11-20T10:00:00.000Z' && ok.from === '0.4.0' && ok.problem === 'update refused: bad signature', JSON.stringify(ok));
  const bad = await su({ on: true, updatedAt: 'not a date', from: '1; rm', problem: 'x\u0000\u001b[31m'.padEnd(400, 'y') });
  check('status: bad selfUpdate fields are dropped or cut', bad && bad.updatedAt === null && bad.from === null && bad.problem.length <= 160 && !/[\u0000-\u001f]/.test(bad.problem), JSON.stringify(bad));
  check('status: selfUpdate without on is not kept', (await su({ updatedAt: '2026-11-20T10:00:00.000Z' })) === undefined);
}
const wos = await mkWos();
const rev = await mkDevice('dev-revoked'); await db.collection('devices').updateOne({ _id: rev.id }, { $set: { revokedAt: new Date() } });

// auth
for (const [label, key] of [['no key', null], ['wos_ key', wos], ['Claude chat key', MCP], ['revoked wkr_', rev.key], ['garbage wkr_', 'wkr_' + 'a'.repeat(43)], ['wkr_ too short', 'wkr_abc']]) {
  for (const [m, p, b] of [['GET', '/api/worker/jobs'], ['POST', '/api/worker/folders', { folders: [] }], ['POST', '/api/worker/status', {}]]) {
    const r = await api(key, m, p, b);
    check(`refuse ${label} on ${m} ${p}`, r.status === 401, r.status);
  }
}
const r0 = await api(A.key, 'POST', '/api/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { accept: 'application/json, text/event-stream' });
check('wkr_ key refused on /api/mcp', r0.status === 401, r0.status);
const r1 = await fetch(B + '/today', { headers: { authorization: `Bearer ${A.key}` }, redirect: 'manual' });
check('wkr_ key does not open UI', r1.status === 307 || r1.status === 302 || r1.status === 401, r1.status);
const r2 = await api(A.key, 'GET', '/api/export');
check('wkr_ key refused on other /api route', r2.status === 401 || r2.status === 404, r2.status);
check('valid wkr_ GET jobs', (await api(A.key, 'GET', '/api/worker/jobs')).status === 200);
check('lastSeenAt set', !!(await db.collection('devices').findOne({ _id: A.id })).lastSeenAt);

// folders validation
const good = { id: 'f_good1', name: 'pms', git: true, remote: 'github.com/Om/PMS.git', branch: 'master' };
const post = f => api(A.key, 'POST', '/api/worker/folders', { folders: Array.isArray(f) ? f : [f] });
check('good folder accepted', (await post(good)).status === 200);
for (const bad of ['C:\\Users\\om\\pms', 'c:/work/pms', '/home/om/pms', '~/pms', '\\\\server\\share', '../x', 'a/../b', 'D:foo']) {
  const r = await post({ ...good, id: 'f_bad01', name: bad }); check(`path-like name rejected: ${bad}`, r.status === 400, r.status);
}
const r3 = await post({ ...good, id: 'f_rel001', name: 'AKAR-wt\\debt-3' }); check('backslash inside relative name accepted + normalised to /', r3.status === 200);
check('stored as AKAR-wt/debt-3', !!(await db.collection('workerFolders').findOne({ _id: `${A.id}:f_rel001`, name: 'AKAR-wt/debt-3' })));
check('name >120 rejected', (await post({ ...good, id: 'f_long01', name: 'x'.repeat(121) })).status === 400);
check('bad id rejected', (await post({ ...good, id: 'a b' })).status === 400);
check('short id rejected', (await post({ ...good, id: 'abc' })).status === 400);
check('missing name rejected', (await post({ id: 'f_noname' })).status === 400);
check('non-array folders rejected', (await api(A.key, 'POST', '/api/worker/folders', { folders: 'x' })).status === 400);
check('non-JSON rejected 400', (await api(A.key, 'POST', '/api/worker/folders', 'not json')).status === 400);
check('null body -> 400 not 500', (await api(A.key, 'POST', '/api/worker/folders', 'null')).status === 400);
check('body too large -> 413', (await api(A.key, 'POST', '/api/worker/folders', JSON.stringify({ folders: [], pad: 'x'.repeat(1_100_000) }))).status === 413);
check('>3000 folders rejected', (await post(Array.from({ length: 3001 }, (_, i) => ({ id: `f_${String(i).padStart(6, '0')}`, name: `n${i}` })))).status === 400);
const remotes = [
  ['https://user:s3cretpw@github.com/Om/Repo.git', 'om/repo'],
  ['https://x-access-token:ghp_ABCDEF@github.com/Om/Repo', 'om/repo'],
  ['git@github.com:Om/Repo.git', 'om/repo'],
  ['ssh://git@gitlab.com/grp/sub/proj.git', 'sub/proj'],
  ['not a remote', null],
  ['https://user:pw@host/', null],
];
const sent = remotes.map(([r], i) => ({ id: `f_rem${i}x`, name: `rem${i}`, git: true, remote: r }));
const rr = await post(sent); check('remotes batch accepted (bad remotes dropped, folder kept)', rr.status === 200, JSON.stringify(rr.body));
for (let i = 0; i < remotes.length; i++) {
  const d = await db.collection('workerFolders').findOne({ _id: `${A.id}:f_rem${i}x` });
  const got = d?.remote ?? null; const want = remotes[i][1];
  check(`remote ${remotes[i][0].replace(/:[^:@/]*@/, ':***@')} -> ${want}`, got === want, `got ${got}`);
}
const all = JSON.stringify(await db.collection('workerFolders').find({}).toArray());
check('no credentials stored anywhere', !/s3cretpw|ghp_ABCDEF/.test(all));
const rep = await post([good]); check('rescan: known=1', rep.body?.known === 1, JSON.stringify(rep.body));
check('others marked missing, not deleted', (await db.collection('workerFolders').countDocuments({ deviceId: A.id })) > 1 && (await db.collection('workerFolders').countDocuments({ deviceId: A.id, missing: true })) > 1);
check('rescan with empty list marks all missing', (await post([])).body?.ok === true);
await post([good]);

// jobs / isolation
await mcp('add_project', { name: 'LT Project' });
const pid = (await db.collection('projects').findOne({ name: 'LT Project' }))._id;
await db.collection('workerFolders').updateOne({ _id: `${A.id}:f_good1` }, { $set: { projectId: pid, linkedAt: new Date() } });
const jb = await api(A.key, 'GET', '/api/worker/jobs');
check('links include linked folder', jb.body.links?.length === 1 && jb.body.links[0].folderId === 'f_good1' && jb.body.links[0].projectName === 'LT Project', JSON.stringify(jb.body));
check('device B sees no A links', (await api(Bd.key, 'GET', '/api/worker/jobs')).body.links.length === 0);
const sid = randomUUID();
await db.collection('workerSessions').insertOne({ _id: sid, deviceId: A.id, folderId: 'f_good1', projectId: pid, state: 'starting', startedAt: new Date(), updatedAt: new Date() });
await db.collection('workerJobs').insertOne({ _id: 'j_iso1', deviceId: A.id, kind: 'start', sessionId: sid, folderId: 'f_good1', projectId: pid, createdAt: new Date(), takenAt: null, doneAt: null });
check('B does not see A job', (await api(Bd.key, 'GET', '/api/worker/jobs')).body.jobs.length === 0);
await api(Bd.key, 'POST', '/api/worker/status', { jobs: [{ id: 'j_iso1', ok: true }], sessions: [{ sessionId: sid, folderId: 'f_good1', state: 'dead' }] });
let jd = await db.collection('workerJobs').findOne({ _id: 'j_iso1' }), sd = await db.collection('workerSessions').findOne({ _id: sid });
check('B cannot complete A job', jd.doneAt === null);
check('B cannot change A session', sd.state === 'starting');
check('B cannot invent a session', (await api(Bd.key, 'POST', '/api/worker/status', { sessions: [{ sessionId: randomUUID(), folderId: 'x', state: 'running' }] })).status === 200 && (await db.collection('workerSessions').countDocuments({ deviceId: Bd.id })) === 0);
const jA = await api(A.key, 'GET', '/api/worker/jobs'); check('A gets its job', jA.body.jobs.length === 1 && jA.body.jobs[0].id === 'j_iso1' && jA.body.jobs[0].kind === 'start' && jA.body.jobs[0].sessionId === sid, JSON.stringify(jA.body.jobs));
check('job handed out once', (await api(A.key, 'GET', '/api/worker/jobs')).body.jobs.length === 0);
await db.collection('workerJobs').updateOne({ _id: 'j_iso1' }, { $set: { takenAt: new Date(Date.now() - 11 * 60_000) } });
check('job re-offered after 10 min', (await api(A.key, 'GET', '/api/worker/jobs')).body.jobs.length === 1);
await api(A.key, 'POST', '/api/worker/status', { worker: { version: '0.1.0', os: 'win32' }, jobs: [{ id: 'j_iso1', ok: true }], sessions: [{ sessionId: sid, folderId: 'f_good1', state: 'running' }] });
jd = await db.collection('workerJobs').findOne({ _id: 'j_iso1' }); sd = await db.collection('workerSessions').findOne({ _id: sid });
check('A completes its job + session running', jd.doneAt && jd.ok === true && sd.state === 'running');
check('device worker info stored', (await db.collection('devices').findOne({ _id: A.id })).worker?.os === 'win32');
check('junk entries in status ignored (200)', (await api(A.key, 'POST', '/api/worker/status', { jobs: [null, 1, 'x'], sessions: [null, 3, { sessionId: 'nope', state: 'running' }, { sessionId: sid, state: 'weird' }] })).status === 200);
check('session state unchanged by weird state', (await db.collection('workerSessions').findOne({ _id: sid })).state === 'running');
// S8 follow-up 6: diedAt is the first time the record goes dead or stopped; a later dead -> stopped bump keeps it (state() reads it as the death time).
{
  await api(A.key, 'POST', '/api/worker/status', { sessions: [{ sessionId: sid, folderId: 'f_good1', state: 'dead' }] });
  const d1 = await db.collection('workerSessions').findOne({ _id: sid });
  await new Promise(r => setTimeout(r, 30));
  await api(A.key, 'POST', '/api/worker/status', { sessions: [{ sessionId: sid, folderId: 'f_good1', state: 'stopped' }] });
  const d2 = await db.collection('workerSessions').findOne({ _id: sid });
  check('S8 follow-up 6: the record going dead stores diedAt; a later dead to stopped bump keeps it and moves updatedAt', d1.state === 'dead' && d1.diedAt instanceof Date && d2.state === 'stopped' && d2.diedAt?.getTime() === d1.diedAt.getTime() && d2.updatedAt.getTime() > d1.updatedAt.getTime(), JSON.stringify([d1.diedAt, d2.diedAt, d1.updatedAt, d2.updatedAt]));
  await db.collection('workerSessions').updateOne({ _id: sid }, { $set: { state: 'running' }, $unset: { diedAt: '' } });
}
check('jobs not array -> 400', (await api(A.key, 'POST', '/api/worker/status', { jobs: 'x' })).status === 400);
const sid2 = randomUUID();
await db.collection('workerSessions').insertOne({ _id: sid2, deviceId: A.id, folderId: 'f_good1', projectId: pid, state: 'starting', startedAt: new Date(), updatedAt: new Date() });
await db.collection('workerJobs').insertOne({ _id: 'j_fail1', deviceId: A.id, kind: 'start', sessionId: sid2, createdAt: new Date(), takenAt: new Date(), doneAt: null });
await api(A.key, 'POST', '/api/worker/status', { jobs: [{ id: 'j_fail1', ok: false, error: 'e'.repeat(500) }] });
const fs2 = await db.collection('workerSessions').findOne({ _id: sid2 }); check('failed job -> session failed, error <=300', fs2.state === 'failed' && fs2.error.length === 300);

// session origin, reopen list (docs/ops/launcher.md "Reopen after a restart")
{
  const V = await mkDevice('dev-vs'); // its own device: the per-device rate limit counts calls
  const s1 = randomUUID(), s2 = randomUUID();
  const item = (id, o = {}) => ({ sessionId: id, folder: 'pms', title: 't', lastActiveAt: Date.now() - 1000, subagentsActive: 0, startedByWorkOs: false, running: true, origin: 'vscode', ...o });
  const st = b => api(V.key, 'POST', '/api/worker/status', b);
  check('claudeSessions with origin vscode/cli/other accepted', (await st({ claudeSessions: [item(s1), item(s2, { origin: 'cli' })] })).status === 200);
  const dv = await db.collection('devices').findOne({ _id: V.id });
  check('origin stored per session', dv.claudeSessions.items.find(i => i.sessionId === s1)?.origin === 'vscode' && dv.claudeSessions.items.find(i => i.sessionId === s2)?.origin === 'cli');
  check('claudeSessions without origin still accepted (older worker)', (await st({ claudeSessions: [item(s1, { origin: undefined })] })).status === 200);
  check('bad origin rejected', (await st({ claudeSessions: [item(s1, { origin: 'rm -rf' })] })).status === 400);
  const ro = (o = {}) => ({ sessionId: s1, origin: 'vscode', title: 'Fix login', folder: 'pms', ...o });
  check('reopen list accepted and stored', (await st({ reopen: [ro(), ro({ sessionId: s2, origin: 'cli' })] })).status === 200 && (await db.collection('devices').findOne({ _id: V.id })).reopen?.items.length === 2);
  for (const [label, bad] of [['not an array', 'x'], ['path as folder', [ro({ folder: 'C:\\Users\\om\\pms' })]], ['slash in folder', [ro({ folder: 'a/b' })]], ['backslash in folder', [ro({ folder: 'a\\b' })]], ['dot-dot folder', [ro({ folder: '..' })]], ['dot folder', [ro({ folder: '.' })]], ['bad origin', [ro({ origin: 'x' })]], ['bad id', [ro({ sessionId: 'nope' })]], ['duplicate id', [ro(), ro()]], ['over 20', Array.from({ length: 21 }, () => ro({ sessionId: randomUUID() }))], ['extra title type', [ro({ title: 5 })]]]) {
    check(`reopen rejected: ${label}`, (await st({ reopen: bad })).status === 400);
  }
  check('rejected reopen left the stored list alone', (await db.collection('devices').findOne({ _id: V.id })).reopen?.items.length === 2);
  check('status without reopen leaves it alone', (await st({ worker: { version: '0.2.0', os: 'win32' } })).status === 200 && (await db.collection('devices').findOne({ _id: V.id })).reopen?.items.length === 2);
  check('empty reopen clears it (the worker reopened or dismissed)', (await st({ reopen: [] })).status === 200 && !(await db.collection('devices').findOne({ _id: V.id })).reopen);
  // new job kinds travel without a session id; a failed vscode job never marks a session failed
  const sid3 = randomUUID();
  await db.collection('workerSessions').insertOne({ _id: sid3, deviceId: V.id, folderId: 'f_good1', projectId: pid, state: 'running', startedAt: new Date(), updatedAt: new Date() });
  await db.collection('workerJobs').insertMany([
    { _id: 'j_ro1', deviceId: V.id, kind: 'reopen', createdAt: new Date(), takenAt: null, doneAt: null },
    { _id: 'j_vs1', deviceId: V.id, kind: 'vscode', sessionId: sid3, createdAt: new Date(), takenAt: null, doneAt: null },
  ]);
  const jj = (await api(V.key, 'GET', '/api/worker/jobs')).body.jobs;
  check('reopen job delivered without a session id', jj.find(j => j.id === 'j_ro1')?.kind === 'reopen' && !('sessionId' in jj.find(j => j.id === 'j_ro1')), JSON.stringify(jj));
  check('vscode job delivered with its session id only', jj.find(j => j.id === 'j_vs1')?.sessionId === sid3 && !('folderId' in jj.find(j => j.id === 'j_vs1')));
  await st({ jobs: [{ id: 'j_vs1', ok: false, error: 'folder not linked to a project' }, { id: 'j_ro1', ok: true }] });
  check('failed vscode job is recorded but the running session stays running', (await db.collection('workerJobs').findOne({ _id: 'j_vs1' })).error === 'folder not linked to a project' && (await db.collection('workerSessions').findOne({ _id: sid3 })).state === 'running');
}

// S8 fix 5 (item 2): a report that changes a session's word by time alone (working to idle, the same lastActiveAt) refreshes the page: the old list is judged at its own time.
{
  const E = await fetch(B + '/api/auth/sign-in/email', { method: 'POST', headers: { origin: B, 'content-type': 'application/json' }, body: JSON.stringify({ email: 'e2e-owner@example.test', password: 'testpass-e2e-123' }), redirect: 'manual' });
  const cookie = E.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => !/=$/.test(c)).join('; ');
  const H = await mkDevice('dev-hint-time');
  let text = '';
  const ac = new AbortController();
  fetch(B + '/api/stream', { headers: { accept: 'text/event-stream', cookie }, signal: ac.signal }).then(async r => { const dec = new TextDecoder(); try { for await (const c of r.body) text += dec.decode(c, { stream: true }); } catch {} }, () => {});
  const until = async (fn, ms = 6000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return true; await new Promise(r => setTimeout(r, 100)); } return false; };
  const helloSeen = await until(() => text.includes('event: hello'));
  const sidT = randomUUID();
  const lastActive = Date.now() - 190_000; // 10 seconds before the first list's time (3 minutes ago), 3 minutes 10 seconds before now
  const rep = () => api(H.key, 'POST', '/api/worker/status', { worker: { version: '0.5.0', os: 'win32' }, jobs: [], sessions: [], claudeSessions: [{ sessionId: sidT, folder: 'alpha', title: 'Time only', lastActiveAt: lastActive, subagentsActive: 0, startedByWorkOs: false, running: true }] });
  await rep();
  await db.collection('devices').updateOne({ _id: H.id }, { $set: { 'claudeSessions.at': new Date(Date.now() - 180_000) } }); // the first report arrived 3 minutes ago: working at its time
  await new Promise(r => setTimeout(r, 800));
  const hints = () => (text.match(/event: hint\ndata: [^\n]*"claude"/g) ?? []).length;
  const n0 = hints();
  const r2 = await rep();
  const sent = await until(() => hints() > n0);
  check('two reports 3 minutes apart, same lastActiveAt (working then idle): the page gets a refresh hint', helloSeen && r2.status === 200 && sent, JSON.stringify({ helloSeen, status: r2.status, n0, text: text.slice(-300) }));
  // S8 round 5 (item 2b): the word has changed with time (the list is 3 minutes old); two reports that send no claudeSessions send no hint (parts the report did not send count as unchanged)
  await db.collection('devices').updateOne({ _id: H.id }, { $set: { 'claudeSessions.at': new Date(Date.now() - 180_000) } }); // the list is 3 minutes old again: the word it showed has changed with time
  await new Promise(r => setTimeout(r, 800));
  const n1 = hints();
  const bare = () => api(H.key, 'POST', '/api/worker/status', { worker: { version: '0.5.0', os: 'win32' }, jobs: [], sessions: [] });
  const b1 = await bare();
  await new Promise(r => setTimeout(r, 300));
  const b2 = await bare();
  await new Promise(r => setTimeout(r, 1200));
  check('two reports without claudeSessions after the word changed with time: no refresh hint', b1.status === 200 && b2.status === 200 && hints() === n1, JSON.stringify({ n1, now: hints(), s: [b1.status, b2.status], text: text.slice(-300) }));
  ac.abort();
}

// rate limit
const L = await mkDevice('dev-rate');
let first429 = -1;
for (let i = 1; i <= 70; i++) { const r = await api(L.key, 'GET', '/api/worker/jobs'); if (r.status === 429 && first429 < 0) first429 = i; }
check('rate limit: 429 starts at call 61', first429 === 61, `first 429 at ${first429}`);
check('rate limit is per device (A still OK)', (await api(A.key, 'GET', '/api/worker/jobs')).status === 200);
await db.collection('devices').updateOne({ _id: Bd.id }, { $set: { revokedAt: new Date() } });
check('revoked B refused', (await api(Bd.key, 'GET', '/api/worker/jobs')).status === 401);
await finish();
