// case: groundwork-s10
// Groundwork S10 (docs/plans/groundwork.md R5c): the usage of one session record that ran /clear (cc1, then cc2) is one group under
// the record's own account, not two groups under the worker's. The pure parts (lib/data/usage-ident.ts) are tested here, with no
// database; saveUsage and usageReport (lib/data/claude-usage.ts) call them and are covered by tests/e2e/claude-usage.mjs.
// Run: node --test --experimental-strip-types --no-warnings --conditions=react-server tests/usage-session.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { stampOf, groupKey } from '../lib/data/usage-ident.ts';

const X = 'a'.repeat(16), Y = 'b'.repeat(16);
const cc1 = '11111111-1111-4111-8111-111111111111', cc2 = '22222222-2222-4222-8222-222222222222', other = '33333333-3333-4333-8333-333333333333';
const rec = { _id: 'rec1', accountId: Y, ccSessions: [cc1, cc2] };

test('cc1 and cc2 of one record: one group, account Y (the record\'s), though the worker said X', () => {
  const rows = [cc1, cc2].map(sessionId => ({ deviceId: 'dev1', sessionId, ...stampOf([rec], sessionId, X) }));
  assert.equal(new Set(rows.map(groupKey)).size, 1);
  assert.deepEqual(rows.map(r => r.acct), [Y, Y]);
  assert.deepEqual(rows.map(r => r.ident), ['rec1', 'rec1']);
});

test('a record with no accountId keeps the worker\'s account; the ident is still stored', () => {
  const r = stampOf([{ ...rec, accountId: undefined }], cc2, X);
  assert.equal(r.acct, X);
  assert.equal(r.ident, 'rec1');
});

test('a session with no record is grouped by its own id and keeps the worker\'s account', () => {
  const r = stampOf([rec], other, X);
  assert.equal(r.acct, X);
  assert.equal(r.ident, undefined);
  assert.equal(groupKey({ deviceId: 'dev1', sessionId: other, ...r }), `dev1|${other}`);
});

test('two records stay two groups', () => {
  const a = stampOf([rec, { _id: 'rec2', ccSessions: [other] }], cc1, X), b = stampOf([rec, { _id: 'rec2', ccSessions: [other] }], other, X);
  assert.notEqual(groupKey({ deviceId: 'dev1', sessionId: cc1, ...a }), groupKey({ deviceId: 'dev1', sessionId: other, ...b }));
});
