import 'server-only';
import type { Filter } from 'mongodb';
import type { PresenceDoc } from '../db';
import { orgWide, scoped, type Scope } from '../scope';
import { connectedDevice, pollOpen } from '../live';
import { claimDaemon, listCurrent, listedState, presenceState, reachableOf, GONE_MIN, type DaemonSays, type ListedWord, type OffBy, type Reachable, type StateResult } from '../data/presence-state';
import { openNeedRows } from '../data/roster-needs';
import { rowKey } from '../data/presence';
import { identitiesOf } from './resolve';

// The one owner of "is this session alive, and in what state?" (docs/ARCHITECTURE.md; Groundwork S1). It loads the evidence once
// for all rows, judges each with presenceState (lib/data/presence-state.ts, the pure function and its rules), and adds what only
// the server knows: whether a wait for the session is open (lib/live.ts pollStart) and whether the session waits on a Need.
// Nobody else compares lastSeen, activity.state or a minute threshold, or passes evidence they did not load.
//
// Evidence: the device's claudeSessions list (the worker's word on which Claude Code processes run). One freshness rule, here
// only (listCurrent): the list is current while the device's worker holds a stream now, or while the list is under 5 minutes old.
// "Running" belongs to the newest open row of a Claude session (claimDaemon); the older rows are judged by their own events.

/** Rows last seen longer ago than this are not loaded at all. */
const LOAD_HOURS = 24;

/** A computer's list older than this is dropped: it says nothing about any session (the Claude page, sessionMayRun). */
export const LIST_DROP_MS = 6 * 3600_000;

export type SessionState = StateResult & {
  /** Only for off: end (endedAt or the end event), stopped (a current list says the process is not running), silent (quiet time only). */
  offBy?: OffBy;
  /** now: working, or a wait for it is open (or closed under 5 seconds ago); next-turn: alive otherwise; no: off. Never stored. */
  reachable: Reachable;
  /** An open Need the session asked (roster-needs.ts), whatever the state word says. */
  waitingOn: boolean;
  /** What the worker's current list says about the process (unknown without one). */
  daemon: DaemonSays;
  /** Subagents the worker's list counts for the process. */
  subagents: number;
};

/**
 * The state of each row at `now`, loaded with the evidence of the organisation `org` (an organisation id, or a Scope for
 * its orgId; no person is needed). The worker's list belongs to the row's own person, as a session cannot claim someone else's computer;
 * open Needs are read organisation-wide, only to answer whether each given row has one. Keys are row ids.
 * `hours`: how far back the person's other rows of the same Claude session are read to find the one that owns the process.
 */
export async function state(org: string | Scope, rows: PresenceDoc[], o: { now?: number; hours?: number } = {}): Promise<Map<string, SessionState>> {
  const orgId = typeof org === 'string' ? org : org.orgId;
  const out = new Map<string, SessionState>();
  if (!rows.length) return out;
  const now = o.now ?? Date.now();
  const since = new Date(now - (o.hours ?? LOAD_HOURS) * 3_600_000);
  // Where the worker reports, a session whose process still runs is not off however quiet it is, and one it lists as stopped is off at
  // once. The list is read for the whole organization (it answers only "running or not"). Rows a hook reports on are checked always;
  // other rows only when quiet for over 30 minutes. The worker names a session by Claude Code's own UUID (ccSession; a call-based row's session id is that UUID too).
  const ccOf = (r: PresenceDoc) => r.ccSession ?? r.session;
  const check = rows.filter(r => ccOf(r) && r.machineName && (r.activity || now - r.lastSeen.getTime() > GONE_MIN * 60_000));
  const says = new Map<string, DaemonSays>();
  const subs = new Map<string, number>();
  if (check.length) {
    // A device counts only for the person who owns it.
    const devs = await (await orgWide(orgId)).devices.find({ $or: check.map(r => ({ _id: r.machine, ownerId: r.userId })), revokedAt: null }, { projection: { claudeSessions: 1 } }).toArray();
    for (const d of devs) {
      const list = d.claudeSessions;
      if (!list || !listCurrent(list.at, connectedDevice(d._id), now)) continue;
      for (const it of list.items) {
        if (it.unknown) continue; // the computer has no word on it
        says.set(`${d._id}:${it.sessionId}`, it.running ? 'running' : 'stopped');
        if (it.running && it.subagentsActive > 0) subs.set(`${d._id}:${it.sessionId}`, it.subagentsActive);
      }
    }
  }
  // The worker's 'running' and subagents go to the newest open row of the session, picked across all of the person's rows (whatever
  // the project, and including rows the caller cannot read); then the shown rows are judged (claimDaemon).
  const keys = [...new Map(rows.flatMap(r => (ccOf(r) ? [[`${r.userId}:${r.machine}:${ccOf(r)}`, { machine: r.machine, id: ccOf(r), userId: r.userId }] as const] : []))).values()];
  const all = keys.length
    ? await (await orgWide(orgId)).presence
        .find({ lastSeen: { $gt: since }, $or: keys.map(({ machine, id, userId }) => ({ machine, userId, $or: [{ ccSession: id }, { session: id }] })) }, { projection: { userId: 1, machine: 1, ccSession: 1, session: 1, endedAt: 1, lastSeen: 1 } })
        .toArray()
    : [];
  const needs = await openNeedRows(orgId, rows);
  // A session Work OS started: its launcher record (workerSessions) says dead or stopped. When the record changed after the row's last word, the process
  // is gone though the row was never ended (a session closed without an end event), so the row is off now, not 30 minutes from now.
  // The record is named by the Claude Code id the session started on; after a /clear the row's id is a newer one, so each row's ids are all those its session record
  // (agentIdentities, lib/session/resolve.ts) holds. The death time is the record's diedAt (the first time it went dead or stopped; a later dead to stopped bump does
  // not move it), else its updatedAt (a record made before diedAt).
  // Only a row the rule can apply to is looked up: not off already, no open poll, and the computer's list not saying the process runs.
  const judgedRows = claimDaemon(all, rows, says, subs).map(({ row, daemon, subagents }) => {
    const polling = pollOpen(orgId, rowKey(row), row.projectId, now);
    return { row, daemon, subagents, polling, st: presenceState(row, { now, daemon, needs: needs.has(row._id), polling }) };
  });
  const maybeDead = judgedRows.filter(j => ccOf(j.row) && j.st.state !== 'off' && !j.polling && j.daemon !== 'running');
  const idsOf = new Map<string, string[]>(); // "user:machine:ccId" -> every Claude Code id of that session's record
  const wanted = new Map<string, { userId: string; machine: string; ids: Set<string> }>();
  for (const { row: r } of maybeDead) {
    const g = wanted.get(`${r.userId}:${r.machine}`) ?? { userId: r.userId, machine: r.machine, ids: new Set<string>() };
    g.ids.add(ccOf(r)!);
    wanted.set(`${r.userId}:${r.machine}`, g);
  }
  const found = await Promise.all([...wanted.values()].map(async g => ({ g, recs: await identitiesOf({ orgId, userId: g.userId }, [...g.ids], g.machine) })));
  for (const { g, recs } of found) for (const rec of recs) for (const id of rec.ccSessions) if (g.ids.has(id)) idsOf.set(`${g.userId}:${g.machine}:${id}`, rec.ccSessions);
  const ccs = [...new Set([...maybeDead.map(j => ccOf(j.row)!), ...[...idsOf.values()].flat()])];
  const recs = ccs.length ? await (await orgWide(orgId)).workerSessions.find({ _id: { $in: ccs }, state: { $in: ['dead', 'stopped'] } }, { projection: { ownerId: 1, deviceId: 1, updatedAt: 1, diedAt: 1 } }).toArray() : [];
  const ended = new Map(recs.map(r => [`${r.ownerId}:${r.deviceId}:${r._id}`, r.diedAt ?? r.updatedAt]));
  const endedOf = (row: PresenceDoc): Date | undefined => {
    const own = ccOf(row);
    if (!own) return undefined;
    const times = (idsOf.get(`${row.userId}:${row.machine}:${own}`) ?? [own]).flatMap(id => { const t = ended.get(`${row.userId}:${row.machine}:${id}`); return t ? [t] : []; });
    return times.length ? new Date(Math.max(...times.map(t => t.getTime()))) : undefined;
  };
  for (const { row, daemon, subagents, polling, st: judgedSt } of judgedRows) {
    let st = judgedSt;
    const endedAt = st.state !== 'off' && !polling && daemon !== 'running' ? endedOf(row) : undefined;
    if (endedAt && endedAt.getTime() > row.lastSeen.getTime()) {
      const newest = Math.max(row.lastSeen.getTime(), row.activity?.at.getTime() ?? 0, endedAt.getTime());
      st = { state: 'off', since: endedAt, offBy: 'stopped', gone: now - newest >= GONE_MIN * 60_000 };
    }
    out.set(row._id, { ...st, reachable: reachableOf(st.state, polling), waitingOn: needs.has(row._id), daemon, subagents });
  }
  return out;
}

// A session a computer lists with no hook row is judged by listedState (the pure rule lives with the others in lib/data/presence-state.ts, so tests can load it).
export { listedState, LISTED_WORKING_MS, wordOf, type ListedWord } from '../data/presence-state';

type ListedItem = { sessionId: string; running: boolean; unknown?: boolean; lastActiveAt: Date; subagentsActive: number };

/** Whether a computer's list still says anything about its processes (listCurrent, with the device's stream looked up here). */
export function listCurrentFor(deviceId: string, listAt: Date, now: number): boolean {
  return listCurrent(listAt, connectedDevice(deviceId), now);
}

/**
 * What a computer's list says about one of its sessions that no hook row reports on: the word, whether the process may still run, and whether the list
 * is stale (the raw facts in: the device, its list, the item; the owner maps the item to the worker's word and loads the stream itself). A stale list
 * gives no word: "unknown" (No news) for an item that may run, off for one that does not. `mayRun` is the list's last word on the process, even stale
 * (a second process must not start beside it): the Claude page's Stop, Resume and Remove and sessionMayRun answer from it. A list older than LIST_DROP_MS
 * is not asked at all (callers skip it with listDropped).
 */
export type ListedVerdict = { word: ListedWord | 'unknown'; mayRun: boolean; stale: boolean };
export function listedStateOf(deviceId: string, list: { at: Date }, item: ListedItem, now: number): ListedVerdict {
  const stale = !listCurrentFor(deviceId, list.at, now);
  const mayRun = item.running;
  if (stale) return { word: mayRun ? 'unknown' : 'off', mayRun, stale };
  const word = listedState(
    { daemon: item.unknown ? 'unknown' : item.running ? 'running' : 'stopped', lastActiveAt: item.lastActiveAt, subagents: item.running ? item.subagentsActive : 0 },
    { now, listAt: list.at, connected: connectedDevice(deviceId) },
  );
  return { word, mayRun, stale };
}

/** A list this old says nothing any more (LIST_DROP_MS). */
export const listDropped = (listAt: Date, now: number): boolean => now - listAt.getTime() > LIST_DROP_MS;

/**
 * Whether a listed session that reads off is still unsure: the list is stale and the row is off only for quiet time (no hook row: always), or the list's
 * last word is that the process may run. The page then keeps Stop and offers neither Resume nor Remove.
 */
export function listedUnsure(v: ListedVerdict, word: string, hook?: { offBy?: OffBy }): boolean {
  return word === 'off' && ((v.stale && (hook ? hook.offBy === 'silent' : true)) || v.mayRun);
}

/**
 * Whether a session the computer's list names may still run, for the actions that would start a second process (Resume, Remove): the one answer the Claude page's
 * buttons and the server's refusal (sessionMayRun) both give. The list's last word is that the process runs; or, for an item no hook row reports on, the list is stale
 * (no news, no stream) or the item reads live by its word (working, idle, quiet ...); or, for a session with a hook row that is off, the list is stale and the row is off
 * for quiet time only.
 */
export function listedMayRun(v: ListedVerdict, hook?: { offBy?: OffBy }): boolean {
  return v.mayRun || (hook ? v.stale && hook.offBy === 'silent' : v.stale || v.word !== 'off');
}

/** A row last seen before this may be gone (the 30 minute window lives here only): a query prefilter for the sweep; state() says who is gone. */
export const goneCutoff = (now: number): Date => new Date(now - GONE_MIN * 60_000);

/**
 * The rows that match `filter` and may be alive (seen in the last 24 hours), with their state, those that are not off. Only this
 * module holds the 30 minute window. `filter` is a query on the presence collection; this calls no key-type test itself.
 */
export async function liveRows(s: Scope, filter: Filter<PresenceDoc>, o: { now?: number } = {}): Promise<{ row: PresenceDoc; st: SessionState }[]> {
  const now = o.now ?? Date.now();
  const rows = await (await scoped(s)).presence.find({ $and: [filter, { lastSeen: { $gt: new Date(now - LOAD_HOURS * 3_600_000) } }] }).sort({ lastSeen: -1 }).limit(300).toArray();
  const sts = await state(s.orgId, rows, { now });
  return rows.flatMap(row => {
    const st = sts.get(row._id);
    return st && st.state !== 'off' ? [{ row, st }] : [];
  });
}

/**
 * Whether a Claude Code session may still run, for the actions that start a second process (Resume): its own hook rows say a state other than
 * off (a launcher record that went dead or stopped after the row's last word counts as off), or a computer's list (not older than LIST_DROP_MS) says its
 * process may run (listedMayRun, the same answer the Claude page's buttons use). Asked of the owner, so a server guard and the page's buttons agree.
 */
export async function sessionMayRun(s: Scope, ccSessionId: string, o: { now?: number; deviceId?: string } = {}): Promise<boolean> {
  const now = o.now ?? Date.now();
  const c = await scoped(s);
  // Every Claude Code id of the session's record (agentIdentities), as state() maps them: the hook rows after a /clear carry a newer id.
  const ids = new Set([ccSessionId]);
  if (o.deviceId) for (const rec of await identitiesOf(s, [ccSessionId], o.deviceId)) for (const id of rec.ccSessions) ids.add(id);
  const rows = await c.presence.find({ userId: s.userId, ccSession: { $in: [...ids] }, lastSeen: { $gt: new Date(now - LOAD_HOURS * 3_600_000) } }).sort({ lastSeen: -1 }).limit(20).toArray();
  let hook: { offBy?: OffBy } | undefined; // the newest row's off, as the page reads it (one hook row)
  if (rows.length) {
    const sts = await state(s.orgId, rows, { now });
    if (rows.some(r => (sts.get(r._id)?.state ?? 'off') !== 'off')) return true;
    hook = { offBy: sts.get(rows[0]._id)?.offBy };
  }
  const devs = await c.devices.find({ revokedAt: null, 'claudeSessions.items.sessionId': { $in: [...ids] } }, { projection: { claudeSessions: 1 } }).toArray();
  return devs.some(d => {
    const list = d.claudeSessions;
    if (!list || listDropped(list.at, now)) return false;
    const it = list.items.find(i => ids.has(i.sessionId));
    return !!it && listedMayRun(listedStateOf(d._id, list, it, now), hook);
  });
}
