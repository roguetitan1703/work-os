// case: groundwork-s5 (typed facts ignored). chooseFacts (lib/session/choose-facts.ts, the pure core of factsOf in lib/session/start-args.ts) decides where a session's machine,
// model and account come from, field by field: the session's record; else the hook's header facts; else the call's arguments, only when the hook made the call;
// else the facts on the session's own presence row. A value a model typed (a call with no hook header) is never read. Every value below is made up.
// Run: node --experimental-strip-types --no-warnings --test tests/typed-facts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseFacts, isHookRow } from '../lib/session/choose-facts.ts';

const typed = { machine: 'Victus', model: 'Opus 4.8', account: 'om-max' };

test('a call the hook did not make: typed values are never read', () => {
  assert.deepEqual(chooseFacts({ hook: false, typed }), { machine: '' });
});

test('a call the hook did not make takes the session\'s own row, not the typed values', () => {
  assert.deepEqual(chooseFacts({ hook: false, typed, row: { machine: 'dev-1', model: 'Opus 4.7', account: 'om' } }), { machine: 'dev-1', model: 'Opus 4.7', account: 'om' });
});

test('the hook\'s arguments count when the hook header is there (an old hook copy)', () => {
  assert.deepEqual(chooseFacts({ hook: true, typed }), { machine: 'Victus', model: 'Opus 4.8', account: 'om-max' });
});

test('the header facts come before the hook\'s arguments, and the record\'s device before the header', () => {
  const header = { host: 'victus', model: 'Opus 4.8', account: 'om' };
  assert.deepEqual(chooseFacts({ hook: true, header, typed }), { machine: 'victus', model: 'Opus 4.8', account: 'om' });
  assert.equal(chooseFacts({ hook: true, header, typed, recordDevice: 'dev-9' }).machine, 'dev-9');
});

test('each field falls through on its own', () => {
  assert.deepEqual(chooseFacts({ hook: true, header: { model: 'Opus 4.8' }, typed: { account: 'om' }, row: { machine: 'dev-1' } }), { machine: 'dev-1', model: 'Opus 4.8', account: 'om' });
});

test('an empty or blank value is no fact', () => {
  assert.deepEqual(chooseFacts({ hook: true, typed: { machine: '  ', model: '', account: ' ' }, row: { machine: 'dev-1' } }), { machine: 'dev-1' });
});

test('a key-shaped account is no fact: a hook whose header was dropped does not fall back to it', () => {
  const accountOk = v => !/@|[A-Za-z0-9_-]{32,}/.test(v);
  assert.deepEqual(chooseFacts({ hook: true, typed: { machine: 'Victus', account: 'om@example.com' }, accountOk }), { machine: 'Victus' });
  assert.deepEqual(chooseFacts({ hook: true, typed: { account: 'om@example.com' }, row: { account: 'om' }, accountOk }), { machine: '', account: 'om' });
});

test('a row a model\'s start_work made (hook 1, from the label) is not a hook row', () => {
  assert.equal(isHookRow({ hook: 1 }), false);
  assert.equal(isHookRow({ hook: 5, hookFromLabel: true }), false);
  assert.equal(isHookRow({ hook: 5 }), true);
  assert.equal(isHookRow({ ccSession: 'abc' }), true);
  assert.equal(isHookRow({}), false);
});
