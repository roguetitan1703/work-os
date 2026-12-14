// case: migration-step1
// lib/session/no-id.ts: the answer for a call that names no usable session id, and whether the call keeps a key row (keyRow).
// noIdAnswer(f: { oauth, code, dispatched, chat }, toolName): oauth = the caller's key is an OAuth token; code = it is Claude Code's own client;
// dispatched = a dispatched run; chat = an OAuth app that is a claude.ai chat connector (not Claude Code, agent 'claude').
// Run: node --experimental-strip-types --no-warnings --test tests/session-no-id.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noIdAnswer } from '../lib/session/no-id.ts';

const F = (o = {}) => ({ oauth: true, code: false, dispatched: false, chat: false, ...o });

test('a chat connector with no id keeps its key row', () => {
  const r = noIdAnswer(F({ chat: true }), 'start_work');
  assert.equal(r.how, 'chat');
  assert.equal(r.keyRow, true);
});

test('another OAuth app with no id keeps its key row', () => {
  const r = noIdAnswer(F(), 'list_tasks');
  assert.equal(r.how, 'none');
  assert.equal(r.keyRow, true);
});

test('a dispatched OAuth caller that is not Claude Code is a chat and keeps its key row', () => {
  for (const chat of [true, false]) {
    const r = noIdAnswer(F({ dispatched: true, chat }), 'start_work');
    assert.equal(r.how, 'chat', `chat=${chat}`);
    assert.equal(r.keyRow, true, `chat=${chat}`);
  }
});

test('Claude Code with no id: start_work gets an unlinked row of its own, no key row', () => {
  const r = noIdAnswer(F({ code: true }), 'start_work');
  assert.equal(r.how, 'unlinked');
  assert.match(String(r.sid), /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  assert.ok(!r.keyRow);
  assert.ok(!r.noKey);
});

test('Claude Code with no id: any other tool has no session (noKey), no key row', () => {
  for (const tool of ['list_tasks', 'set_doing', 'message_status', 'send_message']) {
    const r = noIdAnswer(F({ code: true }), tool);
    assert.equal(r.how, 'none', tool);
    assert.equal(r.noKey, true, tool);
    assert.ok(!r.keyRow, tool);
  }
});

test('a dispatched Claude Code run with no id has no key row', () => {
  const r = noIdAnswer(F({ code: true, dispatched: true }), 'start_work');
  assert.equal(r.how, 'none');
  assert.ok(!r.keyRow);
});

test('a static key (not OAuth) with no id: none, no key row', () => {
  for (const tool of ['start_work', 'list_tasks']) {
    const r = noIdAnswer(F({ oauth: false }), tool);
    assert.equal(r.how, 'none', tool);
    assert.ok(!r.keyRow, tool);
  }
});
