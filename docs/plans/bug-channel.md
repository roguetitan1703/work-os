# Bug channel process: simplified plan (16 Dec)

Design: Work OS note b6c6455ea7 (v1, 22 Nov). Om's answers (15 Dec): read the last 7 days and send one summary; a fresh
screenshot link each time; react with an emoji, then post one line; a post under 4 words with no file is chat; close a
report after 7 days with no answer; types Bug, Idea, Question. Om, 16 Dec: "don't make it too complex".

An independent review (16 Dec) cut v1's 8 builds to 5. Cut: `triage_issue` and `triagedAt`, threads/edits/deletes, the
deploy-sha "Fixed on production" machinery, the 2-day alert, reopen-on-reply, per-burst grouping of lead messages, the
runbook note. Each is done by existing tools plus one Orders section, or has no case yet.

"Handled" means one line was posted on Discord: `source.noted`, set by the server in `replyOnDiscord`
(lib/discord/reply.ts). No new field.

## Builds

1. Brief line from `source.noted`, the `reply` refusal, and the truth fixes (below). After it ships, a session tidies
   #327-#350 with existing tools.
2. Intake (issues.ts, reply.ts, recorded.ts, Settings `PERMISSIONS`, the stub): under 4 words with no file is skipped;
   one silent 10-minute merge (a post from an author with an open, unanswered report in this channel from the last 10
   minutes becomes a comment on it, no lead message); title `Report: ` plus the first sentence (`draftTitle`), or
   `Report: screenshot from <name>`; a reaction on the post (Add Reactions, 1<<6, added to the invite; probe the live
   bot first), falling back to the Recorded reply; the first `discord_reply` on a report with no reply yet posts
   "Recorded #N: line" with its buttons and saves `replyId`; the first set sends one summary to the lead.
3. Rules text, no code: one Orders section (type prefix Bug/Idea/Question; duplicate = comment on the older task, this
   one Dropped, "Same as #M"; chat = delete_task; unclear = ask with discord_reply and set Blocked; P1 or a bug above Now
   needs Om; the releasing session posts one line after the deploy) plus the discord_reply and reply texts in docs.ts.
   Build 1 review: every non-slot session's brief says to post one line, so two sessions may both post on one report.
   The Orders say who answers: the session that holds Now; other sessions tell their person. Change build 1's say text
   to match.
4. Screenshot route: `/api/discord/file/<ref>/<n>` fetches the message again and redirects to a fresh link.
5. Stale close: a daily job closes bug-channel tasks that are Blocked with no new comment for 7 days.

## Build 1

### Case
Tasks #327-#350 were filed by the first set of #delpat-os, one per post. A lead session called `reply` on a Discord
notice, got "This message came from no session… send_message", and had to find `discord_reply` itself. On dev: the
refusal is in `reply` (lib/data/messages.ts, the `!parent.src` branch); a notice with no target session (no lead, or the
lead is gone) is never given to a session that starts later (`isUnreadFor`: "a session that starts later is not given
the backlog"), while five places claim it "reaches the owner's next session".

### Questions touched
"What does a start say?": uses the owner (`startWorkBrief`, and its named reshape `formatBrief`). "Which session":
uses the row facts `dispatched` / `parent` / `slot`, the same rule as `productionForBrief`. "Did the text reach it?":
left alone; do NOT change `isUnreadFor` or deliver.ts (per-session read state would hand every new session the backlog).
No new question.

### Steps
a. New `lib/discord/unanswered.ts`, pure (no server-only import): `unansweredReports(open, now)` returns
   `{ count, refs (first 5, '#N'), oldestDays }` or null. Filter: `source?.kind === 'discord' && source.tracked ===
   'issue' && !source.noted`. It is the one answer to "answered on Discord?" (build 5 reuses it).
b. In `startWorkBrief` (lib/mcp/server.ts), call it on the existing open-task list (no new query) and add a field
   `discordReports` before `openTasks`, only when non-null and `!(row.dispatched ?? dispatched) && !row.parent &&
   !row.slot` (as for productionAsk). Its say text: "Posts in the project's Discord channel that no session has answered
   there yet. Read each (get_task), then post one line with discord_reply {task, text}." Refs only, no outside titles.
c. In `formatBrief` (worker/hook-session-start.mjs), a `## Discord reports` section between Messages and Open tasks, cut
   to 300 characters (the brief is capped at MAX_BRIEF). A case in the worker tests. Build 1 must not depend on it: MCP
   start_work returns the field as soon as the server deploys; the hook section shows after a signed worker release.
d. In `reply` (lib/data/messages.ts), before the `!parent.src` refusal: if `parent.via === 'discord-issue'`, throw an
   InputError: it came from the project's Discord channel and is answered there with `discord_reply {task: N, text:
   "<one short line>"}`, N = `parent.refs.tasks[0]`. Do not use the phrase "wakes it" (the owners check guards it).
e. lib/mcp/docs.ts: the `reply` text gets one sentence (a message from a project's Discord channel is answered with
   discord_reply); the `discord_reply` text gets "start_work lists reports with no line yet". Use "report" for new
   agent-facing text; keep field names. `npm run check:words`.
f. Truth fixes: lib/discord/issues.ts (the two comments) and lib/discord/tell-target.ts: the notice reaches the owner's
   sessions already open on the project; a later session sees the report in its start brief. Rename the tests in
   tests/discord-tell-lead.test.mjs to match. docs/HANDOVER.md Holdings bullet: the same correction; HANDOVER section 6,
   Claude: a bullet for `discordReports`. docs/plans/groundwork.md decision 7 text: add a dated note, do not rewrite.
   No What's new entry (nothing changes for people in the app or Discord).
g. Unit test tests/discord-unanswered.test.mjs (node --test, like discord-tell-lead.test.mjs): open / noted / emoji /
   Done cases, the 5-ref cap, oldestDays.

### Replay (tests/e2e/discord-v4.mjs, after the first set, where `leads1` holds the notices and no session holds Now)
1. `leads1.every(m => !m.toSids?.length)` (passes today; pins the no-lead case).
2. A fresh claude-code key starts `start_work {project, session: 'v4-late'}`.
3. Fails on dev: its `discordReports.refs` include the first set's unanswered refs.
4. Its inbox holds no `leads1` message as unread (passes today; records why the line is needed).
5. Fails on dev: `reply` on `leads1[0]` is an error whose text matches `discord_reply {task: <ref>`.
6. After the existing `discord_reply` on the first report, a new `start_work` no longer lists that ref but still lists
   the second.
7. A `start_work` with `slot: 'A'` gets no `discordReports`.

### Seen on production
After the next deploy, a `start_work` for Work OS lists the open, unanswered bug-channel tasks, and none once each has a
discord_reply. The hook section appears in fresh sessions after the next signed worker release.

### Not checked
Production tasks #327-#350 (still open?); Om's and Akash's Discord links; whether Akash's scoped listTasks sees the
owner's bug-channel tasks; the app UI's reply path for discord-issue messages; docs/flows wording about the no-lead
notice; Add Reactions on the live bot (build 2).

## Build 2

### Replay (tests/e2e/discord-v4.mjs, "bug channel build 2")
Chat is skipped (a short post with a code block is not chat); a quick post from the same author is a comment (a file
keeps its post link); a merged post seen again is no new report; the reaction, or the Recorded reply when it is refused;
the first `discord_reply` edits, posts or (on a Done report) posts "Done #N: line" with no buttons.

### Seen on production
After the deploy, probe Add Reactions on the live bot: post in the bug channel and look for the emoji. If it is missing,
re-invite the bot from Settings (the invite link carries the permission); until then the Recorded reply fallback runs.

## Build 3

Text only. The `discordReports.say` text, the `## Discord reports` hook line, the `discord_reply` and `reply` texts in
`lib/mcp/docs.ts`, and the two Discord notice texts in `lib/data/messages.ts` now say: the session that holds Now
answers (get_task, then one line with discord_reply {task, text}); any other session tells its person. Orders section:
written by the lead in Work OS.
