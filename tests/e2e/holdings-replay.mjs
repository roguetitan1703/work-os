// Groundwork S7, holdings (docs/plans/groundwork.md section 7: R4a, R4b, R4c, R4d and the guards of G4 this file can reach through the
// public surfaces). A hold is in force while its session is not gone, judged with the worker's evidence (lib/session/state.ts):
//   R4a  an open idle session (process running) keeps its Next line and its unread message when a sibling takes a turn (the sweep).
//   R4b  a Now holder that is gone (only session of its person, quiet for 3 hours; or its row deleted) is shown as gone: get_state says
//        holderGone and "Now is free to take", the compact text has no "held by"; a message to the project still goes to its key and the
//        sender's note says nobody of its person is on the project now (decision 6).
//   R4c  the lead is an open idle holder (process running), not its live sibling.
//   R4d  "busy" is judged with evidence: a holder whose process the worker says stopped does not refuse a Now take; with no list it still does.
//   G4   guards: a save by another session while Now is gone leaves the stored hold as it is; a session that ended keeps its line for 20
//        minutes and not for 40; four gone rows, one call sweeps three; two rows of one key, end_work on one leaves the other's hold.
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

  // ── R4a, case idle-off-no-wake, second face: A is open and idle 90 minutes with its process running; sibling B takes a turn.
  {
    const S = await scene();
    const A = await S.om('R4a A');
    const Bs = await S.om('R4a B');
    await S.set(A.sid, { activity: { state: 'idle', at: ago(90) }, lastSeen: ago(60) });
    await list(pcO, [item(A.cc, true)]);
    await holdLine(S.pid, 0, ME.userId, A.sid, 'R4a A');
    const m = await must(kA, 'send_message', { to: A.sid, project: S.name, kind: 'fyi', body: 'R4a: for A', session: Bs.cc });
    const keyA = K(ME.userId, A.sid);
    check('R4a: setup: the message is addressed to A', JSON.stringify((await S.msg(m.id)).toSids) === JSON.stringify([keyA]), JSON.stringify((await S.msg(m.id)).toSids));
    const d = await call('/api/agent/event', Bs.token, { event: 'prompt', deliver: true });
    check('R4a: the sibling’s prompt with deliver answered', d.status === 200, d.text.slice(0, 160));
    const line = (await S.sdoc()).next[0];
    check('R4a: A (open, idle, process running) still holds its Next line (line.hold.key is A)', line.hold?.key === keyA && !line.left, JSON.stringify(line));
    check('R4a: its unread message still names A', JSON.stringify((await S.msg(m.id)).toSids) === JSON.stringify([keyA]), JSON.stringify((await S.msg(m.id)).toSids));
    check('R4a: A’s row is not swept', !(await rawDb.collection('presence').findOne({ session: A.sid, projectId: S.pid })).swept);
  }

  // ── R4b, case dead-holdings: A holds Now, is the only session of its person, quiet for 3 hours, no list. B of another person is live.
  {
    const S = await scene();
    const A = await S.om('R4b A');
    const Bt = await S.tess('R4b B');
    await noList(pcO);
    await S.set(A.sid, { activity: { state: 'idle', at: ago(180) }, lastSeen: ago(180) });
    await holdNow(S.pid, ME.userId, A.sid, 'R4b A');
    const keyA = K(ME.userId, A.sid);
    const pass = async which => {
      const r = which === 'quiet' ? await mcpH(kT, 'send_message', { project: S.name, kind: 'fyi', body: `R4b ${which}`, session: Bt.cc }) : null;
      const got = await must(kT, 'get_state', { project: S.name, session: Bt.cc });
      const compact = (await must(kT, 'get_state', { project: S.name, compact: true, session: Bt.cc })).state;
      check(`R4b (${which}): the State out marks the Now holder gone (now.holderGone is true)`, got.state?.now?.holderGone === true, JSON.stringify(got.state?.now));
      check(`R4b (${which}): the compact text does not say "held by"`, typeof compact?.now === 'string' && !/held by/.test(compact.now), JSON.stringify(compact?.now));
      check(`R4b (${which}): get_state says Now is free to take`, /Now is free to take/.test(JSON.stringify(got)), JSON.stringify(got).slice(0, 300));
      if (r) {
        check('R4b: a message to the project is sent (it waits on the holder’s key, decision 6)', !r.isError && JSON.stringify((await S.msg(r.json.id)).toSids) === JSON.stringify([keyA]), r.text.slice(0, 200));
        check('R4b: the sender’s note says no lead session of its person is live on the project', /no lead session of .+ is live on .+/.test(r.json?.target ?? ''), r.json?.target);
      }
    };
    await pass('quiet');
    // Second pass: the row is gone altogether (the 7 day expiry). A message cannot be sent (no row names a lead); the State read is the same.
    await rawDb.collection('presence').deleteMany({ session: A.sid, projectId: S.pid });
    await pass('row deleted');
    // Guard (cost 13): a save by B while the holder is gone leaves the stored Now hold as it is, and B's brief says Now is free to take.
    const w = await must(kT, 'save_state', { project: S.name, base_version: (await S.sdoc()).version, session: Bt.cc, ops: [{ op: 'add_next', text: 'R4b B adds a line while Now is free' }] });
    check('G4: a save by B while the Now holder is gone leaves the stored hold as it is', w.saved === true && (await S.sdoc()).now?.hold?.key === keyA, JSON.stringify((await S.sdoc()).now?.hold));
    const brief = await must(kT, 'start_work', { project: S.name, session: Bt.cc }, hdr(Bt.cc));
    check('G4: B’s brief says Now is free to take', /Now is free to take/.test(JSON.stringify(brief)), JSON.stringify(brief.state?.now ?? brief).slice(0, 300));
  }

  // ── R4c: the Now holder is open and idle 90 minutes with its process running; a sibling is live. A message to the project goes to the holder.
  {
    const S = await scene();
    const H = await S.om('R4c holder');
    const Sib = await S.om('R4c sibling');
    const Bt = await S.tess('R4c sender');
    await S.set(H.sid, { activity: { state: 'idle', at: ago(90) }, lastSeen: ago(60) });
    await list(pcO, [item(H.cc, true)]);
    await holdNow(S.pid, ME.userId, H.sid, 'R4c holder');
    const r = await must(kT, 'send_message', { project: S.name, kind: 'fyi', body: 'R4c: to the project', session: Bt.cc });
    const toSids = (await S.msg(r.id)).toSids;
    check('R4c: a message to the project goes to the open idle holder (toSids is [keyOfHolder])', JSON.stringify(toSids) === JSON.stringify([K(ME.userId, H.sid)]), `${JSON.stringify(toSids)} sibling ${K(ME.userId, Sib.sid)} | ${r.target}`);
  }

  // ── R4d: busy with evidence. A's row says a tool started 20 minutes ago; the list is current and says A's process is not running.
  {
    const S = await scene();
    const A = await S.om('R4d A');
    const Bs = await S.om('R4d B');
    await S.set(A.sid, { activity: { state: 'working', at: ago(20), open: true }, lastSeen: ago(20) });
    await holdNow(S.pid, ME.userId, A.sid, 'R4d A');
    // Guard (cost 11): with no list, the same row still refuses B.
    await noList(pcO);
    const refused = await mcpH(kA, 'save_state', { project: S.name, base_version: (await S.sdoc()).version, session: Bs.cc, ops: [{ op: 'set_now', text: 'R4d B takes Now (no list)' }] });
    check('R4d guard: with no worker list the same row (a tool open 20 minutes) still refuses B', refused.isError && /Now is held by/.test(refused.text) && (await S.sdoc()).now?.hold?.key === K(ME.userId, A.sid), refused.text.slice(0, 200));
    await list(pcO, [item(A.cc, false)]);
    const took = await mcpH(kA, 'save_state', { project: S.name, base_version: (await S.sdoc()).version, session: Bs.cc, ops: [{ op: 'set_now', text: 'R4d B takes Now (process stopped)' }] });
    check('R4d: with a current list saying A’s process is not running, B takes Now (state.now.hold.key is B)', !took.isError && (await S.sdoc()).now?.hold?.key === K(ME.userId, Bs.sid), `${took.text.slice(0, 200)} ${JSON.stringify((await S.sdoc()).now?.hold)}`);
  }

  // ── G4: a session that ended keeps the line it held for 20 minutes (still its holder) and not for 40 (no holder), by the roster of get_state.
  {
    const S = await scene();
    const A = await S.om('G4 ender');
    const Bs = await S.om('G4 reader');
    await holdLine(S.pid, 0, ME.userId, A.sid, 'G4 ender');
    const holderOf = async () => (await must(kA, 'get_state', { project: S.name, session: Bs.cc })).state.next[0].holder;
    check('G4: setup: a live session holds the line and get_state names it', (await holderOf()) === 'G4 ender', String(await holderOf()));
    await S.set(A.sid, { activity: { state: 'off', at: ago(20) }, endedAt: ago(20), lastSeen: ago(20) });
    check('G4: ended 20 minutes ago: still reported as the holder of its line', (await holderOf()) === 'G4 ender', String(await holderOf()));
    await S.set(A.sid, { activity: { state: 'off', at: ago(40) }, endedAt: ago(40), lastSeen: ago(40) });
    check('G4: ended 40 minutes ago: no holder reported', (await holderOf()) === undefined, String(await holderOf()));
    // Two rows of one key on two projects: a row on Q is untouched by a hold on P.
    const Q = await scene();
    const two = await S.om('G4 two');
    const twoQ = await rawDb.collection('presence').findOne({ session: two.sid, projectId: S.pid });
    await rawDb.collection('presence').insertOne({ ...twoQ, _id: twoQ._id.replace(`:${S.pid}`, `:${Q.pid}`), projectId: Q.pid });
    await holdLine(Q.pid, 0, ME.userId, two.sid, 'G4 two');
    await must(kA, 'end_work', { project: S.name, state: [{ op: 'set_where', machine: 'hold-om', branch: 'main' }], friction: 'none', session: two.cc });
    check('G4: end_work on P leaves the row and the hold on Q untouched', !(await rawDb.collection('presence').findOne({ session: two.sid, projectId: Q.pid })).endedAt && (await Q.sdoc()).next[0].hold?.key === K(ME.userId, two.sid), JSON.stringify((await Q.sdoc()).next[0].hold));
  }

  // ── G4: four gone rows, one call sweeps three (the cap).
  {
    const S = await scene();
    const live = await S.om('G4 sweeper');
    const gone = [];
    for (let i = 0; i < 4; i++) {
      const g = await S.om(`G4 gone ${i}`);
      await S.set(g.sid, { activity: { state: 'idle', at: ago(50 + i) }, lastSeen: ago(50 + i) });
      gone.push(g);
    }
    await list(pcO, []);
    await call('/api/agent/event', live.token, { event: 'prompt', deliver: true });
    const swept = await rawDb.collection('presence').countDocuments({ projectId: S.pid, session: { $in: gone.map(g => g.sid) }, swept: { $exists: true } });
    check('G4: four gone rows, one call sweeps three', swept === 3, String(swept));
  }
} catch (e) {
  check('holdings-replay (error)', false, e?.stack || String(e));
}
await finish();
