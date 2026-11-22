import { createHash } from 'node:crypto';

// The hash that ties a hook's mcp note to ONE call (lib/session/resolve.ts): the tool's short name plus its arguments as canonical JSON
// (keys sorted, undefined left out), SHA-256, first 16 hex characters. worker/hook-work-os-tools.mjs (bindHash) computes the same on the
// hook's side; tests/bind-hash.test.mjs and worker/test/hook-mcp-bind.test.mjs hold the same vector, so the two cannot drift apart.
// The hash sees the arguments as the server parsed them: a tool whose schema adds a nested default (a task's recurrence interval) hashes
// differently there, the note is not matched, and that call falls to the active guess or an unlinked row (never a wrong session).
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(x => canonicalJson(x === undefined ? null : x)).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

export function bindHash(tool: string, args: unknown): string {
  const { session: _session, ...rest } = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : ({} as Record<string, unknown>);
  return createHash('sha256').update(`${tool}\n${canonicalJson(rest)}`).digest('hex').slice(0, 16);
}
