// case: groundwork-s9
// Groundwork S9 (docs/plans/groundwork.md R5b): the agent-side readers ask the one owner (lib/session/state.ts). A hook row idle 5 minutes
// with an open Need it asked: the start brief's alsoHere, its lanes, get_state's lanes and list_sessions all say the same word (waiting),
// and list_sessions says how soon a message reaches it (reachable) and why it waits (why). Seed profile: none.
import { randomUUID } from 'node:crypto';
import { B, MCP, ME, check, finish, mkDevice, mkKey, rawDb } from './lib.mjs';
import { must } from './flow-lib.mjs';

const call = async (url, cred, body = {}) => {
  const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...(cred ? { authorization: `Bearer ${cred}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const ago = min => new Date(Date.now() - min * 60_000);

try {
  const P = 'Brief Replay';
  const ONE = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/brief-replay' }] })).project.id;
  const pc = await mkDevice('brief-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'brief-pc' } });
  await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:fold1`, deviceId: pc.id, folderId: 'fold1', name: 'C:/code/fold1', git: true, remote: 'acme/brief-replay', projectId: ONE, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
  const rowId = sid => `${ME.userId}:s:${sid}:${ONE}`;
  // A hook session, idle 5 minutes, that asked a Need and has none other open.
  const r = await call('/api/agent/start', pc.key, { folders: ['fold1'], remote: 'https://github.com/acme/brief-replay.git', branch: 'main', path: 'C:/code/fold1', label: 'brief-a', ccSession: randomUUID(), source: 'startup', machine: 'brief-pc' });
  const A = { token: r.json.token, sid: r.json.brief.session };
  const cc = await mkKey({ agent: 'claude-code', name: 'Brief cc' });
  const hdr = sess => ({ 'X-Work-OS-Session': sess });
  await must(cc, 'ask', { project: P, to: 'me', kind: 'decide', ask: 'Brief replay: which way?', options: [{ label: 'Left', means: 'go left' }, { label: 'Right', means: 'go right' }], session: A.sid }, hdr(A.sid));
  await rawDb.collection('presence').updateMany({ session: A.sid, projectId: ONE }, { $set: { hook: 3, activity: { state: 'idle', at: ago(5) }, lastSeen: ago(5) } });
  const aRows = await rawDb.collection('presence').find({ session: A.sid, projectId: ONE }).toArray();
  check('setup: the asker has one row', aRows.length === 1 && aRows[0]._id === rowId(A.sid), JSON.stringify(aRows.map(x => x._id)));

  // The reader: another session of the same person starts work on the project.
  const brief = await must(cc, 'start_work', { project: P, label: 'brief-b', session: 'brief-b' }, hdr('brief-b'));
  // start_work touches nothing of A; put the row back exactly as set (a start of B must not move it, but make sure).
  const sessions = (await must(MCP, 'list_sessions', { project: P, include_off: true })).sessions;
  const listed = sessions.find(x => x.session === A.sid);
  check('list_sessions: the asker is waiting', listed?.state === 'waiting', JSON.stringify(listed));
  const briefOthers = Array.isArray(brief.alsoHere) ? brief.alsoHere : [];
  const inBrief = briefOthers.find(x => x.label === 'brief-a');
  check('the brief lists the asker', !!inBrief, JSON.stringify(brief.alsoHere).slice(0, 300));
  check('the brief says the same state as list_sessions (R5b)', !!inBrief && inBrief.state === listed?.state, `${inBrief?.state} vs ${listed?.state}`);
  const laneBrief = (brief.lanes ?? []).find(x => x.label === 'brief-a');
  check('the brief\'s lanes say the same state', laneBrief?.state === listed?.state, `${laneBrief?.state} vs ${listed?.state}`);
  await must(cc, 'save_state', { project: P, base_version: 0, ops: [{ op: 'set_now', text: 'Brief replay' }], session: 'brief-b' }, hdr('brief-b'));
  const gs = await must(cc, 'get_state', { project: P }, hdr('brief-b'));
  const laneGs = (gs.lanes ?? []).find(x => x.label === 'brief-a');
  check('get_state\'s lanes say the same state', laneGs?.state === listed?.state, `${laneGs?.state} vs ${listed?.state}`);
  check('list_sessions says reachable: next-turn and why: need', listed?.reachable === 'next-turn' && listed?.why === 'need', JSON.stringify(listed));
} catch (e) {
  check('brief replay (error)', false, e?.stack || String(e));
}
await finish();
