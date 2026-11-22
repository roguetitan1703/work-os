// The names of Work OS's MCP tools (lib/mcp/docs.ts TOOLS). The mcp-bind hook matches a tool call by these names after the last "__", not by
// the server's name: the same tools arrive as mcp__work-os__<tool> (a Claude Code connector) and as mcp__<uuid>__<tool> (the claude.ai connector
// the desktop app shows to Claude Code). worker/test/hook-mcp-bind.test.mjs checks this list against TOOLS.
import { createHash } from 'node:crypto';
export const WORK_OS_TOOLS = [
  'mail_needs_attention',
  'mail_search',
  'mail_read',
  'mail_attachment',
  'mail_send',
  'mail_reply',
  'mail_forward',
  'mail_move',
  'mail_flag',
  'mail_delete',
  'mail_folders',
  'mail_message_to_task',
  'start_work',
  'set_doing',
  'slot',
  'end_work',
  'feedback',
  'declutter',
  'list_sessions',
  'get_state',
  'list_parked',
  'list_decisions',
  'save_state',
  'import_state',
  'send_message',
  'message_status',
  'reply',
  'daily_summary',
  'list_tasks',
  'get_task',
  'add_task',
  'update_task',
  'log_progress',
  'hand_in',
  'complete_task',
  'add_comment',
  'apply_changes',
  'get_project',
  'delete_task',
  'restore_task',
  'write_note',
  'read_note',
  'list_notes',
  'delete_note',
  'list_trash',
  'update_checklist',
  'list_projects',
  'add_project',
  'update_project',
  'discord_needs_attention',
  'discord_list_channels',
  'discord_read_messages',
  'discord_attachment',
  'discord_reply',
  'ask',
  'needs',
  'propose_order',
  'withdraw_need',
  'usage',
  'recent_activity',
];
export const workOsToolOf = toolName => {
  if (typeof toolName !== 'string') return null;
  const name = toolName.slice(toolName.lastIndexOf('__') + 2);
  return WORK_OS_TOOLS.includes(name) ? name : null;
};

// The hash that ties a bind note to one call (the server's twin: lib/session/bind-hash.ts, the same vector in both tests): the tool's short
// name plus its arguments as canonical JSON (keys sorted, undefined left out), SHA-256, first 16 hex characters. `session` is never part of it.
export const canonicalJson = v => {
  if (Array.isArray(v)) return `[${v.map(x => canonicalJson(x === undefined ? null : x)).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).filter(k => v[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonicalJson(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};
export const bindHash = (tool, args) => {
  const { session: _s, ...rest } = args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  return createHash('sha256').update(`${tool}\n${canonicalJson(rest)}`).digest('hex').slice(0, 16);
};
