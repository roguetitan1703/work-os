// Whether an OAuth client is Claude Code itself (the only app that gets the session rules of lib/session/resolve.ts). No imports at all, so
// scripts and tests load this file directly (node --experimental-strip-types): the two functions only read strings and arrays.

/** Whether a registered redirect address is a loopback one (http on this computer): how Claude Code and other terminal apps receive the sign-in. */
export const isLoopbackUri = (u: string): boolean => {
  try {
    const x = new URL(u);
    return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
  } catch {
    return false;
  }
};

/**
 * Whether a client is Claude Code itself (the only app that gets the session rules of lib/session/resolve.ts): every registered
 * address is a loopback one AND it registered as "Claude Code ...". The name is the app's own word (anyone can register it), so
 * this only keeps other well-behaved apps (Cursor, VS Code, ChatGPT) out; it is no proof, and faking it gains little: such an app
 * only gets session rules, never more access.
 */
export function isClaudeCodeClient(name: unknown, uris: unknown): boolean {
  const list = Array.isArray(uris) ? uris.map(String) : [];
  return typeof name === 'string' && name.trim().toLowerCase().startsWith('claude code') && list.length > 0 && list.every(isLoopbackUri);
}
