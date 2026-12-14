// case: groundwork-s4. lib/fact-headers.ts (re-exported by request-context.ts) reads the hook's fact headers: host, model, account, account id. Each is decoded inside a try and
// validated; anything else is ignored (undefined). Run: node --experimental-strip-types --no-warnings --test tests/header-facts.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as rc from '../lib/fact-headers.ts';

test('hostHeader: letters, digits, dot, underscore, hyphen, 1 to 40, lowercased', () => {
  assert.equal(rc.hostHeader('VICTUS'), 'victus');
  assert.equal(rc.hostHeader('my-pc_1.local'), 'my-pc_1.local');
  assert.equal(rc.hostHeader('a b'), undefined);
  assert.equal(rc.hostHeader('x'.repeat(41)), undefined);
  assert.equal(rc.hostHeader(''), undefined);
  assert.equal(rc.hostHeader(null), undefined);
  assert.equal(rc.hostHeader('%E0%A4%A'), undefined); // a bad percent sequence does not throw
});

test('modelHeader: letters, digits, space and ._()-, 1 to 60, decoded', () => {
  assert.equal(rc.modelHeader(encodeURIComponent('Opus 4.8 (1M)')), 'Opus 4.8 (1M)');
  assert.equal(rc.modelHeader('bad;value'), undefined);
  assert.equal(rc.modelHeader('x'.repeat(61)), undefined);
});

test('accountHeader: one line with no @, 1 to 40', () => {
  assert.equal(rc.accountHeader(encodeURIComponent('om-max')), 'om-max');
  assert.equal(rc.accountHeader(encodeURIComponent('om@a.com')), undefined);
  assert.equal(rc.accountHeader(encodeURIComponent('two\nlines')), undefined);
  assert.equal(rc.accountHeader('x'.repeat(81)), undefined);
  assert.equal(rc.accountHeader(encodeURIComponent('om max '.repeat(6))), undefined, 'over 40: the start route and setIdentity cut at 40');
  assert.equal(rc.accountHeader(encodeURIComponent('om max '.repeat(5) .trim())), 'om max om max om max om max om max');
});

test('accountIdHeader: 16 lowercase hex', () => {
  assert.equal(rc.accountIdHeader('0123456789abcdef'), '0123456789abcdef');
  assert.equal(rc.accountIdHeader('0123456789ABCDEF'), undefined);
  assert.equal(rc.accountIdHeader('0123'), undefined);
});

test('accountHeader drops a label that looks like a key or a token (the start route\'s test), before anything stores it', () => {
  assert.equal(rc.accountHeader('om'), 'om');
  for (const bad of ['sk-ant-abc', 'wkr_abcdef', 'wos_abcdef', 'ghp_abcdef', 'xoxb-1', ' sk-ant-abc', 'a'.repeat(32), 'abc_' + 'd'.repeat(32)]) assert.equal(rc.accountHeader(encodeURIComponent(bad)), undefined, bad);
});
