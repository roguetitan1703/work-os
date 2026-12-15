import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';

// Push (docs/ops/multi-user.md "As built: phase 5 push"). Open pages and workers hold one Server-Sent Events stream each
// (app/api/stream, app/api/worker/stream). This is the in-process hub behind them:
//
//   hint(orgId, audience, topic)   "refresh <topic>" to the pages of the people in audience. Called by the data door
//                                  (lib/scope.ts) after every write, with the people who can read what changed.
//   wake(orgId, userId, deviceId?) "poll now" to that person's workers (or one computer of theirs).
//   closeFor / closeDevice         a removed member's streams, a revoked computer's streams.
//
// Limits: a person holds at most PAGE_CAP page streams and a computer WORKER_CAP worker streams; a new one past that
// closes the oldest (bye 'limit'). A person or computer just closed cannot register for CLOSED_HOLD_MS, so a stream
// that passed its check just before the removal and registers just after it is refused.
//
// Events carry no data: a topic name (tasks, projects, notes, claude, inbox, review) and whether the change was the
// person's own. Pages fetch the page again through the normal, checked path; workers poll /api/worker/jobs.
// One process holds every stream (one EC2 server): with more than one instance this needs a shared bus.

export type Topic = 'tasks' | 'projects' | 'notes' | 'claude' | 'inbox' | 'review';
/** Who gets a hint: everyone in the organization ('*'), or these people. */
export type Audience = '*' | ReadonlySet<string>;

type Conn = {
  id: number;
  kind: 'page' | 'worker';
  orgId: string;
  userId: string;
  deviceId?: string;
  send: (event: string, data: unknown) => void;
  close: (reason?: 'closed' | 'limit' | 'ttl') => void;
  /** Hints waiting for the next flush: topic -> every write was this person's own. */
  pending?: Map<Topic, boolean>;
  timer?: ReturnType<typeof setTimeout>;
};

type Waiter = { id: number; key: string; done: (r: 'signal' | 'timeout' | 'bumped' | 'refused') => void };
type Poll = { open: number; closedAt: number };
type Hub = { conns: Map<number, Conn>; next: number; closed: Map<string, number>; waiters: Map<string, Waiter>; nextWaiter: number; polls: Map<string, Poll>; sent: Map<string, number> };
// On globalThis: route handlers, actions and pages can each load their own copy of this module in one process.
const g = globalThis as unknown as { __workosLive?: Hub };
const hub: Hub = (g.__workosLive ??= { conns: new Map(), next: 1, closed: new Map(), waiters: new Map(), nextWaiter: 1, polls: new Map(), sent: new Map() });
hub.closed ??= new Map();
hub.waiters ??= new Map();
hub.nextWaiter ??= 1;
hub.polls ??= new Map();
hub.sent ??= new Map();

export const PAGE_CAP = 10;
export const WORKER_CAP = 2;
const CLOSED_HOLD_MS = 30_000;

const memberKey = (orgId: string, userId: string) => `u:${orgId}:${userId}`;
const deviceKey = (deviceId: string) => `d:${deviceId}`;

function hold(key: string): void {
  const now = Date.now();
  for (const [k, at] of hub.closed) if (now - at > CLOSED_HOLD_MS) hub.closed.delete(k);
  hub.closed.set(key, now);
}
const held = (key: string): boolean => {
  const at = hub.closed.get(key);
  return at !== undefined && Date.now() - at <= CLOSED_HOLD_MS;
};

/** Hints that arrive close together go out as one (a batch of 50 writes is one refresh). */
const COALESCE_MS = 250;

/** Adds a stream; null when its person or computer was closed moments ago (the caller ends it with bye 'closed'). */
export function register(c: Omit<Conn, 'id'>): (() => void) | null {
  if (held(memberKey(c.orgId, c.userId)) || (c.deviceId && held(deviceKey(c.deviceId)))) return null;
  // Past the cap the oldest go (Map order is open order). Pages count per person across organizations.
  const same = [...hub.conns.values()].filter(x =>
    c.kind === 'page' ? x.kind === 'page' && x.userId === c.userId : x.kind === 'worker' && x.deviceId === c.deviceId,
  );
  const cap = c.kind === 'page' ? PAGE_CAP : WORKER_CAP;
  for (const old of same.slice(0, Math.max(0, same.length - cap + 1))) old.close('limit');
  const conn: Conn = { ...c, id: hub.next++ };
  hub.conns.set(conn.id, conn);
  return () => {
    if (conn.timer) clearTimeout(conn.timer);
    hub.conns.delete(conn.id);
  };
}

// When a hint last went out (server clock), per organization (a hint for everyone, or any write nobody was listening for) and per person.
// A page's first stream asks "was there one after my render?" (missedSince); the answer needs no open stream at the time of the hint.
const SENT_KEEP_MS = 2 * 60 * 60_000;
// The marks are swept at most once a minute. `?since=` is answered exactly only for a render stamp this recent (an older one always says missed, so probing it
// reveals nothing about when a write happened). The server compares with a second of slack below the stamp: the page takes its stamp before its reads.
const SWEEP_MS = 60_000;
const EXACT_SINCE_MS = 5 * 60_000;
const SINCE_MARGIN_MS = 1000;
let lastSweep = 0;
const START_MS = Date.now() - (typeof process !== 'undefined' && typeof process.uptime === 'function' ? process.uptime() * 1000 : 0);
const orgSent = (orgId: string) => `o:${orgId}`;
const userSent = (orgId: string, userId: string) => `p:${orgId}:${userId}`;
function markSent(keys: string[]): void {
  const now = Date.now();
  if (now - lastSweep > SWEEP_MS) {
    lastSweep = now;
    for (const [k, at] of hub.sent) if (now - at > SENT_KEEP_MS) hub.sent.delete(k);
  }
  for (const k of keys) hub.sent.set(k, now);
}
/** A write that nobody had a page open for: no audience was worked out, so every page of the organization may have missed it. */
export function noteWrite(orgId: string): void {
  markSent([orgSent(orgId)]);
}
/** Did a hint for this person go out at or after `since` (ms, the server's clock when the page was rendered)? Also true when `since` predates the server process or what the hub remembers. */
export function missedSince(orgId: string, userId: string, since: number): boolean {
  if (!Number.isFinite(since) || since < Math.max(START_MS, Date.now() - EXACT_SINCE_MS)) return true;
  return [orgSent(orgId), userSent(orgId, userId)].some(k => (hub.sent.get(k) ?? 0) >= since - SINCE_MARGIN_MS);
}

/** Who in this organization has a page open. A write with nobody listening works out no audience (it only marks the organization, see noteWrite). */
export function pageUsers(orgId: string): Set<string> {
  const out = new Set<string>();
  for (const c of hub.conns.values()) if (c.kind === 'page' && c.orgId === orgId) out.add(c.userId);
  return out;
}

export function hint(orgId: string, audience: Audience, topic: Topic, writer?: string | null): void {
  markSent(audience === '*' ? [orgSent(orgId)] : [...audience].map(u => userSent(orgId, u)));
  for (const c of hub.conns.values()) {
    if (c.kind !== 'page' || c.orgId !== orgId) continue;
    if (audience !== '*' && !audience.has(c.userId)) continue;
    const own = !!writer && writer === c.userId;
    const p = (c.pending ??= new Map());
    p.set(topic, p.has(topic) ? p.get(topic)! && own : own);
    c.timer ??= setTimeout(() => {
      c.timer = undefined;
      const out = c.pending;
      c.pending = undefined;
      for (const [t, self] of out ?? []) c.send('hint', self ? { t, s: 1 } : { t });
    }, COALESCE_MS);
  }
}

/** Tell a person's workers to poll now (deviceId: only that computer). */
export function wake(orgId: string, userId: string, deviceId?: string): void {
  for (const c of hub.conns.values()) {
    if (c.kind !== 'worker' || c.orgId !== orgId || c.userId !== userId) continue;
    if (deviceId && c.deviceId !== deviceId) continue;
    c.send('jobs', {});
  }
}

/**
 * Idle Claude Code sessions waiting for a message (POST /api/agent/wait): one waiter per session key, at most WAITER_CAP in
 * all, WAITER_PER_USER for one person. A new waiter for a session answers the old one 'bumped' (a session has one hook waiting at
 * a time); past either cap the new waiter is 'refused' (nobody else's waiter is ended). Signals carry a session key and no data: the waiter reads the database itself, through its own door.
 */
export const WAITER_CAP = 500;
export const WAITER_PER_USER = 20;
const waitKey = (orgId: string, sessionKey: string) => `${orgId}|${sessionKey}`;

/** Resolves 'signal' when signalSessions names this session, 'timeout' after `ms`, 'bumped' when a newer waiter took its place, 'refused' at once past a cap. */
export function waitFor(orgId: string, sessionKey: string, ms: number): Promise<'signal' | 'timeout' | 'bumped' | 'refused'> {
  const key = waitKey(orgId, sessionKey);
  hub.waiters.get(key)?.done('bumped');
  const mine = `${orgId}|${sessionKey.split(':')[0]}:`;
  if (hub.waiters.size >= WAITER_CAP || [...hub.waiters.keys()].filter(k => k.startsWith(mine)).length >= WAITER_PER_USER) return Promise.resolve('refused');
  return new Promise(resolve => {
    const id = hub.nextWaiter++;
    const timer = setTimeout(() => w.done('timeout'), Math.max(0, ms));
    const w: Waiter = {
      id,
      key,
      done: r => {
        clearTimeout(timer);
        if (hub.waiters.get(key)?.id === id) hub.waiters.delete(key);
        resolve(r);
      },
    };
    hub.waiters.set(key, w);
  });
}

/** A poll belongs to the row of the session on one project (a session on several projects has a row each; only the polled one is reachable now). */
const pollKey = (orgId: string, sessionKey: string, projectId?: string | null) => `${waitKey(orgId, sessionKey)}|${projectId ?? ''}`;

/** How long a poll that just ended still counts as open: the hook asks again at once after an answer. */
export const POLL_GRACE_MS = 5_000;

/**
 * The wait route's poll record (lib/session/state.ts reachable): a session whose wait is being served by this process. Written at the
 * route's entry, ended in its finally, so it also covers the gaps between the route's loop steps that hub.waiters does not. A second
 * poll for the same key counts separately. Never stored in the database. Returns the function that ends this poll (once).
 */
export function pollStart(orgId: string, sessionKey: string, projectId?: string | null): () => void {
  const key = pollKey(orgId, sessionKey, projectId);
  const p = hub.polls.get(key) ?? { open: 0, closedAt: 0 };
  p.open++;
  hub.polls.set(key, p);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const q = hub.polls.get(key);
    if (!q) return;
    q.open = Math.max(0, q.open - 1);
    q.closedAt = Date.now();
    const cutoff = q.closedAt - POLL_GRACE_MS;
    for (const [k, v] of hub.polls) if (v.open === 0 && v.closedAt < cutoff) hub.polls.delete(k);
  };
}

/** Is a wait poll open for this session, or was one closed less than POLL_GRACE_MS ago? */
export function pollOpen(orgId: string, sessionKey: string, projectId?: string | null, now: number = Date.now()): boolean {
  const p = hub.polls.get(pollKey(orgId, sessionKey, projectId));
  return !!p && (p.open > 0 || now - p.closedAt < POLL_GRACE_MS);
}

/** Tell these sessions (keys: userId:session) of an organization that something may be waiting for them. */
export function signalSessions(orgId: string, keys: readonly string[]): void {
  for (const k of keys) hub.waiters.get(waitKey(orgId, k))?.done('signal');
}

/**
 * Shutdown (SIGTERM): every pending wait answers 'bumped' (the route says `again`; the hook asks the new server) and every
 * stream ends with bye 'ttl' (clients reconnect), so nothing long-lived holds the old process open until systemd kills it.
 * Next (node_modules/next/dist/docs/01-app/02-guides/self-hosting.md, "Graceful shutdowns"; start-server.js) closes the server
 * and exits on SIGTERM itself, so this never calls process.exit.
 */
export function releaseAll(): void {
  for (const w of [...hub.waiters.values()]) w.done('bumped');
  for (const c of [...hub.conns.values()]) c.close('ttl');
}
const sig = globalThis as unknown as { __workosLiveSigterm?: boolean };
if (!sig.__workosLiveSigterm && typeof process !== 'undefined' && typeof process.on === 'function' && process.env.NEXT_RUNTIME !== 'edge') {
  sig.__workosLiveSigterm = true; // once per process, whichever copy of this module loads first
  process.on('SIGTERM', releaseAll);
}

/** Idle sessions waiting right now (tests and the status panel). */
export const waiterCount = (): number => hub.waiters.size;

/** Close every stream of a person in an organization (removed member): pages and workers. */
export function closeFor(orgId: string, userId: string): number {
  hold(memberKey(orgId, userId));
  let n = 0;
  for (const c of [...hub.conns.values()]) {
    if (c.orgId !== orgId || c.userId !== userId) continue;
    c.close();
    n++;
  }
  return n;
}

/** Close a computer's streams (revoked). */
export function closeDevice(deviceId: string): void {
  hold(deviceKey(deviceId));
  for (const c of [...hub.conns.values()]) if (c.kind === 'worker' && c.deviceId === deviceId) c.close();
}

/** Computers whose worker holds a stream right now (shown online, their last report counts as current). */
export function connectedDevice(deviceId: string): boolean {
  for (const c of hub.conns.values()) if (c.kind === 'worker' && c.deviceId === deviceId) return true;
  return false;
}

/** Counts for the status panel and tests. */
export function liveCounts(): { pages: number; workers: number } {
  let pages = 0;
  let workers = 0;
  for (const c of hub.conns.values()) {
    if (c.kind === 'page') pages++;
    else workers++;
  }
  return { pages, workers };
}

// Writes inside quietly() send no hints (a worker's heartbeat: reportStatus decides itself what is worth one).
const quiet = new AsyncLocalStorage<true>();
export const quietly = <T>(fn: () => T): T => quiet.run(true, fn);
export const isQuiet = (): boolean => quiet.getStore() === true;
