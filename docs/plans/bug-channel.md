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
4. Screenshot route: a new report's file links are `/api/discord/file/<message>/<n>`, which fetches the message again
   and redirects to a fresh link. Old reports keep their links; their post link works.
5. Stale close: the 15-minute alerts run drops bug-channel reports that are Blocked after a line on Discord, wait on no
   Need or other task, and have had no change or comment for 7 days (at most 5 a run). It posts one "no news" line as a
   new reply under the post; the bot's Recorded reply is not edited. discord_reply counts as a change.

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

Plan v3 by Fable, 16 Dec, after plan reviews 1-2. Plan review: pending.

Summary: the design of v2 stays, because Om chose it: the design note's open choice 2 was "the fresh-link route, or
copies of the files", and his answer was a fresh link each time. Today a bug-channel report keeps Discord's raw CDN link
for each file (`attachmentLinks: true` at lib/discord/issues.ts:126 → `a.url` at lib/discord/to-task.ts:152), and Discord
signs that link for 24 hours. Plan: store `<APP_URL>/api/discord/file/<messageId>/<n>` instead. A new GET route looks the
task up through the caller's scope with the existing `findTaskBySourceMessage(s, id)` (lib/data/tasks.ts:566, `scoped`),
so a task in another org returns 404, and serves bug-channel reports only (`source.tracked === 'issue'`). It then fetches
the message again with the bot (`fetchMessage`) and sends a 302 to the fresh link, after the host check `cdnAllowed`
(read.ts:292). The key is the message id, not the task ref: the ref does not exist yet when taskFromMessage writes the
links, and the message id needs no second write and reuses an existing scoped lookup. Who may call the route: whoever
proxy.ts plus `callerFromRequest` let in (a signed-in person, or a Claude chat key). What the caller may see is decided
by the task's scope. Agents keep `discord_attachment`, which already fetches the message again.

Considered and not taken: store no file links at all and leave the post link (it never expires and shows the files in
Discord). It needs no route, but a person must open Discord for every screenshot, and it is not what Om picked.

Changed from v2: the route answers 502 for every error that is not "not there" (review 2, finding 8); the sentence
about an empty base URL is gone (finding 6); the Replay's page check sits in the `pgT` block (finding 7) and its 401
step is cut (finding 10).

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
- How a report gets its links: live posts, the catch-up and the first set all go through `recordPost` (issues.ts:77),
  the only caller that sets `attachmentLinks`. Covered by one change.
- Desktop task page link (task-detail-client.tsx:327) and phone task page link (m-task-detail.tsx:423): covered. Both
  render `l.url`, so they get the route with no UI change.
- Signed-in browser (session cookie): covered. proxy.ts guards `/api/discord/file`: it is not in SELF_AUTH_PREFIXES
  (proxy.ts:28), so the session check runs (proxy.ts:101-106). The route checks again with `callerFromRequest`
  (lib/caller.ts:165), as the notes file route does (app/api/notes/file/route.ts:15).
- Claude chat key over HTTP: admitted by proxy.ts:108-113 and callerFromRequest. It sees only what its scope sees. Not
  refused, because the scope decides from the task.
- Claude Code key and no credential: already refused by proxy.ts (401, proxy.ts:108-114). No change, and no Replay step:
  leak-audit's N persona covers it.
- Agents through MCP: left to the existing `discord_attachment` (lib/mcp/server.ts:2236-2247). It fetches the message
  again and returns base64. It needs the caller's own Discord link. get_task will now show the route URLs, so one
  sentence in the docs.ts text points agents to discord_attachment.
- Files in a merged post (issues.ts:105, the comment carries the jump link): left out. The jump link never expires and
  opens the files in Discord.
- Track-emoji tasks: left out. They store file names only (to-task.ts:137), and the route answers 404 for them (step c):
  `findTaskBySourceMessage` matches any `source.messageId` (tasks.ts:566-569).
- Reports recorded before the deploy: left out, no migration. Their dead CDN links stay on the task; their first link,
  the Discord post link, still works.
- A post deleted on Discord, or a channel the bot can no longer read: the route answers 404.

### Facts
- Link url: `baseUrl` plus `m.id` from Discord's message, plus n, the 1-based position in `m.attachments`. The label
  stays the Discord filename. `baseUrl` is APP_URL or the request's origin (gateway route.ts:44 always has one;
  app/actions.ts:174-175). It is the same string the bot's "Recorded #N" link is built from (issues.ts:134-137).
- Redirect target: `attachments[n-1].url` from the bot's own `GET /channels/{c}/messages/{m}` (`fetchMessage`,
  client.ts:596). Its host is checked by `cdnAllowed`.
- Channel and message: `task.source.channelId` and `source.messageId`, set by the server at record time
  (to-task.ts:140). Nothing comes from model text.

### Outside assumptions
1. Discord CDN attachment links expire. Verified by the lead, 16 Dec (read-only): production report #346's stored link
   has `ex=6b03d651` (2026-11-23 05:59 UTC) and `is=6b0284d1` (2026-11-22 05:59 UTC), so a link lives 24 hours; a HEAD
   request on it on 16 Dec returns 404.
2. The bot's message fetch returns freshly signed links: Discord's documented behaviour for signed attachment URLs, and
   what `discord_attachment` already relies on (read.ts:322, 334). Not probed: the lead's read-only probe
   (`discord_attachment` on #346's post) was blocked by the session's auto mode on 16 Dec. Checked by Seen on
   production. If it is false, a click ends on Discord's 404, as every stored link older than a day does today: nothing
   gets worse, and the build is then reverted.
3. The bot can still read old posts in the bug channel. Verified by the lead, 16 Dec: `discord_read_messages` returned
   #346's 21 Nov post (file names only).
4. Next 16 route params are a Promise: verified in app/api/calendar/[file]/route.ts:16. The builder reads
   node_modules/next/dist/docs for route handlers before writing, as AGENTS.md requires.

### Steps
a. lib/discord/to-task.ts:28-29, 152. `attachmentLinks?: boolean` becomes `attachmentLinks?: string` (the app's base
   URL). Each link url becomes `${base}/api/discord/file/${m.id}/${i + 1}`. Labels, the 8-file cap and the authors
   array (line 161) are unchanged. An empty string gives no file links (`''` is falsy at line 152); the post link stays.
   No fallback to `a.url` and no host-less path (`normalizeUrl`, tasks.ts:261-266, would turn it into a wrong address).
b. lib/discord/issues.ts:126: `attachmentLinks: baseUrl`, which recordPost already has.
c. lib/discord/read.ts, beside `attachment` (line 306). Export `cdnAllowed` (line 292). New
   `freshFileUrl(s: Scope, messageId: string, n: number): Promise<string | null>`:
   - `findTaskBySourceMessage(s, messageId)` (tasks.ts:566). Null unless `source.kind === 'discord' &&
     source.tracked === 'issue'`.
   - `fetchMessage(source.channelId, messageId, budget(10_000))`. A DiscordError 403 or 404 gives null; any other error
     is thrown.
   - `a = attachments[n-1]`; return `a && cdnAllowed(a.url) ? a.url : null`.
   This reuses the lookup, the fetch and the host check; it copies nothing from `attachment`. No type or size limit: it
   only redirects, and the person can open the file in Discord anyway.
d. New app/api/discord/file/[message]/[n]/route.ts, shaped like app/api/notes/file/route.ts. `runtime = 'nodejs'`,
   `dynamic = 'force-dynamic'`. GET:
   - no caller → 401
   - message not `/^\d{15,22}$/` or n not 1-10 → 404
   - `freshFileUrl({userId, orgId}, …)` null → 404
   - `freshFileUrl` throws (a Discord timeout, 429 or 5xx, a network failure, Discord not configured) → 502 "Discord did
     not answer; try again". One `try/catch` around the call; the error is logged with `console.error`.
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

Cut, and what each costs:
- Proxying the bytes: the address bar shows Discord's CDN, not Work OS. No cost to the reader.
- File links in merged-post comments: one more click, through the post link in the comment.
- Migrating old reports' links: #327-#350 keep dead file links; their post link works.
- Links for track-emoji tasks: as today, file names only.
- A sensitive-channel check: none, as the intake has none; a project's bug channel is chosen by a person.
- Refusing chat keys: none; the scope decides.

### Replay (tests/e2e/discord-v4.mjs: line 145 changes, and a "bug channel build 4" block around the `pgT` block, lines 161-166)
1. Fails on dev, line 145 rewritten: `k1.links` has label `shot.png` with url matching
   `/\/api\/discord\/file\/${p1.id}\/1$/`.
2. Make it "fresh": `p1.attachments[0].url = \`http://127.0.0.1:${process.env.E2E_DISCORD_PORT}/cdn/shot.png?ex=fresh\``.
   p1 is the object in `st.messages[BUG]` (`put`, line 55; p1, line 104). `cdn` is declared later (line 672), so it is
   not used here.
3. In the `pgT` block, before `pgT.close()` (the shared `page` and its `row` are not moved: `row` is used again at
   lines 197-198 and 358-361):
   - Fails on dev: the task page has an `a[href$="/api/discord/file/<p1.id>/1"]`.
   - Fails on dev (no route, 404): `pgT.request.get(<that href>, { maxRedirects: 0 })` returns 302 with `location` equal
     to the fresh url.
4. Fails on dev: with the owner's Claude chat key (`mkKey({agent:'claude'})`), `fetch(route, {redirect:'manual'})`
   returns 302 with the same `location`.
5. n = 2 (p1 has one file) → 404. An unknown message id → 404.
6. A user in a new org (`makeUser` with no orgId, and their chat key) → 404.

### Seen on production
After the deploy, post a screenshot in the bug channel and wait a day. Om opens the report in the app and clicks the
file link: the image opens, and the address shows the Discord CDN with a new `ex=` (this checks assumption 2).
Read-only check with a Claude chat key: `curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' -H "Authorization:
Bearer <chat key>" <APP_URL>/api/discord/file/<messageId>/1` prints `302 https://cdn.discordapp.com/...`. Om can look.

### Not checked
- Re-signing on a fresh fetch (assumption 2): review 2, finding 2. The probe is the lead's call and was blocked on
  16 Dec; Seen on production settles it, and the build is safe to ship before that (see assumption 2).
- The base URL on production: look at the link in any "Recorded #N" reply the bot posted; the file links get the same
  base.
- Reports #327-#350 and their links (only #346 was read).
- Whether Akash's scope sees the owner's bug-channel tasks (if not, he gets 404, the same as his task page).
- Next 16 route handler docs (the builder reads them).

## Build 5

Plan v3 by Fable, 16 Dec, after plan reviews 1-2. Plan review: pending.

Summary: no new schedule. It runs inside the existing alerts cron (app/api/cron/alerts/route.ts, every 15 minutes,
CRON_SECRET), in the "once for all organizations" block, next to `spawnDueOccurrences`. Rule: a bug-channel report that
is Blocked, has a line on Discord (`source.noted`), has no open Need, waits on no other task (`dependsOn` empty), and
whose `updatedAt` is older than 7 days (the cutoff of lib/untouched.ts). `updatedAt` is moved by every edit and every
comment (people, agents, Discord); discord_reply is made to move it too. "Closed" means Dropped, not Done: nothing was
fixed. At most 5 close per run. One line goes under the reporter's post as a new reply: "Closed <#N link>: no news for
7 days. Post again if it still happens." It says "no news", not "no answer": the reporter may have answered with a new
post (see Entrances).

Simpler than v2 in three places:
- The line is always a new reply under the post. The bot's Recorded reply is not edited, so the question in it stays
  readable above the Closed line (review 2, finding 9 no longer applies) and there is one path, not two. Cost: the
  Recorded reply keeps its Undo, Done and For buttons on a Dropped report (Undo trashes it, Done turns it into Done:
  buttons.ts:63-71). That is already so for every report a session drops by hand, a duplicate for example: reply.ts:48
  removes buttons only when the first line comes after the end. Nothing new, and both presses can be undone in the app.
- The rule takes a cutoff date, not a function: `staleReports(list, cutoff)`. No import in the pure file (review 2,
  finding 3), and the same date narrows the database query.
- The Replay uses reports the suite already has; no new live report.

Kept from v2 although it is one more change: discord_reply moves `updatedAt` (step e). Without it, a first line posted
on a report that was Blocked and untouched for a week would be followed by the close within 15 minutes.

### Case
New work, no incident. Om (15 Dec): "close a report after 7 days with no answer". Rule from the Orders: "Unclear: ask one
question with discord_reply and set the task Blocked". On dev, nothing closes a Blocked report. No job reads
`source.tracked: 'issue'` with a status.

### Questions touched
Questions touched: none. "Has a line been posted on Discord?" is answered by lib/discord/unanswered.ts (build 1,
`source.noted`), and the new rule lives in the same file. "Untouched for 7 days" is answered by lib/untouched.ts; this
build takes its cutoff from there (`untouchedCutoff`) and compares `updatedAt` with it, the same comparison as
`isUntouched`. Neither is a row in docs/ARCHITECTURE.md, and no session, placement, alive, holdings, delivery or
production answer is involved.

### Entrances
- What runs it: the alerts cron, `POST /api/cron/alerts` with `Bearer CRON_SECRET` (route.ts:22-34). The
  `work-os-alerts.timer` calls it every 15 minutes (docs/ops/hosting.md:14, deploy/cron-alerts.sh). e2e calls `cron()`
  (tests/e2e/lib.mjs:266). Covered. With `?dry=1` it does nothing, as for recurring copies (route.ts:49).
- What restarts the 7 days (all write `updatedAt`):
  - app comment: app/actions.ts:88 → `addComment` (tasks.ts:953-959)
  - MCP `comment`, and apply_changes: the same `addComment`
  - a Discord reply to the post or to the bot's reply: issues.ts:153 → `addDiscordComment` → `addComment`, issues.ts:169
  - any edit of the task, setting it Blocked included (tasks.ts:846, 852)
  - discord_reply: not today (reply.ts sets `noted` with a raw updateOne and no `updatedAt`); step e adds it.
- The reporter answers with a plain new post, not a Discord reply (the commonest answer): not a comment on the report.
  The 10-minute merge skips a report that has a line (`'source.noted': { $ne: true }`, issues.ts:97) and works only
  within 10 minutes (issues.ts:26, 99); a short answer is chat (issues.ts:111); a longer one becomes a new report.
  Covered only when the session that holds Now applies the Orders' duplicate rule (a comment on the older task, which
  restarts its 7 days). Otherwise the old report closes; the line says "no news", not "no answer", so it does not tell
  the reporter they were silent, and their answer lives on as its own report.
- A report Blocked on something that is not the reporter (a vendor, a deploy, Om) with no Need and no `dependsOn`: the
  server cannot tell it from one that waits on the reporter, so it is dropped after 7 quiet days with the "no news"
  line. Covered by the Orders, not by code (step f): link the task it waits on, or ask a Need. Either one keeps it open.
- How a report becomes eligible: set Blocked by an agent (update_task or apply_changes), or a person in the app. There
  is no Blocked button on Discord. Covered: the rule reads the status, not who set it.
- Left out on purpose:
  - Blocked with no line on Discord (`noted` unset): nobody asked the reporter, so their silence is not "no answer".
  - Blocked with an open Need (`task.need`, kept by `syncTaskNeed`, needs.ts:184-190): it waits on a person ("P1 or a
    bug above Now needs Om").
  - Blocked on another task (`dependsOn` not empty, lib/types.ts:87, lib/db.ts:44): any line sets `noted` ("Recorded
    #N: looking into it"), so without this a report waiting on a fix would be dropped.
  - Archived tasks.
  - Track-emoji tasks and tasks not from Discord.
- After the close:
  - A later Discord reply still becomes a comment and a lead message (issues.ts:149 has no status filter). No reopen,
    which the plan intro already cut: the session that holds Now reads the message and reopens by hand.
  - `discordReports` drops it (unanswered.ts:8).
  - The Recorded reply, when there is one, stays as it is, with its text and buttons (see the Summary for the cost).

### Facts
`status`, `archived`, `need`, `dependsOn` and `updatedAt` are written by the server: the `updatedAt` clock is the
server's own time in addComment and updateTask; `dependsOn` holds task ids the server resolved (tasks.ts:619, 734).
`source.kind`, `tracked` and `noted` are set by the server (to-task.ts:140, reply.ts). `now` is the server clock, or
the cron's `at` in an e2e database only (lib/cron-at.ts). The Discord line is a fixed server string with the ref.
`source.channelId` and `messageId` come from the task. `blockedReason` (model text) is not read.

### Outside assumptions
1. The alerts timer runs every 15 minutes on production. Docs only (hosting.md:14, HANDOVER.md:379). Verify read-only:
   `systemctl list-timers 'work-os*'` on the server. Its service is `Type=oneshot`
   (deploy/systemd/work-os-alerts.service), so the timer never starts a second run while one is going.
2. The bot may still reply under a post that is weeks old: discord_reply already relies on this, and the lead's read of
   a 21 Nov post on 16 Dec shows the bot still reads the channel. When Discord refuses, `postReply` returns null
   (recorded.ts:60-63): the task is closed, with no line, and the refusal is in the server log. When the post is gone,
   `postReply` sends `fail_if_not_exists: false` (recorded.ts:53), so the line goes to the channel as a plain message.
3. The route's 30 s `maxDuration` (route.ts:20) is not enforced on the self-hosted server (not checked). Each run closes
   at most 5 (about 5 s of Discord calls at the per-channel limit), inside 30 s and curl's `--max-time 60`
   (deploy/cron-alerts.sh:8).

### Steps
a. lib/discord/unanswered.ts (pure, no new import). Add `staleReports(list: ReportTask[], cutoff: Date): number[]`,
   which returns the refs where all hold:
   - `status === 'Blocked'`
   - `source.kind === 'discord' && source.tracked === 'issue' && source.noted`
   - `!need`
   - `!(dependsOn?.length)`
   - `updatedAt` is set and `new Date(updatedAt) < cutoff`
   Widen `ReportTask` with `updatedAt?: string | Date`, `need?: unknown` and `dependsOn?: string[]`. This is the one
   rule; the query in step c only narrows.
b. lib/discord/buttons.ts, beside `doneText` (line 27): `closedText(ref, baseUrl)`, reusing `taskUrl`:
   `Closed <#N link>: no news for 7 days. Post again if it still happens.` (`Closed #N: …` when baseUrl is empty). No
   third copy of the `#N` link label.
c. New lib/discord/stale.ts (server-only): `closeStaleReports(orgIds, { now = new Date(), baseUrl, limit = 5 })` returns
   `{ closed, errors }`. `cutoff = untouchedCutoff(now.getTime())` (lib/untouched.ts:7). A globalThis busy flag, as
   issues.ts:31-33: a run that finds it set returns `{ closed: 0, errors: [] }`; cleared in `finally`. `limit` counts
   all organizations together. Per org in `new Set(orgIds)`, until `limit`, each org in its own `try/catch` that pushes
   to `errors`:
   1. `orgWide(orgId).tasks.find({ 'source.tracked': 'issue', status: 'Blocked', archived: false, updatedAt: { $lt:
      cutoff } })`, oldest `updatedAt` first, the way issues.ts reads with orgWide.
   2. Apply `staleReports(docs, cutoff)`.
   3. For each ref, in the task owner's scope `{ userId: t.ownerId, orgId }` (as buttons.ts:60): re-read with `getTask`
      and skip unless `staleReports([fresh], cutoff)` still lists it. Then `updateTask(s, ref, { status: 'Dropped' },
      { kind: 'system' }, { note: 'Closed: no news on Discord for 7 days.' })`.
   4. Then the line: `postReply(source.channelId, source.messageId, closedText(ref, baseUrl))` (recorded.ts:47), with no
      components. Mentions are off. Its result is not checked: the close stands either way. No edit of the Recorded
      reply, and `source.replyId` is not read or written.
d. app/api/cron/alerts/route.ts:49-53. In the same `if (!dry)` block, after `spawnDueOccurrences`:
   `closeStaleReports(memberships.map(m => m.orgId), { now: at, baseUrl })` with the same `.catch` shape as the line
   above it, push its errors, and add `closed` to the JSON answer next to `copies` (line 72).
e. lib/discord/reply.ts: every posted line also sets `updatedAt: new Date()`. Three places: the `$set` at line 54 (with
   `replyId`), the `$set` at line 62 (with `noted`), and line 68, which becomes one unconditional
   `{ $set: { 'source.noted': true, updatedAt: new Date() } }`. A question asked on a report that was already Blocked
   then starts the 7 days from the question.
f. Texts and docs:
   - lib/mcp/docs.ts discord_reply text: one sentence: "A Blocked report with no change or comment for 7 days after
     your line is closed (Dropped) by Work OS, with one line on Discord." Then `npm run check:words`.
   - docs/HANDOVER.md section 6 "Bug channels" (line 329): one sentence on the close and its line.
   - docs/HANDOVER.md section 7, the alerts endpoint text: the run also closes stale reports; the answer's `closed`
     counts them.
   - docs/ops/hosting.md:14: the timer line mentions it.
   - One What's new entry in lib/whats-new.ts.
   - docs/OVERVIEW.md: no change (its bug channel line stays true).
   - The Orders' Discord section, written by the lead in Work OS, not code. The "Unclear" line becomes: "Unclear: ask
     one question with discord_reply and set the task Blocked. Blocked on anything but the reporter: link the task it
     waits on, or ask a Need. Work OS drops a Blocked report after 7 days with no change or comment and posts one line."

Unit tests, tests/discord-unanswered.test.mjs: `staleReports` cases with `cutoff = day(7)`. Listed: Blocked + noted +
`updatedAt` 8 days ago. Not listed: 6 days; `noted` unset; `need` set; `dependsOn` not empty; In Progress; tracked
`emoji`; not Discord; Dropped; no `updatedAt`.

Recommendation, closed = Dropped, not Done. Done would say it was fixed, and `settleDone` would edit the reply to
"Done #N" (tasks.ts:915). Dropped also matches the Orders' duplicate rule. Recommendation, post one line rather than
none. The reporter was asked a question on Discord; with reopen cut, "Post again if it still happens" is the only way
back that they are told about. Dropping the line would save one call and `closedText`, and cost exactly that.

Cut, and what each costs:
- Editing the Recorded reply: its buttons stay on a closed report (see the Summary).
- A separate daily schedule: none; the 15-minute run is precise enough and testable.
- Any new field (askedAt or closedAt): the 7 days count from the last change of any kind, not from the question. An
  unrelated edit (a rename, a priority) gives the reporter 7 more days. It never closes early.
- A rule that knows who the report waits on: the Orders carry it (the vendor entrance above).
- Reopen on reply, a lead message on close, a dry-run preview: the lead sees a late reply as a message and the close in
  the task's history.

### Replay (tests/e2e/discord-v4.mjs, a "bug channel build 5" block at the end of section 6, after line 767, so no other count moves)
0. The "Every post is an issue" switch is off by then (lines 357-361) and the browser is closed (366-367), so first:
   `rawDb.collection('projects').updateOne({ _id: PID }, { $set: { 'discordChannel.everyPost': true } })`
   (`projectOfChannel` reads it per event, issues.ts:40-41). Only step 2 needs it. No page is used.
1. Four tasks, all set Blocked through `rk` (update_task), then all back-dated with
   `rawDb.collection('tasks').updateMany({ _id: { $in: […] } }, { $set: { updatedAt: <a Date 8 days ago> } })`:
   - `keep.u`: noted, it has the Recorded reply (line 718-721).
   - Control A: p2's report `k6b` (line 743), never noted.
   - Control B: `plain` (line 753), not from Discord.
   - Control C: the report of `dw2` (line 333, `taskOf(dw2.id)`), given `'source.noted': true` by rawDb as line 332
     does, and an `ask` from `rk` tied to it. Check that its `need` is set before going on.
2. Relay a Discord reply on keep.u's post (`live(raw({ ref: keep.u.source.messageId, content: 'still broken on
   iOS' }))`). The relay answers 202 before the work (line 70 of the suite; the gateway works in `after()`), so
   `waitFor` the comment on keep.u, then `cron()`. keep.u stays Blocked: a Discord reply counts.
3. Back-date keep.u again, `rk` calls `discord_reply` on it, then `cron()`. Still Blocked: step e.
4. Back-date keep.u again; note `st.posts.length` and `st.edits.length`; then `cron()`. **Fails on dev:**
   - keep.u's status is `Dropped`.
   - Its last history row is by System with the note "Closed: no news on Discord for 7 days."
   - Exactly one new bot post under its post (`botPostsTo(keep.u.source.messageId)`), matching
     `/^Closed \[#\d+\]\(<[^>]*>\): no news for 7 days\. Post again if it still happens\.$/`, with no `components`.
   - No new `st.edits` entry for `keep.u.source.replyId`.
   - The answer has `closed === 1`.
5. Controls A, B and C are still Blocked (they were 8 days old at the run that closed keep.u).
6. `cron()` again: no new bot post under keep.u's post, and `closed === 0`.

### Seen on production
After the deploy, in the app, a closed report's history shows "System: Closed: no news on Discord for 7 days." and the
status Dropped; this is the main thing to look at. On Discord, a new bot reply under the post reads "Closed #N: no news
for 7 days. Post again if it still happens."; the Recorded reply above it is unchanged. On the server (Om, SSH,
read-only): `journalctl -u work-os-alerts --since "-1 day" | grep -o '"closed":[0-9]*'`; it shows nothing for a run
that answered 502 (`curl -fsS` prints no body then). Before merging: the lead's check, 16 Dec, `list_tasks {project:
Work OS, status: Blocked}` on production returns 0, so the first run closes none in Work OS.

### Not checked
- The Orders' exact "Unclear" text in Work OS (the lead writes the new line).
- Blocked reports in other projects with a bug channel: the first run may close up to 5 of them that are 7 days quiet.
- Whether maxDuration applies on the self-hosted server; any production timer log.
- Review 2, finding 9 (closing edits away the question): no longer applies, the Recorded reply is not edited.
- Review 1, finding 10 (buttons on a closed report): accepted as the cost of not editing; see the Summary.
- Whether `update_task` to Blocked asks `rk` for a reason, and the exact `ask` arguments for a Need tied to a task: the
  builder reads lib/mcp/server.ts for both when writing the Replay.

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

## Builds 4-5: plan review 3, final (16 Dec)

Plan review: build. Review-2 findings resolved or soundly set aside; v3's costs are true; no owned question answered
outside its owner (do not name a constant `STALE_MS`: it matches the liveness pattern in tests/owners.json). Build-time
findings, taken into the build:
1. (Medium) A Need answered after the 7 days does not move `updatedAt` (`answerNeed`, needs.ts:504-511; `syncTaskNeed`,
   needs.ts:184-190; `logChange` writes activity only, tasks.ts:382-400), so the next run would drop the report. Add
   `needClosedAt?` to `ReportTask` and `!(needClosedAt && new Date(needClosedAt) >= cutoff)` to `staleReports`; stale.ts
   loads the newest Need `closedAt` per task (`orgWide(orgId).needs`, `taskId $in`), also on the re-read. Entrance: a
   Need answered, withdrawn or closed restarts the 7 days. Unit case: Need closed 2 days ago → not listed. Replay step 7:
   answer Control C's Need, `cron()` → still Blocked.
2. (Medium) A Discord reply to a later bot line (a second discord_reply, or the Closed line) is dropped: `recordReply`
   matches only `messageId`, `replyId`, `seenIds` (issues.ts:153, :203). reply.ts:68 becomes `{ $set: { 'source.noted':
   true, updatedAt: new Date() }, $push: { 'source.seenIds': { $each: [id], $slice: -300 } } }`; step c.4 pushes the
   Closed line's id the same way. Replay step 3b: back-date keep.u, relay a reply to the line rk posted in step 3,
   `waitFor` the comment, `cron()` → still Blocked (fails on dev).
3. (Low) One failing task stops its org's other closes every run: `try/catch` per task too, push the error, continue.
4. (Low) A browser without the session cookie gets `{"error":"unauthorized"}` (proxy.ts:108-114), possibly the phone
   app's links. Seen on production: open a file link from the phone app as well.
5. (Lead, before merge) Count Blocked bug-channel reports in every project, not only Work OS.
