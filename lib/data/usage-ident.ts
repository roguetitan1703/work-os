// The pure parts of "whose usage is this": the session record owns it (Groundwork S10). A Claude Code session that ran /clear has a
// new Claude Code id (cc1, then cc2) on one record (ccSessions), so the usage of both is one session. The account is the worker's, per line
// (S10 review, 15 Dec: nothing writes a record's accountId, so the record is not asked for it).
// lib/data/claude-usage.ts loads the records and calls these; no database here (tests/usage-session.test.mjs).

/** The part of a session record the usage needs. */
export type UsageRecord = { _id: string; ccSessions: string[] };

/** What a usage row is stamped with: the record id (`ident`) when a record holds the Claude Code id. The account stays the worker's (its `acct` on each line). */
export function stampOf(records: UsageRecord[], sessionId: string): { ident?: string } {
  const rec = records.find(r => r.ccSessions.includes(sessionId));
  return rec ? { ident: rec._id } : {};
}

/** The group a usage row belongs to in the readers: its record (ident) when stamped, else its Claude Code session id; per computer. */
export const groupKey = (d: { deviceId: string; sessionId: string; ident?: string }): string => `${d.deviceId}|${d.ident ?? d.sessionId}`;
