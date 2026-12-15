import 'server-only';
import type { PresenceDoc, PresenceState, ProjectDoc } from '../db';
import { createHash, createHmac } from 'node:crypto';
import { authSecret } from '../auth';
import { eventState, type EventKind, type EventName } from './presence-state';
import { state as sessionStates, type SessionState } from '../session/state';
import { scoped, type Scope } from '../scope';
import { placeIn } from './projects';
import { liveDevices, pickDevice } from './machine-names';
import { keyShaped } from '../fact-headers';

// Sessions working on a project (docs/archive/step-1.md section 5). A row per session, stamped with the project's placement
// (so the door shows it to the project's readers only, and the placement cascade moves it with the project) and kept
// out of the push-hint topics (lib/scope.ts TOPICS): a heartbeat refreshes nobody's page.
//
// Key of a row: the session id when the call carries one (the `session` argument or X-Work-OS-Session), else the key id
// (an OAuth client id is per client per person) plus the project. The person's id is part of the row id, so nobody can
// take over another person's row by sending their session id.

export const PRESENT_MIN = 30;
const REFRESH_MS = 60_000;

export type Ident = { userId: string; agent: string; keyId?: string; keyName?: string; codeClient?: boolean; session?: string; /** In memory only: the verified caller is a dispatched run's own key (lib/mcp/server.ts identOf); presentRow then keeps that run's session rows. */ dispatched?: boolean };

/** Claude Code's own OAuth client (lib/session/code-client.ts isClaudeCodeClient; other OAuth apps are agent 'claude-code' too but keep their key row). Its calls are never one connector row per key: lib/session/resolve.ts finds the hook session, else it has no row. A claude.ai chat (agent 'claude') is its connector's session. */
export const isOauthCode = (i: Pick<Ident, 'agent' | 'keyId' | 'codeClient'>) => !!i.codeClient && !!i.keyId?.startsWith('oauth_') && i.agent === 'claude-code';

/** The key of a session in messages (src, seenBy, toSids): the person's id and the session id, else the key id. The person's id always comes from the verified caller. */
export const sessionKey = (i: Ident) => `${i.userId}:${i.session ?? i.keyId ?? i.agent}`;
/** The same key, from a presence row. */
export const rowKey = (r: Pick<PresenceDoc, 'userId' | 'key'>) => `${r.userId}:${r.key}`;

/**
 * The current rows of a list of presence rows: per session key (rowKey) the open ones (no endedAt); a key with no open row keeps only its
 * newest. The one answer to "the session's current row(s)": a session that was placed (an unfiled row ended, a project row opened) is
 * on its open row, never on the ended one. Input order is kept.
 */
export function currentRows<T extends Pick<PresenceDoc, 'userId' | 'key' | 'endedAt' | 'lastSeen'>>(rows: T[]): T[] {
  const open = new Set<string>();
  for (const r of rows) if (!r.endedAt) open.add(rowKey(r));
  const newest = new Map<string, T>();
  for (const r of rows) {
    const k = rowKey(r);
    if (open.has(k)) continue;
    const n = newest.get(k);
    if (!n || r.lastSeen.getTime() > n.lastSeen.getTime()) newest.set(k, r);
  }
  return rows.filter(r => (open.has(rowKey(r)) ? !r.endedAt : newest.get(rowKey(r)) === r));
}

/**
 * The person's presence rows of one session record: the rows keyed by the record id, and the rows of any of its Claude Code session ids
 * (a /clear gives the record a new id, and an older start may have written a row under either), newest first, at most 50. `open` leaves
 * the ended rows out. The one query for "the rows of a record" (the dispatcher's sessionStateOf and closeLeftBehind call it).
 */
export async function rowsOfRecord(s: Scope, rec: { _id: string; ccSessions?: string[] }, o: { open?: boolean } = {}): Promise<PresenceDoc[]> {
  const ccs = rec.ccSessions ?? [];
  return (await scoped(s)).presence.find({ userId: s.userId, ...(o.open ? { endedAt: { $exists: false } } : {}), $or: [{ session: rec._id }, ...(ccs.length ? [{ ccSession: { $in: ccs } }] : [])] }).sort({ lastSeen: -1 }).limit(50).toArray();
}

/**
 * Which presence rows a to_session names: an exact session id (only among the caller's own rows), else an exact label
 * (case-insensitive, trimmed), else an exact client name. Never a substring. Several matches all count.
 */
export function matchSessions(allRows: PresenceDoc[], to: string, userId?: string): PresenceDoc[] {
  // Only the sender's own sessions are named by a label or id: a label with no live row of the sender's waits on the sender's own key.
  const rows = userId ? allRows.filter(r => r.userId === userId) : allRows;
  const raw = to.trim();
  const q = raw.toLowerCase();
  if (!q) return [];
  const byId = rows.filter(r => r.session === raw);
  if (byId.length) return byId;
  // The sender's own sessions come first: another person's rows match only when the sender has none that match.
  const pick = (hit: (r: PresenceDoc) => boolean) => {
    const all = rows.filter(hit);
    const own = userId ? all.filter(r => r.userId === userId) : [];
    return own.length ? own : all;
  };
  const byLabel = pick(r => (r.label ?? '').trim().toLowerCase() === q);
  if (byLabel.length) return byLabel;
  return pick(r => (r.ai ?? '').trim().toLowerCase() === q);
}

/**
 * A session's short address ("s-k3f9q"): one per session key (the same on every project it is on), short enough to type, derived one way
 * (HMAC with the server secret) so it never shows the session id. list_sessions shows it for every session the reader can see; send_message
 * takes it as `to`. Letters and digits that are easy to tell apart.
 */
const ADDR_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';
export function shortAddress(r: Pick<PresenceDoc, 'userId' | 'key'>): string {
  const h = createHmac('sha256', authSecret() || 'wos-addr').update(`wos-addr.v1\n${rowKey(r)}`).digest();
  let out = '';
  for (let i = 0; i < 5; i++) out += ADDR_CHARS[h[i] % ADDR_CHARS.length];
  return `s-${out}`;
}
/** Is this a short address (shortAddress), whatever its case? */
export const addrShaped = (v: string) => /^s-[a-z2-9]{5}$/i.test(v.trim());

/** Does this look like a session id (a UUID, or the 32 hex of a hook session) rather than a label? Such a value is never kept as a label. */
export const idShaped = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v.trim()) || /^[0-9a-f]{32}$/i.test(v.trim());

/** A row that ended with a `movedTo` (its work went to another session, lib/data/pickup.ts) is never the reader: its successor is (a few steps at most). */
async function followMoved(c: Awaited<ReturnType<typeof scoped>>, userId: string, row: PresenceDoc | null): Promise<PresenceDoc | null> {
  for (let n = 0; row && row.endedAt && row.movedTo && n < 4; n++) {
    const next = await c.presence.findOne({ userId, $or: [{ session: row.movedTo }, { key: row.movedTo }] }, { sort: { lastSeen: -1 } });
    if (!next || next._id === row._id) return row;
    row = next;
  }
  return row;
}

/**
 * The presence row of a reading session, for messages: by session id; with no id only a row that start_work made with no
 * id (never a sibling session's row of the same key), with no time limit.
 */
export async function readerRow(s: Scope, i: Ident): Promise<PresenceDoc | null> {
  const c = await scoped(s);
  if (i.session) return followMoved(c, i.userId, currentRows(await c.presence.find({ userId: i.userId, session: i.session }).sort({ lastSeen: -1 }).limit(20).toArray())[0] ?? null);
  if (i.keyId && !isOauthCode(i)) return c.presence.findOne({ userId: i.userId, keyId: i.keyId, session: { $exists: false } }, { sort: { lastSeen: -1 } });
  return null;
}

/**
 * Whether `sid` names one of this person's sessions that is not a dispatched run on `taskId`. A run key (lib/run-keys.ts) acts only
 * as its own sessions: one start_work marked for the task, or none yet (start_work then makes it, marked).
 */
export async function namesOtherSession(s: Scope, sid: string, taskId: string): Promise<boolean> {
  const rows = await (await scoped(s)).presence.find({ userId: s.userId, $or: [{ session: sid }, { key: sid }] }, { projection: { dispatched: 1 } }).limit(20).toArray();
  return rows.some(r => r.dispatched?.taskId !== taskId);
}

/** The row id of a hook session: the person, the session token's id and the project (the shape rowId makes for a session id). */
export const hookRowId = (userId: string, sid: string, projectId: string | null) => `${userId}:s:${sid}:${projectId ?? 'none'}`;
const rowId = (i: Ident, projectId: string | null) => (i.session ? hookRowId(i.userId, i.session, projectId) : `${i.userId}:k:${i.keyId ?? i.agent}:${projectId ?? 'none'}`);

// "No row for this caller" is remembered for a few seconds, so a caller who never calls start_work costs no read per tool call.
const none = new Map<string, number>();
const NONE_MS = 15_000;
const noneKey = (i: Ident) => `${i.userId}|${i.session ?? ''}|${i.keyId ?? ''}`;

/** Registers (or refreshes) the session as present on a project. Called by start_work. */
export type RosterReport = { hook?: number; /** The hook value came from a label ("Claude Code"), not the header: it never lowers a stored protocol. */ hookFromLabel?: boolean; model?: string; account?: string; parent?: string; slot?: string; machineName?: string; branch?: string; tool?: string };
const clip = (v: string | undefined, n: number) => (v ?? '').trim().slice(0, n);

export type LabelSource = NonNullable<PresenceDoc['labelSource']>;
export const TOOLS = ['desktop', 'vscode', 'terminal'] as const;
/** A name for a roster row: one line, no control characters, at most 120 characters. An old hook's plain "Claude Code" is no name. */
export function cleanLabel(v: string | undefined | null): string {
  const t = (v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
  return t === 'Claude Code' ? '' : t;
}
/**
 * The label change a write makes, or null for none (Identity step 4). Order: the session's own name (title) -> start_work's label -> Claude's
 * title (ai) -> the fallback; of the two explicit ones the last written wins; ai only fills where nothing explicit is set (and may replace an earlier
 * ai title or the fallback); the fallback only fills an empty label; a dispatched row keeps its forced label whatever else writes.
 */
export function labelPatch(ex: Pick<PresenceDoc, 'label' | 'labelSource' | 'dispatched'> | null, text: string, source: LabelSource): { label: string; labelSource: LabelSource; labelAt: Date } | null {
  const t = cleanLabel(text);
  if (!t) return null;
  const forced = !!ex?.dispatched;
  if (forced) return source === 'forced' ? { label: t, labelSource: 'forced', labelAt: new Date() } : null;
  // Before Identity step 4 the start hook named every session "Claude Code" with no source: that is a fallback, not a chosen name.
  const was: LabelSource | undefined = ex?.labelSource ?? (ex?.label ? (ex.label === 'Claude Code' ? 'fallback' : 'label') : undefined);
  const explicitWas = was === 'title' || was === 'label' || was === 'forced';
  const ok = source === 'forced' || source === 'title' || source === 'label' || (source === 'ai' && !explicitWas) || (source === 'fallback' && !ex?.label);
  return ok ? { label: t, labelSource: source, labelAt: new Date() } : null;
}

/** The name Work OS holds for a session, for its brief and its prompt answers: the label of its row when it came from the person or the agent (title, label, forced), never Claude's own title or the fallback. */
export function heldName(row: Pick<PresenceDoc, 'label' | 'labelSource'> | null | undefined): { label: string; source: 'title' | 'label' | 'forced' } | null {
  const source = row?.labelSource;
  if (!row?.label || (source !== 'title' && source !== 'label' && source !== 'forced')) return null;
  return { label: row.label, source };
}

/** `fresh`: this call made the row (a new session), not a re-call of one that was there (after compaction, or a later start_work). */
export async function registerPresence(s: Scope, i: Ident, project: ProjectDoc | null, o: { /** Work OS could not tell which hook session this OAuth Claude Code call is (lib/session/resolve.ts): its own row, never Working. */ unlinked?: boolean; machine?: string; label?: string; /** Where `label` comes from (default: start_work's own label). */ labelSource?: LabelSource; /** The hook's report of the transcript's custom-title: a title equal to the one seen before is not applied as the label (the next of `altLabel` is), and it is stored as titleSeen. */ titleReport?: string; /** The hook says the reported title is the one it set itself: never applied. */ titleOurs?: boolean; /** What a start writes when its title report is stale (labelFor: start_work's label, Claude's title, the fallback). */ altLabel?: { label: string; labelSource: LabelSource }; /** Claude Code's own session UUID (the hook's start only). */ ccSession?: string; /** The state this start puts the session in (the hook's start only: on, or working after a compaction). */ activity?: 'on' | 'working'; /** A fresh start (startup, clear, compact, a pick-up), not a resume: the session counts as active from now (presence-state.ts lastActive). */ active?: boolean; /** H15: the task the dispatcher started it for. */ dispatched?: { taskId: string; ref: number } } & RosterReport): Promise<PresenceDoc & { fresh: boolean }> {
  const c = await scoped(s);
  const now = new Date();
  const _id = rowId(i, project?._id ?? null);
  // One machine name per PC (Identity step 3): a row the hook made carries the device itself (machine = device id, machineName = its name).
  // A later start_work from the agent that names the PC any other way (its hostname in another case, a nickname) must not replace that:
  // the plain name is ignored while the row has a device. A call that resolves to a device (same or another) still wins.
  const ex = await c.presence.findOne({ _id }, { projection: { machineName: 1, label: 1, labelSource: 1, dispatched: 1, ccSession: 1, hook: 1, titleSeen: 1 } });
  const keepDevice = !!(o.machine && !o.machineName) && !!ex?.machineName;
  // A title the hook reported before (titleSeen) is not a new /rename: it never replaces what the row holds now.
  const reported = cleanLabel(o.titleReport);
  // A report equal to the row's own label is the title the hook set from it (an echo): it is no /rename and does not make the name the person's (source title).
  const stale = !!reported && o.labelSource === 'title' && (!!o.titleOurs || ex?.titleSeen === reported || ex?.label === reported);
  const text = stale ? o.altLabel?.label : o.label;
  const lp = text ? labelPatch(ex ? { ...ex, dispatched: ex.dispatched ?? o.dispatched } : o.dispatched ? { label: '', dispatched: o.dispatched } : null, text, (stale ? o.altLabel?.labelSource : o.labelSource) ?? (o.dispatched ? 'forced' : 'label')) : null;
  // A hook session's row (it has a Claude Code session id) keeps who it is when a later start_work from the same session reaches the server
  // as another client (Claude Code over OAuth, after the hook made the row): ai, agent and keyId stay the hook's.
  const keepWho = !!ex?.ccSession && !o.ccSession;
  const noKeyId = keepWho || !!o.ccSession || !!o.unlinked; // the one rule for keyId: a hook row (ccSession now or before) or an unlinked row never stores the caller's key
  const tool = (TOOLS as readonly string[]).includes(o.tool ?? '') ? (o.tool as (typeof TOOLS)[number]) : undefined;
  const up = await c.presence.updateOne(
    { _id },
    {
      $set: {
        projectId: project?._id ?? null,
        userId: s.userId,
        key: i.session ?? i.keyId ?? i.agent,
        ...(i.session ? { session: i.session } : {}),
        ...(i.keyId && !noKeyId ? { keyId: i.keyId } : {}),
        // A later start_work without a label keeps the earlier one (label addressing depends on it); which write wins is labelPatch's.
        ...(lp ?? {}),
        ...(reported && ex?.titleSeen !== reported ? { titleSeen: reported } : {}),
        ...(tool ? { tool } : {}),
        ...(keepDevice ? {} : { machine: (o.machine ?? '').slice(0, 40) }),
        ...(keepWho ? {} : { ai: (i.keyName || i.agent).slice(0, 80), agent: i.agent }),
        ...(o.unlinked ? { unlinked: true } : {}),
        // The hook protocol: only when this call says (an old hook's row stays 1 until a new hook starts it again).
        // A label-derived hook (a model's start_work labelled "Claude Code") never lowers a protocol the header gave the row.
        ...(o.hook && !(o.hookFromLabel && (ex?.hook ?? 0) > 1) ? { hook: o.hook } : {}),
        // The roster: only what this call reports (a later start_work without a model keeps the earlier one).
        ...(clip(o.model, 60) ? { model: clip(o.model, 60) } : {}),
        ...(clip(o.account, 80) ? { account: clip(o.account, 80) } : {}),
        ...(clip(o.parent, 64) ? { parent: clip(o.parent, 64) } : {}),
        ...(clip(o.slot, 20) ? { slot: clip(o.slot, 20) } : {}),
        ...(clip(o.branch, 120) ? { branch: clip(o.branch, 120) } : {}),
        ...(o.machine && o.machineName ? { machineName: o.machineName } : {}),
        ...(o.ccSession ? { ccSession: o.ccSession } : {}),
        ...(o.dispatched ? { dispatched: o.dispatched } : {}),
        ...(o.activity ? { activity: { state: o.activity, at: now } } : {}),
        ...(o.active ? { activeAt: now } : {}),
        lastSeen: now,
        // start_work hands over everything there is, so what is "new for you" starts here.
        forYouCursor: now,
        named: [],
        writesSinceSave: 0,
        ...placeIn(project, s.userId),
      },
      $setOnInsert: { createdAt: now, ...(lp ? {} : { label: '' }) },
      // A machine that is no longer one of the person's devices (or a name now reported plain) drops its device name.
      // A start_work after end_work is a session working again.
      $unset: { endedAt: '', movedTo: '', swept: '', ...(o.machine && !o.machineName && !keepDevice ? { machineName: '' } : {}) },
    },
    { upsert: true },
  );
  for (const k of [...none.keys()]) if (k.startsWith(`${i.userId}|`)) none.delete(k);
  return { ...(await c.presence.findOne({ _id }))!, fresh: up.upsertedCount > 0 };
}

/**
 * What the hook reports about a session that changed (POST /api/agent/event identity): its own name (a /rename), Claude's title and the model.
 * Only the token's own row; never creates one. Returns whether anything changed.
 */
export async function setIdentity(s: Scope, r: { sid: string; projectId: string | null }, id: { title?: string; ours?: boolean; aiTitle?: string; model?: string; account?: string }): Promise<boolean> {
  const c = await scoped(s);
  const _id = hookRowId(s.userId, r.sid, r.projectId);
  const ex = await c.presence.findOne({ _id, userId: s.userId }, { projection: { label: 1, labelSource: 1, dispatched: 1, model: 1, account: 1, titleSeen: 1 } });
  if (!ex) return false;
  const set: Record<string, unknown> = {};
  // A title equal to the one reported before is not a new /rename (the transcript may hold a stale one): it is not applied as the label.
  const title = cleanLabel(id.title);
  const newTitle = !!title && !id.ours && title !== ex.titleSeen && title !== ex.label; // a title equal to the row's label is the hook's own echo
  if (title && title !== ex.titleSeen) set.titleSeen = title;
  const lp = (newTitle ? labelPatch(ex, title, 'title') : null) ?? (id.aiTitle ? labelPatch(ex, id.aiTitle, 'ai') : null);
  if (lp && (lp.label !== ex.label || lp.labelSource !== ex.labelSource)) Object.assign(set, lp);
  const model = clip(id.model, 60);
  if (model && /^[A-Za-z0-9._:/-]+$/.test(model) && model !== ex.model) set.model = model;
  // The Claude account label (hooks review M9: it changes when the person logs in to another account mid-session). The same test as
  // the start route's: a label that looks like an email or a key is dropped.
  const account = id.account?.trim();
  if (account && account.length <= 40 && !keyShaped(account) && account !== ex.account) set.account = account;
  if (!Object.keys(set).length) return false;
  await c.presence.updateOne({ _id, userId: s.userId }, { $set: set });
  return true;
}

/** The caller's own presence row on one project (end_work: a session may have rows on several projects), or null. */
export async function rowFor(s: Scope, i: Ident, projectId: string): Promise<PresenceDoc | null> {
  return (await scoped(s)).presence.findOne({ _id: rowId(i, projectId), userId: i.userId });
}

/** The present row of this caller: by session id; with none, the newest row of their key that has no session id (a dispatched run's rows are that run's own), or null. */
export async function presentRow(s: Scope, i: Ident): Promise<PresenceDoc | null> {
  const nk = noneKey(i);
  const seen = none.get(nk);
  if (seen && Date.now() - seen < NONE_MS) return null;
  const c = await scoped(s);
  let row: PresenceDoc | null = null;
  if (i.session) row = currentRows(await c.presence.find({ userId: i.userId, session: i.session }).sort({ lastSeen: -1 }).limit(20).toArray())[0] ?? null;
  // The connector's own row, for a claude.ai chat (it passes no id). Claude Code over OAuth has none: it is its hook session or nothing.
  if (!row && i.keyId && !isOauthCode(i)) row = await c.presence.findOne({ userId: i.userId, keyId: i.keyId, ...(i.dispatched ? {} : { session: { $exists: false } }), lastSeen: { $gt: new Date(Date.now() - PRESENT_MIN * 60_000) } }, { sort: { lastSeen: -1 } });
  if (!row) {
    if (none.size > 2000) none.clear();
    none.set(nk, Date.now());
  }
  return row;
}

/** Heartbeat: at most one write a minute per row. */
export async function touchPresence(s: Scope, row: PresenceDoc): Promise<void> {
  if (row.endedAt && row.movedTo) return; // an ended row whose work moved on is not brought back by a late call from its old id
  const now = Date.now();
  if (now - row.lastSeen.getTime() < REFRESH_MS) return;
  await (await scoped(s)).presence.updateOne({ _id: row._id, lastSeen: { $lt: new Date(now - REFRESH_MS) } }, { $set: { lastSeen: new Date(now) } });
}

/** Claims "what is new" for this session: moves the cursor from the value read to `to`. False if another call of the session took it first. */
export async function claimCursor(s: Scope, row: PresenceDoc, to: Date, named: string[]): Promise<boolean> {
  const r = await (await scoped(s)).presence.updateOne({ _id: row._id, forYouCursor: row.forYouCursor }, { $set: { forYouCursor: to, named: named.slice(-100) } });
  return r.matchedCount > 0;
}

/** Counts a write of the session since its last save_state; returns the new count. */
export async function countWrite(s: Scope, row: PresenceDoc): Promise<number> {
  const r = await (await scoped(s)).presence.findOneAndUpdate({ _id: row._id }, { $inc: { writesSinceSave: 1 } }, { returnDocument: 'after', projection: { writesSinceSave: 1 } });
  return r?.writesSinceSave ?? row.writesSinceSave + 1;
}

export async function resetWrites(s: Scope, row: PresenceDoc): Promise<void> {
  await (await scoped(s)).presence.updateOne({ _id: row._id }, { $set: { writesSinceSave: 0 } });
}

/** Sessions seen in the last PRESENT_MIN minutes on a project, except one row. */
export async function othersPresent(s: Scope, projectId: string, exceptId?: string): Promise<PresenceDoc[]> {
  const c = await scoped(s);
  return c.presence
    .find({ projectId, lastSeen: { $gt: new Date(Date.now() - PRESENT_MIN * 60_000) }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) })
    .sort({ lastSeen: -1 })
    .limit(30)
    .toArray();
}

/**
 * What the caller's machine field means: the id of one of their own computers when the name (or id) matches one (the
 * worker daemon knows it, and the roster then joins the daemon's report to the session), or when it is a hostname that exactly
 * one of their computers has reported (lib/data/machine-names.ts); else the plain name they gave. `ambiguous`: two of their
 * computers have reported that hostname, so it names none of them.
 */
export async function resolveMachine(s: Scope, reported?: string): Promise<{ machine: string; machineName?: string; ambiguous?: true }> {
  const name = (reported ?? '').trim().slice(0, 40);
  if (!name) return { machine: '' };
  const { device, ambiguous } = pickDevice(await liveDevices(s), name, s.userId);
  return device ? { machine: device._id, machineName: device.name } : { machine: name, ...(ambiguous ? { ambiguous } : {}) };
}

/** set_doing: records the task the session is on (or clears it). Null when the caller is not a present session. */
export async function setDoing(s: Scope, i: Ident, taskId: string | null): Promise<PresenceDoc | null> {
  const row = await presentRow(s, i);
  if (!row) return null;
  const c = await scoped(s);
  await c.presence.updateOne({ _id: row._id }, taskId ? { $set: { doing: { taskId, at: new Date() }, lastSeen: new Date() } } : { $unset: { doing: '' }, $set: { lastSeen: new Date() } });
  return (await c.presence.findOne({ _id: row._id }))!;
}

const SKEW_MS = 5 * 60_000;
/** A repeat of the state already stored, within this long of the last event, needs no write (and no budget). */
const REPEAT_MS = 60_000;

/**
 * Is this event a repeat that changes nothing: a kind of notification with no effect, or the state the row already has,
 * recorded less than a minute ago? Such an event is answered from the row without a write and costs no hourly budget, so a
 * session making many tool calls never runs out of events. `state` is null when the row is gone (not free: it is charged).
 */
export async function isFreeEvent(s: Scope, r: { sid: string; projectId: string | null }, ev: { event: EventName; kind?: EventKind; files?: StopFiles; copy?: 'refused'; identity?: object; result?: string; nudge?: object; ask?: string; said?: string }): Promise<{ free: boolean; state: PresenceState | null; ignored?: boolean }> {
  const next = eventState(ev);
  const row = await (await scoped(s)).presence.findOne({ _id: hookRowId(s.userId, r.sid, r.projectId), userId: s.userId }, { projection: { activity: 1 } });
  if (!row) return { free: false, state: null };
  // An event that carries a count (a stop check, a refused copy write) is never free: it is written and charged.
  if (ev.files || ev.copy || ev.identity || ev.result !== undefined || ev.nudge || ev.ask || ev.said) return { free: false, state: row.activity?.state ?? null };
  const a = row.activity;
  if (!next) return { free: true, state: a?.state ?? null, ignored: true };
  // The idle wait on a row waiting with a question changes nothing (recordState keeps the question): free.
  if (idleWait(ev) && a?.why === 'question') return { free: true, state: a.state, ignored: true };
  // A tool-start is a repeat only of an already open working row; any other event is a repeat only when nothing is open (it must clear `open`).
  // A tool event (a batch ended) on a row a tool-start opened in the last minute is a repeat too and keeps `open` (hooks review H4:
  // every batch after a Bash call was charged, and a busy hour ran past the event budget); stop, prompt, notify and end clear it.
  const fresh = !!a && a.state === next.state && a.why === next.why && Date.now() - a.at.getTime() < REPEAT_MS;
  const same = fresh && (!!a.open === (ev.event === 'tool-start') || (ev.event === 'tool' && !!a.open));
  return { free: same, state: a?.state ?? null };
}

export type StopFiles = 'saved' | 'unsaved';

/** One counted WORK-STATE.md edit: the session's total, and the day's (UTC date), so the Monday numbers count a week and not a session's whole life. */
const copyInc = (what: 'refused' | 'forwarded') => ({ [`copyEdits.${what}`]: 1, [`copyEdits.days.${new Date().toISOString().slice(0, 10)}.${what}`]: 1 });

/**
 * One event from a session's Claude Code hook (POST /api/agent/event): sets `activity` from what happened and refreshes
 * lastSeen. Only the row `hookRowId(...)` is touched, never upserted. `at` is the hook's clock (ms), clamped to the server's
 * now plus or minus 5 minutes; an event not newer than the stored one changes nothing (async hooks arrive out of order).
 * Answers the state after the event (the stored one when the event was stale), `state: null` when the row is gone,
 * `ignored` for an event that changes nothing, and `changed` when the state differs from before.
 */
export async function recordEvent(
  s: Scope,
  r: { sid: string; projectId: string | null },
  ev: { event: EventName; kind?: EventKind; at?: number; files?: StopFiles; reminded?: boolean; copy?: 'refused'; ask?: string },
): Promise<{ state: PresenceState | null; changed: boolean; ignored?: boolean }> {
  const out = await recordState(s, r, ev);
  // The counts (H12): numbers and two words, on the token's own row only, never created here, whatever the state did.
  if (ev.files || ev.copy) {
    const _id = hookRowId(s.userId, r.sid, r.projectId);
    await (await scoped(s)).presence.updateOne(
      { _id, userId: s.userId },
      ev.files
        ? { $set: { stopCheck: { files: ev.files, ...(ev.reminded ? { reminded: true as const } : {}), at: new Date() } } }
        : { $inc: copyInc('refused') },
    );
  }
  return out;
}

export const LAST_RESULT_MAX = 300;
/** The question a turn ended with (a stop's `ask`), as stored. */
export const ASK_MAX = 200;
/**
 * Agent text as stored (a lane result, a stop's ask): control characters and line breaks to spaces, bidi and zero-width characters
 * dropped, one line, at most `max` characters (an ellipsis counts), never cut inside a surrogate pair.
 */
export function cleanResult(v: string | undefined | null, max = LAST_RESULT_MAX): string {
  const t = (v ?? '')
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  let cut = max - 1;
  if (/[\ud800-\udbff]/.test(t[cut - 1] ?? '')) cut--; // a high surrogate would lose its pair
  return t.slice(0, cut) + '\u2026';
}
/** A compaction summary or an analysis block is never a session's last line (older hooks sent a subagent's report, which can start so). */
export const notAResult = (text: string): boolean =>
  /^\s*<(analysis|summary)>/i.test(text) || /^\s*This session is being continued from a previous conversation/i.test(text);
/**
 * The main conversation's last message at the end of a turn (the hook's Stop, POST /api/agent/event result): the lane result of the
 * token's own presence row, cleaned and cut at 300 characters. Only that row, never created here; an empty text, a compaction summary
 * or an analysis block changes nothing. Returns whether it was written.
 */
// Readers see this as agent-written text (marked writtenBy, Step 5); it is cleaned of control characters and cut, not scanned for secrets.
export async function setLastResult(s: Scope, r: { sid: string; projectId: string | null }, text: string): Promise<boolean> {
  const t = cleanResult(text);
  if (!t || notAResult(t)) return false;
  const res = await (await scoped(s)).presence.updateOne({ _id: hookRowId(s.userId, r.sid, r.projectId), userId: s.userId }, { $set: { lastResult: { text: t, at: new Date() } } });
  return res.matchedCount > 0;
}

/** The token's own session counted one hand edit of WORK-STATE.md: refused or forwarded (POST /api/agent/state). Never creates a row. */
export async function countCopyEdit(s: Scope, r: { sid: string; projectId: string | null }, what: 'refused' | 'forwarded'): Promise<void> {
  await (await scoped(s)).presence.updateOne({ _id: hookRowId(s.userId, r.sid, r.projectId), userId: s.userId }, { $inc: copyInc(what) });
}

/** The events that are activity (Last active): a prompt, a tool use, a turn end. Not a notification or the end. */
const ACTIVE_EVENTS = new Set<EventName>(['prompt', 'tool', 'tool-start', 'stop']);

const idleWait = (ev: { event: EventName; kind?: EventKind }) => ev.event === 'notify' && ev.kind === 'idle_prompt';

async function recordState(
  s: Scope,
  r: { sid: string; projectId: string | null },
  ev: { event: EventName; kind?: EventKind; at?: number; ask?: string },
): Promise<{ state: PresenceState | null; changed: boolean; ignored?: boolean }> {
  // A turn that ended asking its person something (the hook's stop `ask`) waits on them until the next prompt replaces it.
  const ask = ev.event === 'stop' && ev.ask ? cleanResult(ev.ask, ASK_MAX) : '';
  const next: { state: PresenceState; why?: 'prompt' | 'question' } | null = ask ? { state: 'waiting', why: 'question' } : eventState(ev);
  const c = await scoped(s);
  const _id = hookRowId(s.userId, r.sid, r.projectId);
  if (!next) {
    const row = await c.presence.findOne({ _id }, { projection: { activity: 1 } });
    return { state: row ? (row.activity?.state ?? null) : null, changed: false, ignored: true };
  }
  const now = Date.now();
  const at = new Date(Math.min(now + SKEW_MS, Math.max(now - SKEW_MS, Number.isFinite(ev.at) ? ev.at! : now)));
  const before = await c.presence.findOneAndUpdate(
    // The idle wait (notify idle_prompt) never replaces a question the turn ended with: only the next prompt or tool does.
    { _id, userId: s.userId, $nor: [{ endedAt: { $exists: true }, movedTo: { $exists: true } }], $or: [{ activity: { $exists: false } }, { 'activity.at': { $lt: at } }], ...(idleWait(ev) ? { 'activity.why': { $ne: 'question' as const } } : {}) },
    { $set: { activity: { state: next.state, at, ...(next.why ? { why: next.why } : {}), ...(ask ? { ask } : {}), ...(ev.event === 'tool-start' ? { open: true as const } : {}) }, lastSeen: new Date(now), ...(ev.event === 'prompt' ? { promptAt: at } : {}), ...(ACTIVE_EVENTS.has(ev.event) ? { activeAt: at } : {}) } },
    { returnDocument: 'before', projection: { activity: 1 } },
  );
  if (before) return { state: next.state, changed: before.activity?.state !== next.state };
  // Not updated: the row is gone, or the stored state is newer than this event.
  const row = await c.presence.findOne({ _id }, { projection: { activity: 1 } });
  return { state: row ? (row.activity?.state ?? null) : null, changed: false };
}

/** end_work: the session stops. Clears what it is doing and marks the row ended (the roster shows it off). */
export async function endPresence(s: Scope, row: PresenceDoc): Promise<void> {
  await (await scoped(s)).presence.updateOne({ _id: row._id }, { $unset: { doing: '' }, $set: { endedAt: new Date() } });
  for (const k of [...none.keys()]) if (k.startsWith(`${row.userId}|`)) none.delete(k);
}

/** The session was told these Orders versions (start_work, an acknowledged delivery): later changes reach it as news. */
export async function setOrdersSeen(s: Scope, rowId: string, seen: Record<string, number>): Promise<void> {
  const set = Object.fromEntries(Object.entries(seen).map(([id, v]) => [`ordersSeen.${id}`, v]));
  if (!Object.keys(set).length) return;
  await (await scoped(s)).presence.updateOne({ _id: rowId, userId: s.userId }, { $set: set });
  const { markOrdersDelivered } = await import('./orders');
  for (const [id, v] of Object.entries(seen)) await markOrdersDelivered(s, id, v);
}

/**
 * Lanes step 6: the key of the checkout a session works in: HMAC-SHA256 (server secret) of machine + normalised path. Never the path itself,
 * which is not kept, and not guessable from a list of likely paths. Null without a path or a server secret. The path is lower-cased only
 * for a Windows drive path (D:/x), where the file system ignores case.
 */
export function folderKeyOf(machine: string, path: string | undefined | null): string | null {
  let p = (path ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (/^[a-z]:(\/|$)/i.test(p)) p = p.toLowerCase();
  const secret = authSecret();
  if (!p || !machine || !secret) return null;
  return createHmac('sha256', secret).update(`wos-folder.v1\n${machine}\n${p}`).digest('hex');
}

/** Stores the folder key on the token's own row (the hook's start, after the row exists). Never creates a row. */
export async function setFolderKey(s: Scope, r: { sid: string; projectId: string | null }, key: string | null): Promise<void> {
  if (!key) return;
  await (await scoped(s)).presence.updateOne({ _id: hookRowId(s.userId, r.sid, r.projectId), userId: s.userId }, { $set: { folderKey: key } });
}

/** Live (not off) rows of a project that work in this folder with their state (state()), oldest first; the session's own row is left out when `exceptId` is given. */
export async function folderRows(s: Scope, projectId: string, key: string, exceptId?: string): Promise<{ row: PresenceDoc; st: SessionState }[]> {
  const now = Date.now();
  const rows = await (await scoped(s)).presence.find({ projectId, folderKey: key, endedAt: { $exists: false }, ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).sort({ createdAt: 1 }).limit(30).toArray();
  const sts = await sessionStates(s.orgId, rows, { now });
  return rows.flatMap(row => {
    const st = sts.get(row._id);
    return st && st.state !== 'off' ? [{ row, st }] : [];
  });
}

/**
 * The same-folder warning for the start brief: the caller's own other live sessions in this folder by label and state, and a count of
 * anyone else's (no label, no person). Null when the folder holds nobody else.
 */
export async function sameFolderOf(s: Scope, projectId: string, key: string | null, exceptId: string): Promise<{ label: string; state: PresenceState; more?: number } | null> {
  if (!key) return null;
  const rows = await folderRows(s, projectId, key, exceptId);
  if (!rows.length) return null;
  const mine = rows.filter(r => r.row.userId === s.userId);
  const first = mine[0];
  const others = rows.length - (first ? 1 : 0);
  const label = first ? cleanLabel(first.row.label) || 'unnamed session' : 'another session';
  return { label, state: (first ?? rows[0]).st.state, ...(others > 0 ? { more: others } : {}) };
}
