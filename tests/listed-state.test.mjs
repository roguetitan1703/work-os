// case: groundwork-s8-review
// The word for a session a computer lists with no hook row (listedState, lib/session/state.ts) and the Claude page's wordOf
// (lib/data/claude-overview.ts), including the quiet rule for computer-only rows. No database.
// Run: node --test --experimental-strip-types --no-warnings --conditions=react-server tests/listed-state.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { listedState, LISTED_WORKING_MS, wordOf } from '../lib/data/presence-state.ts';

const now = Date.now();
const ago = min => new Date(now - min * 60_000);
const cur = { now, listAt: ago(1) };
const it = (min, x = {}) => ({ daemon: 'running', lastActiveAt: ago(min), subagents: 0, ...x });

test('listed, process runs, transcript written under 2 minutes ago: working', () => {
  assert.equal(LISTED_WORKING_MS, 120_000);
  assert.equal(listedState(it(1), cur), 'working');
  assert.equal(listedState(it(3), cur), 'idle');
});

test('listed, subagents run: working; stopped: off whatever the time', () => {
  assert.equal(listedState(it(40, { subagents: 2 }), cur), 'working');
  assert.equal(listedState(it(0, { daemon: 'stopped' }), cur), 'off', 'a -p run that just exited is off');
});

test('listed, running, quiet for over 2 hours: quiet; 90 minutes: idle', () => {
  assert.equal(listedState(it(90), cur), 'idle');
  assert.equal(listedState(it(121), cur), 'quiet');
});

test('a stale list says nothing about the process: never working, off after 30 quiet minutes', () => {
  const stale = { now, listAt: ago(10) };
  assert.equal(listedState(it(0), stale), 'idle');
  assert.equal(listedState(it(31), stale), 'off');
  assert.equal(listedState(it(0), { ...stale, connected: true }), 'working', 'a held stream makes the list current');
});

test('no word from the computer: idle within 30 minutes, then off', () => {
  assert.equal(listedState(it(5, { daemon: 'unknown' }), cur), 'idle');
  assert.equal(listedState(it(45, { daemon: 'unknown' }), cur), 'off');
  // lead ruling, S8 review 2: an unknown listed item with a fresh transcript on a current list reads Working, as dev did; a stale list never does
  assert.equal(listedState(it(1, { daemon: 'unknown' }), cur), 'working');
  assert.equal(listedState(it(3, { daemon: 'unknown' }), cur), 'idle');
  assert.equal(listedState(it(1, { daemon: 'unknown' }), { now, listAt: ago(10) }), 'idle');
  // subagents run: working even when the transcript is 5 minutes old (an unknown item, current list); a stale list never
  assert.equal(listedState(it(5, { daemon: 'unknown', subagents: 2 }), cur), 'working');
});

test('wordOf: the quiet rule for a computer-only row, subagents, waiting, off', () => {
  const row = min => ({ lastSeen: ago(min), activity: { state: 'idle', at: ago(min) } });
  const st = (state, x = {}) => ({ state, since: ago(1), gone: false, reachable: 'next-turn', waitingOn: false, daemon: 'running', subagents: 0, ...x });
  assert.equal(wordOf(row(10), st('idle'), now), 'idle');
  assert.equal(wordOf(row(200), st('idle'), now), 'quiet');
  assert.equal(wordOf(row(200), st('idle', { subagents: 1 }), now), 'working');
  assert.equal(wordOf(row(200), st('waiting'), now), 'waiting');
  assert.equal(wordOf(row(10), st('off'), now), 'off');
});
