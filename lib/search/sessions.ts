import 'server-only';
import { state as sessionStates } from '../session/state';
import type { PresenceState } from '../db';
import { matchesAll, tierOf, type Hit, type KindResult } from './match';
import { join, ms, projectName, result, type Ctx } from './context';

const WORD: Record<PresenceState, string> = { on: 'On', working: 'Working', waiting: 'Waiting', idle: 'Idle', off: 'Off' };
/** Session rows read (the newest; rows are kept a week). */
const ROWS = 300;

/**
 * Sessions (the agents' presence rows, placed like their project): label, project, branch, machine, the task in hand and
 * the last result line. Live first. The task in hand is read again through the door, so its title shows only to people
 * who can read the task.
 */
export async function searchSessions(ctx: Ctx): Promise<KindResult> {
  const { c, query, s } = ctx;
  const { words } = query;
  if (!words.length) return { hits: [], count: 0 };
  const rows = await c.presence.find({}).sort({ lastSeen: -1 }).limit(ROWS).toArray();
  const doingIds = [...new Set(rows.map(r => r.doing?.taskId).filter((x): x is string => !!x))];
  const tasks = doingIds.length ? ((await c.tasks.find({ _id: { $in: doingIds } }, { projection: { ref: 1, title: 1 } }).toArray()) as { _id: string; ref: number; title: string }[]) : [];
  const taskOf = new Map(tasks.map(t => [t._id, t]));
  const now = Date.now();
  const found: { r: (typeof rows)[number]; task: { ref: number; title: string } | undefined; machine: string; project: string; label: string }[] = [];
  for (const r of rows) {
    const task = r.doing ? taskOf.get(r.doing.taskId) : undefined;
    const machine = r.machineName ?? r.machine;
    const project = projectName(ctx, r.projectId);
    const label = r.label || 'Session';
    const mineRow = r.userId === s.userId; // a session's last line is its owner's alone
    if (!matchesAll([label, project, r.branch, machine, task?.title, task ? `#${task.ref}` : null, mineRow ? r.lastResult?.text : null], words)) continue;
    found.push({ r, task, machine, project, label });
  }
  // The state is asked only for the rows that matched.
  const sts = found.length ? await sessionStates(s.orgId, found.map(f => f.r), { now }) : new Map();
  const hits: Hit[] = [];
  for (const { r, task, machine, project, label } of found) {
    const mineRow = r.userId === s.userId;
    const st: PresenceState = sts.get(r._id)?.state ?? 'off';
    hits.push({
      kind: 'sessions',
      id: r._id,
      title: label,
      meta: join(task && `#${task.ref} ${task.title}`, r.branch, machine),
      snippet: mineRow && r.lastResult?.text ? r.lastResult.text.slice(0, 140) : undefined,
      right: join(project, WORD[st]),
      href: r.projectId ? `/projects/${encodeURIComponent(r.projectId)}` : '/claude',
      tier: tierOf(label, query),
      open: st !== 'off',
      mine: r.userId === s.userId,
      at: ms(r.lastSeen),
    });
  }
  return result(ctx, hits, 0);
}
