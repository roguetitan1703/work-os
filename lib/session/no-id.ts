import { randomUUID } from 'node:crypto';

// The answer for a call that names no usable session id (lib/session/resolve.ts computes the four facts from the verified caller; this file
// holds no key-type test). Import-free on purpose, so a unit test loads it (tests/session-no-id.test.mjs).
//   oauth       the caller's key is an OAuth token
//   code        it is Claude Code's own OAuth client (lib/session/code-client.ts)
//   dispatched  a dispatched run
//   chat        an OAuth app that is not Claude Code, with agent 'claude' (a claude.ai connector)
// keyRow: the call keeps the row of its key, so start_work hands it no session id. Claude Code's own client never does.
export type NoId = {
  sid?: string;
  how: 'unlinked' | 'chat' | 'none';
  noKey?: true;
  keyRow?: true;
};

export function noIdAnswer(f: { oauth: boolean; code: boolean; dispatched: boolean; chat: boolean }, toolName: string): NoId {
  if (!f.oauth) return { how: 'none' };
  if (f.dispatched) return f.code ? { how: 'none' } : { how: 'chat', keyRow: true };
  if (!f.code && !f.chat) return { how: 'none', keyRow: true }; // another OAuth app: its own key row, as before
  if (!f.code) return { how: 'chat', keyRow: true };
  if (toolName === 'start_work') return { sid: randomUUID(), how: 'unlinked' };
  return { how: 'none', noKey: true };
}
