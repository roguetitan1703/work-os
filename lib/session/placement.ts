import 'server-only';
import { closeLeftBehind, reopenLeftBehind, restoreDoing, touchIdentity } from '../agent-sessions';
import type { AgentIdentityDoc } from '../db';
import { scoped, type Scope } from '../scope';

/**
 * The project a session record says it is on, while its person can still read it; null when it has none or they cannot. Nothing is stored:
 * the folder decides a session's project only when it enters one (the start route, start_work), and after that this stands until the
 * session enters another project or its person can no longer read this one. Every hook route acts on this answer (authAgentToken).
 */
export async function placementOf(s: Scope, rec: { projectId: string | null }): Promise<string | null> {
  if (!rec.projectId) return null;
  const c = await scoped(s);
  const p = await c.projects.findOne({ _id: rec.projectId }, { projection: { _id: 1 } });
  return p ? rec.projectId : null;
}

// Placing a hook session on a project: the one sequence both entrances use, the hook's start route (app/api/agent/start/route.ts) and
// start_work over OAuth for a session the resolver found (lib/session/resolve.ts, lib/mcp/server.ts). Answers "which row is this session
// on now": the session record says the project, its rows on another project, another computer or under an older id close, `run` builds
// the new row (the brief), then what the closed row was doing goes on it. If `run` throws the closed row opens again.
export async function placeSession<T>(
  s: Scope,
  identity: AgentIdentityDoc,
  projectId: string | null,
  opts: { patch?: Omit<Parameters<typeof touchIdentity>[1], 'projectId'>; /** start_work by the session itself: its own rows close although busy (it filed the folder, or entered another project, in the middle of a turn). */ ownToo?: boolean },
  run: () => Promise<T>,
): Promise<T> {
  const sid = identity._id;
  await touchIdentity(identity, { ...opts.patch, projectId });
  const left = await closeLeftBehind(s, sid, projectId, { ownToo: opts.ownToo });
  let out: T;
  try {
    out = await run();
  } catch (e) {
    await reopenLeftBehind(s, left, sid).catch(() => {}); // the closed row still holds the doing: it opens again, the next start moves it
    throw e;
  }
  if (projectId) await restoreDoing(s, sid, projectId, left); // the new row did not exist when the work moved
  return out;
}
