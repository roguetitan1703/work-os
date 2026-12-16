import { z } from 'zod';
import type { ProjectDoc } from '../db';
import { userActor, type Actor } from '../actors';
import { memberNames } from '../people';
import { timezoneOf } from '../profile';
import { scoped, type Scope } from '../scope';
import { normalizeRemote } from './code-locations';
import { InputError, NotFoundError } from './errors';
import { branchInQuote, branchOf, normQuote, quoteHash, quoteOk } from '../../worker/said.mjs';
import type { AgentIdentityDoc } from '../db';
import { liveOf, productionSummary, type Live, type ProductionConfig, type ProductionView } from '../production-view';

// Production per project, and the release grant (docs/flows/agent-system.md section 10, "Three blocks only"; H8).
// The Work OS hook refuses an agent's push, tag or release to a project's production, and a production CLI command, unless the
// project's owner answered a release Need (an approve Need asked with release: true). This file holds what "production" means
// for a project, and whether a grant is open. The hook decides locally whether a command is production (worker/hook-release.mjs);
// the server only answers "is there a grant" (app/api/agent/release).
//
// Each project says whether its production is live (`live`: 'yes', 'no', or unset = not answered yet, guarded as before) and which
// branches, repositories and CLI targets count. The setting is changed in the app only (setProductionAction): no MCP tool and not
// updateProject take it, so an agent cannot switch its own block off. Only the project's owner may mark it not live or narrow it.

export type { Live, ProductionConfig, ProductionView } from '../production-view';

export const PRODUCTION_LIMITS = { remotes: 5, branches: 5, branch: 200, targets: 10 } as const;
export const DEFAULT_PRODUCTION_BRANCHES = ['main', 'master'];
const TARGET = /^[A-Za-z0-9_.-]{1,64}$/;

// What the sheet sends: Live with its lists, or Not live; both with what the sheet saw (`seenAt`: the view's `at`, `seenCode`: its `code`),
// so a sheet opened before a change is refused. The old shape ({remotes, branches, targets}, `off`, null) is no longer taken.
const Seen = { seenAt: z.string().max(40).nullable(), seenCode: z.array(z.string().max(300)).max(20) };
export const ProductionInputSchema = z.union([
  z.object({ live: z.literal('yes'), remotes: z.array(z.string().trim().max(300)).max(20), branches: z.array(z.string().trim().max(PRODUCTION_LIMITS.branch)).max(20), targets: z.array(z.string().trim().max(64)).max(20), ...Seen }).strict(),
  z.object({ live: z.literal('no'), ...Seen }).strict(),
]);
export type ProductionInput = z.infer<typeof ProductionInputSchema>;
const STALE = 'Production changed just now; open it again.';

/** The project's code remotes as owner/name, lowercase, in order, at most 5. */
function codeRemotes(p: Pick<ProjectDoc, 'code'>): string[] {
  const out: string[] = [];
  for (const l of p.code ?? []) {
    const r = l.remote ? normalizeRemote(l.remote) : null;
    if (r && !out.includes(r)) out.push(r);
  }
  return out.slice(0, PRODUCTION_LIMITS.remotes);
}

type Prod = Pick<ProjectDoc, 'code' | 'production' | 'live'>;

/** The lists that count: what is stored, with the remotes from the code while the stored setting follows the code; else the default (the code remotes; main and master; no CLI targets). */
function configOf(p: Pick<ProjectDoc, 'code' | 'production'>): ProductionConfig {
  const st = p.production;
  if (!st) return { remotes: codeRemotes(p), branches: [...DEFAULT_PRODUCTION_BRANCHES], targets: [] };
  return { remotes: st.remotesFromCode ? codeRemotes(p) : st.remotes, branches: st.branches, targets: st.targets };
}

/**
 * An agent changes a project's code locations while production is unset or follows the code: the lists would follow the new code list, and
 * `code: []` would switch the block off. So the lists as they are now are saved first, when the change would drop a remote from them.
 * Returns the setting to store, or undefined when nothing needs saving (a person's change, a setting that does not follow the code, nothing dropped).
 */
export function productionKeptOnCodeChange(cur: Pick<ProjectDoc, 'code' | 'production'>, nextCode: ProjectDoc['code'], actor: Actor): NonNullable<ProjectDoc['production']> | undefined {
  if (actor.kind === 'user') return undefined;
  if (cur.production && !cur.production.remotesFromCode) return undefined;
  const before = codeRemotes(cur);
  const after = codeRemotes({ code: nextCode });
  if (!before.some(r => !after.includes(r))) return undefined;
  const now = configOf(cur);
  return { remotes: before, branches: now.branches, targets: now.targets };
}

/** After an update that changed the code list: a setting that follows the code keeps its stored remotes current, so a rollback reads a current list. Its own filter never touches a setting a person saved meanwhile without the flag. */
export async function refreshCodeRemotes(c: Pick<Awaited<ReturnType<typeof scoped>>, 'projects'>, projectId: string, nextCode: ProjectDoc['code']): Promise<void> {
  await c.projects.updateOne({ _id: projectId, 'production.remotesFromCode': true }, { $set: { 'production.remotes': codeRemotes({ code: nextCode }) } });
}

/** What the hook gets in the brief: the effective setting, or null when this project is not live. Unset and live give the same lists (a project with no setting stays guarded as before). */
export function effectiveProduction(p: Prod): ProductionConfig | null {
  if (liveOf(p) === 'no') return null;
  return configOf(p);
}

/** Validates the sheet's input: remotes become owner/name, lists are trimmed, de-duplicated and capped. Throws InputError. `lists` is null for Not live. */
export function cleanProduction(input: unknown): { live: 'yes' | 'no'; lists: ProductionConfig | null; seenAt: string | null; seenCode: string[] } {
  const parsed = ProductionInputSchema.safeParse(input);
  if (!parsed.success) throw new InputError('Production takes Live with its lists, or Not live, and what the sheet showed.');
  const i = parsed.data;
  if (i.live === 'no') return { live: 'no', lists: null, seenAt: i.seenAt, seenCode: i.seenCode };
  const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];
  const remotes = uniq(
    i.remotes.filter(Boolean).map(r => {
      const n = normalizeRemote(r);
      if (!n) throw new InputError(`"${r}" is not a git remote: write owner/repo or its URL.`);
      return n;
    }),
  );
  const branches = uniq(i.branches);
  const targets = uniq(i.targets);
  if (remotes.length > PRODUCTION_LIMITS.remotes) throw new InputError(`At most ${PRODUCTION_LIMITS.remotes} remotes.`);
  if (branches.length > PRODUCTION_LIMITS.branches) throw new InputError(`At most ${PRODUCTION_LIMITS.branches} branches.`);
  if (targets.length > PRODUCTION_LIMITS.targets) throw new InputError(`At most ${PRODUCTION_LIMITS.targets} CLI targets.`);
  for (const b of branches) if (/\s/.test(b)) throw new InputError(`"${b}" is not a branch name.`);
  for (const t of targets) if (!TARGET.test(t)) throw new InputError(`"${t}" is not a CLI target (letters, digits, . _ -).`);
  return { live: 'yes', lists: { remotes, branches, targets }, seenAt: i.seenAt, seenCode: i.seenCode };
}

/** "15 Dec 2026" for a time in a timezone. */
const dayIn = (d: Date, tz: string): string => new Intl.DateTimeFormat('en-GB', { timeZone: tz, day: 'numeric', month: 'short', year: 'numeric' }).format(d).replace('Sept', 'Sep');
const firstName = (full: string | undefined): string => (full ?? '').split(/\s+/)[0] ?? '';
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The page's view of a project: the effective lists, whether it is live, who set it, and who owns it (for the viewer). */
async function viewOf(s: Scope, p: Prod & Pick<ProjectDoc, 'ownerId' | 'productionBy' | 'productionVia' | 'productionAt' | 'productionQuote'>): Promise<ProductionView> {
  const [names, tz] = await Promise.all([memberNames(s.orgId), timezoneOf(s)]);
  return {
    ...configOf(p),
    live: liveOf(p),
    via: p.productionVia ?? null,
    at: p.productionAt ? p.productionAt.toISOString() : null,
    atDay: p.productionAt ? dayIn(p.productionAt, tz) : '',
    quote: p.productionQuote ?? null,
    by: p.productionBy ? firstName(names[p.productionBy]) || null : null,
    byMe: !!p.productionBy && p.productionBy === s.userId,
    owner: firstName(names[p.ownerId]),
    mine: p.ownerId === s.userId,
    code: codeRemotes(p),
  };
}

/** The setting of one project the caller can read (the project page). */
export async function getProduction(s: Scope, projectId: string): Promise<ProductionView> {
  const p = await (await scoped(s)).projects.findOne({ _id: projectId }, { projection: { code: 1, production: 1, live: 1, name: 1, ownerId: 1, productionBy: 1, productionVia: 1, productionAt: 1, productionQuote: 1 } });
  if (!p) throw new NotFoundError('Project not found');
  return viewOf(s, p);
}

/**
 * Sets whether a project is live and what counts as production. From the app only (the server action), by anyone who can open the
 * project, within the owner rule: only the project's owner marks it not live or narrows it (a member may mark an unset project live
 * without dropping any of today's guard, and a not-live project live with any lists; a live project is the owner's). A sheet opened
 * before a change is refused. The change goes in the project's feed.
 */
export async function setProduction(s: Scope, projectId: string, input: unknown): Promise<ProductionView> {
  const c = await scoped(s);
  const cur = await c.projects.findOne({ _id: projectId });
  if (!cur) throw new NotFoundError('Project not found');
  const next = cleanProduction(input);
  if (next.seenAt !== (cur.productionAt ? cur.productionAt.toISOString() : null) || !sameList(next.seenCode, codeRemotes(cur))) throw new InputError(STALE);
  const owner = firstName((await memberNames(s.orgId))[cur.ownerId]) || 'the owner';
  if (cur.ownerId !== s.userId) {
    const state = liveOf(cur);
    if (next.live === 'no') throw new InputError(`Only ${owner} can mark it not live.`);
    if (state === 'yes') throw new InputError(`Only ${owner} changes production here.`);
    if (state === 'unset' && next.lists) {
      const today = effectiveProduction(cur);
      for (const k of ['remotes', 'branches', 'targets'] as const) {
        const gone = today?.[k].find(x => !next.lists![k].includes(x));
        if (gone !== undefined) throw new InputError(`Only ${owner} can remove ${gone} from production.`);
      }
    }
  }
  const now = new Date();
  const follows = !cur.production || cur.production.remotesFromCode === true;
  const production: NonNullable<ProjectDoc['production']> = next.lists
    ? { ...next.lists, ...(follows && sameList(next.lists.remotes, codeRemotes(cur)) ? { remotesFromCode: true as const } : {}) }
    : { ...configOf(cur), ...(follows ? { remotesFromCode: true as const } : {}) };
  const filter = { _id: projectId, live: cur.live ?? { $exists: false }, production: cur.production ?? { $exists: false }, code: cur.code ?? { $exists: false } };
  const r = await c.projects.updateOne(filter as never, { $set: { live: next.live, production, productionBy: s.userId, productionVia: 'app', productionAt: now, updatedAt: now }, $unset: { productionQuote: '' } });
  if (!r.matchedCount) throw new InputError(STALE);
  const after = { ...cur, live: next.live, production, productionBy: s.userId, productionVia: 'app' as const, productionAt: now, productionQuote: undefined };
  const view = await viewOf(s, after);
  const { logChange } = await import('./tasks');
  await logChange(c, cur, userActor(s.userId), 'production', { subject: { kind: 'project', id: cur._id, title: cur.name }, projectId: cur._id, note: next.live === 'no' ? 'Production: not live' : `Production now: ${productionSummary(view)}` });
  return view;
}

/**
 * The brief's production fields for the hook: the effective setting (null when not live), whether the project is live, and the project's name and id, or null when the project is not found.
 * With `row` (the session record start_work just wrote) it adds the ask: `ask` is true only when production is unset and the session is not a dispatched, subagent or slot run;
 * `owner` (first name), `mine` (the caller owns the project) and `summary` (productionSummary of the effective view) go with it. The event route passes no row and ignores them.
 */
export async function productionForBrief(s: Scope, projectId: string, row?: { dispatched?: unknown; parent?: unknown; slot?: unknown }): Promise<{ production: ProductionConfig | null; live: Live; project: string; projectId: string; ask: boolean; owner: string; mine: boolean; summary: string } | null> {
  const p = await (await scoped(s)).projects.findOne({ _id: projectId }, { projection: { code: 1, production: 1, live: 1, name: 1, ownerId: 1 } });
  if (!p) return null;
  const live = liveOf(p);
  const owner = firstName((await memberNames(s.orgId))[p.ownerId]) || 'the owner';
  return { production: effectiveProduction(p), live, project: p.name, projectId: p._id, ask: live === 'unset' && !!row && !row.dispatched && !row.parent && !row.slot, owner, mine: p.ownerId === s.userId, summary: productionSummary({ ...configOf(p), live }) };
}

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))];

export type MarkLiveCode = 'no-session' | 'dispatched' | 'no-project' | 'quote' | 'branch' | 'live' | 'many' | 'unsaid' | 'changed';
export type MarkLiveResult = { ok: false; code: MarkLiveCode; project?: string; summary?: string; url?: string } | { ok: true; project: string; projectId: string; production: ProductionConfig; summary: string; productionFor: string };

/**
 * mark_live: the session's person said in chat that the project is live, on a branch (docs/plans/production-per-project.md 6.5.3). Returns a refusal
 * code with its facts (lib/mcp/docs.ts markLiveText words it) or the new setting. Only adds guard: a member's session may turn an unset or not-live project on;
 * a live project, and every narrowing, stays the person's in the app. The person's words (the hook's record, takeSaid) are spent only after every other check passed.
 */
export async function markLive(s: Scope, input: { branch: string; quote: string }, o: { identity?: AgentIdentityDoc; sid?: string; dispatched?: unknown; actor: Actor; url: (projectId: string) => string }): Promise<MarkLiveResult> {
  if (!o.identity || !o.sid) return { ok: false, code: 'no-session' };
  if (o.identity.dispatched || o.dispatched) return { ok: false, code: 'dispatched' };
  const { placementOf } = await import('../session/placement'); // a top-level import would close the cycle production -> agent-sessions -> presence -> projects -> production
  const projectId = await placementOf(s, o.identity);
  const c = await scoped(s);
  const p = projectId ? await c.projects.findOne({ _id: projectId }) : null;
  if (!p) return { ok: false, code: 'no-project' };
  const live = liveOf(p);
  const now = effectiveProduction(p) ?? configOf(p);
  const facts = { project: p.name, summary: productionSummary({ ...configOf(p), live }), url: o.url(p._id) };
  const branch = branchOf(input.branch);
  if (!quoteOk(input.quote)) return { ok: false, code: 'quote', ...facts };
  if (!branchInQuote(branch, input.quote) || branch.length > PRODUCTION_LIMITS.branch || /\s/.test(branch)) return { ok: false, code: 'branch', ...facts };
  if (live === 'yes') return { ok: false, code: 'live', ...facts };
  const branches = live === 'unset' ? uniq([branch, ...now.branches]) : [branch];
  if (branches.length > PRODUCTION_LIMITS.branches) return { ok: false, code: 'many', ...facts };
  const { takeSaid } = await import('../agent-sessions');
  if (!(await takeSaid(s, o.sid, quoteHash(input.quote), p._id))) return { ok: false, code: 'unsaid', ...facts };
  const st = p.production;
  const targets = live === 'unset' ? now.targets : (st?.targets ?? []);
  const remotes = st?.remotesFromCode ? { remotes: st.remotes, remotesFromCode: true as const } : st && st.remotes.length ? { remotes: st.remotes } : { remotes: codeRemotes(p), remotesFromCode: true as const };
  const production: NonNullable<ProjectDoc['production']> = { ...remotes, branches, targets };
  const at = new Date();
  const filter = { _id: p._id, live: p.live ?? { $exists: false }, production: p.production ?? { $exists: false } };
  const r = await c.projects.updateOne(filter as never, { $set: { live: 'yes', production, productionBy: s.userId, productionVia: 'chat', productionAt: at, productionQuote: normQuote(input.quote), updatedAt: at } });
  if (!r.matchedCount) return { ok: false, code: 'changed', ...facts };
  const config: ProductionConfig = { remotes: production.remotes, branches, targets };
  const summary = productionSummary({ ...config, live: 'yes' });
  const { logChange } = await import('./tasks');
  await logChange(c, p, o.actor, 'production', { subject: { kind: 'project', id: p._id, title: p.name }, projectId: p._id, note: `Production now: ${summary} (said in chat)` });
  return { ok: true, project: p.name, projectId: p._id, production: config, summary, productionFor: o.sid };
}

export const RELEASE_WHAT = ['push', 'tag', 'release', 'cli'] as const;
export type ReleaseWhat = (typeof RELEASE_WHAT)[number];
const WHAT_WORD: Record<ReleaseWhat, string> = { push: 'push', tag: 'tag', release: 'release', cli: 'command' };

/**
 * The hook asks: may this production action go ahead? (POST /api/agent/release, the session token's own project.) Answers
 * { allowed: true, until, need } when a release Need to the owner is answered and its window is open, and then writes one
 * feed row on the project ("Production push (master) under Need #41": what and a name, never a command). Else
 * { allowed: false, live?: false, open?, owner } (open: the number of a release Need waiting for its answer; owner: their first name; live: false
 * when the project is marked not live and no grant is open: no feed row, and an old hook still refuses). Every answer names the token's project
 * (`project`, `projectId`). With `opts.markerProject` (the hook's marker id) that is not this project: { allowed: false, elsewhere: true, project, projectId } before anything else, with no feed row.
 */
export async function checkRelease(s: Scope, projectId: string, what: ReleaseWhat, name: string | undefined, actor: Actor, opts?: { markerProject?: string }): Promise<{ allowed: true; until: string; need: number; project: string; projectId: string } | { allowed: false; elsewhere: true; project: string; projectId: string } | { allowed: false; elsewhere?: undefined; live?: false; open?: number; owner: string; project: string; projectId: string }> {
  const c = await scoped(s);
  const p = await c.projects.findOne({ _id: projectId });
  if (!p) throw new NotFoundError('Project not found');
  // The hook's marker names another project than the token's now (start_work moved the session): this answer is about the token's project, so say so before the grant, the not-live answer and any feed row.
  if (opts?.markerProject && opts.markerProject !== p._id) return { allowed: false, elsewhere: true, project: p.name, projectId: p._id };
  const g = await releaseGrant(s, projectId);
  if (g && 'until' in g) {
    const label = String(name ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60);
    const { logChange } = await import('./tasks');
    await logChange(c, p, actor, 'production', { subject: { kind: 'project', id: p._id, title: p.name }, projectId: p._id, note: `Production ${WHAT_WORD[what]}${label ? ` (${label})` : ''} under Need #${g.ref}` });
    return { allowed: true, until: g.until.toISOString(), need: g.ref, project: p.name, projectId: p._id };
  }
  const owner = (await memberNames(s.orgId))[p.ownerId] ?? '';
  // Not live: nothing here is guarded, but the answer is about the token's placement, which may not be the hook's project, so it stays allowed: false (old hooks refuse it) and carries `live: false` for a hook that knows its project.
  return { allowed: false, ...(effectiveProduction(p) ? {} : { live: false as const }), ...(g && 'open' in g ? { open: g.open } : {}), owner: firstName(owner), project: p.name, projectId: p._id };
}

export type ReleaseGrant = { until: Date; ref: number } | { open: number } | null;

/**
 * Is production open on this project? An answered release Need to the project's current owner (Yes or Yes for 24 hours) whose
 * window has not ended: the newest one. Else the number of an open release Need, so the refusal can say "Need #41 is open".
 * Reads through the caller's door; only the owner's answer counts (a Need to anyone else opens nothing).
 */
export async function releaseGrant(s: Scope, projectId: string): Promise<ReleaseGrant> {
  const c = await scoped(s);
  const p = await c.projects.findOne({ _id: projectId }, { projection: { ownerId: 1 } });
  if (!p) return null;
  const now = new Date();
  const [granted] = await c.needs.find({ projectId, release: true, to: p.ownerId, status: 'answered', releaseUntil: { $gt: now } }).sort({ releaseUntil: -1 }).limit(1).toArray();
  if (granted?.releaseUntil) return { until: granted.releaseUntil, ref: granted.ref };
  const [open] = await c.needs.find({ projectId, release: true, to: p.ownerId, status: 'open' }).sort({ createdAt: -1 }).limit(1).toArray();
  return open ? { open: open.ref } : null;
}
