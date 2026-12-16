# Continuing sessions take their Work OS name (plan v2, 15 Dec)

Om (15 Dec): "continuing sessions don't rename themselves even if they have the name in Work OS".
v2 takes the plan review's 7 changes (stale title wins on resume, no AI titles handed out, the event route step,
template headings, the flow-pickup assertion, desktop scope, docs).

## Seen on production

Om's report: a session he resumed or picked up kept Claude's own title although Work OS showed its name. No log
pulled; the replays below reproduce each path on dev.

## Cause

1. One nudge only: `nameNowLine` (lib/mcp/server.ts:540-543), added to `sessionNote` (:672) only when this call takes
   a handover (`taken`, lib/data/handovers.ts:135, :172). Resume, /clear, compact, a repeated pick_up and a pick_up while
   the writer is busy get nothing. A fresh startup auto-takes the newest handover during SessionStart, so a later
   `/transfer pick up <id>` finds it taken and gets no line.
2. No brief carries the name Work OS holds (`row.label`).
3. Claude Code 2.1.332 hooks can set the title (`hookSpecificOutput.sessionTitle` on SessionStart and
   UserPromptSubmit); Claude Code saves it to the transcript as a `custom-title` record and skips a title equal to the
   current one. Nothing under worker/ sends it.
4. Key path (no worker, WORK_OS_KEY): SessionStart sends `title || aiTitle` as start_work's `label`
   (worker/hook-session-start.mjs:94, :106; `labelFor`, server.ts:514), so Claude's AI title becomes an explicit name.
5. Worker path: every SessionStart sends the transcript's newest `custom-title` as `title`, stored as labelSource
   `title`, last written wins. Once the hook sets titles, a stale transcript title can overwrite a newer held name
   (hook set X, start_work later set Y, session ends before its next prompt, resume sends X: Y is lost).

## Questions touched (docs/ARCHITECTURE.md)

- "What does a start say?" (ARCHITECTURE.md:17): the brief reads the label of the row `registerPresence` returns
  (server.ts:563). No new owner.
- "Where does a stored fact come from?": the label sources (`title`, `label`, `forced`, `ai`, `fallback`) stay as they
  are; the new `titleSeen` is a hook fact about the transcript, written only from the hook's report.

## Entrances

- SessionStart: startup (incl. the auto-take of a handover), resume, clear, compact.
- MCP start_work `label` mid-session; start_work `pick_up` (taken, again, writer busy).
- The key path: no prompt events, so a name set mid-session lands at the next start only.
- Teammates: Claude Code itself ignores hook titles for them; subagents get no SessionStart.
- Dispatched rows: forced label; the hook sets it like any other.
- A session moving to another project: each project row has its own label; the SessionStart folder lookup writes the
  transcript title onto that row (keep: rule 1 below applies there too).
- MCP-only sessions (no hook): only the text line.

## Facts

- Claude Code 2.1.332 accepts `sessionTitle` on SessionStart and UserPromptSubmit, writes it as `custom-title`, skips an
  equal title, ignores it for teammates, and /clear resets the current title (binary, read by the plan review).
- worker/hook-identity.mjs:37-38 and lib/data/presence.ts:163-165, :236-243: a custom-title becomes labelSource `title`;
  Claude's AI title never replaces an explicit name.

## Outside assumptions

- Not checked: after Claude Code's /clear reset the transcript holds no custom-title. The prompt hook's one retry of the start's name (marker `titleTry`) relies on it and runs only when the transcript has no title.

- The desktop app's Code tab honours `sessionTitle` as the CLI does. Not probed; this plan is scoped to the CLI. After
  release the lead checks one desktop session and reports.

## Decisions

- When the person /renamed and Work OS holds another name: the one set last wins.
- Hook titles also show in the desktop app's list: fine.

## Build

1. Brief: `startWorkBrief` (lib/mcp/server.ts) returns `name: { label, source }` from the row `registerPresence`
   returns, only when the source is `title`, `label` or `forced` (never `ai` or `fallback`).
2. A stale title never wins: store on the row `titleSeen`, the last `custom-title` the hook reported. The start route
   and `setIdentity` apply a reported `title` as the label only when it differs from `titleSeen` (a new /rename by the
   person); either way `titleSeen` becomes the reported value. Same rule on every project row the folder lookup touches.
3. worker/hook-session-start.mjs: when the brief has a name and the transcript's current title differs, answer
   `hookSpecificOutput.sessionTitle` with it, for every source.
4. app/api/agent/event/route.ts (answer at :129-153): after `setIdentity`, add the label of the token's placement row
   (same source filter as step 1) to the answer of a `prompt` event. worker/hook-user-prompt.mjs sets `sessionTitle`
   when that name differs from what the hook last set, and keeps what it set in its marker so it never repeats.
5. `nameNowLine` stays for MCP-only sessions and names the held name when there is one; its "CLI: ask your person to
   /rename" text changes to say the hook sets the title where a hook runs. Check lib/mcp/docs.ts and the Orders text
   for the same wording.
6. Key path: send only the person's `title` (custom-title) as the label, never `aiTitle` as an explicit label.
7. Worker release is signed (docs/ops/launcher.md "Self-update"); server ships first; old workers ignore the new field
   and a new hook on an old server gets no name and does nothing.

## Replays (commit first, fail on dev)

- worker/test/hook-identity-flow.test.mjs (stub server):
  a) brief carries a stored name; SessionStart with source resume, clear, compact and no custom-title answers
     `sessionTitle` with it; an equal title answers none;
  b) a prompt event whose answer carries a new name sets `sessionTitle` once, the next prompt does not repeat it.
- tests/e2e/flow-pickup.mjs: name a session by start_work `label`; start the hook route again with source `clear` for
  the same process; the brief's new `name` field carries the stored name. The existing :70 assertion (no name line
  after compaction) stays as it is.
- Stale title (new e2e check in flow-pickup.mjs or sessions-state.mjs): transcript title X reported once, then the held
  label set to Y by start_work, then a start with source resume reporting title X: the row and the brief say Y.
- Key path: SessionStart with an aiTitle and no custom-title does not overwrite a held explicit label.

## Docs

docs/HANDOVER.md section 12 (Claude Code hooks; check the section name) and docs/ops/launcher.md where the worker
hook behaviour is described; lib/mcp/docs.ts wording of the name line; one What's new entry, id `session-takes-name`,
"Resumed and picked-up sessions take their Work OS name".
