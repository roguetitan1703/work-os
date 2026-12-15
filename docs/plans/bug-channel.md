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
4. Screenshot route: `/api/discord/file/<message>/<n>` fetches the message again and redirects to a fresh link.
5. Stale close: the 15-minute alerts run drops bug-channel reports that are Blocked after a line on Discord, wait on no
   Need or other task, and have had no new comment for 7 days (at most 5 a run), with one "no news" line on Discord.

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

## Build 4

Plan v2 by a thinker, 16 Dec, from plan review 1. Plan review: pending.

Summary: today a bug-channel report keeps Discord's raw CDN link for each file (`attachmentLinks: true` at
lib/discord/issues.ts:126 → `a.url` at lib/discord/to-task.ts:152), and Discord signs that link for 24 hours. Plan:
store `<APP_URL>/api/discord/file/<messageId>/<n>` instead. A new GET route looks the task up through the caller's scope
with the existing `findTaskBySourceMessage(s, id)` (lib/data/tasks.ts:566, `scoped`), so a task in another org returns
404, and serves bug-channel reports only (`source.tracked === 'issue'`). It then fetches the message again with the bot
(`fetchMessage`) and sends a 302 to the fresh link, after the host check `cdnAllowed` (read.ts:292). The key is the
**message id**, not the task ref: the ref does not exist yet when taskFromMessage writes the links, and keying by message
id needs no second write and reuses an existing scoped lookup (item 4 in Builds now says `<message>`). Who may call the
route: whoever proxy.ts plus `callerFromRequest` let in (a signed-in person, or a Claude chat key); Claude Code keys are
already refused by proxy.ts. What the caller may see is decided by the task's scope. discord_attachment already covers
agents (a fresh fetch, base64, the caller's own Discord link: lib/mcp/server.ts:779-784, read.ts:306-347), so the route
is for people in the app.

### Case
New work, no incident. Om (15 Dec): "a fresh screenshot link each time". On dev, a bug-channel report stores Discord's
CDN link for each file as a task link: issues.ts:126 passes `attachmentLinks: true`, and to-task.ts:152 writes
`{ url: a.url, label: filename }`. The task page shows it as a plain `<a href>`: desktop at
app/(app)/tasks/[id]/task-detail-client.tsx:327, phone at components/mobile/m-task-detail.tsx:423. The e2e pins this
today: tests/e2e/discord-v4.mjs:145 "first set: attachments are stored as links" expects the stub CDN url. On
production, report #346's stored link expired on 23 Nov and returns 404 today (assumption 1).

### Questions touched
Questions touched: none. "May this person see this task?" is not a row in docs/ARCHITECTURE.md. It is answered by
lib/scope.ts (`scoped`), the one door that check:scope enforces, and the route uses it through `findTaskBySourceMessage`.
"Where does a stored fact come from" covers machine, account and model. It is not touched: the new link is built by the
server from Discord's message id and APP_URL.

### Entrances
- Desktop task page link (task-detail-client.tsx:327) and phone task page link (m-task-detail.tsx:423): covered. Both
  render `l.url`, so they get the route with no UI change.
- Signed-in browser (session cookie): covered. proxy.ts guards `/api/discord/file`: it is not in SELF_AUTH_PREFIXES
  (proxy.ts:28, 31), so the session check at proxy.ts:101-106 runs. The route checks again with `callerFromRequest`
  (lib/caller.ts:165), as the notes file route does (app/api/notes/file/route.ts:15).
- Claude chat key over HTTP: admitted by proxy.ts:108-113 and callerFromRequest. It sees only what its scope sees. Not
  refused, because the scope decides from the task.
- Claude Code key: already refused by proxy.ts ("Claude Code keys open /api/mcp only", proxy.ts:19, 112). No change.
- Agents through MCP: left to the existing `discord_attachment` (server.ts:2236-2247). It fetches the message again and
  returns base64. It needs the caller's own Discord link (`discordGate`, server.ts:779-784). get_task will now show the
  route URLs, so one sentence in the docs.ts text points agents to discord_attachment.
- Files in a merged post (issues.ts:105, the comment carries the jump link): left out. The jump link never expires and
  opens the files in Discord.
- Track-emoji tasks: left out. They store file names only (to-task.ts:137), and the route answers 404 for them (step c):
  `findTaskBySourceMessage` matches any `source.messageId` (tasks.ts:566-569).
- Reports recorded before the deploy: left out, no migration. Their first link, the Discord jump link, still works.

### Facts
- Link url: `baseUrl`, from APP_URL or the request origin (gateway route.ts:44, app/actions.ts:174-175), plus `m.id` from
  Discord's message, plus n, the 1-based position in `m.attachments`. The label stays the Discord filename. When baseUrl
  is empty, the code keeps today's `a.url`.
- Redirect target: `attachments[n-1].url` from the bot's own `GET /channels/{c}/messages/{m}` (`fetchMessage`,
  client.ts:596). Its host is checked by `cdnAllowed`.
- Channel and message: `task.source.channelId` and `source.messageId`, set by the server at record time
  (to-task.ts:140). Nothing comes from model text.

### Outside assumptions
1. Discord CDN attachment links expire. Verified by the lead, 16 Dec (read-only): production report #346's stored link
   has `ex=6b03d651` (2026-11-23 05:59 UTC) and `is=6b0284d1` (2026-11-22 05:59 UTC), so a link lives 24 hours; a HEAD
   request on it on 16 Dec returns 404.
2. The bot's message fetch returns freshly signed links: Discord's documented behaviour for signed attachment URLs. Not
   probed (discord_attachment would pull the whole file); checked by Seen on production.
3. The bot can still read history in the bug channel: the catch-up already relies on it (`fetchMessages`,
   issues.ts:220). Not checked on production.
4. Next 16 route params are a Promise: verified in app/api/calendar/[file]/route.ts:16. The builder reads
   node_modules/next/dist/docs for route handlers before writing, as AGENTS.md requires.

### Steps
a. lib/discord/to-task.ts:28-29, 152. `attachmentLinks?: boolean` becomes `attachmentLinks?: string` (the app's base
   URL). Each link url becomes `${base}/api/discord/file/${m.id}/${i + 1}`. Labels, the 8-file cap and the authors
   array (line 161) are unchanged.
b. lib/discord/issues.ts:126: `attachmentLinks: baseUrl`, which recordPost already has.
c. lib/discord/read.ts, beside `attachment` (line 306). Export `cdnAllowed` (line 292). New
   `freshFileUrl(s: Scope, messageId: string, n: number): Promise<string | null>`:
   - `findTaskBySourceMessage(s, messageId)` (tasks.ts:566). Null unless `source.kind === 'discord' &&
     source.tracked === 'issue'`.
   - `fetchMessage(source.channelId, messageId, budget(10_000))`. A DiscordError 403 or 404 gives null.
   - `a = attachments[n-1]`; return `cdnAllowed(a.url) ? a.url : null`.
   This reuses the lookup, the fetch and the host check; it copies nothing from `attachment`. No type or size limit: it
   only redirects, and the person can open the file in Discord anyway.
d. New app/api/discord/file/[message]/[n]/route.ts, shaped like app/api/notes/file/route.ts. `runtime = 'nodejs'`,
   `dynamic = 'force-dynamic'`. GET:
   - no caller → 401
   - message not `/^\d{15,22}$/` or n not 1-10 → 404
   - `freshFileUrl({userId, orgId}, …)` null → 404
   - Discord timeout or 5xx → 502 "Discord did not answer; try again"
   - else `NextResponse.redirect(url, 302)` with `Cache-Control: private, no-store` and `Referrer-Policy: no-referrer`
e. tests/e2e/leak-audit.mjs. The coverage check at leak-audit.mjs:373 fails without an entry, and the entry must test
   access:
   - In the buttons block (:471-479), keep `P.btnReply`'s message id as `P.btnMsg` (A's private project).
   - Add to `msgs[GEN1]` (:571) a message with that id, content `''` (T reads #general, so no canary) and one attachment
     shaped like `msgs[SEC1]`'s (the stub CDN url).
   - Near line 1743, an entry `route GET /api/discord/file/[message]/[n]` with two probes on
     `/api/discord/file/${P.btnMsg}/1`, both `aim: true, aimKeys: []`, `ok` and `controlOk` `r.status === 302`: one
     signed in (`route('GET', …)`), one with the chat key alone (`call: ({ p }) => req('GET', url, { bearer: p.chat })`,
     as the `/api/search` "chat key alone" probe). A's control gets 302; T, X, R and N get 404 (or 401 with no
     credential).
f. lib/mcp/docs.ts discord_attachment text (line 471): one sentence: "A report's files: give its Discord link
   (get_task) and the file's number; the task's file links open in the app only." Then `npm run check:words`.
g. Docs and lists:
   - docs/HANDOVER.md section 6 "Bug channels" (line 329): "attachments as links" becomes links to
     `/api/discord/file/<message>/<n>`, which fetches the post again and redirects to a fresh Discord link (scope as the
     task, bug-channel reports only).
   - One What's new entry in lib/whats-new.ts ("Screenshot links on Discord reports open every time").
   - lib/usage.ts ROUTE_LIST (:15-16, "Add new routes here"): add
     ``[`/api/discord/file/${S}/${S}`, '/api/discord/file/[message]/[n]']`` after the other `/api/discord` routes.
   - No proxy.ts change.
   No unit test: nothing pure is added. The e2e covers it.

Cut: proxying the bytes; file links in merged-post comments; migrating old reports' links; links for track-emoji tasks;
a sensitive-channel check (the intake has none either); refusing chat keys.

### Replay (tests/e2e/discord-v4.mjs: line 145 changes, and a "bug channel build 4" block right after it)
1. Fails on dev, line 145 rewritten: `k1.links` has label `shot.png` with url matching
   `/\/api\/discord\/file\/${p1.id}\/1$/`.
2. Make it "fresh": `p1.attachments[0].url = \`http://127.0.0.1:${process.env.E2E_DISCORD_PORT}/cdn/shot.png?ex=fresh\``.
   p1 is the object in `st.messages[BUG]` (`put`, line 55; p1, line 104). `cdn` is declared later (line 672), so it is
   not used here.
3. Fails on dev (no route, 404): with the owner's Claude chat key (`mkKey({agent:'claude'})`),
   `fetch(route, {redirect:'manual'})` returns 302 with `location` equal to the fresh url. The same request from the
   signed-in `page.request` (maxRedirects 0) also returns 302.
4. n = 2 (p1 has one file) → 404. An unknown message id → 404.
5. A user in a new org (`makeUser` with no orgId, and their chat key) → 404.
6. No credential → 401. A Claude Code key → 401.
7. The task page `/tasks/<k1.ref>` has an `a[href$="/api/discord/file/<p1.id>/1"]`.

### Seen on production
After the deploy, post a screenshot in the bug channel and wait a day. Om opens the report in the app and clicks the
file link: the image opens, and the address shows the Discord CDN with a new `ex=` (this also checks assumption 2).
Read-only check with a Claude chat key: `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H "Authorization:
Bearer <chat key>" <APP_URL>/api/discord/file/<messageId>/1` prints `302 https://cdn.discordapp.com/...`. Om can look.

### Not checked
Production APP_URL; reports #327-#350 and their links (only #346 was read); whether Akash's scope sees the owner's
bug-channel tasks (if not, he gets 404, the same as his task page); re-signing on a fresh fetch (assumption 2); Next 16
route handler docs.

## Build 5

Plan v2 by a thinker, 16 Dec, from plan review 1. Plan review: pending.

Summary: no new schedule. It runs inside the existing alerts cron (app/api/cron/alerts/route.ts, every 15 minutes,
CRON_SECRET), in the "once for all organizations" block, next to `spawnDueOccurrences`. Rule: Blocked, a line already
posted on Discord (`source.noted`), no open Need, waiting on no other task (`dependsOn` empty), and untouched for 7
days, using the existing `isUntouched` in lib/untouched.ts. `updatedAt` is moved by every comment path (people, agents,
Discord); discord_reply is made to move it too. "Closed" means Dropped, not Done: nothing was fixed. At most 5 close per
run. The line, "Closed <#N link>: no news for 7 days. Post again if it still happens.", replaces the bot's Recorded
reply (its buttons go) or, when there is none, is posted under the post. It says "no news", not "no answer": the
reporter may have answered with a new post (see Entrances).

### Case
New work, no incident. Om (15 Dec): "close a report after 7 days with no answer". Rule from the Orders: "Unclear: ask one
question with discord_reply and set the task Blocked". On dev, nothing closes a Blocked report. No job reads
`source.tracked: 'issue'` with a status.

### Questions touched
Questions touched: none. "Has a line been posted on Discord?" is answered by lib/discord/unanswered.ts (build 1,
`source.noted`), which this build uses. "Untouched for 7 days" is answered by lib/untouched.ts (`isUntouched`, the rule
the Stale review page and the sidebar badge use), which this build also uses. Neither is a row in docs/ARCHITECTURE.md,
and no session, placement, alive, holdings, delivery or production answer is involved.

### Entrances
- What runs it: the alerts cron, `POST /api/cron/alerts` with `Bearer CRON_SECRET` (route.ts:22-34). The
  `work-os-alerts.timer` calls it every 15 minutes (docs/ops/hosting.md:14, deploy/cron-alerts.sh). e2e calls `cron()`
  (tests/e2e/lib.mjs:266). Covered. With `?dry=1` it does nothing, as for recurring copies (route.ts:49).
- What restarts the clock (all write `updatedAt`):
  - app comment: app/actions.ts:88 → `addComment` (tasks.ts:959)
  - MCP `comment`: server.ts:1057
  - apply_changes: batch.ts:108
  - a Discord reply to the post or to the bot's reply: issues.ts:153 → `addDiscordComment` → `addComment`, issues.ts:169
  - an update with a note: tasks.ts:845-846
  - any edit of the task
  - discord_reply: not today (reply.ts sets `noted` with a raw updateOne and no `updatedAt`); step d adds it.
- The reporter answers with a plain new post, not a Discord reply (the commonest answer): not a comment on the report.
  The 10-minute merge skips a report that has a line (`'source.noted': { $ne: true }`, issues.ts:97) and works only
  within 10 minutes (issues.ts:26, 99); a short answer is chat (issues.ts:111); a longer one becomes a new report.
  Covered only when the session that holds Now applies the Orders' duplicate rule (a comment on the older task, which
  restarts its clock). Otherwise the old report closes; the line says "no news", not "no answer", so it does not tell
  the reporter they were silent.
- How a report becomes eligible: set Blocked by an agent (update_task or apply_changes), or a person in the app. There
  is no Blocked button on Discord. Covered: the rule reads the status, not who set it.
- Left out on purpose:
  - Blocked with no line on Discord (`noted` unset): nobody asked the reporter, so their silence is not "no answer".
  - Blocked with an open Need (`task.need`, kept by `syncTaskNeed`, needs.ts:184-190): it waits on a person ("P1 or a
    bug above Now needs Om").
  - Blocked on another task (`dependsOn` not empty, lib/types.ts:87, lib/db.ts:44): any line sets `noted` ("Recorded
    #N: looking into it"), so without this a report waiting on a fix would be dropped.
  - Archived tasks.
- After the close:
  - A later Discord reply still becomes a comment and a lead message (issues.ts:149 has no status filter). No reopen,
    which the plan intro already cut.
  - `discordReports` drops it (unanswered.ts:8).
  - The Recorded reply has no buttons any more, so no Undo (trash, buttons.ts:63-66) or Done (Dropped to Done,
    buttons.ts:67-71) press can follow.

### Facts
`status`, `archived`, `need`, `dependsOn` and `updatedAt` are written by the server: the `updatedAt` clock is the
server's own time in addComment and updateTask; `dependsOn` holds task ids the server resolved (tasks.ts:619, 734).
`source.kind`, `tracked`, `noted`, `replyId` and `replyChannelId` are set by the server (to-task.ts:140, reply.ts). `now`
is the server clock, or the cron's `at` in an e2e database only (lib/cron-at.ts). The Discord line is a fixed server
string with the ref. `source.channelId` and `messageId` come from the task. `blockedReason` (model text) is not read.

### Outside assumptions
1. The alerts timer runs every 15 minutes on production. Docs only (hosting.md:14, HANDOVER.md:379). Verify read-only:
   `systemctl list-timers 'work-os*'` on the server.
2. The bot may still edit its own Recorded reply, and reply under an old post. discord_reply and `settleDone` already
   rely on this. If the edit fails, the task still closes, with no line. If the post is gone and the report has no
   Recorded reply, `postReply` sends `fail_if_not_exists: false` (recorded.ts:53), so the line goes to the channel as a
   plain message.
3. The route's 30 s `maxDuration` (route.ts:20) is not enforced on the self-hosted server (not checked). Each run closes
   at most 5 (about 5 s of Discord calls at the per-channel limit), inside 30 s and curl's `--max-time 60`
   (deploy/cron-alerts.sh:8).

### Steps
a. lib/discord/unanswered.ts (pure). Add `staleReports(list, now: Date)`, which returns the refs where all hold:
   - `status === 'Blocked'`
   - `source.kind === 'discord' && source.tracked === 'issue' && source.noted`
   - `!need`
   - `!(dependsOn?.length)`
   - `isUntouched(updatedAt, now.getTime())`, imported from lib/untouched.ts (pure; its `now` is a number,
     untouched.ts:11)
   Widen `ReportTask` with `updatedAt`, `need` and `dependsOn`. This is the one rule; the query in step b only narrows.
b. lib/discord/buttons.ts, beside `doneText` (line 27): `closedText(ref, baseUrl)`, reusing `taskUrl`:
   `Closed <#N link>: no news for 7 days. Post again if it still happens.` (`Closed #N: …` when baseUrl is empty). No
   third copy of the `#N` link label.
c. New lib/discord/stale.ts (server-only): `closeStaleReports(orgIds, { now = new Date(), baseUrl, limit = 5 })` returns
   `{ closed, errors }`. A globalThis busy flag, as issues.ts:31-33: a run that finds it set returns
   `{ closed: 0, errors: [] }`; cleared in `finally`. `limit` counts all organizations together. Per org in `new Set(orgIds)`, until `limit`:
   1. `orgWide(orgId).tasks.find({ 'source.tracked': 'issue', status: 'Blocked', archived: false })`, the way issues.ts
      reads with orgWide.
   2. Apply `staleReports`.
   3. For each ref, in the task owner's scope `{ userId: t.ownerId, orgId }`: re-read with `getTask` and skip unless
      `staleReports([fresh], now)` still lists it. Then `updateTask(s, ref, { status: 'Dropped' }, { kind: 'system' },
      { note: 'Closed: no answer on Discord for 7 days.' })`. The Dropped path also closes any Needs (tasks.ts:686).
   4. Then the line `closedText(ref, baseUrl)`: when `source.replyId` and `replyChannelId` exist,
      `editReply(replyChannelId, replyId, text, [])`, as `settleDone` does (buttons.ts:92-100); only when there is none,
      `postReply(source.channelId, source.messageId, text)` (recorded.ts:47). Mentions are off in both.
d. app/api/cron/alerts/route.ts:49-53. In the same `if (!dry)` block, after `spawnDueOccurrences`:
   `closeStaleReports(memberships.map(m => m.orgId), { now: at, baseUrl })`, push its errors, and add `closed` to the
   JSON answer next to `copies` (line 72).
e. lib/discord/reply.ts:68. Every posted line sets `updatedAt: new Date()` along with `source.noted` (one `$set`, run
   unconditionally). Also add it at lines 54 and 62. A question asked on a report that was already Blocked then
   restarts the clock.
f. Texts and docs:
   - lib/mcp/docs.ts discord_reply text: one sentence: "A Blocked report with no new comment for 7 days after your line
     is closed (Dropped) by Work OS." Then `npm run check:words`.
   - docs/HANDOVER.md section 6 "Bug channels" (line 329): one sentence on the close and its line.
   - docs/HANDOVER.md alerts line 388: the sweep also closes stale reports; the answer's `closed` counts them.
   - docs/ops/hosting.md:14: the timer line mentions it.
   - One What's new entry.
   - The Orders "Unclear" line gains "Work OS drops it after 7 days with no new comment" (written by the lead in Work
     OS, not code).

Unit tests, tests/discord-unanswered.test.mjs: `staleReports` cases. Listed: Blocked + noted + untouched 8 days. Not
listed: 6 days; `noted` unset; `need` set; `dependsOn` not empty; In Progress; tracked `emoji`; not Discord; Dropped.

Recommendation, closed = Dropped, not Done. Done would say it was fixed, and `settleDone` would edit the reply to
"Done #N" (tasks.ts:915). Dropped also matches the Orders' duplicate rule. Recommendation, post one line rather than
none. The reporter was asked a question on Discord. Silence leaves it hanging, and a late answer lands on a closed
report.

Cut: a separate daily schedule (the 15-minute run is precise enough and testable); any new field (askedAt or
closedAt); reopen on reply; a lead message on close; a dry-run preview.

### Replay (tests/e2e/discord-v4.mjs, a "bug channel build 5" block at the end of section 6, after line 767, so no other count moves)
1. Set Blocked through `rk`:
   - `keep.u`: noted, it has the Recorded reply (line 721).
   - Control A: p2's report `k6b`, never noted.
   - Control B: `plain`, not from Discord.
   - Control C: a new live report, given a discord_reply and an `ask` tied to it, so it is noted and has an open Need.
2. Back-date all four: `rawDb.collection('tasks').updateMany({_id: {$in: […]}}, {$set: {updatedAt: <8 days ago>}})`.
3. Relay a Discord reply on keep.u's post (`live(raw({ref: keep.u.source.messageId, content: 'still broken on
   iOS'}))`), then `cron()`. keep.u stays Blocked: a Discord comment counts.
4. Back-date again, `rk` calls `comment` on keep.u, then `cron()`. Still Blocked: a comment from people or agents counts.
5. Back-date again, `rk` calls `discord_reply` on keep.u, then `cron()`. Still Blocked: step e.
6. Back-date again, then `cron()`. **Fails on dev:**
   - keep.u's status is `Dropped`.
   - Its last history row is by System with the note "Closed: no answer on Discord for 7 days."
   - The last `st.edits` entry for `keep.u.source.replyId` matches
     `/^Closed \[#\d+\]\(<[^>]*>\): no news for 7 days/` with `components` `[]`, and no new bot post under its post.
   - The answer has `closed >= 1`.
7. Controls A, B and C are still Blocked.
8. `cron()` again: no new edit of keep.u's reply, no new bot post under its post, and `closed === 0`.

### Seen on production
After the deploy, in the app, a closed report's history shows "System: Closed: no answer on Discord for 7 days" and the
status Dropped; this is the main thing to look at. On Discord, the bot's reply under the post reads "Closed #N: no news
for 7 days…" with no buttons. On the server (Om, SSH, read-only): `journalctl -u work-os-alerts --since "-1 day" | grep
-o '"closed":[0-9]*'`; it shows nothing for a run that answered 502 (`curl -fsS` prints no body then). Before merging:
the lead's check, 16 Dec, `list_tasks {project: Work OS, status: Blocked}` on production returns 0, so the first run
closes none in Work OS.

### Not checked
The Orders' exact "Unclear" text in Work OS; Blocked reports in other projects with a bug channel; whether maxDuration
applies on the self-hosted server; any production timer log.

## Builds 4-5: plan review 1 (16 Dec)

Plan review: change. No owned question answered outside its owner; the Replays fail on dev where they should.

High
1. Build 4 rests on unverified assumptions 1-2. Lead's probe, 16 Dec (read-only): production report #346's stored link
   has `ex=6b03d651` (2026-11-23 05:59 UTC) and `is=6b0284d1` (2026-11-22 05:59 UTC), so a link lives 24 hours; a HEAD
   request on it today returns 404. Assumption 1 holds. Assumption 2 (a fresh message fetch returns a newly signed link)
   is Discord's documented behaviour for signed attachment URLs; not probed, because discord_attachment would pull the
   whole file. It is checked by Seen on production.
2. Build 5 misses the commonest answer: a plain new post, not a Discord reply. The merge skips a report with a line
   (`'source.noted': { $ne: true }`, issues.ts:97) and only within 10 minutes (issues.ts:26, 99); a short answer is chat
   (issues.ts:111); a longer one becomes a new report. Then the bot says "no answer" under a question that was answered.
   Add this entrance (covered only when the Now holder applies the duplicate rule) and change the line to
   "Closed <#N link>: no news for 7 days. Post again if it still happens." (step b.4, Summary, replay regex).

Medium
3. Any line sets `noted` ("Recorded #N: looking into it"), so a report Blocked on another task would be dropped. The
   field is `dependsOn` (lib/types.ts:87, lib/db.ts:44), not `dependencies`. Take it out of Cut; add
   `!(dependsOn?.length)` to `staleReports`, with a unit case.
4. Reports already Blocked at ship time: lead's check, 16 Dec: `list_tasks {project: Work OS, status: Blocked}` on
   production returns 0, so the first run closes none in Work OS. Limit: `limit = 5` in total per run (20 posts take
   about 20 s under Discord's per-channel limit, inside `maxDuration = 30` and curl `--max-time 60`,
   deploy/cron-alerts.sh:8). In Seen on production, the app's history row is the main thing to look at (`curl -fsS`
   prints no body on a 502).
5. Build 4's leak-audit entry tests nothing about access. Aim it at `P.btnReply`'s message id
   (tests/e2e/leak-audit.mjs:471-479), add that message with one attachment to `msgs[GEN1]` (:571), expect A's control
   302 and T, X, R and N 404, with and without a chat key.

Low
6. Two overlapping runs can close and post twice. On the re-read apply the full `staleReports([fresh], now)`; guard
   `closeStaleReports` with a globalThis busy flag as issues.ts:31-33 does.
7. `findTaskBySourceMessage` matches any `source.messageId` (tasks.ts:566-569), so the route would serve track-emoji
   tasks' files too. Step c: null unless `source.kind === 'discord' && source.tracked === 'issue'`.
8. lib/usage.ts:15-16 says "Add new routes here" and lists every /api route. Add
   ``[`/api/discord/file/${S}/${S}`, '/api/discord/file/[message]/[n]']``; drop "No lib/usage.ts pattern".
9. Build 5 assumption 2 is wrong: `postReply` sends `fail_if_not_exists: false` (recorded.ts); a gone post gets a plain
   channel message, not null.
10. "A Done or Undo press stays harmless" is false (reply.ts:48; buttons.ts:63-66: Undo trashes, Done turns Dropped into
    Done). When `source.replyId` exists, edit the Recorded reply to the Closed line with no buttons
    (`editReply(replyChannelId, replyId, text, [])`, as `settleDone` does); `postReply` only when there is none.
11. Step b.4 makes a third copy of the `#N` link label (reply.ts:43, :60, buttons.ts:26-27). Add `closedText(ref,
    baseUrl)` beside `doneText` in lib/discord/buttons.ts, reusing `taskUrl`.
12. Build 4 Replay step 2 calls `cdn(...)`, a const declared later (discord-v4.mjs:672): ReferenceError. Set
    `p1.attachments[0].url` to `` `http://127.0.0.1:${process.env.E2E_DISCORD_PORT}/cdn/shot.png?ex=fresh` `` (p1 is the
    object in `st.messages`, :55, :104).
13. `isUntouched(updatedAt, now: number)` (lib/untouched.ts:11): `staleReports` passes `now.getTime()`.

## Builds 4-5: plan review 2 (16 Dec)

Plan review: change. Review-1 findings 3-13 resolved (checked at the cited lines); 1 and 2 half done. No owned question
answered outside its owner. Second "change", so by the Working plan the case, both plans and both reviews go to Fable.

High
1. (build-time) Build 5's Replay cannot run where placed: by the end of section 6 the "Every post is an issue" switch is
   off (discord-v4.mjs:357-361) and the browser closed (:365-366); `onChannelMessage` returns early (issues.ts:189), so
   step 3's reply is dropped and Control C never recorded. Step 1 starts with
   `rawDb.collection('projects').updateOne({_id: PID}, {$set: {'discordChannel.everyPost': true}})` (`projectOfChannel`
   reads it per event, issues.ts:40-41). The relay answers 202 before the work (discord-v4.mjs:70; gateway work in
   `after()`): steps 1 and 3 `waitFor` the new task / the comment count before `cron()`.
2. Build 4 assumption 2 (a fresh fetch returns a working, newly signed link) can be probed read-only with
   `discord_attachment {message_link: <#346's link>, index: 1}` (read.ts:322, 334); a base64 answer proves it and
   assumption 3. Lead's call.

Medium
3. (build-time) Pure `lib/discord/unanswered.ts` importing `isUntouched` from `lib/untouched.ts` breaks the unit test
   (node --test --experimental-strip-types, package.json:13, cannot resolve the extensionless import; `.ts` fails tsc).
   Step a: `staleReports(list, isOld: (updatedAt) => boolean)`; stale.ts passes `u => isUntouched(u, now.getTime())`; the
   unit test imports `isUntouched` from `../lib/untouched.ts` itself; step c.3 re-reads with `staleReports([fresh],
   isOld)`.
4. Missing entrance: a report Blocked on something other than the reporter (a vendor, a deploy, Om) with no Need and no
   `dependsOn` is dropped with "no news" posted. No code: add it to Entrances as covered by the Orders; step f's Orders
   line: "Blocked on anything but the reporter: link the task it waits on, or ask a Need; Work OS drops a Blocked report
   after 7 days with no new comment."

Low
5. (build-time) History note still says "no answer": use "Closed: no news on Discord for 7 days." in step c.3, Replay
   step 6 and Seen on production.
6. (build-time) "When baseUrl is empty, the code keeps today's `a.url`" contradicts step a (`''` is falsy at
   to-task.ts:152, so no links); the gateway always has an origin (route.ts:44). Delete the sentence. A host-less path is
   no option (`normalizeUrl`, tasks.ts:260-265). Replace "Production APP_URL" in Not checked with a look at any
   "Recorded #N" link the bot posted (same base URL, issues.ts:134-137).
7. (build-time) Build 4 Replay step 7 must not move the shared `page` (`row` reused at discord-v4.mjs:197-198,
   :358-361): put the check in the `pgT` block (:161-166).
8. (build-time) Route: a DiscordError 429 (client.ts:153, 164), a network failure or `requireConfig` would answer 500.
   Step d: "any other error → 502".
9. Closing edits the Recorded reply, which in the Unclear path holds the question (reply.ts:49, :61), so the question
   disappears; `settleDone` does the same for Done (buttons.ts:96). Accept; say so in "After the close".
10. Cut Build 4 Replay step 6 (401s): passes on dev, proxy.ts:108-114 and leak-audit's N persona cover it.
