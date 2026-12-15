// The one answer to "has a line been posted on Discord about this report?": source.noted, set in replyOnDiscord (reply.ts).
// Pure: no server-only import, so the unit test and other callers read it as it is.

export type ReportTask = {
  ref: number;
  status?: string;
  createdAt?: string | Date;
  updatedAt?: string | Date;
  /** The task's open-Need mark (set while a Need on it is open). */
  need?: unknown;
  dependsOn?: string[];
  /** When the newest Need on it was answered, withdrawn or replaced: that is news too. */
  needClosedAt?: string | Date | null;
  source?: { kind?: string; tracked?: string; noted?: boolean } | null;
};

/** Open bug-channel reports with no line posted on Discord yet: the count, the first 5 refs and the age in days of the oldest; null when none. */
export function unansweredReports(open: ReportTask[], now: Date = new Date()): { count: number; refs: string[]; oldestDays: number } | null {
  const l = open.filter(t => t.status !== 'Done' && t.status !== 'Dropped' && t.source?.kind === 'discord' && t.source.tracked === 'issue' && !t.source.noted);
  if (!l.length) return null;
  const oldest = Math.min(...l.map(t => (t.createdAt ? new Date(t.createdAt).getTime() : now.getTime())));
  return { count: l.length, refs: [...l].sort((a, b) => a.ref - b.ref).slice(0, 5).map(t => `#${t.ref}`), oldestDays: Math.max(0, Math.floor((now.getTime() - oldest) / 86_400_000)) };
}

/**
 * Bug-channel reports to close: Blocked after a line on Discord (`source.noted`), waiting on no Need and no other task, with no change,
 * comment or Need closed since `cutoff` (the same date the untouched list uses, lib/untouched.ts). The one rule: stale.ts reads with it
 * and checks again with it before it closes anything. Returns the refs.
 */
export function staleReports(list: ReportTask[], cutoff: Date): number[] {
  return list
    .filter(
      t =>
        t.status === 'Blocked' &&
        t.source?.kind === 'discord' &&
        t.source.tracked === 'issue' &&
        !!t.source.noted &&
        !t.need &&
        !t.dependsOn?.length &&
        !!t.updatedAt &&
        new Date(t.updatedAt) < cutoff &&
        !(t.needClosedAt && new Date(t.needClosedAt) >= cutoff),
    )
    .map(t => t.ref);
}
