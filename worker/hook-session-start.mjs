// SessionStart hook (also after compaction): start_work for the repo in the cwd; the brief goes into the session's context.
// Signing in, the first that applies:
//   the worker    this PC's worker device key (wkr_, kept by the worker in DPAPI / Keychain) and the baseUrl of the
//                 worker config this copy was installed beside: POST /api/agent/start answers the brief and a session
//                 token (wst_) for this one session and project. The token is kept in <hooks folder>/sessions and
//                 shown instead of the device key after a compaction, and it is what lets the other hooks report the
//                 session's state. Only the installed copy takes this path: its own folder decides which config and key
//                 it reads (WORK_OS_URL and WORK_OS_WORKER_DIR are ignored here, so a repo's settings cannot send the
//                 device key elsewhere). Neither key nor token is ever printed.
//   WORK_OS_KEY   (in the "env" block of settings.json) a Work OS Claude Code key (wos_...): start_work on /api/mcp at
//                 WORK_OS_URL (default: the worker config's baseUrl). The only way for a PC without the worker, and
//                 the fallback on a PC with one when the worker gives no brief (folder not linked, key refused, no
//                 network). That session has no token, so it sends no state events.
import { cleanTitle, identityKey, identityOf } from './hook-identity.mjs';
import { MAX_BRIEF, SESSION_TOKEN_RE, agentStart, cut, deps, folderCandidates, whereOf, readProc, frameInbox, git, keepProc, mcpCall, pruneOld, quickProcess, renewToken, postAgent, quietPath, readKept, readMarker, updateMarker, keepToken, withinDeadline, repoFacts, run, sizeOf, statusHash, str, unfiledText, workerHome, writeMarker } from './hook-lib.mjs';

// The folder decides the project (H13): the body carries the ids of the worker folders that contain the session's folder
// (`folders`, longest first); the server takes the first one linked on this PC. The git remote is sent as information only.
// A folder no project owns is "unfiled": the session is told, once, to ask its person which project it is for and to file it
// with start_work (link), or to mark it not Work OS. Quiet (nothing printed): `claude -p` and SDK runs, temp folders, and a
// folder the person marked not Work OS.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SOURCES = ['startup', 'resume', 'clear', 'compact'];

/** The marker of a session whose brief was shown: the baseline, project, production block and presence. */
function briefMarker(sid, input, cwd, old, r, reports, dispatched, els = {}) {
  const transcript = typeof input.transcript_path === 'string' && input.transcript_path ? input.transcript_path : old?.transcript;
  const pending = readMarker(sid)?.ack; // a pending ack survives a compaction, a resume and a refile
  writeMarker(sid, { ...(Array.isArray(pending) && pending.length ? { ack: pending } : {}), ...(old?.promptAt ? { promptAt: old.promptAt } : {}), ...(reports || old?.hadToken ? { hadToken: true } : {}), ...(els.elsewhere ? { elsewhere: true, projectFolders: els.projectFolders || [] } : {}), ...(els.oldServer ? { oldServer: true } : {}), ...(els.ccIds === true || r.ccIds === true ? { ccIds: true } : {}), ...(typeof r.session === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(r.session) ? { wos: r.session } : old?.wos ? { wos: old.wos } : {}), ...(transcript ? { transcript, ident: identityKey(identityOf(transcript)) } : {}), ...(dispatched ?? old?.dispatched ? { dispatched: dispatched ?? old.dispatched } : {}), status: old?.status ?? statusHash(cwd), offset: old?.offset ?? sizeOf(input.transcript_path), stopped: old?.stopped ?? false, ...(typeof r.project.id === 'string' && r.project.id ? { project: r.project.name || old?.project, projectId: r.project.id } : { project: old?.project ?? (r.project.name || undefined), ...(typeof old?.projectId === 'string' ? { projectId: old.projectId } : {}) }), ...(Array.isArray(old?.typed) && old.typed.length ? { typed: old.typed } : {}), ...('production' in r ? (r.production ? { production: r.production } : {}) : old?.production ? { production: old.production } : {}), ...('contextWarn' in r ? (r.contextWarn === 150 || r.contextWarn === 200 ? { ctxWarn: r.contextWarn } : {}) : old?.ctxWarn ? { ctxWarn: old.ctxWarn } : {}), ...(old?.ctxSteps ? { ctxSteps: input.source === 'compact' ? Object.fromEntries(Object.entries(old.ctxSteps).filter(([k]) => k !== 'main')) : old.ctxSteps } : {}), ...(typeof r.shortOrders === 'string' && r.shortOrders ? { short: r.shortOrders.slice(0, 1200), ...(Number.isInteger(r.shortOrdersVersion) ? { shortV: r.shortOrdersVersion } : {}) } : {}), ...(Array.isArray(r.orders) ? { orders: r.orders.map((o) => o && o.noteId).filter((i) => typeof i === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(i)).slice(0, 10) } : old?.orders ? { orders: old.orders } : {}), ...(sameFolderText(r.sameFolder) ? { sameFolder: sameFolderText(r.sameFolder), sharedFolder: true } : old?.sharedFolder ? { sharedFolder: true } : {}), ...(reports ? { presence: { state: input.source === 'compact' ? 'working' : 'on', at: Date.now(), postedAt: Date.now() } } : old?.presence ? { presence: old.presence } : {}) });
}

/**
 * The session is in an unfiled folder: the marker says so (the prompt hook asks again after the person filed it; `stopped` keeps
 * the stop check quiet) and the answer is the fixed unfiled text. Nothing in a temp folder.
 */
function unfiledAnswer(sid, input, cwd, remote, folders, candidates, silent = false, oldServer = false, session = undefined, ccIds = false) {
  const folder = folders[0] || null;
  // A session with a no-project token reports its state (the other hooks post when the marker has `presence`).
  const reports = !!(sid && readKept(sid));
  const presence = reports ? { presence: { state: input.source === 'compact' ? 'working' : 'on', at: Date.now(), postedAt: Date.now() } } : {};
  if (silent || quietPath(cwd)) {
    if (sid && (reports || ccIds)) writeMarker(sid, { ...(transcriptOf(input) ? { transcript: transcriptOf(input), ident: identityKey(identityOf(transcriptOf(input))) } : {}), status: statusHash(cwd), offset: sizeOf(input.transcript_path), stopped: true, quiet: true, ...(reports ? { hadToken: true } : {}), ...(oldServer ? { oldServer: true } : {}), ...(ccIds ? { ccIds: true } : {}), ...(session ? { wos: session } : {}), ...presence });
    return null;
  }
  if (sid) writeMarker(sid, { ...(transcriptOf(input) ? { transcript: transcriptOf(input), ident: identityKey(identityOf(transcriptOf(input))) } : {}), status: statusHash(cwd), offset: sizeOf(input.transcript_path), stopped: true, unfiled: true, folder, path: cwd, ...(reports ? { hadToken: true } : {}), ...(oldServer ? { oldServer: true } : {}), ...(ccIds ? { ccIds: true } : {}), ...(session ? { wos: session } : {}), ...presence });
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: unfiledText({ path: cwd, remote, folder, candidates, worker: !!workerHome(), session }) } };
}

/** The transcript path of a hook input, or ''. */
const transcriptOf = (input) => (typeof input.transcript_path === 'string' ? input.transcript_path : '');

/** SessionStart: the hook's JSON answer (or null for "print nothing"). */
export async function sessionStart(input) {
  // Which process the session runs in, for the worker (Identity step 3) and the wait's parent check; every start, so a resume names
  // its new process. The pid first, before the brief (CLAUDE_PID: cheap and local); its start time after the brief and only with
  // time left (hooks review M7: on Windows that is a PowerShell call).
  const sid = input.session_id;
  // A resume has a new process, so its pair is written again; the same pid keeps the pair (with its start time) the .proc file has.
  const quick = sid ? quickProcess() : null;
  if (sid && quick && !(readProc(sid) && readProc(sid).pid === quick.pid)) keepProc(sid, quickProcess);
  // The server links a /clear to its session by (pid, start time), and only a sign-in or renew carries them: the start time (on Windows a
  // PowerShell call) is taken BEFORE the sign-in when time allows, so the first start already sends the full pair.
  // No CLAUDE_PID (quick is null): an old .proc file may name a dead process, so the full lookup always runs.
  let fullDone = false;
  if (sid && (!quick || !readProc(sid)?.procStart) && withinDeadline(8000) > 4000) fullDone = !!keepProc(sid)?.procStart;
  const sentFull = !!(sid && (quick ? readProc(sid)?.procStart : fullDone));
  try {
    return await startBrief(input);
  } finally {
    if (sid && !sentFull && withinDeadline(5000) > 1500) {
      keepProc(sid);
      // No time for it before the sign-in: the pair goes with a renew now (the server keeps the newest pair on the session's record).
      if (readProc(sid)?.procStart && withinDeadline(3000) > 1500) await renewToken(sid, { timeoutMs: 1500 }).catch(() => null);
    }
    pruneOld();
  }
}

async function startBrief(input) {
  const cwd = input.cwd || process.cwd();
  const sid = input.session_id;
  const { remote, where } = whereOf(cwd);
  const folders = folderCandidates(cwd);
  const old = sid ? readMarker(sid) : null; // after compaction the baseline stays the one from the real start
  let r;
  let reports = false; // signed in with the worker (a session token): Work OS gets this session's state events
  let unfiled = null; // { candidates } when no project owns the folder
  // The worker first (a session token, so the state events are sent); the key only when the worker gives no brief.
  // head, dirty and worktrees fill Where on the server without a State version bump (the key path's start_work does not take them).
  const ids = { ...(UUID_RE.test(sid || '') ? { ccSession: sid } : {}), ...(SOURCES.includes(input.source) ? { source: input.source } : {}) };
  // Protocol 3: who the session is. The worker route takes title, aiTitle, model and tool; start_work (the key path) takes the name as its label and the model.
  const identity = identityOf(input.transcript_path);
  // The key path sends only the person's own title as the label: Claude's AI title is no name (the server would store it as an explicit one).
  // The title the hook set itself (marker `titled`) is no one's rename: it is not sent back (the server would take it as the latest label and overwrite a newer name).
  const ours = !!identity.title && identity.title === old?.titled;
  const keyIdentity = { ...(identity.title && !ours ? { label: identity.title } : {}), ...(identity.model ? { model: identity.model } : {}), ...(identity.account ? { account: identity.account } : {}) };
  let a = null;
  if (workerHome()) {
    try { a = await agentStart({ ...where, folders, ...repoFacts(cwd), ...ids, ...identity, ...(ours ? { titleOurs: true } : {}) }, sid ? readKept(sid) : null, undefined, { fresh: true }); } catch { a = null; }
  }
  if (a?.unfiled && a.token && sid) keepToken(sid, a.token, a.until); // no project: the token opens only events and waits
  if (a?.brief) {
    reports = true;
    r = a.brief;
    if (a.token && sid) keepToken(sid, a.token, a.until);
  } else if (a?.unfiled && a.quiet) return unfiledAnswer(sid, input, cwd, remote, folders, undefined, true, !!a.oldServer, a?.session, !!a.ccIds); // the person said this folder is not Work OS: on the roster, nothing printed
  else if (process.env.WORK_OS_KEY) {
    const text = await mcpCall('start_work', { ...where, ...keyIdentity, ...(sid ? { session: sid } : {}), ...(run.project ? { project: run.project } : {}) }); // a cloud repo filed with --project starts on it
    if (text) { try { r = JSON.parse(text); } catch { r = null; } }
    if (r?.quiet) return unfiledAnswer(sid, input, cwd, remote, folders, undefined, true, false, undefined, !!r.ccIds); // the key path: the quiet answer's ccIds is kept in the marker as on the worker path
    if (r?.unmatched) unfiled = { candidates: r.candidates };
    else if (!r && a?.unfiled) unfiled = {};
    else if (!r) return null;
  } else if (a?.unfiled) unfiled = {};
  else return null;
  if (unfiled) return unfiledAnswer(sid, input, cwd, remote, folders, unfiled.candidates, false, !!a?.oldServer, a?.session, !!(a?.ccIds || r?.ccIds));
  if (!r || r.unmatched || !r.project) return null;
  if (sid) briefMarker(sid, input, cwd, old, r, reports, a?.brief ? a.dispatched : undefined, a?.brief ? a : {});
  // The name Work OS holds for the session: set as its title when the transcript's current one differs (Claude Code writes it as a custom-title).
  // The marker keeps it as `titled` (the prompt hook sets a later change, and sets this one once more if Claude Code's /clear reset ran after the start): a transcript title equal to it is reported as the hook's own, never as a /rename.
  const held = cleanTitle(r.name?.label);
  if (held && sid) updateMarker(sid, (m) => ({ ...m, titled: held, titleTry: 0 }));
  return { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: formatBrief(r, { delivers: reports }), ...(held && held !== identity.title ? { sessionTitle: held } : {}) } };
}

/**
 * The prompt hook's second try for a session that started unfiled (the person may have filed the folder since): the same
 * call as SessionStart through the worker, within `timeoutMs`. Filed: keeps the token, writes the marker as SessionStart
 * does and returns { filed: project name }. Still unfiled: { unfiled: true, quiet }. Anything else (limit, trouble): null.
 */
export async function refile(input, timeoutMs = 2000) {
  const cwd = input.cwd || process.cwd();
  const sid = input.session_id;
  if (!sid || (!workerHome() && !process.env.WORK_OS_KEY)) return null;
  const { where } = whereOf(cwd);
  const ids = { ...(UUID_RE.test(sid) ? { ccSession: sid } : {}), source: 'startup' };
  let a = null;
  if (workerHome()) {
    try { a = await agentStart({ ...where, folders: folderCandidates(cwd), ...repoFacts(cwd), ...ids, ...identityOf(input.transcript_path) }, readKept(sid), timeoutMs); } catch { return null; } // the kept token (a no-project session) keeps this one session
    if (a?.unfiled && a.quiet) return { unfiled: true, quiet: true };
    if (a?.brief?.project) {
      if (a.token) keepToken(sid, a.token, a.until);
      briefMarker(sid, { ...input, source: 'startup' }, cwd, null, a.brief, true, a.dispatched, a);
      return { filed: a.brief.project.name };
    }
    if (a?.unfiled && typeof a.session === 'string') updateMarker(sid, (m) => ({ ...m, wos: a.session, ...(a.ccIds ? { ccIds: true } : {}) })); // still unfiled: the marker keeps the id the server gave
    if (!a?.unfiled || !process.env.WORK_OS_KEY) return a?.unfiled ? { unfiled: true } : null;
  }
  // The key path (a PC without the worker, or a path link made with start_work link): start_work decides by the folder's path.
  let k = null;
  try { const t = await Promise.race([mcpCall('start_work', { ...where, session: sid, ...(run.project ? { project: run.project } : {}) }), new Promise((res) => setTimeout(() => res(null), timeoutMs))]); k = t ? JSON.parse(t) : null; } catch { return workerHome() ? { unfiled: true } : null; }
  if (!k) return workerHome() ? { unfiled: true } : null;
  if (k.quiet) return { unfiled: true, quiet: true };
  if (k.unmatched || !k.project) return { unfiled: true };
  briefMarker(sid, { ...input, source: 'startup' }, cwd, null, k, false);
  if (k.inbox?.markedRead === false) { const unread = unreadIdsOf(k.inbox); if (unread.length) return { filed: k.project.name, unread }; }
  return { filed: k.project.name };
}

/** Lanes step 6: the same-folder warning for a brief's sameFolder ({ label, state, more? }), or ''. Labels are the caller's own sessions'; others only as a count. */
export function sameFolderText(sf) {
  if (!sf || typeof sf !== 'object') return '';
  const state = ['on', 'working', 'waiting', 'idle'].includes(sf.state) ? sf.state : 'on';
  const more = Number.isInteger(sf.more) && sf.more > 0 ? ` and ${sf.more} more` : '';
  return `Another session works in this folder: "${cut(str(sf.label) || 'another session', 60)}" (${state})${more}. Commits and the WORK-STATE.md copy collide; use a worktree.`;
}

/** The start_work answer as plain text, most important first; whole sections are added while they fit MAX_BRIEF. */
/** The ids of a brief's unread messages (the brief says `markedRead: false`), cleaned as frameInbox cleans them, at most 15. */
export function unreadIdsOf(inbox) {
  const list = Array.isArray(inbox?.messages) ? inbox.messages : [];
  return list.filter((m) => m && typeof m === 'object' && m.unread === true).slice(0, 15).map((m) => cut(m.id ?? '', 40).replace(/[^\w-]/g, '') || 'm_unknown');
}

export function formatBrief(r, { delivers = false } = {}) {
  const head = [
    `Work OS brief for project ${r.project.name} (${r.project.id}) from start_work. Session id: ${r.session}. ${r.sessionNote || ''}`.trim(),
    r.textRule ? `Text rule: ${r.textRule}` : '',
  ].filter(Boolean).join('\n');
  const sections = [];
  // A handover from the last session on this project (end_work) comes first: it says where to continue.
  const hv = Array.isArray(r.handover) ? r.handover : r.handover && typeof r.handover === 'object' ? [r.handover] : [];
  for (const h of hv) {
    const at = Date.parse(h.at || '');
    const time = at ? new Date(at).toTimeString().slice(0, 5) : '';
    sections.push(`## Handover (note ${h.id}, from ${cut(h.from || 'a session', 60)}${time ? `, ${time}` : ''}${h.writtenBy ? `, writtenBy ${cut(h.writtenBy, 40)}` : ''})\n${str(h.markdown).trim()}`);
  }
  if (Array.isArray(r.moreHandovers) && r.moreHandovers.length) sections.push(`## More handovers\n${r.moreHandovers.slice(0, 5).map(m => `- ${cut(m, 160)}`).join('\n')}\nPick one up with start_work pick_up (the note id).`);
  const same = sameFolderText(r.sameFolder);
  if (same) sections.push(`## Same folder
${same}`);
  const orders = Array.isArray(r.orders) ? r.orders : [];
  sections.push(orders.length
    ? orders.map(o => `## Orders (${o.layer}: ${o.title}${Number.isInteger(o.version) ? `, v${o.version}` : ''}${o.writtenBy ? `, writtenBy ${o.writtenBy}` : ''})\n${str(o.text).trim()}`).join('\n\n')
    : '## Orders\nnone set');
  // What changed in the Orders in the last 48 hours: who, when, why, the lines out and in. Right after the Orders themselves.
  const changed = Array.isArray(r.ordersChanged) ? r.ordersChanged.filter((c) => c && typeof c === 'object').slice(0, 5) : [];
  if (changed.length) {
    let block = '';
    for (const c of changed) {
      const at = Date.parse(c.at || '');
      const time = at ? new Date(at).toTimeString().slice(0, 5) : '';
      const head = `- ${c.layer} v${c.version} "${cut(c.title, 60)}" by ${cut(c.by || 'someone', 30)}${c.session ? ` (${cut(c.session, 40)})` : ''}${time ? `, ${time}` : ''}${c.writtenBy ? `, writtenBy ${cut(c.writtenBy, 40)}` : ''}${c.why ? `; why: ${cut(c.why, 160)}` : ''}${c.own ? '; undo in the app: Orders page, Changes' : ''}`;
      const lines = [...(Array.isArray(c.removed) ? c.removed : []).slice(0, 6).map((l) => `  - ${cut(l, 200)}`), ...(Array.isArray(c.added) ? c.added : []).slice(0, 6).map((l) => `  + ${cut(l, 200)}`)];
      const room = 1200 - block.length - (block ? 1 : 0);
      while (lines.length && [head, ...lines].join('\n').length > room) lines.pop();
      const next = [head, ...lines].join('\n');
      if (next.length > room) break;
      block += (block ? '\n' : '') + next;
    }
    if (block) sections.push(`## Orders changed\n${block}\nThese are your rules from now on.`);
  }
  // The start's one question about production (docs/plans/production-per-project.md 6.5.3), after the Orders and before the State; cut at 1000 so the owner's link survives.
  if (typeof r.productionAsk === 'string' && r.productionAsk.trim()) sections.push(`## Production\n${cut(r.productionAsk.trim(), 1000)}`);
  const st = r.state && typeof r.state === 'object' ? r.state : null;
  if (st) {
    const next = (st.next || []).map((l, i) => `${i + 1}. ${cut(l.text, 400)}${l.waitsOn ? ` (waits on ${cut(l.waitsOn, 120)})` : ''} [${l.id}]`);
    const dec = (st.decisions || []).slice(-3).map(d => `- ${cut(d.text, 300)}`);
    sections.push([
      `## State v${st.version ?? r.stateVersion ?? '?'}`,
      `Now: ${st.now?.text ? cut(st.now.text, 600) : '(not set)'}`,
      next.length ? `Next:\n${next.join('\n')}` : 'Next: (empty)',
      `Later: ${(st.later || []).length} lines (get_state for them).`,
      Number(st.parkedTotal) > 0 ? `Parked: ${Number(st.parkedTotal)} lines (list_parked).` : '',
      dec.length ? `Latest decisions (${Number.isInteger(st.decisionsTotal) ? st.decisionsTotal : (st.decisions || []).length} in all; list_decisions):\n${dec.join('\n')}` : '',
    ].filter(Boolean).join('\n'));
  } else sections.push(`## State\n${cut(r.state, 300)}`);
  if (r.needs) sections.push(`## Needs\n${cut(r.needs, 1200)}`);
  if (r.inbox && typeof r.inbox === 'object') {
    // Each message between two markers with a nonce, with who wrote it and what to do with it (the server's own treat line).
    // markedRead false: the server marked nothing, so an unread message is not printed here (its text comes by delivery, or message_status); only the read ones are framed again.
    const held = r.inbox.markedRead === false;
    const shown = held ? (Array.isArray(r.inbox.messages) ? r.inbox.messages.filter((m) => m && m.unread !== true) : []) : r.inbox.messages;
    const blocks = frameInbox(shown);
    const ids = held ? unreadIdsOf(r.inbox) : [];
    const idLine = ids.length ? `Unread, not shown here: ${ids.join(', ')}. ${delivers ? 'Their text comes with your next prompt or tool call.' : 'Read each with message_status {id}.'}` : '';
    sections.push(`## Messages for this session (${r.inbox.unread ?? 0} unread; read one in full with message_status {id}, answer with reply {id}, close with message_status and a status)${blocks ? '\n' + blocks : ''}${idLine ? '\n' + idLine : ''}`);
  }
  const dr = r.discordReports;
  if (dr && Array.isArray(dr.refs) && dr.refs.length) {
    sections.push(`## Discord reports\n${cut(`${dr.count ?? dr.refs.length} with no line on Discord yet (oldest ${dr.oldestDays ?? 0} days): ${dr.refs.join(', ')}. The session that holds Now answers (get_task, then discord_reply {task, text}); others tell their person.`, 300)}`);
  }
  const ot = r.openTasks;
  if (ot && Array.isArray(ot.tasks)) {
    const lines = ot.tasks.slice(0, 15).map(t => `- #${t.ref ?? '?'} ${cut(t.title, 100)}${t.titleWrittenBy ? ` (title writtenBy ${t.titleWrittenBy})` : ''}${t.status ? ` (${t.status}${t.priority ? `, ${t.priority}` : ''}${t.due ? `, due ${t.due}` : ''})` : ''}`);
    sections.push(`## Open tasks (${ot.total}${ot.total > lines.length ? `; list_tasks for the rest` : ''})\n${lines.join('\n')}`);
  }
  if (Array.isArray(r.alsoHere) && r.alsoHere.length) {
    sections.push(`## Also working here\n${r.alsoHere.slice(0, 5).map(p => `- ${cut([p.label, p.for, p.machine, p.doing].filter(Boolean).join(', '), 120)} (${p.state ? `${p.state}, ` : ''}${p.minutesAgo} min ago)`).join('\n')}`);
  }
  let out = head;
  const left = [];
  for (const s of sections) {
    if (out.length + s.length + 2 <= MAX_BRIEF - 120) out += '\n\n' + s;
    else left.push(s.split('\n')[0].replace(/^## /, ''));
  }
  if (left.length) out += `\n\nLeft out to fit: ${left.join('; ')}. Call start_work or get_state to read them.`;
  return out.slice(0, MAX_BRIEF);
}

export const handle = sessionStart;

/**
 * What `node worker.mjs hooks check [folder]` runs (the installed copy's): would a session started in `cwd` get a brief,
 * and signed in how? Returns { ok, via: 'key'|'worker'|null, project?, reason? }. Makes the same call as SessionStart.
 */
export async function startCheck(cwd) {
  const no = (reason, via = null) => ({ ok: false, via, reason });
  const { where } = whereOf(cwd);
  const folders = folderCandidates(cwd);
  try {
    // The worker first, as SessionStart does; the key only when the worker gives no brief.
    const hasKey = !!process.env.WORK_OS_KEY;
    let why = null;
    let tried = false;
    let unfiled = null; // 'unfiled' | 'quiet' when the worker answered that no project owns the folder
    const home = workerHome();
    if (!home) why = 'this copy is not installed beside a worker (run: node worker.mjs hooks install)';
    else {
      const key = deps.deviceKey(home);
      if (!key || !/^wkr_[A-Za-z0-9_-]{43}$/.test(key)) why = 'no device key on this PC (run: node worker.mjs setup)';
      else {
        try {
          tried = true;
          const r = await postAgent('/api/agent/start', key, { ...where, folders });
          if (r.status === 200 && r.b?.brief?.project) return { ok: true, via: 'worker', project: r.b.brief.project.name };
          if (r.status === 404) { why = r.quiet ? 'this folder is marked not Work OS (Claude › Setup › Computers › Not Work OS folders)' : `this folder is not filed in Work OS${folders[0] ? ` (folder id ${folders[0]})` : ''}: link it in Work OS (Claude › Setup › Computers › Folders), or ask a session in it to file it`; unfiled = r.quiet ? 'quiet' : 'unfiled'; }
          else if (r.status === 401 || r.status === 403) why = `the server refused this PC's worker key (HTTP ${r.status})`;
          else why = `the server answered HTTP ${r.status}`;
        } catch (e) {
          if (!hasKey) throw e;
          why = `network: ${String(e.message || e).slice(0, 120)}`;
        }
      }
    }
    if (!hasKey) return { ...no(why, tried ? 'worker' : null), ...(unfiled ? { unfiled, ...(folders[0] ? { folder: folders[0] } : {}) } : {}) };
    const fail = {};
    const text = await mcpCall('start_work', run.project ? { ...where, project: run.project } : where, fail);
    if (!text && fail.network) return no(`${why ? why + '; and ' : ''}network: ${fail.network}`);
    if (!text) return no(`${why ? why + '; and ' : ''}WORK_OS_KEY did not get a brief (key refused or not valid, or no network)`, 'key');
    let r; try { r = JSON.parse(text); } catch { return no('start_work answered something unreadable', 'key'); }
    return r?.project ? { ok: true, via: 'key', project: r.project.name } : { ...no('this folder is not filed in Work OS: no project owns it', 'key'), unfiled: r?.quiet ? 'quiet' : 'unfiled' };
  } catch (e) {
    return no(`network: ${String(e.message || e).slice(0, 120)}`);
  }
}
