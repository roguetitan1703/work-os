import 'server-only';
import { closeLeftBehind, reopenLeftBehind, restoreDoing, touchIdentity } from '../agent-sessions';
import { collections, type AgentIdentityDoc } from '../db';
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

/**
 * A hook start of an existing session record, in the folder the session already worked in, is not entering a folder: its readable placement
 * stands although the folder is linked to another project (start_work may have placed it elsewhere; Option A, Decision 22 Nov). A new session
 * or a changed working folder takes the folder's project. `fk` is the folder's key (folderKeyOf); with none, or with no folder key kept on any
 * row of the session, nothing says the folder changed.
 */
export async function keepsPlacement(s: Scope, rec: { _id: string; projectId: string | null; folderKey?: string }, foundId: string, fk: string | null): Promise<boolean> {
  if (!rec.projectId || rec.projectId === foundId || !(await placementOf(s, rec))) return false;
  if (!fk) return true;
  if (rec.folderKey) return rec.folderKey === fk; // the folder of the session's last start (rememberFolder)
  // An old record kept none: the rows' folder keys say where it worked. Neither has one: nothing says it worked here, so the start enters the folder's project.
  const rows = await (await scoped(s)).presence.find({ userId: s.userId, session: rec._id, folderKey: { $exists: true } }, { projection: { folderKey: 1 } }).toArray();
  return rows.some(r => r.folderKey === fk);
}

/** Keeps the folder key of this hook start on the session record (the next start compares it, keepsPlacement). */
export async function rememberFolder(identityId: string, fk: string | null): Promise<void> {
  if (!fk) return;
  const c = await collections(); // scope-ok: session records: found by the verified session's own id
  await c.agentIdentities.updateOne({ _id: identityId }, { $set: { folderKey: fk } });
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
