// lib/session/code-client.ts: which OAuth client is Claude Code itself. Run: node --experimental-strip-types --no-warnings --test tests/code-client.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isClaudeCodeClient, isLoopbackUri } from '../lib/session/code-client.ts';

test('isLoopbackUri: http on this computer only', () => {
  for (const u of ['http://localhost:1234/cb', 'http://127.0.0.1:5/cb', 'http://[::1]:9/cb']) assert.equal(isLoopbackUri(u), true, u);
  for (const u of ['https://localhost/cb', 'http://example.com/cb', 'not a url']) assert.equal(isLoopbackUri(u), false, u);
});

test('isClaudeCodeClient: the name and only loopback redirects', () => {
  const loop = ['http://localhost:1234/cb', 'http://127.0.0.1:2/cb'];
  assert.equal(isClaudeCodeClient('Claude Code (work-os)', loop), true);
  assert.equal(isClaudeCodeClient('Claude Code (work-os)', [...loop, 'https://example.com/cb']), false);
  assert.equal(isClaudeCodeClient('Claude Code (work-os)', []), false);
  assert.equal(isClaudeCodeClient('Cursor', loop), false);
  assert.equal(isClaudeCodeClient(42, loop), false);
});
