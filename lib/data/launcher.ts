import 'server-only';
import { randomUUID } from 'node:crypto';
import type { DeviceActivity, DeviceHooks, DeviceSelfUpdate, ReopenItem, ReportedClaudeSession, SessionOrigin, WorkerFolderDoc, WorkerJobDoc, WorkerSessionDoc } from '../db';
import { friendlyError } from '../worker-errors';
import { scoped, type Scope } from '../scope';
import { afterCommit } from '../db';
import { quietly, wake, hint, connectedDevice } from '../live';
import { InputError, NotFoundError } from './errors';
import { normalizeRemote } from './code-locations';
import { cleanUsage, saveUsage } from './claude-usage';
import { listedStateOf, sessionMayRun } from '../session/state';

// Session launcher, Work OS side (docs/ops/launcher.md). Workers report folders (names + ids, never
// paths), poll for jobs, and report sessions. The person links folders to projects and starts, resumes
// or stops sessions; each of those is a job for one device.

export const POLL_SECONDS = 10; // while something is starting or a job is open
export const IDLE_POLL_SECONDS = 30; // otherwise: the worker polls all day, and every poll is a function call
const RETAKE_MS = 10 * 60_000;
const MAX_FOLDERS = 3000;
const MAX_PROMPT = 4000;
const FOLDER_ID = /^[A-Za-z0-9_-]{4,40}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A session not heard of for this long is shown as unknown (worker offline). */
export const STALE_SESSION_MS = 3 * 60_000;
/** A session still "starting" after this long is shown as waiting for the person at the terminal. */
export const WAITING_MS = 60_000;

// ── Worker side ─────────────────────────────────────────────────────────────
// The worker routes act for their device's owner (lib/worker-route.ts): `s` is { userId: device owner, orgId }, so
// every read and write here stays inside that person's own folders, jobs and sessions.

export type ReportedFolder = { id: string; name: string; git?: boolean; remote?: string; branch?: string };

function cleanFolder(f: unknown): ReportedFolder {
  const o = (f ?? {}) as Record<string, unknown>;
  const str = (k: string, max: number) => {
    const v = o[k];
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v !== 'string' || v.length > max) throw new InputError(`folder ${k} must be a string of at most ${max} characters`);
    return v.trim();
  };
  const id = str('id', 40);
  if (!id || !FOLDER_ID.test(id)) throw new InputError('folder id must match [A-Za-z0-9_-]{4,40}');
  const name = str('name', 120);
  if (!name) throw new InputError('folder name is required');
  // A label, not a path: no drive letters, no leading slash or ~, no ..
  if (/^[a-z]:|^[\\/~]|(^|[\\/])\.\.([\\/]|$)/i.test(name)) throw new InputError(`folder name "${name.slice(0, 40)}" looks like a path; send a name relative to the root`);
  const rawRemote = str('remote', 300);
  // Same owner/name form as project code locations; an unreadable remote is dropped, the folder kept.
  const remote = rawRemote ? (normalizeRemote(rawRemote) ?? undefined) : undefined;
  return { id, name: name.replace(/\\/g, '/'), git: o.git === true, ...(remote ? { remote } : {}), ...(str('branch', 120) ? { branch: str('branch', 120) } : {}) };
}

/** Replaces the device's folder list: upserts reported folders, marks the rest missing (never deletes). */
export async function reportFolders(s: Scope, deviceId: string, body: unknown): Promise<{ known: number; missing: number }> {
  const list = (body as { folders?: unknown })?.folders;
  if (!Array.isArray(list)) throw new InputError('folders must be an array');
  if (list.length > MAX_FOLDERS) throw new InputError(`at most ${MAX_FOLDERS} folders`);
  const folders = list.map(cleanFolder);
  const c = await scoped(s);
  const now = new Date();
  // A rescan (every 15 minutes) rewrites every row's seenAt: quiet, with a hint only for new or vanished folders.
  return quietly(async () => {
    let added = 0;
    if (folders.length) {
      const r = await c.workerFolders.bulkWrite(
        folders.map(f => ({
          updateOne: {
            filter: { _id: `${deviceId}:${f.id}` },
            update: {
              $set: { deviceId, folderId: f.id, name: f.name, git: !!f.git, seenAt: now, missing: false, ...(f.remote ? { remote: f.remote } : {}), ...(f.branch ? { branch: f.branch } : {}) },
              $unset: { ...(f.remote ? {} : { remote: '' }), ...(f.branch ? {} : { branch: '' }) },
              $setOnInsert: { projectId: null, linkedAt: null },
            },
            upsert: true,
          },
        })),
      );
      added = r.upsertedCount;
    }
    const gone = await c.workerFolders.updateMany({ deviceId, seenAt: { $lt: now }, missing: false }, { $set: { missing: true } });
    if (added || gone.modifiedCount) afterCommit(() => hint(s.orgId, new Set([s.userId]), 'claude'));
    return { known: folders.length, missing: gone.modifiedCount };
  });
}

export type JobsResponse = {
  enabled: boolean;
  pollSeconds: number;
  links: { folderId: string; projectId: string; projectName: string }[];
  jobs: { id: string; kind: WorkerJobDoc['kind']; folderId?: string; projectId?: string; projectName?: string; sessionId?: string; prompt?: string; clone?: { repo: string; trusted: boolean }; dispatched?: number }[];
};

export async function pollJobs(s: Scope, deviceId: string): Promise<JobsResponse> {
  const c = await scoped(s);
  const now = new Date();
  // Idle poll = two reads plus one count: the linked folders with their project names (one query), this computer's
  // unfinished jobs (one query), and, only when there are none, whether a session is still starting.
  const [linkedRows, notDone] = await Promise.all([
    c.workerFolders
      .aggregate<{ folderId: string; projectId: string; p: { name: string }[] }>([
        { $match: { deviceId, projectId: { $ne: null } } },
        { $project: { folderId: 1, projectId: 1 } },
        { $lookup: { from: 'projects', localField: 'projectId', foreignField: '_id', pipeline: [{ $project: { name: 1 } }], as: 'p' } },
      ])
      .toArray(),
    c.workerJobs.find({ deviceId, doneAt: null }).sort({ createdAt: 1 }).limit(50).toArray(),
  ]);
  const names = new Map<string, string>();
  const linked = linkedRows.filter(l => l.p[0]).map(l => (names.set(l.projectId, l.p[0].name), l));
  // Hand each job out once: the takenAt stamp is a conditional update per job, so two simultaneous polls never both get it.
  const retakeBefore = new Date(now.getTime() - RETAKE_MS);
  const open = { deviceId, doneAt: null, $or: [{ takenAt: null }, { takenAt: { $lt: retakeBefore } }] };
  const pending: WorkerJobDoc[] = [];
  for (const j of notDone.filter(j => !j.takenAt || j.takenAt < retakeBefore).slice(0, 20)) {
    const got = await c.workerJobs.findOneAndUpdate({ _id: j._id, ...open }, { $set: { takenAt: now } }, { returnDocument: 'after' });
    if (got) pending.push(got);
  }
  const extra = [...new Set(pending.map(j => j.projectId).filter((x): x is string => !!x && !names.has(x)))];
  if (extra.length) for (const p of await c.projects.find({ _id: { $in: extra } }, { projection: { name: 1 } }).toArray()) names.set(p._id, p.name);
  const busy = pending.length > 0 || notDone.length > 0 || (await c.workerSessions.countDocuments({ deviceId, state: 'starting' }, { limit: 1 })) > 0;
  return {
    enabled: true,
    pollSeconds: busy ? POLL_SECONDS : IDLE_POLL_SECONDS,
    links: linked.map(l => ({ folderId: l.folderId, projectId: l.projectId, projectName: names.get(l.projectId)! })),
    jobs: pending.map(j => ({
      id: j._id,
      kind: j.kind,
      ...(j.sessionId ? { sessionId: j.sessionId } : {}),
      ...(j.folderId ? { folderId: j.folderId } : {}),
      ...(j.projectId ? { projectId: j.projectId, projectName: names.get(j.projectId) ?? j.projectId } : {}),
      ...(j.prompt ? { prompt: j.prompt } : {}),
      ...(j.clone ? { clone: j.clone } : {}),
      ...(Number.isInteger(j.dispatched) ? { dispatched: j.dispatched } : {}),
    })),
  };
}

/** Counts a worker reports each cycle. Small non-negative integers only; anything else is rejected, big values are capped. */
export const ACTIVITY_CAP = 999;
const ACTIVITY_KEYS = ['sessions', 'sessionsWorkOs', 'sessionsOther', 'sessionsActive', 'subagents'] as const;
export function cleanActivity(raw: unknown): Omit<DeviceActivity, 'at'> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new InputError('activity must be an object');
  const o = raw as Record<string, unknown>;
  const out = {} as Record<(typeof ACTIVITY_KEYS)[number], number>;
  for (const k of ACTIVITY_KEYS) {
    const v = o[k];
    if (v === undefined && k !== 'sessions' && k !== 'subagents') { out[k] = 0; continue; }
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new InputError(`activity.${k} must be a whole number, 0 or more`);
    out[k] = Math.min(v, ACTIVITY_CAP);
  }
  return out;
}

/** Named session list a worker reports (sending folder names and titles was approved 2026-10-15). Strict: anything off is a 400. */
export const MAX_SESSION_LIST = 50;
const ANY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ORIGINS: SessionOrigin[] = ['vscode', 'cli', 'desktop', 'other'];
/** Sessions the worker remembers as open before the PC restarted: id, where it was made, folder name, title. Strict, like the session list. */
export const MAX_REOPEN = 20;
export function cleanReopen(raw: unknown): ReopenItem[] {
  if (!Array.isArray(raw)) throw new InputError('reopen must be an array');
  if (raw.length > MAX_REOPEN) throw new InputError(`at most ${MAX_REOPEN} sessions in reopen`);
  const seen = new Set<string>();
  return raw.map((x, n) => {
    const o = (x && typeof x === 'object' && !Array.isArray(x) ? x : {}) as Record<string, unknown>;
    if (typeof o.sessionId !== 'string' || !ANY_UUID.test(o.sessionId)) throw new InputError(`reopen[${n}].sessionId must be a UUID`);
    const sessionId = o.sessionId.toLowerCase();
    if (seen.has(sessionId)) throw new InputError(`reopen[${n}] repeats a session id`);
    seen.add(sessionId);
    if (!ORIGINS.includes(o.origin as SessionOrigin)) throw new InputError(`reopen[${n}].origin must be vscode, cli or other`);
    if (typeof o.folder !== 'string' || !o.folder.trim() || o.folder.length > 80 || /[\\/]|^[a-z]:|^~|^\.\.?$|[\u0000-\u001f]/i.test(o.folder)) throw new InputError(`reopen[${n}].folder must be a folder name`);
    if (typeof o.title !== 'string' || o.title.length > 500) throw new InputError(`reopen[${n}].title must be a string`);
    const title = o.title.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || o.folder.trim();
    return { sessionId, folder: o.folder.trim(), title, origin: o.origin as SessionOrigin };
  });
}

export function cleanClaudeSessions(raw: unknown): ReportedClaudeSession[] {
  if (!Array.isArray(raw)) throw new InputError('claudeSessions must be an array');
  if (raw.length > MAX_SESSION_LIST) throw new InputError(`at most ${MAX_SESSION_LIST} sessions`);
  const seen = new Set<string>();
  return raw.map((x, n) => {
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new InputError(`claudeSessions[${n}] must be an object`);
    const o = x as Record<string, unknown>;
    if (typeof o.sessionId !== 'string' || !ANY_UUID.test(o.sessionId)) throw new InputError(`claudeSessions[${n}].sessionId must be a UUID`);
    const sessionId = o.sessionId.toLowerCase();
    if (seen.has(sessionId)) throw new InputError(`claudeSessions[${n}] repeats a session id`);
    seen.add(sessionId);
    if (typeof o.folder !== 'string' || !o.folder.trim() || o.folder.length > 80) throw new InputError(`claudeSessions[${n}].folder must be a name of 1 to 80 characters`);
    // A folder NAME, never a path: no separators, drive letters or ~.
    if (/[\\/]|^[a-z]:|^~|^\.\.?$|[\u0000-\u001f]/i.test(o.folder)) throw new InputError(`claudeSessions[${n}].folder looks like a path; send the folder name only`);
    if (typeof o.title !== 'string' || o.title.length > 500) throw new InputError(`claudeSessions[${n}].title must be a string`);
    const title = o.title.replace(/[\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || o.folder.trim();
    const at = o.lastActiveAt;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > Date.now() + 86_400_000) throw new InputError(`claudeSessions[${n}].lastActiveAt must be a time in ms`);
    const sub = o.subagentsActive;
    if (typeof sub !== 'number' || !Number.isInteger(sub) || sub < 0) throw new InputError(`claudeSessions[${n}].subagentsActive must be a whole number, 0 or more`);
    if (typeof o.startedByWorkOs !== 'boolean' || typeof o.running !== 'boolean') throw new InputError(`claudeSessions[${n}] flags must be true or false`);
    if (o.origin !== undefined && !ORIGINS.includes(o.origin as SessionOrigin)) throw new InputError(`claudeSessions[${n}].origin must be vscode, cli or other`);
    if (o.unknown !== undefined && typeof o.unknown !== 'boolean') throw new InputError(`claudeSessions[${n}].unknown must be true or false`);
    // unknown (Identity step 3): the computer has no evidence about this session's process (a transcript written lately and nothing else).
    // Everything that already read `running` keeps treating such a session as open (as the old guess did); the roster's daemon join does not: no word is no word.
    const unknown = o.unknown === true && !o.running;
    return { sessionId, folder: o.folder.trim(), title, lastActiveAt: new Date(Math.round(at)), subagentsActive: Math.min(sub, 99), startedByWorkOs: o.startedByWorkOs, running: o.running || unknown, ...(unknown ? { unknown: true as const } : {}), ...(o.origin ? { origin: o.origin as SessionOrigin } : {}) };
  });
}

/** The most distinct Claude Code events a worker reports hooks for: 9 today (worker/hooks-install.mjs:161), 32 leaves room to add more. */
const HOOK_EVENTS_MAX = 32;

/** The hooks state a worker reports: kept only when every field is valid, else dropped (the page then says nothing about hooks). */
export function cleanHooks(v: unknown): DeviceHooks | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const h = v as Record<string, unknown>;
  const version = h.version === null ? null : typeof h.version === 'string' && /^[0-9a-f]{12}$/.test(h.version) ? h.version : undefined;
  if (version === undefined) return undefined;
  if (typeof h.events !== 'number' || !Number.isInteger(h.events) || h.events < 0 || h.events > HOOK_EVENTS_MAX) return undefined;
  if (typeof h.stale !== 'boolean') return undefined;
  if (h.signIn !== null && h.signIn !== 'worker' && h.signIn !== 'key') return undefined;
  return { version, events: h.events, stale: h.stale, signIn: h.signIn };
}

/** The self-update block a downloaded worker reports (worker/update.mjs): kept only when it says it is on; each field is checked and cut. */
export function cleanSelfUpdate(v: unknown): DeviceSelfUpdate | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const u = v as Record<string, unknown>;
  if (u.on !== true) return undefined;
  const at = typeof u.updatedAt === 'string' && u.updatedAt.length <= 40 ? new Date(u.updatedAt) : null;
  const from = typeof u.from === 'string' && /^\d{1,9}(\.\d{1,9}){0,3}$/.test(u.from) ? u.from : null;
  const problem = typeof u.problem === 'string' ? u.problem.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 160) || null : null;
  return { updatedAt: at && !Number.isNaN(at.getTime()) ? at : null, from, problem };
}

export async function reportStatus(s: Scope, deviceId: string, body: unknown): Promise<void> {
  const b = (body ?? {}) as { worker?: { version?: unknown; os?: unknown; bundle?: unknown; allowPrompts?: unknown; allowClone?: unknown; projectsDir?: unknown; hooks?: unknown; selfUpdate?: unknown }; jobs?: unknown; sessions?: unknown; activity?: unknown; claudeSessions?: unknown; reopen?: unknown; usage?: unknown };
  const activity = b.activity === undefined ? null : cleanActivity(b.activity); // validate before any write
  const claudeSessions = b.claudeSessions === undefined ? null : cleanClaudeSessions(b.claudeSessions);
  const reopen = b.reopen === undefined ? undefined : cleanReopen(b.reopen);
  if (b.usage !== undefined) cleanUsage(b.usage); // validate before any write
  const c = await scoped(s);
  const now = new Date();
  // A heartbeat writes the same rows every couple of minutes; it pushes a hint to the person's Claude page only when
  // something that page shows has changed (push, lib/live.ts), so its writes run quietly and this decides.
  let shown = false;
  await quietly(async () => {
    const set: Record<string, unknown> = {};
    if (claudeSessions) set.claudeSessions = { at: now, items: claudeSessions };
    if (activity) set.activity = { ...activity, at: now };
    if (reopen && reopen.length) set.reopen = { at: now, items: reopen };
    if (b.worker && typeof b.worker === 'object') {
      const version = String(b.worker.version ?? '').slice(0, 20);
      const os = String(b.worker.os ?? '').slice(0, 20);
      // allowPrompts: whether this worker passes a first message on to Claude. The dispatcher only sends tasks to workers that say true.
      const bundle = typeof b.worker.bundle === 'string' && /^[0-9a-f]{12}$/.test(b.worker.bundle) ? b.worker.bundle : undefined;
      // allowClone / projectsDir: turbo mode (lib/data/turbo.ts). The projects folder is the one path a worker sends, so the page can say where a clone will go.
      const dir = typeof b.worker.projectsDir === 'string' ? b.worker.projectsDir.replace(/[\u0000-\u001f]+/g, '').trim().slice(0, 200) : '';
      const hooks = cleanHooks(b.worker.hooks);
      const selfUpdate = cleanSelfUpdate(b.worker.selfUpdate);
      set.worker = { version, os, ...(bundle ? { bundle } : {}), allowPrompts: b.worker.allowPrompts === true, ...(typeof b.worker.allowClone === 'boolean' ? { allowClone: b.worker.allowClone && !!dir } : {}), ...(dir ? { projectsDir: dir } : {}), ...(hooks ? { hooks } : {}), ...(selfUpdate ? { selfUpdate } : {}) };
      set.lastSeenAt = now;
    }
    if (Object.keys(set).length || (reopen && !reopen.length)) {
      const unset = reopen && !reopen.length ? { reopen: '' as const } : null; // the worker says nothing is pending any more
      const before = await c.devices.findOneAndUpdate({ _id: deviceId }, { ...(Object.keys(set).length ? { $set: set } : {}), ...(unset ? { $unset: unset } : {}) }, { returnDocument: 'before', projection: { activity: 1, claudeSessions: 1, worker: 1, reopen: 1 } });
      shown = !before || deviceViewChanged(deviceId, before, { ...set, ...(unset ? { reopen: undefined } : {}) }, now.getTime());
    }
    if (b.jobs !== undefined && !Array.isArray(b.jobs)) throw new InputError('jobs must be an array');
    for (const r of ((b.jobs as unknown[]) ?? []).slice(0, 50)) {
      const o = (r ?? {}) as { id?: unknown; ok?: unknown; error?: unknown; folderId?: unknown; untrusted?: unknown };
      if (typeof o.id !== 'string' || o.id.length > 60) continue;
      const ok = o.ok === true;
      const error = ok ? undefined : String(o.error ?? 'failed').slice(0, 300);
      const job = await c.workerJobs.findOneAndUpdate({ _id: o.id, deviceId, doneAt: null }, { $set: { doneAt: now, ok, ...(error ? { error } : {}) } }, { returnDocument: 'after' });
      if (job) shown = true;
      // Turbo mode: the worker cloned the repo, reported the new folder in its scan and started Claude there. Link the folder to the project and show the session in it.
      if (job && ok && job.clone && job.projectId && typeof o.folderId === 'string' && FOLDER_ID.test(o.folderId)) {
        await c.workerFolders.updateOne({ _id: `${deviceId}:${o.folderId}`, projectId: null }, { $set: { projectId: job.projectId, linkedAt: now } });
        await c.workerSessions.updateOne({ _id: job.sessionId, deviceId }, { $set: { folderId: o.folderId, updatedAt: now, ...(o.untrusted === true ? { needsTrust: true } : {}) }, $unset: { cloning: '' } });
      }
      if (job && !ok && job.sessionId && (job.kind === 'start' || job.kind === 'resume')) await c.workerSessions.updateOne({ _id: job.sessionId, deviceId }, { $set: { state: 'failed', error, updatedAt: now } });
      // Stop on a session the worker doesn't know or that isn't running: nothing is left to stop, so don't leave it "running" forever.
      if (job && !ok && job.sessionId && job.kind === 'stop' && (error === 'unknown session' || error === 'session not running'))
        await c.workerSessions.updateOne({ _id: job.sessionId, deviceId, state: { $in: ['starting', 'running'] } }, { $set: { state: 'stopped', updatedAt: now, diedAt: now }, $unset: { error: '' } });
    }
    if (b.sessions !== undefined && !Array.isArray(b.sessions)) throw new InputError('sessions must be an array');
    for (const x of ((b.sessions as unknown[]) ?? []).slice(0, 100)) {
      const o = (x ?? {}) as { sessionId?: unknown; state?: unknown; phase?: unknown };
      if (typeof o.sessionId !== 'string' || !UUID.test(o.sessionId)) continue;
      // Turbo mode: while the worker clones it says so now and then (keeps the row alive); "starting" means the clone is done.
      if (o.state === 'starting') {
        const r = await c.workerSessions.updateOne({ _id: o.sessionId, deviceId, state: 'starting' }, { $set: { updatedAt: now, ...(o.phase === 'cloning' ? {} : { cloning: false }) } });
        if (r.modifiedCount && o.phase !== 'cloning') shown = true;
        continue;
      }
      const state = o.state === 'running' || o.state === 'dead' || o.state === 'stopped' ? o.state : null;
      if (!state) continue;
      // Only sessions Work OS created for this device can be updated: a worker can't invent sessions.
      // Only live sessions move on a report, so a late or repeated report never revives a stopped, closed
      // or failed session ("running" after "closed"). Resume sets "starting" first, which allows running again.
      const from = state === 'stopped' ? ['starting', 'running', 'dead'] : ['starting', 'running'];
      const was = await c.workerSessions.findOneAndUpdate({ _id: o.sessionId, deviceId, state: { $in: from as WorkerSessionDoc['state'][] } }, { $set: { state, updatedAt: now }, $unset: { error: '' } }, { returnDocument: 'before', projection: { state: 1, diedAt: 1, updatedAt: 1 } });
      // diedAt: the first time the record goes dead or stopped (a live record: now; a dead to stopped bump keeps the time it had, its updatedAt for a record made before diedAt).
      if (was && state !== 'running') {
        const died = was.state === 'dead' || was.state === 'stopped' ? (was.diedAt ?? was.updatedAt) : now;
        if (!was.diedAt || was.diedAt.getTime() !== died.getTime()) await c.workerSessions.updateOne({ _id: o.sessionId, deviceId, state }, { $set: { diedAt: died } }); // only while the record still has the state just written (a resume in between keeps its starting row clean)
      } else if (was?.diedAt) await c.workerSessions.updateOne({ _id: o.sessionId, deviceId, state: 'running' }, { $unset: { diedAt: '' } });
      if (was && was.state !== state) shown = true;
    }
  });
  // Claude usage per session (lib/data/claude-usage.ts): token counts of new days; the page reads them when opened.
  if (b.usage !== undefined) await saveUsage(s, deviceId, b.usage);
  if (shown) afterCommit(() => hint(s.orgId, new Set([s.userId]), 'claude'));
}

/** What the Claude page shows of a computer's report: counts, and each session's name, flags and working/open/idle. */
function deviceView(deviceId: string, d: { activity?: unknown; claudeSessions?: unknown; worker?: unknown; reopen?: unknown }, nowMs: number): string {
  const a = d.activity as DeviceActivity | undefined;
  const items = (d.claudeSessions as { items?: ReportedClaudeSession[] } | undefined)?.items ?? [];
  const list = (d.claudeSessions as { at?: Date } | undefined)?.at;
  // The owner's word for a listed session (lib/session/state.ts), so the page refreshes when the word it shows changes.
  const bucket = (it: ReportedClaudeSession) => (list ? listedStateOf(deviceId, { at: new Date(list) }, { ...it, lastActiveAt: new Date(it.lastActiveAt) }, nowMs).word : 'off');
  return JSON.stringify([
    a ? [a.sessions, a.sessionsWorkOs, a.sessionsOther, a.sessionsActive, a.subagents] : null,
    items.map(it => [it.sessionId, it.folder, it.title, it.startedByWorkOs, it.subagentsActive > 0, bucket(it), it.origin ?? null]),
    d.worker ?? null,
    ((d.reopen as { items?: ReopenItem[] } | undefined)?.items ?? []).map(r => r.sessionId),
  ]);
}

/** Did a report change what the page shows? Parts the report did not send count as unchanged. */
function deviceViewChanged(deviceId: string, before: { activity?: unknown; claudeSessions?: unknown; worker?: unknown; reopen?: unknown }, set: Record<string, unknown>, nowMs: number): boolean {
  const after = { activity: set.activity ?? before.activity, claudeSessions: set.claudeSessions ?? before.claudeSessions, worker: set.worker ?? before.worker, reopen: 'reopen' in set ? set.reopen : before.reopen };
  // The old list is judged at its own time and also now (a word that changes with time alone, working to idle, is a change the page should show), the new one now.
  // A report with no list leaves the old list in place: both sides are judged at its own time, so it never repeats a hint for a word that changed with time.
  const beforeAt = (before.claudeSessions as { at?: Date } | undefined)?.at?.getTime() ?? nowMs;
  if (set.claudeSessions === undefined) return deviceView(deviceId, before, beforeAt) !== deviceView(deviceId, after, beforeAt);
  const afterView = deviceView(deviceId, after, nowMs);
  return deviceView(deviceId, before, beforeAt) !== afterView || deviceView(deviceId, before, nowMs) !== afterView;
}

// ── The person's side ───────────────────────────────────────────────────────────────

export type FolderView = { key: string; /** Project it is linked to, if any. */ projectId: string | null; deviceId: string; deviceName: string; folderId: string; name: string; remote?: string; branch?: string; missing: boolean; online: boolean; /** When its computer last reported (ISO), or null. */ lastSeenAt: string | null };
export type SessionView = { id: string; deviceId: string; deviceName: string; folderName: string; state: WorkerSessionDoc['state'] | 'unknown'; startedAt: string; updatedAt: string; error?: string; /** Folder is still linked to this project. Resume only makes sense then. */ linked: boolean; /** Still "starting" after WAITING_MS: probably sitting at a prompt in the terminal. */ waiting: boolean; /** Turbo mode: its computer is cloning the repo first. */ cloning?: boolean; /** Turbo mode: a new repo not trusted automatically; Claude Code asks on this computer. */ needsTrust?: boolean; /** Started by the task dispatcher: opens only with Resume (its own run key), never in VS Code. */ dispatched?: true };

const ONLINE_MS = 2 * 60_000;

/**
 * Whose computers (docs/ops/multi-user.md: computers and agent sessions are private to their owner). Every launcher,
 * dispatcher and overview path driven by a signed-in person works only with devices where ownerId and orgId match;
 * another person's device, folder or session answers "not found". The worker routes act for their own device.
 */
export type DeviceScope = Scope;

/** The person's non-revoked computers. */
export async function deviceMap(scope: DeviceScope) {
  const c = await scoped(scope);
  const ds = await c.devices.find({ revokedAt: null }).toArray();
  // Online: heard from in the last 2 minutes, or its worker holds a push stream now (it then polls only every 5 minutes).
  return new Map(ds.map(d => [d._id, { name: d.name, lastSeenAt: d.lastSeenAt?.toISOString() ?? null, online: (!!d.lastSeenAt && Date.now() - d.lastSeenAt.getTime() < ONLINE_MS) || connectedDevice(d._id) }]));
}

/** Every device of the person, revoked ones too (their sessions stay in the history lists). */
export async function ownedDeviceIds(scope: DeviceScope): Promise<string[]> {
  const ds = await (await scoped(scope)).devices.find({}, { projection: { _id: 1 } }).toArray();
  return ds.map(d => d._id);
}

function folderView(f: WorkerFolderDoc, devices: Awaited<ReturnType<typeof deviceMap>>): FolderView | null {
  const d = devices.get(f.deviceId);
  if (!d) return null;
  return { key: f._id, projectId: f.projectId ?? null, deviceId: f.deviceId, deviceName: d.name, folderId: f.folderId, name: f.name, ...(f.remote ? { remote: f.remote } : {}), ...(f.branch ? { branch: f.branch } : {}), missing: f.missing, online: d.online, lastSeenAt: d.lastSeenAt };
}

export const derivedState = (s: WorkerSessionDoc): SessionView['state'] => ((s.state === 'running' || s.state === 'starting') && Date.now() - s.updatedAt.getTime() > STALE_SESSION_MS ? 'unknown' : s.state);

/** Linked folders, suggested folders (same git remote as one of the project's code locations), and recent sessions. */
export async function projectLauncher(scope: DeviceScope, projectId: string): Promise<{ folders: FolderView[]; suggestions: FolderView[]; sessions: SessionView[]; devices: { id: string; name: string }[] }> {
  const c = await scoped(scope);
  const [devices, mine] = await Promise.all([deviceMap(scope), ownedDeviceIds(scope)]);
  if (!devices.size) return { folders: [], suggestions: [], sessions: [], devices: [] };
  const p = await c.projects.findOne({ _id: projectId }, { projection: { code: 1 } });
  const remotes = [...new Set((p?.code ?? []).map(l => l.remote).filter((r): r is string => !!r))];
  const [linked, sugg, sessions] = await Promise.all([
    c.workerFolders.find({ projectId, deviceId: { $in: [...devices.keys()] } }).sort({ name: 1 }).toArray(),
    remotes.length
      ? c.workerFolders.find({ projectId: null, missing: false, deviceId: { $in: [...devices.keys()] }, remote: { $in: remotes } }).limit(20).toArray()
      : Promise.resolve([]),
    c.workerSessions.find({ projectId, deviceId: { $in: mine }, hidden: { $ne: true } }).sort({ updatedAt: -1 }).limit(10).toArray(),
  ]);
  const names = new Map(linked.map(f => [`${f.deviceId}:${f.folderId}`, f.name]));
  return {
    devices: [...devices].map(([id, d]) => ({ id, name: d.name })),
    folders: linked.map(f => folderView(f, devices)).filter((x): x is FolderView => !!x),
    suggestions: sugg.map(f => folderView(f, devices)).filter((x): x is FolderView => !!x),
    sessions: sessions.map(s => ({
      id: s._id,
      deviceId: s.deviceId,
      linked: names.has(`${s.deviceId}:${s.folderId}`),
      waiting: s.state === 'starting' && !s.cloning && Date.now() - s.updatedAt.getTime() > WAITING_MS,
      ...(s.cloning && s.state === 'starting' ? { cloning: true } : {}),
      ...(s.needsTrust && (s.state === 'starting' || s.state === 'running') && Date.now() - s.startedAt.getTime() < 10 * 60_000 ? { needsTrust: true } : {}),
      deviceName: devices.get(s.deviceId)?.name ?? 'revoked device',
      folderName: names.get(`${s.deviceId}:${s.folderId}`) ?? (s.folderId || s.repo || 'new folder'),
      state: derivedState(s),
      startedAt: s.startedAt.toISOString(),
      updatedAt: s.updatedAt.toISOString(),
      ...(s.error ? { error: friendlyError(s.error) } : {}),
      ...(s.dispatched ? { dispatched: true as const } : {}),
    })),
  };
}

/** Folders on one device for the "Add folder" picker (unlinked first), filtered by text. */
export async function searchFolders(scope: DeviceScope, deviceId: string, q: string): Promise<FolderView[]> {
  const c = await scoped(scope);
  const devices = await deviceMap(scope);
  if (!devices.has(deviceId)) throw new NotFoundError('Device not found');
  const esc = q.trim().slice(0, 60).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const docs = await c.workerFolders
    .find({ deviceId, missing: false, ...(esc ? { name: { $regex: esc, $options: 'i' } } : {}) })
    .sort({ projectId: 1, name: 1 })
    .limit(40)
    .toArray();
  return docs.map(f => folderView(f, devices)).filter((x): x is FolderView => !!x);
}

/** A folder on one of the person's computers; anyone else's is "not found". */
async function folderDoc(scope: DeviceScope, key: string): Promise<WorkerFolderDoc> {
  const c = await scoped(scope);
  const f = await c.workerFolders.findOne({ _id: key });
  if (!f || !(await c.devices.findOne({ _id: f.deviceId }, { projection: { _id: 1 } }))) throw new NotFoundError('Folder not found');
  return f;
}

/** A session of this project on one of the person's computers (revoked ones included); anyone else's is "not found". */
async function sessionDoc(scope: DeviceScope, projectId: string, sessionId: string): Promise<WorkerSessionDoc> {
  const c = await scoped(scope);
  const s = await c.workerSessions.findOne({ _id: sessionId, projectId });
  if (!s || !(await c.devices.findOne({ _id: s.deviceId }, { projection: { _id: 1 } }))) throw new NotFoundError('Session not found');
  return s;
}

/**
 * The caller's own folder with this worker folder id (what the hook prints; start_work link). Only folders on the
 * caller's own, non-revoked computers: another person's is "not found", exactly as no folder at all, and so is an id that
 * two of the caller's computers both report.
 */
export async function ownFolderById(scope: DeviceScope, folderId: string): Promise<WorkerFolderDoc> {
  if (!FOLDER_ID.test(folderId)) throw new NotFoundError('Folder not found');
  const c = await scoped(scope);
  const [rows, devices] = await Promise.all([c.workerFolders.find({ folderId }).limit(5).toArray(), deviceMap(scope)]);
  const mine = rows.filter(f => devices.has(f.deviceId));
  if (mine.length !== 1) throw new NotFoundError('Folder not found');
  return mine[0];
}

/**
 * The project of the first of `folderIds` (longest folder first, as the hook sends them) that is linked on this computer
 * and still reported, or null. The caller is the computer's owner (the device-key route acts for them). H13: this is how a
 * session's folder decides its project; a remote never does.
 */
export async function linkedFolderProject(scope: DeviceScope, deviceId: string, folderIds: string[]): Promise<{ projectId: string; folderId: string } | null> {
  const ids = folderIds.filter(id => FOLDER_ID.test(id)).slice(0, 8);
  if (!ids.length) return null;
  const c = await scoped(scope);
  const rows = await c.workerFolders.find({ deviceId, folderId: { $in: ids }, projectId: { $ne: null }, missing: false }).toArray();
  for (const id of ids) {
    const f = rows.find(r => r.folderId === id);
    if (f?.projectId) return { projectId: f.projectId, folderId: f.folderId };
  }
  return null;
}

/** The folders linked to a project on one of the caller's computers, as project name and folder name (for suggestions); only projects the caller can read. */
export async function devicesLinked(scope: DeviceScope, deviceId: string): Promise<{ project: string; folder: string }[]> {
  const c = await scoped(scope);
  if (!(await deviceMap(scope)).has(deviceId)) throw new NotFoundError('Device not found');
  const rows = await c.workerFolders.find({ deviceId, projectId: { $ne: null }, missing: false }).sort({ name: 1 }).limit(50).toArray();
  const projects = await c.projects.find({ _id: { $in: [...new Set(rows.map(f => f.projectId as string))] } }, { projection: { name: 1 } }).toArray();
  const name = new Map(projects.map(p => [p._id, p.name]));
  return rows.filter(f => name.has(f.projectId as string)).map(f => ({ project: name.get(f.projectId as string) as string, folder: f.name }));
}

export async function linkFolder(scope: DeviceScope, projectId: string, key: string): Promise<void> {
  const c = await scoped(scope);
  if (!(await c.projects.findOne({ _id: projectId }, { projection: { _id: 1 } }))) throw new NotFoundError('Project not found');
  const f = await folderDoc(scope, key);
  if (f.projectId && f.projectId !== projectId) throw new InputError(`"${f.name}" is linked to another project; unlink it there first`);
  await c.workerFolders.updateOne({ _id: key }, { $set: { projectId, linkedAt: new Date() } });
  afterCommit(() => wake(scope.orgId, scope.userId, f.deviceId)); // its worker writes the folder's marker
}

export type MatchingFolders = {
  /** Unlinked folders whose git remote is a code location of exactly one project the caller can read. */
  matches: { key: string; name: string; projectId: string; projectName: string }[];
  /** Unlinked folders whose remote is a code location of several projects: the person picks. */
  ambiguous: { key: string; name: string; projects: string[] }[];
};

/**
 * The folders on one of the caller's computers that can be linked without a choice (Claude › Setup › Computers: "Link
 * them"). Same rule as the suggestions on a project's Code tab: an unlinked, present folder whose remote is one of a
 * non-archived project's code locations. Anyone else's computer is "not found".
 */
export async function matchingFolders(scope: DeviceScope, deviceId: string): Promise<MatchingFolders> {
  const c = await scoped(scope);
  const devices = await deviceMap(scope);
  if (!devices.has(deviceId)) throw new NotFoundError('Device not found');
  const [folders, projects] = await Promise.all([
    c.workerFolders.find({ deviceId, projectId: null, missing: false, remote: { $exists: true, $ne: '' } }).sort({ name: 1 }).limit(500).toArray(),
    c.projects.find({ status: { $ne: 'archived' }, 'code.remote': { $exists: true } }, { projection: { name: 1, code: 1 } }).toArray(),
  ]);
  const byRemote = new Map<string, { id: string; name: string }[]>();
  for (const p of projects) {
    for (const r of new Set((p.code ?? []).map(l => l.remote).filter((x): x is string => !!x))) byRemote.set(r, [...(byRemote.get(r) ?? []), { id: p._id, name: p.name }]);
  }
  const out: MatchingFolders = { matches: [], ambiguous: [] };
  for (const f of folders) {
    const hit = f.remote ? byRemote.get(f.remote) : undefined;
    if (!hit) continue;
    if (hit.length === 1) out.matches.push({ key: f._id, name: f.name, projectId: hit[0].id, projectName: hit[0].name });
    else out.ambiguous.push({ key: f._id, name: f.name, projects: hit.map(h => h.name) });
  }
  return out;
}

/** Links every unambiguous matching folder (linkFolder per folder, so its checks apply). A folder that fails is skipped with the reason. */
export async function linkMatchingFolders(scope: DeviceScope, deviceId: string): Promise<{ linked: number; skipped: { name: string; reason: string }[] }> {
  const { matches, ambiguous } = await matchingFolders(scope, deviceId);
  const skipped = ambiguous.map(a => ({ name: a.name, reason: 'matches several projects' }));
  let linked = 0;
  for (const m of matches) {
    try {
      await linkFolder(scope, m.projectId, m.key);
      linked++;
    } catch (e) {
      if (!(e instanceof InputError || e instanceof NotFoundError)) throw e;
      skipped.push({ name: m.name, reason: e.message });
    }
  }
  return { linked, skipped };
}

/**
 * Moves a folder to another project (or off any project when `projectId` is null): the computer page's "Link to project"
 * picker. Same checks as link and unlink: the folder is on one of the caller's own computers and the project is one the
 * caller can read; anyone else's is "not found".
 */
export async function relinkFolder(scope: DeviceScope, key: string, projectId: string | null): Promise<void> {
  const c = await scoped(scope);
  const f = await folderDoc(scope, key);
  if (projectId) {
    if (!(await c.projects.findOne({ _id: projectId }, { projection: { _id: 1 } }))) throw new NotFoundError('Project not found');
    await c.workerFolders.updateOne({ _id: key }, { $set: { projectId, linkedAt: new Date() } });
  } else {
    await c.workerFolders.updateOne({ _id: key }, { $set: { projectId: null, linkedAt: null } });
  }
  afterCommit(() => wake(scope.orgId, scope.userId, f.deviceId));
}

export async function unlinkFolder(scope: DeviceScope, projectId: string, key: string): Promise<void> {
  const c = await scoped(scope);
  const f = await folderDoc(scope, key);
  await c.workerFolders.updateOne({ _id: key, projectId }, { $set: { projectId: null, linkedAt: null } });
  afterCommit(() => wake(scope.orgId, scope.userId, f.deviceId));
}

export async function addJob(scope: DeviceScope, deviceId: string, job: { kind: WorkerJobDoc['kind']; sessionId?: string; folderId?: string; projectId?: string; prompt?: string; clone?: { repo: string; trusted: boolean }; dispatched?: number }): Promise<string> {
  const c = await scoped(scope);
  if (!(await c.devices.findOne({ _id: deviceId, revokedAt: null }, { projection: { _id: 1 } }))) throw new InputError('That device was revoked; add it again under Claude › Setup');
  const open = await c.workerJobs.countDocuments({ deviceId, doneAt: null });
  if (open >= 10) throw new InputError('That device has 10 jobs waiting; is its worker running?');
  const id = `j_${randomUUID()}`;
  await c.workerJobs.insertOne({ _id: id, orgId: scope.orgId, ownerId: scope.userId, deviceId, ...job, createdAt: new Date(), takenAt: null, doneAt: null });
  afterCommit(() => wake(scope.orgId, scope.userId, deviceId)); // push: the worker fetches it now, not at its next poll
  return id;
}

/** Start a new session in a linked folder. prompt: only what the person typed at Start (docs/ops/launcher.md rule 3). */
export async function startSession(scope: DeviceScope, projectId: string, key: string, prompt?: string): Promise<string> {
  const f = await folderDoc(scope, key);
  if (f.projectId !== projectId) throw new InputError('That folder is not linked to this project');
  if (f.missing) throw new InputError(`"${f.name}" was not found in the device's last scan`);
  return createStartJob(scope, f, projectId, prompt?.trim() ?? '');
}

/**
 * The session row and the start job. Also used by the dispatcher (docs/ops/dispatcher.md), which passes `dispatched`
 * (the fixed template is the prompt, never task text) and a session id it already recorded on the task.
 */
export async function createStartJob(scope: DeviceScope, f: WorkerFolderDoc, projectId: string, text: string, dispatched?: { taskId: string; sessionId: string; ref: number }): Promise<string> {
  if (text.length > MAX_PROMPT) throw new InputError(`First message is too long (max ${MAX_PROMPT} characters)`);
  const sessionId = dispatched?.sessionId ?? randomUUID();
  const c = await scoped(scope);
  const now = new Date();
  await c.workerSessions.insertOne({ _id: sessionId, orgId: scope.orgId, ownerId: scope.userId, deviceId: f.deviceId, folderId: f.folderId, projectId, state: 'starting', startedAt: now, updatedAt: now, ...(dispatched ? { dispatched: true, taskId: dispatched.taskId } : {}) });
  try {
    await addJob(scope, f.deviceId, { kind: 'start', sessionId, folderId: f.folderId, projectId, ...(text ? { prompt: text } : {}), ...(dispatched ? { dispatched: dispatched.ref } : {}) });
  } catch (err) {
    await c.workerSessions.deleteOne({ _id: sessionId }); // no orphan "starting" row when the job is refused
    throw err;
  }
  return sessionId;
}

export async function resumeSession(scope: DeviceScope, projectId: string, sessionId: string): Promise<void> {
  const c = await scoped(scope);
  const s = await sessionDoc(scope, projectId, sessionId);
  if (!(await c.workerFolders.findOne({ deviceId: s.deviceId, folderId: s.folderId, projectId }, { projection: { _id: 1 } }))) throw new InputError('That folder is no longer linked to this project; link it again first');
  // A second click, or a second tab: the record is already starting or running (as the person sees it), so a job is queued already.
  const nowState = derivedState(s);
  if (nowState === 'running') throw new InputError('That session is already running');
  if (nowState === 'starting') throw new InputError('That session is already starting; give it a moment');
  // A start or resume job still waiting for the worker (the record can read dead after 3 minutes without news, while its job is still open): a second job would start a second process.
  const openJob = await c.workerJobs.findOne({ sessionId, kind: { $in: ['start', 'resume'] }, doneAt: null }, { projection: { kind: 1 } });
  if (openJob) throw new InputError(openJob.kind === 'resume' ? 'A resume for that session is still waiting for its computer' : 'That session is already starting; give it a moment');
  // The owner says whether it may still run (a live hook row, or the computer's list says it runs): a second process would fight the first.
  if (await sessionMayRun(scope, sessionId, { deviceId: s.deviceId })) throw new InputError('That session may still be running; stop it first, then resume it');
  // H15: a session the dispatcher started stays marked when the person resumes it (Reopen all included), so its hooks keep the refusals.
  const task = s.dispatched && s.taskId ? await c.tasks.findOne({ _id: s.taskId }, { projection: { ref: 1 } }) : null;
  // A dispatched session whose task is gone (trashed or deleted) has no ref and could get no run key: it is never resumed as an ordinary one.
  if (s.dispatched && !(task && Number.isInteger(task.ref))) throw new InputError("This session was started for a task that is gone, so it can't be resumed");
  // The row is starting before the job exists: a worker woken at once asks for its run key while the row is no longer failed or dead.
  await c.workerSessions.updateOne({ _id: sessionId }, { $set: { state: 'starting', updatedAt: new Date() }, $unset: { error: '', diedAt: '' } });
  try {
    await addJob(scope, s.deviceId, { kind: 'resume', sessionId, folderId: s.folderId, projectId, ...(task && Number.isInteger(task.ref) ? { dispatched: task.ref } : {}) });
  } catch (e) {
    await c.workerSessions.updateOne({ _id: sessionId, state: 'starting' }, { $set: { state: s.state, updatedAt: s.updatedAt, ...(s.diedAt ? { diedAt: s.diedAt } : {}), ...(s.error ? { error: s.error } : {}) } });
    throw e;
  }
}

export async function stopSession(scope: DeviceScope, projectId: string, sessionId: string): Promise<void> {
  const s = await sessionDoc(scope, projectId, sessionId);
  await addJob(scope, s.deviceId, { kind: 'stop', sessionId });
}

/** Hide a finished session from the list. The doc stays (history); only stopped, failed, dead or silent ones. */
export async function removeSession(scope: DeviceScope, projectId: string, sessionId: string): Promise<void> {
  const c = await scoped(scope);
  const s = await sessionDoc(scope, projectId, sessionId);
  const st = derivedState(s);
  if (st === 'starting' || st === 'running') throw new InputError('Stop it first, then remove it');
  await c.workerSessions.updateOne({ _id: sessionId, projectId }, { $set: { hidden: true } });
}

/** Undo for removeSession: show the session in the list again. */
export async function unhideSession(scope: DeviceScope, projectId: string, sessionId: string): Promise<void> {
  const c = await scoped(scope);
  await sessionDoc(scope, projectId, sessionId);
  const r = await c.workerSessions.updateOne({ _id: sessionId, projectId }, { $unset: { hidden: '' } });
  if (!r.matchedCount) throw new NotFoundError('Session not found');
}

// ── VS Code, and reopening after a restart ───────────────────────────────────

const STALE_REPORT_MS = 6 * 3600_000;
export const DISPATCHED_NO_VSCODE = 'This session was started for a task and runs on its own key: use Resume, not VS Code';

/**
 * "Open in VS Code" for a session this computer reported (any session, not only Work OS ones). The job carries only the
 * session id: the worker reads the folder from the session's own transcript and applies the checks a resume makes
 * (inside an allowed root, at or below a folder linked to a project). Returns the job id (see jobOutcome).
 */
export async function openSessionInVscode(scope: DeviceScope, deviceId: string, sessionId: string): Promise<string> {
  const c = await scoped(scope);
  const d = await c.devices.findOne({ _id: deviceId, revokedAt: null }, { projection: { claudeSessions: 1, reopen: 1 } });
  if (!d) throw new NotFoundError('Computer not found');
  const sid = sessionId.toLowerCase();
  const known = (d.claudeSessions?.items ?? []).some(i => i.sessionId === sid) || (d.reopen?.items ?? []).some(i => i.sessionId === sid);
  if (!known) throw new NotFoundError('That session is not on this computer');
  // A dispatched run runs on its own run key only (docs/ops/dispatcher.md "Run keys"); VS Code would open it with the person's own
  // config and key. Resume opens it as a dispatched run. The worker asks the server again before it opens anything.
  if (await c.workerSessions.findOne({ _id: sid, ownerId: scope.userId, dispatched: true }, { projection: { _id: 1 } })) throw new InputError(DISPATCHED_NO_VSCODE);
  return addJob(scope, deviceId, { kind: 'vscode', sessionId: sid });
}

/** The reopen banner's two buttons. The set is the worker's own; the server only says "do it" or "forget it". */
export async function reopenAll(scope: DeviceScope, deviceId: string): Promise<string> {
  const c = await scoped(scope);
  const d = await c.devices.findOne({ _id: deviceId, revokedAt: null }, { projection: { reopen: 1 } });
  if (!d) throw new NotFoundError('Computer not found');
  if (!d.reopen?.items.length) throw new InputError('Nothing to reopen on that computer');
  const id = await addJob(scope, deviceId, { kind: 'reopen' });
  await c.devices.updateOne({ _id: deviceId }, { $unset: { reopen: '' } }); // gone from the page at once; the worker confirms with its next report
  return id;
}
export async function dismissReopen(scope: DeviceScope, deviceId: string): Promise<void> {
  const c = await scoped(scope);
  if (!(await c.devices.findOne({ _id: deviceId, revokedAt: null }, { projection: { _id: 1 } }))) throw new NotFoundError('Computer not found');
  await addJob(scope, deviceId, { kind: 'dismiss' });
  await c.devices.updateOne({ _id: deviceId }, { $unset: { reopen: '' } });
}

export type ReopenPrompt = { deviceId: string; deviceName: string; online: boolean; items: ReopenItem[] };
/** Per computer: sessions that were open before it restarted (an old report is dropped, like the session list). */
export async function reopenPrompts(scope: DeviceScope): Promise<ReopenPrompt[]> {
  const c = await scoped(scope);
  const devices = await deviceMap(scope);
  if (!devices.size) return [];
  const ds = await c.devices.find({ _id: { $in: [...devices.keys()] }, 'reopen.items.0': { $exists: true } }, { projection: { reopen: 1 } }).toArray();
  const now = Date.now();
  return ds
    .filter(d => d.reopen && now - d.reopen.at.getTime() <= STALE_REPORT_MS)
    .map(d => ({ deviceId: d._id, deviceName: devices.get(d._id)!.name, online: devices.get(d._id)!.online, items: d.reopen!.items }));
}

/** How a job went, for the toast after a tap: pending until the worker reports. Only the person's own jobs. */
export async function jobOutcome(scope: DeviceScope, jobId: string): Promise<{ done: boolean; ok?: boolean; error?: string }> {
  const c = await scoped(scope);
  const j = await c.workerJobs.findOne({ _id: jobId }, { projection: { doneAt: 1, ok: 1, error: 1 } });
  if (!j) throw new NotFoundError('Job not found');
  if (!j.doneAt) return { done: false };
  return { done: true, ok: !!j.ok, ...(j.error ? { error: friendlyError(j.error) } : {}) };
}
