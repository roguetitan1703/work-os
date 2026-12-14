# Groundwork: step 1 fix (messages read only when printed)

22 Nov 2026. Plan v2, also Work OS note 4b730fb394. It is built first, on builder-b, before [groundwork.md](groundwork.md) S1.

Plan review: build. No separate review of v2: v2 answers v1's review 237ddf095e, and Om closed plan and review rounds on 22 Nov (Decisions "cut token use" and "planning closed": build v2 with Sonnet, one diff review before the merge). Recorded by the lead, 14 Dec, when Groundwork resumed on Om's go.


**Design in one paragraph.** This version replaces the plan in note 4b730fb394 v1, which got "change" in review 237ddf095e. The start brief stops marking messages read when the request comes from a hook of protocol 6 or newer. Delivery (`deliverFor` / `applyAck`) hands those messages over at the next prompt or tool batch, or wakes the idle session. On the key path, the model reads them itself with `message_status`. Nothing new is printed at start, so the start path gets no delivery, no ack and no extra text against the size cap. A message is "delayed, not lost": in the worst case it comes about 20 s later, with the next tool batch.

The decision comes from one fact: the `X-Work-OS-Hook` header of the request that asks for the brief. `startWorkBrief`, the owner of "What does a start say?", reads it itself from the request context. Old hooks (protocol 5 or lower) keep today's behaviour. A new hook talking to an old server prints the brief exactly as today, because it acts only when the brief says `markedRead: false`.

I read the code at builder-b d57bbbf (D:/Work/Delpat/projects/Om/wos-b). I ran no tests.

## 1. Case

Replay check 3 in `tests/e2e/replay-no-sid.mjs`. The failing line is `:99`, `check('3: a message sent to S is delivered to S by the hook', /REPLAY-ONE/.test(out1), …)`. The lead reports that it fails on builder-b d57bbbf; I did not run it. The chain, read from the code:

1. SessionStart in a folder no project owns. `unfiledAnswer` writes the marker with `unfiled: true`, and the no-project token is kept (worker/hook-session-start.mjs:46, :99).
2. Check 1 places S on project P through MCP start_work (the step-1 fix in d57bbbf). Nothing clears `m.unfiled` in the marker.
3. On the next prompt, `unfiledStep` calls `refile` (worker/hook-user-prompt.mjs:42, :21). `refile` calls `agentStart` with the kept token (hook-session-start.mjs:133). The start route takes P from `placementOf` (app/api/agent/start/route.ts:210) and builds the brief (:240).
4. `startWorkBrief` calls `messageData.inbox` with reader key `userId:sid` (lib/mcp/server.ts:594). `inbox` marks every listed unread message read (lib/data/messages.ts:579-583).
5. `refile` keeps only the project name (hook-session-start.mjs:135-138), and the hook prints only "Filed under …" (hook-user-prompt.mjs:22).
6. The `postEvent` after it (hook-user-prompt.mjs:46) reaches `deliverFor`, which finds nothing unread (lib/data/deliver.ts:160).

Result: REPLAY-ONE is marked read and never reached the model.

The same cause shows anywhere a brief is built and then not printed whole: refile, `plainStart`, `startCheck`, more than 5 unread (`frameInbox` prints 5, hook-lib.mjs:428, while `inbox` marks up to 15, server.ts:594), and a Messages section dropped as "Left out to fit" (hook-session-start.mjs:227-233).

## 2. Questions touched

| Row in docs/ARCHITECTURE.md | Owner | This work |
|---|---|---|
| Did the text reach it, and will it wake? | `deliverFor`, `applyAck` (lib/data/deliver.ts) | **Uses the owner.** For hook sessions, `applyAck` (deliver.ts:228) becomes the only place a message is marked read. The start brief stops being a second reader for them. `deliver.ts` itself is not changed except its header comment. |
| What does a start say? | `startWorkBrief` (lib/mcp/server.ts); the hook reshapes it in `formatBrief` | **Changes the owner.** `startWorkBrief` reads the request's hook protocol from `requestContext().hook` and decides whether to mark. Its `inbox` object always gains `markedRead: boolean` (one shape whichever way the session started). `formatBrief` prints unread messages as ids only when `markedRead === false`. This row is not guarded, so `tests/owners.json` does not change. The row's text stays true, so it is not edited. |
| Which session does this call belong to? | lib/session/resolve.ts | Not touched. The key path's reader key is settled in section 3, row 3. |

No new question.

The optional `markSeenFor\(` pattern from plan v1 is **dropped**. Every remaining `markSeenFor` call is a legitimate read:

* `applyAck` (deliver.ts:228)
* `inbox` for the MCP start_work answer, which is the print (messages.ts:582)
* `readMessage` (messages.ts:696)
* `unreadAddressed` (messages.ts:714)

A pattern would only lock those into a baseline.

## 3. Entrances

Every path that builds a start brief or marks a message read.

| # | Entrance | Where | Covered? |
|---|---|---|---|
| 1 | Worker SessionStart: startup, resume, clear, compact, by device key or kept token | hook-session-start.mjs:97 → `agentStart` (hook-lib.mjs:591) → `postAgent`, which sends `hookHeaders()` (hook-lib.mjs:457, :525) → start route :160-162 (the header is put in the request context) → `startWorkBrief` :240 → server.ts:594 | **Covered** (steps 1-3). Not marked. `formatBrief` lists ids only. The text comes with the first prompt (event route :143-151), or the SessionStart idle wait wakes the session (row 12). |
| 2 | Dispatcher-started sessions | Same route as row 1 | **Covered** (row 1). |
| 3 | SessionStart, key path (`WORK_OS_KEY`; no worker, or the worker gave no brief) | hook-session-start.mjs:105-111 → `mcpCall('start_work')`, which sends `hookHeaders()` (hook-lib.mjs:499) → mcp route `app/api/mcp/[[...key]]/route.ts:181-182` puts `hook` in the request context → server.ts:1487 → `startWorkBrief` | **Covered** (steps 1-3). Not marked. The brief lists ids and says "read each with message_status {id}". The key path has no token and no events, so delivery never reaches it; the model's tool call is the print, and `readMessage` (messages.ts:696) marks it then. **Whose seenBy:** a static `wos_` key with no session gets `how: 'none'` (lib/session/no-id.ts:16-17), so start_work makes `sid = randomUUID()` (server.ts:1461). The reader key is `userId:‹that id›`. `briefMarker` keeps it as `wos`, and the pre-tool hook puts that same id on the model's later calls (hook-pre-tool.mjs:165, :173). Read and mark therefore use one key. What can be unread for such a fresh row: legacy messages (no `seenBy`, status `unread`; messages.ts:503) and label (`toSession`) messages. Nothing older that was addressed to the person (messages.ts:506-508). |
| 4 | refile, worker path (**the case**) | hook-session-start.mjs:133-138 → start route | **Covered** (step 1). Not marked. The same prompt's `postEvent` (hook-user-prompt.mjs:46) delivers it. If refile used the budget (`REFILE_MS` 2 s against a deadline of 2.3 s, hook.mjs:55), `postEvent` returns without posting (hook-lib.mjs:268-269), and the next tool batch delivers. Delayed, not lost. No hook change. |
| 5 | refile, key path | hook-session-start.mjs:145-150 drops the brief `k` | **Covered** (steps 1, 3 and 4). Not marked. `refile` returns the unread ids, and the prompt hook prints them on the "Filed under" line. |
| 6 | `plainStart` (old-server fallback of `renewToken`, called inside `postEvent`) | hook-lib.mjs:624-635, called through :271 and :672 | **Covered by step 1 alone.** The brief it asks for is not marked, and the `postEvent` it returns into goes on to post the event with `deliver: true` (hook-lib.mjs:274-291), so `deliverFor` hands the message over in that same prompt. Plan v1's step 5 is dropped. |
| 7 | `startCheck` (`node worker.mjs hooks check`) | hook-session-start.mjs:261, `postAgent` with the device key and the protocol-6 header | **Covered by step 1.** The brief is built and only the project name is returned. Nothing is marked any more, including legacy messages (review finding 12). An old installed copy keeps today's behaviour. |
| 8 | MCP start_work called by the model itself (OAuth or key; no `X-Work-OS-Hook` header) | server.ts:1487 | **Left as is.** The tool answer goes into the model's context: it is the print (`messageOut` cut at 500, server.ts:660). Note: on the *placed* path, `args.hook` is set from the row (`prev?.hook ?? 5`, server.ts:1480). Step 1 must not use `a.hook`; it uses the request header, which the model's own call does not carry. A model call therefore still marks, and it shows what it marks. |
| 9 | start_work `pick_up`, and `closeLeftBehind` (both move unread messages before the brief) | server.ts (pick_up); start route via `placeSession` | Covered as row 8 (MCP) or rows 1 and 4 (hook). Moving a message does not mark it. |
| 10 | `message_status` with no id (`unreadAddressed`) and `message_status {id}` (`readMessage`) | messages.ts:714, :696 | **Left as is.** The tool answer is the print. |
| 11 | Delivery: prompt, tool batch and stop events (event route :128-151), and the wait route | deliver.ts:150-236 | The owner. Unchanged. |
| 12 | The SessionStart idle wait (`wait` on SessionStart, asyncRewake) | hook-lib.mjs EVENTS :52; hook-wait.mjs | **Consequence, accepted.** On resume or /clear, a message addressed to this session that may wake it (`wakeWorthy`, deliver.ts:44-50: any kind, directly addressed, chain below 2) used to be marked read by the brief. Now the idle wait hands it over and wakes the session, as for any message that arrives while it is idle. Capped at 6 wakes an hour (`AGENT_PER_HOUR.wake`). A compaction start is working (briefMarker presence `working`), so the wait does not wake it (hook-wait.mjs `working`). The What's new entry says so. |
| 13 | Installed hooks of protocol 5 or lower | Header ≤ 5 | **Left out, by design.** The server marks as today and the old `frameInbox` prints as today, so there are no duplicates and no stuck leases (review finding 5). Their loss stays until the copy is updated. |
| 14 | Hook of protocol 6 against a server without this change | The server ignores the header and sends no `markedRead` | Covered: `formatBrief` prints bodies as today, because it acts only on `markedRead === false`. |

The decision is made from facts the server holds: the request header, read in one place (step 1). No caller kind is tested. A client that sends the header falsely only keeps its own messages unread, which is the safe direction.

## 4. Facts

* **Hook protocol:** the `X-Work-OS-Hook` request header, set by the hook code (`hookHeaders`, hook-lib.mjs:457) and parsed by `hookHeader` (lib/request-context.ts:84). The start route (:160-162) and the mcp route (:181-182) put it in the request context.
* **`inbox.markedRead`:** computed by `startWorkBrief` from that header.
* **Ids listed by the brief:** `messageOut`'s `id` and `unread`. `unread` is computed by `isUnreadFor` before any marking (messages.ts:571-572).
* **Read state (`seenBy`, status):** written by `applyAck` (deliver.ts:228) from ids the hook sends. The hook takes those ids only from the server's `deliver.ids`, `deliver.needs` and `deliver.orders` (hook-lib.mjs:395-396), and `applyAck` ignores any id that was not offered (deliver.ts:213-215).
* **Marker `ack`:** the same server ids.
* Nothing comes from text a model typed.

## 5. Outside assumptions

1. **Claude Code puts the `additionalContext` of SessionStart and UserPromptSubmit into the session's context.** Verified: production use of H7 delivery since 19 Nov (docs/HANDOVER.md "Messages into sessions (19 Nov, H7)"). The e2e tests check only the hook's stdout.
2. **Claude Code caps a hook context string at 10,000 characters** (hook-lib.mjs:340 comment). Not re-verified, and the plan does not depend on it. Nothing is added to the start output. The prompt output stays under 9,900 characters:
   * the "Filed under" line, about 100 characters;
   * `sameFolder`, at most about 250 (the label is cut at 60, hook-session-start.mjs:154-159);
   * the delivery, cut at 9,500 (`deliverText`, hook-lib.mjs:392);
   * the key-path id line (step 4), at most 15 × 20 characters, and only on the key path, which has no delivery.

   Messages come first in the delivery text (deliver.ts:194) and fill at most `FRAME_LIMITS.total` (4,000) plus one block of up to about 2,000 (messages.ts:379, :436). The 9,500 cut therefore never reaches a message block.
3. **The SessionStart idle wait wakes an idle session with exit 2 (asyncRewake).** Verified: HANDOVER "tested 18 Nov"; flow-h7 `j` runs the waiter process.
4. **How installed hook copies reach protocol 6 on each PC.** Not checked. Nothing here depends on it (rows 13 and 14).

Nothing in the build rests on an unverified assumption.

## 6. Steps

1. **lib/mcp/server.ts, `startWorkBrief`.**
   * Add `export const HOOK_LISTS_INBOX = 6;` with a comment: a hook of this protocol prints the brief's unread messages as ids only, and their text reaches the session through delivery (`deliverFor` / `applyAck`), or with `message_status` on the key path.
   * In `startWorkBrief`: `const held = (requestContext().hook ?? 0) ›= HOOK_LISTS_INBOX;` (`requestContext` is already imported, :51).
   * At :594, pass `markSeen: !held` to `inbox`. The parameter already exists (messages.ts:555, :579).
   * At :660, the inbox object becomes `{ unread, markedRead: !held, messages }`.
   * Do not read `a.hook` or `a.viaHook` (see section 3, row 8).
2. **worker/hook-lib.mjs.**
   * `HOOK_PROTOCOL = 6` (:456). Add one line to its comment: "6 = the start brief marks no message read; the hook lists unread ids and the text comes by delivery".
   * `keepAck` (:394-399) merges instead of replacing: `ack: [...new Set([...(Array.isArray(m.ack) ? m.ack : []), ...ids])].slice(-24)`. `postEvent` already sends the first 12 and drops only what it sent (:279, :313). This stops a wait-kept ack, or ids past 12, from being lost when the prompt or tool batch hook keeps a new one.
3. **worker/hook-session-start.mjs.**
   * `formatBrief(r, { delivers = false } = {})`, Messages section (:214-218): when `r.inbox.markedRead === false`:
     * `frameInbox` gets only the messages with `unread !== true`. These are already read, so printing them again after a compaction marks nothing.
     * The unread ones become one line: `Unread, not shown here: m_a, m_b, …` (ids cleaned with the `frameInbox` id rule, hook-lib.mjs:430, at most 15). It ends with "Their text comes with your next prompt." when `delivers`, else "Read each with message_status {id}."
     * Otherwise (no `markedRead`, i.e. an old server) the section stays exactly as today.
   * `startBrief` :117 calls `formatBrief(r, { delivers: reports })`.
   * `briefMarker` (:28-31) writes `ack` from the marker on disk at that moment (`readMarker(sid)?.ack`, not `old`, because `refile` passes `old = null`). A compaction, resume or refile then keeps a pending ack.
   * `refile`, key path (:149-150): when `k.inbox?.markedRead === false`, return `{ filed: k.project.name, unread: ‹the ids of k.inbox.messages with unread === true, cleaned, at most 15› }`. The worker path (:135-138) is unchanged: its `postEvent` delivers.
4. **worker/hook-user-prompt.mjs:22.** When `r.unread?.length`, the line becomes `Filed under X; Work OS hooks are on for this session. Unread messages for this session: m_a, m_b; read each with message_status {id}.` No other change. The ack is still kept by `deliverOut` (:57) after `postEvent` returned (:46) and before stdout, and the next call sends it.
5. **Docs, in the same commit.**
   * Comments:
     * `lib/data/deliver.ts:13-17`: a start brief for a hook of protocol 6 hands nothing over; its unread messages wait for this module.
     * `app/api/agent/start/route.ts:45-47`: the header note ("new hooks send 4") now says 6 and what 6 means for the brief.
     * `worker/hook-user-prompt.mjs:1-5`: the key-path line.
   * docs/HANDOVER.md:
     * Section 3, Messages paragraph (line 197, "`start_work` lists what is unread for the session (the brief's `inbox` key)"): add that a brief asked by a protocol-6 hook marks nothing (`markedRead: false`); reads happen only through `applyAck` or a tool answer.
     * Section 7, "Messages into sessions (19 Nov, H7)" (line ~441): the start brief lists ids; the text comes with the first prompt, the next tool batch, or the wait (which may now wake a resumed session); key path: `message_status`.
     * The protocol list in "Session identity from the hook" (line 419): add 6.
   * `docs/flows/agent-system.md` section 5 item 1 (line 76): the brief lists unread messages; their text arrives with the first prompt or wakes the idle session.
   * `lib/whats-new.ts`: one entry, at the top.
     * id: `messages-read-when-shown`
     * date: the day it reaches master
     * title: "Messages reach a session that was just filed"
     * line: "A message to a Claude Code session counts as seen only once its text is in the session; one sent before a restart arrives with the next prompt or wakes the session."
     * where: "Claude page, a session's Message"
     * href: `/claude`
   * No change to docs/OVERVIEW.md (no feature added or removed) or docs/ops (no deploy or launcher change).
   * `npm run check:words`, `check:links` and `npm run check` must pass. Take a heavy slot first.

## 7. Replay

**Kept unchanged:** `tests/e2e/replay-no-sid.mjs`. Its `:99` is the case line. It must fail on builder-b d57bbbf and pass after this change.

**New file:** `tests/e2e/replay-read-printed.mjs`.

**Setup.** Copy replay-no-sid.mjs:17-77 (device, P, OAuth client, installed hook copy, unfiled folder, SessionStart of S) and its check-1 placement, :80-92. Add the setup check "S is on P" (`hookRows(S)` open row `projectId === pid`). On dev 3bc3c4d this setup check fails first, because the placement is step 1. So the base this file targets is builder-b d57bbbf, not dev.

Helpers:
* `outs` is an array; every hook run's stdout is pushed to it.
* `framed(id)` counts the occurrences of `[[work-os message ${id} ` in `outs.join('\n')`. This counts the full frames of both `frameInbox` and `frameDeliveries`. The new id-only line does not count.
* **Invariant I** (checked after every hook run): every message whose `seenBy` has `${ME.userId}:${sSid}` has `framed(id) ›= 1`.

**A, the case.**
* `send_message {to: sSid, body: 'REPLAY-A …'}`, then run user-prompt for S.
* **A1:** `/REPLAY-A/.test(outA)`. Fails on d57bbbf: by my reading of the code (I did not run it), the output there is only the "Filed under…" line.
* Run user-prompt again.
* **A2:** REPLAY-A's `seenBy` now has S's key (the ack was applied), and the second output does not frame it again.
* I is also checked here, and fails on d57bbbf.

**B, a restart with 7 messages.**
* Send 7 messages to sSid, bodies `REPLAY-B‹n› ` + 1,400 × "x".
* Run session-start for S with `source: 'resume'`. The kept token and P are kept because the session is elsewhere and the hook is protocol 6 (≥ 5) (start route :209-216).
* **B1:** the output is a brief (`/Work OS brief for project Delpat OS/`), lists all 7 ids, and `framed(id) === 0` for each.
* **B2:** no B message has S's key in `seenBy`. Fails on d57bbbf: `inbox` marks all 7 (server.ts:594, limit 15).
* Run user-prompt up to 6 times; each sends the previous ack, so the next offer comes at once.
* **B3:** for each B id, `framed(id) === 1` across all outputs (no message printed twice).
* **B4:** after the last prompt, all 7 have S's key in `seenBy`.
* I is checked after each run. On d57bbbf it fails at once: 7 read, at most 5 framed (hook-lib.mjs:428).

**D, `plainStart`.**
* Send REPLAY-D.
* Delete S's token file (`‹worker›/hooks/sessions/‹S›.json`, `tokenFile` at hook-lib.mjs:69). Set `renewBad: true` in S's marker (`‹tmp›/markers/‹S›.json`), and remove `renewFailAt`, `renewedAt` and `renewDead`.
* Run user-prompt.
* **D1:** `/REPLAY-D/.test(outD)`. Fails on d57bbbf: the plain start's brief marks it read.
* I is checked.

Run D before C: C's legacy messages would be unread for S as well, and would crowd REPLAY-D out of the delivery, which goes oldest first.

**C, SessionStart on the key path.**
* Make a second folder `keyDir`, and file it by path with MCP `start_work {project: P, link: true, path: keyDir, machine: os.hostname().slice(0, 40)}`.
* Insert 6 legacy messages raw on P: no `seenBy`, no `toSids`, no `src`, `status: 'unread'`, `from: {userId: ME.userId, word: 'person'}`, body `REPLAY-C‹n› …`. Copy the document shape from tests/e2e/flow-pickup.mjs:166.
* Run session-start for a new `C2 = randomUUID()` in `keyDir` with `env` plus `WORK_OS_KEY = await mkKey({ agent: 'claude-code' })` (tests/e2e/lib.mjs:170). The worker answers unfiled because `state.json` has no folder, so the key path runs (hook-session-start.mjs:105).
* **C1:** the output is a brief and lists the 6 ids, with "message_status", and `framed(id) === 0`.
* **C2:** all 6 still have `status === 'unread'`. Fails on d57bbbf: `markSeenFor` sets `seen` (messages.ts:592), and only 5 are framed.

**E, old hook kept.** Runs after every invariant check.
* Send REPLAY-E.
* `POST /api/agent/start` with S's kept token and `x-work-os-hook: 5`, with the body the hook sends (`folders: []`, `path: unfiled`, `ccSession: S`).
* **E1:** REPLAY-E has S's key in `seenBy`. This passes on both bases; it guards row 13.

**F, the model's own start_work.**
* Send REPLAY-F.
* `oauthCall('start_work', { project: P, session: sSid })`.
* **F1:** the answer text has REPLAY-F, and `seenBy` has S's key. Passes on both bases; it guards row 8.

**Unit tests to add.**
* **worker/test/hook.test.mjs:**
  * `formatBrief` with `inbox.markedRead: false`, one unread and one read message: the unread body is absent and its id is listed; the read one is still framed; the wording follows `delivers`.
  * A brief that drops Messages as "Left out to fit" still marks nothing, since nothing is printed.
* **worker/test/hook-h13.test.mjs:** a key-path refile whose fake `start_work` answers `inbox: {markedRead: false, messages: [{id: 'm_9', unread: true, …}]}` prints `Unread messages for this session: m_9`.
* **worker/test/hook-h7.test.mjs:**
  * `keepAck` merges into an existing `ack` (deduplicated, at most 24).
  * `briefMarker` keeps a pending `ack` across a compact SessionStart and across `refile`.

**Existing assertions that change.** Only the protocol number, 5 → 6:
* worker/test/hook-h4.test.mjs:92, :105, :144
* worker/test/hook-h8.test.mjs:353
* worker/test/hook-identity-flow.test.mjs:76
* worker/test/hook-lanes.test.mjs:95

**Expected to hold, to run.** These rely on reading, not on a run.
* worker/test/hook.test.mjs:110-112: the fixture has no `markedRead`, so the old format stays.
* worker/test/hook-h13.test.mjs:220, :334, :379: the fixtures carry no `markedRead`.
* worker/test/hook-h7.test.mjs:139-152, :265 and hook-h9.test.mjs:57, :60, :68: each starts with an empty `ack`, so merge equals replace.
* The e2e tests that send header `5` or none keep today's marking: agent-start, session-identity-replay, session-merge, clear-oauth-replay, replay-placed-no-folder.
* messages-to-sessions:78 (MCP path).
* flow-h7 (uses `.includes` on `ack`; sessions start before messages are sent).
* flow-hooks, flow-h13, flow-pickup, replay-no-sid.

## 8. Seen on production

After the deploy (master, 03:00 IST) and once a PC's hooks are protocol 6. Om, or the lead with read access to the production database, runs this in mongosh. The connection is whatever they use today; I did not check it. Set `since` to the deploy time.

```
const since = ISODate('‹deploy time, UTC›');
print('hooks on 6:', db.presence.countDocuments({ hook: 6, lastSeen: { $gt: since } }));
print('offers nobody acked:', db.presence.countDocuments({ 'offered.tries': { $gte: 3 } }));
db.messages.find({ at: { $gt: since }, 'seenBy.0': { $exists: true } }, { seenBy: 1 }).forEach(m =› m.seenBy.forEach(k =› {
  const i = k.indexOf(':'); const r = db.presence.findOne({ userId: k.slice(0, i), session: k.slice(i + 1), hook: 6 }, { ccSession: 1, machineName: 1 });
  if (r) print(m._id, r.ccSession, r.machineName);
}));
```

On the PC each line names, run this for every line:

`grep -l "work-os message ‹id› " ~/.claude/projects/*/‹ccSession›.jsonl`

Each must find the transcript. A line with no hit is a message read without being printed.

By eye, Om can check the case itself:
1. Open Claude Code in a folder no project owns, and file it with start_work.
2. Send that session a message from the Claude page (the session's Message).
3. Type a prompt. The session can quote the message, and the app shows it seen only after that.

## 9. Review findings: how each is settled

1. **Ack sent before print.** Does not apply: nothing new is acked at start. The prompt hook keeps its ack after `postEvent` returns (hook-user-prompt.mjs:57 after :46) and sends it with the next call. That is today's code, unchanged. `keepAck` now merges (step 2).
2. **10,000-character cap.** Does not apply: no delivery is joined to a brief. Prompt output is bounded under 9,900 characters, and messages lead the delivery (section 5, item 2).
3. **`briefMarker` drops `ack`.** Fixed: it carries the on-disk ack (step 3).
4. **Printed twice in one SessionStart.** Does not apply: unread bodies are no longer framed in the brief (step 3; replay B3).
5. **Old hooks.** Fixed: gated on the request header (step 1; rows 13 and 14; replay E1).
6. **Key path.** Fixed, with the reviewer's mechanism (a). The seenBy key is settled (row 3; replay C).
7. **Weak replay assertion.** Fixed: positive checks plus invariant I, against builder-b d57bbbf (section 7).
8. **Unbuildable replay cases.** Fixed: B uses a resume of the placed S with messages sent after its first start; C uses raw legacy messages and a path-linked folder; D asserts the message is in that prompt's output.
9. **`plainStart`.** Covered by step 1 alone; plan v1's step 5 is dropped (row 6). The "What does a start say?" row is in section 2.
10. **Docs.** Step 5.
11. **"Seen on production".** Section 8.
12. **`startCheck`.** Covered by step 1 (row 7).
13. **Naming.** The decision is named for its effect (`markedRead`, `HOOK_LISTS_INBOX`) and taken from the request header inside the owner.

From the reviewer's Q4: `'turn'` at start, `sweepGone`, `reserveAgent('deliver')` and try/catch no longer apply, because there is no `deliverFor` call at start.

## 10. Not checked

* I ran no test and no `npm run check`. That `:99` fails on d57bbbf is the lead's report. The d57bbbf outcomes in section 7 come from reading the code.
* **A1 timing.** After a slow refile (about 2 s), `postEvent` may have under 150 ms left (hook.mjs:55, hook-lib.mjs:268) and post nothing. On production that only delays the message to the next tool batch. In e2e it would make A1 and `:99` flaky. If that happens, the builder reports the refile time rather than raising budgets.
* **How installed copies update to protocol 6** (section 5, item 4).
* **Left out, existing before this change, not this case:**
  * A no-project delivery that was offered on the unfiled row and is pending when refile moves S to P. Its ack goes to the P row, where `applyAck` ignores it (deliver.ts:209-217), so the message is offered again from P and printed twice.
  * A delivery larger than 9,500 characters: answered Needs and Orders after the messages can be cut by `deliverText` (hook-lib.mjs:392) after being acked.
  * Process death between `keepAck` and stdout (sub-millisecond).
* **`check:words`** for the new hook lines and the `markedRead` field name (lib/mcp/docs.ts Words). The builder runs it.
* The behaviour in section 3, row 12 (a resumed session woken by a direct message) is the existing wake rule. If Om does not want a resumed session to start a turn on its own, he can say so after reading the What's new line.

Files: D:/Work/Delpat/projects/Om/wos-b/lib/mcp/server.ts, D:/Work/Delpat/projects/Om/wos-b/worker/hook-lib.mjs, D:/Work/Delpat/projects/Om/wos-b/worker/hook-session-start.mjs, D:/Work/Delpat/projects/Om/wos-b/worker/hook-user-prompt.mjs, D:/Work/Delpat/projects/Om/wos-b/lib/data/deliver.ts, D:/Work/Delpat/projects/Om/wos-b/lib/data/messages.ts, D:/Work/Delpat/projects/Om/wos-b/app/api/agent/start/route.ts, D:/Work/Delpat/projects/Om/wos-b/app/api/agent/event/route.ts, D:/Work/Delpat/projects/Om/wos-b/tests/e2e/replay-no-sid.mjs, D:/Work/Delpat/projects/Om/wos-b/docs/ARCHITECTURE.md, D:/Work/Delpat/projects/Om/wos-b/docs/HANDOVER.md, D:/Work/Delpat/projects/Om/wos-b/docs/flows/agent-system.md, D:/Work/Delpat/projects/Om/wos-b/lib/whats-new.ts