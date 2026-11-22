// PreToolUse hook for the Work OS MCP tools (sync, a few hundred ms at most): this session is about to call a Work OS tool WITHOUT its
// session id. Claude Code reaches Work OS over OAuth, which carries no session, so the server cannot tell which session such a call is;
// this note (POST /api/agent/event, event mcp: the tool's name and a hash of its arguments, never the arguments) lets it: the next call of that tool with those arguments takes the note and is this
// session (lib/session/resolve.ts). A call that passes `session` needs no note. No token, no session id, a slow or failed post:
// nothing. Never prints and never denies: the tool call goes on whatever happens here.
import { bindHash, workOsToolOf } from './hook-work-os-tools.mjs';
import { postAgent, readKept, readMarker, withinDeadline } from './hook-lib.mjs';

export const BIND_POST_MS = 1200;

export async function mcpBind(input) {
  try {
    const sid = input?.session_id;
    if (!sid || typeof input.tool_input?.session === 'string') return null;
    const name = workOsToolOf(input.tool_name);
    if (!name) return null; // not one of Work OS's tools (whatever the server is called)
    if (!readMarker(sid)?.binds) return null; // the server did not say it takes mcp notes (an old server): none is sent
    const token = readKept(sid);
    if (!token) return null;
    const ms = withinDeadline(BIND_POST_MS);
    if (ms < 150) return null;
    await postAgent('/api/agent/event', token, { event: 'mcp', tool: name, hash: bindHash(name, input.tool_input) }, ms);
  } catch { /* fail open */ }
  return null;
}

export const handle = mcpBind;
