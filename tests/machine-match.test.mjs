// case: groundwork-s6. lib/data/machine-match.ts is the pure rule set for "which computer is this name": cleanMachine, machineKey, pickDevice, normalizePath,
// codeLocationKey. It has no imports, so node runs it as it is (the backfill script imports it). Every value below is made up.
// Run: node --experimental-strip-types --no-warnings --test tests/machine-match.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanMachine, codeLocationKey, machineKey, normalizePath, pickDevice } from '../lib/data/machine-match.ts';
import { readFileSync } from 'node:fs';

test('the module imports nothing (node can run it as it is)', () => {
  assert.equal(/^\s*import\s/m.test(readFileSync(new URL('../lib/data/machine-match.ts', import.meta.url), 'utf8')), false);
});

test('cleanMachine: lowercase, odd runs become a dash, trimmed, at most 40', () => {
  assert.equal(cleanMachine('  Victus Knight '), 'victus-knight');
  assert.equal(cleanMachine('A!!B'), 'a-b');
  assert.equal(cleanMachine('x'.repeat(60)).length, 40);
  assert.equal(cleanMachine('!!!'), '');
  assert.equal(cleanMachine(null), '');
});

test('machineKey: the Where key; never empty, at most 40', () => {
  assert.equal(machineKey('Victus Knight'), 'Victus_Knight');
  assert.equal(machineKey(''), 'machine');
  assert.equal(machineKey('a'.repeat(60)).length, 40);
});

const dev = (id, name, ownerId, hosts = []) => ({ _id: id, name, ownerId, hosts });

test('pickDevice: the name or id first, in any case, and a clean form of it', () => {
  const ds = [dev('d1', 'Victus-Knight', 'u1', ['victus']), dev('d2', 'Laptop', 'u1')];
  assert.equal(pickDevice(ds, 'victus-knight', 'u1').device._id, 'd1');
  assert.equal(pickDevice(ds, 'Victus Knight', 'u1').device._id, 'd1');
  assert.equal(pickDevice(ds, 'd2', 'u1').device._id, 'd2');
});

test('pickDevice: a host that exactly one of the person\'s devices has; two is ambiguous; none is nothing', () => {
  const ds = [dev('d1', 'A', 'u1', ['victus']), dev('d2', 'B', 'u1', ['shared']), dev('d3', 'C', 'u1', ['shared']), dev('d4', 'D', 'u2', ['victus'])];
  assert.equal(pickDevice(ds, 'VICTUS', 'u1').device._id, 'd1');
  assert.deepEqual(pickDevice(ds, 'shared', 'u1'), { ambiguous: true });
  assert.deepEqual(pickDevice(ds, 'nobox', 'u1'), {});
  assert.deepEqual(pickDevice(ds, '   ', 'u1'), {});
});

test('normalizePath and codeLocationKey: the key cleanCodeLocations dedupes on', () => {
  assert.equal(normalizePath('C:\\Code\\X\\'), 'c:/code/x');
  assert.equal(normalizePath('/srv/App'), '/srv/App');
  const a = { remote: 'o/n', path: 'C:/Code/X', machine: 'pc', by: 'u1', branch: 'main', subdir: 'api', host: 'h' };
  assert.equal(codeLocationKey(a), codeLocationKey({ ...a, path: 'c:/code/x' }));
  for (const k of ['remote', 'path', 'machine', 'by', 'branch', 'subdir', 'host']) assert.notEqual(codeLocationKey(a), codeLocationKey({ ...a, [k]: 'other' }), k);
});
