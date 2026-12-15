// Which bug-channel reports have no line posted on Discord yet (source.noted unset).
// Run: node --test --experimental-strip-types --no-warnings --conditions=react-server tests/discord-unanswered.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { unansweredReports } from '../lib/discord/unanswered.ts';

const NOW = new Date('2026-12-16T12:00:00Z');
const day = n => new Date(NOW.getTime() - n * 86_400_000);
const t = (ref, over = {}, createdAt = day(1).toISOString()) => ({ ref, status: 'Not Started', createdAt, source: { kind: 'discord', tracked: 'issue', ...over } });

test('an open report with no line posted is listed', () => {
  assert.deepEqual(unansweredReports([t(7)], NOW), { count: 1, refs: ['#7'], oldestDays: 1 });
});

test('a noted report, an emoji task and a task from elsewhere are not', () => {
  assert.equal(unansweredReports([t(1, { noted: true }), t(2, { tracked: 'emoji' }), { ref: 3, status: 'Not Started', createdAt: day(2).toISOString() }], NOW), null);
});

test('a Done report is not listed', () => assert.equal(unansweredReports([{ ...t(4), status: 'Done' }], NOW), null));

test('nothing open: null', () => assert.equal(unansweredReports([], NOW), null));

test('at most 5 refs, the count is all, oldestDays is the oldest', () => {
  const l = [1, 2, 3, 4, 5, 6, 7].map(n => t(n, {}, day(n).toISOString()));
  const r = unansweredReports(l, NOW);
  assert.equal(r.count, 7);
  assert.deepEqual(r.refs, ['#1', '#2', '#3', '#4', '#5']);
  assert.equal(r.oldestDays, 7);
});
