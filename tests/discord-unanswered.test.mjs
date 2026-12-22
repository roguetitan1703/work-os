// Which bug-channel reports have no line posted on Discord yet (source.noted unset).
// Run: node --test --experimental-strip-types --no-warnings --conditions=react-server tests/discord-unanswered.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { replyStep, staleReports, unansweredReports } from '../lib/discord/unanswered.ts';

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

// ---- replyStep: a task has one line ----
const ls = (over = {}) => ({ kind: 'discord', tracked: 'issue', channelId: 'X', ...over });
const rec = { replyId: 'R', replyChannelId: 'C' };

test('line: an issue with no reply yet posts the Recorded reply', () => assert.deepEqual(replyStep(ls(), false), { step: 'post-recorded' }));
test('line: an issue with a Recorded reply edits it', () => assert.deepEqual(replyStep(ls(rec), false), { step: 'edit-recorded', channelId: 'C', messageId: 'R' }));
test('line: an emoji task with a reply posts its line', () => assert.deepEqual(replyStep(ls({ tracked: 'emoji', ...rec }), false), { step: 'post-line' }));
test('line: a second call on a noted report is refused at the Recorded reply', () => assert.deepEqual(replyStep(ls({ noted: true, ...rec }), false), { step: 'has-line', at: { channelId: 'C', messageId: 'R' } }));
test('line: replace on it edits the Recorded reply', () => assert.deepEqual(replyStep(ls({ noted: true, ...rec }), true), { step: 'replace', channelId: 'C', messageId: 'R' }));
test('line: a noted task with a lineId is replaced or refused there', () => {
  const src = ls({ tracked: 'emoji', noted: true, lineId: 'L', ...rec });
  assert.deepEqual(replyStep(src, true), { step: 'replace', channelId: 'X', messageId: 'L' });
  assert.deepEqual(replyStep(src, false), { step: 'has-line', at: { channelId: 'X', messageId: 'L' } });
});
test('line: a noted task whose line was not kept', () => {
  const src = ls({ tracked: 'emoji', noted: true });
  assert.deepEqual(replyStep(src, true), { step: 'no-message' });
  assert.deepEqual(replyStep(src, false), { step: 'has-line', at: null });
});
test('line: replace on a task with no line yet is ignored', () => assert.deepEqual(replyStep(ls(), true), { step: 'post-recorded' }));

// ---- staleReports: Blocked after a line, 7 days with no news ----
const cutoff = day(7);
const sr = (ref, over = {}, src = {}) => ({ ref, status: 'Blocked', updatedAt: day(8).toISOString(), source: { kind: 'discord', tracked: 'issue', noted: true, ...src }, ...over });

test('stale: a Blocked, noted report 8 days quiet is listed', () => assert.deepEqual(staleReports([sr(1)], cutoff), [1]));

test('stale: 6 days quiet, no line, a Need, another task, other status or kind, no updatedAt are not listed', () => {
  const l = [
    sr(2, { updatedAt: day(6).toISOString() }),
    sr(3, {}, { noted: false }),
    sr(4, { need: { id: 'n' } }),
    sr(5, { dependsOn: ['t1'] }),
    sr(6, { status: 'In Progress' }),
    sr(7, {}, { tracked: 'emoji' }),
    sr(8, {}, { kind: 'mail' }),
    sr(9, { status: 'Dropped' }),
    sr(10, { updatedAt: undefined }),
  ];
  assert.deepEqual(staleReports(l, cutoff), []);
});

test('stale: a Need closed 2 days ago is news, one closed 9 days ago is not', () => {
  assert.deepEqual(staleReports([sr(11, { needClosedAt: day(2).toISOString() }), sr(12, { needClosedAt: day(9).toISOString() })], cutoff), [12]);
});
