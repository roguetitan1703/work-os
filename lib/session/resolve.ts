import 'server-only';
import { collections, type AgentIdentityDoc, type PresenceDoc } from '../db';
import { isOauthCode } from '../data/presence';
import { scoped, type Scope } from '../scope';
import { requestContext, sessionHeader } from '../request-context';
import type { Caller } from '../mcp/policy';
import { noIdAnswer } from './no-id';

// Which session a Claude Code call over OAuth belongs to. Claude Code reaches Work OS over OAuth, which carries no session id; the Work OS
// hook (worker/hook-pre-tool.mjs sessionInput) puts the session's own id into every Work OS call, so the server never guesses. Rules:
//   given id   Claude Code's client, or a static key that is not a dispatched run: the session record it names, but only by one of the record's
//              Claude Code session ids (what the hook injects, worker/hook-pre-tool.mjs sessionInput): that call is the session's own and may move it.
//              A record id (the one the hook prints, so a model can type it) never names the record: for every caller, a static key and a chat
//              included, it counts as no id (the key's own row, the chat's connector row, or no session), so it never moves, closes, reads or writes
//              onto that session's rows. One exception, for the rollout (docs/ops/setup-pc.md): Claude Code's client typing the record id of a session
//              whose latest start came from a hook older than HOOK_INJECTS (an old hook injects nothing, the model types the id from the brief) is
//              accepted as before. From Claude Code's client only, an unlinked row of that id (how: 'unlinked'); any other unknown id counts as no id.
//              A dispatched run and another OAuth app's unknown id keep their id as before.
//   no id      a static key, another OAuth app or a dispatched run: as before. A claude.ai chat: its connector's session.
//              Claude Code's client: start_work gets a row of its own that is never Working (unlinked); any other tool has no session (noKey):
//              no row, no for-you line, no Now hold, and the tools addressed to a session refuse.
// Only Claude Code's own OAuth client gets this (lib/session/code-client.ts); any other OAuth app keeps its key row as before.

export type Resolved = {
  sid?: string;
  how: 'given' | 'unlinked' | 'chat' | 'none';
  /** The session record, when the call is that session's own: it gave one of the record's Claude Code session ids (the hook's injection). Only such a call moves the session. */
  identity?: AgentIdentityDoc;
  /** Claude Code over OAuth with no session id: no session, no row, no hold. */
  noKey?: true;
  /** A call with no usable id that keeps the row of its key (a chat, another OAuth app): start_work hands it no session id. */
  keyRow?: true;
  /** The hook's own call by a static key (it sent the hook header) with a Claude Code session id that has no record: start_work makes the record (ccSessions [id]). */
  hookKeyStart?: true;
};

const SEEN_MS = 7 * 86_400_000;
/** Claude Code's own session id: a UUID. */
const CC_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The first hook protocol that puts Claude Code's own session id into every Work OS call (and only when the start answer says the server is new, `ccIds`). An older hook injects nothing. */
export const HOOK_INJECTS = 7;

/**
 * Did this session's latest hook start come from a hook that injects its Claude Code id? Read from the record's `startHook`, which only the request header sets
 * (never a presence row, which a model's start_work can write). A record with none (older than the field) counts as an older hook: its model typed the id.
 */
export function startedByInjector(rec: Pick<AgentIdentityDoc, 'startHook'>): boolean {
  return (rec.startHook ?? 0) >= HOOK_INJECTS;
}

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

/**
 * The session records that hold any of these Claude Code session ids (their ccSessions), for one computer or several (`deviceId` is one
 * id or a list): one query for a batch (the usage ingest, the Claude page's records), where identityOf answers one id. Only this person's
 * records in this organization, and only those made for those computers.
 */
export async function identitiesOf(s: Scope, ids: string[], deviceId: string | string[]): Promise<AgentIdentityDoc[]> {
  if (!ids.length) return [];
  const c = await collections(); // scope-ok: the handle only; the query is by the caller's own owner id and organization
  return c.agentIdentities.find({ ownerId: s.userId, orgId: s.orgId, deviceId: typeof deviceId === 'string' ? deviceId : { $in: deviceId }, ccSessions: { $in: ids } }).toArray(); // scope-ok: session records: the owner's own, in this organization
}

export async function resolveCallerSession(s: Scope, caller: Pick<Caller, 'agent' | 'keyId' | 'userId' | 'dispatched' | 'codeClient'>, toolName: string, args: unknown, headerSid: string | undefined): Promise<Resolved> {
  const argSid = args && typeof args === 'object' ? (args as { session?: unknown }).session : undefined;
  const given = headerSid ?? sessionHeader(typeof argSid === 'string' ? argSid : null);
  const code = isOauthCode(caller);
  const oauth = !!caller.keyId?.startsWith('oauth_');
  if (given) {
    let hasRecord = false; // the id names a session record of this person: the row exceptions below are only for an id with no record
    if (code || !caller.dispatched) {
      const identity = await identityOf(s, given);
      hasRecord = !!identity;
      const byCc = !!identity?.ccSessions.includes(given);
      if (identity && byCc && (code || !oauth)) return { sid: identity._id, how: 'given', identity };
      if (identity && !byCc) {
        // The rollout: a session started by a hook older than the one that injects keeps the old rule for Claude Code's client (a typed record id is accepted).
        if (code && !startedByInjector(identity)) return { sid: identity._id, how: 'given', identity };
        // Otherwise a record id is no id for any caller: a model typed it, so it never reaches that session's rows, nor an older row of it.
        return noIdAnswer({ oauth, code, dispatched: !!caller.dispatched, chat: caller.agent === 'claude' }, toolName);
      }
    }
    if (!code) return { sid: given, how: 'given', ...(!oauth && !caller.dispatched && requestContext().hook !== undefined && CC_ID_RE.test(given) ? { hookKeyStart: true as const } : {}) }; // a static key with no record, a dispatched run, another OAuth app, a chat: as before
    // The rollout, key path: an older hook (below the injecting one) sends no session id on a static key, so the server made one with no record; the model types it over OAuth. It names the row that hook start wrote.
    const old = hasRecord ? null : await (await scoped(s)).presence.findOne({ userId: s.userId, session: given, hook: { $lt: HOOK_INJECTS, $gte: 2 }, unlinked: { $ne: true }, lastSeen: { $gt: new Date(Date.now() - SEEN_MS) } }, { projection: { _id: 1 } });
    if (old) return { sid: given, how: 'given' };
    // Claude Code's client, no record: accepted only when it names an unlinked row, so a later start_work on it stays unlinked. Any other row is never adopted.
    const seen = await (await scoped(s)).presence.findOne({ userId: s.userId, session: given, unlinked: true, lastSeen: { $gt: new Date(Date.now() - SEEN_MS) } }, { projection: { _id: 1 } });
    if (seen) return { sid: given, how: 'unlinked' };
    // otherwise: as no id
  }
  return noIdAnswer({ oauth, code, dispatched: !!caller.dispatched, chat: caller.agent === 'claude' }, toolName);
}

/**
 * A claude.ai chat's row (OAuth, no session id: its connector is its session). A chat is never swept, never followed past and never takes
 * another session's work: it may be quiet for hours and still be the one to answer, and what is sent to it (a reply) must reach it.
 * Moved here from lib/data/pickup.ts (Groundwork S7): the key-type test has one owner.
 */
export const isChatRow = (r: Pick<PresenceDoc, 'session' | 'keyId'>): boolean => !r.session && !!r.keyId?.startsWith('oauth_');

/** The query that leaves chat rows out (the same test as isChatRow, for a find). */
export const notChatFilter = (): { $nor: object[] } => ({ $nor: [{ session: { $exists: false }, keyId: { $regex: '^oauth_' } }] });
