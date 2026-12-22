# Plan: choose how many heavy slots a computer has

Questions touched: none (reasons in section 2). The builder agent accepts that line, or "Plan review: build".

## 1. Case
- Om asked how to increase slots, then "set it at 5" (this chat, 23 Dec 2026). Nothing in the app sets the limit.
- The limit is `cap` on the `slots` record (`lib/data/slots.ts:63, 68, 136`; default 2 at `:20`).
- That record has a TTL index of 86,400 s on `touchedAt` (`lib/db.ts:812`). `touchedAt` moves only on creation, acquire, renew and release. After a day without any of these the record goes, and the limit with it.
- The lead reports setting 5 by hand on production on 23 Dec. The record id was not given to me and I did not look at production.

## 2. Questions touched
None. The table in `docs/ARCHITECTURE.md` is about Claude sessions, and a computer's slot limit is a stored setting, not one of its questions.
- "Where does a stored fact come from (machine)?": uses the owner. The computer still comes from `factsOf` and `resolveMachine`, unchanged.
- Ownership inside the code: the device record stores the limit, and `lib/data/slots.ts` is the only module that reads or writes it. The pure rule is in `lib/slot-limit.ts`.

## 3. Entrances

**Reads of the limit**

| Entrance | Covered |
|---|---|
| `slot` acquire, with and without `wait_seconds`, from a session or a subagent lease (`lib/mcp/server.ts:1629-1640`) | Yes. The limit is read on every attempt. |
| `slot` release (`server.ts`, two calls) and `end_work` (`server.ts:1758`), through `releaseSlot` | Yes. The `cap` in the answer comes from the new reader. |
| `acquireSlot` (`slots.ts:117`; I found no caller) | Yes, signature only. |
| Now line: `slotHolders`, `roster.ts:226-228`, `now-tab.tsx:84-88` | Yes. |
| Set up › Computers | New. |
| `session-move.ts:138` (moves holds after /clear) | Left out. It never reads the limit. |
| Dispatcher and session start | Left out. The dispatcher has its own limit, `maxConcurrent` (1 to 4, `lib/data/dispatcher.ts:29-30`), and does not import `slots.ts`. Its "at most 2" texts (`docs/ops/dispatcher.md:12`, `give-to-claude.tsx:128`) mean that other limit: do not touch them. |

**Changes of the limit**

| Entrance | Covered |
|---|---|
| The computer's person, signed in, phone or desktop | Yes. |
| Another member, or a revoked computer's id | Refused. The scoped door limits `devices` to their owner (`lib/scope.ts:51`), and the filter has `revokedAt: null`. |
| API key or MCP | No tool added. The setter also refuses `caller.via !== 'session'`, as `createDevice` does. A model that is told "full" must not be able to raise its own limit. |

**Kinds of computer**
- **Device record** (slot key = device id): its own setting.
- **Name only** (slot key `u:<user>:<name>`): stays at the default of 2, and a `cap` set by hand still counts while that record lives. No control, because nothing durable exists to hold it. The way to get one is Add this PC. Do not create a device or settings record for a bare name.
- **Removed and added again**: a new device, so the default. Replace key keeps the same record, so the limit stays.

## 4. Facts

| Value | Source |
|---|---|
| `devices.heavySlots` (integer 1 to 10, absent = never set) | The person's tap, or the one-time copy of `slots.cap` |
| Limit in force | `heavySlots`, else the old `slots.cap`, else 2 |
| Held | Live leases on the `slots` record, unchanged |
| Computer id in the action | The signed-in person's own list; the server checks ownership |

None comes from text a model typed.

## 5. Outside assumptions
- **Probe, before release:** the hand-set production record's `machine` is a device id, not `u:...`. Someone with production read access runs: `db.slots.find({cap: {$exists: true}}, {machine: 1, cap: 1, touchedAt: 1})`. If it starts with `u:`, the copy cannot apply: Om sets 5 with the control after release, on the computer his sessions resolve to. The build is the same either way.
- MongoDB single-document updates are atomic. The present code already relies on this.
- Nothing else about Claude Code or the OS is assumed.

## 6. Steps
Commit the replay (section 7) first and see it fail.

**1. `lib/slot-limit.ts` (new, no server import, so the client can use it)**
```ts
/** Heavy slots a computer allows at once: the person's setting, else the default. Read only through lib/data/slots.ts. */
export const DEFAULT_SLOTS = 2;
export const MIN_SLOTS = 1;
export const MAX_SLOTS = 10;
export const validSlots = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= MIN_SLOTS && (n as number) <= MAX_SLOTS;
/** `old`: a cap on the slots record, from before the limit was kept with the computer. */
export const slotLimit = (own: number | undefined, old: number | undefined): number => Math.min(MAX_SLOTS, Math.max(MIN_SLOTS, own ?? old ?? DEFAULT_SLOTS));
```

**2. `lib/db.ts`**
- `DeviceDoc` (:622): add `heavySlots?: number`, commented "How many heavy slots its person allows at once; absent: the default (lib/slot-limit.ts)".
- `SlotDoc` (:520-521): keep `cap?`, commented as the old place, still read when the computer has no setting. Remove "default 2".
- No index change.

**3. `lib/data/slots.ts`**
- Remove `DEFAULT_CAP`. Rewrite the header comment (:7-17): the limit is the computer's setting, and the TTL removes only leases.
- `const isDevice = (key: string) => !key.startsWith('u:')`.
- New `limitOf(s, key): Promise<number>`: reads, in one `Promise.all`, the device (`{_id: key}`, projection `heavySlots`, only when `isDevice(key)`) and the slots record (projection `cap, ownerId`). Returns 0 when the slots record exists and belongs to another person, else `slotLimit(dev?.heavySlots, doc?.cap)`.
- `prepareSlot` (:47-64): keep the create, owner check and expired-lease pull. Then, if `isDevice(key)` and `doc.cap !== undefined`, copy once: `devices.updateOne({ _id: key, heavySlots: { $exists: false } }, { $set: { heavySlots: slotLimit(undefined, doc.cap) } })`. The `$exists` condition means it can never overwrite a person's choice. Return `Promise<void>`.
- `tryAcquire` (:81): drop the `cap` parameter and start with `const cap = await limitOf(s, key)`. Keep the `cap < 1` refusal and the `holds.<cap-1>` guard as they are.
- `answer` (:66): take the limit as an argument. For a full computer, `retryAfterSeconds` counts to the lease whose end brings holders below the limit: sort the end times ascending and take index `holds.length - cap`. At exactly full that is index 0, as today.
- `acquireSlot`: `await prepareSlot(s, key); return tryAcquire(s, key, holder);`
- `releaseSlot` (:122): pass `(await limitOf(s, key)) || DEFAULT_SLOTS` to `answer`.
- `slotHolders` (:131): answer for every key asked, with `held: 0` when there is no slots record. Read limits in the same `Promise.all` with `(await orgWide(s.orgId)).devices.find({ _id: { $in: keys.filter(isDevice) } }, { projection: { heavySlots: 1 } })`. `orgWide` is needed because the Now line already shows teammates' "n of m", and the scoped door would hide their setting and show 2. `lib/session/state.ts` reads devices the same way. Only the number is read.
- New `setSlotLimit(caller: Caller, deviceId: string, n: number): Promise<number>`: refuse `via !== 'session'`; refuse `!validSlots(n)` with "Choose 1 to 10 heavy slots."; then scoped `devices.updateOne({ _id: deviceId, revokedAt: null }, { $set: { heavySlots: n } })`; no match gives "That computer does not exist or was removed.". Throw `SafeError` from `../auth`: `run()` in `setup-actions.ts` shows only that class. No fresh sign-in needed, as this is not a credential.

**4. `lib/mcp/server.ts:1629-1634`**
- `await prepareSlot(s, key);` and `tryAcquire(s, key, holder)`. A request that waits now sees a changed limit on its next poll (2 s). No tool argument is added.

**5. `lib/mcp/docs.ts:220`**
- Replace "A computer allows 2 heavy slots at once across all sessions on it; if it is full" with "Each computer has a limit across all sessions on it, set by its person in Work OS (Claude › Set up); the answer gives it as cap. If it is full".
- Line 227 (`end_work`) states no number: leave it.

**6. `components/ui/stepper.tsx` (new, client)**
- Props: `value, min, max, disabled, onChange(next), fewer, more` (the two aria-labels).
- Same frame as `dispatcher-setup.tsx:107-117`, but with two `IconButton`s (already 44 px on phone, 36 px from md) and a `text-body` value that keeps `aria-live="polite"` and `data-cap-value`. No raw `<button>` and no `text-[..px]`: `check:ui` refuses both in a new file.
- Use it in `dispatcher-setup.tsx:107-117` with the same labels, "One fewer task at a time" and "One more task at a time". Then run `npm run check:ui -- --update`.

**7. `app/(app)/claude/setup-actions.ts`**
- `setSlotLimitAction(id: string, n: number): Promise<R<number>>` = `run(c => setSlotLimit(c, String(id), n))`.

**8. `app/(app)/claude/setup-tab.tsx`**
- After the `Promise.all` (:32), read `slotHolders(me, devices.map(d => d.id))` and pass `slots={Object.fromEntries(...)}` to `<Computers>` (:77).
- Do not put this in `listDevices`: `lib/get-started.ts:39` calls that too, and it would add cost there.

**9. `app/(app)/claude/computers.tsx`**
- Inside `<div key={d.id}>`, after the row (:133) and before `ComputerFolders`, add an always-visible line, `data-slot-limit={d.id}`, indented to the name: "Heavy slots", the hint "Builds, tests and browsers at once", then the `Stepper`.
- It is a line of its own because the row already has three buttons at 390 px.
- Labels: `One fewer heavy slot on ${d.name}` and `One more heavy slot on ${d.name}`.
- Value: the saved local value, else `slots[d.id]?.cap`, else `DEFAULT_SLOTS` (a computer just added). Drop the local value when a new `slots` prop arrives, using the same pattern as `seenInitial` (:42-46).
- Saving follows `DispatcherProvider.save`: send the absolute number, show it at once, disable while saving, and on failure restore the old number and show a toast.
- When `held > cap`, the hint reads "`<held>` running now; new ones wait".

**10. `lib/data/roster.ts:72, 227-228` and `now-tab.tsx:84-88`**
- Add `mine: boolean` to `Roster.machines`, true when the row's `userId === s.userId`.
- Keep the Now text. When any listed computer is `mine`, end the line with a "Change" link to `/claude?tab=setup` (underlined, `min-h-11 md:min-h-0`).

**11. Docs, same commit**
- `docs/HANDOVER.md:210` (Heavy slots): the limit is `devices.heavySlots`, 1 to 10, default in `lib/slot-limit.ts`, set by the computer's person in Claude › Set up; name-only computers use the default; lowering never ends a running hold; the old `slots.cap` is read and copied once.
- `docs/HANDOVER.md:526` (Claude page): the control and the Change link. Section 8, shared UI pieces: `Stepper`.
- `docs/OVERVIEW.md:41` (Set up): add "heavy slots per computer".
- `tests/e2e/flow-w3.mjs:1-2` comment: "2 by default".

**12. `lib/whats-new.ts`, first entry**
- id `heavy-slots-per-computer`; date = the day it goes live.
- title "Choose how many heavy slots a PC has".
- line "Set how many builds, test runs and browsers Claude may run at the same time on each of your computers, from 1 to 10."
- where "Claude › Set up › Let Claude work on your PC"; href `/claude?tab=setup`.

### Behaviour when the limit changes
- **Lowered below what is held** (4 held, limit now 2): nobody is stopped. `holds.1` exists, so new requests are refused until fewer than 2 remain. Holders can still renew. The screen may say "4 of 2".
- **Raised:** the next request, or the next poll of a waiting one, gets in.
- **Concurrent requests:** never more than the limit each attempt read. An attempt that read the old limit just before a lowering can still add its hold. This is accepted: it is the same as having asked a moment earlier. Closing it would need a second copy of the limit on the slots record.
- **Two tabs:** the last number saved wins.

## 7. Replay

**`tests/e2e/flow-w3.mjs`, new block. This is the case.**
1. Insert a device `W3-CAP` owned by ME, and a `slots` record: `_id: ${ME.orgId}:${devId}`, `machine: devId`, `ownerId: ME.userId`, `orgId`, `kind: 'heavy'`, `cap: 5`, `holds: []`, `touchedAt: now`.
2. Acquire once with machine `W3-CAP`, then release.
3. Delete that slots record. This is what the TTL does after a day.
4. Acquire from 6 sessions, one after another. Expect 5 acquired, the sixth refused, and `cap === 5`.

**The line that must fail on dev today:** "W3: the limit outlives the slots record: 5 of 6 get a slot". By reading the code, dev gives 2 of 6. I did not run it.

**More checks in `flow-w3`**
- `heavySlots: 3` on a device: 10 concurrent requests, exactly 3 acquired.
- 3 held, then `heavySlots: 1`: a new session is refused, a holder renews, and after two releases a new one is still refused. After the third release it gets in.
- A request with `wait_seconds: 8` on a full computer gets in when `heavySlots` is raised meanwhile.
- A slots record with `cap: 5` beside a device with `heavySlots: 1`: the limit is 1 and `heavySlots` is not overwritten.
- The existing name-only checks (cap 2) stay unchanged.

**Unit, `tests/slot-limit.test.mjs` (new):** `slotLimit` order (own, old, default) and clamping; `validSlots` refuses 0, 11, 2.5, '3' and NaN.

**`tests/e2e/claude-page.mjs`, Set up part (:375 on), both widths**
- One tap on + saves `heavySlots: 3` on Om-PC, and a reload shows 3.
- - is disabled at 1 and + at 10; the buttons are at least 44 px on phone; no sideways scroll at 390.
- Through the file's `actionOf` helper: another member's computer id, 0 and 11 are refused, and nothing is written.
- With a slot held, the Now line shows "n of 3" and Change opens Set up.

**Run, in a heavy slot:** `bash tests/e2e/run.sh flow-w3 claude-page dispatcher-ui flow-h5 key-hook-facts leak-audit budgets`, then `npm run check`. `dispatcher-ui` must pass with no edits. `/claude` gains one database read, so `budgets` must pass without raising a number.

**Look at by eye, 390 and 1280 px, light and dark**
- Set up with one computer and with two (one with a 40-character name), Folders open and closed.
- Values 1, 2 and 10; the "running now" hint.
- Step 3's dispatcher control beside a screenshot of dev: it must look the same.
- Now line with one own computer, and with own plus a teammate's.

## 8. Seen on production
- **Om, on his phone:** Claude › Set up shows his computer with 5. If it shows 2, the old record had expired or was keyed by name: tap + to 5 once.
- **Next slot call by any session of his:** the answer says `"cap": 5`, and the Now line shows "n of 5".
- **Someone with production read access:** `db.devices.find({heavySlots: {$exists: true}}, {name: 1, heavySlots: 1})` shows his computer with 5 after the first acquire.
- **The proof of the case:** after a day with no slot call the limit is still 5.
- **Later, separate small task:** remove the `slots.cap` fallback and copy.

## 9. Not checked
- Production: whether the record with 5 exists, its key, its `touchedAt`, and whether Om's PC resolves to a device.
- No test, build or browser was run; everything here is from reading `dev` at cbbda08. The `budgets` headroom is not measured.
- Whether 5 or 10 heavy jobs fit in this PC's 32 GB. The maximum of 10 is my choice, not a measured limit.
- The full Orders in Work OS, for text that says 2.
- Whether open branches (`ui-settings`, `redesign-int`, the builder slots) change the same Set up files.

## 10. Added by the lead (23 Dec)
- The probe in section 5 is answered: the production slots record has `cap: 5` and its key is a device id, so the one-time copy applies.
- Om's global CLAUDE.md already says 5. The Orders hold no limit.

## 11. Changes after review (23 Dec). These win over the sections above
Plan review: build, with these changes.
1. Step 7: `setSlotLimitAction` calls `revalidatePath('/claude')` after a successful save, as `message-actions.ts:18` does; the other setup actions stay as they are. Step 9: save through `write()` from `./auto-refresh`. New check in `claude-page`: tap +, open Sessions, come back at once: still 3.
2. Reads of the limit also include the MCP tool `list_sessions` (`server.ts:1939`), through `roster()` and `slotHolders`: covered, answer shape unchanged.
3. Step 3: in the `cap < 1` refusal pass `DEFAULT_SLOTS` to `answer`; compute `retryAfterSeconds` only when `holds.length > 0`.
4. Step 10 is dropped: no `mine` field and no Change link, nor its test, by-eye line and HANDOVER mention. Keep the check that the Now line says "n of 3".
5. The `slots.cap` fallback and the one-time copy are dropped. Read only `devices.heavySlots`, else the default. `slotLimit(own)` takes one argument. Remove `cap` from `SlotDoc` and every read of it. The lead records 5 on Om's computer as part of the release, on Om's yes.
   - The replay: a device `W3-CAP` with `heavySlots: 5`; acquire once and release; delete the slots record; 6 sessions acquire, 5 get in, the sixth is refused, `cap === 5`. Dev ignores the field and gives 2 of 6.
   - Drop the check with a `cap: 5` slots record beside `heavySlots: 1`, and the unit cases for the old value.
6. Delete `acquireSlot`: it has no caller.
7. Step 8: when `slotHolders` fails, `slots` is undefined; the control then shows a dash and both buttons are disabled, never the default. `<Computers initial={devices} />` is at `setup-tab.tsx:69`.
