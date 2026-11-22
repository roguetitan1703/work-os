import 'server-only';
import { randomUUID } from 'node:crypto';
import { collections, type AgentIdentityDoc } from '../db';
import { isOauthCode } from '../data/presence';
import { scoped, type Scope } from '../scope';
import { sessionHeader } from '../request-context';
import { bindHash } from './bind-hash';
import type { Caller } from '../mcp/policy';

// Which session a Claude Code call over OAuth belongs to (plan note 18463bb8c3). Claude Code reaches Work OS over OAuth, which the server
// used to treat like a claude.ai chat: every call without a session id landed on one shared row per person (`k:oauth_…`). Now such a call is
// matched to its Work OS hook session, in this order, and is never a shared row:
//   given    it passed a session id (argument or X-Work-OS-Session): used when it is one of this person's sessions, else refused
//   bind     (Claude Code's client, and the claude.ai connector, which the desktop app also shows to Claude Code) the hook's PreToolUse note (POST /api/agent/event, event mcp) says a session is about to make THIS call (tool and a hash of its arguments, lib/session/bind-hash.ts): that one
//   active   exactly one of the person's hook sessions was active in the last 2 minutes: that one, for reads and writes of an ordinary tool. A guess: it never places or rewrites a session, so start_work gets an unlinked row instead
//   unlinked start_work only: a new row of its own that is never Working; any other tool has no session and no row
// Only Claude Code's own OAuth client gets this (lib/oauth.ts isClaudeCodeClient); any other OAuth app keeps its key row as before.
// A claude.ai chat (agent 'claude') with no bind is its connector's session as before; any other caller (a static key) is unchanged.

export type Resolved = {
  sid?: string;
  how: 'given' | 'bind' | 'active' | 'unlinked' | 'chat' | 'none';
  /** The session record, when the session is one the Work OS hook started (an OAuth Claude Code call only). */
  identity?: AgentIdentityDoc;
  refuse?: string;
};

export const UNKNOWN_SESSION = 'Unknown session id: pass the id the Work OS hook printed (Session id: …), or leave session out.';
const BIND_MS = 15_000;
/** A claude.ai chat call may only take a note that is this fresh: a real chat has none, so a note it takes is a Claude Code session calling through the connector, just now. */
const CHAT_BIND_MS = 4_000;
const ACTIVE_MS = 2 * 60_000;
const CACHE_MS = 10_000;
const SEEN_MS = 7 * 86_400_000;

const activeCache = new Map<string, { at: number; sid: string | null }>();

/** The hook sessions of a person that were active in the last 2 minutes; the one session id, or null for none or several. */
async function activeSession(s: Scope): Promise<string | null> {
  const hit = activeCache.get(s.userId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.sid;
  const since = new Date(Date.now() - ACTIVE_MS);
  const rows = await (await scoped(s)).presence
    .find(
      {
        userId: s.userId,
        ccSession: { $exists: true, $nin: ['', null as never] },
        session: { $exists: true },
        endedAt: { $exists: false },
        dispatched: { $exists: false },
        $or: [{ activeAt: { $gt: since } }, { promptAt: { $gt: since } }, { 'activity.at': { $gt: since }, 'activity.state': { $in: ['working', 'waiting'] } }],
      },
      { projection: { session: 1 } },
    )
    .limit(20)
    .toArray();
  const sids = new Set(rows.map(r => r.session).filter((x): x is string => !!x));
  const sid = sids.size === 1 ? [...sids][0] : null;
  if (activeCache.size > 500) activeCache.clear();
  activeCache.set(s.userId, { at: Date.now(), sid });
  return sid;
}

/** The session record a given id names, when it is one of this person's: by record id, else by one of its Claude Code session ids. */
async function identityOf(s: Scope, sid: string): Promise<AgentIdentityDoc | null> {
  const c = await collections(); // scope-ok: the handle only; each query below is by the caller's own owner id
  const byId = await c.agentIdentities.findOne({ _id: sid, ownerId: s.userId }); // scope-ok: session records: found by the caller's own id and owner
  if (byId) return byId;
  return c.agentIdentities.findOne({ ownerId: s.userId, ccSessions: sid }); // scope-ok: session records: the owner's own
}

/** The session of the one note that matches this call (person, tool, arguments, fresh): taken (deleted) so it serves one call. Notes of two sessions for the same call: none, never a guess. */
async function takeBind(userId: string, tool: string, hash: string, windowMs: number): Promise<string | null> {
  const c = await collections(); // scope-ok: the handle only; each query below is by the caller's own user id
  const q = { userId, tool, hash, at: { $gt: new Date(Date.now() - windowMs) } };
  const found = await c.mcpBinds.find(q).sort({ at: 1 }).limit(5).toArray(); // scope-ok: bind notes: the caller's own
  const sids = new Set(found.map(b => b.sid));
  if (sids.size !== 1) return null;
  const taken = await c.mcpBinds.findOneAndDelete({ ...q, sid: found[0].sid }, { sort: { at: 1 } }); // scope-ok: bind notes: one taken by the call it announced
  return taken ? taken.sid : null;
}

export async function resolveCallerSession(s: Scope, caller: Pick<Caller, 'agent' | 'keyId' | 'userId' | 'dispatched' | 'codeClient'>, toolName: string, args: unknown, headerSid: string | undefined): Promise<Resolved> {
  const argSid = args && typeof args === 'object' ? (args as { session?: unknown }).session : undefined;
  const given = headerSid ?? sessionHeader(typeof argSid === 'string' ? argSid : null);
  const code = isOauthCode(caller);
  if (given) {
    if (!code) return { sid: given, how: 'given' }; // any other caller: unchanged
    const identity = await identityOf(s, given);
    if (identity) return { sid: identity._id, how: 'given', identity };
    const seen = await (await scoped(s)).presence.findOne({ userId: s.userId, session: given, lastSeen: { $gt: new Date(Date.now() - SEEN_MS) } }, { projection: { _id: 1 } });
    if (seen) return { sid: given, how: 'given' };
    return { how: 'none', refuse: UNKNOWN_SESSION };
  }
  const oauth = !!caller.keyId?.startsWith('oauth_');
  const hash = bindHash(toolName, args);
  if (!oauth) {
    // A static key: unchanged. The hook cannot tell it from OAuth, so it may have left a note for this very call: it is taken and dropped, not left for another caller.
    if (!caller.dispatched) await takeBind(s.userId, toolName, hash, BIND_MS).catch(() => null);
    return { how: 'none' };
  }
  if (caller.dispatched) return { how: code ? 'none' : 'chat' };
  // Another OAuth app (Cursor, VS Code, ChatGPT, ...): as before, its own key row and any id it makes up.
  if (!code && caller.agent !== 'claude') return { how: 'none' };
  // (a) bind: the hook said this session is about to make this very call (tool and arguments). A real claude.ai chat never has one; a short window for the connector.
  const bound = await takeBind(s.userId, toolName, hash, caller.agent === 'claude' ? CHAT_BIND_MS : BIND_MS);
  if (bound) {
    const identity = await identityOf(s, bound);
    if (identity) return { sid: identity._id, how: 'bind', identity };
  }
  if (!code) return { how: 'chat' };
  // (b) active: exactly one hook session of this person is in use. Only for an ordinary tool: start_work places and describes a session, and a guess must not.
  if (toolName !== 'start_work') {
    const sid = await activeSession(s);
    if (sid) {
      const identity = await identityOf(s, sid);
      return { sid, how: 'active', ...(identity ? { identity } : {}) };
    }
    return { how: 'none' };
  }
  // (c) start_work: a row of its own that says nothing it cannot know.
  return { sid: randomUUID(), how: 'unlinked' };
}
