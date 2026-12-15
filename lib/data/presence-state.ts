import type { PresenceState } from '../db';

// The one function that says what state a session is in (docs/flows/agent-system.md section 11; plan H6 D4).
// Pure: no database, no server-only import, so tests and the client can use it. state() in
// lib/session/state.ts calls it with the evidence it loads; the callers still listed in docs/ARCHITECTURE.md (alive row) call it directly.
//
// A row that a Claude Code hook reports on has `activity` (state and time of the last event the server accepted):
//   endedAt, activity off, or the worker daemon reporting the process stopped -> off at once
//   a session is alive while the daemon says its process runs, or while something was heard from it in the last 30 minutes:
//   its last hook event, or its last sign of life (lastSeen: a call it made, or the idle wait that refreshes it each minute)
//   working               -> working while its last event is under 10 min old, else idle (alive) or off
//   working, open (tool-start: a Bash or PowerShell call began and has not ended, as far as the hook knows; hook protocol 4)
//                         -> working for up to 2 hours since the event, daemon or not (hooks review H2: a lost end event, or a
//                            subagent's call before the gate, must not keep a session working for ever); after that the rules above apply. Any later event (tool, stop, end, prompt, notify) replaces activity and clears open.
//   waiting at a prompt   -> waiting (why: prompt) while alive, else off
//   on / idle             -> an open Need makes it waiting (why: need); else on / idle while alive, else off
// A row with no `activity` and hook protocol 3 or more is idle while alive (never Working), for every caller; the daemon's 'running' only keeps it from off.
// A row with no `activity` (claude.ai chat, API, an old hook, a WORK_OS_KEY hook) keeps the call-based rules:
//   off after 30 quiet minutes unless the daemon says it runs; an open Need -> waiting; seen in the last 10 minutes
//   -> working, else idle.

export const WORKING_MIN = 10;
export const GONE_MIN = 30;
/** How long a running tool (activity.open) keeps a session working, whatever the daemon says. */
export const OPEN_TOOL_MIN = 120;

/** What the worker daemon's fresh session list says about the process: running, stopped, or nothing known (no fresh list, or not listed). */
export type DaemonSays = 'running' | 'stopped' | 'unknown';

export type StateRow = {
  lastSeen: Date;
  activity?: { state: PresenceState; at: Date; why?: 'prompt' | 'question'; open?: boolean } | null;
  endedAt?: Date | null;
  /** The hook protocol the session signed in with (presence.hook). From 3 on, a hook row with no activity is idle, never Working. */
  hook?: number;
  /** Claude Code over OAuth that matched no hook session (presence.unlinked): it reports no events, so it is never Working. */
  unlinked?: boolean;
};

/** Why a session is off: it ended (endedAt, or its last event was the end), the worker's current list says its process is not running, or only quiet time (30 minutes with no word). */
export type OffBy = 'end' | 'stopped' | 'silent';
export type StateResult = {
  state: PresenceState;
  /** Only for waiting. */
  why?: 'need' | 'prompt' | 'question';
  /** When the state began: activity.at, else lastSeen. */
  since: Date;
  /** Only for off. */
  offBy?: OffBy;
  /** Off, and the newest of lastSeen, activity.at and endedAt is GONE_MIN old or older (goneFor30 in lib/data/pickup.ts, copied here; pickup.ts's copy goes in S7). */
  gone: boolean;
};

/** A device's session list older than this says nothing about whether a process still runs, unless the device's worker holds a stream now. */
export const DAEMON_FRESH_MS = 5 * 60_000;
/** The one freshness rule for the worker's list (lib/session/state.ts loads it): current while the worker holds a stream now, or while the list is younger than DAEMON_FRESH_MS. */
export function listCurrent(listAt: Date, connected: boolean, now: number): boolean {
  return connected || now - listAt.getTime() <= DAEMON_FRESH_MS;
}

/** How soon a message reaches a session: inside its turn or a wait it holds open (now), at its next turn (next-turn), or only when it starts again (no). */
export type Reachable = 'now' | 'next-turn' | 'no';
export function reachableOf(state: PresenceState, pollOpen: boolean): Reachable {
  if (state === 'off') return 'no';
  return state === 'working' || pollOpen ? 'now' : 'next-turn';
}

/**
 * A row with hook protocol 3 or more and no `activity` is idle while alive, never Working (piece D), for every caller.
 * `polling`: a wait for this session on this row's project is open right now (lib/live.ts pollStart), so the process runs: a row with no
 * activity is idle and alive, and a worker list saying 'stopped' does not make it off (an end event or endedAt still does).
 */
export function presenceState(row: StateRow, o: { now: number; daemon?: DaemonSays; needs?: boolean; polling?: boolean }): StateResult {
  const r = judge(row, o);
  if (r.state !== 'off') return { ...r, gone: false };
  const daemon = o.daemon ?? 'unknown';
  const offBy: OffBy = row.endedAt || row.activity?.state === 'off' ? 'end' : daemon === 'stopped' ? 'stopped' : 'silent';
  const newest = Math.max(row.lastSeen.getTime(), row.activity?.at.getTime() ?? 0, row.endedAt?.getTime() ?? 0);
  return { ...r, offBy, gone: o.now - newest >= GONE_MIN * 60_000 };
}

function judge(row: StateRow, o: { now: number; daemon?: DaemonSays; needs?: boolean; polling?: boolean }): Omit<StateResult, 'gone' | 'offBy'> {
  const daemon = o.daemon ?? 'unknown';
  const a = row.activity ?? null;
  const since = a ? a.at : row.lastSeen;
  // An open wait for this very session proves its process runs: a worker list saying 'stopped' (it may be a moment behind) does not beat it.
  if (row.endedAt || a?.state === 'off' || (daemon === 'stopped' && !o.polling)) return { state: 'off', since };
  if (!a) {
    if (o.polling) return o.needs ? { state: 'waiting', why: 'need', since } : { state: 'idle', since };
    const ageMin = (o.now - row.lastSeen.getTime()) / 60_000;
    if (ageMin > GONE_MIN && daemon !== 'running') return { state: 'off', since };
    if (o.needs) return { state: 'waiting', why: 'need', since };
    if (row.unlinked) return { state: 'idle', since };
    // A row of a current hook (3 and up) reports its work as events: with none it is open but idle, whatever its last call was.
    if ((row.hook ?? 0) >= 3) return { state: 'idle', since };
    return { state: ageMin <= WORKING_MIN ? 'working' : 'idle', since };
  }
  const ageMin = (o.now - a.at.getTime()) / 60_000;
  const quietMin = (o.now - Math.max(a.at.getTime(), row.lastSeen.getTime())) / 60_000;
  const alive = daemon === 'running' || !!o.polling || quietMin <= GONE_MIN;
  if (a.state === 'waiting') return alive ? { state: 'waiting', why: a.why ?? 'need', since } : { state: 'off', since }; // question: a stop that asked its person (presence.ts recordState)
  if (a.state === 'working') {
    if (ageMin <= WORKING_MIN) return { state: 'working', since };
    if (a.open && ageMin <= OPEN_TOOL_MIN) return { state: 'working', since };
    return alive ? { state: 'idle', since } : { state: 'off', since };
  }
  if (!alive) return { state: 'off', since };
  if (o.needs) return { state: 'waiting', why: 'need', since };
  return { state: 'idle', since }; // on (started, no prompt yet) and idle are one state: open, not working
}

export type ClaimRow = { _id: string; userId?: string; machine: string; ccSession?: string | null; session?: string | null; endedAt?: Date | null; lastSeen: Date };
const ccKey = (r: ClaimRow) => ((r.ccSession ?? r.session) ? `${r.userId ?? ''}|${r.machine}:${r.ccSession ?? r.session}` : '');

/**
 * Several rows can share one Claude session (a project move, a restart). The daemon's 'running' and its subagents belong to the
 * newest open row only; the older ones are judged by their own events. 'stopped' still ends them all. `all` is every row of the
 * person for those sessions, whatever the project or who may read it (the owner is picked among them); `shown` is what the caller
 * lists. A shown row that is not the owner loses 'running' and its subagents even when the owner is not shown.
 */
export function claimDaemon<R extends ClaimRow>(all: ClaimRow[], shown: R[], says: Map<string, DaemonSays>, subs: Map<string, number>): { row: R; daemon: DaemonSays; subagents: number }[] {
  const owner = new Map<string, ClaimRow>();
  for (const r of [...all, ...shown]) { // the shown rows are candidates too: a row older than the window `all` was read for still owns its process
    const k = ccKey(r);
    if (!k || r.endedAt) continue;
    const o = owner.get(k);
    if (!o || r.lastSeen.getTime() > o.lastSeen.getTime() || (r.lastSeen.getTime() === o.lastSeen.getTime() && r._id > o._id)) owner.set(k, r);
  }
  return shown.map(row => {
    const k = ccKey(row);
    const dk = k && `${row.machine}:${row.ccSession ?? row.session}`;
    let daemon: DaemonSays = (dk && says.get(dk)) || 'unknown';
    let subagents = (dk && subs.get(dk)) || 0;
    if (k && !row.endedAt && owner.get(k)?._id !== row._id) {
      if (daemon === 'running') daemon = 'unknown';
      subagents = 0;
    }
    return { row, daemon, subagents };
  });
}

/** What the hook reports (POST /api/agent/event). The server decides the state from the event; the hook never sends one. */
export const EVENT_NAMES = ['prompt', 'tool', 'tool-start', 'notify', 'stop', 'end', 'result'] as const;
export type EventName = (typeof EVENT_NAMES)[number];
export const EVENT_KINDS = ['permission_prompt', 'idle_prompt', 'elicitation_dialog', 'auth_success', 'other'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** The state an event puts a session in, or null for an event that changes nothing (other notification kinds). */
export function eventState(ev: { event: EventName; kind?: EventKind }): { state: PresenceState; why?: 'prompt' } | null {
  switch (ev.event) {
    case 'prompt':
    case 'tool':
    case 'tool-start': // a Bash or PowerShell call began: working, and recordEvent marks it open (a long call sends no event until it ends)
      return { state: 'working' };
    case 'stop':
      return { state: 'idle' };
    case 'end':
      return { state: 'off' };
    case 'result': // a subagent's last message (Lanes step 3): the lane result only, never a state or a sign of life
      return null;
    case 'notify':
      if (ev.kind === 'permission_prompt' || ev.kind === 'elicitation_dialog') return { state: 'waiting', why: 'prompt' };
      if (ev.kind === 'idle_prompt') return { state: 'idle' };
      return null;
  }
}

// Last active and Quiet (the Sessions list, roster.ts; Om 21 Nov). Last active is the last prompt, tool use or turn end
// (activeAt, written by recordEvent), or a fresh start (startup, clear, compact, a pick-up). Opening or resuming an old session
// and the idle wait refreshing lastSeen each minute are not activity. A row with no hook (claude.ai chat, API) is active at each call.
// An idle session with no activity for over 2 hours is quiet: left out of the default list. Display only (routing and leadOf unchanged):
// messages and wakes treat it as idle.

export const QUIET_MIN = 120;

export type ActiveRow = { lastSeen: Date; activity?: { state: PresenceState; at: Date } | null; activeAt?: Date; promptAt?: Date; createdAt?: Date };

/**
 * When the session last did something: the newest of activeAt, the last prompt and a working event. Rows from before activeAt
 * also count an idle event (their last turn end); with none of these, when the row was made.
 */
export function lastActive(row: ActiveRow): Date {
  if (!row.activity) return row.lastSeen;
  const a = row.activity;
  const counts = a.state === 'working' || (!row.activeAt && a.state === 'idle');
  const t = Math.max(row.activeAt?.getTime() ?? 0, row.promptAt?.getTime() ?? 0, counts ? a.at.getTime() : 0);
  return t > 0 ? new Date(t) : (row.createdAt ?? row.lastSeen);
}

/** Idle and nothing done for over 2 hours. */
export function isQuiet(state: PresenceState, row: ActiveRow, now: number): boolean {
  return (state === 'idle' || state === 'on') && now - lastActive(row).getTime() > QUIET_MIN * 60_000;
}

/** A session a computer lists but no hook row reports on (a `claude -p` run, an Agent SDK run, a PC whose worker runs without hooks) reads Working while its process runs and it was active under this long ago. */
export const LISTED_WORKING_MS = 2 * 60_000;

/** The word for a listed session with no hook row. */
export type ListedWord = 'working' | 'idle' | 'quiet' | 'off';

/**
 * The state of a session that a computer's list shows and no hook row reports on (re-exported by lib/session/state.ts, the owner). `it` is the list
 * item: `daemon` (running, stopped, or unknown when the computer has no word), `lastActiveAt` (the transcript's last write) and `subagents`.
 * The list's own age decides whether its word counts (listCurrent). Working only while the list is current, the process runs, and it was active under
 * LISTED_WORKING_MS ago (or its subagents run); otherwise the rules of presenceState apply to a row with no events: off when stopped, idle while
 * alive, quiet after 2 hours, off after 30 silent minutes.
 */
export function listedState(it: { daemon: DaemonSays; lastActiveAt: Date; subagents: number }, o: { now: number; listAt: Date; connected?: boolean }): ListedWord {
  const current = listCurrent(o.listAt, !!o.connected, o.now);
  const daemon: DaemonSays = current ? it.daemon : 'unknown';
  const row = { lastSeen: it.lastActiveAt, unlinked: true };
  const st = presenceState(row, { now: o.now, daemon }).state;
  if (st === 'off') return 'off';
  const fresh = o.now - it.lastActiveAt.getTime() < LISTED_WORKING_MS;
  if (daemon === 'running' && (it.subagents > 0 || fresh)) return 'working';
  // Lead ruling, S8 review 2: an unknown listed item (no process evidence: an Agent SDK or outside `claude -p` run) with a fresh transcript (or running subagents) on a current list reads Working. A stale list never does.
  if (current && daemon === 'unknown' && (fresh || it.subagents > 0)) return 'working';
  return isQuiet(st, row, o.now) ? 'quiet' : 'idle';
}

/** The word of a judged session on the pages (Claude page, Sessions, Today): state()'s word, with quiet for an idle one nothing happened in for 2 hours; a session whose subagents run reads as working, as on the roster. */
export function wordOf(row: ActiveRow, st: { state: PresenceState; subagents: number }, now: number): 'working' | 'waiting' | 'idle' | 'quiet' | 'off' {
  if (st.state === 'off') return 'off';
  if (st.state === 'waiting') return 'waiting';
  if (st.state === 'working' || st.subagents > 0) return 'working';
  return isQuiet(st.state, row, now) ? 'quiet' : 'idle';
}
