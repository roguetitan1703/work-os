// Timing only (Groundwork S7 review): 50 prompt events with deliver on a project with a held Now and two Next lines. Prints ms; no assertion.
import { randomUUID } from 'node:crypto';
import { B, ME, check, finish, makeUser, mkDevice, mkKey, rawDb } from './lib.mjs';
import { mcpH, must } from './flow-lib.mjs';

const call = async (url, cred, body = {}) => {
  const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', 'x-work-os-hook': '4', ...(cred ? { authorization: `Bearer ${cred}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const ago = min => new Date(Date.now() - min * 60_000);
const hdr = sess => ({ 'X-Work-OS-Session': sess });
const K = (userId, sid) => `${userId}:${sid}`;

try {
  const T = await makeUser({ email: 'tess-hold@example.test', name: 'Tess', orgId: ME.orgId, role: 'member' }); // before the first call: member names are cached
  const kA = await mkKey({ agent: 'claude-code', name: 'Hold Om' });
  const kT = await mkKey({ agent: 'claude-code', userId: T.userId, name: 'Hold Tess' });
  const fx = await mkKey({ agent: 'claude-code', name: 'Hold fixture' });
  const pcO = await mkDevice('hold-om');
  const pcT = await mkDevice('hold-tess');
  await rawDb.collection('devices').updateOne({ _id: pcO.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'hold-om' } });
  await rawDb.collection('devices').updateOne({ _id: pcT.id }, { $set: { ownerId: T.userId, orgId: ME.orgId, name: 'hold-tess' } });
  const list = (pc, items) => rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { claudeSessions: { at: new Date(), items } } });
  const noList = pc => rawDb.collection('devices').updateOne({ _id: pc.id }, { $unset: { claudeSessions: '' } });
  const item = (sessionId, running) => ({ sessionId, folder: 'f', title: 't', lastActiveAt: new Date(), subagentsActive: 0, startedByWorkOs: false, running });

  let n = 0;
  /** One project with a State (Now and two Next lines), a folder on each person's computer, and helpers to start hook sessions on it. */
  const scene = async () => {
    const tag = `hold${++n}`;
    const name = `Hold ${tag}`;
    const pid = (await must(kA, 'add_project', { name, visibility: 'org', code: [{ remote: `acme/hold-${tag}` }] })).project.id;
    for (const [pc, owner] of [[pcO, ME], [pcT, T]]) {
      await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:${tag}`, deviceId: pc.id, folderId: tag, name: `C:/code/${tag}`, git: true, remote: `acme/hold-${tag}`, projectId: pid, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: owner.userId });
    }
    // set_now needs a session Work OS knows: a fixture session, whose row is removed again.
    await must(fx, 'start_work', { project: name, session: `fx-${tag}` }, hdr(`fx-${tag}`));
    await must(fx, 'save_state', { project: name, base_version: 0, session: `fx-${tag}`, ops: [{ op: 'set_now', text: `Hold ${tag} goal` }, { op: 'add_next', text: `Hold ${tag} line one, long enough to matter` }, { op: 'add_next', text: `Hold ${tag} line two, long enough to matter` }] });
    await rawDb.collection('presence').deleteMany({ session: `fx-${tag}` });
    const sdoc = () => rawDb.collection('states').findOne({ _id: pid });
    const start = async (pc, label, machine) => {
      const cc = randomUUID();
      const r = await call('/api/agent/start', pc.key, { folders: [tag], remote: `https://github.com/acme/hold-${tag}.git`, branch: 'main', path: `C:/code/${tag}`, label, ccSession: cc, source: 'startup', machine });
      if (r.status !== 200) throw new Error(`start ${label}: ${r.text.slice(0, 200)}`);
      return { token: r.json.token, sid: r.json.brief.session, cc };
    };
    const set = (sid, s, unset) => rawDb.collection('presence').updateMany({ session: sid, projectId: pid }, { ...(s ? { $set: s } : {}), ...(unset ? { $unset: unset } : {}) });
    const msg = id => rawDb.collection('messages').findOne({ _id: id });
    return { tag, name, pid, sdoc, start, set, msg, om: (label) => start(pcO, label, 'hold-om'), tess: (label) => start(pcT, label, 'hold-tess') };
  };
  const holdNow = (pid, userId, sid, label) => rawDb.collection('states').updateOne({ _id: pid }, { $set: { 'now.hold': { key: K(userId, sid), label, at: ago(60) } } });
  const holdLine = (pid, i, userId, sid, label) => rawDb.collection('states').updateOne({ _id: pid }, { $set: { [`next.${i}.hold`]: { key: K(userId, sid), label, at: ago(50) } } });

  const S = await scene();
  const A = await S.om('T A');
  const Bs = await S.om('T B');
  await holdNow(S.pid, ME.userId, A.sid, 'T A');
  await holdLine(S.pid, 0, ME.userId, Bs.sid, 'T B');
  await list(pcO, [item(A.cc, true), item(Bs.cc, true)]);
  const ts = [];
  for (let i = 0; i < 50; i++) { const t0 = performance.now(); await call('/api/agent/event', Bs.token, { event: 'prompt', deliver: true }); ts.push(performance.now() - t0); }
  ts.sort((a, b) => a - b);
  console.log(`EVENT-TIMING total=${ts.reduce((a, b) => a + b, 0).toFixed(0)}ms median=${ts[25].toFixed(1)}ms p90=${ts[45].toFixed(1)}ms min=${ts[0].toFixed(1)}ms`);
  check('timing ran', true);
} catch (e) {
  check('event-timing (error)', false, e?.stack || String(e));
}
await finish();
