import type { AgentIdentityDoc, PresenceDoc } from '../db';
import type { Scope } from '../scope';
import type { StartWorkArgs } from '../mcp/server';
import { presentRow, type Ident } from '../data/presence';
import { keyShaped } from '../fact-headers';
import { requestContext } from '../request-context';
import { chooseFacts, isHookRow, type ChosenFacts, type FactFields } from './choose-facts';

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

/**
 * The machine, model and account of this call's session: the one place a stored fact is chosen (Groundwork S5). Order, field by field: the session's record
 * (its device); else the hook's header facts; else the call's machine, model and account arguments, only when the request context says the hook made the call;
 * else the facts on the session's own presence row. A value a model typed (a call with no hook header) is never read. `machine` is '' when nothing is known;
 * a caller then stores nothing. `record` defaults to the request's own session record. `want` limits what is looked up (the row is read only when a wanted field is still open).
 */
export async function factsOf(s: Scope, ident: Ident, typed: FactFields = {}, opts: { record?: Pick<AgentIdentityDoc, 'deviceId'> | null; want?: (keyof FactFields)[] } = {}): Promise<ChosenFacts> {
  const rcx = requestContext();
  const src = { recordDevice: (opts.record ?? rcx.identity)?.deviceId, header: rcx.facts, typed, hook: rcx.hook !== undefined, accountOk: (v: string) => !keyShaped(v) };
  const first = chooseFacts(src);
  const open = (opts.want ?? ['machine', 'model', 'account']).some(k => !first[k]);
  if (!open) return first;
  const row = await presentRow(s, ident);
  // Only a row a hook wrote (isHookRow: hook protocol 2 or more, or Claude Code's session id) holds facts: a typed value stored before S5 on any other row is not read back.
  const hooked = !!row && isHookRow(row);
  return chooseFacts({ ...src, row: row && hooked ? { machine: row.machine, model: row.model, account: row.account } : null });
}
