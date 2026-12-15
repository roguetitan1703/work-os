// The pure parts of "whose usage is this": the session record owns it (Groundwork S10). A Claude Code session that ran /clear has a
// new Claude Code id (cc1, then cc2) on one record (ccSessions), so the usage of both is one session under the record's account.
// lib/data/claude-usage.ts loads the records and calls these; no database here (tests/usage-session.test.mjs).

/** The part of a session record the usage needs. */
export type UsageRecord = { _id: string; accountId?: string; ccSessions: string[] };

/** What a usage row is stamped with: the record id (`ident`) when a record holds the Claude Code id, and the account: the record's when it has one, else the worker's. */
export function stampOf(records: UsageRecord[], sessionId: string, workerAcct: string): { ident?: string; acct: string } {
  const rec = records.find(r => r.ccSessions.includes(sessionId));
  if (!rec) return { acct: workerAcct };
  return { ident: rec._id, acct: rec.accountId || workerAcct };
}

/** The group a usage row belongs to in the readers: its record (ident) when stamped, else its Claude Code session id; per computer. */
export const groupKey = (d: { deviceId: string; sessionId: string; ident?: string }): string => `${d.deviceId}|${d.ident ?? d.sessionId}`;
