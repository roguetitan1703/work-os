# Groundwork: the plan (M2 to M5)

22 Nov 2026. Groundwork is the revamp and fixing of the Work OS codebase: migration M2 to M5 plus the enforcement of the rules. This is Fable's final plan v7.1, also Work OS note c16322f6f8. Build it in order, S1 to S10. Its step 0 is the step-1 fix in [groundwork-step-1-fix.md](groundwork-step-1-fix.md).

Plan review: build. v7 had its final review (note cbbfb35df4), whose fixes are build instructions; Fable's v7.1 is the final plan, and Om closed plan rounds on 22 Nov (Decision "planning closed"). Each step still gets one independent diff review before its merge. Recorded by the lead, 14 Dec, when Groundwork resumed on Om's go.

PLAN v7.1: migration M2 to M5 (by the author of audit 5e073d193f). The last planning round: plan v7 with its final review (note cbbfb35df4) settled, and the core idea checked against every reader in the code. Nothing was changed: no files in the repo, no commits, no Work OS writes.

ANSWER IN SHORT

1. The release design keeps failing because it writes on a guess. "This session is dead" is not a fact the server has. It is a judgement that can be wrong and can be reversed. Every write made on it needs an undo, and every undo reads time fields that other paths also write.
2. The code already has a simpler rule and the plans built a second one on top. Today a dead session's holds block nobody: Now can be taken from any holder that is not busy (states.ts:291-297), and a line's hold lapses when its session is off for 30 minutes (lanes.ts:44-49).
3. My design: holds lapse by read, never by a timer. No cron release, no `released` record, no reopen, no comeback block, no orphan pass, no settings doc, no env switch. Writes happen only on a fact (end_work, a take, a pickup, /clear) or as a hand-over to a live session of the same person in that session's own turn (today's sweep, kept, capped at 3).
4. The idea was checked end to end for v7.1, against every place that reads, writes or acts on a hold. It holds for taking. It was not carried through to four groups of readers, and the review's findings are all in these groups: "busy" judged with no worker evidence (4 call sites), the places that print the Now holder (3, none of them the State card), the callers of leadOf (4, v7 named 1), and the holds that come from set_doing (5 readers). S7 now names every one. The full list is in section 3.
5. M4 is: one owner that answers "who holds this, is the hold in force, is its holder busy", one move function, the sweep judged with full evidence. M2, M3 and M5 stay close to v6, with three cuts: no worker heartbeat piece, no `host` field in the start body, no held branch and no hook-refresh gate.
6. Ten merges, in order: S1 state owner, S2 sender notes, S3 waiter fixes, S4 hook facts and host alias, S5 typed facts ignored, S6 backfill, S7 holdings, S8 pages, S9 agent-side readers, S10 dispatcher and usage.
7. Om decides seven things (listed before section 1). The main one: accept that a dead session's stored hold fields stay until someone takes them, and that nothing hands work on without a live session's turn. New in v7.1: where a message "to the project" goes when the Now holder is gone, and that an open idle session keeps its lines as long as it is open.

SUMMARY

This plan replaces v6 for M2 to M5. It keeps v6's state owner, sender notes, hook facts and reader work, and it drops v6's whole release machinery. Six reviews found new high problems in one place each time: releasing a dead session's holds and handing its work on. The cause is the same every time: the plan wrote to the database on a judgement of death, then needed a way back when the session returned, and the way back read fields (lastSeen, activity.at, endedAt, movedTo, swept) that end_work's own events, SessionStart, pickup and the sweep also write. I read the code again and found that no write is needed. A dead session's holds already stop no writer, by rules that read the session's state at the moment of use. So M4 here builds one owner module that answers who holds what and whether the hold is in force, makes every reader call it, and makes it judge with the same evidence the Sessions page uses. A session that is open but idle then keeps its lines and its messages, and a session that is gone loses them by read, at once, with no cleanup job. What this gives up is stated in its own section.

v7.1 changes one rule of v7 and completes it. The changed rule: an answered Need is handed to the Now holder only when its asker is off, as today, not when the asker merely has no wait open (review finding 1). The completion: the readers v7 did not name are now named, each with the function it calls, and "busy" is judged with the same evidence as "gone". The last section lists every change.

WHAT I CHANGED FROM V6

* Removed: the cron release, the handOff pass and the orphan pass; the `released` record, `releaseStands`, `reopenPlacement`, the comeback block and `offered.rel`; the settings doc (releaseSince, cursor); RELEASE_HOLDINGS and the x-e2e-release header; the 12 hour silent rule and the 24 hour handover wait; `groupOf`; end_work releasing holds.
* Removed: P2c (worker heartbeat). S1's one freshness rule makes it redundant (v5 review finding 11).
* Removed: gate G3 (P3b held on a branch) and P3r as a gate. S5 ignores a typed fact unless the call carries the hook header, so old hook copies keep working and nothing waits on a refresh.
* Removed: the `host` field in the start body (v6 review finding B). The start route already gets the hostname as `machine`.
* Removed: waves, slot assignments and tests-by-another-slot. The steps are serial merges. The lead schedules slots.
* Kept from v6: state() with reachable, offBy, gone and liveRows; send() and the honest notes; the waiter renew fixes; hook fact headers with validators; the host alias on the device; factsOf; the backfill; pages, agent readers, dispatcher and usage on state().
* Added: the wait route records its open poll in live.ts, so "reachable now" is a fact. The Need-answer hand-over rule uses reachable. An optional longer waiter (S3b) so an idle session really wakes after one hour. A replay for "an open idle session is swept by its sibling".
* Withdrawn from my own audit: section 7 "Lifecycle: one job in the alerts cron ... holdings.release" and M4's "release used by end_work, SessionEnd and a new step in the alerts cron", and M4's done-line "leadOf returns null, Needs show on the phone as unowned". The audit's 5.6 sentence that a dead session "keeps a Now holder indefinitely" came from a reader report I did not verify. The code says the hold stays stored but blocks nobody.

WHY THE RELEASE AND HAND-OFF DESIGN KEEPS FAILING

* Death is not a fact. The server sees silence, an end_work call, or a worker list. Each can be followed by the same session working again: a prompt after end_work, a /clear (registerPresence unsets endedAt, movedTo and swept, presence.ts:210), a laptop lid opening, a call from a session with no record.
* So each release needs an undo. v3 to v6 added them one by one: reopen, comeback notice, ack, "the release stands", partial release for a handover, re-release.
* Each undo reads time fields that unrelated paths write. recordState moves lastSeen and activity on an ended row (presence.ts:436-437). activeAt moves on tool and stop. touchPresence skips only ended rows that moved (presence.ts:264). registerPresence clears three fields. The sweep sets swept and movedTo (pickup.ts:176). Pickup sets movedTo (pickup.ts:76). Every pair of these is an interleaving a reviewer can break, and each round did.
* The release also wrote to nobody (clear the hold, close the row) on a timer, across all people. The sweep that exists is safe for the opposite reasons: it runs in a live session's own turn, moves work only to a live session of the same person, and a wrong judgement costs little because the work sits with a live sibling.
* And the release was not needed to unblock anyone. Now: only a busy holder refuses a take (states.ts:291-293); any other holder, dead or idle, is replaced (states.ts:294-297). Lines: lineHolder returns null when the holding session has no row or is off for 30 minutes (lanes.ts:44-49), and checkLine then refuses nobody (states.ts:330-331). The reviews' statement that a dead session's lines "refuse every other session" (v5 finding 2, v4 finding 5) does not match lanes.ts:48.
* The v6 reviewer's simpler design (end only ends; the cron alone releases; the handover read from the note) removes most of the undo machinery. I weigh it as the next-best option and do not take it, for one reason: its cron still writes on a judgement, so it still needs a liveness check at write time, a handover skip, and an answer for the session that returns one minute later. With holds lapsing by read there is nothing to release, so none of that exists. A cron can be added later without changing anything in this plan, if Om finds he wants stored fields cleaned or work handed on without a turn.

THE DESIGN

One rule: a hold is in force while its session has a row on the project and is not gone. "Gone" is the state owner's answer: off, and nothing heard for 30 minutes. This is today's line rule (lanes.ts:48), now also used by every reader of the Now hold. A stored hold whose key names no row (the row expired after 7 days, db.ts:800) is not in force: no row counts as gone.

What the rule means when carried through, checked against the code for v7.1:

* A lapse writes nothing. The stored fields stay, and the lapse is a reading that can reverse: when the session is heard again, or a pickup moves its holds to a live session (session-move.ts moveHolds), the hold is in force again, unless another session took it in between. A take overwrites the stored hold; nothing else does.
* Two questions are asked of the holder, and both get their answer from the same judged state. "Busy" (working, or at a permission prompt) decides whether a Now take, a line edit, a pickup or a /clear move is refused. "In force" decides who is shown as holder and who is treated as holder. v7 judged "gone" with worker evidence and left "busy" without it; v7.1 judges both with it.
* A hold that comes from set_doing (a session on the line's task) is in force while that session is not off, with no 30 minute wait. This is today's rule (lanes.ts:41, roster.ts:188) and it stays.
* One write is still made on the judgement "gone": the turn sweep. It is kept because it is a hand-over, not a release: it runs in a live session's own turn, moves work only to a live session of the same person, and is capped at 3 rows.
* The unheld-Now auto-take (states.ts:631-636) still fires only when no hold is stored. A save by another session while the holder is gone does not take Now. Reason: that would be a second write on the judgement "gone", made silently; set_now is the explicit act and it is never refused by a gone holder.

How each action works:

* Taking: unchanged in rule. Now is refused only by a busy holder. A line is refused only by a holder in force that is busy, or in force and not the Now holder's or doer's business (states.ts:325-340 as today). Changed in evidence: busy is judged by state(), so a holder whose process the worker reports stopped refuses nobody.
* Reading: the project header, the compact State text, briefs, get_state, the refusal texts, leadOf and its four callers, the Need hand-over, the nudges and the Sessions rows ask one function who holds what and whether it is in force. A hold not in force is shown as "LABEL, off · Now is free to take" (S8 review, 15 Dec) and treated as free.
* Handing on: today's sweep, unchanged in what it writes, called from deliverFor in turn mode. It moves a gone session's Needs and unread to a live session of the same person and frees its lines with a `left` record. It keeps its cap of 3 rows per call.
* Moving: one function with three callers (the /clear link, a handover pickup, the sweep) and a table of what each moves.
* Ending: end_work does what it does today: slot, doing, endedAt (server.ts:1679, presence.ts:447). Nothing else.
* Judging: every one of these uses state(), which loads the worker's process list. So a session that is open and idle is not gone, keeps its lines, and is not swept.

What this gives up, plainly:

1. Stored hold fields of a dead session stay in the State doc until a session takes them or its sibling's turn sweeps the lines. Every reader goes through the owner, so nobody sees them as held. A raw database read still shows them.
2. Needs and unread messages of a dead session move only when a live session of the same person takes a turn on that project. With no such session they wait on the dead key, as today. After 7 days the row is gone (db.ts:800) and the messages stay unread on that key, as today.
3. No notice to a session that comes back, beyond the existing "X took over Now" message (states.ts:676-681). It sees its State.
4. Dead rows are not closed by a timer. They read off until the 7 day expiry.
5. A handover reserves nothing. Pickup moves the holds that are still under the old key, for a handover younger than 24 hours (pickup.ts:26, :66-68). If another session took Now in between, the picker does not get it. This is today's behaviour.
6. A session with no worker on its PC (cloud, Linux without a worker) still lapses after 30 quiet minutes, as today, because nothing can say its process runs.
7. An open idle session keeps its unread messages and Need answers until its next turn or a wake. Today a sibling's turn takes them after about 87 minutes. S3b covers the Need answers (the session keeps a wait open and is woken); without S3b the answer waits for the session's next turn.
8. The lead of a project is still the Now holder's person's session (messages.ts:132-145). It does not move to another person's live session by itself. Any session can take Now with set_now.
9. New in v7.1. A message sent to a session that is gone and was already swept stays on that key. The sweep picks a row again only after the row was seen alive (pickup.ts:153), so a later session of the same person does not get that message. This is today's behaviour. The sender's note therefore promises nothing: it says the session is off and that nobody of that person is on the project.
10. New in v7.1. An open idle session whose process runs keeps its line holds for as long as it is open. Today they lapse after about 87 minutes. Other sessions are refused on those lines, except the Now holder, a session on the line's task, and a person (states.ts:325-340). The way out is the same as today for a live holder: take Now, or a person edits the line.
11. New in v7.1. With no worker list for a session, busy is judged from the row alone, as today: a crashed session can refuse a Now take for up to 2 hours if a tool was open, 10 minutes if it was working, 30 minutes at a permission prompt (presence-state.ts OPEN_TOOL_MIN, WORKING_MIN, GONE_MIN). With a current worker list it refuses nobody.
12. New in v7.1. A session that ended with end_work keeps its lines in force for 30 more minutes (gone is 30 minutes after the newest of lastSeen, activity and endedAt). I do not make "ended" gone at once: the sweep uses gone, and an immediate sweep would take the Needs and free the lines before a handover pickup can move them.
13. New in v7.1. While the Now holder is gone, no session holds Now, so no session gets the Stop-hook reminder to save the State (app/api/agent/event/route.ts:133-137) until one takes Now. The brief and get_state say "Now is free to take".

WHAT OM MUST DECIDE

1. Holdings by read, as above, with the thirteen costs. Recommended: yes. If no, the fallback is the v6 reviewer's cron design, added after S7 as its own plan.
2. S3b, the longer waiter (12 hours in place of 1), after its probe passes. Recommended: yes. It now also decides how fast an idle session gets a Need answer. If no, the plan says plainly: a session idle more than 57 minutes is not woken, the sender is told "it reads it at its next turn", and a Need answer waits for that turn.
3. An open idle session is no longer swept (cost 7) and keeps its lines while it is open (cost 10). Recommended: yes; it is the same fact as "idle, not off".
4. S5: a caller with no hook and no known computer cannot take a heavy slot by typing a machine name. Recommended: yes, after the read-only production query in S5 shows who would be affected.
5. The changed rows of docs/ARCHITECTURE.md (section 2). No new question. The holdings row's rule changes from "released together" to "lapse by read; moved by one module". A changed rule is Om's to approve.
6. New in v7.1. A message "to the project" when the Now holder is gone and nobody of its person is live. Recommended: keep today's rule (it waits on the holder's key; tests/e2e/flow-ms6.mjs:119 pins "with nobody live it waits for the Now holder") and make the note say so honestly. The review suggests refusing it like "nobody holds Now". That changes a rule Om set and a pinned test, so it is his choice, not mine.
7. New in v7.1. A Discord issue notice when the lead is gone goes to the project owner's next session, not to the dead key. Recommended: yes. The code's own comment already says this (lib/discord/issues.ts:53-63); the code does it only when there is no holder at all.
   (16 Dec note: "the owner's next session" was wrong. A message with no `toSids` reaches the owner's sessions already open on the project; `isUnreadFor` gives a session that starts later no backlog. A later session sees the report in its start brief instead: `discordReports`, bug-channel plan build 1.)

1. CASE

The real events, from audit 5e073d193f:

* 5.2, idle-off-no-wake. Om sent a message to a session that had been idle more than one hour. The note said "off; it gets this when it starts" and the session did not wake. The session was open. Trace: the waiter ends by design after about 57 minutes (worker/hook-lib.mjs:55 timeoutS 3600, hook-wait.mjs LEAVE_S 120); after about 87 minutes messages.ts:81 judges with no worker evidence, so presence-state.ts:61-69 gives off.
* 5.2, second face (found in this reading). The same session, once it reads off, is swept by any sibling's turn: its Needs and unread move away and its lines are freed (pickup.ts:123-127 judges with no worker evidence; deliver.ts:158 calls it).
* 5.3, typed-names. Rows showed "om-max", "Victus" and "Opus 4.8" where the device is "Victus-Knight" and the account label is "om". The model typed them into start_work (server.ts:1391-1394) or the WORK_OS_KEY hook sent os.hostname() (hook-lib.mjs:620).
* 5.5, one session on three projects (row s-r3bfp). M1 already fixed the cause: placeSession closes the rows left behind (lib/session/placement.ts:22-41, commit 2c0e0a3). M2 to M5 add a guard only. I say this plainly: M4 has no failing replay for 5.5, because M1 took it.
* 5.6, dead-holdings. A project whose only session died still showed a Now holder, and a message "to the project" went to the dead holder with a note that did not say so (messages.ts:132-145).
* 5.10, usage splits on /clear; 5.12, a dispatched run revived after /clear; and "surfaces disagree" (the same session shown with different words on Sessions, Claude and Today).

2. QUESTIONS TOUCHED

Rows of docs/ARCHITECTURE.md (read on wos-b at d57bbbf):

* "Is it alive, and in what state?" Owner today: presenceState in lib/data/presence-state.ts. Changes the owner: S1 adds lib/session/state.ts (state, liveRows, gone, reachable). S7 to S10 remove the copies.
* "Is it waiting on a Need?" No owner today. Changes the owner: S1 makes it part of state(), through openNeedRows (lib/data/roster-needs.ts:15).
* "Did the text reach it, and will it wake?" Owner: lib/data/deliver.ts and lib/live.ts. Changes the owner: S1 adds the poll record to live.ts; S2 adds send().
* "Where does a stored fact come from?" Owners: worker/config.mjs, setup.mjs, claude-account.mjs. Changes the owner: S4 (hostName, header facts, alias), S5 (factsOf).
* "What does it own?" Owners today: presence.ts and session-move.ts, target lib/session/holdings.ts. Changes the owner: S7 creates holdings.ts. The row's rule and target text change: "list, move, in force" in place of "list, move, release".
* "Which session does this call belong to?" Uses the owner. S7 moves isChatRow and its query filter into lib/session/resolve.ts (already an owner).
* "Which project is it on?" Uses the owner (placementOf, placeSession). S10 reads placementOf, never rec.projectId.
* "Is this process a Claude Code session?", "What does a start say?", "Which rules exist?": not touched.
* New question: none.

3. ENTRANCES

Every way a hold is read, taken, moved or handed on, and every way a state or a fact is produced.

Holds and hand-over (S7):

* save_state, import_state, end_work and the app's State save: claimNow and checkLine (states.ts:272-340; called at :429, :445, :454, :489, :500, :519, :554, :568, :611). Covered: they take the holder, its state and its busy answer from the owner.
* busy(), four call sites: states.ts:291 (a Now take), states.ts:332 (a line), pickup.ts:57 (a pickup is refused while the old session is busy), agent-sessions.ts:141 (a /clear move waits while the old row is busy). Today each calls lanes.ts:24-27, which judges with no worker evidence. Covered: all four take the judged state from state().
* The unheld-Now auto-take (states.ts:631-636). Left as it is: it fires only when no hold is stored. Reason: taking Now on a save, because the holder reads gone, is a silent write on a judgement; set_now is the explicit act (cost 13).
* A line edit that keeps or takes a hold (states.ts near :588). Covered by read: an ended or gone session's new hold lapses like any other. This settles v6 review finding E with no rule added.
* deliverFor in turn mode, the sweep (deliver.ts:158). Covered: it calls holdings.handOffOn. Callers of deliverFor in turn mode are the event route (prompt and tool batch with deliver) and, once note 4b730fb394 v2 lands, the start route. Both are covered, because the sweep's rule does not depend on who calls it: the caller is the live receiver.
* The start route and registerPresence (presence.ts:180-213). A SessionStart (startup, resume, clear, compact) reopens the row. Covered with no special case: nothing was released, so the session's holds are whatever is still stored under its key. This settles v6 review finding A.
* /clear on the same project and computer: closeLeftBehind calls moveSessionWork (agent-sessions.ts:145). Covered: it calls holdings.move with why "clear".
* Handover pickup: handovers.ts:90 and :165 call moveSession. Covered: holdings.move with why "pickup".
* end_work (server.ts:1653-1733). Covered, unchanged: slot, doing, endedAt, handover note. It ends only the named project's row (rowFor, server.ts:1656), so a key shared by several chats is not touched elsewhere. This settles v6 review finding C.
* Events after end_work (tool, stop, end). No effect on holds: nothing reads "since the release".
* The cron (app/api/cron/alerts). Not an entrance: this plan adds nothing to it.
* Readers that decide something from the holder. All covered in S7:
  * leadOf (messages.ts:132-145) and its four callers: resolveTo (messages.ts:197), resolveLead (messages.ts:207), tellLead for Discord issues (lib/discord/issues.ts:56), the lead mark of list_sessions (server.ts:1833-1837).
  * handToHolder (needs.ts:553-567), with askerIsOff (needs.ts:543-546; also used at :585 and :795).
  * freeLines, the open-lines rule of the nudges (nudges.ts:37-51).
  * followMoved (pickup.ts:102-120) and pickTarget (pickup.ts:81-84).
  * lanesFor, the "others on this project" lines of the brief (server.ts:476-487), and laneExtra and conflictOut (server.ts:454-469).
* Readers that show the holder. All covered in S7:
  * The Now holder: stateOut (states.ts:1038, a pure function; type at :915-921), stateCompact (states.ts:1065, "(held by LABEL)"), the project header (components/purpose-header.tsx:57 and :99-102, "held by LABEL (STATE)"), nowHeldText and the `nowHolder` label inside lineHeldText (lanes.ts:89-99).
  * The callers that build a State out: for agents server.ts:467, :657, :1573, :1577; for pages app/(app)/projects/[id]/page.tsx:105 and state-actions.ts:25, :26, :48, each through withLaneMarks (roster.ts:326-362). withLaneMarks today loads only rows of the last 24 hours and judges with no worker evidence, so a holder older than that is printed with no state word.
  * Line holders and the `left` text: the State card (app/(app)/projects/[id]/state-card.tsx:140, :142, :178, :180) and leftOut (states.ts:942-946). The State card does not print the Now holder.
  * The set_doing hold: `doing.held` (roster.ts:188), shown as "unheld" on a Sessions row (lib/session-item.ts:195, components/session-row.tsx:298, :523), and the set_doing answer text (server.ts:1516-1517).
* Readers that compare the caller's own key. No liveness is needed, because the caller is alive: holdKeyOf and holdsNowOf (states.ts:160, :166; callers server.ts:659, :1574, :1577, app/api/agent/state/route.ts:104), holdsOf (nudges.ts:23-30; callers app/api/agent/event/route.ts:133-137, lib/mcp/for-you.ts:202), and the hooks' `holdsNow` marker (worker/hook-stop.mjs, hook-post-tool.mjs). S7 moves the three functions into the owner and changes nothing in them.
* Not a reader: the WORK-STATE.md copy prints no holder (states.ts:1186). No hold or holder is read in declutter, today-projects.ts, claude-overview.ts, dispatcher.ts, need-sessions.ts or alerts.ts (grep on wos-b).
* Key types: a session with a record, a static key with no record, Claude Code over OAuth unlinked, a claude.ai chat, a dispatched run. The owner never tests the key type. It asks the session owner "is this a chat row" (a chat is never swept and never a sweep target, as today, pickup.ts:87-90) and reads `dispatched` and `parent` from the row, as today.
* Slots: leases end by themselves after 30 minutes (slots.ts:19). Left out.

State (S1, S8, S9, S10): every caller of presenceState, from `grep presenceState(` on wos-b: claude-overview.ts:200; lanes.ts:25, :41, :47, :68; messages.ts:81, :107, :138; need-sessions.ts:45; needs.ts:357, :545, :564; pickup.ts:94, :111, :114, :124; presence.ts:484, :499; roster.ts:80, :169, :343; states.ts:280, :336, :338; today-projects.ts:38; server.ts:478, :622; nudges-core.ts:22; search/sessions.ts:39; wait/route.ts:84. Each is named in its step.

Delivery (S2): sendMessage (messages.ts:274, :278-285), reply through followMoved (messages.ts:339), an answered Need (needs.ts:535-538), tellOldHolder (states.ts:681, through sendMessage). Discord issue notices reach sessions through leadOf and are covered in S7 (tellLead). Left out: mail (no presenceState caller found; not checked further).

Facts (S4, S5): the start route body (app/api/agent/start/route.ts:68-72), hook MCP calls (hook-lib.mjs:491), model MCP calls to start_work, slot, get_project and codeShape (server.ts:402, :1309, :1391-1394, :1525), the event route's identity (presence.ts setIdentity), worker usage (worker/usage.mjs).

4. FACTS

Nothing below comes from text a model typed.

* state, why, since: presence-state.ts, from the row's lastSeen, activity and endedAt plus the evidence state.ts loads.
* Worker evidence: the device's claudeSessions list (roster.ts:125-133). One freshness rule, in state.ts only: the list is current when the device's worker holds a stream now (connectedDevice, live.ts:189) or the list is younger than 5 minutes (today's roster.ts:24). "Running" belongs to the newest open row of that Claude session (claimDaemon, presence-state.ts:83-102).
* hookIdle: from the row's own `hook` (3 or more), for every caller.
* offBy: end (endedAt or activity off), stopped (a current list says the process is not running), silent (quiet time only).
* gone: off, and the newest of lastSeen, activity.at and endedAt is 30 minutes old or older. This is goneFor30 (pickup.ts:123-127) moved into the owner. It replaces the `since` test in lanes.ts:48; the two differ only for a row whose activity is older than its end, which then keeps its line 30 minutes after the end (cost 12, pinned by a guard in G4). A hold key with no row is gone.
* busy: working, or waiting at a permission prompt (today's lanes.ts:26), read from the judged state. Never from the row alone.
* reachable: "now" when the session is working (delivery inside the turn has it) or a wait poll for its key is open in this process, or closed less than 5 seconds ago; "next-turn" when it is alive otherwise; "no" when off. The poll record is written by the wait route at entry and removed when the route answers. Never stored in the database.
* waitingOn: openNeedRows.
* In force: computed by holdings.ts from the State doc's hold keys (db.ts:337, :359) and state().gone; for a set_doing hold, from the row's `doing` and a state that is not off. Never stored.
* holderGone on the State out, and the holder's state word: from holders(). The label shown is the stored hold's label (states.ts:1038), written by the server at the take.
* The `left` record on a line: written only by the sweep, from the row's label and branch, the State's Where and the task's last log (pickup.ts:130-140), as today.
* host: os.hostname(), read by the hook, lowercased by the server. Stored on DeviceDoc.hosts (last 10) by the start route.
* account label and accountId: sessionAccount() (worker/claude-account.mjs:29-36). When the email is set without the uuid (:33), sessionAccount reads the config file and takes its id only when the file's full email equals the environment's, compared without case, inside that file.
* model: the transcript (lib/session/start-args.ts), or the hook's header.
* Header facts: x-work-os-host, x-work-os-model, x-work-os-account, x-work-os-account-id, sent only by the hook's own MCP calls, URI-encoded, validated on the server.
* Whether a call was made by the hook: the x-work-os-hook header, already read into the request context (lib/request-context.ts:84; app/api/mcp/[[...key]]/route.ts:182; the route already uses its absence to recognise a model's call at :110).
* Usage account: the record's accountId, found by ccSessions; with no record, the worker's reading. (Not built: see the S10 review note in section 5.)

5. OUTSIDE ASSUMPTIONS

Verified:

* One app process, so live.ts is the whole truth for open polls and connected workers: docs/ops/hosting.md:903 ("One app instance").
* The waiter: one hour hook timeout, leaves 2 minutes early (hook-lib.mjs:55; hook-wait.mjs:22, :53). Each poll is held 50 seconds and refreshes lastSeen at most once a minute (wait/route.ts:44, :81; presence.ts:263-268).
* A hook exit 2 with a long timeout wakes an idle session, tested at 11 minutes (docs/flows/session-messaging.md:111-115).
* With push up and nothing running, the worker sends its list only on change or every 30 minutes (worker/core.mjs:42, :356 on dev). Without push it sends every 110 seconds (core.mjs:31, :350-353). Hence the freshness rule: connected, or younger than 5 minutes.
* Only a busy holder refuses a Now take; a line hold lapses at 30 minutes off: states.ts:291-297, lanes.ts:44-49.
* The sweep moves work only to a live session of the same person and skips a row when there is none: pickup.ts:153, :159-163.
* registerPresence unsets endedAt, movedTo and swept: presence.ts:210.
* A model cannot set HTTP headers on its MCP calls; the hook can (hookHeaders, hook-lib.mjs:457). The MCP route reads x-work-os-hook (route.ts:182).
* The start route's body is strict and already carries the hostname as `machine` (hook-lib.mjs:620; v6 review finding B, start/route.ts:56-84 and :101, not re-read by me).
* Existing tests pin the sweep and the lead fallback: tests/e2e/flow-pickup.mjs:169-191, tests/e2e/flow-ms6.mjs:111, :119, :123.
* A parked wait already has a record in live.ts (hub.waiters: waitFor :125, signalSessions :147, waiterCount :168). It exists only while one 50 second park is open, not between the route's loop steps (wait/route.ts:48-115), so S1's poll record is still needed.
* A session's delivery finds an answered Need only when the Need's from.session or handedTo is that session (deliver.ts:57-59). So telling the Now holder about an answer without setting handedTo does nothing, and setting it takes the answer from the asker once the holder acknowledges (briefedAt, deliver.ts:229).
* A message with no toSids is addressed to any session of the project's owner (messages.ts:484-494). This is what tellLead's fallback uses.
* Worker evidence is read for the whole organisation, not through a person's scope, and only for rows with a Claude session id and a machine name (roster.ts:108-145).
* The WORK-STATE.md copy carries no holder (states.ts:1186).
* lib/data/states.ts opens no database transaction (grep for withTransaction and startSession: none), so claimNow and checkLine may read through the owner.

Probes that run before their step:

* Probe W, before S3b only. Question: does Claude Code honour a hook timeout longer than one hour for an asyncRewake Stop hook? session-messaging.md:117-118 lists "a waiter longer than one hour" as not checked. How: a scratch folder D:/Work/Delpat/builds/tmp/probe-w/ with its own settings file holding one Stop hook (asyncRewake, timeout 7200) that sleeps 65 minutes, prints a marker on stderr and exits 2. Start claude there with that settings file only, send one prompt, leave it idle. Pass: the session answers the marker after 65 minutes. It edits none of Om's settings. Undo: delete the folder and its transcript folder. S3b is built only on a pass.
* Query Q5, before S5 merges (read-only, on production as workos): `db.presence.aggregate([{$match: {session: {$exists: true}, lastSeen: {$gt: new Date(Date.now() - 14*864e5)}}}, {$group: {_id: {user: "$userId", key: "$keyId", machine: "$machine", hook: "$hook"}, slot: {$addToSet: "$slot"}, last: {$max: "$lastSeen"}}}, {$sort: {"_id.hook": 1}}])`. A group with no hook value that is not a chat is a caller whose typed machine S5 would ignore. The lead refreshes it or Om accepts it, per group.

6. STEPS

Base: dev after M1 and its start-brief fix. Line numbers are hints, read on D:/Work/Delpat/projects/Om/wos-b at d57bbbf. Each step is one merge. Each step: its replay is the first commit and is seen failing; `npm run check` in a heavy slot; its HANDOVER section, its ARCHITECTURE row and What's new in the same commit; the checks of the enforcement plan in force at that time (not read by me). Shared files (tests/owners.json, docs/ARCHITECTURE.md, lib/mcp/docs.ts, lib/whats-new.ts) are written by one step at a time because the steps are serial. S4 to S6 touch no file of S1 to S3 except those four, so the lead may run M3 beside M2 and rebase.

S1. The state owner (M2). Questions: alive, waiting on a Need, delivery.

* New lib/session/state.ts:
  * `state(s, rows, {now})` loads evidence once for all rows and returns, per row id: state, why, since, offBy, gone, reachable, waitingOn.
  * `liveRows(s, filter, {now})` loads the rows that match and may be alive, and returns those not off. Only state.ts holds the 30 minute window. It takes a query filter from the caller; it calls no key-type test itself.
  * The evidence loader is the code at roster.ts:108-144 (devices, claimDaemon), moved, with the one freshness rule from section 4.
* lib/data/presence-state.ts keeps the pure function. It gains offBy and gone in its result and reads hookIdle from row.hook. `presenceState` stays exported for state.ts and unit tests.
* lib/live.ts: `pollStart(orgId, key)` returns a function that ends the record; `pollOpen(orgId, key)` answers open, or closed less than 5 seconds ago. A second poll for the same key counts separately.
* app/api/agent/wait/route.ts: calls pollStart before it judges and ends it in a finally. Its inline state and its own `'on' as const` (:84) go: a row with no activity and an open poll is idle, by the owner. No refusal text changes.
* lib/data/roster.ts: loadRaw and :169 call state(). DAEMON_FRESH_MS (:24) moves to state.ts.
* tests/owners.json, alive: owners become presence-state.ts and state.ts, target empty; add patterns `presenceState\(` and `openNeedRows\(` (owner roster-needs.ts added); delete the alive baseline and run `npm run check:owners -- --init`. docs/ARCHITECTURE.md: rewrite the alive row and the Need row, naming lib/session/state.ts and lib/data/roster-needs.ts in added lines.
* New tests/session-state.test.mjs and tests/e2e/state-replay.mjs. docs/HANDOVER.md presence section and :125.
* Accepted side effect, pinned by a guard: a hook row (protocol 3 or more) with no activity is idle for every caller, not working.
* Who can call it. state() reads evidence for the organisation, as roster.ts:125 and :140 do today, so it needs only the organisation and the rows. Three later callers hold no person scope: reachesPhone (needs.ts:348-358, which takes the collections and is also called when an alert is sent), askerIsOff (needs.ts:543-546) and handToHolder (needs.ts:553-567, which uses orgWide). The builder picks one signature that all of them can call; none of them judges with presenceState directly after S9.
* The poll record lives in the hub live.ts already has (hub.waiters, :125-168), not in a second map.

S2. Sender notes and Need answers (M2). Question: delivery.

* lib/data/deliver.ts: `send(s, msg, targets)` signals the targets (signalSessions) and returns one note per target from state(): state, reachable, offBy, and whether this message would wake (wakeWorthy :45-49, wakesLeft :250). If the import cycle with messages.ts bites, the note builder lives in a new lib/data/deliver-note.ts, added to the delivery owners in the same commit.
* The notes:
  * working: "WHO: working; it gets this after its next step" (kept).
  * at a permission prompt: "WHO: waiting at a prompt; it gets this when it carries on" (kept).
  * idle, a poll open, the message may wake: "WHO: idle; woken now".
  * idle otherwise: "WHO: idle; it reads it at its next turn (REASON)". REASON is one of: no wait open; a message to the project does not wake; it follows a wake by another agent; its wakes for this hour are used.
  * off by end or stopped: "WHO: off, it ended; it gets this when it starts again".
  * off by silence: "WHO: off, last active AGO ago; it gets this at its next turn if it is still open, else when it starts".
  * a row with no hook (chat, API): today's "present now" and "off, last active" texts stay (messages.ts:107-108).
* lib/data/messages.ts: hookNote and the state text of targetNote (:79-112) go; WAKE_CHAIN (:76) is replaced by WAKE_CHAIN_MAX from deliver.ts; :274 and :278-285 call send. The delivery baseline for messages.ts goes from 4 to 0.
* Need answers (needs.ts:535-567): askerIsOff and handToHolder move behind send. The rule stays today's: the answer is handed to the Now holder only when the asker is off, which here means reachable "no" for every row of the asker on the project (askerIsOff, :543-546), now judged with worker evidence. The holder must be of the same person, in force, not off, not dispatched and not the asker, as today. An asker that is alive keeps its answer, with or without a wait open: it gets it at its next call or its next wake. v7 handed the answer over whenever the asker had no wait open; that took it from a live asker between two polls, and from every chat session (review finding 1), because a hand-over sets handedTo and the holder's acknowledgement then closes it for the asker (deliver.ts:57-59, :229).
* What this leaves: an open idle asker with no wait (idle more than 57 minutes, without S3b) gets its answer at its next turn. With evidence it no longer reads off, so its sibling no longer takes the answer after about 87 minutes as today (cost 7). S3b closes this.
* The note "idle; woken now" is given only when pollOpen says so. For a session idle more than 57 minutes that is true only after S3b.
* lib/mcp/docs.ts:278 and :293: the texts say what the notes say.
* Tests whose assertions this step changes (allowed edits; the builder greps for the old strings "at once if it is waiting for messages" and "off; it gets this at its next turn"): tests/e2e/flow-h7.mjs:283, :285, :292; flow-ms6.mjs:79, :123; messages-to-sessions.mjs:130. These stay as written: flow-h7.mjs:259, :288, :290; flow-ms1.mjs:31; detection.mjs:60, :66, :68.
* tests/e2e/detection.mjs gains the replay of case 5.2 (section 7, R2).
* Guard G2 in tests/e2e/detection.mjs (section 7): an answered Need stays with a live asker that has no wait open.

S3. The waiter survives (M2, worker). Question: delivery.

* worker/hook-wait.mjs: `renewed` is reset after each 200 answer, so a second token expiry in one wait renews again (today it is set once, near :93). A 401 after a failed renew backs off and asks again; only 404 and other 4xx end the wait (:112).
* worker/test: a unit test with two expiries in one wait. docs/ops/launcher.md. It reaches PCs with the next signed worker update.
* S3b, only after Om's yes and probe W: the `wait` row's timeoutS (hook-lib.mjs:55) goes from 3600 to 43200. Nothing else changes: the waiter still ends when its Claude process ends (hook-wait.mjs parentGone) and still makes at most 72 polls an hour against a limit of 120 (wait/route.ts:55). A session idle for hours then stays reachable "now" and reads idle everywhere, because the poll refreshes lastSeen.

S4. Hook facts and the host alias (M3). Question: facts.

* worker/config.mjs: `hostName()`. worker/hook-lib.mjs:620, hook-post-tool.mjs:24 and hook-session-start.mjs:47 call it in place of os.hostname(); the three facts baselines go to 0.
* worker/hook-lib.mjs: HOOK_PROTOCOL 5 to 6 (:456); a `hookFactHeaders()` added to the headers of mcpCall only (:491), each value encodeURIComponent, empty ones dropped; mcpCall's fetch inside a try, so a bad value answers null like a network failure. The start body is not changed: no `host` field.
* The hooks keep sending machine, label, model and account as arguments too (hook-session-start.mjs keyIdentity and its start_work calls), so a server without S4 or S5 still works.
* worker/claude-account.mjs: the accountId fallback inside sessionAccount (:33). readAccount (:14) is unchanged.
* lib/request-context.ts, beside hookHeader (:84): hostHeader (letters, digits, dot, underscore, hyphen, 1 to 40, returned lowercased), modelHeader (letters, digits, space and ._()-, 1 to 60), accountHeader (one line with no @, 1 to 80), accountIdHeader (16 lowercase hex). Each decodes inside a try. app/api/mcp/[[...key]]/route.ts:181-182 reads them only when x-work-os-hook is set.
* Before writing the header guard, the builder reads app/api/mcp/[[...key]]/route.ts:181-182 and app/api/agent/start/route.ts:56-102 and writes the lines it found into the step's report: this plan cites both from reviews, not from my own read (review finding 8).
* lib/db.ts: DeviceDoc.hosts; accountId on AgentIdentityDoc and PresenceDoc.
* app/api/agent/start/route.ts: hostOf (:101-102) lowercases; the host joins the device with a push capped at the last 10 and a filter that skips a host already there.
* lib/data/presence.ts resolveMachine (:301): the device id or name first; a host only when exactly one of the person's devices has it. lib/data/quiet-folders.ts and lib/data/code-locations.ts compare lowercased and accept the device's names.
* lib/mcp/server.ts:1480: `hook: prev?.hook ?? 5` becomes `hook: prev?.hook`.
* New worker/test/hook-facts.test.mjs and tests/e2e/device-alias.mjs. docs/ops/setup-pc.md, launcher.md. What's new: "Sessions show the computer's Work OS name, not its hostname".

S5. Typed facts are ignored (M3). Question: facts. Before merge: query Q5.

* lib/session/start-args.ts: new `factsOf(s, ident)`. Order: the resolved record; else the hook's header facts; else the call's machine, model and account arguments, only when the request context says the hook made the call; else the facts on the session's own presence row. A value a model typed is never read.
* lib/mcp/server.ts: start_work (:1391-1394, :1484, the account check near :540), slot (:1525, :1540), get_project (:1309), codeShape (:402), and resolveMachine(a.machine) at :513 and :540 take the machine from factsOf. The schema keeps the three arguments, described as "set by the Work OS hook; a value you type is ignored", so hook copies older than S4 keep working. The typed-facts baseline does not move in this step.
* With no fact known, nothing is stored, and slot answers "No computer is known for this session: start it with the Work OS hook".
* lib/mcp/docs.ts:197 and the slot text. New tests/typed-facts.test.mjs and tests/e2e/key-hook-facts.mjs.
* Later cleanup, not gated and not in this plan's order: once query Q5 shows no hook value below 6 for 14 days, remove the three arguments from the schemas and take the typed-facts baseline to 0.

S6. Backfill (M3). Question: facts.

* New scripts/backfill-device-names.mjs, dry run by default, with counts. Mapping only through agentIdentities (deviceId plus host), hosts lowercased: each record's host joins its device's hosts (cap 10); that record's presence rows whose machine equals the host get the device id and machineName; unmapped rows are left and counted. State where keys, quiet folders and code locations move from a hostname to the device name only when the host maps to exactly one of the person's devices; the newer where wins. Slots are not rewritten.
* New tests/e2e/backfill.mjs. docs/ops/hosting.md. It runs on production after S4 is deployed, with Om's yes for the real run.

S7. Holdings (M4). Questions: holdings, session, alive.

* New lib/session/holdings.ts, the only module other code imports for these:
  * `holders(s, projectId, {now})`: reads the State's hold keys, loads the rows they name, at any age (no 24 hour window), and the rows doing a line's task, judges them once with state(), and returns the Now holder (row or none, label, state, inForce, gone, busy) and, per line, the holder in force or none, with its busy answer. A key with no row gives inForce false and gone true, with the label of the stored hold. A save calls claimNow and checkLine many times (states.ts:429-611): holders is computed once per save, at the first call that needs it, and once per brief.
  * The pure rule stays lineHolder in lib/data/lanes.ts, which now takes judged rows: a stored hold counts while its row is not gone, a set_doing hold while its row is not off (no GONE_MIN and no presenceState there).
  * `busy` in lanes.ts (:24-27) becomes a pure test of a judged state (working, or waiting at a prompt). Its four call sites pass the answer of state(): states.ts:291 and :332 through holders, pickup.ts:57 and agent-sessions.ts:141 through holdings.move. No call site judges a row itself.
  * `move(s, projectId, from, to, {why, handoverAt})`: why "clear" runs today's moveSessionWork; why "pickup" runs today's moveSession. One entry, one table in the header comment of what each moves. The bodies are not rewritten in this step.
  * `handOffOn(s, projectId, selfRowId)`: today's sweepGone body, unchanged in what it writes, cap 3 kept (pickup.ts:19, :156). Its candidates and its targets come from state().gone and state.ts liveRows.
  * `list(s, row)`: what a row holds on its project (Now, lines, doing, open Needs asked), for end_work's leftovers and the handover's auto fields (server.ts:1685-1698).
  * `holdKeyOf`, `holdsNowOf` (states.ts:160, :166) and `holdsOf` (nudges.ts:23-30) move here unchanged: they compare the caller's own key and need no state. holdings.ts imports nothing from states.ts (states.ts imports holdings.ts), so there is no import cycle.
* lib/session-move.ts and lib/data/pickup.ts stay as files and become parts of the owner: only holdings.ts and each other import their move functions. followMoved stays in pickup.ts and uses state() and liveRows.
* lib/session/resolve.ts gains isChatRow and `notChatFilter()` (moved from pickup.ts:90 and the query at :153, unchanged). pickup.ts and messages.ts import them.
* Callers changed: deliver.ts:158 (handOffOn); agent-sessions.ts:145 and handovers.ts:90, :165 (move); states.ts:272-340 (claimNow and checkLine take the holder, its state and busy from holders); messages.ts:132-145 (leadOf); needs.ts handToHolder and askerIsOff (through S2's send); nudges.ts:37-51 (freeLines takes holders, and stops loading every row of the project); pickup.ts:81-84 (pickTarget) and :102-120 (followMoved); server.ts:454-469 and :476-487 (laneExtra, conflictOut, lanesFor); roster.ts:188 (`doing.held`) and :326-362 (withLaneMarks becomes a thin call of holders).
* leadOf keeps its order (the holder if live; else that person's newest live main session; else the holder; else their newest row), now judged with evidence, and returns the judged state with the session. So an open idle Now holder is the lead. Its four callers:
  * resolveTo (messages.ts:197) and resolveLead (messages.ts:207): when the lead returned is gone, the message still goes to its key, as today (flow-ms6.mjs:119), and the sender's note is the off note of S2 plus "nobody of PERSON is on PROJECT now". It does not say a later session takes it (cost 9). If Om chooses to refuse instead (decision 6), the change is here only: resolveLead answers as it does for "No session holds Now", and flow-ms6.mjs:119 changes with it.
  * tellLead (lib/discord/issues.ts:56): when the lead is gone it uses the target it already has for "no lead" (kind reply, no toSids), which reaches the project owner's next session (messages.ts:484-494). Today a gone holder gets the notice on its dead key.
  * The lead mark of list_sessions (server.ts:1833-1837): same rule, judged with evidence; the row shows its own state word beside the mark.
* Display. stateOut stays a pure function (states.ts:1022-1050): the answer of holders is passed in, and the State out gains `holderGone: true` on Now when the hold is not in force. One function does the join for every caller (today's withLaneMarks, roster.ts:326): the page callers page.tsx:105 and state-actions.ts:25, :26, :48, and the agent callers server.ts:467, :657, :1573, :1577. No caller builds holderGone itself. What each place prints when the Now holder is gone:
  * The project header (components/purpose-header.tsx:57, :99-102): "LABEL, off · Now is free to take" in place of "held by LABEL (STATE)" (S8 review, 15 Dec).
  * stateCompact (states.ts:1065): "(holder LABEL is gone; Now is free to take)" in place of "(held by LABEL)".
  * The brief and get_state: "Now is free to take: its holder LABEL is gone" in the lanes note.
  * lineHeldText (lanes.ts:94-99): it no longer names a gone Now holder as someone who can edit the line; it says Now is free to take.
  * The State card (state-card.tsx:140, :178) shows line holders only; a line whose holder is not in force shows no holder, through holders.
  * A Sessions row keeps "unheld" for a set_doing session that is off (session-row.tsx:298, :523), now from holders.
  * UI check at 390 and 1280 px, light and dark: the project header beside the State card, with a live holder, an idle holder and a gone holder.
* tests/owners.json, holdings: owners become presence.ts, session-move.ts, pickup.ts and holdings.ts, target empty; add patterns `\b(moveSession|moveSessionWork|moveOwnedWork|moveHolds|sweepGone)\(` and `\bhold\??\.key\s*[!=]==`; delete the holdings baseline and run --init. With the three own-key functions inside the owner, the second pattern should count nothing outside it; the builder reads the printed numbers and names any that remain. The session and alive counts of pickup.ts go down: run `npm run check:owners -- --update`. For lanes.ts the alive count is 1 today; after S1's --init it is about 5 (`presenceState(` at :25, :41, :47, :68 and GONE_MIN at :48, my count); this step leaves 1 (laneOut, :68) and S9 takes it to 0. docs/ARCHITECTURE.md: rewrite the holdings row (rule: "a hold is in force while its session is not gone; work moves through one module"), naming lib/session/holdings.ts and lib/data/pickup.ts in added lines; the session row's copies text drops isChatRow.
* lib/mcp/docs.ts:216 (end_work) says what is true: your slot and task are released; your Now hold and lines lapse when you have been off 30 minutes; a pickup within 24 hours takes what is still yours.
* New tests/e2e/holdings-replay.mjs.

S8. Pages (M5). Question: alive.

* lib/data/claude-overview.ts (liveState and the `daemon: 'running'` at :200 go), lib/session-item.ts (overviewState goes; it takes the state object), lib/data/today-projects.ts:38, roster.ts:80 and :343, lib/alerts.ts (its alive line). Every surface shows state()'s word. The 6-hour list filter (LIST_DROP_MS) stays; the times a row shows come from state()'s since. A computer-only row (no hook row) has no `since`: it shows the list's lastActiveAt.
* New tests/e2e/surfaces-replay.mjs. UI check: Claude, Sessions and Today at 390 and 1280 px, light and dark, before and after on real data, each state named in the report. What's new: "Claude, Sessions and Today say the same word for a session".

S9. Agent-side readers (M5). Question: alive.

* server.ts:478 and :622, lanes.ts:68 (laneOut takes a judged row; lanes.ts:25 went in S7, so the lanes.ts alive count goes from 1 to 0 here), need-sessions.ts:45, needs.ts:357, presence.ts:484 and :499, nudges-core.ts:22, search/sessions.ts:39. list_sessions gains reachable and why (lib/mcp/docs.ts).
* New tests/e2e/brief-replay.mjs. After this step `presenceState(` is called only by state.ts and unit tests, and the alive row loses its "Copies" text.

S10. Dispatcher and usage (M5). Questions: alive, placement, facts.

* lib/data/dispatcher.ts (its reconcile, near :481): finds the record by ccSessions, takes its rows through currentRows and placementOf, asks state(). Ended means offBy end.
* lib/data/claude-usage.ts: ingest finds the record by ccSessions; acct is its accountId when present; `ident` (the record id) is stored; readers group by ident, else by sessionId. worker/usage.mjs is unchanged.
* New tests/e2e/dispatch-clear-replay.mjs and tests/usage-session.test.mjs. docs/ops/dispatcher.md.
* S10 review, 15 Dec: no writer of record accountId; the worker's acct is per line. The account half of this step was not built (acct is never taken from the record); `ident` is.
* Before building, the builder runs both replays of R5c on dev and sees them fail for the stated reason. If one passes on dev, that half of the step is not built and the report says so (review finding 7).

7. REPLAY

Each replay line fails on dev today for the reason given. Guards are marked.

* Setup that every replay with "its process running" or "a current list" needs (R2, R4a, R4c, R4d, R5a): the presence row carries machineName and ccSession, and a device of the same person carries the list; evidence is read only for such rows (roster.ts:120-125). A replay without them judges as dev does and proves nothing.
* R2, case idle-off-no-wake (S2, tests/e2e/detection.mjs). Setup: a hook session with activity idle 90 minutes ago, lastSeen 60 minutes ago, no wait poll; the device's list written now with that session's process running (daemonList, detection.mjs:28). Send it a direct message. Must fail on dev: `assert.match(note, /idle; it reads it at its next turn/)`. On dev messages.ts:81 passes no worker evidence, so presence-state.ts:61-69 gives off and the note says off. The "not woken" half: with S3b the same session holds a poll and the note says "woken now"; without S3b it is not woken, and the plan says so.
* R1 (S1, unit, tests/session-state.test.mjs). A real pollStart held open gives reachable "now"; 6 seconds after it ends, "next-turn"; endedAt gives "no" and offBy end; a current list with running false gives stopped; the R2 row gives idle and gone false; the same row with no list gives off, silent, gone true. It fails on dev at the import: a test of new code, not a replay.
* G1 (S1, guard, tests/e2e/state-replay.mjs). A hook row with no activity and a call 2 minutes ago is idle for the Sessions list and for the wait route; an open poll shows as reachable now through list_sessions after S9.
* R3, case typed-names (S5, tests/e2e/key-hook-facts.mjs). Setup: device Victus-Knight with host victus; a hook start with account om and a transcript model; then a start_work with no hook header that types machine "Victus", account "om-max", model "Opus 4.8". Must fail on dev: `assert.equal(row.account, 'om')` and `assert.equal(row.machineName, 'Victus-Knight')`. Guard in the same file: the same arguments sent with the hook header (an old hook copy) are stored, so nothing breaks for it.
* R3a (S4). hook-facts.test.mjs: mcpCall with a stubbed fetch sends x-work-os-host equal to the encoded hostName (no such header on dev); the start body has no `host` key (guard for v6 finding B); a non-Latin value does not throw; the accountId fallback takes the file's id for OM@a.com against om@a.com and none for om@b.com. device-alias.mjs: a hook start with host VICTUS and an old row with machine VICTUS share one slot pool (`assert.equal(poolA, poolB)`, fails on dev: slots.ts:25 gives two keys); with two devices sharing the host, a slot by host is refused.
* R4a, case idle-off-no-wake, second face (S7, tests/e2e/holdings-replay.mjs). Setup: session A as in R2 (open, idle 90 minutes, process running) holds a Next line and has one unread direct message; sibling B of the same person posts a prompt event with deliver. Must fail on dev: `assert.equal(line.hold.key, keyOfA)` and the message's toSids still names A. On dev pickup.ts:124 judges A off with no worker evidence, so the sweep frees the line and moves the message.
* R4b, case dead-holdings (S7, same file). Setup: A holds Now and is the only session of its person; its rows are backdated 3 hours, no list. B of another person is live. Send a message to the project, and read the State as B. Must fail on dev: `assert.equal(stateOut.now.holderGone, true)`, `assert.match(note, /nobody of .+ is on .+ now/)`, and `assert.doesNotMatch(compact.now, /held by/)` on the compact text of get_state. On dev the State shows A as holder with no mark (states.ts:1038, :1065) and the note is the plain off text. The message still goes to A's key (decision 6). Second pass, same asserts: A's row is deleted, as after the 7 day expiry (no row is gone). The project header is checked by eye in the UI check of S7. Note (15 Dec review): the second pass asserts the State read only (holderGone, no "held by"); the send is refused as on dev, since A's row is gone and the lead has none.
* R4c (S7, same file). Lead with evidence: the Now holder is open and idle 90 minutes with its process running, and a sibling is live. A message to the project goes to the holder: `assert.deepEqual(toSids, [keyOfHolder])`. On dev messages.ts:138 judges the holder off and picks the sibling.
* R4d, busy with evidence (S7, same file). Setup: A holds Now; its row says a tool started 20 minutes ago and lastSeen is 20 minutes old; the device's list is current and says A's process is not running. B calls save_state set_now. Must fail on dev: `assert.equal(state.now.hold.key, keyOfB)`. On dev lanes.ts:25 judges A with no worker evidence, A reads working (an open tool counts for 2 hours), and states.ts:291 refuses B. Guard beside it, for cost 11: the same row with no list still refuses B.
* G4 (S7, guards). Three projects keep one open row (M1's guard, kept). A session ends with a handover, then SessionStart clear on the same record: its line is its own again when nobody took it, and the handover stays pickable (v6 finding A). Two rows of one key on P and Q, end_work on P: Q's row and holds are untouched (v6 finding C). A session ends, edits a line in the same turn, and 40 backdated minutes later the owner reports no holder for that line (v6 finding E). A session that holds a line calls end_work: 20 backdated minutes later the owner still reports it as the holder, at 40 minutes it reports none (cost 12, review finding 6). Four gone rows: one call sweeps three (v6 finding D). A Discord issue notice with the lead gone is stored with no toSids, and with a live lead it names the lead (decision 7). A save by B while the Now holder is gone leaves the stored Now hold as it is, and B's brief says Now is free to take (cost 13). flow-pickup.mjs:169-191 and flow-ms6.mjs:111, :119 stay green unchanged.
* G2 (S2, guard, tests/e2e/detection.mjs). An answered Need stays with a live asker. Two askers, each with a live sibling that holds Now: a chat row seen 2 minutes ago, and a hook row idle 5 minutes with no wait open. Answer each Need. Then: `assert.equal(need.handedTo, undefined)`; the holder's next prompt event with deliver does not carry the Need; the asker's next call carries "Need #N was answered". It passes on dev and must still pass after S2 (review finding 1).
* R5a, case surfaces-disagree (S8, surfaces-replay.mjs). One session with lastSeen 57 minutes ago (its last wait poll) and activity idle 90 minutes ago, its process running. Must fail on dev: `assert.equal(new Set(words).size, 1)` across Sessions, Claude and Today. On dev today-projects.ts:38 passes no worker evidence and says off while the roster says idle. The times are those of a real idle session whose waiter has just left (review finding 7); a check at 20 minutes would pass on dev (v6 finding I).
* R5b (S9, brief-replay.mjs). A hook row idle 5 minutes with an open Need it asked. Must fail on dev: `assert.equal(briefOthers[0].state, listSessions[0].state)`; server.ts:478 passes no Needs and says idle, the roster says waiting.
* R5c (S10). dispatch-clear-replay.mjs: a run on cc1, /clear to cc2 on one record, then the reconcile; `assert.equal(task.claude.state, 'running')`. usage-session.test.mjs: cc1 and cc2 of one record, worker account X, record accountId Y; one group, account Y. Tests: tests/e2e/usage-clear-replay.mjs (usage grouping on the real ingest). The account half was not built (see the S10 review note in section 5). I did not read dispatcher.ts or claude-usage.ts, so whether these fail on dev is not checked: the builder runs them on dev first and builds only what fails (S10).
* R6 (S6, backfill.mjs). Rows, a where key, a quiet folder and a code location on VICTUS with a record mapping it, plus another person's unmapped VICTUS row. After the script: one where key, the folder and location match the device, the unmapped row is untouched and counted. On dev the script does not exist.

8. SEEN ON PRODUCTION

Read-only unless marked. Om looks at the screens; the lead looks over SSH as workos.

* State (S1, S2, S8, S9): Om leaves a session idle for two hours with the PC awake. Sessions, Claude and Today all say idle. `list_sessions` shows its reachable. A message to it answers "idle; it reads it at its next turn (no wait open)", or "woken now" after S3b.
* Waiter (S3, S3b): on Om's PC, `ls ~/.claude/work-os/sessions/*.wait` shows a lock file for a session idle more than one hour after S3b.
* Facts (S4 to S6), in mongosh: `db.devices.find({}, {name: 1, hosts: 1})` shows lowercase hosts, at most 10; `db.slots.distinct("machine")` shows one value per device; `db.presence.distinct("machineName", {lastSeen: {$gt: ISODate("DEPLOY")}})` shows device names only; `db.presence.distinct("account", {lastSeen: {$gt: ISODate("DEPLOY")}})` shows no typed label.
* Holdings (S7): Om opens a project whose Now holder has been off for more than 30 minutes: the header reads "LABEL, off · Now is free to take" (S8 review, 15 Dec), and `get_state` from any session says Now is free to take. In mongosh, for a session Om left open and idle overnight: `db.presence.find({session: "SID"}, {swept: 1, movedTo: 1})` shows neither field, and its line in `db.states.findOne({_id: "PROJECT"}, {next: 1})` still carries its hold.
* Usage and dispatch (S10): `db.claudeUsageBuckets.distinct("acct", {at: {$gt: ISODate("DEPLOY")}})` shows one value per account; a dispatched task whose session ran /clear stays running on its task page.

EVERY REVIEW FINDING

"Moot" means the thing the finding attacks is not built, and the reason is the design above.

Review 528fd25a0c (v2):
1. A released session comes back still off. Moot: no release, no reopen.
2. P3b breaks slot, get_project and quiet folders on the WORK_OS_KEY path. Handled: factsOf's last source is the session's own row, and hook arguments still count when the hook header is present (S5).
3. The off note breaks step 1 tests and is false for silence. Handled: notes by offBy, and the changed assertions are listed (S2).
4. Cron bound, dry run, clock. Moot: no cron work.
5. end_work releases a handover's holdings when the write fails. Moot: end_work releases no holds. docs.ts:216 is corrected in S7.
6. R2a cannot pass in P2a. Handled: R1 asserts the owner directly; the replay is R2 in S2.
7. R5b never passes. Handled: R5b uses a hook row idle 5 minutes with an open Need.
8. The backfill maps hosts wrongly; hosts unbounded. Handled: S6 maps through agentIdentities; cap 10; name first, host only when one device has it.
9. Header facts need validators and encoding. Handled: S4.
10. Waves and test writers. Answered: the steps are serial; the replay is the first commit of its step and the reviewer runs that commit alone.
Smaller points: slot lease left alone (stated); S10 uses placementOf; roster-needs.ts is an owner for the openNeedRows pattern (S1); the accountId fallback lives in sessionAccount (S4); What's new and ops docs are named per step; the enforcement plan's checks are followed as in force (not read by me).

Review c65c73b3dd (v3):
1. The cron can release a live session that moved. Moot.
2. Sessions with no record never hand off after P5b. Handled: the turn sweep is kept and selects by rows, not records (S7).
3. The P3b gate misses Linux PCs and cloud repos. Moot: no gate; old copies keep working through the hook header (S5), and Q5 lists copies with no header.
4. A failed handover is never released. Moot.
5. `released` can stick. Moot.
6. reopenPlacement copies reopenLeftBehind. Moot.
7. The accountId fallback must live inside sessionAccount. Handled (S4).
8. R3a written against what P3b removes; hosts lowercased. Handled: R3a asserts headers and the alias; hosts are lowercased by the server.
9. R2c needs pushUp true. Moot: no heartbeat piece.
10. One clock. Handled: state() takes `now`; nothing else has a clock.
11. askerGone has no effect. Moot: not built; reachesPhone is left as it is.
12. The comeback id is not in ids. Moot.
13. Dry run before releaseSince. Moot.
14. Test writers, two writers of launcher.md, probe P0 not read-only. Answered: serial steps; probe W states all it changes; P0 is dropped (the fallback is harmless either way; listed under Not checked).

Review 54426d47ae (v4):
1. The handOff pass drops the X-row work of a moved session. Moot: no pass. The turn sweep handles an ended X row as today (G4).
2. The handOff pass starves. Moot.
3. A key-type test in the cron fails check:owners. Handled: isChatRow and notChatFilter move to resolve.ts (S7); state.ts takes a filter and tests no key type.
4. A released session with no record cannot come back. Moot.
5. A handover nobody picks up keeps its holdings. Answered: its holds lapse by read after 30 minutes; a pickup within 24 hours takes what is still under its key (cost 5).
6. The e2e switch turns release on for all suites. Moot.
7. G3 keeps waves off production. Moot: no G3.
8. A group with several current rows. Moot: no groups; state() judges rows.
9. server.ts:1480 `hook: prev?.hook ?? 5`. Handled (S4).
10. The accountId fallback compares the full email. Handled (S4).
11. R2c: no usage pending. Moot.
12. applyAck with a release-only ack. Moot.
Also: askerGone dropped, and needs.ts:334 left alone, as that review agreed.

Review e29090e10d (v5):
1. Events after end_work reopen the session and break the 24 hour wait. Moot: nothing depends on the row staying closed.
2. A dead session with no live target keeps its lines 7 days; unread never move. Answered: the lines stop nobody (lanes.ts:44-49) and read as free through the owner; unread wait for that person's next session there (cost 2).
3. Holding P3b back leaves P3a hooks sending nothing. Handled: hooks keep sending arguments; nothing is held back.
4. P5b breaks flow-pickup.mjs and flow-ms6.mjs. Handled: the turn sweep stays; both suites are guards in G4.
5. GONE_MIN in holdings.ts fails check:owners. Handled: state() answers gone; lanes.ts loses its threshold.
6. No replay of case 5.2. Handled: R2, and R4a for its second face.
7. The 20 second budget starves people. Moot.
8. A re-released session cannot come back. Moot.
9. Release races a session coming back. Moot. The sweep's own race is today's: a row seen alive again is not followed past (pickup.ts:111) and is swept again only after it was seen alive (pickup.ts:153).
10. maxDuration is not the real limit. Moot.
11. P2c is redundant after P2a. Handled: dropped.
12. The 51-dead-rows guard. Moot.

Review 579b6ea991 (v6):
F5 wording. Handled: liveRows takes a filter; notChatFilter lives in resolve.ts.
F6 half fixed. Handled: the Case and R2 say which half is fixed; S3b fixes the wake if Om says yes.
A. The start route is an entrance. Handled: listed in section 3; no special case is needed; guard in G4.
B. `host` breaks old servers. Handled: no `host` in the start body; R3a guards it.
C. end_work on a key group. Moot: no group; guard in G4.
D. handOffOn drops the cap of 3. Handled: the cap stays; guard in G4.
E. Holds taken after end_work stay for days. Handled by read; guard in G4.
F. An R4b guard tests nothing. Moot; the replays here backdate rows in the database, and the event route judges at the real clock.
G. The 24 hour release misroutes replies. Moot.
H. The comeback block overstates. Moot.
I. R5a's reason. Handled: the check is at 60 minutes, against today-projects.ts:38.
Its simpler design (question 5): weighed above; this plan takes its points 4 and 5 and its split of "end" from "release", and goes one step further by not releasing at all.

Review cbbfb35df4 (v7, the final review):
1. High. S2 hands a Need answer away from a live asker. Handled: the rule is "the asker is off" again, judged with evidence; "tell both" is not possible, for the reason in section 5 (deliver.ts:57-59). Guard G2. The idle asker without a wait is cost 7 and decision 2.
2. Medium. busy() has no worker evidence at four sites. Handled: busy is a test of the judged state at all four (S7). Replay R4d. The case with no worker list is cost 11.
3. Medium. The Now holder is printed by the project header and stateCompact, not the State card; stateOut is pure. Handled: section 3 lists every place and every caller; S7 passes the holders answer in through one join function; R4b asserts the compact text; a hold with no row is gone.
4. Medium to low. Two callers of leadOf were missing. Handled: all four are named in S7 with what each does when the lead is gone; decisions 6 and 7.
5. Low. "lanes.ts alive baseline goes to 0" was wrong in S7. Handled: 1 today, about 5 after S1's --init, 1 after S7, 0 after S9.
6. Low. A line lapses 30 minutes after end_work, not at once, and nothing pinned it. Handled: stated as cost 12 with its reason, and pinned in G4.
7. Low. R5a's setup could not happen; R5c is unverified. Handled: R5a uses lastSeen 57 minutes and activity 90 minutes; the S10 builder sees R5c fail on dev before building.
8. Low. Two route citations came from reviews. Handled: the S4 builder reads both and reports the lines.
Also from that review: replays that need evidence say what the row and the device must carry (section 7, first line); the auto-take's reason is stated (design, section 3, cost 13); "woken now" is tied to pollOpen and, past 57 minutes, to S3b (S2).

9. NOT CHECKED

* Plans v3, v4 and v5 in full: known to me through v6 and the reviews. The M1 plan e2882f4b6c, note 4b730fb394 (v1 or v2) and the enforcement plan b191ce2826: not read. I rely on the lead's statement that 4b730fb394 adds deliverFor to the start route.
* Production data: how many stored holds belong to gone sessions, how many sessions run with no hook header (query Q5), how many key rows are shared by chats.
* Probe W (a waiter longer than one hour). S3b waits on it.
* Whether CLAUDE_CODE_ACCOUNT_UUID is always set for hooks. The fallback in S4 is safe either way.
* Whether both branches of app/api/mcp/[[...key]]/route.ts:181-182 put `hook` into the request context. Line 182 does; line 181 was cut off in my read. The builder confirms before S5.
* start/route.ts:56-102 (the strict body and hostOf): taken from the v6 review and v6, not re-read by me.
* worker/core.mjs was read on dev only; worker/hook-lanes.test.mjs:95, lib/data/dispatcher.ts, lib/data/claude-usage.ts, lib/alerts.ts, quiet-folders.ts, code-locations.ts and lib/types.ts: line numbers carried from v6, not re-read.
* Whether R5c fails on dev for the stated reason.
* Whether any script or person relies on a sibling's turn taking an open idle session's messages (cost 7), or on a hook row with no activity counting as working.
* Whether the import cycle between deliver.ts and messages.ts forces the note builder into its own file (S2 names the fallback).
* The app components that print the Now holder: found by grep for `holder` and `holderState` (purpose-header.tsx, state-card.tsx, session-row.tsx). A component that gets the label another way would be missed; the builder greps again before the UI check.
* Mail delivery paths. Of Discord only tellLead (lib/discord/issues.ts:53-63) was read.
* How state()'s extra reads (one devices query, one Needs query per call) feel inside the 600 ms prompt post (worker/hook-user-prompt.mjs:11, from the v6 review). The sweep keeps its cap of 3, and the builder measures the event route before and after S7.
* How sendMessage words its note for a target with no toSids (tellLead's fallback): messages.ts:219-348 was read, the note for this case was not traced to its text. The builder reads it and makes it say "it waits for the owner's next session".
* How the agent callers of the State out (server.ts:467, :657, :1573, :1577) get their lane marks today, and so whether the one join function replaces a second copy there.
* Whether R4d fails on dev as stated: reasoned from presence-state.ts and lanes.ts:25, not run. The builder sees it fail first, as for every replay.
* The owners counts after each --init and --update: my counts are from grep; the check's printed numbers decide.
* The wording of the set_doing answer (server.ts:1516-1517) against the "not off" rule for a set_doing hold.
* How many sessions on production sit open and idle while they hold lines (cost 10), and how often a session crashes with a tool open on a PC with no worker (cost 11).
* Whether anyone relies on the Stop-hook reminder to save the State while the Now holder is gone (cost 13).

Code read for this plan, on D:/Work/Delpat/projects/Om/wos-b at d57bbbf unless marked: lib/data/presence-state.ts, lanes.ts, pickup.ts, deliver.ts, session-move.ts (lib/), lib/session/placement.ts, lib/session/resolve.ts, lib/agent-sessions.ts:60-194, lib/data/states.ts:205-394, :622-682, :936-946, :1030-1042, lib/data/messages.ts:60-150, :236-290, lib/data/needs.ts:344-358, :536-568, lib/data/roster.ts:100-146, :320-362, lib/data/claude-overview.ts:120-135, :180-206, lib/data/presence.ts:180-290, :400-500, lib/data/handovers.ts:76-95, :150-170, lib/mcp/server.ts:470-484, :1653-1733, lib/live.ts (exports and :186-192), app/api/agent/wait/route.ts, worker/hook-wait.mjs, worker/claude-account.mjs:1-36, worker/core.mjs:28-44 and :340-362, docs/ARCHITECTURE.md, tests/owners.json, docs/flows/session-messaging.md:100-136, docs/ops/hosting.md:901-905, tests/e2e/detection.mjs:24-62, flow-pickup.mjs:166-192, flow-ms6.mjs:104-124; D:/Work/Delpat/projects/Om/work mode os (dev): docs/ARCHITECTURE.md, tests/owners.json. Notes read: audit 5e073d193f, plan v6 86fde6e6f8, reviews 528fd25a0c, c65c73b3dd, 54426d47ae, e29090e10d (through my earlier reading) and 579b6ea991 (in full).
Read again or new for v7.1, same worktree: lib/data/lanes.ts (all), pickup.ts:54-180, session-move.ts, states.ts:160-170, :272-340, :586-636, :676-685, :915-946, :1022-1074, :1182-1226, roster.ts:108-190, :326-362, nudges.ts:23-51, messages.ts:80-145, :197-348, :484-495, needs.ts:348-358, :535-567, deliver.ts:37-59, :150-250, lib/discord/issues.ts:53-63, lib/mcp/server.ts:454-487, :1516-1577, :1652-1733, :1833-1837, lib/agent-sessions.ts:128-161, lib/data/handovers.ts:86-175, lib/data/presence.ts:434-499, lib/live.ts:125-189, app/api/agent/wait/route.ts:48-115, app/api/agent/event/route.ts:133-137, components/purpose-header.tsx:57, :99-102, app/(app)/projects/[id]/state-card.tsx:140-180, tests/e2e/flow-ms6.mjs:18-123, flow-pickup.mjs:160-191, tests/owners.json; review cbbfb35df4 in full.

CHANGES FROM V7

* Need answers (S2): the hand-over test is "the asker is off" again, not "the asker has no wait open"; guard G2 added (review finding 1).
* busy (S7, section 4): judged with worker evidence at all four call sites, as a pure test of the judged state; replay R4d and cost 11 added (review finding 2).
* Display (S7, section 3): the Now holder's real printers are named (project header, stateCompact, lineHeldText), with all eight callers that build a State out and one join function; the State card was wrongly named in v7 (review finding 3).
* No row counts as gone: holders loads the rows a hold key names at any age; R4b has a second pass with the row deleted.
* leadOf (S7): all four callers named; tellLead uses the owner fallback when the lead is gone; the gone-lead note no longer says "their next session there takes it" (review finding 4, cost 9).
* The set_doing hold is named as part of the rule (in force while not off) with its five readers.
* holdKeyOf, holdsNowOf and holdsOf move into holdings.ts unchanged, so the new owners pattern has nothing left outside the owner.
* holders is computed once per save and once per brief; freeLines stops loading every row of the project.
* S1: state() must be callable with only the organisation; the poll record lives in the hub live.ts already has.
* The lanes.ts baseline numbers are corrected: 1, about 5 after S1, 1 after S7, 0 after S9; lanes.ts:25 moves from S9 to S7 (review finding 5).
* The 30 minutes a line stays in force after end_work is stated (cost 12) and pinned in G4 (review finding 6).
* R5a uses a real idle session's times; the S10 builder sees R5c fail on dev before building (review finding 7).
* The S4 builder reads the two routes cited from reviews before writing the header guard (review finding 8).
* Replays that need worker evidence say what the row and the device must carry.
* The auto-take's reason is stated; costs 9 to 13 and decisions 6 and 7 are new; decision 2 now also covers Need answers; cost 7 no longer claims S2 covers them.
* Section 5 gains six verified facts; section 8 names the project header in place of the State card; section 9 drops what was checked and adds what v7.1 left open.
* Everything else is v7's text, unchanged.
