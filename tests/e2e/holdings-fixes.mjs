// Groundwork S7 review fixes (docs/plans/groundwork.md section 7, the 15 Dec review):
//   F1  a Parked line whose task a working session is on is not unparked, edited or archived by a third session (the line guard reads Parked lines too).
//   F2  an open idle session quiet for 30 hours with its process running keeps Now and its line, and is not swept (the worker's list owns the process).
// Seed profile: none.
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

  // ── F1: a Parked line on a task a working session is on.
  {
    const S = await scene();
    const A = await S.om('F1 A');
    const Bs = await S.om('F1 B');
    const t = (await must(kA, 'add_task', { title: 'F1 task', project: S.name })).created;
    const ver = async () => (await S.sdoc()).version;
    const run = async (who, ops) => mcpH(kA, 'save_state', { project: S.name, base_version: await ver(), session: who.cc, ops });
    const a1 = await run(A, [{ op: 'add_next', text: 'F1 parked candidate line', ref: t.ref }]);
    check('F1: setup: the line is added', !a1.isError, a1.text.slice(0, 200));
    const id = (await S.sdoc()).next.find(l => l.text.includes('F1 parked candidate'))?.id;
    const p1 = await run(A, [{ op: 'park_line', id }]);
    check('F1: setup: the line is parked', !p1.isError && (await S.sdoc()).next.every(l => l.id !== id), p1.text.slice(0, 200));
    // B goes on the task and is working.
    await call('/api/agent/event', Bs.token, { event: 'prompt' });
    await must(kA, 'set_doing', { task: t.ref, session: Bs.cc }, hdr(Bs.cc));
    await S.set(Bs.sid, { activity: { state: 'working', at: new Date() }, lastSeen: new Date() });
    const parked = async () => (await rawDb.collection('stateParked').findOne({ projectId: S.pid, text: /F1 parked candidate/ }));
    check('F1: setup: the Parked row keeps its task ref', (await parked())?.ref === t.ref, JSON.stringify(await parked()));
    const parkedId = (await parked())?.id ?? id;
    for (const [what, op] of [['unpark', { op: 'unpark', id: parkedId }], ['edit_line', { op: 'edit_line', id: parkedId, find: 'candidate', new: 'edited by A' }], ['archive_line', { op: 'archive_line', id: parkedId }]]) {
      const v0 = await ver();
      const r = await run(A, [op]);
      check(`F1: ${what} of a Parked line on a working session's task is refused`, r.isError && /is held by/.test(r.text) && /Parked line/.test(r.text) && (await ver()) === v0, r.text.slice(0, 220));
    }
    // The session on the task itself may.
    const r2 = await run(Bs, [{ op: 'edit_line', id: parkedId, find: 'candidate', new: 'by B' }]);
    check('F1: the session on the task edits its Parked line', !r2.isError, r2.text.slice(0, 200));
  }

  // ── F2: an open idle session quiet for 30 hours, process running, current list: keeps Now and its line, and is not swept.
  {
    const S = await scene();
    const A = await S.om('F2 A');
    const Bs = await S.om('F2 B');
    await S.set(A.sid, { activity: { state: 'idle', at: ago(30 * 60) }, lastSeen: ago(30 * 60) });
    await list(pcO, [item(A.cc, true)]);
    await holdNow(S.pid, ME.userId, A.sid, 'F2 A');
    await holdLine(S.pid, 0, ME.userId, A.sid, 'F2 A');
    const m = await must(kA, 'send_message', { to: A.sid, project: S.name, kind: 'fyi', body: 'F2: for A', session: Bs.cc });
    await call('/api/agent/event', Bs.token, { event: 'prompt', deliver: true });
    const keyA = K(ME.userId, A.sid);
    const d = await S.sdoc();
    check('F2: the quiet open session still holds Now', d.now?.hold?.key === keyA, JSON.stringify(d.now?.hold));
    const got = await must(kA, 'get_state', { project: S.name, session: Bs.cc });
    check('F2: get_state does not mark the Now holder gone', got.state?.now?.holderGone !== true, JSON.stringify(got.state?.now));
    check('F2: its line is kept and not left', d.next[0].hold?.key === keyA && !d.next[0].left, JSON.stringify(d.next[0]));
    check('F2: its message still names it', JSON.stringify((await S.msg(m.id)).toSids) === JSON.stringify([keyA]), JSON.stringify((await S.msg(m.id)).toSids));
    check('F2: its row is not swept', !(await rawDb.collection('presence').findOne({ session: A.sid, projectId: S.pid })).swept);
  }
} catch (e) {
  check('holdings-fixes (error)', false, e?.stack || String(e));
}
await finish();
