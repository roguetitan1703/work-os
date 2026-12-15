// Where a Discord notice goes (decision 7, Groundwork S7): the lead's key while it is live; otherwise a message with no toSids (a later session sees the report in its start brief).
// Run: node --test --experimental-strip-types --no-warnings --conditions=react-server tests/discord-tell-lead.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { tellLeadTarget } from '../lib/discord/tell-target.ts';

const project = { _id: 'p1', name: 'P' };
const row = { _id: 'r1', userId: 'u1', key: 'k1' };

test('a live lead gets the notice on its own key', () => {
  const t = tellLeadTarget({ row, gone: false }, project);
  assert.equal(t.kind, 'session');
  assert.deepEqual(t.rows, [row]);
});

test('a gone lead is not written to: a reply with no toSids', () => {
  const t = tellLeadTarget({ row, gone: true }, project);
  assert.equal(t.kind, 'reply');
  assert.deepEqual(t.toSids, []);
});

test('no lead: the same reply', () => {
  const t = tellLeadTarget(null, project);
  assert.equal(t.kind, 'reply');
  assert.deepEqual(t.toSids, []);
});
