// What the project page shows of a project's production setting (H8, and "live or not" since 15 Dec 2026). Pure: no database and no value
// imports, so the page's client code and the unit tests can load it. Every line the page, the sheet and the feed show about production is
// made here (`productionLines`, `productionForm`); nothing else tests `live` for the page.

export type ProductionConfig = { remotes: string[]; branches: string[]; targets: string[] };
/** Whether a project's production is live: 'unset' until someone answers (guarded as before). */
export type Live = 'yes' | 'no' | 'unset';
/** The setting as the page shows it: the effective lists, whether it is live, and who set it and when. `at` and `code` are sent back with a save (the stale check). */
export type ProductionView = ProductionConfig & {
  live: Live;
  via: 'app' | 'chat' | 'migration' | null;
  /** When it was set (ISO), null when never. */
  at: string | null;
  /** The words a person said when a session marked it live; shown in the sheet only. */
  quote: string | null;
  /** First name of the person it was set by (null when unknown). */
  by: string | null;
  /** The viewer set it. */
  byMe: boolean;
  /** First name of the project's owner. */
  owner: string;
  /** The viewer is the project's owner. */
  mine: boolean;
  /** The code remotes this view was made from. */
  code: string[];
};

/** `p.live` when set; else 'no' while a document has the legacy `production.off`; else 'unset'. */
export function liveOf(p: { live?: 'yes' | 'no' | null; production?: { off?: boolean } | null }): Live {
  if (p.live === 'yes' || p.live === 'no') return p.live;
  return p.production?.off === true ? 'no' : 'unset';
}

/** A line for the page and the feed: "master or main on owner/name"; "none" when not live. */
export function productionSummary(v: ProductionConfig & { live: Live }): string {
  if (v.live === 'no') return 'none';
  const b = v.branches.length ? v.branches.join(' or ') : 'no branch';
  const r = v.remotes.length ? v.remotes.join(', ') : 'no repository';
  const t = v.targets.length ? `, commands on ${v.targets.join(', ')}` : '';
  return `${b} on ${r}${t}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "15 Dec 2026" from an ISO time (UTC, so the server and the browser print the same). */
function dayOf(iso: string | null): string {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` : '';
}

/** The lines for the Production row and its sheet. `rule` is the line above the row, `sheet` the sheet's first paragraph. */
export function productionLines(v: ProductionView): { summary: string; detail: string; rule: string; sheet: string } {
  const who = v.mine ? 'your' : `${v.owner || 'the owner'}'s`;
  if (v.live === 'no') {
    return { summary: 'Not live', detail: 'Agents push without asking', rule: 'Agents push and release here without asking.', sheet: 'Choose Live to guard a branch.' };
  }
  const rule = `Agents need ${who} yes (a release Need) to push or release here.`;
  const sheet = `A push, tag or release to these, or a production command, waits for ${who} yes on a release Need. Everything else is untouched.`;
  const summary = productionSummary(v);
  if (v.live === 'unset') return { summary, detail: 'Not set yet, guarded as before until you say', rule, sheet };
  const when = dayOf(v.at);
  let detail = 'Live';
  if (v.via === 'migration') detail = `Live, kept from before${when ? ` (recorded ${when})` : ''}`;
  else if (v.via === 'chat') detail = `Live, said in chat by ${v.byMe ? 'you' : v.by || 'a teammate'}${when ? `, ${when}` : ''}`;
  else if (v.via === 'app') detail = v.byMe ? 'Live, set by you' : `Live, set by ${v.by || 'a teammate'}`;
  return { summary, detail, rule, sheet };
}

/** What the sheet offers this viewer: the start choice, whether Not live is allowed, whether the lists are read-only, whether there is a Save. */
export function productionForm(v: ProductionView): { choice: 'yes' | 'no'; offAllowed: boolean; listsLocked: boolean; saveAllowed: boolean } {
  const choice = v.live === 'no' ? 'no' : 'yes';
  if (v.mine) return { choice, offAllowed: true, listsLocked: false, saveAllowed: true };
  const locked = v.live === 'yes';
  return { choice, offAllowed: false, listsLocked: locked, saveAllowed: !locked };
}
