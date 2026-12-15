# Plan: production per project (live or not, its branch) — v6, in two parts

v6, 15 Dec 2026: review 5 applied (text fixes; the design is unchanged), each finding checked against the code first, then
one end-to-end read of the whole plan, which fixed five more things ("Review answers", review 5). v6 is checked against
`dev` at 041f71f: since e2ea9f5 only the WORK-STATE.md copy changed (`git log --oneline e2ea9f5..HEAD`), so v5's anchors
stand.

v5, 15 Dec 2026: rewritten from review 4 (verdict change, 12 findings and two side notes). Every finding was taken: 6 with
the header fix, 8 with one change. By finding 3 the build is split into **Part 1, server and app** and **Part 2,
sessions** (see "Review answers" at the end). v4 took review 3's 13 findings, v3 took review 2's 15, v2 took review 1's 16.
Om said yes to build on 15 Dec 2026. Design: lead and Om in chat, 14 Dec. v5 is checked against `dev` at e2ea9f5. Since
v4's base (56cba94) the session-title merge (4bee5ee) changed lib/mcp/server.ts, app/api/agent/event/route.ts,
lib/data/presence.ts, worker/hook-lib.mjs, worker/hook-user-prompt.mjs and worker/hook-session-start.mjs (`git diff --stat
56cba94 HEAD -- lib app worker tests scripts docs`). Every anchor this plan uses in those files was read again. Line numbers
are hints.

**How it is built.** Part 1 is built, reviewed, merged to `dev` and `master`, deployed, and its migration run. Part 2 then
starts from `dev` with Part 1 merged. Each part is safe to deploy alone (6.4.1, 6.5.1). Sections 1 to 5, and 6.1 to 6.3 (what
is left out, risks, decisions), are shared by both parts.

Om's rules that bind this plan:
- A project with no setting stays guarded exactly as today until the person answers.
- Existing projects keep today's setting, recorded as live.
- A session may turn live on from the person's words; only a person turns it off.
- Nothing may ever guard less than today without a person.

**The project identity rule (v5, review 4 finding 1).** Code that compares projects, keys them or looks one up uses the
project **id**. The name is used only in text a person or a model reads. Names change: `update_project` renames for any
actor. Two projects that one person sees can also share a name (section 1). Where a text gives a model a tool call that
takes a project, it passes the id, because every tool's `project` argument takes an id and an id wins over a name.

## 1. Case

This is new work, with no incident behind it. State Next line 17 (WORK-STATE.md:25, v446) records the work. The design, as
v1 read it (then Next line 13): "no default guard; each project states live or not and its prod branch; the start brief asks
when unset; sessions may turn it on from the person's words, only a person turns it off".

What dev does today (each point read in the code):

- **Every project's hook brief carries a production config, set or not.** `productionView` (lib/data/production.ts:46-48)
  answers the stored setting. When nothing is stored it answers the default: the project's code remotes, branches `main`
  and `master` (`DEFAULT_PRODUCTION_BRANCHES`, production.ts:22), and no CLI targets. `effectiveProduction` (:65-69) gives
  that config to the hook. It gives null only when the stored setting has `off: true`. The guard acts only where the session
  marker holds that config, and an attended session passes with a note (below). So "every project is guarded" means "every
  hook session's unattended production actions are refused".
- **Only hook callers get the config, and the marker keeps it by name.** The brief carries it only to hook callers
  (lib/mcp/server.ts:691, `a.hook`). The SessionStart hook keeps it in the session marker (worker/hook-session-start.mjs:27-30,
  `briefMarker`): a brief with `production: null` removes it, and a brief with no `production` key keeps the old one. The
  marker's `project` is the brief's project **name** (`r.project.name`, :30). The marker keeps no project id, although the
  brief carries one (`project: {id, name, url}`, server.ts:648).
- **A project's name is not its identity.**
  - `updateProject` renames a project for any actor (lib/data/projects.ts:459-465).
  - Names are unique only among the projects one person sees (`assertNameFree`, :153-159; `assertPlacementFree`,
    :549-560). A teammate who cannot see a private "Site" can make a shared "Site", and then the owner of the private one
    sees two.
  - A lookup by a name picks the narrowest (`findProjectDoc`, :128-133, "An id wins; then a name"; `narrowest`, :141-143).
  - Every MCP tool's `project` argument takes a name or an id (`requireProject`, :257; start_work through `getProject`,
    :264; `ask` and `save_state` through `resolveProject`, needs.ts:253 and states.ts:226, projects.ts:218-226).
- **The marker's project and the session's placement can differ.**
  - `start_work` over MCP on another project moves the session record (`placeSession` -> `touchIdentity(identity,
    {projectId})`, lib/session/placement.ts:44-55; called at lib/mcp/server.ts:1529). Only the SessionStart hook writes the
    marker's `project` and `production`.
  - Every hook route judges the token's placement (`authAgentToken`; the release route's `sessionProject =
    session.projectId`, app/api/agent/release/route.ts:38).
  - So a session started in A's folder and moved to B with `start_work` is guarded on A's config (the marker), while the
    release route answers for B. Today an answered release Need on B lets a push to A's main through. A release Need asked
    on A never opens it, though the refusal text names the marker's project (worker/hook-release.mjs:324-325).
  - After a compaction or resume in the same folder the start keeps B (`keepsPlacement`, app/api/agent/start/route.ts), and
    the marker then takes B's name and production.
- **A placed `start_work` keeps the hook's brief fields.** When `start_work` moves a hook session to another project, its
  arguments take `hook: hook ?? prev?.hook` and `viaHook: false` (server.ts:1519, :1527). The brief the model gets therefore
  carries `production` for the new project whether or not the call had the hook header, but the marker is not written from
  it. `viaHook` is true only for the hook's own start: the start route (app/api/agent/start/route.ts:268), or the key path's
  own `start_work` with the hook header when it does not move the session (server.ts:1527).
- **Without a code remote, only CLI commands are guarded.** A project with no code remote is still guarded for `vercel`
  and `netlify` production commands, because `prodAction` checks `PROD_CLI` without looking at remotes
  (worker/hook-release.mjs:304). `supabase` commands are guarded only when the project has targets (`p.targets.length || tool
  !== 'supabase'`, same line). So git pushes and `gh release` are guarded on the project's remotes, vercel and netlify
  production commands on every project, and supabase only where targets are set.
- **How the hook judges a push.** `productionBlock` (worker/hook-pre-tool.mjs:367-391) makes the call.
  - Attended (`attended`, :346-352) means a prompt the person typed in this main session in the last 30 minutes, not a
    subagent and not dispatched. Such a push passes with a note: the agent needs their yes in chat and must record it as a
    Decision (`attendedNote`, :353-356, which names `save_state {project: "<marker name>"}`).
  - Otherwise the hook sets `run.prod` (:380) and asks `POST /api/agent/release`. It refuses unless a release Need to the
    owner is answered and its window is open (`releaseGrant`, production.ts:157-166).
  - `run.prod` is cleared only on `allowed: true` (:385). While it is set, `timeoutAnswer` (:432) refuses with "could not
    confirm".
  - No token, a slow or failing server, or the hook's own timeout all refuse.
- **The release route.** `checkRelease` (production.ts:135-148) writes the feed row "Production push (main) under Need #41"
  before it answers `allowed: true` (:140-144). The release body is strict (route.ts:30). Of the headers, the route reads
  only the bearer token and `x-work-os-hook` (:33, :56). `releaseDeny`'s text names the marker's project by name, in `ask
  {project: "<name>"}` (hook-release.mjs:324-326). With two visible "Site" projects that call goes to the narrowest one,
  which need not be the marker's.
- **Who can change the setting.**
  - Only the app changes it: `setProductionAction` (app/actions.ts:152-155), a server action that takes a signed-in cookie
    only (lib/caller.ts:14). `update_project` and `apply_changes` do not take it (tests/e2e/flow-h8.mjs:70-72 checks this).
  - `setProduction` (production.ts:105-117) has no owner test. Any member who can open the project through `scoped(s)` can
    set it, including "No production here", and it accepts any lists (`cleanProduction`, :72-92).
- **What the page says.**
  - Above the row it says "Agents need your yes (a release Need) to push or release here.", and the sheet says "... waits
    for your yes on a release Need" (app/(app)/projects/[id]/production-setting.tsx:30, :66). Both show for every viewer and
    every state, though the release Need goes to the owner (production.ts:162).
  - Its second line says "Set by you" for any stored setting (:36), whoever set it.
- **Session record ids.** The session record's id is `idOf` of its first token's hash (lib/agent-sessions.ts:42, :109). A
  later token for the same record has its own hash (:110). The answer field `holdsNowFor` echoes the record id
  (`requestContext().sid`, server.ts:783, :460). Comparing it with the SHA-256 of the kept token (hook-post-tool.mjs:49-54)
  therefore holds only while the first token is kept. The same check also compares `ans.project === m.project` by name.
- **The prompt event answer.** Since 4bee5ee it carries `name` (the name Work OS holds for the session; route.ts:129-135).
  The prompt hook reads it in `heldTitleFor` (hook-user-prompt.mjs).
- H8 is merge e546ca9 (`git log -1 e546ca9`), with review fixes in 1219be0.

## 2. Questions touched

| Row in docs/ARCHITECTURE.md | Owner today | This work |
|---|---|---|
| Which session does this call belong to? | `resolveCallerSession` (lib/session/resolve.ts); `authAgentToken` for hook routes | Uses the owner (Part 2). `mark_live` reads the session from `requestContext().identity`, which the MCP wrapper binds from `resolveCallerSession` (server.ts:840). The event route takes the token's session (`authAgentToken`). Both are the `agentIdentities` record id (`verifyAgentToken`, lib/agent-sessions.ts:224-225; resolve.ts:85). The post-tool hook compares an answer's `productionFor` with the marker's `wos` (the record id the start answered), never with a hash of the kept token. |
| Which project is it on? | `placementOf` (lib/session/placement.ts:11) | Uses the owner. `mark_live` takes no `project` argument: its project is `placementOf(s, identity)` of the bound session record. The person's-words record carries the token's placement (`authAgentToken` answers `session.projectId` from `placementOf`, lib/agent-auth.ts:59). The hook's marker keeps the project of the last hook start, which `start_work` on another project does not change (section 1). So **every production answer carries its project's id**: the release answer's `projectId` (Part 1), the prompt event's `productionProjectId` (Part 1) and the `mark_live` answer's `projectId` (Part 2). The Part 2 hook acts on an answer only when that id equals the marker's `projectId`. It sends that id to the release route in a header, and the route refuses an answer about another project before it reads any grant. The hook never decides the project. It only refuses to apply an answer about another one. Part 2's new code never compares names; the name comparisons other hooks already make are listed in 6.1. |
| Where does a stored fact come from? | `factsOf` and the hook headers | Changes the owner's row (Part 2). A new hook fact, "the person typed these words in this session", is stored only by the hook through its session token, never from a tool argument. The row gets one sentence. |
| What does a start say? | `startWorkBrief` (server.ts), reshaped by `formatBrief` (worker/hook-session-start.mjs) | Uses the owner. New brief fields: `live` (Part 1) and `productionAsk` (Part 2). `formatBrief` prints the ask. Whether to ask is answered by `productionForBrief` (production.ts), not by server.ts. The words are made once, in lib/mcp/docs.ts. |
| Is it alive? / What does it own? / Did the text reach it? | | Not touched. `attended()` stays the hook's own. |
| Is this a production action on this project, and is the project live? | Not in the table today. Server half: `productionView` / `effectiveProduction` (lib/data/production.ts). Hook half: `prodAction` (worker/hook-release.mjs). | New question (Part 1). It needs Om's yes (ARCHITECTURE.md:32, "a new question needs your person's yes"). The lead has asked Om. Part 1 adds the row and its `tests/owners.json` entry only if he says yes, recorded as a Decision before the merge. Otherwise Part 1 merges without them. See below. |

**The one owner of "is this push a production push for this project".** It stays one answer in two halves that never
overlap:
- The server decides what production is for the project, whether it is live, and whether a start should ask
  (`effectiveProduction`, `liveOf`, `productionForBrief`).
- The hook decides whether one command hits that config (`prodAction`).

Nothing else answers either half, and this work adds no third answer:
- The release route's "not live" answer calls `effectiveProduction`.
- The event route's refresh and the brief call `productionForBrief`.
- Every line the page, the sheet's form and the feed show is made in lib/production-view.ts (`productionLines`,
  `productionForm`).
- The ask's words are made in lib/mcp/docs.ts from plain facts that `productionForBrief` answers.
- app/ and server.ts never test `.live` themselves.

Recommended, if Om says yes: add the row to docs/ARCHITECTURE.md and guard it in `tests/owners.json`.
- Question `production`; owners `lib/data/production.ts`, `lib/production-view.ts`, `worker/hook-release.mjs`; scan `lib`,
  `app` and `worker` (worker/test is skipped, tests/owners-check.mjs:135).
- Patterns: a read of `production.off` or `.off ===` on a production view, `DEFAULT_PRODUCTION_BRANCHES`, a test of `.live`
  against `'yes'`, `'no'` or `'unset'`, and a literal `main`/`master` pair.
- One known copy stays in the baseline: `RELEASE_CMD` (worker/hook-stop.mjs:198) matches a push to `master|main` by name for
  the turn-end save reminder. It answers "did this turn ship something, so save State", not the guard, and is left as it is
  (6.1).
- The Part 2 hook's `answer.live === false` test in `productionBlock` reads a boolean of the release answer, not a project's
  `live` value, and does not match the pattern.

## 3. Entrances

| Entrance | Part | Covered? |
|---|---|---|
| SessionStart hook, worker path: `POST /api/agent/start` with the device key, brief built by `startWorkBrief` with `hook` and `viaHook: true` | 1, 2 | Covered. Part 1: the brief gets `live`. Part 2: the brief gets `productionAsk` when `productionForBrief` says ask (unset, and the session record has no `dispatched`, `parent` or `slot`), with the reach sentence, because `a.viaHook` is true. The marker keeps `production` and `project` as today and, in Part 2, `projectId` beside them. |
| SessionStart hook, key path (WORK_OS_KEY, cloud repos via `hooks repo`): `start_work` over MCP with the hook header | 1, 2 | Covered for the brief (same `a.hook`; `viaHook` true when it does not move the session, server.ts:1527). `mark_live` from such a session is refused by rule 6 ("did not see these words ... or they set it in the app"), because there is no session token and so no person's-words record. Left out as a way to mark live: there is no token to prove the words. |
| Compaction, resume, refile (`refile` in hook-user-prompt.mjs) | 2 | Covered. Each is a start, and the marker takes the new `production`, `project` and `projectId` and keeps `typed`. A start that keeps another placement (`keepsPlacement`) gives the marker that project, as today (9). |
| `start_work` over MCP on another project by a hook session (moves the placement, not the marker) | 1, 2 | Covered. The placed start keeps `hook` (server.ts:1519), so the JSON brief the model gets has `production` and `live` for the new project. In Part 2 it also gets the ask **without** the reach sentence (`viaHook` false): that session's hook guards the marker's config, not the new project's. From then on the token's placement and the marker's project differ. The Part 2 hook sends its marker's `projectId` to the release route, which answers `elsewhere`. The prompt refresh and the post-tool update apply only answers whose project id is the marker's. `mark_live` marks the placement and says its name and id. |
| `start_work` over MCP without the hook header, on a session with no hook record (claude.ai chat, Claude Code with no hook) | — | Left out: no `production` and no ask, as today. There is no guard there to set. |
| A project renamed while a session runs (`update_project` by an agent or a person; the app) | 2 | Covered. The hook compares ids, so a rename changes nothing in the guard. The prompt refresh writes the new name into the marker's `project` (used only in texts). |
| Two projects with the same name, one in the marker and one placed by `start_work` | 2 | Covered. The ids differ, so the route answers `elsewhere` and the hook refuses and changes nothing in the marker. |
| A dispatched run's start; a builder or slot session's start | 2 | Covered. There is no `productionAsk` (the session record has `dispatched`, `parent` or `slot`). `mark_live` refuses a dispatched run anyway (rule 1), and a builder gets no typed prompt, so no record. |
| UserPromptSubmit hook, event `prompt` | 1, 2 | Covered. Part 1: the event answer carries `production`, `productionProject` and `productionProjectId`. Part 2: the hook records the person's typed prompt locally and applies the answer's `production` only when `productionProjectId` is the marker's `projectId`. A running session therefore follows a change to its marker's project made in the app or by `mark_live` in another session. |
| PreToolUse, Bash and PowerShell (`productionBlock`) | 1, 2 | Covered. Part 1: the route's answers carry `project`, `projectId` and, for a not-live project, `live: false` (old hooks refuse it). Part 2: the hook reads the marker, which now refreshes on each prompt and after the session's own `mark_live`. It sends `x-work-os-project` and acts on `elsewhere`, `live` and `projectId` (6.5.4). A marker with no `projectId` (written before the worker update) is read as today. |
| PreToolUse, `mcp__<work-os>__mark_live` | 2 | Covered. `mark_live` joins `WORK_OS_TOOLS` (worker/hook-work-os-tools.mjs:7), which builds the PreToolUse matcher (worker/hook-lib.mjs:42) and `workOsToolOf`. The hook posts the person's-words record when the quote is in a prompt the person typed. |
| PostToolUse, `mcp__<work-os>__mark_live` | 2 | Covered. It is added to the post-tool matcher (hook-lib.mjs:44). On a successful answer for this session (`productionFor` equals the marker's `wos`) and the marker's project (`projectId` equals the marker's), the hook adds the answer's lists to the marker's, so the new branch is guarded at once. |
| `POST /api/agent/release` | 1, 2 | Covered. Part 1: every 200 answer carries `project` and `projectId`. A project marked not live with no open grant answers `{allowed: false, live: false, project, projectId, open?, owner}` (`open` as today) and writes no feed row; the grant is checked first. Part 2: with an `x-work-os-project` header that is not the token's placement, the route answers `{allowed: false, elsewhere: true, project, projectId}` before the grant check and the feed row. |
| `POST /api/agent/event` with `said` | 2 | Covered: it is never a free event and is charged to the hourly budget. |
| `mark_live` callers: a Claude Code session with the worker's new hook (OAuth or `wos_` key), a subagent, a dispatched run, a claude.ai chat, a session with no session id (`noKey`), a session with an old hook | 2 | Covered. Only the first can pass, and only with the hook's record. An old hook's `WORK_OS_TOOLS` lacks `mark_live`, so `sessionInput` injects no id (hook-pre-tool.mjs, `workOsToolOf`). The call is `noKey` and is refused with `NO_SESSION_ID` (server.ts:119, :844), which says the hook may be old and to start a new session. The server decides from facts: the record on the session (written only through the session token), the session's `dispatched` mark and the placement. It never tests the key type. |
| `update_project`, `apply_changes`, `add_project`, `import_state` | 1 | Covered. They take no `live` (the schemas stay strict), and a test proves nothing is stored. |
| `updateProject` code changes (projects.ts:470-479): `productionKeptOnCodeChange` and the follow-the-code refresh | 1 | Covered. An agent's change that would drop a remote still saves the remotes as they are (now also when the stored setting has `remotesFromCode`). Otherwise, while `remotesFromCode` stays, the stored remotes are refreshed to the new code list, so a rollback reads a current list. `live` is not touched. |
| App: project page, Info > Code > Production (`setProductionAction`) | 1 | Covered. The person chooses Live (branches, repositories, targets) or Not live; this is the only way to Not live. Owner and member rules are in 6.4.2, the sheet's choices come from `productionForm`, and a sheet opened before a change is refused. |
| App: creating a project | 1 | Covered by doing nothing. A new project has no `live`, so it is unset, guarded as today, and (Part 2) asked. The migration leaves it alone (`--before`). |
| The hook's own timeout (`timeoutAnswer`) | 2 | Unchanged. The not-live pass clears `run.prod` before it returns, so a timeout after the pass cannot refuse. |
| Discord, mail, phone Needs | — | Not entrances: none of them writes production. |
| The migration, its rollback and the roll-forward | 1 | Covered: each step, and each window between code and data, is checked in 6.4.3 and 6.2 risk 9. |
| A session's start prompt that Om typed at Start (launcher rule 3), and "Open in Claude Code" (`buildTerminalPrompt`, lib/data/dispatcher.ts:609-615, server text) | 2 | These count as typed if Claude Code fires UserPromptSubmit for them, which is not checked (9). Never-looser (rule 7) bounds the harm of server text counted as typed to more guard. |
| An old browser tab whose old JavaScript calls `setProductionAction` with the old shape | 1 | Covered: the strict schema refuses it (`{remotes, branches, targets}` with no `live`, `off`, or `null`), and nothing is stored (replay c15). |

## 4. Facts

| Value | Part | Stored where | Comes from |
|---|---|---|---|
| `live: 'yes' \| 'no'` (absent = unset) | 1 | `projects` | `'no'`: only the app action by the project's owner (6.3 q1, build assumption), or the migration from a stored `off`. `'yes'`: the app action (by the owner, or by a member on an unset or not-live project), or the migration from today's setting; in Part 2 also `mark_live`, after the server matched the hook's record of the person's words. |
| `production: {remotes, branches, targets, remotesFromCode?}` | 1, 2 | `projects` (exists; `remotesFromCode` new) | App: what the person saved, with `remotesFromCode: true` when the saved remotes equal the code remotes and either nothing was stored or the stored setting had the flag. `mark_live` (Part 2): rule 7. Branch names are stored as given. `updateProject`: the remotes refreshed to the code list while the flag stays. Migration: not written (left exactly as stored; absent stays absent). Never written with `off`. |
| `production.off` | 1 | `projects` (exists) | Legacy. Read as `live: 'no'` while a document has no `live`. The migration and every later write set `live` and drop `off`; the rollback writes it back. |
| `productionBy` | 1 | `projects` (exists) | The person's user id: the app caller, or the session's person (`s.userId`). Not written by the migration. |
| `productionVia: 'app' \| 'chat' \| 'migration'` | 1 | `projects` (new) | The code path that wrote it, decided by the server (`'chat'` only from Part 2). |
| `productionAt` | 1 | `projects` (new) | The server clock. The sheet sends back the value it showed (stale check). |
| `productionQuote` | 1 (field), 2 (written) | `projects` (new, at most 120 characters) | `normQuote(quote)` of the `mark_live` argument. It is stored only after the server found its hash equal to the hash the hook computed from the person's typed prompt. It is shown only in the sheet, to the project's members (the tool description says so). |
| `said: {hash, at, projectId}` | 2 | `agentIdentities` (new; one at a time, newest wins; used once; 10 minutes) | The hook: the sha256 of the normalised quote, computed on the PC only when the quote is inside a prompt the person typed in this main session in the last 30 minutes. It is sent with the session token. `projectId` is the token's placement and `at` is the server clock. |
| marker `projectId` | 2 | the session marker on the PC | The brief's `project.id` (server.ts:648), written by `briefMarker` beside `project` and always taken together with it: when the brief has an id, both come from the brief; when it has none, both are kept from the old marker. The prompt refresh never changes it. |
| marker `typed: [{at, text}]` | 2 | the session marker | UserPromptSubmit `input.prompt`, only when `typedByPerson` (hook-user-prompt.mjs:37) says the person typed it and it is not the wake prompt. The last 3 are kept, each cut to 2,000 characters, and dropped after 30 minutes. Never sent. |
| marker `production` after `mark_live` | 2 | the session marker | The union, list by list (remotes, branches, targets), of the marker's `production` and the `mark_live` answer's `production` (the server's config). The post-tool hook applies it only when all of these hold: the call went to the Work OS server, it came from the main session (no `agent_id`), the answer's `projectId` is the marker's `projectId`, and its `productionFor` is the marker's `wos`. This path only adds, never null. |
| marker `production` and `project` after a prompt | 2 | the session marker | The prompt event answer's `production` (via `productionPatch`) and `productionProject` (the name, for texts), applied only when its `productionProjectId` equals the marker's `projectId`. |
| brief `live` (`'yes'`, `'no'`, `'unset'`) | 1 | brief only | `productionForBrief(s, projectId)`: `liveOf(p)`. |
| brief `productionAsk` | 2 | brief only | `productionForBrief(s, projectId, row)` answers `ask` (unset, and the session record `row` has no `dispatched`, `parent` or `slot`), `project` (the name), `owner` (first name), `mine` (`p.ownerId === s.userId`) and `summary` (`productionSummary` of the brief's config), all from one read. `productionAskText` in lib/mcp/docs.ts words it from those facts, the project's url, and `reach: a.viaHook === true`. |
| event answer `production`, `productionProject`, `productionProjectId` | 1 | answer only | `productionForBrief` on the token's placement: its `production`, `project` (name) and `projectId`. All are left out when the session has no project or the project is not found. |
| release answer `project`, `projectId`, `live: false` | 1 | answer only | `project` and `projectId` are the name and id of the token's placement, on every 200 answer. `live: false` comes with `allowed: false` when `effectiveProduction` is null for the project and no grant is open, beside `open` as today when a release Need waits. |
| release request header `x-work-os-project`; answer `elsewhere: true` | 2 | header and answer only | The header is the marker's `projectId`, sent by the hook (never typed by a model). The route accepts it only when it matches `/^[A-Za-z0-9_-]{1,100}$/` and ignores it otherwise. `elsewhere: true` is answered when the header is not the token's placement. A forged marker can already remove the guard today (the marker is the person's own file); `projectId` adds no new bypass. |
| `mark_live` answer `project`, `projectId`, `production`, `productionFor` | 2 | answer only | The placement's name and id, the stored config, and `requestContext().sid` (the record id). |
| page, sheet and feed lines | 1 | answer / `activity` | Made in lib/production-view.ts from the view (`live`, `via`, `by` first name, `byMe`, `at`, lists, `owner` first name, `mine`, `code`) by `productionLines` and `productionForm`. Feed rows (`type: 'production'`): "Production: live on main or master (said in chat)", "Production: not live", "Production now: ...", with the actor. The quote never goes in the feed. |

What the checks prove (Part 2): the quote is matched to the hook's hash, the branch to the quote, and the project to the
session's placement. The hook's record proves that a model that does not cheat saw these words in a prompt the person
typed. It does not stop a model that reads the session token or writes the marker on purpose: `shellDeny` and `pathDeny`
block reads of the hooks session folder only for dispatched runs (hook-pre-tool.mjs:289-305), the same weakness the
attended rule (`promptAt`) has today. That is why a session may only add guard (rule 7): the worst a forged record does is
guard more. Nor does it prove the person meant the placement's project when the session moved with `start_work`. The
`mark_live` answer names the project it marked, and the harm is bounded the same way (more guard on that project).

## 5. Outside assumptions

1. **PreToolUse runs for MCP tools, and the tool waits for the hook.** Verified: `ordersDeny` refuses
   `mcp__...__write_note`, and `sessionInput` rewrites MCP inputs in production today (hook-pre-tool.mjs:163-184, :202).
   `productionBlock` awaits the server before a command may run (:384), which works only because the tool waits for the
   hook's answer.
2. **The PreToolUse and PostToolUse matchers name the Work OS tools one by one.** Verified: hook-lib.mjs:42 builds the
   pre-tool matcher from `WORK_OS_TOOLS`, and the post-tool matcher is a literal list (hook-lib.mjs:44).
   worker/test/hook-work-os-tools.test.mjs:41 checks that `WORK_OS_TOOLS` equals `TOOLS` in lib/mcp/docs.ts. A PC gets the
   new matchers when its hooks are refreshed: `hooksVersion` hashes the hook files (worker/hooks-install.mjs:42-46), and
   `isStale` (:165) compares it with the installed copy.
3. **PostToolUse gives the MCP tool's answer in `input.tool_response` and the subagent in `input.agent_id`.** Verified:
   `postTool` reads both for save_state and log_progress today (worker/hook-post-tool.mjs:33-54, `answerOf`).
4. **UserPromptSubmit gives the prompt text in `input.prompt`.** Verified: `typedByPerson` reads it
   (hook-user-prompt.mjs:37), and worker/test/hook-h8.test.mjs:572 tests it.
5. **Automated prompts are told apart only by a list of wrappers** (`AUTOMATED_PROMPT`, hook-user-prompt.mjs:36). Claude
   Code's hook input has no source field (the file's comment, checked 19 Nov). This is verified as the design of record: an
   unknown wrapper counts as typed. This plan inherits that risk (6.2 risk 5), bounded by never-looser.
6. **Time limits.** The pre-tool hook has 5 s (`TIMEOUT_MS`, hook-lib.mjs:338), and its `said` post uses at most 1.5 s. The
   post-tool hook has 20 s (hook-lib.mjs:44) and makes no network call for `mark_live`. Verified in code.
7. **Old hooks ignore unknown brief and answer fields.** Verified:
   - `formatBrief` prints named fields only (hook-session-start.mjs:176).
   - `userPrompt` uses only `deliver` (`deliverOut`) and, since 4bee5ee, `name` (`heldTitleFor`) from the event answer
     (hook-user-prompt.mjs:59-86).
   - The old `productionBlock` reads only `allowed`, `open` and `owner` of the release answer (hook-pre-tool.mjs:385-386,
     hook-release.mjs:318-326), so a not-live answer with `allowed: false` is refused there.
8. **`npm run test:unit` loads lib .ts files with Node's type stripping, which does not resolve imports without an
   extension.** Verified by running `node --experimental-strip-types -e "import('./lib/data/code-locations.ts')"`, which
   fails with `ERR_MODULE_NOT_FOUND ... lib\data\errors` (code-locations.ts:10-11 imports `./errors` and
   `./machine-match`). The same import of lib/production-view.ts loads, and lib/mcp/docs.ts has no imports at all
   (tests/words-check.mjs:9 imports it that way). Node v22.20.0; package.json:13.
9. **A worker change reaches PCs only through a release Om signs on his Windows PC** (DPAPI key; docs/ops/launcher.md:30-35).
   Verified in the doc. Workers update within 6 hours. A downloaded worker takes only the bundle that the server it talks
   to serves, built from that release's own worker files, and never a lower release (worker/bundle/build.mjs:29-31,
   lib/worker-bundle.ts:29-40, launcher.md:34-35); verified in the code and the doc. A worker run from the repo needs `git
   pull` and a worker restart (it refreshes stale hooks at start).
10. **A code rollback is `sudo work-os-deploy --rollback`, at once, and the nightly 03:00 timer deploys whatever master's
    build is.** Verified in docs/ops/hosting.md:462 and :559-567. So a rollback that leaves master as it is comes back at
    03:00 (6.4.3 handles it).
11. **A Remote Control prompt from the phone fires UserPromptSubmit like a typed one.** Not verified; the comment at
    hook-user-prompt.mjs:33 says so. This needs no probe: if it does not fire, `mark_live` is refused and the person uses the
    app.
12. **ES modules in a cycle see an export only after its module has finished loading.** Verified in the code's own shape:
    hook-lib.mjs:9 imports `WORK_OS_TOOLS` and reads it while loading (:42), and worker/test/hook-work-os-tools.test.mjs:18
    loads hook-work-os-tools.mjs first. So hook-work-os-tools.mjs must never import hook-lib.mjs (6.5.4). On the server,
    production.ts -> agent-sessions.ts -> presence.ts -> projects.ts -> production.ts is a cycle (agent-sessions.ts:9,
    presence.ts:8, projects.ts:21). production.ts already reaches `./tasks` with `await import` inside a function (:115), and
    `markLive` does the same (6.5.2).
13. **A request header the server does not read is ignored, and proxy.ts passes the release path untouched.** Verified:
    the release route reads only `authorization` and `x-work-os-hook` (route.ts:33, :56), and its header comment says
    proxy.ts lets the exact path through untouched (:22). An old server therefore ignores `x-work-os-project`.
14. **A 4xx from the event route is not "server down" for the hook.** Verified: `postEvent` marks the server down only for
    no answer or a 5xx (hook-lib.mjs, the `down` line after the retries). A new hook's `said` sent to a server without Part 2
    is refused 400 by the strict body and silences nothing.

No assumption the plan builds on is unverified.

## 6. Steps

6.1 to 6.3 hold for both parts. Part 1 is 6.4 and Part 2 is 6.5; each lists its files, steps, test and assertion changes,
docs and What's new entry. Their replays are in 7.1 and 7.2, and what to look at on production is in 8.1 and 8.2.

Rules 1 to 7 are `markLive`'s server rules (6.5.3).

### 6.1 Left out, on purpose (both parts)

- `RELEASE_CMD` (hook-stop.mjs:198) and `SAVE_WITH_ACTION` keep matching `main`/`master` by name. They remind a session to
  save State after shipping; they do not guard.
- A Need asking "is it live?" when the person is away. The row in the app shows "Not set yet", and the guard stays as
  today.
- `mark_live` from cloud sessions (they have no session token).
- A session narrowing a guard, in any state. Only the owner does it, in the app.
- A Live save whose remotes differ from the code list (by the owner, or by a member who adds a remote) stores the list as
  written, as today's app does. It does not follow later code changes, and the sheet shows the list. Only a save whose
  remotes equal the code list follows the code (`remotesFromCode`).
- A member widening a live project's lists is refused, like any member's save on a live project. That is stricter than
  needed (the owner does it). Om may loosen it later; it never guards less.
- The race between an agent's `update_project` (`productionKeptOnCodeChange`, written inside `updateProject`'s one update
  from its own read) and a concurrent `mark_live` or app save: the kept setting can overwrite the other write. Today's code
  has the same race with the app save, and the kept setting is today's guard (the remotes before the drop, the branches as
  read), so it is never looser than today. `mark_live` and the app save themselves carry the read in their filters (6.4.2,
  rule 7), so they never overwrite a kept setting.
- Making the marker follow `start_work` onto another project, or making the release route judge the marker's project.
  The folder and the placement are separate facts by design (Option A, Decision 22 Nov; placement.ts:19-23). This plan
  only makes every production answer carry its project id, and makes the route and the hook refuse to act on another
  project's answer. A compaction in the same folder after such a move gives the marker the placement's project
  (`keepsPlacement`), as today (9).
- The Lanes check in hook-post-tool.mjs:49-54 has the same two weaknesses this plan fixes for production: it compares
  `holdsNowFor` with a hash of the kept token (review 3 finding 6), and `ans.project` with `m.project` by name. It is not
  this plan's (9). After Part 2 the marker's `project` at least follows a rename through the prompt refresh.
- Other hooks already compare projects by name and stay as they are: worker/hook-copy.mjs:60, worker/hook-post-tool.mjs:15
  and :51 (the Lanes check above), and worker/hook-pre-tool.mjs:56. Part 2's prompt refresh writes the new name into
  `marker.project`, which likely helps them on a rename.

### 6.2 Risks and what the reviewer checks (both parts; the part is named)

1. **A session turns production off by another road** (1, 2). Check: no MCP schema, `apply_changes` op or route takes
   `live`, `off` or a production list; `mark_live` cannot write `'no'`; `setProductionAction` is the only `'no'` writer.
   Grep for `live:` and `production:` writes outside production.ts and the migration.
2. **A session or a member guards less** (1, 2).
   - A session can only add guard. On an unset project `mark_live` adds the named branch to today's branches, keeps today's
     targets, and keeps the remotes following the code. From not live, any list is more guard than none. On a live
     project it is refused.
   - A member's Live save on an unset project must keep every entry of today's guard. Not live, and every save on a live
     project, are the owner's.
   - Check rule 7's lists, the member check in `setProduction`, and replays c9 and c10.
3. **A forged record** (2). The hook's record proves that a model that does not cheat saw the words. A model that reads
   the session token or writes the marker can forge it (the hooks session folder is blocked only for dispatched runs,
   hook-pre-tool.mjs:289-305), as it can forge `promptAt` for the attended rule today. Never-looser bounds the harm to more
   guard. A forged marker can already remove the guard today (the marker is the person's own file); `projectId` adds no
   new bypass.
4. **A quote the person typed, read the wrong way** (2), such as "it is not live on main" or "finish it on dev today". The
   server cannot read meaning, and there are no word detectors. Risk 2 bounds it: the worst outcome is a project marked
   live with one more branch guarded, and the stored quote shows in the sheet.
5. **An automated prompt counted as typed** (2). The `AUTOMATED_PROMPT` list is the only filter. A new wrapper, or server
   text such as `buildTerminalPrompt` (dispatcher.ts:609-615) if Claude Code fires UserPromptSubmit for it, would let its
   text be quoted. Risk 2 bounds it. Check the list against the wrappers seen today.
6. **The record is replayed** (2). It is used once, lasts 10 minutes, is bound to the session record and the token's
   placement, and is written only through the session token. Check that `takeSaid` is one atomic update and runs after
   every other rule (a wrong branch does not spend it).
7. **Normalisation differs between hook and server** (2). One module, worker/said.mjs, is imported by both, and a unit
   test hashes the same samples on both sides.
8. **Stale marker** (2).
   - A session started before a change keeps its old `production` until its next prompt (the refresh, for the marker's own
     project id only) or its next start.
   - The session that calls `mark_live` gets the new lists added at once, through the post-tool hook.
   - Not live is safe for a new hook: the release route answers not live for the marker's project, and the hook passes
     and clears `run.prod`. An old hook refuses until its next start (more guard).
   - A branch that another session or the person adds is guarded from the next prompt.
   - Check: the prompt refresh (only with a matching `productionProjectId`); the post-tool write (own session by `wos`, own
     project by `projectId`, Work OS server only, union only); that a null clears the marker on the prompt path; that a
     missing project leaves it; and that a marker with no `projectId` changes nothing.
9. **The migration, rollback or roll-forward changes a guard** (1).
   - The migration writes no list, skips projects made after the deploy, and its two updates are disjoint (`off` true /
     not true).
   - Between the deploy and the run, and between the rollback script and the old deploy, the code on the box reads the
     data as the other side does (6.4.3). The second `--rollback`, run after the old build is up, turns what the new app
     wrote in that window into the old fields.
   - The one gap is the old code's freeze of follow-the-code remotes during a rollback. It is counted and shown to Om
     before he says yes.
   - Check: the dry run's counts; for every seeded project the brief's `production` before and after the run are equal; a
     code remote added after the run still joins the guard; a person's change after the run survives `--rollback` in the
     old code's fields; after the rollback every brief's `production` equals the one before it; a roll-forward gives each
     project its rolled-back state (flow-live d).
10. **Who may turn it off or narrow it** (1). Today it is any member who can open the project (production.ts:105-111, no
    owner test). Check that the owner rule is in `setProduction`, in `productionForm`, in the member's screen and in a
    test.
11. **The worker never sees `mark_live`** (2). If `WORK_OS_TOOLS` misses it, no record is posted, and every real call is
    refused while flow-live (which posts the record itself) still passes. Check hook-work-os-tools.test.mjs and hook-live.
12. **The gate** (1, 2). The new unit file matches the existing `tests/*.test.mjs` glob, so package.json should not
    change. If a part touches any file in `.githooks/gate-files`, the reviewer reads `git diff dev... -- package.json .npmrc
    tsconfig.json tsconfig.check.json .githooks scripts/check-links.mjs 'tests/*-check.mjs' node_modules`. Neither part
    extends tests/words-check.mjs: the ask's words are in lib/mcp/docs.ts, which it already scans.
13. **Privacy** (2). Typed prompts sit in the marker on the PC (the transcript already holds them), and only a hash leaves
    it. The stored quote (at most 120 characters) is shown in the sheet to the project's members, as the tool description
    says. Check that nothing logs `typed` or the quote outside `productionQuote`.
14. **Races** (1, 2). `mark_live` and the app save write only when `live` and `production` are as they read them.
    `refreshCodeRemotes` writes only while the flag is stored. The sheet's save is refused when its `seenAt` or `seenCode`
    is not current. Check the filters and replays c12 and c16.
15. **Old code reading new data** (1). Every document the new code writes reads in the old code as at least the guard the
    person or session chose. `live: 'no'` from the app keeps its lists without `off`, so the old code guards it. Written
    lists never carry `off`. `remotesFromCode` is ignored (the stored remotes are current up to the rollback). Check that no
    write builds `production` by spreading a stored one that may hold `off`.
16. **The marker's project is not the session's placement** (1, 2), after `start_work` on another project (section 1). A
    production answer about one project must never change the guard of the other.
    - Every production answer carries its project id: `projectId` on the release answer and on `mark_live`'s, and
      `productionProjectId` on the prompt answer.
    - The hook sends its marker's id. The route answers `elsewhere` for another project before the grant and the feed row,
      so a grant on the other project neither opens this push nor writes a false "Production push" row.
    - The hook also refuses any answer whose `projectId` is not its marker's (an older Part 1 server that ignores the
      header).
    - `mark_live` marks the placement and says its name and id. The said record carries the placement too, so the two
      always agree with each other.
    - Check `productionBlock`'s cases (elsewhere from the route; another `projectId` with no `elsewhere`; not live on this
      project; a marker with no `projectId`; an answer with no `projectId`). Also check the route's elsewhere answer with an
      open grant (no feed row), the prompt hook's id test, the post-tool `projectId` and `wos` tests, and replays b, c14 and
      the hook-live cases.
17. **A project name used where an id is needed** (2; review 4 finding 1, the second time the identity was wrong).
    - Check: no code this plan adds compares, keys or looks up a project by name. Existing name comparisons, out of scope
      (6.1): worker/hook-copy.mjs:60, worker/hook-post-tool.mjs:15 and :51 (the Lanes check, `ans.project ===
      m.project`), and worker/hook-pre-tool.mjs:56. Part 2's prompt refresh writes the new name into `marker.project`,
      which likely helps them on a rename.
    - The marker's `project`, the answers' `project` and `productionProject`, and the ask's and refusals' names appear only
      in text.
    - Every tool call a hook text gives a model passes the marker's id: `ask {project}` in `releaseDeny`, `save_state
      {project}` in the attended note, and `start_work {project}` in the elsewhere text.
    - Grep the part's diff for `.project ===`, `.project !==` and `project ==`.
18. **A Part 2 worker meets a server without Part 2** (2). On a server with Part 1 only:
    - The hook's `said` is refused 400 (5.14), and `mark_live` is an unknown tool.
    - The header is ignored. The hook still refuses an answer about another project by its `projectId`, but the route has
      already written the grant's feed row.
    - A downloaded worker gets the Part 2 hooks only with the deploy that carries the Part 2 server (6.5.5, 5.9). So only
      Om's repo-run worker meets a Part 1 server, from its first restart after the dev merge until the deploy, and every
      updated worker does after a rollback of Part 2 alone (no worker takes a lower release). Accepted: the guard is
      unchanged, and a grant on another project may write its feed row.

### 6.3 Decisions this plan needs from Om

The build goes ahead on the recommended answers (lead, 15 Dec). Each stays open for Om to change.

1. Who may set Not live, or narrow production, in the app? Today: any member, anything. Recommended (build assumption):
   - Only the project's owner may set Not live or narrow it (the release Need already goes to the owner).
   - Any member may mark an unset project Live without dropping anything from today's guard, and a not-live project Live
     with any lists.
   - Any save on a live project is the owner's.
   - In Part 2, a member's session may also turn a not-live project back on from the member's words (more guard). Only the
     owner turns it off again.
2. The migration records every project that existed before the deploy, including archived, trashed and no-remote ones.
   Recommended (build assumption): yes, every one. It changes no guard (your rule: existing projects keep today's setting,
   recorded as live). Projects made after the deploy stay unset and are asked (Part 2).
3. When a session marks a project live, may it ever guard less than today? Recommended (build assumption): never looser.
   On an unset project the named branch is added to today's branches and nothing is dropped. Only a person narrows, in the
   app.
4. The new owned question in docs/ARCHITECTURE.md (section 2). The lead asked Om on 15 Dec. On yes, record it as a
   Decision before the Part 1 merge, and Part 1 adds the row and the `tests/owners.json` entry. On no, or with no answer by
   the merge, Part 1 merges without them, and the plan otherwise holds unchanged. The sentences each part adds to
   existing rows (6.4.7, 6.5.7) clarify those rows and need no yes (ARCHITECTURE.md:32 asks one only for a new question).

### 6.4 Part 1, server and app

#### 6.4.1 Files, and why it is safe to deploy alone

22 files, or 23 with the owned-question guard (6.3 q4):
- lib: lib/db.ts, lib/production-view.ts, lib/data/production.ts, lib/data/projects.ts, lib/mcp/server.ts,
  lib/mcp/docs.ts, lib/whats-new.ts.
- app: app/actions.ts, app/(app)/projects/[id]/production-setting.tsx, app/api/agent/event/route.ts,
  app/api/agent/release/route.ts (its header comment only).
- New: scripts/migrate-production-live.mjs, tests/production-live.test.mjs, tests/e2e/flow-live.mjs.
- Tests: tests/e2e/run.sh, tests/e2e/flow-h8.mjs, tests/e2e/leak-audit.mjs.
- Docs: docs/HANDOVER.md, docs/OVERVIEW.md, docs/flows/agent-system.md, docs/ops/hosting.md, and docs/ARCHITECTURE.md for
  one sentence in the existing "which project" row (a clarification of an existing row, so no yes is needed).
- Only with Om's yes: the new row in docs/ARCHITECTURE.md and its tests/owners.json entry.

No worker file changes, and there is no worker change to release. The build still follows docs/ops/hosting.md "Building on
a PC" with its signing step, like every build: an unsigned build would serve the unsigned bundle, because the committed
worker/bundle/signature.json (43102b0, 20 Nov) fits older worker files (lib/worker-bundle.ts:29-40), and every downloaded
worker would then report "not signed" on the Computers list.

**Safe alone.** With today's hooks, this server guards exactly as today:
- The brief's `production` is the same for unset and live projects (`effectiveProduction` unchanged for them), and null
  for not live (today's `off`). The migration records every existing project with the config it already had.
- The release answer only gains fields that old hooks do not read (5.7). The grant is checked first, as today. The
  not-live answer is `allowed: false`, which an old hook refuses. A session started before the owner turned production off
  was refused today too, and it gets `production: null` at its next start, as today.
- The prompt answer's new fields are ignored (5.7). The brief's `live` field is printed by nothing.
- No text names a tool that does not exist yet: there is no `productionAsk` and no `mark_live` in TOOLS, and the `ask`
  tool's new sentence names only release Needs.

The app changes on its own: the owner rule, the Live / Not live sheet, and the stale check.

#### 6.4.2 Data (lib/db.ts, lib/production-view.ts, lib/data/production.ts, lib/data/projects.ts)

- **`ProjectDoc`** (lib/db.ts:148-157): add `live?: 'yes' | 'no'`, `productionVia?`, `productionAt?: Date`,
  `productionQuote?: string`, and `remotesFromCode?: true` inside `production`; mark `production.off` as legacy.
- **lib/production-view.ts** stays pure, with no value imports, so the page and the unit tests can load it (5.8). It gains:
  - `liveOf(p): 'yes' | 'no' | 'unset'`: `p.live` if set, else `'no'` when `production.off`, else `'unset'`.
  - `productionLines(view): { summary, detail, rule, sheet }`, the page and sheet lines. `rule` is the line above the row
    and `sheet` is the sheet's first paragraph:
    - live or unset: "Agents need <owner>'s yes (a release Need) to push or release here" ("your yes" when `view.mine`),
      and in the sheet "A push, tag or release to these, or a production command, waits for <owner>'s yes on a release
      Need. Everything else is untouched.";
    - not live: "Agents push and release here without asking", and in the sheet "Choose Live to guard a branch.".
  - `productionForm(view): { choice: 'yes' | 'no', offAllowed, listsLocked, saveAllowed }`:
    - `choice` is `'no'` only when the project is not live; unset and live start on Live.
    - `offAllowed` is `view.mine`.
    - For the owner, `listsLocked` is false and `saveAllowed` is true.
    - For a member: on a live project `listsLocked` is true and `saveAllowed` false; on an unset or not-live project
      `listsLocked` is false and `saveAllowed` true.
  - `productionSummary` stays, and `productionLines` uses it. Its `v.off` test (production-view.ts:9) becomes
    `v.live === 'no'`, because `off` leaves `ProductionView` (below); without that the type check fails. The file writes
    no branch names. It holds page and sheet
    lines only: no agent-facing text, because tests/words-check.mjs:14-21 does not scan it.
- **`codeRemotes` and `productionView`** stay in production.ts. `productionView` takes its remotes from `codeRemotes(p)`
  when nothing is stored or the stored setting has `remotesFromCode`, else from the stored setting.
- **`ProductionView`** gains `live`, `via`, `at`, `quote`, `by` (the setter's first name), `byMe` (the viewer is the setter: `productionBy === s.userId`), `owner` (the owner's first name),
  `mine` (the viewer is the owner) and `code` (the code remotes the view was made from), resolved in `getProduction` with
  `memberNames`. `off` and `isDefault` go: the page reads `productionLines` and `productionForm` instead. `getProduction`
  (:95) and `productionForBrief` (:120) widen their projections to `name`, `ownerId`, `live`, `productionVia`,
  `productionAt`, `productionQuote` and `productionBy`.
- **`effectiveProduction`**: null when `liveOf(p) === 'no'`. Otherwise it returns the view's config: the stored one, or
  the default while nothing is stored, for unset and live alike (Om's rule that a project with no setting stays as today).
- **`productionKeptOnCodeChange`** (:56-62): also when `cur.production?.remotesFromCode`, save the remotes as they are now
  (drop `remotesFromCode`, keep the stored branches and targets) when the agent's change would drop a remote.
- **New `refreshCodeRemotes(c, projectId, nextCode)`** in production.ts. `updateProject` (projects.ts:470-479) calls it
  after its main update, when the code changed and nothing was kept. It runs one separate `updateOne({_id,
  'production.remotesFromCode': true}, {$set: {'production.remotes': codeRemotes({code: nextCode})}})`.
  - Its own filter means it never touches a setting that a person saved meanwhile without the flag.
  - It runs for any actor: the flag means "follow the code", and the guard already reads the code list (`productionView`).
    The stored list matters only to old code after a rollback.
- **`productionForBrief(s, projectId)`** returns `{ production, live, project, projectId }` from one read, or null when the
  project is not found; a caller then leaves its fields out, so a marker is never cleared by a missing project. `project`
  is `p.name` (text only), and `projectId` is `p._id` (the one compared). Part 2 adds the `row` argument and `ask`,
  `owner`, `mine` and `summary` (6.5.2).
- **`ProductionInputSchema` / `cleanProduction`** take either `{ live: 'yes', remotes, branches, targets, seenAt, seenCode }`
  or `{ live: 'no', seenAt, seenCode }`. `seenAt` is the view's `at` as an ISO string or null; `seenCode` is the view's
  `code`. `off`, `null` and the old `{remotes, branches, targets}` are no longer accepted, and `cleanProduction` never
  returns `off`.
- **`setProduction(s, projectId, input)`** reads the project once, then:
  - **Stale sheet.** When `seenAt` is not the stored `productionAt` (both absent counts as equal), or `seenCode` is not
    `codeRemotes(p)`, it refuses: "Production changed just now; open it again." Nothing is stored.
  - **Who may** (6.3 q1, build assumption). The owner (`p.ownerId === s.userId`) may save anything. For a member who may
    open the project through `scoped(s)` and is not the owner:
    - `{live: 'no'}` is refused: "Only <owner> can mark it not live."
    - On a live project any save is refused: "Only <owner> changes production here."
    - On an unset project, Live is accepted only when the lists keep every branch, remote and target of
      `effectiveProduction(p)`. Otherwise: "Only <owner> can remove <x> from production."
    - On a not-live project, Live is accepted with any lists.
  - **Writes** `live`, `production`, `productionBy`, `productionVia: 'app'` and `productionAt`, unsets `productionQuote`,
    and adds one feed row. `production` is:
    - for `'no'`: the stored lists kept as they are, with `off` unset, so Live later shows the old lists;
    - for `'yes'`: the cleaned lists, plus `remotesFromCode: true` when the saved remotes equal `codeRemotes(cur)` and
      either nothing was stored or the stored setting had the flag.
  - **The update's filter carries what was read**: `{_id, live: <as read, or {$exists: false}>, production: <as read, or
    {$exists: false}>}`. When nothing matched it refuses: "Production changed just now; open it again." So the member check
    and the flag are judged on the document that is written, and a write in between, by a session or an agent, is never
    overwritten.
- **`checkRelease`** (:135-148) reads the grant first (`releaseGrant`), then the project (with `live`, `code`, `production`, `ownerId`, `name`). Every 200
  answer adds `project: p.name, projectId: p._id`. The grant check comes next: an open grant answers `allowed: true` with
  its feed row, as today. Then, when `effectiveProduction(p)` is null, it answers `{ allowed: false, live: false, project,
  projectId, ...(open), owner }`, keeping `open` as today (`...(g && 'open' in g ? {open: g.open} : {})`, production.ts:147;
  an old hook then still says "waits for release Need #N"), and writes no feed row. Its return type and the route's
  header comment say so.
  - Why `allowed: false` and not `true`: the answer is about the token's placement, which may not be the marker's project
    (section 1). Only the hook can tell, by its marker's id (Part 2). An old hook reads `allowed: false` and refuses (more
    guard).
  - Why the grant comes first: an old hook's session can still pass through an answered release Need, as today.

Who writes what (the `mark_live` column is Part 2):

| State | Session (`mark_live`) | Owner in the app | Member (not owner) in the app | Migration |
|---|---|---|---|---|
| unset to live | yes, with the hook's record; adds the named branch to today's branches, never removes one | yes, any lists | yes, only lists that keep every branch, remote and target of today's guard | yes (every project made before the deploy and not off; lists untouched) |
| not live to live | yes, with the hook's record; `[branch]` | yes | yes, any lists | no |
| any save on a live project (lists, or not live) | no | yes | no (no Save shown) | no |
| unset to not live | no | yes | no | yes (a stored `off`) |
| anything to unset | no | no ("Use the default" goes) | no | rollback only |

#### 6.4.3 Migration (scripts/migrate-production-live.mjs, new)

It has the same shape as scripts/migrate-state-lists.mjs (`--db <db> [--org <id>]`, :5-7), and makes plain MongoDB
updates with no lib import (the rules are two filters).

- **Dry run**: `--db <db> [--org <id>] [--before <ISO time>]`. It prints counts per state, never names. With `--before` it
  also prints the count of projects with no `live` made at or after that time (to be left unset). Without `--before` it
  says that count is not known. It always prints the count of projects with no `createdAt` (left unset too: guarded as
  today, and asked) and the count with `remotesFromCode` (for the rollback, below).
- **`--apply --before <ISO time>`**. `--apply` refuses to run without `--before`. The time is that of the deploy that
  brought the new code (from `journalctl -u work-os-update`, or the output of a deploy by hand). A time a little before the
  deploy is safe: projects made in between stay unset, guarded as today, and are asked.
  - Every update's filter carries `{live: {$exists: false}, createdAt: {$lt: before}}`. So a document a person or session
    already set, or a project made after the deploy, is never touched, and a second `--apply` changes nothing.
  - `production.off` true (the filter adds `'production.off': true`): set `live: 'no'`, unset `production.off`, and set
    `productionVia: 'migration'` and `productionAt`.
  - Anything else (the filter adds `'production.off': {$ne: true}`, so the order of the two updates does not matter): set
    `live: 'yes'`, `productionVia: 'migration'` and `productionAt`. `production` is left exactly as stored: absent stays
    absent, so the default keeps following the project's code list through `effectiveProduction`.
- It records every project made before the deploy: archived and trashed ones too, with or without a code remote (Om's rule:
  existing projects keep today's setting, recorded as live; 6.3 q2). No guard changes, because the hook's config is the
  same before and after.

**Order: deploy first, then run.** If the run came first, the old app's "No production here" would write `off` on a
document that already says `live: 'yes'`, and the new code reads `live` first. Between the deploy and the run, the new code
reads documents with no `live` through `liveOf` (`off` means not live, else unset with today's config): the same guard. Run
it the same morning, so that later (in Part 2) the ask does not show for long on old projects.

**`--rollback`**, only with Om's yes (it is a person's act), and **before** the previous build is deployed again:

1. On every document with `live: 'no'`, set `production.off: true`. Where nothing is stored, write `production: {remotes:
   [], branches: [], targets: [], off: true}`.
2. Then, on every document, unset `live`, `productionVia`, `productionAt` and `productionQuote`. `production` keeps its
   written-out lists and `remotesFromCode` (the old code ignores the flag, and the new code follows it again after a
   roll-forward). `productionBy` stays, because the old page reads it. The old code's fields are then the only truth.
3. At once: `sudo work-os-deploy --rollback`, and revert the merge on master. Otherwise the 03:00 timer deploys the new code
   again (5.10). If it does, the new code reads the rolled-back data the same way through `liveOf`, and the roll-forward
   step below applies.
4. As soon as the old build passes its health check, run `--rollback` again. It changes only the documents the new code
   wrote in between: in the 2 to 3 minutes between steps 2 and 3 the new app can still write `live: 'no'` without `off`
   (which the old code would read as guarded with the stored lists), or `live: 'yes'` (which the old code ignores).

Why the script runs before the old deploy and not after:
- Run after, it would undo a person's choice. A person who chose "Use the default" in the old app (unsetting `production`)
  on a document still marked `live: 'no'` would have it turned off again by step 1, without knowing.
- Run before, the only window is the new code on rolled-back data, and the new code reads that data exactly as the old code
  will (`liveOf` from `off`, and the stored lists). A person's write in that window sets `live` again, which the old code
  ignores. A `'no'` keeps its lists without `off`, so the old code guards it (more guard, never less), and step 4 turns it
  into `off`.

The dry run's `remotesFromCode` count is shown to Om before he says yes. Under the old code those projects' remotes stay as
stored (refreshed up to the rollback by `refreshCodeRemotes`), and a code remote added during the rollback does not join
the guard until the roll-forward. That is the old code's own rule for every stored setting.

**Roll-forward**: revert the revert on master (a plain merge of dev does not bring a reverted merge back), deploy, then run
`--apply --before <time of that deploy>`. This re-derives `live` from what the old code left: `off` gives `'no'`, and
anything else gives `'yes'` with the lists as stored. Projects that were made while the new code first ran, and never
answered, are then recorded as kept from before: same guard, and they are no longer asked.

If Part 2 is rolled back alone, the migration is not touched. Part 2 stores only `live: 'yes'`, lists and
`productionQuote` through `mark_live`, which Part 1's code reads as any app save.

#### 6.4.4 App UI (app/(app)/projects/[id]/production-setting.tsx, app/actions.ts)

- **The row** stays where it is (Info > Code, page.tsx:306), with the same card, icon and one `Change` button, like Nudges
  and Context warning beside it. The component tests nothing about `live` itself:
  - The line above the row (today :30), the summary, the second line and the sheet's first paragraph (today :66) all come
    from `productionLines(view)`.
  - The sheet's Select value, its disabled states and Save come from `productionForm(view)` (both in
    lib/production-view.ts).
- **Lines per state** (summary / second line; and the line above the row):
  - unset: `productionSummary(view)` (today's line, for example "main or master on acme/x") / "Not set yet, guarded as
    before until you say". Above: "Agents need <owner>'s yes (a release Need) to push or release here" ("your" for the
    owner).
  - live: `productionSummary(view)` / "Live, set by you" when the viewer set it (`byMe`; today's "Set by you",
    production-setting.tsx:36), else "Live, set by <first name>" (app); "Live, kept from before (recorded <date>)"
    (migration); or "Live, said in chat by you, <date>" / "Live, said in chat by <first name>, <date>" (chat; the quote
    only in the sheet). Above: as for unset.
  - not live: "Not live" / "Agents push without asking". Above: "Agents push and release here without asking".
- **A stale sheet.** The refusal ("Production changed just now; open it again.") shows as a toast, closes the sheet and refreshes
  the page. The day in "recorded <date>" is made on the server in the viewer's timezone (`atDay` in the view).
- **The sheet.**
  - A `Select` (components/ui/select, as the Context warning row uses) at the top offers "Live" and "Not live", starting on
    `productionForm(view).choice`.
  - The three lists show only for Live, prefilled with the view's lists.
  - There is one Save, shown only when `saveAllowed`.
  - "Use the default" and the "No production here" checkbox go.
  - With a `chat` setting, the sheet shows the stored quote.
  - The sheet sends `seenAt` and `seenCode` (the view's `at` and `code`) with every save.
  - After a save the component takes the view the action returns, as today (`onSaved(r.data)`), so the next save sends
    the new `at`.
  - The reworked row and sheet keep `data-part="production"`, `data-production-row`, `data-production-summary`,
    `data-production-change`, `data-production-sheet` and `data-production-save` (tests/e2e/flow-nudges.mjs:179 and
    flow-h8 section f select by them). `data-production-off` and `data-production-default` go with their controls, and
    the Select gets `data-production-live`.
- **A member who is not the owner.**
  - "Not live" shows in the Select disabled (`offAllowed` false), with the line "Only <owner> can mark it not live" under
    it.
  - On a live project the lists are read-only (`listsLocked`), with "Only <owner> changes these" and no Save.
  - On an unset project the member may add to the lists and save Live. A save that drops a prefilled entry shows the
    server's refusal: "Only <owner> can remove <x> from production."
  - On a not-live project the member saves Live with any lists.
- **`setProductionAction`** keeps its name and stays the only writer from the app (cookie only, lib/caller.ts:14). Its input
  type follows `ProductionInputSchema`. The "changed just now" refusal shows in the sheet and reloads the view.
- **Look at it by eye** at 390 px and 1280 px, light and dark, next to Nudges and Context warning, in each of the three
  states and as a member, and say in the report what was looked at. `tests/ui-baseline.json` may only go down.

#### 6.4.5 Brief and routes (lib/mcp/server.ts, app/api/agent/event/route.ts, app/api/agent/release/route.ts, lib/mcp/docs.ts)

- **`startWorkBrief`** (server.ts:691). In the `a.hook` spread, set `production` and `live` from `productionForBrief(s,
  project._id)`; when it answers null, set `production: null` as today. There is no ask in Part 1.
- **Event route**: in `answer` (route.ts:129-135), beside `name`, for a `prompt` event of a session with a project (`out.state`
  not null), add `production`, `productionProject` and `productionProjectId` from `productionForBrief(s,
  session.projectId)`. All three are left out when it answers null. Update the route's header comment (:42-56) for these
  three fields.
- **Release route**: no code change. `checkRelease` names the project and answers the not-live case (6.4.2). Update its
  header comment (:16-21, the answers it lists) for `project`, `projectId` and `{allowed: false, live: false, ...}`.
- **The `ask` tool's release words, at both places they are written** (checked by `npm run check:words`, which scans
  lib/mcp):
  - lib/mcp/docs.ts:479, the `ask` description: "release: true for a push, tag or release to production or a production
    command (kind approve, …)" becomes "release: true for a push, tag or release to the production of a project that is
    live or not set yet, or a production command (kind approve, …)";
  - lib/mcp/server.ts:2385, the `release` field's describe: "true for a push, tag or release to production or a
    production command: kind approve, …" becomes "true for a push, tag or release to the production of a project that is
    live or not set yet, or a production command: kind approve, …".

#### 6.4.6 Tests and assertion changes (replays in 7.1)

- **New tests/e2e/flow-live.mjs** (the Part 1 cases of 7.1), registered in tests/e2e/run.sh as
  `flow-live|flow-live.mjs|none|plain`, beside flow-h8 (:67).
- **flow-live c5 covers the flow-h8 section b `live` case** (a project marked not live answers the release route with `live: false`).
- **New tests/production-live.test.mjs** (runs in `npm run test:unit`). It covers `liveOf`; `productionLines` for each
  state, `via`, `mine` and `byMe`; and `productionForm` for the owner and a member in each state. It imports only
  lib/production-view.ts (5.8). `effectiveProduction`, `productionKeptOnCodeChange` and `refreshCodeRemotes` are tested in
  flow-live.
- **tests/e2e/flow-h8.mjs**:
  - :100 compares the release answer's keys with `'allowed,open,owner'`, under the label "no ids, no project". It becomes
    `'allowed,open,owner,project,projectId'`, with the label "the project is the token's own, which its brief already
    names with its id".
  - Section f (:187-251):
    - :214 (`/Default/`) takes the unset second line, "Not set yet, guarded as before until you say".
    - :230 (the stored setting) adds `remotesFromCode: true` and `live === 'yes'`.
    - :231 (`/Set by you/`) takes `/Live, set by you/`: the owner who saved it is the viewer.
    - :236-243 (`data-production-off`, the off checks) move to the Select (`data-production-live`): "Not live" stores
      `live: 'no'` with the lists kept and no `off`, the summary reads "Not live" (it was "none", :241), and the brief's
      `production` is null.
    - :244-248 ("Use the default") goes. The check becomes "the sheet has no `data-production-default`".
  - At the end of each light pass, reset H8 One through `rawDb` (`$unset` `live`, `production`, `productionBy`,
    `productionVia`, `productionAt` and `productionQuote`), in place of the "Use the default" step. Without the reset the
    variants loop (:192-193: phone light, phone dark, desk light, desk dark) leaves the project Not live, so :214 fails on
    every later pass, and the desk light sheet (:224 fills Branches) would start on Not live.
  - Keep b (:70-72), extended to `live`.
- **tests/e2e/leak-audit.mjs**: the `setProductionAction` entry (:1510) passes `{live: 'no', seenAt, seenCode}` instead of
  `null`, which the new schema refuses. The prototype-key probe changes the same way.
  - The control call (A on A's own project) must pass the stale check. It reads the project's current `productionAt` and
    code remotes through `rawDb` (imported at :26) just before the call, so its argument builder becomes an async `call`,
    like the file's route entries (:1784).
  - The probes by T and X still aim at A's project and must be refused with nothing stored.
- worker/test/hook-h8.test.mjs and every worker test stay as they are and must pass (Part 1 changes no worker file).

#### 6.4.7 Docs and What's new (Part 1, in the same commits)

- **docs/HANDOVER.md section 3**:
  - The "Production blocks" paragraph (:446): live / not live / unset; who may write what (owner and member; the table in
    6.4.2); the sheet and its stale check; `remotesFromCode`; the release answer's `project` and `projectId`; the not-live
    answer (the grant first; `open` kept; no feed row; old hooks refuse it).
  - The event-route text (:210, :451): the prompt answer's `production`, `productionProject` and `productionProjectId`.
  - The Words list (near "release Need", :128): add **live**.
- **docs/flows/agent-system.md section 10**: a line "Changed (15 Dec, Om 14-15 Dec, part 1): each project is live, not live
  or unset; ..." under "Built (H8, 19 Nov)" (:170).
- **docs/OVERVIEW.md item 6** (Needs, :34): "A push to production needs a release Need" becomes "A push to a live project's
  production, or one not set yet, needs a release Need".
- **docs/ops/hosting.md**: a runbook section for `scripts/migrate-production-live.mjs`, modelled on the state-lists section.
  - Backup, deploy, note the deploy time, dry run with `--before`, `--apply --before <deploy time>`, and a dry run that says
    0 (it prints the newer projects and those with no `createdAt`, left unset).
  - Rollback only with Om's yes: the script **before** `sudo work-os-deploy --rollback` and a revert of master (6.4.3, with
    why). Then step 4: "As soon as the old build passes its health check, run --rollback again; it changes only documents
    the new code wrote in between."
  - Roll-forward: "revert the revert on master (a plain merge of dev does not bring a reverted merge back), deploy, then
    --apply --before <time of that deploy>".
- **docs/ARCHITECTURE.md**: in the "which project" row one sentence, "The release and prompt answers carry the project's
  id (`projectId`, `productionProjectId`)." It clarifies an existing row, so it needs no yes (ARCHITECTURE.md:32 asks a
  yes only for a new question). Only with Om's yes (6.3 q4): the new row and its `tests/owners.json` entry.
- **lib/whats-new.ts**: one entry, id `production-live`, title "Say whether each project is live", `date` the day it
  merges (filled at merge; the type says "the day it went live"). Line, one sentence as the type asks (whats-new.ts:17):
  "Each project now says whether it is live and which branch is production; projects you had keep their guard, and only
  a project's owner can mark it not live." Where: "Project › Info › Code › Production" (the neighbours write `›`); href
  `/projects`.
- `npm run check:links` and `npm run check:words` pass.

### 6.5 Part 2, sessions (starts from dev with Part 1 merged)

#### 6.5.1 Files, and why it is safe to deploy alone

29 files:
- worker: new worker/said.mjs; worker/hooks-install.mjs, worker/hook-work-os-tools.mjs, worker/hook-lib.mjs,
  worker/hook-session-start.mjs, worker/hook-user-prompt.mjs, worker/hook-pre-tool.mjs, worker/hook-post-tool.mjs,
  worker/hook-release.mjs.
- lib: lib/db.ts, lib/agent-sessions.ts, lib/data/presence.ts, lib/data/production.ts, lib/mcp/server.ts,
  lib/mcp/docs.ts, lib/whats-new.ts.
- app: app/api/agent/event/route.ts, app/api/agent/release/route.ts.
- Tests: new worker/test/hook-live.test.mjs; worker/test/hooks-install.test.mjs, worker/test/hook-h8.test.mjs,
  tests/production-live.test.mjs, tests/e2e/flow-live.mjs, tests/e2e/leak-audit.mjs.
- Docs: docs/HANDOVER.md, docs/OVERVIEW.md, docs/flows/agent-system.md, docs/ops/launcher.md, docs/ARCHITECTURE.md (two
  sentences in existing rows: clarifications, no new question, so no yes is needed).

There is a worker release (6.5.5).

**Safe alone** (on top of Part 1):
- **Old hooks with this server.** An old hook sends no header and no `said`, and prints no `## Production` section. Its
  release answers are Part 1's, so it guards as under Part 1.
  - A placed `start_work` shows the ask in its JSON brief, so its model may call `mark_live`. The call then carries no
    session id and is refused with `NO_SESSION_ID` (server.ts:119), which says the hook may be old.
  - Nothing is stored without the new hook's record, so no old hook can make anything guard less.
- **A new hook with a Part 1 server** (after a rollback of Part 2 alone, or Om's repo-run worker between the dev merge and
  the deploy; 6.2 risk 18).
  - `said` is refused 400 without marking the server down (5.14), and `mark_live` is an unknown tool.
  - The header is ignored. The hook still refuses an answer whose `projectId` is not its marker's, and passes a not-live
    answer only for its own project.
  - Every hook step that is new in Part 2 acts only when an answer carries the id fields. Part 1 sends them, and an older
    server sends none, which the hook reads as today.
- No Part 1 data changes meaning: `mark_live` writes the same fields the app writes.

#### 6.5.2 Server (lib/db.ts, lib/agent-sessions.ts, lib/data/presence.ts, lib/data/production.ts, the two routes)

- **lib/db.ts**: `AgentIdentityDoc` gets `said?: { hash: string; at: Date; projectId: string }`.
- **lib/agent-sessions.ts** (the session record's owner):
  - `recordSaid(s, sid, hash, projectId)` sets `said: {hash, at: now, projectId}` on the record (newest wins).
  - `takeSaid(s, sid, hash, projectId)` is one `findOneAndUpdate`. It matches `said.hash`, `said.projectId` and `said.at`
    within 10 minutes, and unsets `said`.
  - Both reach `agentIdentities` as the file's other writers do: `collections()` with a `// scope-ok: session records:
    found by the verified session's own id` comment on the line (tests/scope-check.mjs:3, :33; lib/agent-sessions.ts:117),
    and a filter on `_id: sid`, `ownerId: s.userId` and `orgId: s.orgId`.
- **lib/data/presence.ts `isFreeEvent`** (:359): an event that carries `said` is never free. Add `ev.said` to its list,
  like `copy`.
- **app/api/agent/event/route.ts**: add `said: z.string().regex(/^[0-9a-f]{64}$/).optional()`. It is accepted only with a
  `tool` event, and only for a session with a project that is not `refused`. It is stored after `reserveAgent` (:121),
  through `recordSaid` with `session.projectId`. Update the header comment for `said`.
- **`productionForBrief(s, projectId, row?)`** adds four fields, from the same one read:
  - `ask`: true only when `liveOf(p) === 'unset'` and `row` (the session record `registerPresence` just wrote) has no
    `dispatched`, `parent` or `slot`;
  - `owner`: the owner's first name;
  - `mine`: `p.ownerId === s.userId`;
  - `summary`: `productionSummary` of the effective view.

  The event route passes no row and ignores these four.
- **`checkRelease(s, projectId, what, name, actor, opts?: { markerProject?: string })`**. When `opts.markerProject` is given
  and is not `p._id`, it answers `{ allowed: false, elsewhere: true, project: p.name, projectId: p._id }` right after the
  project read: before the grant check, before the not-live answer, and with no feed row. A grant on the placement
  therefore never writes "Production push ... under Need #N" for a push that the hook then refuses.
- **app/api/agent/release/route.ts**: read `x-work-os-project`. When it matches `/^[A-Za-z0-9_-]{1,100}$/`, pass it as
  `markerProject`; otherwise ignore it. The body stays strict and unchanged. The header comment lists the header and the
  elsewhere answer.
- **New `markLive(s, { branch, quote }, { identity, sid, dispatched, actor })`** in production.ts, the server half of
  6.5.3. It reaches `takeSaid` (lib/agent-sessions.ts) and `placementOf` (lib/session/placement.ts) with `await import(...)`
  inside the function, like the file's `./tasks` (:115). A top-level import would close the cycle production ->
  agent-sessions -> presence -> projects -> production (5.12). It returns a refusal code with its facts, never words
  (6.5.3).

#### 6.5.3 Start brief and `mark_live` (lib/mcp/server.ts, lib/mcp/docs.ts, worker/said.mjs)

- **`startWorkBrief`** (server.ts:691): call `productionForBrief(s, project._id, row)`. When its `ask` is true, add
  `productionAsk: productionAskText({ project, summary, hasRemote: production.remotes.length > 0, owner, mine, url:
  <project url>, reach: a.viaHook === true })`. `reach` is a fact the server already holds (section 1): true only for the
  hook's own start. On a placed start (server.ts:1519, :1527) that session's hook guards the marker's config, not this
  project's, so a sentence about this project's guard would be false.
- **`productionAskText` in lib/mcp/docs.ts**, worded once from plain facts. docs.ts has no imports, so words-check's
  strip-types import keeps working (tests/words-check.mjs:9), and `npm run check:words` scans it. `summary` comes in as a
  string from `productionSummary`, the one maker of that phrase: it is branch and repository names, not Words. The text:
  - First: "Production is not set for <project>."
  - Only when `reach`: "Until your person says, <reach> need your person's yes in chat or <owner>'s answer to a release
    Need, as before." When `mine`, the end reads "or their answer to a release Need, as before". `<reach>` is "a push to
    <summary> and production commands such as `vercel --prod`" with a remote, or "production commands such as `vercel
    --prod`" without one.
  - Always: "Ask them once: is this project live, and which branch is production? Ask them to answer in a sentence that
    names the branch, for example 'it is live on main'. If they say it is live, call mark_live {branch, quote} while this
    session is on <project>, with their sentence as quote, exactly as they wrote it (at most 120 characters of their
    words)."
  - Last: for the owner's session, "If it is not live, only they can say so, in the app: <url>?tab=info#code."; for anyone
    else, "If it is not live, only <owner> can mark it so, in the app: <url>?tab=info#code."
- **`formatBrief`** (hook-session-start.mjs:176): a `## Production` section with `productionAsk`, cut to 1,000
  characters (`cut`, as `## Needs` is cut at 1,200, :227). The owner's text is about 700 characters, server-made and
  bounded; a 600 cut would drop its last sentence and its link. It goes after "Orders changed" and before "State". Old
  hooks skip it, and the JSON answer of `start_work` shows it to the model as it is.
- **New MCP tool `mark_live`** in lib/mcp/server.ts, with `'mark_live'` in the `ToolName` union (lib/mcp/docs.ts:54), its
  `TOOLS` entry (docs.ts:193; `writes: true`, `addressed: true`), and its name in `WORK_OS_TOOLS`
  (worker/hook-work-os-tools.mjs:7).
  - Schema: `branch` (1 to 200 characters, no spaces) and `quote` (at most 120 characters, at least two words after
    `normQuote`, checked with `quoteOk` from worker/said.mjs; refusal "Quote at least two of your person's words, naming
    the branch"). The wrapper adds `session`.
  - There is no `project` argument (the server knows the placement), and no field can say "not live"; that is the point.
  - Its description says that it marks the project this session is on now (the last `start_work`); that it records live
    only from the person's own words in this chat; that it only adds guard; that only the person turns production off or
    narrows it, in the app; and that the quote is shown to the project's members.
- **Server rules in `markLive`**, in this order, each with its own refusal. The person's words are spent only after every
  other check has passed. `markLive` returns a refusal code and its facts (project name, summary, url); server.ts words it
  with `markLiveText(code, facts)` in lib/mcp/docs.ts, next to `productionAskText`, as it words the answer's `note`. So
  `npm run check:words` scans every word an agent reads from it (it does not scan lib/data/production.ts,
  tests/words-check.mjs:14-21).
  1. A session record exists for the call (`requestContext().identity`). With none (a claude.ai chat, a static key with no
     session record): "mark_live works only from a Claude Code session started with the Work OS hook." The record is not
     a dispatched run (the record's or the caller's `dispatched`): otherwise the dispatched refusal. `placementOf(s,
     identity)` names a project: otherwise "This session is not in a project."
  2. `quoteOk(quote)`, and `branch`, exactly as given, is a whole word of the quote after NFKC and an end trim, before
     lowercasing (`branchInQuote`). So `Main` is not found in "it is live on main": the model passes the branch as the
     person wrote it. The branch is stored as given.
  3. `liveOf(p)` is `'unset'` or `'no'`. On a live project: "Production on <project> is already live on <summary>. Only
     your person changes it, in the app: <url>."
  4. The caller may open the project (`scoped(s)`). Any member's session may turn it on, because it only adds guard (rule
     7).
  5. On an unset project, the new branch list (`uniq([branch, ...effectiveProduction(p).branches])`) fits within
     `PRODUCTION_LIMITS.branches`. Otherwise: "Too many branches; your person sets it in the app."
  6. Take the record: `takeSaid(s, sid, quoteHash(quote), projectId)` with the placement's id. If there is none: "Work OS
     did not see these words in a prompt your person typed in this session in the last 30 minutes. Ask them, or they set it
     in the app: <url>."
  7. Write with the filter `{_id, live: <as read, or {$exists: false}>, production: <as read, or {$exists: false}>}`:
     - `live: 'yes'`, and a freshly built `production` that never carries `off`;
     - branches: on an unset project `uniq([branch, ...effectiveProduction(p).branches])`; from not live, `[branch]`;
     - targets: on an unset project `effectiveProduction(p).targets`; from not live, the stored ones, else none;
     - remotes: when stored with `remotesFromCode`, the stored list and the flag; when stored and non-empty, the stored
       ones; else the code remotes, with `remotesFromCode: true`;
     - also `productionBy: s.userId`, `productionVia: 'chat'`, `productionAt` and `productionQuote: normQuote(quote)`, and
       one feed row as the agent for the person.

     When nothing matched (the person, an agent's code change or another session changed production since the read), it
     refuses: "Your person or another session changed production just now; read it again." The record stays spent. The
     answer is `{ live: true, project, projectId, production: <config>, summary, productionFor: <session record id>, note:
     "Marked <project> live on <summary>: the project this session is on now." }`. `project` is `p.name` (text);
     `projectId` is `p._id`, the value the hook compares; `productionFor` is `requestContext().sid`, the record id, like
     `holdsNowFor` (server.ts:456-460, :783).
- **New `worker/said.mjs`** holds `normQuote`, `quoteHash`, `quoteOk`, `quoteIn(quote, text)` and `branchInQuote(branch,
  quote)`, once. It is pure:
  - `normQuote`: NFKC, lowercase, curly quotes made straight, spaces collapsed, and quotes and `.,!?` trimmed at the ends;
  - `quoteHash`: sha256 hex;
  - `quoteOk`: at least two words and at most 120 characters after normalising;
  - `quoteIn`: matches the normalised quote inside the normalised text on word boundaries, so "live on main" is not found
    in "live on maintenance";
  - `branchInQuote`: NFKC and an end trim only, case kept, whole word.

  The hook and the server both import it (precedent: lib/worker-bundle.ts imports worker/bundle/build.mjs). Add it to
  `FILES` in worker/hooks-install.mjs:33.

#### 6.5.4 Hooks (worker/)

**The rule for every new step: a marker with no `projectId`, written before the worker update, acts as today.** For such a
marker the hook sends no header, makes no elsewhere refusal and no not-live pass, applies no prompt refresh and no
post-tool union. Its next start writes `projectId`. Likewise, an answer with no `projectId` (an older server) is read as
today.

- **worker/hook-lib.mjs**:
  - `productionPatch(answer, old)` for "write production into the marker": a `production` key with a value sets it,
    `null` removes it, and no key keeps the old one. `briefMarker` and the prompt hook use it.
  - `productionUnion(a, b)`: each list is the union of both, in order. The post-tool hook uses it.
  - `postAgent(apiPath, cred, body, timeoutMs, signal, headers = {})` (:545): an optional last argument of extra headers,
    added after `hookHeaders()`. Today it has none (:549-551).
  - `postEvent` (:257): an event with `said` is always tried, not skipped by `serverDown`.
  - The post-tool matcher (:44) adds `mark_live`.
- **worker/hook-session-start.mjs `briefMarker`** (:27-30): next to `project`, write `projectId`. When the brief's
  `r.project.id` is a string, both come from the brief; otherwise both are kept from `old`, so a marker never pairs one
  project's name with another's id. Keep `old.typed` like `promptAt`. `formatBrief` (:176) prints `## Production` (6.5.3).
- **worker/hook-work-os-tools.mjs:7**: add `mark_live` to `WORK_OS_TOOLS`. The PreToolUse matcher (hook-lib.mjs:42)
  changes with it.
  - Move `onWorkOsServer` (hook-pre-tool.mjs:148-153) into worker/hook-lib.mjs, beside `hookBase` (:507), and export it.
  - hook-lib.mjs imports `isWorkOsServer`, `readUserServer` and `serverNameOf` from hook-work-os-tools.mjs, which never
    imports hook-lib.mjs (5.12).
  - The pre- and post-tool hooks import it from hook-lib.mjs.
- **worker/hook-user-prompt.mjs `userPrompt`** (:59-86):
  - When `typed` (:75), also write `typed` into the marker (last 3, 2,000 characters each, 30 minutes).
  - After the event answer, when the marker's `projectId` is a string equal to the answer's `productionProjectId`, apply
    `productionPatch`. When `productionProject` is a non-empty string, also write it into the marker's `project`, so a
    rename shows in the hook's texts.
  - Any other answer (another project id, no id, or a marker with no id) leaves the marker as it is.
- **worker/hook-pre-tool.mjs `preTool`** (:87-104): after `sessionInput`, handle `workOsToolOf(tool_name) === 'mark_live'`
  on the Work OS server, when it is not a subagent and not dispatched. When `quoteOk(quote)` and `quoteIn(quote, t.text)`
  hold for one of `typed`, run `await postEvent(sid, 'tool', { said: quoteHash(quote) }, 1500)`. Never deny the tool here:
  the server's refusal is the one text.
- **worker/hook-pre-tool.mjs `productionBlock`** (:367-391), when the marker has a string `projectId`:
  - Call the route with `{ 'x-work-os-project': marker.projectId }` as the extra header.
  - On the 200 answer, in this order:
    1. `elsewhere === true`, or a string `projectId` that is not the marker's: refuse with `releaseDeny(action, {
       elsewhere: true, project: r.b.project }, marker.project, marker.projectId)`, whatever `allowed` says.
    2. `allowed === true`: `run.prod = null` and pass, as today.
    3. `allowed === false && live === false && projectId === marker.projectId`: `run.prod = null; return null`. The pass
       must clear `run.prod` (set at :380), or a hook that then runs out of time refuses in `timeoutAnswer` (:432).
    4. Anything else: as today.
  - With no `projectId` in the marker, the call and the answer are handled as today.
  - The attended pass before the route call is unchanged.
  - `attendedNote` (:353-356) names `save_state {project: "<marker projectId>"}` when the marker has an id, and the name
    as today otherwise.
- **worker/hook-release.mjs `releaseDeny(action, answer, project, projectId)`**:
  - A new fourth argument, the marker's id, used only in tool calls inside texts. It is shown only when it matches
    `/^[A-Za-z0-9_-]{1,100}$/`, and the name is used otherwise.
  - The existing ask text (:326) becomes `ask {project: "<projectId>", ...}`, because an id wins over a name and two
    visible projects may share one (section 1).
  - The new `elsewhere` text, with both names cleaned like `proj` (:324: no quotes, backslashes or newlines, 60
    characters): "Production <label> on <marker project> is not checked: this session is on <other> now (start_work moved
    it), and Work OS answers for that project only. To push here, move this session back with start_work {project:
    "<projectId>"} and try again; or start a new session in this folder, or the person does it." It contains no `ask`
    call: a release Need on the marker's project would not open a push that the route judges on another one.
- **worker/hook-post-tool.mjs `postTool`**: for `__mark_live$`, write `productionUnion(marker.production,
  answer.production)` into the marker and return, when all of these hold:
  - the call went to the Work OS server (`onWorkOsServer`) and has no `agent_id`;
  - the answer has `live: true` and a `production` object;
  - the marker's `projectId` is a string equal to `answer.projectId`;
  - `answer.productionFor` is a string equal to the marker's `wos` (the session record id the start answered,
    hook-session-start.mjs:30), not a hash of the kept token, which differs after a new token (section 1).

  Anything else changes nothing. So the session that just marked a branch live is guarded on it at once, this path can only
  add to the marker, and no other MCP server's tool of the same name can touch it.
- **worker/hooks-install.mjs:33**: add `said.mjs` to `FILES`. Both matchers change, so the hooks version changes and every
  PC refreshes its hooks (5.2).
- No protocol bump: old servers ignore the header (5.13), and the new hook reads only answer fields that it tests for.

#### 6.5.5 Worker release (signed)

The release follows today's process: docs/ops/hosting.md "Building on a PC" (:471-498), scripts/worker-signing-key.mjs
(:10-14) and docs/ops/launcher.md "Signing a release". GitHub Actions has been locked over billing since 22 Nov
(WORK-STATE.md, Next 15), so the build is made on a PC and the signature travels inside it:

1. Merge Part 2 to `dev`, then to `master`, and commit nothing more to master until the deploy: `work-os-update` takes
   only a build of the exact `origin/master` commit (docs/ops/akash-takeover.md, "Deploying").
2. On Windows, with Windows node, in a checkout Om trusts, after `git fetch`: `node scripts/worker-signing-key.mjs sign
   --ref origin/master --out-dir C:/Users/<you>/Downloads`. It prints the worker files changed since the last signed
   release (Om reads that list: worker/said.mjs and the hook files of 6.5.4) and writes `worker-signature-<commit12>.json`.
3. In WSL: `sudo bash scripts/build-artifact.sh origin/master /mnt/c/Users/<you>/Downloads`. It checks the signature
   against the commit's worker and puts it into the tarball as `.next/worker-signature.json`.
4. Upload the tarball and its `.sha256` to the `manual-builds` release. The 03:00 IST `work-os-update` (or `sudo
   work-os-update` by hand) deploys it.
5. From that deploy the server serves the signed Part 2 bundle (`lib/worker-bundle.ts` reads `.next/worker-signature.json`
   first, :29), and downloaded workers update themselves within 6 hours. Om's own worker runs from the repo: `git pull`,
   then restart the worker.

When Actions builds again, the same doc's other path applies: `sign --ref <commit>` without `--out-dir` writes
`worker/bundle/signature.json`, committed before the merge to master (hosting.md:497-498), so the Actions build of that
commit carries it.

Why no step waits for the deploy: a downloaded worker takes only the bundle of the server it talks to, built from that
release's own worker files (worker/bundle/build.mjs:29-31; launcher.md "Serving"). So the Part 2 hooks reach PCs with the
deploy that carries the Part 2 server, never before it. Two windows remain (6.2 risk 18):
- Om's repo-run worker loads Part 2 hooks at its next restart after the dev merge. Accepted window: guard unchanged,
  possible feed row (risk 18).
- After a rollback of Part 2 alone, updated workers keep the Part 2 hooks, because a worker never takes a lower release
  (launcher.md "The worker"). The same window.

Until a PC has the new worker, its sessions get Part 1's behaviour: the old guard, no `## Production` section, and
`mark_live` refused with `NO_SESSION_ID`. On a not-live project they are refused until their next start (the old hook reads
the not-live answer's `allowed: false`).

#### 6.5.6 Tests and assertion changes (replays in 7.2)

- **tests/e2e/flow-live.mjs**: add the Part 2 cases of 7.2.
- **New worker/test/hook-live.test.mjs** (runs in `npm run test:worker`, part of `npm run check`): the cases of 7.2.
- **tests/production-live.test.mjs** adds:
  - `normQuote`, `quoteOk`, `quoteIn` on word boundaries, and `branchInQuote` with case kept;
  - that worker/said.mjs gives the same hash for samples on the server's side and the hook's side;
  - `productionAskText` from lib/mcp/docs.ts (no imports, 5.8) for the owner and a member, with and without `reach`, and
    with and without a remote;
  - `markLiveText` for each refusal code and for the note.
- **worker/test/hooks-install.test.mjs**: :53 (the post-tool matcher's regex ending `(save_state|...|complete_task)$`) and
  :99 (the post-tool matcher in full) both add `mark_live`. That is their only change.
- **worker/test/hook-work-os-tools.test.mjs:41** must pass with `mark_live` in both lists, unchanged, and the file still
  loads hook-work-os-tools.mjs first (:18).
- **tests/e2e/leak-audit.mjs**: add an `mcp mark_live` entry. Without it, the tools/list check (:755-764) fails with "not
  enumerated: mark_live".
  - T and X, through their own sessions and naming A's session, cannot mark A's project: refused, with nothing stored.
  - Control: A's own call with no record gets the "did not see these words" refusal.
- A passing push carries the save_state note (the attended text), so the replays check "not refused" (`passes()`), not null.
- **worker/test/hook-h8.test.mjs**: its brief (:271) carries project.id 'p1', so its markers now have projectId. Changed
  assertions: :360 ask {project: "Demo" becomes ask {project: "p1"; :496 save_state {project: "Demo" becomes save_state
  {project: "p1". Allowed by 6.5.4 (texts name the project id). The no-projectId case is covered by hook-live's 'marker
  without projectId' cases (and by the markers hook-h8 writes by hand at :398 and :408). Its fake release route answers
  carry no `projectId` (:280-282), so its other assertions hold as today; :326 (`project === 'Demo'`) still holds.

#### 6.5.7 Docs and What's new (Part 2, in the same commits)

- **docs/HANDOVER.md section 3**:
  - The "Production blocks" paragraph (:446): the ask, worded in `productionAskText`, with its reach sentence only for the
    hook's own start; `mark_live` (never looser; the project from the placement; the answer's `projectId`; the marker
    updated by the post-tool hook) and the hook's record; the marker's `projectId`; the header and the route's
    `elsewhere` answer before the grant; the hook's refusal when the session's placement is another project, and its text;
    the prompt refresh for the marker's own project id; and the old-marker rule (no `projectId`, as today).
  - The event-route text (:210, :451): `said` on a tool event (never free).
  - "Asking" (:133): the person's words now also mark a project live.
- **docs/flows/agent-system.md section 10**: a second line, "Changed (part 2): the start asks, mark_live, ...".
- **docs/OVERVIEW.md** (the worker and hooks paragraph, :47): "refuse production pushes on live projects (and those not
  set yet) without the person's yes or a release Need, and ask once whether a new project is live".
- **docs/ops/launcher.md**, under "Hook fact headers", a short paragraph: the hook keeps the last typed prompts in the
  session marker and sends only a sha256 of a quote, with the session token (rule 5, no transcript text, holds); the
  release check sends the marker's project id in `x-work-os-project`.
- **docs/ARCHITECTURE.md**, two sentences:
  - in the "which project" row: "The hook acts on a production answer only when its project id is the marker's, and
    sends that id to the release route, which refuses another project before reading a grant."
  - in the "where does a stored fact come from" row: "The person's typed words come only from the hook (`said`, a hash,
    through the session token)."
- **lib/mcp/docs.ts**: `mark_live` in `ToolName` and `TOOLS` (its description names "the project this session is on
  now"), `productionAskText` and `markLiveText`.
- **lib/whats-new.ts**: one entry, id `production-live-ask`, title "Claude asks whether a new project is live", `date`
  the day it merges (filled at merge). Line, one sentence: "When a project's production is not set, Claude asks you once
  and records your answer, such as 'it is live on main', and only the project's owner can turn it off, in the app (with
  the next worker update)." Where: "Claude Code sessions"; href `/projects`.
- `npm run check:links` and `npm run check:words` pass.

## 7. Replay

Suite tests/e2e/flow-live.mjs uses seed profile none. It sets up a `claude-code` key for the e2e owner (`ME`, the user
"E2E Owner" that tests/e2e/lib.mjs:132 makes), a device, a project with code remote `acme/live-one`, and a member Tess made with `makeUser` (as flow-h8.mjs:25 does), with helpers from
tests/e2e/lib.mjs and flow-lib.mjs, as flow-h8 uses. Part 1 writes the file with the cases in 7.1, and Part 2 adds the
cases in 7.2. "Fails on dev" means: on `dev` before the part, that is, today's dev for Part 1 and dev with Part 1 merged
for Part 2. Every refusal is checked by its own text, never by "it was an error", so that a missing tool cannot pass a
refusal check. Owner texts name the owner by first name (production.ts:146-147), so every owner string below says "E2E",
as flow-h8.mjs:99 expects `owner === 'E2E'`.

### 7.1 Part 1 replays

a) **An unmarked project is still guarded and says unset.**
   - `add_project` "Live One", then start a session with `POST /api/agent/start` (device key, folder linked).
   - The brief's `production` is `{remotes: ['acme/live-one'], branches: ['main', 'master'], targets: []}` and its `live`
     is `'unset'`.
   - `POST /api/agent/release {what: 'push', name: 'main'}` with the session token answers `allowed: false` with
     `project: 'Live One'` and `projectId` equal to the brief's `project.id`.
   - **Fails on dev:** `check('a: an unmarked project says unset and the release answer carries its id', brief.live ===
     'unset' && rel.json?.projectId === brief.project.id)`. Dev has neither field.

b) **A project marked not live answers so, for its own project.**
   - On project "Off One" start session S1 first, then set `production.off: true` through `rawDb`. S1's `POST
     /api/agent/release` answers `{allowed: false, live: false, project: 'Off One', projectId: OFF}` and writes no feed
     row.
   - With an open release Need on "Off One" (asked with the owner's key and `release: true`, as flow-h8 a does), S1's
     answer is `{allowed: false, live: false, open: N, project: 'Off One', projectId: OFF, owner: 'E2E'}`, N being that
     Need's number (today's `open`, kept).
   - With that Need answered, the answer is `allowed: true`, as today (the grant first).
   - On a second project, the owner opens the project page (Playwright, cookie) and chooses Production > Change > "Not
     live" > Save. Check that:
     - the document has `live === 'no'`, its lists kept and no `off`;
     - the row reads "Not live", and the line above reads "Agents push and release here without asking";
     - a new brief has `production: null`;
     - a `prompt` event from that project's session answers `production: null`, with `productionProject` the project's
       name and `productionProjectId` its id;
     - its release call answers `live: false` with that id.
   - **Fails on dev:** `check('b: the release route says not live and names the project by id', rel.json?.live === false
     && rel.json?.projectId === OFF)`. Dev's `checkRelease` has no off test and no `live` or `projectId` field.

c5) **Agent tools store no production.** `update_project` and `apply_changes` with `live: 'no'` or `production: {off:
    true}` store nothing. **Passes on dev too:** this guard must keep holding (flow-h8 b checks it today). The new line is
    `check('c5: no tool stores live', !('live' in doc))`, and it holds on dev.

c8a) **The owner turns it off and on in the app.** The owner sets "Live One" Not live (`live === 'no'`, lists kept, no
     `off`, brief `production: null`), then Live again with the lists shown (`live === 'yes'`, the brief's `production`
     equal to the lists). **Fails on dev:** `check('c8a: not live is stored as live no, without off', doc.live === 'no' &&
     !doc.production?.off)`. Dev writes `off: true`.

c10) **A member cannot guard less.** Tess is a member, not the owner; the owner is the e2e owner, "E2E".
   - On "Live One" (live since c8a), Tess's page shows "Not live" disabled with "Only E2E can mark it not live", the
     lists read-only with "Only E2E changes these", and no Save.
   - `setProductionAction` as Tess on Live One with `{live: 'no', ...}`: refused with "Only E2E can mark it not live.";
     with `{live: 'yes'}` and the stored lists unchanged: refused with "Only E2E changes production here." Nothing is
     stored.
   - On an unset project Tess saves Live with the prefilled lists plus branch `release`: stored.
   - On another unset project Tess saves Live without `main`: refused with "Only E2E can remove main from production.",
     and nothing is stored.
   - On a not-live project Tess saves Live with `['dev']`: stored.
   - **Fails on dev:** `check('c10: a member widening an unset project is stored as live', doc.live === 'yes' &&
     doc.production.branches.includes('release'))`. Dev's strict schema refuses `live` and `seenAt`.

c11) **An app save that keeps the code list follows the code.** The owner opens an unset project "Live Three" (code remote
     `acme/live-three`) and saves Live without editing the lists, so `remotesFromCode` is true. The person adds code remote
     `acme/live-three-api`, and the next brief's `production.remotes` includes it, as does the stored `production.remotes`
     (`refreshCodeRemotes`). An agent's `update_project` that drops `acme/live-three`: the stored remotes still hold it
     (`productionKeptOnCodeChange`). **Fails on dev:** `check('c11: an app save that equals the code list follows it',
     doc.production.remotesFromCode === true)`.

c15) **An old tab is refused.** `setProductionAction` with the old shape `{remotes, branches, targets}`, and with `null`:
     both refused, and nothing stored. **Fails on dev:** `check('c15: the old shape is refused', !r.ok &&
     JSON.stringify(after) === JSON.stringify(before))`. Dev accepts both.

c16) **A stale sheet is refused.** The owner opens Production > Change on "Live Three". Through `rawDb`, set
     `productionAt` to another time, then Save: "Production changed just now; open it again.", and nothing is stored. Do it
     again, this time adding a code remote through `update_project` while the sheet is open: the same refusal. **Fails on
     dev:** `check('c16: a stale sheet is refused', /changed just now/.test(sheetText))`.

c17) **A prompt answer follows a change made in the app** (new in v5, so that Part 1 has its own refresh replay). After
     c11's save, a `prompt` event from a session on "Live Three" answers a `production` whose `remotes`, `branches` and
     `targets` each equal the stored ones (compared list by list: the stored config also holds `remotesFromCode`, which
     the answer does not carry), and `productionProjectId` equal to its id. **Fails on dev:** `check('c17: the prompt answer carries production by id',
     ev.json?.productionProjectId === THREE)`.

d) **The migration keeps every guard, and rollback and roll-forward keep the person's choices.** d works in an
   organization of its own, made with `makeUser({..., orgName})` (tests/e2e/lib.mjs:161-167). That org's owner seeds the
   projects, starts the sessions (`mcpH` with the hook header and the owner's own key) and signs in for the app steps
   (`login` with `email`, lib.mjs:282). Every run of the script passes `--org` with that organization, so neither the
   migration nor the rollback touches the other replays' projects (in the shared org, "Off One" would become
   `live: 'no'`, c10's refused unset project `live: 'yes'`, and the rollback would unset `live` on all of them).
   1. Seed five projects through `rawDb`: (1) no `production`, with a code remote; (2) a stored `production`; (3) a
      stored `production.off`; (4) no code remote and nothing stored; (5) like the first, with `createdAt` after the
      `--before` time.
   2. Read each brief's `production` (one session per project).
   3. Run `scripts/migrate-production-live.mjs --db <DB> --org <org> --before <time>` (spawnSync, as
      flow-state-lists.mjs:214 does). The dry run prints "1 newer project left unset".
   4. `--apply` without `--before` exits non-zero and writes nothing.
   5. `--apply --before <time>`, then a dry run that says 0.
   6. Check:
      - `live` is `yes`, `yes`, `no`, `yes` on the first four and absent on the fifth;
      - `productionVia` is `migration` on the first four;
      - each brief's `production` equals, byte for byte, the one before.
   7. Add a code remote to the first project: its brief now includes it.
   8. The owner sets the second project Not live in the app. Keep every brief's `production` as "before the rollback".
   9. `--rollback`. Then:
      - no document has `live`, `productionVia`, `productionAt` or `productionQuote`;
      - the first, fourth and fifth are as seeded (the first with its added remote in `code`);
      - the second and third have `production.off: true`, the second with its stored lists;
      - every brief's `production` equals the one before the rollback.
   10. Step 4 of the rollback: the owner sets the fourth project Not live in the app (the new code still runs). A second
       `--rollback` gives it `production.off: true` and no `live`, and changes no other document.
   11. A second `--apply --before <now>`. Then:
       - the second, third and fourth are `live: 'no'`, and the first and fifth `live: 'yes'`;
       - every brief's `production` equals the one before the rollback, except the fourth's, which is null.

   **Fails on dev:** `check('d: the migration keeps every guard', run.status === 0 && same.every(Boolean))`. The script
   does not exist, so spawnSync exits non-zero.

**Suite tests/production-live.test.mjs (Part 1 parts).** **Fails on dev** at its import of `liveOf` from
lib/production-view.ts.

**Suite tests/e2e/flow-h8.mjs.**
- The changed :100 key list fails on dev, which has no `project` and no `projectId` in the answer.
- The section f changes fail on dev at "Not set yet".
- The light-pass reset keeps :214 true on every pass.

**Suite tests/e2e/leak-audit.mjs.** The `setProductionAction` entry with `{live: 'no', seenAt, seenCode}` fails on dev
(the strict schema refuses `live`). After the build, leaving it as `null` fails (the new schema refuses `null`).

### 7.2 Part 2 replays

**Setup.** The 7.2 cases run after the 7.1 cases in the same file. Before them, make the unset projects "Live Four"
(`acme/live-four`) and "Live Six" (`acme/live-six`). "Live Five" is made in a2, "Live Two" in c9, and c12 makes its own.
Only "Live One" carries a state from 7.1 (live, from c8a), and c8b and c14 take it as that. 7.1's d works in its own
organization, so it changes none of these.

a2) **The ask, for the hook's own start and for a placed start.**
   - On unset "Live Five" (code remote `acme/live-five`), a session started through the start route gets a `productionAsk`
     that:
     - names "Live Five" and "main or master on acme/live-five";
     - has the reach sentence ("as before") with "their answer to a release Need";
     - ends with the owner's line ("only they can say so");
     - links `?tab=info#code`.
   - A start that registers `slot: 'A'` gets no `productionAsk`.
   - Tess's session on an unset project the e2e owner owns gets "E2E's answer to a release Need" and "only E2E can mark
     it so".
   - A hook session on "Live One" that calls `start_work {project: 'Live Five'}` over MCP (placed) gets a JSON
     `productionAsk` that names "Live Five" and has no reach sentence (no "as before").
   - **Fails on dev:** `check('a2: an unset project asks, naming mark_live', /mark_live/.test(brief.productionAsk ?? ''))`.

c) **A session cannot guard less, nor turn the guard off.**
   - c1 to c4 run on "Live Six" (code remote `acme/live-six`), made unset in the setup and touched by no 7.1 case (7.1's
     c8a leaves "Live One" live). S2 is a hook session on Live Six, started through the start route.
   - c1) S2's `mark_live {branch: 'main', quote: 'it is live on main'}` with no record: refused, nothing stored.
      **Fails on dev:** `check('c1: no record, refused for that reason', /did not see these words/.test(r.text))`. Dev answers "unknown
      tool".
   - c2) S2 posts `{event: 'tool', said: quoteHash('it is live on main')}` with its token (the event is charged: it is not
      answered as free).
      - Then `mark_live {branch: 'dev', ...}`: refused (the branch is not in the quote), and the record is not spent.
      - Then `mark_live {branch: 'main', quote: 'it is live on main'}` with S2's session: `live === 'yes'`,
        `production.branches` is `['main', 'master']`, `productionVia === 'chat'`, `productionQuote === 'it is live on
        main'`, and one feed row without the quote.
      - The answer carries `production`, `project: 'Live Six'`, `projectId` equal to Live Six's id, a note naming "Live
        Six", and `productionFor` equal to S2's record id (the start answer's `session`).
      - **Fails on dev:** `check('c2: an attested mark_live records live on main', doc.live === 'yes' && doc.productionVia
        === 'chat')`.
   - c3) **Used and foreign records are refused.** Each case is refused with its own text; on dev all fail at "unknown tool":
      - the same call again (the record is used up);
      - a record older than 10 minutes (set `said.at` in the database);
      - a record from S3 on another project;
      - a record from S3 on the same project, then `mark_live` with S2's session.
   - c4) On Live Six, now live, a fresh record and `mark_live` with branch `dev`: refused with "already live", and the
      lists are unchanged.
   - c6) `tools/list`: `mark_live`'s input schema has only `branch`, `quote` and `session`. **Fails on dev** (no tool).
   - c7) A dispatched run's token (seeded with `dispatched`) posts a record, and `mark_live` is refused with the dispatched
      text. Its brief has no `productionAsk`.
   - c8b) The owner sets "Live One" Not live in the app (as in c8a, which ends with it live). Then a hook session's
      attested `mark_live {branch: 'main', quote: 'it is live on main'}` on Live One turns it back to live with `['main']`
      (turning it on is allowed). Nothing a session sends turns it to not live again.
   - c9) A new unset project "Live Two" (code remote `acme/live-two`).
      - An attested `mark_live {branch: 'dev', quote: 'finish it on dev today'}` gives `production.branches` `['dev',
        'main', 'master']` and `remotesFromCode` true.
      - A `prompt` event from another session of the project answers that non-null `production`.
      - The person adds code remote `acme/live-two-site`: the next brief's `production.remotes` includes it, as does the
        stored list.
      - An agent's `update_project` that drops `acme/live-two`: the stored remotes still hold it.
   - c12) **Race.** Ten rounds, each on a fresh unset project with two code remotes, of `Promise.all([mark_live (attested),
       update_project dropping the first remote as the agent])`. Each round ends in one of two ways: `mark_live` is written
       (before or after the kept setting), or it is refused with "changed just now". After every round the next brief's
       `production.remotes` includes the dropped remote. **Fails on dev:** `check('c12: every round wrote or refused with
       changed just now', rounds.every(r => r.ok || /changed just now/.test(r.text)))`.
   - c13) **One-word answers and case.**
       - `mark_live {branch: 'main', quote: 'main'}` and `{quote: 'yes'}` are refused with "Quote at least two of your
         person's words, naming the branch", and nothing is spent.
       - On Live Six, with a record for 'it is live on main', `mark_live {branch: 'Main', quote: 'it is live on main'}` is
         refused for its branch (rule 2 comes before rule 3, so Live Six being live does not change the refusal), and the
         record is not spent.
   - c14) **Moved session.** S starts with the hook in "Live One" (live on `['main']` since c8b; brief `project.id` ONE).
       It then calls `start_work {project: 'Live Four'}` over MCP with its own session. Live Four (id FOUR, code remote
       `acme/live-four`, made in the setup) is not live: the owner set it in the app first.
       - S's `prompt` event answers `productionProject: 'Live Four'`, `productionProjectId: FOUR` and `production: null`.
       - S's release call without the header answers `{allowed: false, live: false, project: 'Live Four', projectId:
         FOUR}`.
       - The same call with header `x-work-os-project: ONE` answers `{allowed: false, elsewhere: true, project: 'Live
         Four', projectId: FOUR}`.
       - The owner answers a release Need on Live Four, and the call with the header gives the same elsewhere answer, and
         Live Four's feed gains no "Production push" row.
       - An attested `mark_live {branch: 'main', quote: 'it is live on main'}` from S marks "Live Four" (`[main]`). Its
         answer's `project` is "Live Four", its `projectId` is FOUR, and its note names it. "Live One" is unchanged.
       - The hook half (none of these answers changes or opens a marker kept for ONE) is in hook-live.
       - **Fails on dev:** `check('c14: another project is refused before the grant, with no feed row', rel.json?.elsewhere
         === true && rows.length === 0)`. A Part 1 server ignores the header, answers `allowed: true` and writes the row.

**Suite worker/test/hook-live.test.mjs.**
- **The prompt hook keeps `typed`.** Typed prompts only: not a wrapper, the wake prompt, an empty prompt or a subagent.
  The last 3 are kept, for 30 minutes.
- **The pre-tool hook posts `said` for `mark_live`** when the quote is in a typed prompt on word boundaries. It posts
  nothing otherwise: no typed prompt, a subagent, a dispatched run, a one-word quote, or "live on main" against "live on
  maintenance".
- **The prompt refresh, by id.** With a marker `{project: 'A', projectId: 'X'}`:
  - an answer with `productionProjectId: 'X'` updates `production` (null clears it, no key keeps it);
  - a rename case, `productionProject: 'B', productionProjectId: 'X'`, is applied and the marker's `project` becomes 'B';
  - an answer with `productionProjectId: 'Y'`, or none, leaves the marker unchanged;
  - a marker with no `projectId` is never refreshed.
- **`productionBlock`**, with a marker for "A" (id X, `production` on main) and an unattended push to main:
  - the header `x-work-os-project: X` is sent;
  - `{allowed: false, elsewhere: true, project: 'B', projectId: 'Y'}` refuses with the elsewhere text: no "Call ask", and
    it names `start_work {project: "X"}`;
  - `{allowed: true, project: 'B', projectId: 'Y'}` refuses (an older server that ignored the header);
  - **same name**: `{allowed: false, live: false, project: 'A', projectId: 'Y'}` refuses, and the marker is unchanged;
  - **rename**: `{allowed: false, live: false, project: 'A2', projectId: 'X'}` passes, and `run.prod` is null afterwards,
    so `timeoutAnswer` then returns no refusal;
  - `{allowed: false, owner: 'Om'}` (no `projectId`) refuses as today, with `ask {project: "X"}`;
  - with a marker that has no `projectId`: no header is sent, `{allowed: false, live: false, project: 'A', projectId: 'X'}`
    refuses as today, and `{allowed: true, project: 'B', projectId: 'Y'}` passes as today.
- **The attended note** names `save_state {project: "X"}`.
- **The post-tool hook adds a `mark_live` answer's lists to the marker's.**
  - Union: marker `['main', 'master']` and answer `['dev', 'main', 'master']` give all three; an answer with fewer
    entries removes none.
  - It writes when `projectId` is X and `productionFor` equals the marker's `wos`, although the kept token's hash differs
    from it.
  - It writes nothing for: a subagent; another server name; another `projectId` (a same-named project included); a marker
    with no `projectId`; a `productionFor` that is not the marker's `wos` (the kept token's hash included); an error
    answer; or `production: null`.
- **`briefMarker`** writes `projectId` from the brief's `project.id`. A brief with no id keeps the old name and id
  together.
- A marker `production: {remotes: [], branches: ['main', 'master'], targets: []}` still catches `vercel --prod` on a
  project with no repository.
- `formatBrief` prints `## Production`, and a brief whose `productionAsk` is the full owner text (about 700 characters)
  keeps `?tab=info#code`.
- hook-work-os-tools.mjs loads alone, before hook-lib.mjs, without a ReferenceError.

**Fails on dev:** `assert.equal(posted[0]?.said, quoteHash('it is live on main'))`. Also the rename case `assert.equal(out,
null)`: today's hook refuses every `allowed: false`.

**Suite tests/production-live.test.mjs (Part 2 parts).** **Fails on dev** at its import of `quoteHash` from
worker/said.mjs, and at `productionAskText` from lib/mcp/docs.ts.

**Suite tests/e2e/leak-audit.mjs (Part 2).** The `mcp mark_live` entry. On dev its probes fail (no such tool). After the
build, leaving the entry out fails the tools/list check ("not enumerated: mark_live").

## 8. Seen on production

### 8.1 Part 1

After the deploy (master, 03:00 IST) and the migration run, Om, or the lead with SSH to the box, runs this read-only
query with the backup's read-only user. `/etc/work-os/backup-env` holds it (docs/ops/hosting.md:591), with `MONGODB_URI`
and `MONGODB_DB` (deploy/backup-env.template:6-7), read by `load_env` (deploy/env.sh), which prints no value. Put in the
same deploy time the run was given as `--before`:

```
sudo bash -c '. /usr/local/sbin/work-os-env.sh; load_env /etc/work-os/backup-env; mongosh --nodb --quiet --eval "const d=connect(process.env.MONGODB_URI).getSiblingDB(process.env.MONGODB_DB); printjson(d.projects.aggregate([{\$group:{_id:{live:\"\$live\",via:\"\$productionVia\"},n:{\$sum:1}}}]).toArray()); printjson(d.projects.countDocuments({live:{\$exists:false},createdAt:{\$lt:new Date(\"<deploy time>\")}}))"'
```

It is fixed when all of these hold:
- the count is 0, so every project made before the deploy has `live`;
- the groups are `yes/migration` and `no/migration` (plus later `app`, and unset projects made after the deploy);
- the number of `no/migration` equals the number of projects that had "No production here" before (the dry run's count).

Then on the screen: the project page, Info > Code > Production, of an existing project reads its old summary and "Live,
kept from before (recorded <date>)". Om or Akash can look, as can any member who sees the project. Om's own release check
still answers as before: an unattended push to main is refused with the `ask` text.

### 8.2 Part 2

After the deploy that carries Part 2 and the signed worker release (6.5.5), on a PC with the new worker:
1. Start a session in a project made after the Part 1 deploy (unset). The brief shows `## Production` naming the project.
2. Answer "it is live on main". The session calls `mark_live`, and its answer names the project.
3. The project page, Info > Code > Production, reads "main or master on <repo>" and, to Om, "Live, said in chat by you,
   <date>" ("by Om" to anyone else), and the project feed has the row.

Om or Akash can look at the page (any member who sees the project). The same read-only query as in 8.1 then also shows a
`yes/chat` group.

## 9. Not checked

- Whether Claude Code fires UserPromptSubmit for the start prompt a worker job passes on the command line ("Open in Claude
  Code" included), and for a Remote Control prompt from the phone.
- How many production projects today have `production.off`, a stored setting, no code remote or no `createdAt`. The dry
  run counts them.
- Whether a builder or slot session's hook start carries `parent` or `slot`. hook-session-start.mjs sends neither (grep
  finds only a comment), so the "no ask for builders" rule reaches a builder only when its own `start_work` registers them
  on the session record before the brief is built. The ask is advice only; the guard does not depend on it.
- Two test-wiring details, which the builder takes from the existing files:
  - how leak-audit.mjs names A's session for the `mark_live` aim (which persona key it calls with); the entry follows the
    file's existing `aim` pattern;
  - how flow-live binds c14's and a2's `start_work` to S's hook session; flow-h8 calls MCP with the hook header (`mcpH`).
- A Work OS design note of 14 Dec, if one exists. This plan works from the State line and the brief (review 2 found none).
- That the backup user in `/etc/work-os/backup-env` may read `projects`. It dumps the whole database (hosting.md:590), so it
  should.
- How often a session gets a new token for the same record. This is inferred from lib/agent-sessions.ts:109-110 and the
  start route's `createAgentSession` with `identity`; the plan no longer depends on it (`productionFor` is compared with
  `wos`).
- After `start_work` moves a session to B and a compaction keeps B (`keepsPlacement`), the marker guards A's folder on B's
  config, as today, so a push to A's remotes is then not a production action for the hook. This is pre-existing (Option A,
  22 Nov) and not changed here; it is worth its own look.
- The Lanes check (hook-post-tool.mjs:49-54) compares the record id with a hash of the kept token, and `ans.project` with
  the marker's `project` by name. `fetchCopy` (:57-58) is passed the answer's project name. All pre-existing, not changed
  here (6.1).
- That an old hook's `mark_live` from a `wos_`-key client is `noKey`. Traced for the OAuth client: `sessionInput` injects
  nothing for a tool missing from the old `WORK_OS_TOOLS`, so the server answers `NO_SESSION_ID` (server.ts:844). The
  resolver's path for a `wos_` key without an id was not traced; review 4 says it is the same refusal. Either way nothing is
  stored, because there is no record.

## Review answers

### Review 5 (16 findings: 7 for Part 1, 9 for Part 2)

Every finding was checked against the code at 041f71f. All were taken; none was rejected. Where one was worded
differently or widened, it says so.

Part 1:
- **3 (owner strings): confirmed** (tests/e2e/lib.mjs:132 makes "E2E Owner"; flow-h8.mjs:99 expects `owner === 'E2E'`;
  production.ts:146-147 takes the first name; production-setting.tsx:36 says "Set by you"). Taken with the seed's first
  name in c10 and a2, and section 7 names the owner. Widened: "you" for the viewer who set it covers the chat line too
  ("said in chat by you"), so both ways of setting read alike; `ProductionView` gains `byMe`, and 8.2 says what Om and
  others see.
- **5 (`open`): confirmed** (production.ts:147). Taken in 6.4.2, sections 3 and 4, the HANDOVER line and replay b.
- **9 (the full sentence): confirmed** at docs.ts:479. server.ts:2385 words it a little differently ("... or a production
  command: kind approve, ..."), so 6.4.5 gives each place its own full replacement.
- **12 (`v.off`): confirmed** (production-view.ts:9). Taken in 6.4.2.
- **13 (What's new): confirmed** (whats-new.ts:13-18). Taken in both parts. `where` also uses the neighbours' `›`. Part
  2's line says the project's owner turns it off, not "you", because members read it too.
- **15 (data attributes): confirmed** (flow-nudges.mjs:179; flow-h8 :213-246). Taken in 6.4.4, with `data-part="production"`
  too; the Select gets `data-production-live`, which 6.4.6 uses.
- **16 (ARCHITECTURE yes): confirmed** (ARCHITECTURE.md:32). Taken: Part 1 always adds its sentence, so it has 22 files
  (23 with the guard); 6.3 q4, 6.4.1, 6.4.7 and 6.5.1 say so.

Part 2:
- **1 (hook-h8): confirmed** (:271 brief has `id: 'p1'`; :360, :496). Taken as worded; 6.5.1 lists the file (29 files).
  Also checked: its fake release answers carry no `projectId` (:280-282), and :326 (`project === 'Demo'`) still holds.
- **2 (replay state): confirmed** (c8a ends live; c2 needs unset; c8b's "after c8a has set it Not live" was a v4
  leftover). Taken: c1 to c4 on "Live Six" from a new 7.2 setup; c8b sets Not live first.
- **4 (600 cut): confirmed**: the owner's text with a real url measures 703 characters (`node -e` on the 6.5.3 wording).
  Taken: 1,000, and a hook-live case.
- **6 (release order): confirmed, and rewritten from the real process.** Actions is locked over billing (WORK-STATE.md
  Next 15), so releases are PC builds: sign on Windows with `--out-dir`, `build-artifact.sh` puts the signature into the
  tarball as `.next/worker-signature.json`, upload to `manual-builds`, deploy (hosting.md:471-498;
  worker-signing-key.mjs:10-14). The signature is part of the build that carries the server, so no step waits for a
  deploy. v5's "sign only after the deploy", and review 4's answer to finding 6 below ("closed by signing after the
  deploy"), are replaced: the window is closed because a worker takes only the bundle its server serves (build.mjs:29-31,
  lib/worker-bundle.ts:29-40). The Actions path (commit `worker/bundle/signature.json` before the master merge) stays for
  when Actions runs again. The repo-run sentence is added as worded, plus the rollback window (no downgrades,
  launcher.md:35). 5.9, risk 18 and 6.5.1 changed with it. Also found from it: Part 1's build must be signed too, or
  every downloaded worker reports "not signed" (6.4.1).
- **7 (forged marker): confirmed**: with Part 2, a marker `projectId` forged to a not-live placement makes the hook pass
  (6.5.4 step 3). Taken in section 4 and risk 3, as worded.
- **8 (name comparisons): confirmed** at hook-copy.mjs:60, hook-post-tool.mjs:15 and :51, and hook-pre-tool.mjs:56.
  Taken in risk 17, 6.1 and the section 2 row.
- **10 (refusal words): confirmed** (tests/words-check.mjs:14-21 scans lib/mcp and named files, not
  lib/data/production.ts). Taken: `markLiveText` in docs.ts; `markLive` returns codes.
- **11 (no record): taken** in rule 1.
- **14 (c17): taken** (c17 is a Part 1 replay).
- **17 (scope and ToolName): confirmed** (scope-check.mjs:3, :33; agent-sessions.ts:117; docs.ts:54, :193). Taken in
  6.5.2 and 6.5.3.

Found in the end-to-end read (fixed):
- Replay d ran the migration and the rollback on the shared e2e organization, so it would have changed other replays'
  projects ("Off One" to `live: 'no'`, c10's refused unset project to `live: 'yes'`, and the rollback unsets `live` on all
  of them). d now runs in an organization of its own, and every run passes `--org`.
- c10's fail-on-dev label ("a member's widening ...") put an apostrophe inside a single-quoted JS string, which does not
  parse. Reworded.
- flow-h8 :241 expects the off summary "none"; the not-live summary is "Not live". 6.4.6 says so.
- "Live Four" (c14) was never made; the 7.2 setup makes it. c13 now names its project and why its refusal holds there.
- The sheet takes the view a save returns (production-setting.tsx, `onSaved(r.data)`); 6.4.4 now says so, so the stale
  check does not refuse flow-h8's second save in one pass.

Checked and unchanged: no other replay starts from a state another one leaves. hook-live's `owner: 'Om'` strings are fake
answers inside a unit test, not the e2e seed.

### Review 4 (12 findings and two side notes)

Every finding was checked against the code at e2ea9f5. All were taken; none was rejected.

- **1 (projects compared by name): confirmed and taken, then widened by the search the brief asked for.**
  - The evidence: the marker keeps `r.project.name` (hook-session-start.mjs:30), and the brief carries `project.id`
    (server.ts:648). `updateProject` renames for any actor (projects.ts:459-465). Names are unique only per viewer
    (`assertNameFree` :153-159, `assertPlacementFree` :549-560, `findProjectDoc`/`narrowest` :128-143).
  - Taken: the marker keeps `projectId`, paired with `project`. Every production answer carries an id (`projectId` on the
    release and `mark_live` answers, `productionProjectId` on the prompt answer). The hook compares ids only, and a marker
    with no `projectId` acts as today.
  - The section 2 "which project" row, risk 16, the ARCHITECTURE sentence, the hook-live rename and same-name cases, and
    flow-live c14 now use ids.
  - Widened, from the whole-plan search for names used where an id is needed:
    - (a) `releaseDeny`'s `ask {project: "<name>"}` (hook-release.mjs:326) and `attendedNote`'s `save_state {project:
      "<name>"}` (hook-pre-tool.mjs:353-356) send a model to the narrowest project of that name. `ask` and `save_state`
      resolve through `resolveProject` -> `findProjectDoc`, where an id wins (needs.ts:253, states.ts:226,
      projects.ts:218-226). Both texts now pass the marker's id.
    - (b) The elsewhere text's `start_work {project}` passes the id too (finding 7).
    - (c) The prompt refresh now writes the new name into the marker's `project`, so texts follow a rename.
    - (d) The Lanes check's `ans.project === m.project` (hook-post-tool.mjs:49-54) is the same flaw in code this plan does
      not own; it is recorded in 6.1 and 9.
  - Nothing else in the plan compares or keys by name: `said.projectId`, `takeSaid`, the owner test (`ownerId`) and the
    placement are ids.
- **2 (flow-h8): confirmed and taken.** :100 compares keys with `'allowed,open,owner'`. It becomes
  `'allowed,open,owner,project,projectId'`. The variants loop (:192-193) clicks "Use the default" (:244-248) on each light
  pass, so without it the project would end Not live and :214 would fail later. Taken: a `rawDb` reset at the end of each
  light pass (6.4.6).
- **3 (too big for one builder): taken.** 6.4 and 6.5, each with its files (21, or 23 with the row; and 28), steps, replays
  with a fail-on-dev line for each (7.1, 7.2), assertion changes, docs, What's new entry and a safe-alone line. One change
  to the review's split: the server half of the header fix (finding 6) goes in Part 2 with the hook that sends it, because
  only that hook makes the header mean anything. Added for Part 1: replay c17, so that Part 1 has its own replay of the
  prompt answer.
- **4 (the ask on a placed start): confirmed and taken.** A placed start gets `hook ?? prev?.hook` and `viaHook: false`
  (server.ts:1519, :1527). Taken with `reach: a.viaHook === true`, a fact the server already holds, so there is no new
  decision. The yes is worded "your person's yes in chat or <owner>'s answer to a release Need" (6.5.3). The old section 9
  item about the header is replaced by this fact (section 1).
- **5 (`run.prod`): confirmed and taken** (set at :380, cleared only at :385, read by `timeoutAnswer` :432). The not-live
  pass clears it (6.5.4, hook-live).
- **6 (false feed row on B): confirmed** (production.ts:140-144 writes the row before it answers; body strict at
  route.ts:30). **Taken with the header fix**: `x-work-os-project` from the marker's id. `checkRelease` answers `elsewhere`
  before the grant and the feed row, and old servers ignore the header (5.13). Replay c14 checks for no feed row with an
  open grant. The remaining window, a new worker meeting a Part 1 server, is closed by signing after the deploy (6.5.5,
  risk 18).
- **7 (elsewhere text): taken**, with `start_work {project: "<marker id>"}` instead of the name (finding 1), and the other
  project's name cleaned like `proj` (hook-release.mjs:324).
- **8 (agent text outside words-check): confirmed** (tests/words-check.mjs:14-21 does not scan lib/production-view.ts; docs.ts
  has no imports). **Taken, with one change**: `productionAskText` in docs.ts takes `summary` as a string made by
  `productionSummary`, rather than the raw lists. Joining the lists in docs.ts would copy the one maker of that phrase, and
  the summary holds names, not Words. production-view.ts keeps only page and sheet lines.
- **9 (dry-run flags): taken** (6.4.3). Without `--before` the dry run says the newer count is not known; replay d passes
  `--before`.
- **10 (the owned-question yes): taken as the lead's note says** (6.3 q4, section 2, 6.4.1, 6.4.7).
- **11 (import cycle): confirmed** (agent-sessions.ts:9, presence.ts:8, projects.ts:21) and **taken**: `await import` for
  `takeSaid` and `placementOf` inside `markLive` (6.5.2, 5.12).
- **12 (a member's save that adds a remote stores a fixed list): already in 6.1.**
- **Side note, the old hook's `mark_live`: confirmed and fixed.** An old `WORK_OS_TOOLS` lacks it, so no id is injected and
  the call is `NO_SESSION_ID` (server.ts:119, :844). The text in 6.5.1, 6.5.5 and section 3 now says so.
- **Side note, leak-audit's control call: taken.** It reads `productionAt` and the code remotes through `rawDb` before the
  call (6.4.6).

Also found in this pass:
- The session-title merge (4bee5ee) landed after v4's base. The prompt answer now carries `name`, which 5.7 now says, and
  the anchors in six files were refreshed.
- `postAgent` takes no extra headers (hook-lib.mjs:545-551), so 6.5.4 adds an optional argument.
- Signing the Part 2 worker before the server deploy would reopen finding 6's false row; 6.5.5 orders it.

### Review 3 (13 findings, taken in v4)

Section numbers in this answer and the two below are v4's: v4's 6.1 to 6.7 are now spread over 6.4 and 6.5, and 6.8, 6.9
and 6.10 are now 6.1, 6.2 and 6.3.

Every finding was checked against the code at 56cba94. All were taken; 1 widened, 12 taken (it was optional).

- 1 (a session placed on another project loses its guard): confirmed. `placeSession` -> `touchIdentity(identity,
  {projectId})` (placement.ts:44-55), called by `start_work` at server.ts:1526; the marker's `project` and `production`
  only from `briefMarker` (hook-session-start.mjs:30); the release route judges `session.projectId`. Taken as written:
  `checkRelease`'s not-live answer is `{allowed: false, live: false, project, owner}`; `productionBlock` passes it only for
  the marker's project; the prompt answer carries `productionProject` and the hook applies it only for the marker's
  project; section 1, 6.9 risk 16, replays b, c14, hook-live; `mark_live`'s answer and description name "the project this
  session is on now". Widened, from the search the brief asked for (every answer that assumed marker project = placement):
  (a) the release route's **allowed** answer has the same flaw today (an answered release Need on B opens a push to A's
  main), so every release answer names its project and the hook refuses any answer about another project, with its own
  text, because the existing refusal tells the agent to ask a release Need on A that the route would never read; (b) the
  not-live answer comes after the grant check, so an old hook can still pass through an answered Need, as today; (c) the
  ask in the brief names its project, and tells the model to call `mark_live` while the session is on it; (d) said
  records already carry the token's placement and `mark_live` judges the same placement, so they agree with each other
  (checked; no change); (e) the post-tool update already compared `answer.project` with the marker's (kept). (v5: every
  one of these comparisons is now by id, review 4 finding 1.)
- 2 (import cycle): confirmed: hook-lib.mjs:9 imports `WORK_OS_TOOLS` and reads it while loading (:42); `onWorkOsServer`
  needs `hookBase` (hook-lib.mjs:501); hook-work-os-tools.test.mjs:18 loads hook-work-os-tools.mjs first. Taken (6.5, 5.12,
  hook-live).
- 3 (`.live` tests in app/): taken: `productionForm` in lib/production-view.ts (6.1, 6.4, unit test).
- 4 (the ask tells a member they can mark it not live): confirmed against the owner rule (6.1). Taken: `productionOffLine`,
  `owner` and `mine` from `productionForBrief`'s one read, "at most 120 characters of their words" (6.3, replay a). (v5:
  the off line is worded in lib/mcp/docs.ts, review 4 finding 8.)
- 5 (unlisted test changes): confirmed at hooks-install.test.mjs:53, :99 and flow-h8.mjs:211-248. Taken (6.6). Also found:
  flow-h8.mjs:229 changes too (the stored setting gains `remotesFromCode: true`).
- 6 (post-tool update after a new token): confirmed in code (record id = `idOf` of the first token's hash,
  agent-sessions.ts:42, :109; a later token keeps the record, :110; `productionFor` would be `requestContext().sid`, the
  record id, server.ts:780). Taken: compared with the marker's `wos`. The same mismatch exists today in `holdsNowFor`
  (hook-post-tool.mjs:44-48), left to its owner (6.8, 9).
- 7 (rollback window, roll-forward): taken (6.2 step 4 and roll-forward, hosting.md runbook, replay d).
- 8 (post-tool union): taken (`productionUnion`, 6.5, section 4, hook-live).
- 9 (branch case): taken (`branchInQuote`, 6.3 rule 2, c13).
- 10 (any member save on a live project): taken (6.1, `productionForm.saveAllowed`, 6.4, c10, the table in 6.1).
- 11 (replays): taken (d after the rollback; c15 for the old shape and null; c14 from 1).
- 12 (stale sheet): taken: `seenAt` and `seenCode` in the input, checked in `setProduction` before the member rules
  (6.1, 6.4, c16).
- 13 (migration filters): taken (`'production.off': {$ne: true}` on the 'yes' update, `true` on the 'no' one; the dry run
  counts projects with no `createdAt`).

Found in that pass (fixed): the release refusal's "Call ask" text is a dead end for a moved session (now the elsewhere
text); during the worker rollout an old hook refuses on a not-live project until its next start (6.5, risk 8; more
guard). Found and left (9): after a move and a compaction the marker takes the placement's project, so the folder's own
remotes are not guarded (pre-existing).

### Review 2 (15 findings, taken in v3)

Every finding was checked against the code. All were taken; 1 with a changed order, 13 placed in the owner.

- 1 (rollback then roll-forward turns guarded projects off): confirmed (the old app, production.ts:111, writes only
  `production` and `productionBy`, so a kept `live: 'no'` outlives the person's "Use the default"). Taken: the rollback
  writes `off` on every `live: 'no'` and then unsets `live`, `productionVia`, `productionAt`, `productionQuote` everywhere;
  the roll-forward runs `--apply` again (6.2, replay d, hosting.md). Changed: the script runs **before**
  `sudo work-os-deploy --rollback`, not after. Run after, the same "Use the default" in the old app on a still-`live: 'no'`
  document would be undone by step 1; run before, the new code reads the rolled-back data exactly as the old code will.
  Also: revert master, or the 03:00 timer redeploys (5.10).
- 2 (member narrows on an unset project): confirmed (`cleanProduction` accepts any lists, :72-92). Taken (6.1, 6.4, c10).
- 3 (leak-audit): confirmed (:755-764 tools/list, :1510 `null`). Taken (6.6, section 7).
- 4 (unconditional header and sheet text): confirmed (production-setting.tsx:30, :66; owner at production.ts:162). Taken:
  `rule` and `sheet` from `productionLines`.
- 5 (the app freezes the remotes): taken (`remotesFromCode` from the app, c11). The refresh in `updateProject` is a separate
  conditional update (`refreshCodeRemotes`) for any actor, not only a person: an agent's change that adds a remote would
  otherwise leave the stored list stale too, and the filter keeps it off a person's concurrent save.
- 6 (projects made after the deploy recorded as kept): confirmed (`createdAt` is required, db.ts). Taken: `--before`
  (6.2, d, section 8).
- 7 (stale read in `markLive`): taken (rule 7 filter, c12). The same filter is added to `setProduction`.
- 8 (`#code` link): confirmed (page.tsx:74 defaults to overview; :208 uses `?tab=info#code`). Taken.
- 9 (one-word answers refused for a false reason): taken (`quoteOk` in schema and hook, ask text, c13).
- 10 (not live to live remotes): taken, for unset too (rule 7): every case adds guard.
- 11 (server.ts would answer "ask"): taken: `productionForBrief` answers `ask`, projections widened (:96, :121), owners
  pattern covers `'unset'`.
- 12 (`said` skips the budget): confirmed (presence.ts:347 list; route :119-120). Taken: `said` in that list, stored after
  `reserveAgent`.
- 13 (builder and slot sessions asked): taken, decided inside `productionForBrief` from the session record (`row.parent`,
  `row.slot`), so server.ts answers nothing; whether a builder's hook start carries them is not checked (9).
- 14 (quote shown to members): taken: 120 characters, sheet only, tool description says so.
- 15 (unguarded until the next prompt): the post-tool marker update taken (6.5): Work OS server only (`onWorkOsServer`,
  moved to hook-work-os-tools.mjs; v4 moves it to hook-lib.mjs instead, review 3 finding 2), no subagent, own project,
  `productionFor` equal to this session, never null, so another MCP server's `mark_live` cannot narrow the marker.

Found in the final pass (fixed): the rollback order above; `setProduction` writes with a filter on what it read; no write
may carry a stored `off` into a new `production` (old code after a rollback would read it as off, 6.9 risk 15); the 03:00
timer after a code rollback; the old code's freeze of follow-the-code remotes during a rollback (counted, shown to Om,
6.2); the kept-setting race with `update_project`, unchanged from today and never looser (6.8).

### Review 1 (16 findings, taken in v2)

- Preamble (supabase only with targets; "every project gets a guard" overstated): taken in section 1 (hook-release.mjs:304).
- 1 (a session can guard less): taken as never-looser (6.3 rule 7, 6.9 risks 2 to 5, 6.10 q3, replay c9, section 4's
  closing paragraph). Confirmed: `shellDeny`/`pathDeny` act only for dispatched runs (hook-pre-tool.mjs:301-305).
- 2 (freezing the default): taken. The migration writes no list. For `mark_live` on an unset project with nothing stored,
  "keep following remotes" is done with `remotesFromCode: true` beside the remotes written out at the time, instead of a
  `production` with no remotes: the old code (after a rollback) reads `p.production.remotes` directly (production.ts:47,
  production-view.ts:11) and would break on a missing list; `productionKeptOnCodeChange` covers the flag too.
- 3 (screen says less): taken (6.4, `productionLines`, `productionReach`; the ask no longer says "main or master" by itself).
  (v5: the reach clause is worded in lib/mcp/docs.ts from `productionSummary`, review 4 finding 8.)
- 4 (rollback): taken in v2; reworked in v3 by review 2 finding 1.
- 5 (`project` argument): taken; `placementOf(s, identity)`.
- 6 (`WORK_OS_TOOLS`): taken; confirmed hook-lib.mjs:42, hook-work-os-tools.test.mjs:41.
- 7 (strip-types): taken; confirmed by running the import (5.8).
- 8 to 15: taken as written (8: 6.4 and replay c10; 9: rule order; 10: `quoteIn`; 11: `productionQuote`; 12: no ask when
  dispatched; 13: 6.5 and 6.7; 14: replays b, c3, hook-live, `productionForBrief`; 15: `productionPatch`).
- 16: taken; worker/README.md names no hook file (grep for `hook-` finds none), so that item and the docs line are gone;
  section 8 uses the read-only backup user.
