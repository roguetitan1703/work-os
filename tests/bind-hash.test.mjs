// The server's bind hash (lib/session/bind-hash.ts) equals the hook's (worker/hook-work-os-tools.mjs): one vector in both tests.
// Run: node --test --experimental-strip-types tests/bind-hash.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindHash } from '../lib/session/bind-hash.ts';
import { bindHash as hookHash } from '../worker/hook-work-os-tools.mjs';

const a = { task: 12, note: 'x', nested: { z: 1, a: [2, null] }, gone: undefined, session: 's' };

test('the vector the hook test holds', () => {
  assert.equal(bindHash('set_doing', a), '67fee07864849bbb');
  assert.equal(hookHash('set_doing', a), bindHash('set_doing', a));
});

test('key order, undefined and session do not matter; another tool or argument does', () => {
  assert.equal(bindHash('set_doing', { nested: { a: [2, null], z: 1 }, note: 'x', task: 12, extra: undefined }), '67fee07864849bbb');
  assert.notEqual(bindHash('set_doing', { task: 13 }), bindHash('set_doing', { task: 12 }));
  assert.notEqual(bindHash('get_task', { task: 12 }), bindHash('set_doing', { task: 12 }));
  assert.equal(bindHash('list_projects', undefined), bindHash('list_projects', {}));
});
