import 'server-only';
import { randomUUID } from 'node:crypto';
import { collections, type AgentIdentityDoc } from '../db';
import { isOauthCode } from '../data/presence';
import { scoped, type Scope } from '../scope';
import { sessionHeader } from '../request-context';
import type { Caller } from '../mcp/policy';

// Which session a Claude Code call over OAuth belongs to. Claude Code reaches Work OS over OAuth, which carries no session id; the Work OS
// hook (worker/hook-pre-tool.mjs sessionInput) puts the session's own id into every Work OS call, so the server never guesses. Rules:
//   given id   Claude Code's client, or a static key that is not a dispatched run: the session record it names (identityOf), or, from
//              Claude Code's client only, an unlinked row of that id; any other unknown id counts as no id. Any other caller keeps its id as before.
//   no id      a static key, another OAuth app or a dispatched run: as before. A claude.ai chat: its connector's session.
//              Claude Code's client: start_work gets a row of its own that is never Working (unlinked); any other tool has no session (noKey):
//              no row, no for-you line, no Now hold, and the tools addressed to a session refuse.
// Only Claude Code's own OAuth client gets this (lib/session/code-client.ts); any other OAuth app keeps its key row as before.

export type Resolved = {
  sid?: string;
  how: 'given' | 'unlinked' | 'chat' | 'none';
  /** The session record, when the session is one the Work OS hook started (a Claude Code call, or a static key naming one). */
  identity?: AgentIdentityDoc;
  /** Claude Code over OAuth with no session id: no session, no row, no hold. */
  noKey?: true;
};

const SEEN_MS = 7 * 86_400_000;

/**
 * The session record a given id names, when it is one of this person's in this organization: by record id, else by one of its Claude Code
 * session ids. The one answer to "is this the caller's own session record" (the given-id path below, and the slot's `parent`).
 */
export async function identityOf(s: Scope, sid: string): Promise<AgentIdentityDoc | null> {
  const c = await collections(); // scope-ok: the handle only; each query below is by the caller's own owner id and organization
  const byId = await c.agentIdentities.findOne({ _id: sid, ownerId: s.userId, orgId: s.orgId }); // scope-ok: session records: found by the caller's own id, owner and organization
  if (byId) return byId;
  return c.agentIdentities.findOne({ ownerId: s.userId, orgId: s.orgId, ccSessions: sid }); // scope-ok: session records: the owner's own, in this organization
}

export async function resolveCallerSession(s: Scope, caller: Pick<Caller, 'agent' | 'keyId' | 'userId' | 'dispatched' | 'codeClient'>, toolName: string, args: unknown, headerSid: string | undefined): Promise<Resolved> {
  const argSid = args && typeof args === 'object' ? (args as { session?: unknown }).session : undefined;
  const given = headerSid ?? sessionHeader(typeof argSid === 'string' ? argSid : null);
  const code = isOauthCode(caller);
  const oauth = !!caller.keyId?.startsWith('oauth_');
  if (given) {
    if (code || (!oauth && !caller.dispatched)) {
      const identity = await identityOf(s, given);
      if (identity) return { sid: identity._id, how: 'given', identity };
    }
    if (!code) return { sid: given, how: 'given' }; // a static key with no record, a dispatched run, another OAuth app, a chat: as before
    // Claude Code's client, no record: accepted only when it names an unlinked row, so a later start_work on it stays unlinked. Any other row is never adopted.
    const seen = await (await scoped(s)).presence.findOne({ userId: s.userId, session: given, unlinked: true, lastSeen: { $gt: new Date(Date.now() - SEEN_MS) } }, { projection: { _id: 1 } });
    if (seen) return { sid: given, how: 'given' };
    // otherwise: as no id
  }
  if (!oauth) return { how: 'none' };
  if (caller.dispatched) return { how: code ? 'none' : 'chat' };
  if (!code && caller.agent !== 'claude') return { how: 'none' }; // another OAuth app: its own key row, as before
  if (!code) return { how: 'chat' };
  if (toolName === 'start_work') return { sid: randomUUID(), how: 'unlinked' };
  return { how: 'none', noKey: true };
}
