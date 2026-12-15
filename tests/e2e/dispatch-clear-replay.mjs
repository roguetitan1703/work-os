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

  // A record that really ended (offBy end) stops the run.
  const rec = recs[0];
  await rawDb.collection('presence').updateMany({ userId: ME.userId, $or: [{ session: rec._id }, { ccSession: { $in: [cc1, cc2] } }] }, { $set: { endedAt: new Date(), activity: { state: 'off', at: new Date() } } });
  await cron();
  const t2 = await task(901);
  check('when the record ended, the run is not left running (put back once or stopped)', t2.claude.state !== 'running', JSON.stringify(t2.claude));
} catch (e) {
  check('dispatch clear replay (error)', false, e?.stack || String(e));
}
await finish();
