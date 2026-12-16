// The Work OS tool names (lib/mcp/docs.ts TOOLS) and which MCP server is Work OS. The pre-tool hook matches a call by these names after the
// last "__", under any server prefix (mcp__work-os__<tool>, mcp__<uuid>__<tool>), and checks the server with isWorkOsServer.
// worker/test/hook-work-os-tools.test.mjs checks this list against TOOLS.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  'mark_live',
];
export const workOsToolOf = toolName => {
  if (typeof toolName !== 'string') return null;
  const name = toolName.slice(toolName.lastIndexOf('__') + 2);
  return WORK_OS_TOOLS.includes(name) ? name : null;
};

/** A Work OS credential anywhere in a text: a Claude Code key, an OAuth token, a device key, a session token or a run key. */
export const SECRET = /(?<![A-Za-z0-9])(?:wos|wosat|wkr|wst|wdr)_[A-Za-z0-9_-]{8,}/;

/** The MCP server name of a hook input: mcp_server.name when it is a string, else the text between "mcp__" and the last "__" of tool_name. */
export const serverNameOf = input => {
  const n = input?.mcp_server?.name;
  if (typeof n === 'string') return n;
  const t = input?.tool_name;
  if (typeof t !== 'string' || !t.startsWith('mcp__')) return '';
  const last = t.lastIndexOf('__');
  return last > 4 ? t.slice(5, last) : '';
};

/**
 * Is this MCP server Work OS: named work-os or workos; or its config's url is on the Work OS host (both hosts non-empty); or its config
 * carries a Work OS credential. A missing or null config never matches by URL, and nothing reads cfg.url when cfg is not an object.
 */
export const isWorkOsServer = (name, cfg, host) => {
  if (/^work-?os$/i.test(String(name ?? ''))) return true;
  if (!cfg || typeof cfg !== 'object') return false;
  let h = '';
  try { h = cfg.url ? new URL(cfg.url).host.toLowerCase() : ''; } catch {}
  if (h && host && h === host) return true;
  try { return SECRET.test(JSON.stringify(cfg)); } catch { return false; }
};

/** The person's user-scope MCP server of this name (~/.claude.json mcpServers), or null. */
export const readUserServer = (name, home = os.homedir()) => {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(home, '.claude.json'), 'utf8')).mcpServers?.[name];
    return cfg && typeof cfg === 'object' ? cfg : null;
  } catch { return null; }
};
