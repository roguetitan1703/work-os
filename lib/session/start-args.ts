import type { AgentIdentityDoc, PresenceDoc } from '../db';
import type { Scope } from '../scope';
import type { StartWorkArgs } from '../mcp/server';

// What start_work passes for a session Work OS knows (its record and its hook row), so a typed value never becomes a stored fact.
// The route (app/api/agent/start/route.ts) and the start_work tool both build their caller here: 'claude-code', "Claude Code on <computer>", no keyId.

/** The caller of a hook session's start: no keyId (the row of a hook session never stores the caller's key). */
export const hookStart = (s: Scope, deviceName: string) => ({ agent: 'claude-code' as const, keyName: `Claude Code on ${deviceName}`.slice(0, 80), userId: s.userId, orgId: s.orgId });

/**
 * The start_work arguments of a call that is a known session: the typed project, link, folder, path, pick_up and label stay (the label
 * is dropped when the session's own name is its title); the computer is the record's device; model, account, tool, hook protocol and the
 * session's own names come from its newest hook row; dispatched comes from the verified caller.
 */
export function startArgsFor(
  a: StartWorkArgs & { project?: string; link?: boolean; folder?: string; path?: string },
  identity: AgentIdentityDoc,
  hookRow: Pick<PresenceDoc, 'model' | 'account' | 'tool' | 'hook' | 'label' | 'labelSource'> | null,
  realCaller: { dispatched?: { taskId: string; ref: number } },
): StartWorkArgs {
  const title = hookRow?.labelSource === 'title' ? hookRow.label : undefined;
  const aiTitle = hookRow?.labelSource === 'ai' ? hookRow.label : undefined;
  return {
    ...a,
    label: title ? undefined : a.label,
    machine: identity.deviceId,
    model: hookRow?.model,
    account: hookRow?.account,
    tool: hookRow?.tool,
    ...(title ? { title } : {}),
    ...(aiTitle ? { aiTitle } : {}),
    ...(realCaller.dispatched ? { dispatched: realCaller.dispatched } : {}),
  };
}
