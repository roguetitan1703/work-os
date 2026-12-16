import 'server-only';
import { getTask, updateTask } from '../data/tasks';
import { orgWide, type Scope } from '../scope';
import { untouchedCutoff } from '../untouched';
import { closedText } from './buttons';
import { postReply } from './recorded';
import { staleReports, type ReportTask } from './unanswered';

// Closing the bug-channel reports nobody answered: run by the alerts cron (app/api/cron/alerts/route.ts, every 15 minutes), next to the
// recurring copies. The rule is staleReports (unanswered.ts), read with the cutoff of the untouched list (lib/untouched.ts). A closed
// report is Dropped, not Done: nothing was fixed. One line goes under the reporter's post as a new reply; the bot's Recorded reply is
// not edited. At most `limit` close per run, all organizations together.

const g = globalThis as unknown as { __workosStaleBusy?: boolean };

/** The newest closedAt of any Need tied to each task: a Need answered, withdrawn or replaced is news. */
async function needClosedAt(orgId: string, taskIds: string[]): Promise<Map<string, Date>> {
  const out = new Map<string, Date>();
  if (!taskIds.length) return out;
  const needs = await (await orgWide(orgId)).needs.find({ taskId: { $in: taskIds }, closedAt: { $exists: true } }, { projection: { taskId: 1, closedAt: 1 } }).toArray();
  for (const n of needs) {
    if (!n.taskId || !n.closedAt) continue;
    const prev = out.get(n.taskId);
    if (!prev || prev < n.closedAt) out.set(n.taskId, n.closedAt);
  }
  return out;
}

export async function closeStaleReports(orgIds: string[], opts: { now?: Date; baseUrl: string; limit?: number }): Promise<{ closed: number; errors: string[] }> {
  if (g.__workosStaleBusy) return { closed: 0, errors: [] };
  g.__workosStaleBusy = true;
  const errors: string[] = [];
  let closed = 0;
  try {
    const limit = opts.limit ?? 5;
    const cutoff = untouchedCutoff((opts.now ?? new Date()).getTime());
    for (const orgId of new Set(orgIds)) {
      if (closed >= limit) break;
      try {
        const col = (await orgWide(orgId)).tasks;
        const docs = await col.find({ 'source.tracked': 'issue', status: 'Blocked', archived: false, updatedAt: { $lt: cutoff } }).sort({ updatedAt: 1 }).toArray();
        // Only where the project still has this channel with "Every post is an issue" on: else a reporter's reply is never recorded (issues.ts onChannelMessage).
        const chans = new Map((await (await orgWide(orgId)).projects.find({ 'discordChannel.everyPost': true }, { projection: { discordChannel: 1 } }).toArray()).map(p => [p._id, p.discordChannel?.channelId]));
        const closedAt = await needClosedAt(orgId, docs.map(d => d._id));
        const refs = staleReports(docs.map(d => ({ ...d, needClosedAt: closedAt.get(d._id) }) as ReportTask), cutoff);
        for (const ref of refs) {
          if (closed >= limit) break;
          const t = docs.find(d => d.ref === ref)!;
          try {
            if (t.source?.kind !== 'discord' || !t.projectId || chans.get(t.projectId) !== t.source.channelId) continue;
            const s: Scope = { userId: t.ownerId, orgId };
            // Read again just before: a comment, a Need or a line since the query keeps it open (and two runs at once close it once).
            const fresh = await getTask(s, ref);
            if (!fresh) continue;
            const again = (await needClosedAt(orgId, [fresh.id])).get(fresh.id);
            if (!staleReports([{ ...fresh, needClosedAt: again } as ReportTask], cutoff).includes(ref)) continue;
            await updateTask(s, ref, { status: 'Dropped' }, { kind: 'system' }, { note: 'Closed: no news on Discord for 7 days.' });
            closed++;
            const src = t.source;
            if (src?.kind === 'discord') {
              const id = await postReply(src.channelId, src.messageId, closedText(ref, opts.baseUrl));
              // A reply to the Closed line is a comment on the report (issues.ts recordReply reads seenIds).
              if (id) await col.updateOne({ _id: t._id }, { $push: { 'source.seenIds': { $each: [id], $slice: -300 } } } as never);
            }
          } catch (e) {
            errors.push(`stale reports #${ref}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      } catch (e) {
        errors.push(`stale reports: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } finally {
    g.__workosStaleBusy = false;
  }
  return { closed, errors };
}
