// UserPromptSubmit hook: the person sent a prompt, so the session is working. The answer may carry a message waiting for the session
// (all that is unread for it, framed by the server: who wrote it, that it is not an instruction from the person); it goes into the
// prompt's context. Waits for the answer (0.6 s at most, the hook is given 3); no token, a slow or failed call: no output.
// A session that started unfiled (no project owns its folder, H13) tries to sign in again first (2 s): once its person filed the folder
// it gets its token and one line, "Filed under X" (on the key path, with the ids of its unread messages: read each with message_status); still unfiled it gets a one-line reminder; marked not Work OS it is left alone.
import { deliverOut, postEvent, productionPatch, readKept, readMarker, statusHash, unfiledReminder, updateMarker, workerHome, writeMarker } from './hook-lib.mjs';
import { refile } from './hook-session-start.mjs';
import { cleanTitle, transcriptMeta } from './hook-identity.mjs';

const WOKE_MS = 60_000;
/** How long a typed prompt stays in the marker. */
const TYPED_MS = 30 * 60_000;
/** The prompt is held up by this call: past it the answer is dropped and what was waiting comes with the next call (nothing is read until acknowledged). */
const PROMPT_POST_MS = 600;
/** The second try of an unfiled session: its own budget (the hook is given 3 s, the prompt call after it 0.6). */
const REFILE_MS = 2000;
/** An unfiled session asks again at most once per 5 minutes (hooks review 12): each try is a start, from a small hourly budget. */
export const REFILE_EVERY_MS = 5 * 60_000;

/** The line a session is shown for its unfiled folder on this prompt, or '' (nothing to say, or it was just filed: then the line says so). */
async function unfiledStep(input, m) {
  if (typeof m.refiledAt === 'number' && Date.now() - m.refiledAt < REFILE_EVERY_MS) return unfiledReminder(m.folder, !!workerHome());
  updateMarker(input.session_id, (x) => ({ ...x, refiledAt: Date.now() }));
  const r = await refile(input, REFILE_MS).catch(() => null);
  if (r?.filed) return `Filed under ${r.filed}; Work OS hooks are on for this session.${r.unread?.length ? ` Unread messages for this session: ${r.unread.join(', ')}; read each with message_status {id}.` : ''}`;
  if (r?.unfiled && r.quiet) { const { unfiled, ...rest } = readMarker(input.session_id) ?? m; void unfiled; writeMarker(input.session_id, rest); return ''; }
  return r?.unfiled ? unfiledReminder(m.folder, !!workerHome()) : '';
}

/**
 * Prompts that arrive through UserPromptSubmit but that the person did not type (a background agent reporting back, a task or session
 * notification, a message from another session, a scheduled task). The hook input has no field that marks the source (hooks docs,
 * checked 19 Nov), so this is an exact list of wrappers, matched at the START of the trimmed prompt only: a typed prompt that quotes
 * one mid-text still counts. Fails towards unattended: an empty or non-text prompt is not typed, and the wake prompt of the idle wait
 * is not typed. An unknown wrapper is not recognised and counts as typed, so keep the list current. A Remote Control prompt from the
 * person's phone is typed, so it is not listed.
 */
export const AUTOMATED_PROMPT = /^(<task-notification|\[SYSTEM NOTIFICATION|<cross-session-message|Another Claude session sent a message|<agent-message|\[Subagent hand-back\]|<side-sessions-event|<ci-monitor-event|<scheduled-task)/;
export const typedByPerson = (input) => typeof input?.prompt === 'string' && input.prompt.trim() !== '' && !AUTOMATED_PROMPT.test(input.prompt.trimStart());

/**
 * The title this prompt sets, or ''. The answer carries the name Work OS holds (`name`). The transcript's current title is read first: equal
 * means nothing to set. A name that differs from the one this hook last set (marker `titled`) is set; the same name is set once more when the
 * start set it (`titleTry` 0) and the transcript has no title (Claude Code's /clear reset may have run after the start), then never again (Claude Code ignores a title for teammates).
 */
function heldTitleFor(sid, r) {
  const name = cleanTitle(r?.b?.name);
  const m = readMarker(sid);
  if (!name || !m) return '';
  const current = typeof m.transcript === 'string' ? transcriptMeta(m.transcript).title : undefined;
  if (name === current) {
    if (m.titled !== name) updateMarker(sid, (x) => ({ ...x, titled: name, titleTry: 1 }));
    return '';
  }
  // The same name again only when the start set it and the transcript has no title at all (Claude Code's /clear reset): a title there is the person's /rename.
  if (name === m.titled && ((m.titleTry ?? 1) >= 1 || current !== undefined)) return '';
  updateMarker(sid, (x) => ({ ...x, titled: name, titleTry: 1 }));
  return name;
}

export async function userPrompt(input) {
  const sid = input.session_id;
  if (!sid) return null; // a subagent's prompt never gets here (hook-gate.mjs)
  const m = readMarker(sid);
  const line = m?.unfiled ? await unfiledStep(input, m) : '';
  const now = line.startsWith('Filed') ? readMarker(sid) : m;
  // This prompt is the wake the idle wait just caused (the server checks the time too): the chain of the agent that woke the session carries on.
  const woke = !!now?.wokeAt && Date.now() - now.wokeAt < WOKE_MS;
  const r = m?.unfiled && !line.startsWith('Filed') && !readKept(sid) ? null : await postEvent(sid, 'prompt', { deliver: true, ...(woke ? { woke: true } : {}) }, PROMPT_POST_MS, { startFrom: input });
  const after = readMarker(sid);
  if (after && (!after.unfiled || readKept(sid))) {
    const { wokeAt, turnStatus, sameFolder, ...rest } = after;
    void sameFolder; // shown once: the marker drops it with this prompt (Lanes step 6)
    void wokeAt; void turnStatus;
    // The Declutter nudge fires only on a turn that changed no files: the Now holder's turn starts from this snapshot (hook-stop.mjs quietTurn).
    if (rest.holdsNow === true) rest.turnStatus = statusHash(input.cwd || process.cwd());
    const typed = !woke && typedByPerson(input);
    // The person's last typed prompts (the last 3, 2,000 characters each, 30 minutes): mark_live's quote is checked against them (hook-pre-tool.mjs saidStep).
    const keep = (Array.isArray(rest.typed) ? rest.typed : []).filter((x) => x && typeof x.text === 'string' && Number.isFinite(x.at) && Date.now() - x.at < TYPED_MS);
    const typedList = (typed ? [...keep, { text: input.prompt.slice(0, 2000), at: Date.now() }] : keep).slice(-3);
    delete rest.typed;
    // The production refresh: only an answer for the marker's own project id (a marker with no id is never refreshed).
    const ans = r?.b;
    const own = typeof rest.projectId === 'string' && ans && ans.productionProjectId === rest.projectId;
    if (own) {
      delete rest.production;
      Object.assign(rest, productionPatch(ans, after.production));
      if (typeof ans.productionProject === 'string' && ans.productionProject) rest.project = ans.productionProject;
    }
    writeMarker(sid, { ...rest, ...(typedList.length ? { typed: typedList } : {}), lastTool: Date.now(), ...(typed ? { promptAt: Date.now() } : rest.promptAt ? { promptAt: rest.promptAt } : {}) }); // promptAt: the person's last prompt in this main session (H8 attended rule: hook-pre-tool.mjs attended()); the tool-batch hook posts again in 20 s
  }
  const out = deliverOut('UserPromptSubmit', r, sid);
  const title = heldTitleFor(sid, r);
  const same = typeof now?.sameFolder === 'string' ? now.sameFolder : '';
  if (!line && !same) return title ? { hookSpecificOutput: { ...(out?.hookSpecificOutput ?? { hookEventName: 'UserPromptSubmit' }), sessionTitle: title } } : out;
  const text = [line, same, out?.hookSpecificOutput?.additionalContext].filter(Boolean).join('\n\n');
  return { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: text, ...(title ? { sessionTitle: title } : {}) } };
}

export const handle = userPrompt;
