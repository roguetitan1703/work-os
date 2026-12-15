import 'server-only';
import { requestContext } from '../request-context';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { inTransaction, inTransactionNow, type ArchivedLine, type DeclutterCache, type PresenceDoc, type ProjectDoc, type StateDecisionDoc, type StateDoc, type StateLine, type StateParkedDoc } from '../db';
import { idProblems, moveLegacyLists } from '../state-lists-move';
import { scoped, type Scope } from '../scope';
import { isPerson, userActor, type Actor } from '../actors';
import { dispatchedText, lineHeldText, nowHeldText, stateWord } from './lanes';
import { holdKeyOf, holdsNowOf, holders, type Holders } from '../session/holdings';
import { InputError, NotFoundError } from './errors';
import { placeIn, resolveProject } from './projects';
import { decisionsInCopy } from './repo-visibility';
import { memberNames } from '../people';
import { cleanMachine, machineKey } from './machine-match';
import { resolveMachine } from './presence';
import { factsOf } from '../session/start-args';
import { completeTask, createTask, getTask, logChange } from './tasks';
import type { Priority } from '../types';

// The project's State (docs/archive/step-1.md section 1): Now (one goal), Next (ordered), Later (one line each, with what it
// waits on), Decisions (append-only), Where (per machine) and a version bumped on every write. One document per project
// (`_id` = the project id) stamped with the project's placement, so the door shows it to the project's readers only
// (and lib/data/projects.ts setProjectPlacement moves it with the project).
//
// Writes: set_now needs base_version (the version the writer read); if it is stale nothing is written and the current State
// comes back. Every other op names its line (id or find) and is checked per line: the text or id must still be there. Appends (add_next, add_later, add_decision) and set_where are $push / $set
// on their own field, so two sessions' appends both land. The whole call is one transaction: of two calls that meet,
// one is retried by the driver.
//
// Lanes step 1 (plan note 666b20a6e9): the Now holder and held lines. A person (the app, Discord, Declutter) is never refused and
// keeps whatever hold there is. A session is named by its key `userId:key` (the form presence rows and pickup.ts use; the hook's
// State route sends a bare session id, normalised here).
//   Now (set_now, edit_line on Now): no holder -> the caller takes it; the caller holds it -> fine; the holder is busy (working,
//     or at a permission prompt) -> refused; else the hold moves and the old holder gets an fyi message. A dispatched run never
//     sets Now. set_now's `holder` argument is ignored.
//   Held lines (done_next, edit_line, archive_line, promote_later): only by the line's holder (its `hold`, or a live session on
//     its task by set_doing), the Now holder or a person. edit_line by a session holds the line.

/** Parked lines one key may add an hour. */
export const PARK_PER_HOUR = 200;
/** import_state takes at most this many Parked lines. */
export const IMPORT_PARKED_MAX = 1000;
export const LIMITS = { line: 500, now: 1000, decision: 1000, next: 100, later: 300, when: 200 } as const;

const text = (max: number) => z.string().trim().min(1).max(max);
const waits = z.string().trim().min(1).max(200).optional();
const when = z.string().trim().min(1).max(LIMITS.when).optional();
const lineId = z.string().trim().min(1).max(40).optional();
// `find`: text inside exactly one line (case-sensitive substring), in place of `id`.
const findText = z.string().min(1).max(LIMITS.line).optional();

export const StateOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_now'), text: text(LIMITS.now), holder: z.string().trim().max(120).optional() }),
  z.object({ op: z.literal('add_next'), text: text(LIMITS.line), ref: z.number().int().min(1).max(10_000_000).optional(), waits_on: waits }),
  z.object({ op: z.literal('move_next'), id: lineId, find: findText, to: z.union([z.literal('top'), z.literal('bottom'), z.number().int().min(1).max(LIMITS.next)]) }),
  z.object({ op: z.literal('done_next'), id: lineId, find: findText }),
  z.object({ op: z.literal('add_later'), text: text(LIMITS.line), waits_on: waits }),
  z.object({ op: z.literal('promote_later'), id: lineId, find: findText, priority: z.enum(['P1', 'P2', 'P3', 'P4']).optional() }),
  // A feature or idea set aside: Parked is a dated list outside the start brief (list_parked), each line with when to bring it back.
  z.object({ op: z.literal('park'), text: text(LIMITS.line), when }),
  // Moves a Next or Later line to the end of Parked (id, text, author, date, task and waits-on kept; hold and left dropped).
  z.object({ op: z.literal('park_line'), id: lineId, find: findText, when }),
  // Moves a Parked line to the end of Later (default) or Next; its `when` is dropped.
  z.object({ op: z.literal('unpark'), id: lineId, find: findText, to: z.enum(['later', 'next']).optional() }),
  z.object({ op: z.literal('add_decision'), text: text(LIMITS.decision) }),
  // Takes a decision off the State's list (it stays in the log): the project's owner or an owner of the organization only.
  z.object({ op: z.literal('archive_decision'), id: lineId, find: findText }),
  // Replaces `find` with `new` inside the one Now, Next or Later line that holds it. An empty `new` removes the line
  // (Next: done, Later: dropped and archived with its text). The edited line becomes the caller's.
  // `id` (optional) narrows the search to that Next or Later line, which must hold `find`.
  z.object({ op: z.literal('edit_line'), find: z.string().min(1).max(LIMITS.line), new: z.string().max(LIMITS.line), id: lineId }),
  // Takes a Next or Later line off the State and keeps its text in `archived` (Declutter, or a session tidying): nothing is lost,
  // a person puts it back from the State card. It does not finish the line's task.
  z.object({ op: z.literal('archive_line'), id: lineId, find: findText, why: z.string().trim().max(200).optional() }),
  z.object({
    op: z.literal('set_where'),
    // Ignored (Groundwork S6): the key is this session's own computer, from the server's facts. Still accepted so an older caller's op is not refused.
    machine: z.string().trim().max(40).optional(),
    branch: z.string().trim().max(200).optional(),
    head: z.string().trim().max(80).optional(),
    dirty: z.boolean().optional(),
    worktrees: z.array(z.string().trim().max(200)).max(20).optional(),
  }),
]);
export type StateOp = z.infer<typeof StateOpSchema>;

/**
 * The ops an agent sees in the MCP schema: no archive_decision (app only) and no set_now `holder` (Work OS records the session
 * that sets Now). The server still checks both, for any other path in.
 */
export const AgentStateOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('set_now'), text: text(LIMITS.now) }),
  ...StateOpSchema.options.filter(o => o.shape.op.value !== 'set_now' && o.shape.op.value !== 'archive_decision'),
]);
export const StateOpsSchema = z.array(StateOpSchema).min(1).max(30);
/** The ops that need base_version: set_now overwrites what a teammate may have just changed. The others are checked per line. */
const VERSIONED = new Set(['set_now']);

/** How many archived lines a State keeps (the newest). */
export const ARCHIVED_KEEP = 300;

export type Via = 'chat' | 'code' | 'app' | 'discord';

const lid = () => `l_${randomBytes(4).toString('hex')}`;

export async function getState(s: Scope, key: string): Promise<{ project: ProjectDoc; state: StateDoc | null }> {
  const c = await scoped(s);
  const project = await resolveProject(c, s, key, { create: false });
  if (!project) throw new NotFoundError(`Project "${key.trim().slice(0, 120)}" not found`);
  return { project, state: await movedState(s, await c.states.findOne({ _id: project._id })) };
}

export const escRe = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const rowId = () => randomBytes(12).toString('hex');

/**
 * A State that still holds its Parked and decisions as arrays (from before they had their own collections) is moved on this first
 * touch: rows are written and the arrays unset in one transaction (lib/state-lists-move.ts). Returns the State as it is after.
 */
async function movedState(s: Scope, st: StateDoc | null): Promise<StateDoc | null> {
  if (!st || (!st.parked && !st.decisions)) return st;
  try {
    return await inTransaction(async () => {
      const c = await scoped(s);
      const cur = await c.states.findOne({ _id: st._id });
      if (cur && (cur.parked || cur.decisions)) await moveLegacyLists({ states: c.states, parked: c.stateParked, decisions: c.stateDecisions } as never, cur as never, { door: true });
      return c.states.findOne({ _id: st._id });
    });
  } catch (e) {
    // A list that cannot be moved (a repeated or missing id) stays as it is: the State is read from its arrays, and a save says what to fix.
    console.error('[state lists move]', e instanceof Error ? e.message : 'error');
    return st;
  }
}

/** The State of a project the caller reads, or null (none yet, or not visible). For pages. */
export async function stateOfProject(s: Scope, projectId: string): Promise<StateDoc | null> {
  return movedState(s, await (await scoped(s)).states.findOne({ _id: projectId }));
}

/** One project's goal for the Projects list: Now's text, the first Next line and the State version. */
export type NowLine = { now: string | null; next: string | null; version: number };

/**
 * The Now and first Next line of many projects in one query (the Projects list): only those fields are read, never the whole
 * State. Through the caller's door like every read, so a project the caller cannot read has no entry.
 */
export async function nowOfProjects(s: Scope, ids: string[]): Promise<Record<string, NowLine>> {
  if (!ids.length) return {};
  const rows = await (await scoped(s)).states.find({ _id: { $in: ids } }, { projection: { 'now.text': 1, next: { $slice: 1 }, version: 1 } }).toArray();
  return Object.fromEntries(rows.map(d => [String(d._id), { now: d.now?.text ?? null, next: d.next?.[0]?.text ?? null, version: d.version }]));
}

/** The lines of many projects' States in one query (task chips): only now.text, next and later, through the caller's door. */
export async function statesOfProjects(s: Scope, ids: string[]): Promise<Record<string, Pick<StateDoc, 'now' | 'next' | 'later'>>> {
  if (!ids.length) return {};
  const rows = await (await scoped(s)).states.find({ _id: { $in: ids } }, { projection: { 'now.text': 1, 'next.text': 1, 'next.ref': 1, 'later.text': 1, 'later.ref': 1 } }).toArray();
  return Object.fromEntries(rows.map(d => [String(d._id), { now: d.now ?? null, next: d.next ?? [], later: d.later ?? [] }])) as Record<string, Pick<StateDoc, 'now' | 'next' | 'later'>>;
}

/** Now is one sentence: a longer one is saved, with a note to the writer. */
const NOW_ADVISED = 120;
const nowLongNote = (n: number) => `Now is ${n} characters. Keep it one sentence, about ${NOW_ADVISED} at most; put the detail in Next or a note.`;

/** set_now or an edit of Now from a session Work OS has no presence row for (on this project). */
export const NO_SESSION = 'Now is held by sessions Work OS knows: pass the session id start_work gave you (session) and call again. Nothing was written.';

const splitKey = (k: string) => {
  const i = k.indexOf(':');
  return { userId: k.slice(0, i), key: k.slice(i + 1) };
};

export type SaveResult =
  | { conflict: true; state: StateDoc | null; project: ProjectDoc; holdsNow: boolean }
  | {
      conflict?: false;
      state: StateDoc;
      project: ProjectDoc;
      /** True when the calling session holds Now after this save (always false for a person). */
      holdsNow: boolean;
      /** Things the caller should know about how its ops were taken (set_now's holder ignored). */
      notes: string[];
      done: string[];
      dropped: string[];
      promoted: { ref: number; title: string }[];
      /** Tasks whose Next line was finished here and that are now Done. */
      closedTasks: number[];
      /** Tasks whose Next line was finished here but that went to review (an agent finishing code, data or client work). */
      sentForReview: number[];
      /** Tasks that could not be closed: "#13: reason". */
      leftOpen: string[];
    };

class ConflictAbort extends Error {
  constructor(readonly result: { conflict: true; state: StateDoc | null; project: ProjectDoc; holdsNow: boolean }) {
    super('conflict');
  }
}

const WHERE_IGNORED = "set_where's machine is ignored: Where is kept under this session's own computer.";
const WHERE_SKIPPED = "set_where was not written: Work OS does not know this session's computer.";

/** The Work OS name of the computer this call's session runs on (its record's device, else the hook's facts), or null when Work OS does not know it. A typed value is never read. */
export async function sessionDeviceName(s: Scope): Promise<string | null> {
  const { machine } = await factsOf(s, { userId: s.userId, agent: 'claude-code', session: requestContext().sid }, {}, { want: ['machine'] });
  return machine ? ((await resolveMachine(s, machine)).machineName ?? null) : null;
}

export async function saveState(s: Scope, projectKey: string, rawOps: unknown, o: { baseVersion?: number; actor: Actor; via: Via; msg?: { id: string; author: string; word: string } }): Promise<SaveResult> {
  const ops = StateOpsSchema.parse(rawOps);
  // Refs of Next lines finished by this call: their tasks finish after the transaction (the line is gone already, so there is no loop back).
  const doneRefs: number[] = [];
  // The session whose Now hold this save moved away (it gets an fyi after the transaction).
  const took: { from: { row: PresenceDoc; label: string; mine: PresenceDoc | null } | null } = { from: null };
  const rc0 = requestContext();
  // A person (the app, Discord, Declutter) is never refused by a hold and never takes one.
  const person = isPerson(o.actor) || o.actor.kind === 'discord';
  // A Claude Code call with no session id (requestContext().noKey) holds nothing: there is no session to hold for.
  const me: string | undefined = rc0.noKey ? undefined : (holdKeyOf(s.userId, rc0.src) ?? `${s.userId}:${rc0.keyId ?? 'agent'}`);
  const nested = inTransactionNow(); // inside a caller's transaction a conflict must abort it, not commit what was written
  const r = await inTransaction(async () => {
    doneRefs.length = 0;
    took.from = null;
    const c = await scoped(s);
    const project = await resolveProject(c, s, projectKey, { create: false });
    if (!project) throw new NotFoundError(`Project "${projectKey.trim().slice(0, 120)}" not found`);
    let cur = await c.states.findOne({ _id: project._id });
    // Parked and decisions live in their own collections: a State from before is moved on this first touch (counts missing = recount).
    if (cur && (cur.parked || cur.decisions || cur.parkedCount === undefined || cur.decisionsCount === undefined)) {
      const bad = idProblems(cur);
      if (bad) throw new InputError(`This project's Parked or decisions list has ${bad}, so it cannot be moved yet and nothing was written. Fix the ids (scripts/migrate-state-lists.mjs names the project), then save again.`);
      await moveLegacyLists({ states: c.states, parked: c.stateParked, decisions: c.stateDecisions } as never, cur as never, { recount: true, door: true });
      cur = await c.states.findOne({ _id: project._id });
    }
    if (ops.some(x => VERSIONED.has(x.op))) {
      if (o.baseVersion === undefined) throw new InputError('set_now needs base_version: the version of the State you read (start_work, get_state and every save_state answer carry it).');
      // Nothing is written; the caller merges and retries.
      if ((cur?.version ?? 0) !== o.baseVersion) return { conflict: true as const, state: cur, project, holdsNow: !person && holdsNowOf(cur, me) };
    }
    // An edit_line on Now by a session is checked up front like set_now (nothing runs on a conflict, so earlier ops of the batch such as promote_later leave nothing behind).
    if (!person && cur?.now && ops.some(x => x.op === 'edit_line' && !x.id && cur!.now!.text.includes(x.find))) {
      if (o.baseVersion === undefined) throw new InputError('edit_line on Now needs base_version: the version of the State you read (start_work, get_state and every save_state answer carry it). Nothing was written.');
      if (cur.version !== o.baseVersion) return { conflict: true as const, state: cur, project, holdsNow: holdsNowOf(cur, me) };
    }
    const now = new Date();
    if (!cur) {
      // The first write makes the State, stamped with the project's placement.
      await c.states.updateOne(
        { _id: project._id },
        { $setOnInsert: { ...placeIn(project, s.userId), projectId: project._id, now: null, next: [], later: [], parkedCount: 0, decisionsCount: 0, where: {}, version: 0, createdAt: now, updatedAt: now } },
        { upsert: true },
      );
      cur = await c.states.findOne({ _id: project._id });
      if (!cur) throw new InputError('Could not create the State');
    }
    const by = s.userId;
    const rc = requestContext();
    const src = rc.src ? me : undefined;
    const stamp = { by, ...(src ? { src } : {}) };
    const notes: string[] = [];
    let whereName: string | null | undefined; // this session's computer, read once and only when a set_where needs it
    // ── Lanes: holds. Presence rows are read once, only when an op needs them.
    const st0 = cur;
    const rows = new Map<string, Promise<PresenceDoc | null>>();
    const rowOf = (k: string) => {
      if (!rows.has(k)) rows.set(k, c.presence.findOne({ projectId: project._id, ...splitKey(k) } as never, { sort: { lastSeen: -1 } }));
      return rows.get(k)!;
    };
    let names: Names | null = null;
    const nameOf = async (userId: string) => (names ??= await memberNames(s.orgId))[userId] || 'a former member';
    const labelOf = (r: PresenceDoc | null) => r?.label || 'a session';
    // The Now hold as it stands after the ops so far (a person's save keeps it as it is).
    let nowHold: NonNullable<StateDoc['now']>['hold'] | undefined = cur.now?.hold;
    let nowChecked = false;
    // Who holds Now and each line, judged once per save, at the first call that needs it.
    let holdersP: Promise<Holders> | null = null;
    const holdersOf = () => (holdersP ??= holders(s, project._id, st0));
    const claimNow = async () => {
      if (person || nowChecked) return;
      nowChecked = true;
      if (!me) throw new InputError(NO_SESSION);
      const t = Date.now();
      const mine = await rowOf(me);
      const h = st0.now?.hold;
      // The holder, judged once per save with the worker's evidence (lib/session/holdings.ts): its row at any age, its state and whether it is busy.
      const hs = h && h.key !== me ? (await holdersOf()).now : null;
      const hRow = hs?.row ?? null;
      const hState = hs?.st ?? null;
      if (mine?.dispatched) throw new InputError(dispatchedText({ label: h && h.key !== me && hs && !hs.gone ? h.label || labelOf(hRow) : '', state: hState ? stateWord(hState) : 'off', ref: mine.dispatched.ref }));
      // Only a session Work OS knows (a presence row of the caller on this project) holds Now: a call that names no session, or one
      // that never started work here, would leave a hold nobody can see working.
      if (!mine) throw new InputError(NO_SESSION);
      // A session that has ended can neither take nor keep Now.
      if (mine.endedAt) throw new InputError('This session has ended, so it cannot set or hold Now. Start work again to get a session.');
      if (h && h.key === me) {
        nowHold = { key: me, label: mine?.label || h.label, at: h.at };
        return;
      }
      if (h && hRow && hs!.busy) {
        throw new InputError(nowHeldText({ label: h.label || labelOf(hRow), person: await nameOf(hRow.userId), state: stateWord(hState!), at: hState!.since }, t));
      }
      // No holder, or a holder that is not busy (or has no row on this project any more): the hold is the caller's. A holder whose
      // session has ended is not told (nobody would read it).
      if (h && hRow && !hRow.endedAt) took.from = { row: hRow, label: labelOf(mine), mine };
      nowHold = { key: me, label: labelOf(mine), at: now };
    };
    /**
     * Refuses the op unless the caller may change the line; returns whether another live session holds it (an edit then keeps that
     * hold). Its holder and a person always may. The Now holder (merges) and a session on the line's task (set_doing) may only while
     * that holder is not busy. `move`: reordering, which only a busy holder's line refuses, and never to the Now holder.
     */
    const checkLine = async (l: StateLine, list: 'Next' | 'Later' | 'Parked', o2: { move?: boolean } = {}): Promise<boolean> => {
      if (person) return false;
      if (!l.hold && l.ref == null) return false;
      // A Parked line is not in next or later: read its task's doer and its hold now.
      const hs = list === 'Parked' ? await (await holdersOf()).with([l]) : await holdersOf();
      const lh = hs.line(l);
      const h = lh.holder;
      if (!h || h.key === me) return false;
      const hBusy = lh.busy;
      if (o2.move && (!hBusy || (me !== undefined && nowHold?.key === me))) return true;
      if (!o2.move && !hBusy) {
        if (me !== undefined && nowHold?.key === me) return true;
        if (l.ref != null && lh.rows.some(r => r.key === me && r.ref === l.ref && r.st.state !== 'off')) return true;
      }
      // A Now holder that is gone edits nothing: the text says Now is free to take (Groundwork S7).
      const nowGone = hs.now?.gone && hs.now.key === nowHold?.key ? nowHold?.label || hs.now.label : undefined;
      const text = lineHeldText({ id: l.id, text: l.text, label: h.label || 'a session', state: stateWord(h.st), ref: l.ref, ...(nowGone ? { nowGone } : { nowHolder: nowHold?.label }) });
      throw new InputError(list === 'Next' ? text : text.replace(/^Next line/, `${list} line`));
    };
    const log: NonNullable<StateDoc['log']> = ops.map(op => ({ at: now, by, ...(rc.keyId ? { key: rc.keyId } : {}), ...(src ? { src } : {}), via: o.via, op: op.op, ...('id' in op && op.id ? { id: op.id } : {}) }));
    // At most 30 decisions an hour from one key: a runaway agent cannot bury the real ones.
    if (ops.some(x => x.op === 'add_decision')) {
      const hourAgo = new Date(now.getTime() - 3_600_000);
      const recent = await c.stateDecisions.countDocuments({ projectId: project._id, ...(rc.keyId ? { key: rc.keyId } : { by }), at: { $gt: hourAgo } } as never);
      if (recent + ops.filter(x => x.op === 'add_decision').length > 30) throw new InputError('That is more than 30 decisions an hour from one key. Wait a while, or record fewer.');
    }
    // At most 200 Parked lines an hour from one key (Parked has no cap, so a runaway agent is stopped by rate).
    const parkOps = ops.filter(x => x.op === 'park' || x.op === 'park_line').length;
    if (parkOps) {
      const recentP = await c.stateParked.countDocuments({ projectId: project._id, ...(rc.keyId ? { key: rc.keyId } : { parkedBy: by }), parkedAt: { $gt: new Date(now.getTime() - 3_600_000) } } as never);
      if (recentP + parkOps > PARK_PER_HOUR) throw new InputError(`That is more than ${PARK_PER_HOUR} Parked lines an hour from one key. Wait a while, or park fewer.`);
    }
    // Parked lines and decisions are rows of their own, written as the ops run (the whole call is one transaction); only the counts go on the State.
    const placement = { ownerId: cur.ownerId, visibility: cur.visibility, ...(cur.sharedWith ? { sharedWith: cur.sharedWith } : {}) };
    let parkedDelta = 0;
    let decisionsDelta = 0;
    let rowTick = 0; // rows made in one call get distinct milliseconds, so their order is kept
    const parkedLine = (r: StateParkedDoc): StateLine => ({ id: r.id, text: r.text, ...(r.ref ? { ref: r.ref } : {}), ...(r.waitsOn ? { waitsOn: r.waitsOn } : {}), ...(r.when ? { when: r.when } : {}), by: r.by, ...(r.src ? { src: r.src } : {}), at: r.at });
    const addParked = async (l: StateLine, when: string | undefined) => {
      await c.stateParked.insertOne({ _id: rowId(), projectId: project._id, id: l.id, text: l.text, ...(when ? { when } : {}), ...(l.ref ? { ref: l.ref } : {}), ...(l.waitsOn ? { waitsOn: l.waitsOn } : {}), by: l.by, ...(l.src ? { src: l.src } : {}), ...(rc.keyId ? { key: rc.keyId } : {}), parkedBy: by, at: l.at, parkedAt: new Date(now.getTime() + rowTick++), ...placement } as never);
      parkedDelta++;
    };
    const takeParked = async (id: string): Promise<StateLine> => {
      const r = await c.stateParked.findOne({ projectId: project._id, id } as never);
      if (!r) throw new InputError(`Parked has no line ${id} (read the State again for current ids)`);
      return parkedLine(r as StateParkedDoc);
    };
    const dropParked = async (id: string) => {
      await c.stateParked.deleteOne({ projectId: project._id, id } as never);
      parkedDelta--;
    };
    const next = [...cur.next];
    const later = [...cur.later];
    const nextAdds: StateLine[] = [];
    const laterAdds: StateLine[] = [];
    const archivedAdds: ArchivedLine[] = [];
    const archive = (l: StateLine, from: 'Next' | 'Later' | 'Parked', why?: string) => {
      archivedAdds.push({ id: l.id, text: l.text, from, ...(l.waitsOn ? { waitsOn: l.waitsOn } : {}), by: l.by, at: l.at, archivedBy: by, archivedAt: now, ...(why ? { why } : {}) });
      feed.push({ type: 'line_archived', text: `${from} line: ${l.text}`, by: l.by });
    };
    const where: Record<string, unknown> = {};
    let nowSet: StateDoc['now'] | undefined;
    let nextEdited = false;
    let laterEdited = false;
    const done: string[] = [];
    const dropped: string[] = [];
    const promoted: { ref: number; title: string }[] = [];
    // The activity feed: one row per change worth reading (Now, a Next line added or done, a Later line, a decision).
    const feed: { type: 'state_now' | 'next_added' | 'next_done' | 'later_added' | 'line_parked' | 'line_archived' | 'decision'; text: string; by?: string }[] = [];
    const take = (list: StateLine[], id: string, what: string): StateLine => {
      const i = list.findIndex(l => l.id === id);
      if (i < 0) throw new InputError(`${what} has no line ${id} (read the State again for current ids)`);
      return list.splice(i, 1)[0];
    };
    type Hit = { where: string; line?: StateLine; i: number; id?: string; text: string };
    // The one line holding `find` (case-sensitive substring) among the given lists; zero or several matches throw, naming the candidates.
    const findLine = async (find: string, where: ('Now' | 'Next' | 'Later' | 'Parked' | 'Decisions')[], onlyId?: string): Promise<Hit> => {
      const hits: Hit[] = [];
      const cn = nowSet ?? cur!.now;
      if (where.includes('Now') && !onlyId && cn && cn.text.includes(find)) hits.push({ where: 'Now', i: 0, text: cn.text });
      if (where.includes('Next')) next.forEach((l, i) => l.text.includes(find) && (!onlyId || l.id === onlyId) && hits.push({ where: 'Next', line: l, i, id: l.id, text: l.text }));
      if (where.includes('Later')) later.forEach((l, i) => l.text.includes(find) && (!onlyId || l.id === onlyId) && hits.push({ where: 'Later', line: l, i, id: l.id, text: l.text }));
      let more = 0; // matches in the collections beyond the six read
      if (where.includes('Parked')) {
        const q = { projectId: project._id, text: { $regex: escRe(find) }, ...(onlyId ? { id: onlyId } : {}) };
        const rows = await c.stateParked.find(q as never).sort({ parkedAt: 1, id: 1 }).limit(6).toArray();
        more += (await c.stateParked.countDocuments(q as never)) - rows.length;
        for (const r of rows) hits.push({ where: 'Parked', line: parkedLine(r as StateParkedDoc), i: 0, id: r.id, text: r.text });
      }
      if (where.includes('Decisions')) {
        const q = { projectId: project._id, archivedAt: null, text: { $regex: escRe(find) } };
        const rows = await c.stateDecisions.find(q as never).sort({ at: 1, id: 1 }).limit(6).toArray();
        more += (await c.stateDecisions.countDocuments(q as never)) - rows.length;
        for (const d of rows) hits.push({ where: 'Decisions', i: 0, id: d.id, text: d.text });
      }
      const quote = (t: string) => `"${t.length > 80 ? t.slice(0, 77) + '...' : t}"`;
      if (!hits.length) throw new InputError(`find ${quote(find)} matches no line in ${onlyId ? `line ${onlyId}` : where.join(', ')} (case-sensitive; read the State again). Nothing was written.`);
      if (hits.length + more > 1) throw new InputError(`find ${quote(find)} matches ${hits.length + more} lines: ${hits.slice(0, 6).map(h => `${h.where} ${quote(h.text)}`).join('; ')}. Use more of the line's text so it matches one. Nothing was written.`);
      return hits[0];
    };
    for (const [oi, op] of ops.entries()) {
      if (op.op === 'move_next' || op.op === 'done_next' || op.op === 'promote_later' || op.op === 'archive_decision' || op.op === 'archive_line' || op.op === 'park_line' || op.op === 'unpark') {
        if (op.find !== undefined && op.id) throw new InputError(`${op.op}: give id or find, not both.`);
        if (op.find === undefined && !op.id) throw new InputError(`${op.op} needs id or find.`);
      }
      switch (op.op) {
        case 'set_now':
          await claimNow();
          if (op.holder !== undefined && !person && !notes.length) notes.push("set_now's holder is ignored: Work OS records the session that sets Now as its holder.");
          nowSet = { text: op.text, ...(nowHold ? { hold: nowHold } : {}), by, at: now };
          if (op.text.length > NOW_ADVISED) notes.push(nowLongNote(op.text.length));
          feed.push({ type: 'state_now', text: op.text });
          break;
        case 'add_next': {
          const l: StateLine = { id: lid(), text: op.text, ...(op.ref ? { ref: op.ref } : {}), ...(op.waits_on ? { waitsOn: op.waits_on } : {}), ...stamp, at: now };
          nextAdds.push(l);
          next.push(l);
          feed.push({ type: 'next_added', text: op.text });
          break;
        }
        case 'move_next': {
          nextEdited = true;
          const l = take(next, op.find !== undefined ? (await findLine(op.find, ['Next'])).id! : op.id!, 'Next');
          await checkLine(l, 'Next', { move: true });
          log[oi].id = l.id;
          const at = op.to === 'top' ? 0 : op.to === 'bottom' ? next.length : Math.min(op.to - 1, next.length);
          next.splice(at, 0, l);
          break;
        }
        case 'done_next': {
          nextEdited = true;
          const l = take(next, op.find !== undefined ? (await findLine(op.find, ['Next'])).id! : op.id!, 'Next');
          await checkLine(l, 'Next');
          log[oi].id = l.id;
          if (l.ref) doneRefs.push(l.ref);
          done.push(l.text);
          feed.push({ type: 'next_done', text: l.text, by: l.by });
          break;
        }
        case 'add_later': {
          const l: StateLine = { id: lid(), text: op.text, ...(op.waits_on ? { waitsOn: op.waits_on } : {}), ...stamp, at: now };
          laterAdds.push(l);
          later.push(l);
          feed.push({ type: 'later_added', text: op.text });
          break;
        }
        case 'park': {
          const l: StateLine = { id: lid(), text: op.text, ...stamp, at: now };
          await addParked(l, op.when);
          feed.push({ type: 'line_parked', text: op.text });
          break;
        }
        case 'park_line': {
          let from: 'Next' | 'Later';
          let pid: string;
          if (op.find !== undefined) {
            const h = await findLine(op.find, ['Next', 'Later']);
            from = h.where as 'Next' | 'Later';
            pid = h.id!;
          } else if (next.some(l => l.id === op.id)) {
            from = 'Next';
            pid = op.id!;
          } else if (later.some(l => l.id === op.id)) {
            from = 'Later';
            pid = op.id!;
          } else throw new InputError(`Next and Later have no line ${op.id} (read the State again for current ids)`);
          const l = take(from === 'Next' ? next : later, pid, from);
          await checkLine(l, from);
          if (from === 'Next') nextEdited = true;
          else laterEdited = true;
          log[oi].id = l.id;
          await addParked({ id: l.id, text: l.text, ...(l.ref ? { ref: l.ref } : {}), ...(l.waitsOn ? { waitsOn: l.waitsOn } : {}), by: l.by, at: l.at }, op.when);
          feed.push({ type: 'line_parked', text: l.text, by: l.by });
          break;
        }
        case 'unpark': {
          const pid = op.find !== undefined ? (await findLine(op.find, ['Parked'])).id! : op.id!;
          const l = await takeParked(pid);
          await checkLine(l, 'Parked');
          await dropParked(pid);
          log[oi].id = l.id;
          const { when: oldWhen, ...rest } = l;
          void oldWhen;
          if (op.to === 'next') {
            nextEdited = true;
            next.push(rest);
            feed.push({ type: 'next_added', text: l.text, by: l.by });
          } else {
            laterEdited = true;
            later.push(rest);
            feed.push({ type: 'later_added', text: l.text, by: l.by });
          }
          break;
        }
        case 'promote_later': {
          laterEdited = true;
          const l = take(later, op.find !== undefined ? (await findLine(op.find, ['Later'])).id! : op.id!, 'Later');
          await checkLine(l, 'Later');
          log[oi].id = l.id;
          // It becomes a task in this project, by the caller (the line's words become the title).
          const t = await createTask(s, { title: l.text.slice(0, 300), project: project._id, priority: (op.priority ?? 'P3') as Priority, ...(l.text.length > 300 ? { description: l.text } : {}) }, o.actor, l.by !== by ? { authors: { title: userActor(l.by), ...(l.text.length > 300 ? { description: userActor(l.by) } : {}) } } : {});
          promoted.push({ ref: t.ref, title: t.title });
          break;
        }
        case 'add_decision':
          await c.stateDecisions.insertOne({ _id: rowId(), projectId: project._id, id: lid(), at: new Date(now.getTime() + rowTick++), ...stamp, via: o.via, text: op.text, ...(rc.keyId ? { key: rc.keyId } : {}), ...(o.msg ? { msg: o.msg.id, author: o.msg.author, word: o.msg.word } : {}), ...placement } as never);
          decisionsDelta++;
          feed.push({ type: 'decision', text: op.text, ...(o.msg ? { by: o.msg.author } : {}) });
          break;
        case 'archive_decision': {
          if (!isPerson(o.actor)) throw new InputError('A decision is archived by a person in the app, not through MCP.');
          const did = op.find !== undefined ? (await findLine(op.find, ['Decisions'])).id : op.id;
          const d = await c.stateDecisions.findOne({ projectId: project._id, id: did, archivedAt: null } as never);
          if (!d) throw new InputError(`Decisions has no open entry ${did}`);
          log[oi].id = d.id;
          const may = project.ownerId === s.userId || (await (await import('../caller')).roleOf(s.userId, s.orgId)) === 'owner';
          if (!may) throw new InputError("Only the project's owner or an owner of the organization can archive a decision.");
          const u = await c.stateDecisions.updateOne({ projectId: project._id, id: d.id, archivedAt: null } as never, { $set: { archivedAt: now, archivedBy: by } } as never);
          if (u.matchedCount) decisionsDelta--;
          break;
        }
        case 'edit_line': {
          const h = await findLine(op.find, ['Now', 'Next', 'Later', 'Parked'], op.id);
          const replaced = h.text.replace(op.find, () => op.new).trim();
          if (h.where === 'Now') {
            if (!replaced) throw new InputError('Now cannot be removed: replace it with set_now.');
            // One text for agents and people: no app control sends edit_line (plan 22 Nov).
            if (replaced.length > LIMITS.now) throw new InputError(`Now would be ${replaced.length} characters (max ${LIMITS.now}). To rewrite Now, use set_now with base_version. Nothing was written.`);
            // An edit of Now by a session overwrites the goal like set_now: the same base_version rule, the same conflict answer. A
            // person in the app is never refused.
            if (!person && o.baseVersion === undefined) throw new InputError('edit_line on Now needs base_version: the version of the State you read (start_work, get_state and every save_state answer carry it). Nothing was written.');
            if (!person && st0.version !== o.baseVersion) throw new ConflictAbort({ conflict: true as const, state: st0, project, holdsNow: holdsNowOf(st0, me) });
            await claimNow();
            nowSet = { text: replaced, ...(nowHold ? { hold: nowHold } : {}), by, at: now };
            if (replaced.length > NOW_ADVISED) notes.push(nowLongNote(replaced.length));
            feed.push({ type: 'state_now', text: replaced });
            break;
          }
          // One text for agents and people: no app control sends edit_line (plan 22 Nov).
          if (replaced.length > LIMITS.line) {
            throw new InputError(
              op.find.length < h.text.length
                ? `The line would be ${replaced.length} characters (max ${LIMITS.line}). edit_line replaces only the text in find (${op.find.length} of the line's ${h.text.length} characters) and keeps the rest. To rewrite the whole line, put its whole current text in find. Nothing was written.`
                : `The line would be ${replaced.length} characters (max ${LIMITS.line}). Nothing was written.`,
            );
          }
          const heldByOther = await checkLine(h.line!, h.where as 'Next' | 'Later' | 'Parked');
          const list = h.where === 'Next' ? next : later;
          if (h.where === 'Next') nextEdited = true;
          else if (h.where === 'Later') laterEdited = true;
          log[oi].id = h.id;
          if (!replaced) {
            if (h.where === 'Parked') await dropParked(h.id!);
            else list.splice(h.i, 1);
            if (h.where === 'Later' || h.where === 'Parked') archive(h.line!, h.where, 'removed with edit_line');
            (h.where === 'Next' ? done : dropped).push(h.text);
            if (h.where === 'Next' && h.line!.ref) doneRefs.push(h.line!.ref);
            if (h.where === 'Next') feed.push({ type: 'next_done', text: h.text, by: h.line!.by });
          } else if (h.where === 'Parked') {
            // A Parked line is a row: its words, writer and date change; its place in the list (parkedAt) does not.
            await c.stateParked.updateOne({ projectId: project._id, id: h.id } as never, { $set: { text: replaced, by, ...(src ? { src } : {}), at: now } } as never);
          } else {
            const { src: oldSrc, hold: oldHold, left: oldLeft, ...rest } = h.line!;
            void oldSrc;
            // A session that edits a line holds it. A person's edit, and the Now holder's edit of a line another live session holds,
            // keep the hold (and where a released one stood) as it was.
            const keep = person || heldByOther || !me ? { ...(oldHold ? { hold: oldHold } : {}), ...(oldLeft ? { left: oldLeft } : {}) } : { hold: { key: me, at: now } };
            list[h.i] = { ...rest, ...stamp, ...keep, text: replaced, at: now };
          }
          break;
        }
        case 'archive_line': {
          let from: 'Next' | 'Later' | 'Parked';
          let lid2: string;
          if (op.find !== undefined) {
            const h = await findLine(op.find, ['Next', 'Later', 'Parked']);
            from = h.where as 'Next' | 'Later' | 'Parked';
            lid2 = h.id!;
          } else if (next.some(l => l.id === op.id)) {
            from = 'Next';
            lid2 = op.id!;
          } else if (later.some(l => l.id === op.id)) {
            from = 'Later';
            lid2 = op.id!;
          } else if (await c.stateParked.countDocuments({ projectId: project._id, id: op.id } as never)) {
            from = 'Parked';
            lid2 = op.id!;
          } else throw new InputError(`Next, Later and Parked have no line ${op.id} (read the State again for current ids)`);
          const l = from === 'Parked' ? await takeParked(lid2) : take(from === 'Next' ? next : later, lid2, from);
          await checkLine(l, from);
          if (from === 'Next') nextEdited = true;
          else if (from === 'Parked') await dropParked(lid2);
          else laterEdited = true;
          log[oi].id = l.id;
          archive(l, from, op.why);
          dropped.push(l.text);
          break;
        }
        case 'set_where': {
          // The key is the name of this session's own computer (its record's device, else the hook's facts), never a typed value (Groundwork S6, like start_work in S5).
          if (whereName === undefined) whereName = await sessionDeviceName(s);
          if (!whereName) {
            if (!notes.includes(WHERE_SKIPPED)) notes.push(WHERE_SKIPPED);
            break;
          }
          if (op.machine && cleanMachine(op.machine) !== cleanMachine(whereName) && !notes.includes(WHERE_IGNORED)) notes.push(WHERE_IGNORED);
          where[`where.${machineKey(whereName)}`] = { ...(op.branch ? { branch: op.branch } : {}), ...(op.head ? { head: op.head } : {}), ...(op.dirty !== undefined ? { dirty: op.dirty } : {}), ...(op.worktrees ? { worktrees: op.worktrees } : {}), at: now, by };
          break;
        }
      }
    }
    if (next.length > LIMITS.next) throw new InputError(`Next would hold ${next.length} lines (max ${LIMITS.next}): finish or drop some first.`);
    if (later.length > LIMITS.later) throw new InputError(`Later would hold ${later.length} lines (max ${LIMITS.later}): promote or drop some first.`);
    if (Object.keys(cur.where).length + Object.keys(where).filter(k => !Object.hasOwn(cur.where, k.slice(6))).length > 40) throw new InputError('Where tracks at most 40 machines.');

    // An unheld Now (set before Lanes) is taken by the first save of a session that may hold it: a main session (not dispatched, not
    // ended, no parent, so not a builder) with a presence row on this project. A hold that exists is never moved here.
    if (!person && me && !nowSet && cur.now && !cur.now.hold && !nowHold) {
      const mine = await rowOf(me);
      if (mine && !mine.dispatched && !mine.endedAt && !mine.parent) nowHold = { key: me, label: labelOf(mine), at: now };
    }
    const set: Record<string, unknown> = { updatedAt: now, ...where };
    if (nowHold && !nowSet && !cur.now?.hold && cur.now) set['now.hold'] = nowHold;
    const push: Record<string, unknown> = {};
    if (nowSet) set.now = nowSet;
    if (nextEdited) set.next = next;
    else if (nextAdds.length) push.next = { $each: nextAdds };
    if (laterEdited) set.later = later;
    else if (laterAdds.length) push.later = { $each: laterAdds };
    if (archivedAdds.length) push.archived = { $each: archivedAdds, $slice: -ARCHIVED_KEEP };
    push.log = { $each: log, $slice: -200 };
    const r = await c.states.updateOne({ _id: cur._id, version: cur.version }, { $set: set, $inc: { version: 1, ...(parkedDelta ? { parkedCount: parkedDelta } : {}), ...(decisionsDelta ? { decisionsCount: decisionsDelta } : {}) }, ...(Object.keys(push).length ? { $push: push } : {}) } as never);
    if (!r.matchedCount) throw new InputError('The State changed while you saved: read it again and retry.');
    // Placed like the State (its project's readers), and moved with the project (setProjectPlacement, by projectId).
    for (const f of feed) await logChange(c, cur, o.actor, f.type, { subject: { kind: 'state', id: project._id, title: 'State' }, projectId: project._id, note: f.text, ...(f.by ? { textBy: f.by } : {}), at: now });
    const state = (await c.states.findOne({ _id: cur._id }))!;
    return { state, project, holdsNow: !person && holdsNowOf(state, me), notes, done, dropped, promoted, closedTasks: [] as number[], sentForReview: [] as number[], leftOpen: [] as string[] };
  }).catch(e => {
    // A conflict found after rows were written: the transaction is rolled back, so nothing of the call stays.
    if (e instanceof ConflictAbort && !nested) return e.result;
    throw e;
  });
  if (!r.conflict && took.from && me) await tellOldHolder(s, r.project, r.state, took.from, me, o);
  if (r.conflict || !doneRefs.length) return r;
  // A Next line with a task ref finishes its task. A person closes it; an agent closing code, data or client work opens a review instead.
  for (const ref of [...new Set(doneRefs)]) {
    try {
      const t = await getTask(s, ref);
      if (!t || t.status === 'Done' || t.status === 'Dropped') continue;
      const closed = await completeTask(s, ref, 'Its Next line was finished in the State', o.actor);
      (closed.status === 'Done' ? r.closedTasks : r.sentForReview).push(ref);
    } catch (e) {
      r.leftOpen.push(`#${ref}: ${e instanceof Error ? e.message : 'could not be closed'}`);
    }
  }
  return r;
}

/**
 * The Now hold moved from a session that was not busy: that session gets an fyi on its own key (labels only, never a session id).
 * Never fails the save: a message that cannot be sent (the hourly limit) is skipped.
 */
async function tellOldHolder(s: Scope, project: ProjectDoc, state: StateDoc, from: { row: PresenceDoc; label: string; mine: PresenceDoc | null }, me: string, o: { actor: Actor; via: Via }): Promise<void> {
  try {
    const { sendMessage } = await import('./messages');
    const goal = state.now?.text ?? '';
    const body = `"${from.label}" took over Now on ${project.name}: ${goal.length > 200 ? `${goal.slice(0, 200)}…` : goal}. You no longer hold Now. Keep your lane: set_doing your task, log_progress, add_next, park or add_decision; send_message "${from.label}" if Now should change.`;
    await sendMessage(s, { kind: 'session', rows: [from.row], project }, { kind: 'fyi', body }, { word: o.via === 'chat' ? 'chat' : 'agent', ...(from.mine?.session ? { session: from.mine.session } : {}), label: from.label, ...(from.mine?.keyId ? { keyId: from.mine.keyId } : {}), src: me, actor: o.actor });
  } catch (e) {
    console.error('[state now moved]', e instanceof Error ? e.name : 'error');
  }
}

/**
 * Puts an archived line back at the end of Later (a person, from the State card). The line keeps its id, text, author and
 * what it waits on; it leaves `archived`. One version bump, a log entry and a feed row.
 */
export async function restoreLine(s: Scope, projectId: string, archivedId: string, actor: Actor): Promise<{ state: StateDoc; text: string }> {
  if (!isPerson(actor)) throw new InputError('An archived line is put back by a person in the app.');
  return inTransaction(async () => {
    const c = await scoped(s);
    const cur = await c.states.findOne({ _id: projectId });
    if (!cur) throw new NotFoundError('State not found');
    const a = (cur.archived ?? []).find(x => x.id === archivedId);
    if (!a) throw new InputError('That archived line is not there any more (it may already be back).');
    if (cur.later.length + 1 > LIMITS.later) throw new InputError(`Later would hold ${cur.later.length + 1} lines (max ${LIMITS.later}): promote or drop some first.`);
    const now = new Date();
    const rc = requestContext();
    const line: StateLine = { id: a.id, text: a.text, ...(a.waitsOn ? { waitsOn: a.waitsOn } : {}), by: a.by, at: now };
    const entry = { at: now, by: s.userId, ...(rc.keyId ? { key: rc.keyId } : {}), ...(rc.src ? { src: rc.src } : {}), via: 'app', op: 'restore_line', id: a.id };
    // One update: $pull and $push on different fields.
    const u = await c.states.updateOne(
      { _id: cur._id, version: cur.version },
      { $pull: { archived: { id: a.id } }, $push: { later: line, log: { $each: [entry], $slice: -200 } }, $set: { updatedAt: now }, $inc: { version: 1 } } as never,
    );
    if (!u.matchedCount) throw new InputError('The State changed while you saved: try again.');
    await logChange(c, cur, actor, 'later_added', { subject: { kind: 'state', id: projectId, title: 'State' }, projectId, note: a.text, textBy: a.by, at: now });
    return { state: (await c.states.findOne({ _id: cur._id }))!, text: a.text };
  });
}

/** What the daily Declutter check found, stored on the State without a version bump, log or feed row (like setWhere). */
export async function setDeclutterCache(s: Scope, projectId: string, cache: DeclutterCache): Promise<void> {
  const c = await scoped(s);
  await c.states.updateOne({ _id: projectId }, { $set: { declutter: cache } } as never);
}

/** The daily check's result: only checkedAt and reasons are written, so an Ask or an Apply racing it keeps quietUntil and needId. */
export async function setDeclutterReasons(s: Scope, projectId: string, checkedAt: Date, reasons: string[]): Promise<void> {
  const c = await scoped(s);
  await c.states.updateOne({ _id: projectId }, { $set: { 'declutter.checkedAt': checkedAt, 'declutter.reasons': reasons } } as never);
}

/** A size review was done (declutter reviewed: true): the time and the Later and Next counts at that moment. No version bump, log or feed row. */
export async function setDeclutterReviewed(s: Scope, projectId: string, counts: { later: number; next: number }, at: Date): Promise<void> {
  const c = await scoped(s);
  await c.states.updateOne({ _id: projectId }, { $set: { 'declutter.reviewedAt': at, 'declutter.reviewedLater': counts.later, 'declutter.reviewedNext': counts.next } } as never);
}

/**
 * A task ended (Done or Dropped): its Next lines come off every State the caller can read, whatever the project. One version
 * bump, a log entry and a feed row per State. Runs in the caller's transaction (tasks.ts updateTaskCore). A State the
 * closer cannot read is left alone.
 */
export async function closeNextForTask(c: Awaited<ReturnType<typeof scoped>>, s: Scope, ref: number, status: 'Done' | 'Dropped', actor: Actor): Promise<void> {
  const states = await c.states.find({ 'next.ref': ref }).toArray();
  const rc = requestContext();
  for (const st of states) {
    const gone = st.next.filter(l => l.ref === ref);
    if (!gone.length) continue;
    const now = new Date();
    const log = gone.map(l => ({ at: now, by: s.userId, ...(rc.keyId ? { key: rc.keyId } : {}), ...(rc.src ? { src: rc.src } : {}), via: isPerson(actor) ? 'app' : 'code', op: 'task_closed', id: l.id }));
    const u = await c.states.updateOne(
      { _id: st._id, version: st.version },
      { $set: { next: st.next.filter(l => l.ref !== ref), updatedAt: now }, $inc: { version: 1 }, $push: { log: { $each: log, $slice: -200 } } } as never,
    );
    if (!u.matchedCount) continue;
    for (const l of gone) await logChange(c, st, actor, 'next_done', { subject: { kind: 'state', id: st.projectId, title: 'State' }, projectId: st.projectId, note: `Closed with #${ref} (${status}): ${l.text}`, at: now });
  }
}

/**
 * Where a session works: branch, head, uncommitted changes, worktrees. Written by the start hook, not by a save: no version
 * bump, no log, no feed (so a start never makes another session's version stale). At most 40 machines.
 */
export async function setWhere(s: Scope, projectId: string, machine: string, w: { branch?: string; head?: string; dirty?: boolean; worktrees?: string[] }): Promise<void> {
  const c = await scoped(s);
  const key = machineKey(machine);
  const cur = await c.states.findOne({ _id: projectId }, { projection: { where: 1 } });
  if (!cur) return; // no State yet: nothing to attach it to
  if (!Object.hasOwn(cur.where ?? {}, key) && Object.keys(cur.where ?? {}).length >= 40) return;
  const entry = { ...(w.branch ? { branch: w.branch.slice(0, 200) } : {}), ...(w.head ? { head: w.head.slice(0, 80) } : {}), ...(w.dirty !== undefined ? { dirty: w.dirty } : {}), ...(w.worktrees ? { worktrees: w.worktrees.slice(0, 20).map(x => x.slice(0, 200)) } : {}), at: new Date(), by: s.userId };
  await c.states.updateOne({ _id: projectId }, { $set: { [`where.${key}`]: entry } } as never);
}

// ── Import: a repo's WORK-STATE.md, once ────────────────────────────────────

export type ParsedWorkState = { now: string; next: { text: string; waitsOn?: string }[]; later: { text: string; waitsOn?: string }[]; parked: { text: string; when?: string }[]; skipped: { section: string; lines: number }[]; /** Lines (and Now) that were over the limit and cut. */ shortened: number };

/** Sections that are a record of the past, not the plan: never imported (they would flood Later). They belong in docs/history.md. */
const PAST = /^(history|log|changelog|change log|changes|done|completed|shipped|archive|journal|timeline|session log|progress log|releases?)\b/i;

const BULLET = /^\s{0,3}(?:[-*+]|\d+[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*?)\s*#*\s*$/;
/** A Parked line's "bring back when": "— bring back when X" or "(when X)" at the end. */
const WHEN = /\s+(?:[—–-]{1,2}\s+bring back when\s+(.+?)|\(when\s+(.+?)\))\.?\s*$/i;
const WAITS = /\s+[—–-]{1,2}\s+(?:waits|waiting) on\s+(.+?)\.?\s*$/i;

/**
 * A line within the limit is kept whole. A longer one is cut after the last sentence end (. ! ? or ; before a space) that
 * fits, if that keeps at least 40% of the limit; else at the last space, with an ellipsis. The rest is dropped, never made
 * into a new line.
 */
export function fitLine(raw: string, max: number): { text: string; cut: boolean } {
  const s = raw.trim();
  if (s.length <= max) return { text: s, cut: false };
  let end = -1;
  for (const m of s.slice(0, max + 1).matchAll(/[.!?;](?=\s)/g)) end = m.index! + 1;
  if (end >= max * 0.4) return { text: s.slice(0, end).trim(), cut: true };
  const sp = s.lastIndexOf(' ', max - 1);
  return { text: (s.slice(0, sp > 0 ? sp : max - 1).trimEnd() + '\u2026').slice(0, max), cut: true };
}

/** Now / Next / Later sections of a WORK-STATE.md. Lines in other sections come back as Later lines, so nothing is lost; text above Now is skipped and counted; History, log and similar sections (PAST) are skipped and counted. */
export function parseWorkState(md: string): ParsedWorkState {
  type Sec = 'pre' | 'now' | 'next' | 'later' | 'parked' | 'other' | 'past';
  let sec: Sec = 'pre';
  let other = '';
  const skipped: { section: string; lines: number }[] = [];
  let level = 0; // heading level of the skipped section: deeper headings stay inside it
  const items: Record<'now' | 'next' | 'later' | 'parked' | 'stray' | 'above', string[]> = { now: [], next: [], later: [], parked: [], stray: [], above: [] };
  const last: { at: { into: keyof typeof items; i: number } | null } = { at: null };
  const add = (into: keyof typeof items, t: string) => {
    items[into].push(t.trim());
    last.at = { into, i: items[into].length - 1 };
  };
  for (const raw of md.replace(/\r/g, '').split('\n')) {
    if (!raw.trim()) {
      last.at = null;
      continue;
    }
    const h = raw.match(HEADING);
    const depth = h ? raw.match(/^#+/)![0].length : 0;
    if (sec === 'past' && (!h || depth > level)) {
      if (!h) skipped[skipped.length - 1].lines++;
      continue;
    }
    if (h) {
      const name = h[1].trim().toLowerCase();
      last.at = null;
      if (/parked|parking lot/.test(name)) sec = 'parked';
      else if (PAST.test(name)) {
        sec = 'past';
        level = depth;
        skipped.push({ section: h[1].trim().slice(0, 80), lines: 0 });
      } else if (name === 'now' || name === 'next' || name === 'later') sec = name;
      else if (/^work[ -]state\b/.test(name)) sec = 'pre';
      else {
        sec = 'other';
        other = h[1].trim();
      }
      continue;
    }
    if (/^[>_*\s]*Copy of the Work OS state/i.test(raw)) continue; // the header save_state writes
    const target: keyof typeof items = sec === 'now' ? 'now' : sec === 'next' ? 'next' : sec === 'later' ? 'later' : sec === 'parked' ? 'parked' : sec === 'pre' ? 'above' : 'stray';
    const prefix = sec === 'other' && other ? `[${other}] ` : '';
    const b = raw.match(BULLET);
    if (b && !/^\s{2,}/.test(raw)) add(target, prefix + b[1]);
    else if (last.at && last.at.into === target) items[last.at.into][last.at.i] += ' ' + raw.trim().replace(BULLET, '$1'); // an indented or wrapped line belongs to the item above
    else add(target, prefix + raw.trim());
  }
  let shortened = 0;
  const fit = (text: string, max: number) => {
    const f = fitLine(text, max);
    if (f.cut) shortened++;
    return f.text;
  };
  const lines = (list: string[]) => list.map(x => fit(x, LIMITS.line)).map(x => ({ text: x, ...(WAITS.exec(x) ? { waitsOn: WAITS.exec(x)![1].slice(0, 200) } : {}) }));
  const parked = items.parked.map(x => fit(x, LIMITS.line)).map(x => {
    const m = WHEN.exec(x);
    return m ? { text: x.slice(0, m.index).trim() || x, when: (m[1] ?? m[2]).slice(0, LIMITS.when) } : { text: x };
  });
  if (items.above.length) skipped.push({ section: 'Text above Now', lines: items.above.length });
  // What does not fit stays whole: Next lines past the cap and stray lines go to Later. A cut line's rest is dropped, never a new line.
  const nextAll = lines(items.next);
  return {
    now: fit(items.now.join(' '), LIMITS.now),
    next: nextAll.slice(0, LIMITS.next),
    later: [...nextAll.slice(LIMITS.next), ...lines(items.later), ...lines(items.stray)].slice(0, LIMITS.later),
    parked: parked.slice(0, IMPORT_PARKED_MAX),
    skipped,
    shortened,
  };
}

export async function importState(s: Scope, projectKey: string, markdown: string, o: { actor: Actor }): Promise<{ state: StateDoc; project: ProjectDoc; imported: { now: boolean; next: number; later: number; parked: number }; skipped: ParsedWorkState['skipped']; shortened: number }> {
  if (!markdown.trim()) throw new InputError('markdown is empty');
  if (markdown.length > 200_000) throw new InputError('markdown is over 200,000 characters');
  void o;
  return inTransaction(async () => {
    const c = await scoped(s);
    const project = await resolveProject(c, s, projectKey, { create: false });
    if (!project) throw new NotFoundError(`Project "${projectKey.trim().slice(0, 120)}" not found`);
    const existing = await c.states.findOne({ _id: project._id }, { projection: { version: 1 } });
    if (existing) throw new InputError(`${project.name} already has a State (version ${existing.version}). import_state is for a project with none; use save_state to change it.`);
    const p = parseWorkState(markdown);
    const now = new Date();
    const by = s.userId;
    const line = (l: { text: string; waitsOn?: string }): StateLine => ({ id: lid(), text: l.text, ...(l.waitsOn ? { waitsOn: l.waitsOn } : {}), by, at: now });
    const parkedLine = (l: { text: string; when?: string }): StateLine => ({ id: lid(), text: l.text, ...(l.when ? { when: l.when } : {}), by, at: now });
    const doc: StateDoc = {
      _id: project._id,
      orgId: s.orgId,
      ...placeIn(project, s.userId),
      projectId: project._id,
      now: p.now ? { text: p.now, by, at: now } : null,
      next: p.next.map(line),
      later: p.later.map(line),
      parkedCount: p.parked.length,
      decisionsCount: 0,
      where: {},
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    await c.states.insertOne(doc);
    const placement = { ownerId: doc.ownerId, visibility: doc.visibility, ...(doc.sharedWith ? { sharedWith: doc.sharedWith } : {}) };
    if (p.parked.length) await c.stateParked.insertMany(p.parked.map((l, i) => ({ ...parkedLine(l), _id: rowId(), projectId: project._id, parkedAt: new Date(now.getTime() + i), ...placement })) as never);
    return { state: doc, project, imported: { now: !!p.now, next: doc.next.length, later: doc.later.length, parked: p.parked.length }, skipped: p.skipped, shortened: p.shortened };
  });
}

// ── Reading it out ──────────────────────────────────────────────────────────

/** Who wrote a line, for output: `writtenBy` only when it is not the reader. */
export type Names = Record<string, string>;
const label = (names: Names, reader: string, by: string): string | undefined => (by === reader ? undefined : names[by] || 'a former member');

export type ParkedOut = { id: string; text: string; at: string; when?: string; ref?: number; writtenBy?: string };
export type DecisionOut = { id: string; at: string; by: string; via: string; text: string; message?: string; word?: string; writtenBy?: string };

export type StateOut = {
  version: number;
  /** holder: label of the session that holds Now; holderState: its state word (working, idle, ...); holderGone: true when the hold is not in force (its session is gone: Now is free to take). The last two are set by the one join, roster.withLaneMarks, from lib/session/holdings.ts. */
  now: { text: string; holder?: string; holderState?: string; holderGone?: boolean; at: string; writtenBy?: string } | null;
  /** holder: label of the session that holds the line (set by the page); left: where a released line stood, as one line of text. */
  next: { id: string; text: string; /** The day the line was last written, YYYY-MM-DD. */ at?: string; ref?: number; waitsOn?: string; holder?: string; left?: string; writtenBy?: string }[];
  later: { id: string; text: string; at?: string; waitsOn?: string; holder?: string; left?: string; writtenBy?: string }[];
  /** Parked lines, newest first: only when asked for (the project page); agents get `parkedTotal` and read the lines with list_parked. */
  parked?: ParkedOut[];
  parkedTotal: number;
  /** The page only: the cursor for the next older Parked lines, when there are more than `parked` holds. */
  parkedNext?: string;
  /** The latest 10 live decisions for agents (all of them for the project page); `decisionsTotal` is how many there are (list_decisions reads the rest). */
  decisions: DecisionOut[];
  decisionsTotal: number;
  /** The page only: the cursor for the next older decisions, when there are more than `decisions` holds. */
  decisionsNext?: string;
  /** The page only: the newest archived decisions (hidden from agents and the copy) and how many there are. */
  archivedDecisions?: { id: string; at: string; by: string; text: string; archivedAt: string; archivedBy?: string }[];
  /** The page only: the cursor for older archived decisions (moreArchivedDecisions). */
  archivedDecisionsNext?: string;
  archivedDecisionsTotal?: number;
  where: Record<string, { branch?: string; head?: string; dirty?: boolean; worktrees?: string[]; at: string; writtenBy?: string }>;
  updatedAt: string;
};

/** An unheld line's `left`: who left it, on which branch, and the last log, as one line (labels only). */
const leftOut = (l: StateLine): { left?: string } => {
  if (!l.left || l.hold) return {};
  const parts = [`left by ${l.left.label}`, l.left.branch, l.left.log ? `last: ${l.left.log}` : l.left.head].filter(Boolean);
  return { left: parts.join(' · ') };
};

// A paging cursor: opaque text naming the project and the last row read (its sort time and id). One from another project is refused.
function cursorOf(projectId: string, at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ p: projectId, t: at.getTime(), i: id })).toString('base64url');
}
function readCursor(projectId: string, raw: string | undefined): { t: Date; i: string } | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as { p?: unknown; t?: unknown; i?: unknown };
    if (c.p === projectId && typeof c.t === 'number' && Number.isFinite(c.t) && typeof c.i === 'string') return { t: new Date(c.t), i: c.i };
  } catch {
    /* falls through */
  }
  throw new InputError('That cursor (before) is not from this project’s list: use the next value from the last answer.');
}

/**
 * The rows a State answer shows: the latest live decisions (oldest first; `'all'` is the project page's 50 with cursors) and the
 * newest Parked lines, read with indexed queries through the caller's door. A State that is not moved yet answers from its arrays.
 */
export async function stateLists(s: Scope, projectId: string, o: { decisions: number | 'page'; parked?: number; archived?: number }): Promise<StateLists> {
  const c = await scoped(s);
  const page = o.decisions === 'page';
  const dn = page ? PAGE_ROWS : (o.decisions as number);
  // The page reads one row more than it shows: that row's existence, not the stored counts, decides whether "Show more" is there.
  const extra = page ? 1 : 0;
  const [decs, parked, archived] = await Promise.all([
    c.stateDecisions.find({ projectId, archivedAt: null } as never).sort({ at: -1, id: -1 }).limit(dn + extra).toArray(),
    o.parked ? c.stateParked.find({ projectId } as never).sort({ parkedAt: -1, id: -1 }).limit(o.parked + extra).toArray() : Promise.resolve(undefined),
    o.archived ? c.stateDecisions.find({ projectId, archivedAt: { $ne: null } } as never).sort({ archivedAt: -1, id: -1 }).limit(o.archived + extra).toArray() : Promise.resolve(undefined),
  ]);
  const archivedTotal = o.archived ? await c.stateDecisions.countDocuments({ projectId, archivedAt: { $ne: null } } as never) : 0;
  const decsMore = decs.length > dn;
  const parkedMore = !!parked && parked.length > (o.parked ?? 0);
  const archivedMore = !!archived && archived.length > (o.archived ?? 0);
  const decShown = (decs as StateDecisionDoc[]).slice(0, dn);
  return {
    decisionsList: decShown.reverse(),
    ...(parked ? { parkedList: (parked as StateParkedDoc[]).slice(0, o.parked) } : {}),
    ...(page ? { page, ...(decsMore ? { decisionsMore: true } : {}), ...(parkedMore ? { parkedMore: true } : {}) } : {}),
    ...(archived ? { archivedList: (archived as StateDecisionDoc[]).slice(0, o.archived), archivedTotal, ...(archivedMore ? { archivedNext: cursorOf(projectId, archived[o.archived! - 1].archivedAt as Date, archived[o.archived! - 1].id) } : {}) } : {}),
  };
}
/** The rows the State card shows before "Show more". */
export const PAGE_ROWS = 50;

/** The State as an agent reads it: the latest 10 live decisions and the counts. */
export async function stateOutAgent(s: Scope, d: StateDoc, reader: string, names: Names): Promise<StateOut> {
  return stateOut(d, reader, names, await stateLists(s, d.projectId, { decisions: AGENT_DECISIONS }));
}
/** The State as the project page reads it: the newest 50 Parked lines and decisions, cursors for more, and the archived decisions. */
export async function stateOutPage(s: Scope, d: StateDoc, reader: string, names: Names): Promise<StateOut> {
  return stateOut(d, reader, names, await stateLists(s, d.projectId, { decisions: 'page', parked: PAGE_ROWS, archived: 20 }));
}

/** The State as plain data (dates as ISO strings), lines by anyone but the reader labelled `writtenBy`. */
export const AGENT_DECISIONS = 10;
/** What `stateLists` read: the rows a State answer shows (the State document holds only their counts). */
export type StateLists = {
  /** The newest live decisions, oldest first. */
  decisionsList: StateDecisionDoc[];
  /** The newest Parked lines, newest first; absent when the answer carries none. */
  parkedList?: StateParkedDoc[];
  /** The page: also the cursors for "Show more" and the archived decisions. */
  page?: boolean;
  archivedList?: StateDecisionDoc[];
  archivedTotal?: number;
  /** The page read a row past what it shows: there is more of each. */
  decisionsMore?: boolean;
  parkedMore?: boolean;
  archivedNext?: string;
};

const parkedRow = (l: StateLine | StateParkedDoc, w: (by: string) => { writtenBy?: string }): ParkedOut => ({ id: l.id, text: l.text, at: l.at.toISOString().slice(0, 10), ...(l.when ? { when: l.when } : {}), ...(l.ref ? { ref: l.ref } : {}), ...w(l.by) });

export function stateOut(d: StateDoc, reader: string, names: Names, lists?: StateLists): StateOut {
  // A State not moved yet (no counts) still answers from its legacy arrays.
  const legacyLive = (d.decisions ?? []).filter(x => !x.archivedAt);
  // A State still holding its arrays (not moved: counts missing, or a move that was refused) answers from them.
  const unmoved = !!(d.parked || d.decisions);
  const shownDecisions = unmoved ? legacyLive.slice(-(lists?.page ? PAGE_ROWS : AGENT_DECISIONS)) : (lists?.decisionsList ?? []);
  const parkedShown = unmoved ? (lists?.parkedList ? [...(d.parked ?? [])].reverse().slice(0, PAGE_ROWS).map(l => ({ ...l, parkedAt: l.at })) : undefined) : lists?.parkedList;
  const parkedTotal = d.parkedCount ?? d.parked?.length ?? 0;
  const decisionsTotal = d.decisionsCount ?? legacyLive.length;
  const w = (by: string) => {
    const l = label(names, reader, by);
    return l ? { writtenBy: l } : {};
  };
  return {
    version: d.version,
    // holder: the label of the session that holds Now (never its id); a legacy free-text holder is shown until a save replaces it.
    now: d.now ? { text: d.now.text, ...(d.now.hold?.label || d.now.holder ? { holder: d.now.hold?.label || d.now.holder } : {}), at: d.now.at.toISOString(), ...w(d.now.by) } : null,
    next: d.next.map(l => ({ id: l.id, text: l.text, at: l.at.toISOString().slice(0, 10), ...(l.ref ? { ref: l.ref } : {}), ...(l.waitsOn ? { waitsOn: l.waitsOn } : {}), ...leftOut(l), ...w(l.by) })),
    later: d.later.map(l => ({ id: l.id, text: l.text, at: l.at.toISOString().slice(0, 10), ...(l.waitsOn ? { waitsOn: l.waitsOn } : {}), ...leftOut(l), ...w(l.by) })),
    ...(parkedShown ? { parked: parkedShown.map(l => parkedRow(l, w)), ...(lists?.parkedMore && parkedShown.length ? { parkedNext: cursorOf(d.projectId, parkedShown[parkedShown.length - 1].parkedAt, parkedShown[parkedShown.length - 1].id) } : {}) } : {}),
    parkedTotal,
    decisionsTotal,
    decisions: shownDecisions.map(x => ({ id: x.id, at: x.at.toISOString(), by: names[x.by] || 'a former member', via: x.via, text: x.text, ...(x.msg ? { message: x.msg } : {}), ...(x.word ? { word: x.word } : {}), ...w(x.author ?? x.by) })),
    ...(lists?.decisionsMore && shownDecisions.length ? { decisionsNext: cursorOf(d.projectId, shownDecisions[0].at, shownDecisions[0].id) } : {}),
    ...(lists?.archivedList ? { archivedDecisions: lists.archivedList.map(x => ({ id: x.id, at: x.at.toISOString(), by: names[x.by] || 'a former member', text: x.text, archivedAt: x.archivedAt!.toISOString(), ...(x.archivedBy ? { archivedBy: names[x.archivedBy] || 'a former member' } : {}) })), ...(lists.archivedNext ? { archivedDecisionsNext: lists.archivedNext } : {}), archivedDecisionsTotal: lists.archivedTotal ?? lists.archivedList.length } : {}),
    where: Object.fromEntries(Object.entries(d.where ?? {}).map(([m, v]) => [m, { ...(v.branch ? { branch: v.branch } : {}), ...(v.head ? { head: v.head } : {}), ...(v.dirty !== undefined ? { dirty: v.dirty } : {}), ...(v.worktrees?.length ? { worktrees: v.worktrees } : {}), at: v.at.toISOString(), ...w(v.by) }])),
    updatedAt: d.updatedAt.toISOString(),
  };
}

/**
 * get_state with compact: true: the State as short text, one line each (`id · date · waits on · text`; a line someone else wrote
 * ends with `(by name)`, a Next line's task as `#12` in front). Lanes, the copy, held and left marks and all but the last 10
 * decisions are left out; Where stays. About a quarter of the full answer for a State with long Later and Decisions lists.
 */
export type StateCompact = { version: number; now: string | null; next: string[]; later: string[]; parked?: string; decisionsTotal: number; decisions: string[]; where: StateOut['where']; updatedAt: string };
export const COMPACT_DECISIONS = 10;
export function stateCompact(o: StateOut): StateCompact {
  const by = (w?: string) => (w ? ` (by ${w})` : '');
  const line = (l: { id: string; text: string; at?: string; ref?: number; waitsOn?: string; writtenBy?: string }) =>
    [l.id, l.at ?? '', l.waitsOn ?? '', `${l.ref && !l.text.includes(`#${l.ref}`) ? `#${l.ref} ` : ''}${l.text}${by(l.writtenBy)}`].join(' · ');
  return {
    version: o.version,
    now: o.now ? `${o.now.text}${o.now.holderGone ? ` (holder ${o.now.holder ?? 'a session'} is gone; Now is free to take)` : o.now.holder ? ` (held by ${o.now.holder})` : ''}${by(o.now.writtenBy)}` : null,
    next: o.next.map(line),
    later: o.later.map(line),
    ...(o.parkedTotal > 0 ? { parked: `${o.parkedTotal} lines: list_parked` } : {}),
    decisionsTotal: o.decisionsTotal,
    decisions: o.decisions.slice(-COMPACT_DECISIONS).map(d => `${d.id} · ${d.at.slice(0, 10)} · ${d.text}${by(d.writtenBy)}`),
    where: o.where,
    updatedAt: o.updatedAt,
  };
}

/**
 * One page of a project's Parked lines, newest first. `query` is a case-insensitive piece of the text or of the "bring back when"
 * (taken literally, run in the database); `before` is the `next` of the last page. `total` counts all the project's lines.
 */
async function parkedPage(s: Scope, projectId: string, o: { query?: string; limit?: number; before?: string }): Promise<{ total: number; rows: StateParkedDoc[]; next?: string }> {
  const c = await scoped(s);
  const limit = Math.min(Math.max(o.limit ?? 100, 1), 500);
  const q = o.query?.trim();
  const cur = readCursor(projectId, o.before);
  const filter = {
    projectId,
    ...(q ? { $or: [{ text: { $regex: escRe(q), $options: 'i' } }, { when: { $regex: escRe(q), $options: 'i' } }] } : {}),
    ...(cur ? { $and: [{ $or: [{ parkedAt: { $lt: cur.t } }, { parkedAt: cur.t, id: { $lt: cur.i } }] }] } : {}),
  };
  const [rows, total] = await Promise.all([c.stateParked.find(filter as never).sort({ parkedAt: -1, id: -1 }).limit(limit + 1).toArray(), c.stateParked.countDocuments({ projectId } as never)]);
  const page = rows.slice(0, limit) as StateParkedDoc[];
  return { total, rows: page, ...(rows.length > limit ? { next: cursorOf(projectId, page[page.length - 1].parkedAt, page[page.length - 1].id) } : {}) };
}

/** list_parked: the project's Parked lines, newest first, a page at a time (`next` is the `before` of the following page). */
export async function listParked(s: Scope, key: string, o: { query?: string; limit?: number; before?: string } = {}): Promise<{ project: string; total: number; parked: { id: string; date: string; when?: string; text: string; writtenBy?: string }[]; next?: string }> {
  const { project } = await getState(s, key);
  const names = await memberNames(s.orgId);
  const r = await parkedPage(s, project._id, o);
  return { project: project.name, total: r.total, parked: r.rows.map(l => ({ id: l.id, date: l.at.toISOString().slice(0, 10), ...(l.when ? { when: l.when } : {}), text: l.text, ...w2(names, s.userId, l.by) })), ...(r.next ? { next: r.next } : {}) };
}

/** One page of a project's live decisions, newest first. */
async function decisionsPage(s: Scope, projectId: string, o: { since?: Date; query?: string; limit?: number; before?: string }): Promise<{ total: number; rows: StateDecisionDoc[]; next?: string }> {
  const c = await scoped(s);
  const limit = Math.min(Math.max(o.limit ?? 50, 1), 500);
  const q = o.query?.trim();
  const cur = readCursor(projectId, o.before);
  const filter = {
    projectId,
    archivedAt: null,
    ...(o.since ? { at: { $gte: o.since } } : {}),
    ...(q ? { text: { $regex: escRe(q), $options: 'i' } } : {}),
    ...(cur ? { $and: [{ $or: [{ at: { $lt: cur.t } }, { at: cur.t, id: { $lt: cur.i } }] }] } : {}),
  };
  const [rows, total] = await Promise.all([c.stateDecisions.find(filter as never).sort({ at: -1, id: -1 }).limit(limit + 1).toArray(), c.stateDecisions.countDocuments({ projectId, archivedAt: null } as never)]);
  const page = rows.slice(0, limit) as StateDecisionDoc[];
  return { total, rows: page, ...(rows.length > limit ? { next: cursorOf(projectId, page[page.length - 1].at, page[page.length - 1].id) } : {}) };
}

/** list_decisions: the project's live decisions, newest first, a page at a time (the State carries only the latest 10). */
export async function listDecisions(s: Scope, key: string, o: { since?: Date; query?: string; limit?: number; before?: string } = {}): Promise<{ project: string; total: number; decisions: { id: string; date: string; text: string; by: string; via: string; writtenBy?: string }[]; next?: string }> {
  const { project } = await getState(s, key);
  const names = await memberNames(s.orgId);
  const r = await decisionsPage(s, project._id, o);
  return { project: project.name, total: r.total, decisions: r.rows.map(x => ({ id: x.id, date: x.at.toISOString().slice(0, 10), text: x.text, by: names[x.by] || 'a former member', via: x.via, ...w2(names, s.userId, x.author ?? x.by) })), ...(r.next ? { next: r.next } : {}) };
}

/** The State card's "Show more": the next page of Parked lines, as the card draws them. */
export async function moreParked(s: Scope, projectId: string, before: string): Promise<{ parked: ParkedOut[]; next?: string }> {
  projectId = (await getState(s, projectId)).project._id; // not found for a project the caller cannot read
  const names = await memberNames(s.orgId);
  const r = await parkedPage(s, projectId, { before, limit: PAGE_ROWS });
  const w = (by: string) => w2(names, s.userId, by);
  return { parked: r.rows.map(l => parkedRow(l, w)), ...(r.next ? { next: r.next } : {}) };
}

/** The State card's "Show more" under Archived: the next older archived decisions. */
export async function moreArchivedDecisions(s: Scope, projectId: string, before: string): Promise<{ archived: NonNullable<StateOut['archivedDecisions']>; next?: string }> {
  projectId = (await getState(s, projectId)).project._id; // not found for a project the caller cannot read
  const c = await scoped(s);
  const names = await memberNames(s.orgId);
  const cur = readCursor(projectId, before);
  const filter = { projectId, archivedAt: { $ne: null }, ...(cur ? { $or: [{ archivedAt: { $lt: cur.t } }, { archivedAt: cur.t, id: { $lt: cur.i } }] } : {}) };
  const rows = (await c.stateDecisions.find(filter as never).sort({ archivedAt: -1, id: -1 }).limit(PAGE_ROWS + 1).toArray()) as StateDecisionDoc[];
  const page = rows.slice(0, PAGE_ROWS);
  return {
    archived: page.map(x => ({ id: x.id, at: x.at.toISOString(), by: names[x.by] || 'a former member', text: x.text, archivedAt: x.archivedAt!.toISOString(), ...(x.archivedBy ? { archivedBy: names[x.archivedBy] || 'a former member' } : {}) })),
    ...(rows.length > PAGE_ROWS ? { next: cursorOf(projectId, page[page.length - 1].archivedAt as Date, page[page.length - 1].id) } : {}),
  };
}

/** The State card's "Show more": the next page of decisions (newest first), as the card draws them. */
export async function moreDecisions(s: Scope, projectId: string, before: string): Promise<{ decisions: DecisionOut[]; next?: string }> {
  projectId = (await getState(s, projectId)).project._id; // not found for a project the caller cannot read
  const names = await memberNames(s.orgId);
  const r = await decisionsPage(s, projectId, { before, limit: PAGE_ROWS });
  return { decisions: r.rows.map(x => ({ id: x.id, at: x.at.toISOString(), by: names[x.by] || 'a former member', via: x.via, text: x.text, ...(x.msg ? { message: x.msg } : {}), ...(x.word ? { word: x.word } : {}), ...w2(names, s.userId, x.author ?? x.by) })), ...(r.next ? { next: r.next } : {}) };
}
const w2 = (names: Names, reader: string, by: string) => {
  const l = label(names, reader, by);
  return l ? { writtenBy: l } : {};
};

/** An archived line as the State card shows it (the page only: the MCP State and the brief never carry archived lines). */
export type ArchivedOut = { id: string; text: string; from: 'Next' | 'Later' | 'Parked'; waitsOn?: string; archivedAt: string; archivedBy: string; why?: string };

/** The newest 50 archived lines, newest first, with who archived them as a name. */
export function archivedOut(d: StateDoc, names: Names): ArchivedOut[] {
  return [...(d.archived ?? [])]
    .reverse()
    .slice(0, 50)
    .map(a => ({ id: a.id, text: a.text, from: a.from, ...(a.waitsOn ? { waitsOn: a.waitsOn } : {}), archivedAt: a.archivedAt.toISOString(), archivedBy: names[a.archivedBy] || 'a former member', ...(a.why ? { why: a.why } : {}) }));
}


/** One line of the copy: the file shows prefix + text + suffix; only text is the line's own words. */
export type CopyLine = { section: 'Now' | 'Next' | 'Later'; id?: string; line: string; prefix: string; text: string; suffix: string };

const waitSuffix = (l: StateLine) => (l.waitsOn && !l.text.toLowerCase().includes(l.waitsOn.toLowerCase()) ? ` \u2014 waits on ${l.waitsOn}` : '');

/** The Now, Next and Later lines of the copy, as the file shows them (no placeholder rows). */
export function copyLines(d: StateDoc): CopyLine[] {
  const out: CopyLine[] = [];
  const row = (section: CopyLine['section'], prefix: string, text: string, suffix: string, id?: string) => out.push({ section, ...(id ? { id } : {}), line: prefix + text + suffix, prefix, text, suffix });
  // No holder in the copy (Lanes): it would commit a new copy whenever the hold moves.
  if (d.now) row('Now', '- ', d.now.text, '');
  d.next.forEach((l, i) => row('Next', `${i + 1}. `, l.text, `${l.ref ? ` (#${l.ref})` : ''}${waitSuffix(l)}`, l.id));
  for (const l of d.later) row('Later', '- ', l.text, waitSuffix(l), l.id);
  return out;
}

/**
 * WORK-STATE.md as the repo copy of the State, headed with the version it came from. The same text for every reader (no
 * "(by X)"), so two PCs never commit different copies, and no Where (it changes with every session's head). Decisions are
 * listed only when `decisions` is true: leave them out for a public repo (lib/data/repo-visibility.ts).
 */
export function stateMarkdown(d: StateDoc, o: { projectName: string; url: string; names: Names; decisions?: boolean; /** The latest live decisions, oldest first (the copy lists the last 30). */ decisionsList?: { at: Date; text: string; by: string; via: string }[]; /** The project's Parked count (the State's own when left out). */ parkedCount?: number; /** Ignored: kept so older callers still compile. */ reader?: string }): string {
  const rows = copyLines(d);
  const out: string[] = [`Copy of the Work OS state, version ${d.version}. WORK-STATE.md is a copy of the State, written by the Work OS hook; never edit it. Change the State in Work OS (${o.url}).`, '', `# Work state: ${o.projectName}`, '', '## Now'];
  const now = rows.find(r => r.section === 'Now');
  out.push(now ? now.line : '- (nothing set)');
  out.push('', '## Next');
  const next = rows.filter(r => r.section === 'Next');
  if (next.length) for (const r of next) out.push(r.line);
  else out.push('- (empty)');
  out.push('', '## Later');
  const later = rows.filter(r => r.section === 'Later');
  if (later.length) for (const r of later) out.push(r.line);
  else out.push('- (empty)');
  const parkedN = o.parkedCount ?? d.parkedCount ?? d.parked?.length ?? 0;
  if (parkedN > 0) out.push('', '## Parked', `- ${parkedN} lines in Work OS: list_parked, or the project page.`);
  const live = o.decisions ? o.decisionsList ?? (d.decisions ?? []).filter(x => !x.archivedAt) : [];
  if (live.length) {
    out.push('', '## Decisions');
    for (const x of live.slice(-30)) out.push(`- ${x.at.toISOString().slice(0, 10)}: ${x.text} (${o.names[x.by] || 'a former member'}, ${x.via})`);
  }
  return out.join('\n') + '\n';
}

/** The copy of a project's State for a reader: the same text for everyone, Decisions only for a repo known to be private. */
export async function stateCopy(s: Scope, project: ProjectDoc, d: StateDoc, baseUrl: string): Promise<string> {
  const [names, decisions] = await Promise.all([memberNames(s.orgId), decisionsInCopy(s, project)]);
  const decisionsList = decisions ? (await stateLists(s, project._id, { decisions: 30 })).decisionsList : undefined;
  return stateMarkdown(d, { projectName: project.name, url: `${baseUrl}/projects/${project._id}`, names, decisions, ...(decisionsList ? { decisionsList } : {}) });
}

/**
 * An Edit of one line of WORK-STATE.md, applied to the State. `oldText` and `newText` are one line each (an Edit of
 * several lines, the header, Decisions, or the number, task and waits-on marks is refused). `oldText` is text inside exactly
 * one Now, Next or Later line as the file shows it; an empty result removes the line (a Next line counts as done, so its
 * task finishes). It goes through saveState as an edit_line, so every rule of that op holds.
 */
export async function editCopyLine(s: Scope, projectKey: string, oldText: string, newText: string, o: { actor: Actor; via: Via }): Promise<SaveResult> {
  const one = (v: string) => v.replace(/\r\n?/g, '\n').replace(/^\n+|\n+$/g, '');
  const from = one(oldText);
  const to = one(newText);
  if (!from.trim()) throw new InputError('The Edit has no old text.');
  if (from.includes('\n') || to.includes('\n')) throw new InputError('Change one line at a time: an Edit of several lines of the WORK-STATE.md copy is not applied. Use save_state in Work OS (add_next, add_later, edit_line, done_next).');
  const { project, state } = await getState(s, projectKey);
  if (!state) throw new InputError('The project has no State yet.');
  const hits = copyLines(state).filter(r => r.line.includes(from));
  if (hits.length !== 1) {
    if (!hits.length) throw new InputError("No Now, Next or Later line holds that text. The copy's header and Decisions are not edited here; add a decision with save_state (add_decision), and add lines with add_next or add_later.");
    throw new InputError(`That text is in ${hits.length} lines (${hits.slice(0, 4).map(h => `"${h.line.length > 60 ? h.line.slice(0, 57) + '...' : h.line}"`).join(', ')}): use more of the line.`);
  }
  const hit = hits[0];
  if (hit.line.split(from).length > 2) throw new InputError('That text is in the line more than once: use more of the line.');
  const edited = hit.line.replace(from, () => to);
  let middle: string;
  if (!edited.trim() || edited.trim() === hit.prefix.trim()) middle = '';
  else if (edited.startsWith(hit.prefix) && edited.endsWith(hit.suffix) && edited.length >= hit.prefix.length + hit.suffix.length) middle = edited.slice(hit.prefix.length, edited.length - hit.suffix.length).trim();
  else throw new InputError('Change only the words of the line. The number, the task (#12) and the waits-on change with save_state.');
  // The version the line was found in: an edit of Now needs it (a newer State is a conflict, as for set_now); line edits ignore it.
  return saveState(s, project._id, [{ op: 'edit_line', find: hit.text, new: middle, ...(hit.id ? { id: hit.id } : {}) }], { actor: o.actor, via: o.via, baseVersion: state.version });
}
