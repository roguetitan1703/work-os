// case: groundwork-s1
// The state owner (Groundwork S1, lib/session/state.ts and its pure parts in lib/data/presence-state.ts and lib/live.ts):
// offBy and gone, the one freshness rule for the worker's list, reachable, and the poll record the wait route writes.
// state() itself loads evidence from the database and is covered by tests/e2e/state-replay.mjs; this file has no database.
// Run: node --test --experimental-strip-types --no-warnings --conditions=react-server tests/session-state.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { presenceState, listCurrent, reachableOf, DAEMON_FRESH_MS } from '../lib/data/presence-state.ts';
import { pollStart, pollOpen } from '../lib/live.ts';

const now = Date.now();
const ago = min => new Date(now - min * 60_000);

test('a real pollStart held open gives reachable now; 6 seconds after it ends, next-turn', () => {
  const end = pollStart('o1', 'u1:s1');
  assert.equal(pollOpen('o1', 'u1:s1'), true);
  assert.equal(reachableOf('idle', pollOpen('o1', 'u1:s1')), 'now');
  end();
  assert.equal(pollOpen('o1', 'u1:s1'), true, 'closed less than 5 seconds ago still counts');
  assert.equal(pollOpen('o1', 'u1:s1', Date.now() + 6_000), false);
  assert.equal(reachableOf('idle', pollOpen('o1', 'u1:s1', Date.now() + 6_000)), 'next-turn');
});

test('a second poll for the same key counts separately; the record is per organization', () => {
  const a = pollStart('o2', 'u1:s2');
  const b = pollStart('o2', 'u1:s2');
  a();
  assert.equal(pollOpen('o2', 'u1:s2', Date.now() + 60_000), true, 'the second poll is still open');
  b();
  assert.equal(pollOpen('o2', 'u1:s2', Date.now() + 60_000), false);
  assert.equal(pollOpen('o3', 'u1:s2'), false);
  a(); // ending twice changes nothing
});

test('working is reachable now, off is not reachable', () => {
  assert.equal(reachableOf('working', false), 'now');
  assert.equal(reachableOf('waiting', false), 'next-turn');
  assert.equal(reachableOf('off', true), 'no');
});

test('endedAt gives off by end, reachable no, and gone only 30 minutes later', () => {
  const r = { lastSeen: ago(1), activity: { state: 'idle', at: ago(1) }, endedAt: ago(1) };
  const st = presenceState(r, { now });
  assert.equal(st.state, 'off');
  assert.equal(st.offBy, 'end');
  assert.equal(st.gone, false);
  assert.equal(reachableOf(st.state, false), 'no');
  assert.equal(presenceState({ ...r, lastSeen: ago(31), activity: { state: 'idle', at: ago(31) }, endedAt: ago(31) }, { now }).gone, true);
  assert.equal(presenceState({ ...r, lastSeen: ago(31), activity: { state: 'idle', at: ago(31) }, endedAt: ago(29) }, { now }).gone, false, 'the newest of the three counts');
});

test('a current list with running false gives off by stopped', () => {
  const st = presenceState({ lastSeen: ago(1), activity: { state: 'idle', at: ago(1) } }, { now, daemon: 'stopped' });
  assert.equal(st.state, 'off');
  assert.equal(st.offBy, 'stopped');
});

test('the one freshness rule: connected worker, or a list under 5 minutes old', () => {
  assert.equal(listCurrent(ago(4), false, now), true);
  assert.equal(listCurrent(new Date(now - DAEMON_FRESH_MS - 1), false, now), false);
  assert.equal(listCurrent(ago(60), true, now), true);
});

test('the idle-off-no-wake row: idle and not gone with the process running; off by silence and gone with no list', () => {
  const row = { lastSeen: ago(60), activity: { state: 'idle', at: ago(90) }, hook: 4 };
  const withList = presenceState(row, { now, daemon: 'running' });
  assert.equal(withList.state, 'idle');
  assert.equal(withList.gone, false);
  const noList = presenceState(row, { now });
  assert.equal(noList.state, 'off');
  assert.equal(noList.offBy, 'silent');
  assert.equal(noList.gone, true);
});

test('a hook 3 row with no activity is idle for every caller; hook 2 is idle only while a poll is open', () => {
  assert.equal(presenceState({ lastSeen: ago(1), hook: 3 }, { now }).state, 'idle');
  assert.equal(presenceState({ lastSeen: ago(1), hook: 2 }, { now }).state, 'working');
  assert.equal(presenceState({ lastSeen: ago(1), hook: 2 }, { now, polling: true }).state, 'idle');
  assert.equal(presenceState({ lastSeen: ago(1), hook: 2 }, { now, polling: true, needs: true }).state, 'waiting');
  assert.equal(presenceState({ lastSeen: ago(1), endedAt: ago(1) }, { now, polling: true }).state, 'off');
});
