import 'server-only';
import { randomBytes } from 'node:crypto';
import type { SlotDoc } from '../db';
import { SafeError } from '../auth';
import type { Caller } from '../caller';
import { orgWide, scoped, type Scope } from '../scope';
import { DEFAULT_SLOTS, MAX_SLOTS, MIN_SLOTS, slotLimit, validSlots } from '../slot-limit';
import { sessionKey, type Ident } from './presence';

// Heavy slots (docs/archive/plan-1-3.md slice 7): a builds-and-tests session asks for a heavy slot on its machine before
// it starts a build, a test run or a browser, so a computer is never asked to run more at once than it can bear. The
// limit is the computer's setting (`devices.heavySlots`, set by its person in Claude › Set up; else the default in
// lib/slot-limit.ts, which is all a name-only computer has), counted across every session on it. A hold is a 30-minute
// lease: a session that disappears frees its slot by itself; one still working renews it by asking again. This is the
// only module that reads or writes the limit.
//
// One document per machine holds the leases, and every change is a single-document update with its condition in the
// filter, so concurrent requests can never put more holders in than the limit each attempt read (no pipeline update
// needed: the door forbids them). The machine is the device id when the name resolved to one of the person's computers
// (lib/data/presence.ts resolveMachine), else the name the caller reported, kept apart per person (two people who both
// call theirs "laptop" are two machines). The document records its person (`ownerId`) and every write filters on it, so
// only that person changes it; it is read org-wide only to show "2 of 2" next to a worker. A document untouched for a day
// is removed (TTL): only leases are lost with it, never the limit.

export const LEASE_MS = 30 * 60_000;
export const MAX_WAIT_S = 20;
export const POLL_MS = 2000;

/** The machine's key: its device id, or the reported name scoped to the person. */
export const machineKey = (userId: string, r: { machine: string; machineName?: string }): string => (r.machineName ? r.machine : `u:${userId}:${r.machine.toLowerCase()}`);

type Holder = { h: string; session: string; userId: string };
/** A lease: made by the server (newLease), held as `userId:lease:<id>`. */
export const LEASE_RE = /^l-[a-z2-9]{10}$/;
export const newLease = (): string => 'l-' + [...randomBytes(10)].map(b => 'abcdefghijklmnopqrstuvwxyz23456789'[b % 34]).join('');
/**
 * Who holds. With a session id: the session. With none and a lease: the lease (a call with no session id holds by the lease its acquire
 * returned). With neither: the key, which only a release uses, for holds made before leases existed.
 */
export const holderOf = (i: Ident, lease?: string): Holder => {
  if (i.session) return { h: sessionKey(i), session: i.session, userId: i.userId };
  if (lease) return { h: `${i.userId}:lease:${lease}`, session: 'no session', userId: i.userId };
  const session = `k:${i.keyId ?? i.agent}`;
  return { h: `${i.userId}:${session}`, session, userId: i.userId };
};
export type SlotAnswer = { acquired: boolean; machine: string; cap: number; held: number; holders: { session: string; minutesLeft: number }[]; /** When full: seconds until the lease ends that brings the holders below the limit (the earliest, unless the limit was lowered). Retry then, or after a release. */ retryAfterSeconds?: number };

const docId = (s: Scope, key: string) => `${s.orgId}:${key}`;
const isDevice = (key: string) => !key.startsWith('u:');
const isDup = (e: unknown) => (e as { code?: number })?.code === 11000;

/** Makes sure the document exists and drops leases that ended. Once per request, not once per poll. */
export async function prepareSlot(s: Scope, key: string): Promise<void> {
  const c = await scoped(s);
  const _id = docId(s, key);
  const now = new Date();
  if (!(await c.slots.findOne({ _id }))) {
    try {
      await c.slots.insertOne({ _id, machine: key, kind: 'heavy', ownerId: s.userId, touchedAt: now, holds: [] } as unknown as SlotDoc); // the door stamps orgId
    } catch (e) {
      if (!isDup(e)) throw e; // another request created it first
    }
  }
  await c.slots.updateOne({ _id, ownerId: s.userId }, { $pull: { holds: { until: { $lte: now } } } });
}

/** The limit in force on this person's machine; 0 when its document belongs to another person (not ours to change). */
async function limitOf(s: Scope, key: string): Promise<number> {
  const c = await scoped(s);
  const [dev, doc] = await Promise.all([
    isDevice(key) ? c.devices.findOne({ _id: key }, { projection: { heavySlots: 1 } }) : null,
    c.slots.findOne({ _id: docId(s, key) }, { projection: { ownerId: 1 } }),
  ]);
  if (doc && doc.ownerId !== s.userId) return 0;
  return slotLimit(dev?.heavySlots);
}

function answer(d: SlotDoc | null, key: string, cap: number, acquired: boolean, now: number): SlotAnswer {
  const holds = (d?.holds ?? []).filter(x => x.until.getTime() > now);
  const ends = holds.map(x => x.until.getTime()).sort((a, b) => a - b);
  // The lease whose end brings the holders below the limit: the earliest when exactly full, a later one after a lowering.
  const retry = !acquired && holds.length > 0 && holds.length >= cap ? Math.max(1, Math.ceil((ends[holds.length - cap] - now) / 1000)) : undefined;
  return {
    acquired,
    machine: key,
    cap,
    held: holds.length,
    holders: holds.map(x => ({ session: x.session, minutesLeft: Math.max(0, Math.ceil((x.until.getTime() - now) / 60_000)) })),
    ...(retry !== undefined ? { retryAfterSeconds: retry } : {}),
  };
}

/** One attempt (after prepareSlot). The limit is read on every attempt; never more than it, however many ask at once. */
export async function tryAcquire(s: Scope, key: string, holder: Holder): Promise<SlotAnswer> {
  const c = await scoped(s);
  const _id = docId(s, key);
  const cap = await limitOf(s, key);
  if (cap < 1) return answer(null, key, DEFAULT_SLOTS, false, Date.now()); // not this person's machine
  const attempt = async () => {
    const until = new Date(Date.now() + LEASE_MS);
    // Already held by this session: renew.
    const renewed = await c.slots.updateOne({ _id, ownerId: s.userId, holds: { $elemMatch: { h: holder.h, userId: holder.userId } } }, { $set: { 'holds.$.until': until, touchedAt: new Date() } });
    if (renewed.matchedCount > 0) return true;
    // "not already a holder" and "fewer than cap holds" (holds.<cap-1> does not exist): one atomic check-and-add.
    const r = await c.slots.updateOne(
      { _id, ownerId: s.userId, 'holds.h': { $ne: holder.h }, [`holds.${cap - 1}`]: { $exists: false } },
      { $push: { holds: { h: holder.h, session: holder.session, userId: holder.userId, until } }, $set: { touchedAt: new Date() } },
    );
    return r.matchedCount > 0;
  };
  let acquired = await attempt();
  let doc = await c.slots.findOne({ _id });
  // Full only because leases ended while we waited: drop them and try once more.
  if (!acquired && doc && doc.holds.length >= cap && doc.holds.some(x => x.until.getTime() <= Date.now())) {
    await c.slots.updateOne({ _id, ownerId: s.userId }, { $pull: { holds: { until: { $lte: new Date() } } } });
    acquired = await attempt();
    doc = await c.slots.findOne({ _id });
  }
  return answer(doc, key, cap, acquired, Date.now());
}

/**
 * Whether this person holds a live slot hold `h` on this computer. A lease is renewed only when it names one; any other lease is replaced by a
 * new one (review b4f66bc1f0, finding 2).
 */
export async function holdExists(s: Scope, key: string, h: string): Promise<boolean> {
  return !!(await (await scoped(s)).slots.findOne({ _id: docId(s, key), ownerId: s.userId, holds: { $elemMatch: { h, userId: s.userId, until: { $gt: new Date() } } } }, { projection: { _id: 1 } }));
}

/** Gives a slot back (only the holder's own: the person is part of the hold). */
export async function releaseSlot(s: Scope, key: string, holder: Holder): Promise<SlotAnswer & { released: boolean }> {
  const c = await scoped(s);
  const _id = docId(s, key);
  // Only a hold of this person and session is removed; the filter on the hold makes 'nothing held' a no-match, not a change.
  const r = await c.slots.updateOne({ _id, ownerId: s.userId, holds: { $elemMatch: { h: holder.h, userId: holder.userId } } }, { $pull: { holds: { h: holder.h, userId: holder.userId } }, $set: { touchedAt: new Date() } });
  return { ...answer(await c.slots.findOne({ _id }), key, (await limitOf(s, key)) || DEFAULT_SLOTS, false, Date.now()), released: r.modifiedCount > 0 };
}

/**
 * How full each machine is and its limit, for the screen: every key asked (read org-wide, like the workers shown beside
 * them; a teammate's device is read for its number only).
 */
export async function slotHolders(s: Scope, keys: string[]): Promise<Map<string, { held: number; cap: number }>> {
  const out = new Map<string, { held: number; cap: number }>();
  if (!keys.length) return out;
  const now = Date.now();
  const [docs, devices] = await Promise.all([
    (await scoped(s)).slots.find({ _id: { $in: keys.map(k => docId(s, k)) } }, { projection: { machine: 1, holds: 1 } }).toArray(),
    (await orgWide(s.orgId)).devices.find({ _id: { $in: keys.filter(isDevice) } }, { projection: { heavySlots: 1 } }).toArray(),
  ]);
  const held = new Map(docs.map(d => [d.machine, d.holds.filter(x => x.until.getTime() > now).length]));
  const own = new Map(devices.map(d => [d._id, d.heavySlots]));
  for (const k of keys) out.set(k, { held: held.get(k) ?? 0, cap: slotLimit(own.get(k)) });
  return out;
}

/** The computer's person, signed in, sets its limit. No key or MCP call: a model told "full" must not raise its own. */
export async function setSlotLimit(caller: Caller, deviceId: string, n: number): Promise<number> {
  if (caller.via !== 'session') throw new SafeError('Sign in to Work OS to change this.');
  if (!validSlots(n)) throw new SafeError(`Choose ${MIN_SLOTS} to ${MAX_SLOTS} heavy slots.`);
  const r = await (await scoped({ userId: caller.userId, orgId: caller.orgId })).devices.updateOne({ _id: deviceId, revokedAt: null }, { $set: { heavySlots: n } });
  if (!r.matchedCount) throw new SafeError('That computer does not exist or was removed.');
  return n;
}
