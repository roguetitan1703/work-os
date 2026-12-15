import 'server-only';
import type { PresenceDoc, StateDoc, StateLine } from '../db';
import { scoped, type Scope } from '../scope';
import { busy, lineHolder } from '../data/lanes';
import { moveSession, sweepGone, type MoveResult } from '../data/pickup';
import { moveSessionWork, type MovedWork } from '../session-move';
import { state as judge, type SessionState } from './state';

// The one owner of "what does this session own, and is it in force?" (docs/ARCHITECTURE.md holdings row; Groundwork S7).
// A hold is in force while its session has a row on the project and is not gone ("gone" is state()'s answer: off, and nothing heard for
// 30 minutes). A lapse writes nothing: the stored fields stay, and the hold is in force again when the session is heard again, or when
// a pickup moves it to a live session, unless another session took it in between. A take overwrites the stored hold; nothing else does.
// A hold that comes from set_doing (a session on the line's task) is in force while that session is not off.
//
// What each move carries (the bodies are lib/data/pickup.ts moveSession and lib/session-move.ts moveSessionWork, not rewritten here):
//                    Needs and unread  Now hold   held lines  doing     movedTo   refused when
//   move 'clear'     yes (same person) yes        yes         yes       no        never (the caller skips a busy row)
//   move 'pickup'    yes (same person) yes        yes         yes       yes       the old session is busy (state(), with the worker's evidence), or moved already
//   handOffOn        yes (to a live    no         released    no        yes       only rows gone for 30 minutes; at most 3 rows a call
//                    session of the                with a
//                    same person)                  `left` record
// Everything here judges with state() (lib/session/state.ts): nothing compares a time, and nothing is judged without the worker's list.
// holdKeyOf, holdsNowOf and holdsOf compare the caller's own key and need no state (the caller is alive).

/** A session's key as holds name it (`userId:key`): an MCP src already has the form, the hook's State route sends a bare session id. */
export function holdKeyOf(userId: string, src: string | undefined | null): string | undefined {
  if (!src) return undefined;
  return src.startsWith(`${userId}:`) ? src : `${userId}:${src}`;
}

/** Does the session `key` (`userId:key`) hold this State's Now? */
export const holdsNowOf = (d: Pick<StateDoc, 'now'> | null | undefined, key: string | undefined): boolean => !!key && d?.now?.hold?.key === key;

/** What a session holds in a project's State: Now, a Next or Later line (hold), or a task (set_doing). */
export function holdsOf(state: StateDoc, row: Pick<PresenceDoc, 'userId' | 'key' | 'doing'>): { now: boolean; line: boolean; doing: boolean } {
  const me = holdKeyOf(row.userId, row.key);
  return {
    now: !!me && state.now?.hold?.key === me,
    line: !!me && [...state.next, ...state.later].some(l => l.hold?.key === me),
    doing: !!row.doing,
  };
}

const splitKey = (k: string) => {
  const i = k.indexOf(':');
  return { userId: k.slice(0, i), key: k.slice(i + 1) };
};

/** A presence row as holders judges it: its key is `userId:key` (as holds name it), `ref` the task it is on (set_doing), `st` its judged state. */
export type HeldRow = Omit<PresenceDoc, 'key'> & { key: string; ref?: number; st: SessionState };

/** The Now holder, judged. `row` and `st` are null when the stored hold names no row (the row expired): such a hold is gone. */
export type NowHolder = { key: string; label: string; row: PresenceDoc | null; st: SessionState | null; inForce: boolean; gone: boolean; busy: boolean };

export type Holders = {
  /** The stored Now hold, judged; null when no hold is stored. */
  now: NowHolder | null;
  /** The session that holds a line while in force (the task's doer, else the stored hold, not gone), with the rows that count for the line. */
  line(l: Pick<StateLine, 'ref' | 'hold'>): { holder: HeldRow | null; rows: HeldRow[]; busy: boolean };
  /** The same answers with more lines loaded (a Parked line is not in next or later: its task's doer and its hold are read now). */
  with(extra: StateLine[]): Promise<Holders>;
};

/**
 * Who holds Now and each line of a State, judged once with state(): the rows the stored holds name (at any age) and the rows on a line's
 * task. One call per save and per brief or page: callers pass the result around. `doc` is the project's State (the caller has read it).
 */
export async function holders(s: Scope, projectId: string, doc: { now?: StateDoc['now']; next: StateLine[]; later: StateLine[] } | null | undefined, o: { now?: number } = {}): Promise<Holders> {
  const now = o.now ?? Date.now();
  const lines = doc ? [...doc.next, ...doc.later] : [];
  const nowHold = doc?.now?.hold;
  const keys = new Set<string>([...(nowHold ? [nowHold.key] : []), ...lines.flatMap(l => (l.hold ? [l.hold.key] : []))]);
  const refs = [...new Set(lines.flatMap(l => (l.ref != null ? [l.ref] : [])))];
  const withMore = (extra: StateLine[]) => holders(s, projectId, doc ? { now: doc.now, next: [...doc.next, ...extra], later: doc.later } : { next: extra, later: [] }, o);
  if (!keys.size && !refs.length) return { now: null, line: () => ({ holder: null, rows: [], busy: false }), with: withMore };
  const c = await scoped(s);
  const [heldDocs, taskDocs] = await Promise.all([
    keys.size ? c.presence.find({ projectId, $or: [...keys].map(splitKey) } as never).sort({ lastSeen: -1 }).limit(300).toArray() : Promise.resolve([] as PresenceDoc[]),
    refs.length ? c.tasks.find({ ref: { $in: refs } } as never, { projection: { _id: 1, ref: 1 } }).toArray() : Promise.resolve([] as { _id: string; ref: number }[]),
  ]);
  const refOfTask = new Map(taskDocs.map(t => [t._id, t.ref]));
  const doerDocs = refOfTask.size ? await c.presence.find({ projectId, 'doing.taskId': { $in: [...refOfTask.keys()] } } as never).limit(300).toArray() : [];
  const all = new Map<string, PresenceDoc>();
  for (const r of [...heldDocs, ...doerDocs]) all.set(r._id, r);
  const sts = await judge(s.orgId, [...all.values()], { now });
  const rows: HeldRow[] = [...all.values()].flatMap(r => {
    const st = sts.get(r._id);
    return st ? [{ ...r, key: holdKeyOf(r.userId, r.key)!, ...(r.doing && refOfTask.has(r.doing.taskId) ? { ref: refOfTask.get(r.doing.taskId) } : {}), st }] : [];
  });
  // The newest row of a key is the one that counts (the query is newest first).
  const byKey = new Map<string, HeldRow>();
  for (const r of rows.filter(r => heldDocs.some(h => h._id === r._id)).sort((a, b) => b.lastSeen.getTime() - a.lastSeen.getTime())) if (!byKey.has(r.key)) byKey.set(r.key, r);
  const nowRow = nowHold ? byKey.get(nowHold.key) : undefined;
  const nowOut: NowHolder | null = nowHold
    ? {
        key: nowHold.key,
        label: nowHold.label || nowRow?.label || 'a session',
        row: nowRow ? (all.get(nowRow._id) ?? null) : null,
        st: nowRow?.st ?? null,
        inForce: !!nowRow && !nowRow.st.gone,
        gone: !nowRow || nowRow.st.gone,
        busy: !!nowRow && busy(nowRow.st),
      }
    : null;
  return {
    now: nowOut,
    with: withMore,
    line: l => {
      const mine = rows.filter(r => (l.ref != null && r.ref === l.ref) || (l.hold && byKey.get(l.hold.key)?._id === r._id));
      const holder = lineHolder(l, mine, r => r.ref);
      return { holder, rows: mine, busy: !!holder && busy(holder.st) };
    },
  };
}

/**
 * What a session holds on its project: Now, its lines, the task it is on, and the open Needs it asked (end_work names them as left over;
 * it releases none). Read from the stored State and the row, so it says what the session holds, not whether the hold is in force.
 */
export async function list(s: Scope, row: PresenceDoc): Promise<{ now: boolean; lines: { id: string; text: string }[]; doing?: string; needs: { ref: number; to: string; kind: string; ask: string }[] }> {
  const c = await scoped(s);
  const me = holdKeyOf(row.userId, row.key);
  const st = row.projectId ? await c.states.findOne({ _id: row.projectId }, { projection: { now: 1, next: 1, later: 1 } }) : null;
  const q = { status: 'open' as const, projectId: row.projectId, 'from.actor.userId': s.userId, ...(row.session ? { 'from.session': row.session } : { 'from.session': { $exists: false }, 'from.actor.agent': row.agent }) };
  const docs = row.projectId ? await c.needs.find(q as never, { projection: { ref: 1, to: 1, kind: 1, ask: 1 } }).sort({ createdAt: 1 }).limit(10).toArray() : [];
  return {
    now: holdsNowOf(st, me),
    lines: me && st ? [...st.next, ...st.later].filter(l => l.hold?.key === me).map(l => ({ id: l.id, text: l.text })) : [],
    ...(row.doing ? { doing: row.doing.taskId } : {}),
    needs: docs.map(d => ({ ref: d.ref, to: d.to, kind: d.kind, ask: d.ask })),
  };
}

/**
 * One session's work goes to another on a project. `why`: "clear" (the /clear link, lib/agent-sessions.ts: moves Needs, unread messages, the Now
 * hold, lines and doing; the caller has already skipped a busy row) or "pickup" (a handover pickup: the same, only when the old session ended
 * or is not busy, judged with the worker's evidence; sets movedTo). The table in this file's header says what each carries.
 */
export async function move(s: Scope, projectId: string, from: PresenceDoc, to: PresenceDoc, o: { why: 'clear'; now?: number }): Promise<MovedWork>;
export async function move(s: Scope, projectId: string, from: PresenceDoc, to: PresenceDoc, o: { why: 'pickup'; now?: number; handoverAt?: Date }): Promise<MoveResult>;
export async function move(s: Scope, projectId: string, from: PresenceDoc, to: PresenceDoc, o: { why: 'clear' | 'pickup'; now?: number; handoverAt?: Date }): Promise<MovedWork | MoveResult> {
  const now = o.now ?? Date.now();
  if (o.why === 'clear') return moveSessionWork((await scoped(s)) as never, projectId, from, to, now);
  const st = (await judge(s.orgId, [from], { now })).get(from._id);
  return moveSession(s, projectId, from, to, now, { ...(o.handoverAt ? { handoverAt: o.handoverAt } : {}), busy: !!st && busy(st) });
}

/** The turn sweep (from deliverFor in turn mode): rows of the caller's own that are gone hand their Needs and unread messages to a live session of the same person and free their lines. At most 3 rows a call; never throws. */
export async function handOffOn(s: Scope, projectId: string, selfRowId: string, now: number = Date.now()): Promise<{ rows: number; needs: number; messages: number; lines: number }> {
  return sweepGone(s, projectId, selfRowId, now);
}
