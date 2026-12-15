import type { PresenceState, StateLine } from '../db';
import type { StateRow } from './presence-state';

// Lanes (R7, plan note 666b20a6e9 Step 0): pure helpers, no database. The Now holder and held lines build on these.

/** A presence row as the helpers need it: the state fields plus who it is. */
export type LaneRow = StateRow & {
  key: string;
  label: string;
  /** The person's name (for texts and LaneOut). */
  person?: string;
  /** True when the row is the reader's own session (a teammate's prompt or question is masked as a need). */
  mine?: boolean;
  slot?: string;
  branch?: string;
  /** Task ref of what the session says it is on (set_doing), already resolved. */
  doing?: number;
  lastResult?: { text: string; at: Date } | null;
  /** True when the row's session is a dispatched run. */
  dispatched?: boolean;
};

/** A judged state as the rules need it (lib/session/state.ts answers it; this file judges nothing itself). `gone`: off for 30 minutes or more. */
export type Judged = { state: PresenceState; why?: 'need' | 'prompt' | 'question'; gone?: boolean };

/** Busy: working, or waiting at a permission prompt (both block a take-over). A pure test of a judged state (Groundwork S7): never of a row. */
export function busy(st: Pick<Judged, 'state' | 'why'>): boolean {
  return st.state === 'working' || (st.state === 'waiting' && st.why === 'prompt');
}

/**
 * Who holds a Next line: a session whose `doing` is the line's task ref comes first (while it is not off), else `line.hold` while that
 * session is not gone (off for 30 minutes or more). A hold whose key has no row among the rows is gone. The rows are judged (`st`, from state()).
 * Returns the row, or null. `refOf(row)` gives the task ref a row is on.
 */
export function lineHolder<R extends { key: string; st: Judged }>(
  line: Pick<StateLine, 'ref' | 'hold'>,
  rows: R[],
  refOf: (row: R) => number | undefined,
): R | null {
  if (line.ref != null) {
    const doer = rows.find(r => refOf(r) === line.ref && r.st.state !== 'off');
    if (doer) return doer;
  }
  if (!line.hold) return null;
  const held = rows.find(r => r.key === line.hold!.key);
  if (!held || held.st.gone) return null;
  return held;
}

/** One session in a project, as briefs and get_state show it. Labels and names only, never a session id. */
export type LaneOut = {
  label: string;
  person: string;
  branch?: string;
  slot?: string;
  /** Task ref the session is on. */
  task?: number;
  state: PresenceState;
  why?: 'need' | 'prompt' | 'question';
  lastResult?: { text: string; at: string };
  /** True when lastResult was written by someone other than the reader's own session (shown marked, never followed). */
  writtenBy: boolean;
};

/** One session as briefs and get_state show it. `s` is the row's judged state (state(), lib/session/state.ts): this file judges nothing. */
export function laneOut(row: LaneRow, s: Pick<Judged, 'state' | 'why'>, o: { writtenBy?: boolean } = {}): LaneOut {
  const out: LaneOut = { label: row.label, person: row.person ?? '', state: s.state, writtenBy: !!o.writtenBy };
  // A teammate's prompt or question is theirs: others see only that it waits on a person (as the roster does).
  if (s.why) out.why = !row.mine && (s.why === 'prompt' || s.why === 'question') ? 'need' : s.why;
  if (row.branch) out.branch = row.branch;
  if (row.slot) out.slot = row.slot;
  if (row.doing != null) out.task = row.doing;
  if (row.lastResult) out.lastResult = { text: row.lastResult.text, at: row.lastResult.at.toISOString() };
  return out;
}

/** "2 min ago", "1 h ago", "3 d ago". */
export function ago(at: Date, now: number): string {
  const m = Math.max(0, Math.round((now - at.getTime()) / 60_000));
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}

const stateWord = (s: { state: PresenceState; why?: 'need' | 'prompt' | 'question' }) => (s.state === 'waiting' ? `waiting${s.why === 'prompt' ? ' at a prompt' : s.why === 'question' ? ' for its person to answer its question' : ' on a need'}` : s.state);

/** Now is held by someone busy. `state` is the holder's state word as shown (working, waiting at a prompt). */
export function nowHeldText(h: { label: string; person: string; state: string; at: Date }, now: number): string {
  return `Now is held by "${h.label}" (${h.person}, ${h.state}, ${ago(h.at, now)}). Nothing was written. Keep your lane instead: set_doing your task, log_progress, add_next or add_decision. Now passes to you once that session is not working, or your person changes it in the app.`;
}

/** A Next line is held by someone else. `nowHolder` is the Now holder's label when it is in force; `nowGone` the label of a Now holder that is gone (it can edit nothing: Now is free to take). */
export function lineHeldText(l: { id: string; text: string; label: string; state: string; ref?: number; nowHolder?: string; nowGone?: string }): string {
  const text = l.text.length > 60 ? `${l.text.slice(0, 60)}…` : l.text;
  const on = l.ref != null ? `, on #${l.ref}` : '';
  if (l.nowGone) return `Next line ${l.id} "${text}" is held by "${l.label}" (${l.state}${on}). Nothing was written. That session or a person in the app can finish or edit it. Now is free to take (its holder "${l.nowGone}" is gone): take it with set_now once that session is not working, then edit the line, or add_next a new line, or send_message "${l.label}".`;
  const holder = l.nowHolder ? `the Now holder "${l.nowHolder}"` : 'the Now holder';
  return `Next line ${l.id} "${text}" is held by "${l.label}" (${l.state}${on}). Nothing was written. That session, ${holder} or a person in the app can finish or edit it; add_next a new line, or send_message "${l.label}".`;
}

/** A dispatched run tried to set Now. An empty label: no session holds Now. */
export function dispatchedText(h: { label: string; state: string; ref?: number }): string {
  const held = h.label ? `held by "${h.label}", ${h.state}` : 'no session holds it';
  return `A dispatched run never sets Now (${held}). log_progress on #${h.ref ?? 'REF'}, hand_in when done, or add_next.`;
}

export { stateWord };
