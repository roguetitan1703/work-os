// lib/production-view.ts: whether a project's production is live, and the lines and form the page shows for it (plan docs/plans/production-per-project.md, Part 1).
// Run: node --experimental-strip-types --no-warnings --test tests/production-live.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveOf, productionForm, productionLines, productionSummary } from '../lib/production-view.ts';

const base = { remotes: ['acme/x'], branches: ['main', 'master'], targets: [], live: 'unset', via: null, at: null, atDay: '', quote: null, by: null, byMe: false, owner: 'Om', mine: false, code: ['acme/x'] };
const view = o => ({ ...base, ...o });

test('liveOf: live when set, else off means not live, else unset', () => {
  assert.equal(liveOf({}), 'unset');
  assert.equal(liveOf({ production: { off: false } }), 'unset');
  assert.equal(liveOf({ production: { off: true } }), 'no');
  assert.equal(liveOf({ live: 'yes', production: { off: true } }), 'yes');
  assert.equal(liveOf({ live: 'no' }), 'no');
  assert.equal(liveOf({ live: null, production: null }), 'unset');
});

test('productionSummary: the lists, and none when not live', () => {
  assert.equal(productionSummary(view({})), 'main or master on acme/x');
  assert.equal(productionSummary(view({ targets: ['ref1'] })), 'main or master on acme/x, commands on ref1');
  assert.equal(productionSummary(view({ live: 'no' })), 'none');
});

test('productionLines: unset', () => {
  const l = productionLines(view({}));
  assert.equal(l.summary, 'main or master on acme/x');
  assert.equal(l.detail, 'Not set yet, guarded as before until you say');
  assert.match(l.rule, /^Agents need Om's yes \(a release Need\) to push or release here/);
  assert.match(l.sheet, /waits for Om's yes on a release Need/);
  assert.match(productionLines(view({ mine: true })).rule, /^Agents need your yes/);
});

test('productionLines: live, by who set it and how', () => {
  const at = '2026-12-15T10:00:00.000Z';
  const atDay = '15 Dec 2026';
  assert.equal(productionLines(view({ live: 'yes', via: 'app', byMe: true, mine: true })).detail, 'Live, set by you');
  assert.equal(productionLines(view({ live: 'yes', via: 'app', by: 'Tess' })).detail, 'Live, set by Tess');
  assert.equal(productionLines(view({ live: 'yes', via: 'migration', at, atDay })).detail, 'Live, kept from before (recorded 15 Dec 2026)');
  assert.equal(productionLines(view({ live: 'yes', via: 'chat', at, atDay, byMe: true })).detail, 'Live, said in chat by you, 15 Dec 2026');
  assert.equal(productionLines(view({ live: 'yes', via: 'chat', at, atDay, by: 'Tess' })).detail, 'Live, said in chat by Tess, 15 Dec 2026');
  assert.equal(productionLines(view({ live: 'yes', via: null })).detail, 'Live');
});

test('productionLines: not live', () => {
  const l = productionLines(view({ live: 'no', mine: true }));
  assert.deepEqual(l, { summary: 'Not live', detail: 'Agents push without asking', rule: 'Agents push and release here without asking.', sheet: 'Choose Live to guard a branch.' });
});

test('productionForm: the owner may do everything, in every state', () => {
  for (const live of ['unset', 'yes', 'no']) {
    const f = productionForm(view({ live, mine: true }));
    assert.deepEqual(f, { choice: live === 'no' ? 'no' : 'yes', offAllowed: true, listsLocked: false, saveAllowed: true }, live);
  }
});

test('productionForm: a member cannot mark not live, and cannot touch a live project', () => {
  assert.deepEqual(productionForm(view({ live: 'unset' })), { choice: 'yes', offAllowed: false, listsLocked: false, saveAllowed: true });
  assert.deepEqual(productionForm(view({ live: 'yes' })), { choice: 'yes', offAllowed: false, listsLocked: true, saveAllowed: false });
  assert.deepEqual(productionForm(view({ live: 'no' })), { choice: 'yes', offAllowed: false, listsLocked: false, saveAllowed: true });
});

test('productionLines: the day is the one the server made (a late-UTC time is the next day in India)', () => {
  assert.equal(productionLines(view({ live: 'yes', via: 'migration', at: '2026-12-15T23:00:00.000Z', atDay: '16 Dec 2026' })).detail, 'Live, kept from before (recorded 16 Dec 2026)');
});

// ---- Part 2: the person's words (worker/said.mjs, one module for the hook and the server) and the words of the ask and of mark_live ----
const said = await import('../worker/said.mjs');
const docs = await import('../lib/mcp/docs.ts');

test('normQuote: NFKC, lowercase, straight quotes, collapsed spaces, ends trimmed', () => {
  assert.equal(said.normQuote('  It is LIVE  on\tmain!  '), 'it is live on main');
  assert.equal(said.normQuote('\u201CIt is live on main.\u201D'), 'it is live on main');
  assert.equal(said.normQuote('it\u2019s live on main'), "it's live on main");
  assert.equal(said.normQuote('\uFF2Dain'), 'main', 'NFKC folds full-width letters');
});

test('quoteOk: at least two words and at most 120 characters after normalising', () => {
  assert.equal(said.quoteOk('it is live on main'), true);
  assert.equal(said.quoteOk('main'), false);
  assert.equal(said.quoteOk('yes'), false);
  assert.equal(said.quoteOk('  yes!  '), false);
  assert.equal(said.quoteOk('a '.repeat(61)), false);
  assert.equal(said.quoteOk(42), false);
});

test('quoteIn: on word boundaries, after normalising both', () => {
  assert.equal(said.quoteIn('it is live on main', 'Hi, it is live on main. Thanks'), true);
  assert.equal(said.quoteIn('live on main', 'it is live on maintenance'), false, 'live on main is not in live on maintenance');
  assert.equal(said.quoteIn('Live  ON main', 'it is live on main'), true);
  assert.equal(said.quoteIn('it is live on main', 'it is not live on main'), false);
});

test('branchInQuote: case kept, a whole word of the quote', () => {
  assert.equal(said.branchInQuote('main', 'it is live on main'), true);
  assert.equal(said.branchInQuote('Main', 'it is live on main'), false);
  assert.equal(said.branchInQuote('mai', 'it is live on main'), false);
  assert.equal(said.branchInQuote('dev', 'finish it on dev today'), true);
  assert.equal(said.branchInQuote('main', 'live on maintenance'), false);
  assert.equal(said.branchOf('main.'), 'main');
  assert.equal(said.branchOf('main!'), 'main');
  assert.equal(said.branchOf('Main'), 'Main');
});

test('quoteHash: the same sha256 for the same normalised words on both sides', async () => {
  const { createHash } = await import('node:crypto');
  const want = createHash('sha256').update('it is live on main', 'utf8').digest('hex');
  assert.equal(said.quoteHash('it is live on main'), want);
  assert.equal(said.quoteHash('  It is live on MAIN.  '), want);
  assert.match(said.quoteHash('x y'), /^[0-9a-f]{64}$/);
});

const askFacts = { project: 'Live Five', summary: 'main or master on acme/live-five', hasRemote: true, owner: 'E2E', mine: true, url: 'https://x.test/projects/p5', reach: true };

test('productionAskText: names the project, the reach sentence only for the hook\'s own start, the owner line, the link', () => {
  const t = docs.productionAskText(askFacts);
  assert.match(t, /^Production is not set for Live Five\./);
  assert.match(t, /a push to main or master on acme\/live-five and production commands such as `vercel --prod`/);
  assert.match(t, /their answer to a release Need, as before/);
  assert.match(t, /mark_live \{branch, quote\}/);
  assert.match(t, /If it is not live, only they can say so, in the app: https:\/\/x\.test\/projects\/p5\?tab=info#code\./);
  assert.ok(t.length < 1000, `${t.length} characters`);
  const placed = docs.productionAskText({ ...askFacts, reach: false });
  assert.doesNotMatch(placed, /as before/);
  assert.match(placed, /Ask them once/);
  const member = docs.productionAskText({ ...askFacts, mine: false });
  assert.match(member, /E2E's answer to a release Need, as before/);
  assert.match(member, /only E2E can mark it so, in the app/);
  const none = docs.productionAskText({ ...askFacts, hasRemote: false, summary: 'main or master on no repository' });
  assert.match(none, /Until your person says, production commands such as `vercel --prod` need your person's yes in chat or /);
  assert.doesNotMatch(none, /a push to/);
});

test('markLiveText: every refusal code has its own words, and the note names the project', () => {
  const f = { project: 'Live Six', summary: 'main or master on acme/live-six', url: 'https://x.test/projects/p6' };
  const codes = ['no-session', 'dispatched', 'no-project', 'quote', 'branch', 'live', 'many', 'unsaid', 'changed'];
  const seenText = new Set();
  for (const c of codes) { const t = docs.markLiveText(c, f); assert.ok(typeof t === 'string' && t.length > 10, c); seenText.add(t); }
  assert.equal(seenText.size, codes.length, 'no two codes share a text');
  assert.match(docs.markLiveText('no-session', f), /works only from a Claude Code session started with the Work OS hook/);
  assert.match(docs.markLiveText('quote', f), /Quote at least two of your person's words, naming the branch/);
  assert.match(docs.markLiveText('live', f), /Production on Live Six is already live on main or master on acme\/live-six\. Only your person changes it, in the app: https:\/\/x\.test\/projects\/p6/);
  assert.match(docs.markLiveText('unsaid', f), /did not see these words in a prompt your person typed in this session in the last 30 minutes/);
  assert.match(docs.markLiveText('changed', f), /changed production just now; read it again/);
  assert.equal(docs.markLiveText('ok', f), 'Marked Live Six live on main or master on acme/live-six: the project this session is on now.');
});
