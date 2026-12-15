// case: groundwork-s10
// Groundwork S10 (docs/plans/groundwork.md R5c, review of 15 Dec): the usage of one session record that ran /clear (cc1, then cc2 on the
// same record) is one session in the usage tool, not two. The worker names the session by Claude Code's id, so before S10 cc1 and cc2
// were two bySession entries. Seed profile: none.
import { randomUUID } from 'node:crypto';
import { MCP, ME, api, check, finish, mkDevice, rawDb } from './lib.mjs';
import { mcpH, must } from './flow-lib.mjs';

const OPUS = 'claude-opus-4-5-20251101';
const w = (model, c) => (model === OPUS ? 5 / 3 : 1) * (c.i + 1.25 * c.cw + 0.1 * c.cr + 5 * c.o);
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());

try {
  const ONE = (await must(MCP, 'add_project', { name: 'Usage Clear Replay', code: [{ remote: 'acme/usage-clear' }] })).project.id;
  const pc = await mkDevice('usage-clear-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'usage-clear-pc', lastSeenAt: new Date() } });
  await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:fold1`, deviceId: pc.id, folderId: 'fold1', name: 'C:/code/fold1', git: true, remote: 'acme/usage-clear', projectId: ONE, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
  const cc1 = randomUUID(), cc2 = randomUUID();
  const proc = { pid: 5151, procStart: 'Mon Dec 14 10:00:00 2026' };
  const start = (cc, source) => api(pc.key, 'POST', '/api/agent/start', { folders: ['fold1'], remote: 'https://github.com/acme/usage-clear.git', branch: 'main', path: 'C:/code/fold1', label: 'usage clear', ccSession: cc, source, proc, machine: 'usage-clear-pc' });
  const a = await start(cc1, 'startup');
  const b = await start(cc2, 'clear');
  const recs = await rawDb.collection('agentIdentities').find({ ccSessions: { $in: [cc1, cc2] } }).toArray();
  check('setup: one record holds cc1 and cc2', recs.length === 1 && recs[0].ccSessions.includes(cc1) && recs[0].ccSessions.includes(cc2), JSON.stringify(recs.map(r => r.ccSessions)) + JSON.stringify(a.body).slice(0, 120) + JSON.stringify(b.body).slice(0, 120));

  const C1 = { i: 100, cw: 2000, cr: 50000, o: 800 }, C2 = { i: 50, cw: 300, cr: 8000, o: 400 };
  const row = (sessionId, c) => ({ sessionId, part: 'main', model: OPUS, day: today, ...c });
  const rep = await api(pc.key, 'POST', '/api/worker/status', { usage: { rows: [row(cc1, C1), row(cc2, C2)], sessions: [{ sessionId: cc1, title: 'before clear', folder: 'fold1', origin: 'cli' }, { sessionId: cc2, title: 'after clear', folder: 'fold1', origin: 'cli' }] } });
  check('the report is accepted', rep.status === 200, JSON.stringify(rep.body));

  const docs = await rawDb.collection('claudeUsage').find({ deviceId: pc.id }).toArray();
  check('both claudeUsage docs carry ident = the record id', docs.length === 2 && recs[0] && docs.every(d => d.ident === recs[0]._id), JSON.stringify(docs.map(d => d.ident)));
  const u = await mcpH(MCP, 'usage', { range: 'today' });
  const mine = (u.json?.bySession ?? []).filter(s => s.computer === 'usage-clear-pc');
  check('the usage tool has exactly one bySession entry for the computer', mine.length === 1, JSON.stringify((u.json?.bySession ?? []).map(s => [s.sessionId, s.weight])));
  check('its weight is w(C1) + w(C2)', mine.length === 1 && Math.abs(mine[0].weight - (w(OPUS, C1) + w(OPUS, C2))) <= 1, `${mine[0]?.weight} vs ${w(OPUS, C1) + w(OPUS, C2)}`);
} catch (e) {
  check('usage clear replay (error)', false, e?.stack || String(e));
}
await finish();
