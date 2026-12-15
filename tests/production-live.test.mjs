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
