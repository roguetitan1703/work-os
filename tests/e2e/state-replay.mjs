// case: groundwork-s1
// Groundwork S1 (docs/plans/groundwork.md G1): one owner says what state a session is in, for the Sessions list and for the wait route.
// A hook row with no activity and a call 2 minutes ago is idle (hook 3), and a row of an older hook (2) with no activity is idle while
// a wait for it is open (the poll record, lib/live.ts); the wait route does not say busy for either. Seed profile: none.
import { randomUUID } from 'node:crypto';
import { B, MCP, ME, check, finish, mkDevice, mkKey, rawDb } from './lib.mjs';
import { must, sleep } from './flow-lib.mjs';

const call = async (url, cred, body = {}) => {
  const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...(cred ? { authorization: `Bearer ${cred}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const ago = min => new Date(Date.now() - min * 60_000);

try {
  const P = 'State Replay';
  const ONE = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/state-replay' }] })).project.id;
  const pc = await mkDevice('state-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'state-pc' } });
  await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:fold1`, deviceId: pc.id, folderId: 'fold1', name: 'C:/code/fold1', git: true, remote: 'acme/state-replay', projectId: ONE, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
  const rowId = sid => `${ME.userId}:s:${sid}:${ONE}`;
  const sess = async label => {
    const r = await call('/api/agent/start', pc.key, { folders: ['fold1'], remote: 'https://github.com/acme/state-replay.git', branch: 'main', path: 'C:/code/fold1', label, ccSession: randomUUID(), source: 'startup', machine: 'state-pc' });
    return { token: r.json.token, sid: r.json.brief.session };
  };
  const listState = async sid => (await must(MCP, 'list_sessions', { project: P, include_off: true })).sessions.find(x => x.session === sid)?.state;

  // A hook 3 row with no activity and a call 2 minutes ago: idle for the list and for the wait route.
  const A = await sess('replay-a');
  await rawDb.collection('presence').updateOne({ _id: rowId(A.sid) }, { $unset: { activity: '', endedAt: '' }, $set: { hook: 3, lastSeen: ago(2) } });
  check('hook 3, no activity, a call 2 minutes ago: idle in the Sessions list', (await listState(A.sid)) === 'idle');
  const wa = await call('/api/agent/wait', A.token, {});
  check('...and the wait route does not say busy', wa.status === 200 && !wa.json?.busy, wa.text.slice(0, 160));

  // An older hook (2), no activity, a call 2 minutes ago: working by its calls, idle while its wait is open.
  const W = await sess('replay-w');
  await rawDb.collection('presence').updateOne({ _id: rowId(W.sid) }, { $unset: { activity: '', endedAt: '' }, $set: { hook: 2, lastSeen: ago(2) } });
  const open = call('/api/agent/wait', W.token, {}); // parks up to 50 seconds
  let seen = '';
  for (let i = 0; i < 20 && seen !== 'idle'; i++) { await sleep(250); seen = await listState(W.sid); }
  check('a row with no activity and an open wait is idle in the Sessions list', seen === 'idle', String(seen));
  // G1, after S9: an open poll shows as reachable now through list_sessions (and why is not set for an idle session).
  const wl = (await must(MCP, 'list_sessions', { project: P, include_off: true })).sessions.find(x => x.session === W.sid);
  check('...and list_sessions says reachable: now', wl?.reachable === 'now' && wl?.why === undefined, JSON.stringify(wl));
  // A second, MCP-only session of the same person sends to the hook session (as tests/e2e/flow-h7.mjs does).
  const kA = await mkKey({ agent: 'claude-code', name: 'State Code' });
  const other = await must(kA, 'start_work', { project: P, label: 'state lead' });
  await must(kA, 'send_message', { project: P, kind: 'request', body: 'wake up', to: W.sid, session: other.session });
  const woke = await open;
  check('...and the message wakes that wait', woke.status === 200 && woke.json?.wake === true, woke.text.slice(0, 160));

  // S8 follow-up 9: a Work OS session closed without an end event. Its launcher record went dead after the row's last word: the row reads off now, stopped
  // (the message to it says it ended, not that it was silent); a later hook event (the session was reopened) brings it back.
  const Z = await sess('replay-z');
  const cc = (await rawDb.collection('presence').findOne({ _id: rowId(Z.sid) })).ccSession;
  await rawDb.collection('presence').updateOne({ _id: rowId(Z.sid) }, { $unset: { endedAt: '' }, $set: { hook: 4, lastSeen: ago(3), activity: { state: 'idle', at: ago(3) } } });
  await rawDb.collection('workerSessions').insertOne({ _id: cc, orgId: ME.orgId, ownerId: ME.userId, deviceId: pc.id, folderId: 'fold1', projectId: ONE, state: 'running', startedAt: ago(60), updatedAt: ago(10) });
  const zBefore = await listState(Z.sid);
  await rawDb.collection('workerSessions').updateOne({ _id: cc }, { $set: { state: 'dead', updatedAt: ago(1), endedAt: ago(1) } });
  const zOff = await listState(Z.sid);
  const zMsg = await must(kA, 'send_message', { project: P, kind: 'request', body: 'are you there', to: Z.sid, session: other.session });
  check('a record dead after the row\'s last word: the row reads off, and the message says it ended (offBy stopped, not silent)', zBefore && zBefore !== 'off' && zOff === 'off' && /it ended/.test(JSON.stringify(zMsg)), JSON.stringify([zBefore, zOff, zMsg]).slice(0, 300));
  const ev = await call('/api/agent/event', Z.token, { event: 'prompt' });
  const zBack = await listState(Z.sid);
  check('...and a later hook event brings it back', ev.status === 200 && zBack !== 'off', JSON.stringify([ev.status, ev.text.slice(0, 100), zBack]));
} catch (e) {
  check('state replay (error)', false, e?.stack || String(e));
}
await finish();
