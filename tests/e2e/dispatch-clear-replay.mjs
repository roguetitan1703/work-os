// case: groundwork-s10
// Groundwork S10 (docs/plans/groundwork.md R5c): a dispatched run started on Claude Code session cc1, the session ran /clear and is now
// cc2 on the same record. The reconcile must find the record by ccSessions (not the one id it launched), take its current row, ask
// state(), and leave the task running; it stops the run only when the record is off by end. Seed profile: none.
import { randomUUID } from 'node:crypto';
import { B, MCP, ME, check, finish, mkDevice, rawDb, db, cron } from './lib.mjs';
import { must } from './flow-lib.mjs';

const call = async (url, cred, body = {}) => {
  const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...(cred ? { authorization: `Bearer ${cred}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const task = ref => db.collection('tasks').findOne({ ref });

try {
  const P = 'Dispatch Clear Replay';
  const ONE = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/dispatch-clear' }] })).project.id;
  const pc = await mkDevice('dispatch-clear-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'dispatch-clear-pc', lastSeenAt: new Date() } });
  await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:fold1`, deviceId: pc.id, folderId: 'fold1', name: 'C:/code/fold1', git: true, remote: 'acme/dispatch-clear', projectId: ONE, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
  const cc1 = randomUUID(), cc2 = randomUUID();
  const proc = { pid: 4242, procStart: 'Mon Dec 14 10:00:00 2026' };
  const start = (cc, source) => call('/api/agent/start', pc.key, { folders: ['fold1'], remote: 'https://github.com/acme/dispatch-clear.git', branch: 'main', path: 'C:/code/fold1', label: 'dispatched', ccSession: cc, source, proc, machine: 'dispatch-clear-pc' });
  const mkTask = (ref, sid) => db.collection('tasks').insertOne({
    _id: 'dc' + ref, ref, title: 'T' + ref, description: '', projectId: ONE, mode: null, priority: 'P2', status: 'In Progress', tags: [], due: null, start: null, estimateMins: null, progress: 0, checklist: [], links: [], blockedReason: '', dependsOn: [], recurrence: null,
    claude: { state: 'running', markedAt: new Date(Date.now() - 3_600_000), markedBy: 'om', markedByUserId: ME.userId, markedByOrgId: ME.orgId, claimedAt: new Date(Date.now() - 600_000), deviceId: pc.id, sessionId: sid, prevStatus: 'Not Started' },
    createdAt: new Date(), updatedAt: new Date(), archived: false, deletedAt: null, createdBy: 'me', orgId: ME.orgId, ownerId: ME.userId,
  });
  await db.collection('workerSessions').insertOne({ _id: cc1, deviceId: pc.id, folderId: 'fold1', projectId: ONE, state: 'running', startedAt: new Date(Date.now() - 600_000), updatedAt: new Date(), dispatched: true, taskId: 'dc901' });
  await mkTask(901, cc1);

  // The run starts on cc1, then /clear: cc2 in the same claude process, one record.
  const a = await start(cc1, 'startup');
  const b = await start(cc2, 'clear');
  const recs = await rawDb.collection('agentIdentities').find({ ccSessions: { $in: [cc1, cc2] } }).toArray();
  check('setup: one record holds cc1 and cc2', recs.length === 1 && recs[0].ccSessions.includes(cc1) && recs[0].ccSessions.includes(cc2), JSON.stringify(recs.map(r => r.ccSessions)) + a.text.slice(0, 80) + b.text.slice(0, 80));
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { lastSeenAt: new Date(Date.now() - 20 * 60_000) } }); // the worker is quiet; the session's own hooks are the news
  await rawDb.collection('presence').updateMany({ ccSession: cc2, userId: ME.userId }, { $set: { lastSeen: new Date(), activity: { state: 'idle', at: new Date() } }, $unset: { endedAt: '' } });
  await cron();
  const t = await task(901);
  check('after /clear to cc2 the reconcile leaves the dispatched task running', t.claude.state === 'running', JSON.stringify(t.claude));

  // The stuck alert reads the record too: cc1's list item has been quiet 25 minutes, but cc2 (after the /clear) is active now, so the session is not stuck.
  // It also reads the worker's list only while the list is current (a list over 5 minutes old with no stream says nothing).
  await mkTask(902, cc1);
  await db.collection('tasks').updateOne({ ref: 902 }, { $set: { 'claude.claimedAt': new Date(Date.now() - 40 * 60_000) } });
  const item = (sessionId, ago) => ({ sessionId, folder: 'fold1', title: 't', lastActiveAt: new Date(Date.now() - ago * 60_000), subagentsActive: 0, startedByWorkOs: true, running: true });
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { claudeSessions: { at: new Date(), items: [item(cc1, 25), item(cc2, 0)] } } });
  await cron();
  check('after /clear the stuck alert looks at cc2 too: no "may be stuck" for #902', (await db.collection('notifications').countDocuments({ kind: 'claude_stuck', title: /#902/ })) === 0, JSON.stringify((await db.collection('notifications').find({ kind: 'claude_stuck' }).toArray()).map(n => n.title)));
  // The guard: when cc2 is quiet 25 minutes too, with a current list, the alert comes, once.
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { claudeSessions: { at: new Date(), items: [item(cc1, 25), item(cc2, 25)] } } });
  await cron();
  check('both ids quiet 25 minutes on a current list: exactly one "may be stuck" for #902', (await db.collection('notifications').countDocuments({ kind: 'claude_stuck', title: /#902/ })) === 1, JSON.stringify((await db.collection('notifications').find({ kind: 'claude_stuck' }).toArray()).map(n => n.title)));
  const cc3 = randomUUID();
  await mkTask(903, cc3);
  await db.collection('tasks').updateOne({ ref: 903 }, { $set: { 'claude.claimedAt': new Date(Date.now() - 40 * 60_000) } });
  await db.collection('workerSessions').insertOne({ _id: cc3, deviceId: pc.id, folderId: 'fold1', projectId: ONE, state: 'running', startedAt: new Date(Date.now() - 40 * 60_000), updatedAt: new Date(), dispatched: true, taskId: 'dc903' });
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { lastSeenAt: new Date(), claudeSessions: { at: new Date(Date.now() - 10 * 60_000), items: [item(cc3, 25)] } } });
  await cron();
  check('a list older than 5 minutes with no stream is not read: no stuck alert for #903 (still running)', (await db.collection('notifications').countDocuments({ kind: 'claude_stuck', title: /#903/ })) === 0 && (await task(903)).claude.state === 'running');

  // A record that really ended (offBy end) stops the run.
  const rec = recs[0];
  await rawDb.collection('presence').updateMany({ userId: ME.userId, $or: [{ session: rec._id }, { ccSession: { $in: [cc1, cc2] } }] }, { $set: { endedAt: new Date(), activity: { state: 'off', at: new Date() } } });
  await cron();
  const t2 = await task(901);
  check('when the record ended, the run is not left running (put back once or stopped)', t2.claude.state !== 'running', JSON.stringify(t2.claude));

  // S8 follow-up 4: a Work OS session (its launcher record is cc4) ran /clear (the row is cc5) and then died: the row reads off at once, not 30 minutes from now.
  const cc4 = randomUUID(), cc5 = randomUUID();
  await start(cc4, 'startup');
  const b5 = await start(cc5, 'clear');
  const sid5 = b5.json?.brief?.session;
  await rawDb.collection('presence').updateMany({ userId: ME.userId, ccSession: { $in: [cc4, cc5] } }, { $set: { lastSeen: new Date(Date.now() - 2 * 60_000), activity: { state: 'idle', at: new Date(Date.now() - 2 * 60_000) } }, $unset: { endedAt: '' } });
  await rawDb.collection('workerSessions').insertOne({ _id: cc4, orgId: ME.orgId, ownerId: ME.userId, deviceId: pc.id, folderId: 'fold1', projectId: ONE, state: 'running', startedAt: new Date(Date.now() - 600_000), updatedAt: new Date(Date.now() - 3 * 60_000) });
  const stateOf5 = async () => (await must(MCP, 'list_sessions', { project: P, include_off: true })).sessions.find(x => x.session === sid5)?.state;
  const before5 = await stateOf5();
  await rawDb.collection('workerSessions').updateOne({ _id: cc4 }, { $set: { state: 'dead', updatedAt: new Date(Date.now() - 60_000), endedAt: new Date(Date.now() - 60_000) } });
  const after5 = await stateOf5();
  check('S8 follow-up 4: after /clear the row (cc5) reads off once its Work OS record (cc4) is dead, and not before', before5 && before5 !== 'off' && after5 === 'off', JSON.stringify([before5, after5, sid5]));
} catch (e) {
  check('dispatch clear replay (error)', false, e?.stack || String(e));
}
await finish();
