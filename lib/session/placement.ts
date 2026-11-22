import 'server-only';
import { closeLeftBehind, reopenLeftBehind, restoreDoing, touchIdentity } from '../agent-sessions';
import type { AgentIdentityDoc } from '../db';
import type { Scope } from '../scope';

// Placing a hook session on a project: the one sequence both entrances use, the hook's start route (app/api/agent/start/route.ts) and
// start_work over OAuth for a session the resolver found (lib/session/resolve.ts, lib/mcp/server.ts). Answers "which row is this session
// on now": the session record says the project, its rows on another project, another computer or under an older id close, `run` builds
// the new row (the brief), then what the closed row was doing goes on it. If `run` throws the closed row opens again.
export async function placeSession<T>(
  s: Scope,
  identity: AgentIdentityDoc,
  projectId: string | null,
  opts: { patch?: Omit<Parameters<typeof touchIdentity>[1], 'projectId'>; /** start_work filed the folder in the middle of a turn: the unfiled row closes although it is busy. */ unfiledToo?: boolean },
  run: () => Promise<T>,
): Promise<T> {
  const sid = identity._id;
  await touchIdentity(identity, { ...opts.patch, projectId });
  const left = await closeLeftBehind(s, sid, projectId, { unfiledToo: opts.unfiledToo });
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
