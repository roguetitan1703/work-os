#!/usr/bin/env node
// Groundwork S6 (the "facts" question, plan docs/plans/groundwork.md): one computer, one name. Before S4 a session row, a State "where" key, a quiet folder
// and a code location named a computer by the hostname the hook reported. This gives those old facts the device's Work OS name.
//
//   node scripts/backfill-device-names.mjs --db <database> [--org <orgId>]            dry run (the default): counts only, nothing changes
//   node scripts/backfill-device-names.mjs --db <database> [--org <orgId>] --apply    writes
//
// Environment: MONGODB_URI (or a MONGO_*_URI name). The database is always named on the command line. Prints counts only, never any text.
// The mapping comes only from the session records (agentIdentities: deviceId plus host), hosts lowercased:
//   1. each record's host joins its device's hosts (the device's owner's, live devices only; at most 10; a record's host already there adds nothing);
//   2. that record's presence rows (session = the record, machine equal to the host, no machineName yet) get machine = the device id and machineName = its name;
//      other rows are left and counted as unmapped;
//   3. State where keys (the entry's `by` is the person), quiet folders and code locations (`by` is the person; none: left) move from a hostname to the device
//      name only when the host maps to exactly one of that person's devices (a device's own name first, as pickDevice does); a host two of them have is
//      ambiguous and left. A where key that already exists under the device name: the newer `at` wins, unless the entries have different `by` (device names are unique per owner only): then all are left and counted as a collision. A where key made by machineKey from a dotted hostname (Oms-MacBook_local) also matches the host. Slots are not rewritten.
// A second --apply finds nothing to do.
// Every write names the old value it read, so a live write between the read and the update is never overwritten: that document is skipped, counted
// ("changed meanwhile") and the next run takes it. Run it when no slot is held (docs/ops/hosting.md): a slot is keyed by the machine a row names.
// Node 22.18 or newer runs the pure rules module as it is; older: node --experimental-strip-types scripts/backfill-device-names.mjs ...
import { MongoClient } from 'mongodb';
import { HOST_OK, MAX_HOSTS, cleanMachine, codeLocationKey, machineKey, pickDevice } from '../lib/data/machine-match.ts';

const args = process.argv.slice(2);
const die = msg => {
  console.error(msg);
  process.exit(2);
};
// A flag with no value, an empty one or one that looks like another flag is refused, never read as "not given".
const val = f => {
  const i = args.indexOf(f);
  if (i < 0) return null;
  const v = args[i + 1];
  if (v === undefined || v === '' || v.startsWith('--')) die(`${f} needs a value.`);
  return v;
};
const NAME_OK = /^[A-Za-z0-9_-]{1,64}$/; // a database name and an organization id: letters, digits, dash, underscore
const source = val('--db');
const onlyOrg = val('--org');
const APPLY = args.includes('--apply');
if (source && !NAME_OK.test(source)) die('--db is not a database name (letters, digits, dash and underscore, at most 64).');
if (onlyOrg && !NAME_OK.test(onlyOrg)) die('--org is not an organization id (letters, digits, dash and underscore, at most 64).');
if (!source) die('Name the database: node scripts/backfill-device-names.mjs --db <database> [--org <orgId>] [--apply]');
const uri =
  process.env.MONGODB_URI ||
  Object.entries(process.env).find(([k, v]) => /(^|_)MONGODB_URI$|(^|_)MONGO_URL$|(^|_)MONGO_URI$/i.test(k) && v?.startsWith('mongodb'))?.[1];
if (!uri) die('MONGODB_URI is not set.');
const hostOfUri = u => u.replace(/\/\/[^@]*@/, '//<credentials>@').replace(/\?.*$/, '');

// The rules are the app's own (lib/data/machine-match.ts, no imports; HOST_OK and MAX_HOSTS too).
const t = d => (d ? new Date(d).getTime() : 0);

const client = new MongoClient(uri);
await client.connect();
const total = {};
const add = (k, n = 1) => (total[k] = (total[k] ?? 0) + n);
try {
  const db = client.db(source);
  const C = Object.fromEntries(['devices', 'agentIdentities', 'presence', 'states', 'settings', 'projects'].map(n => [n, db.collection(n)]));
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN (nothing changes; add --apply)'} on database "${source}" at ${hostOfUri(uri)}${onlyOrg ? ` (organization ${onlyOrg})` : ''}\n`);

  const orgs = onlyOrg ? [onlyOrg] : (await C.devices.distinct('orgId', { revokedAt: null })).filter(Boolean);
  for (const orgId of orgs) {
    const n = {};
    const bump = (k, v = 1) => {
      n[k] = (n[k] ?? 0) + v;
      add(k, v);
    };
    const devices = (await C.devices.find({ orgId, revokedAt: null, ownerId: { $type: 'string' } }, { projection: { name: 1, ownerId: 1, hosts: 1 } }).toArray()).map(d => ({
      ...d,
      hosts: Array.isArray(d.hosts) ? d.hosts : [],
      orig: d.hosts, // what the update below must still find
    }));
    const byId = new Map(devices.map(d => [d._id, d]));
    const mineOf = userId => devices.filter(d => d.ownerId === userId);

    // 1. hosts: each record's host joins its device's hosts.
    const records = await C.agentIdentities.find({ orgId, host: { $type: 'string', $ne: '' } }, { projection: { ownerId: 1, deviceId: 1, host: 1, lastSeen: 1 } }).toArray();
    records.sort((a, b) => t(a.lastSeen) - t(b.lastSeen));
    const wanted = new Map(); // device id -> hosts, oldest first
    const mapped = []; // records whose device is live and owned by the record's person
    for (const r of records) {
      const host = r.host.trim().toLowerCase();
      const d = byId.get(r.deviceId);
      if (!HOST_OK.test(host)) bump('recordsBadHost');
      else if (!d || d.ownerId !== r.ownerId) bump('recordsNoLiveDevice');
      else {
        mapped.push({ r, d, host });
        const l = wanted.get(d._id) ?? [];
        if (!l.includes(host)) l.push(host);
        wanted.set(d._id, l);
      }
    }
    for (const [id, hs] of wanted) {
      const d = byId.get(id);
      const fresh = hs.filter(h => !d.hosts.includes(h));
      const room = MAX_HOSTS - d.hosts.length;
      if (!fresh.length) continue;
      if (room <= 0) {
        bump('hostsOverCap', fresh.length);
        continue;
      }
      const take = fresh.slice(-room); // the newest that fit; they go before the hosts the hook learned itself, which stay the newest
      bump('hostsDropped', fresh.length - take.length);
      d.hosts = [...take, ...d.hosts];
      bump('hostsAdded', take.length);
      bump('devicesGainingHosts', 1);
      if (APPLY) {
        const r = await C.devices.updateOne({ _id: d._id, hosts: d.orig === undefined ? { $exists: false } : d.orig }, { $set: { hosts: d.hosts } });
        if (!r.matchedCount) bump('changedMeanwhile');
      }
    }

    // 2. presence rows.
    const candidates = { orgId, machine: { $type: 'string', $ne: '' }, machineName: { $exists: false } };
    const unmappedBefore = await C.presence.countDocuments(candidates);
    let mappedRows = 0;
    for (const { r, d, host } of mapped) {
      if (!cleanMachine(d.name)) continue; // a name that cleans to nothing is never written
      const f = { ...candidates, userId: r.ownerId, session: r._id, $expr: { $eq: [{ $toLower: '$machine' }, host] } };
      const k = await C.presence.countDocuments(f);
      if (!k) continue;
      mappedRows += k;
      if (APPLY) await C.presence.updateMany(f, { $set: { machine: d._id, machineName: d.name } });
    }
    bump('presenceMapped', mappedRows);
    bump('presenceUnmappedLeft', unmappedBefore - mappedRows);

    // 3. State where keys, quiet folders, code locations: host to device name, only when the person has one device for it.
    // A device whose name cleans to nothing is never a target (an empty name is never written). Ambiguous hosts are counted once per person and host.
    const ambiguousHosts = new Set();
    const emptyNamed = new Set();
    // asKey: the reported name is a where key, which setWhere made with machineKey ("Oms-MacBook.local" became "Oms-MacBook_local"), so a host whose machineKey equals it also matches.
    const target = (userId, reported, asKey = false) => {
      let { device, ambiguous } = pickDevice(mineOf(userId), reported, userId);
      if (asKey && !device && !ambiguous) {
        const hit = mineOf(userId).filter(d => d.hosts.some(h => machineKey(h).toLowerCase() === reported.toLowerCase()));
        if (hit.length === 1) device = hit[0];
        else if (hit.length > 1) ambiguous = true;
      }
      if (ambiguous) ambiguousHosts.add(`${userId}|${cleanMachine(reported)}`);
      if (device && !cleanMachine(device.name)) {
        emptyNamed.add(device._id);
        return {};
      }
      return { device, ambiguous };
    };
    // where keys: every old key that maps to one name moves under it; the newest `at` of those and of an entry already under the name wins, none is lost to another.
    for await (const st of C.states.find({ orgId, where: { $type: 'object' } }, { projection: { where: 1 } })) {
      const cur = st.where ?? {};
      const moves = new Map(); // new key -> [{ key, w }]
      for (const [key, w] of Object.entries(cur)) {
        if (!w?.by) {
          bump('whereLeftNoPerson');
          continue;
        }
        const { device, ambiguous } = target(w.by, key, true);
        if (ambiguous) {
          bump('whereAmbiguousLeft');
          continue;
        }
        if (!device) {
          bump('whereUnmappedLeft');
          continue;
        }
        const to = machineKey(device.name);
        if (to === key) {
          bump('whereAlreadyNamed');
          continue;
        }
        moves.set(to, [...(moves.get(to) ?? []), { key, w }]);
      }
      if (!moves.size) continue;
      const set = {};
      const unset = {};
      const expect = {}; // the old values the update must still find
      for (const [to, list] of moves) {
        // device names are unique per owner only: another person's entry under the name, or moving there, is not this person's to merge. Leave them all.
        const bys = new Set([...(Object.hasOwn(cur, to) ? [cur[to]?.by] : []), ...list.map(m => m.w.by)]);
        if (bys.size > 1) {
          bump('whereCollision');
          continue;
        }
        let winner = Object.hasOwn(cur, to) ? { key: to, w: cur[to] } : null; // an entry already under the name wins a tie
        expect[`where.${to}`] = winner ? winner.w : { $exists: false };
        for (const m of list) {
          expect[`where.${m.key}`] = m.w;
          unset[`where.${m.key}`] = '';
          bump('whereMoved');
          if (!winner || t(m.w.at) > t(winner.w.at)) {
            if (winner && winner.key !== to) bump('whereNewerKept');
            winner = m;
          } else bump('whereNewerKept');
        }
        if (winner.key !== to) set[`where.${to}`] = winner.w;
      }
      if (!Object.keys(unset).length) continue; // every group collided
      // test hook (tests/e2e/backfill.mjs): wait before one State's update so a test can write to it between the read and the update; only on a database named workos_e2e*
      if (process.env.BACKFILL_E2E_PAUSE_STATE === st._id && source.startsWith('workos_e2e')) {
        console.log(`PAUSING ${st._id}`);
        await new Promise(r => setTimeout(r, 2500));
      }
      if (APPLY) {
        const r = await C.states.updateOne({ _id: st._id, ...expect }, { ...(Object.keys(set).length ? { $set: set } : {}), $unset: unset });
        if (!r.matchedCount) bump('changedMeanwhile');
      }
    }
    // quiet folders
    for await (const doc of C.settings.find({ orgId, _id: { $regex: '^quietFolders:' }, items: { $type: 'array' } }, { projection: { items: 1 } })) {
      const userId = doc._id.slice('quietFolders:'.length);
      let changed = false;
      const out = [];
      for (const it of doc.items) {
        const m = cleanMachine(it.machine);
        const { device, ambiguous } = target(userId, m);
        const name = device ? cleanMachine(device.name) : '';
        if (ambiguous) bump('quietAmbiguousLeft');
        else if (!device) bump('quietUnmappedLeft');
        if (device && name === it.machine) bump('quietAlreadyNamed');
        if (!device || name === it.machine) {
          out.push(it);
          continue;
        }
        const twin = out.findIndex(o => o.machine === name && o.path === it.path);
        changed = true;
        bump('quietMoved');
        if (twin < 0) out.push({ ...it, machine: name });
        else if (t(it.at) > t(out[twin].at)) out[twin] = { ...it, machine: name };
      }
      // an item already under the name that comes later in the list than its host twin: fold the pair
      const folded = [];
      for (const it of out) {
        const i = folded.findIndex(o => o.machine === it.machine && o.path === it.path);
        if (i < 0) folded.push(it);
        else {
          changed = true;
          if (t(it.at) > t(folded[i].at)) folded[i] = it;
        }
      }
      if (APPLY && changed) {
        const r = await C.settings.updateOne({ _id: doc._id, items: doc.items }, { $set: { items: folded } });
        if (!r.matchedCount) bump('changedMeanwhile');
      }
    }
    // code locations: the dedupe key is the app's (codeLocationKey, the one cleanCodeLocations uses); the first of two equal ones stays
    for await (const p of C.projects.find({ orgId, 'code.machine': { $exists: true } }, { projection: { code: 1 } })) {
      let changed = false;
      const out = [];
      const seen = new Set();
      const keep = loc => {
        const k = codeLocationKey(loc);
        if (seen.has(k)) {
          changed = true;
          return;
        }
        seen.add(k);
        out.push(loc);
      };
      for (const loc of p.code ?? []) {
        if (!loc.machine) {
          keep(loc);
          continue;
        }
        if (!loc.by) {
          bump('codeLeftNoPerson');
          keep(loc);
          continue;
        }
        const { device, ambiguous } = target(loc.by, loc.machine);
        const name = device ? cleanMachine(device.name) : '';
        if (ambiguous) bump('codeAmbiguousLeft');
        else if (!device) bump('codeUnmappedLeft');
        if (device && name === cleanMachine(loc.machine)) bump('codeAlreadyNamed');
        if (!device || name === cleanMachine(loc.machine)) {
          keep(loc);
          continue;
        }
        changed = true;
        bump('codeMoved');
        keep({ ...loc, machine: name });
      }
      if (APPLY && changed) {
        const r = await C.projects.updateOne({ _id: p._id, code: p.code }, { $set: { code: out } });
        if (!r.matchedCount) bump('changedMeanwhile');
      }
    }
    bump('ambiguousHosts', ambiguousHosts.size);
    bump('emptyNameLeft', emptyNamed.size);

    const g = k => n[k] ?? 0;
    console.log(`organization ${orgId}`);
    console.log(`  records: ${records.length} with a host; ${g('recordsNoLiveDevice')} with no live device of their person, ${g('recordsBadHost')} with a host that is no hostname`);
    console.log(`  hosts: ${g('hostsAdded')} added to ${g('devicesGainingHosts')} devices; ${g('hostsDropped') + g('hostsOverCap')} not added (cap ${MAX_HOSTS})`);
    const presenceNamed = await C.presence.countDocuments({ orgId, machineName: { $exists: true } });
    console.log(`  presence rows: ${g('presenceMapped')} mapped to their device; ${g('presenceUnmappedLeft')} unmapped, left; ${presenceNamed} already named`);
    console.log(`  where keys: ${g('whereMoved')} moved (${g('whereNewerKept')} where the newer was already under the name); ${g('whereAmbiguousLeft')} ambiguous, ${g('whereUnmappedLeft')} unmapped, left; ${g('whereAlreadyNamed')} already named; ${g('whereCollision')} collision (another person's entry under the same name: all left)`);
    console.log(`  quiet folders: ${g('quietMoved')} moved; ${g('quietAmbiguousLeft')} ambiguous, ${g('quietUnmappedLeft')} unmapped, left; ${g('quietAlreadyNamed')} already named`);
    console.log(`  code locations: ${g('codeMoved')} moved; ${g('codeAmbiguousLeft')} ambiguous, ${g('codeUnmappedLeft')} unmapped, ${g('codeLeftNoPerson')} with no person, left; ${g('codeAlreadyNamed')} already named`);
    console.log(`  ambiguous hosts: ${g('ambiguousHosts')} (a hostname that matches several of one person's devices: left, never guessed; name the device for it); ${g('emptyNameLeft')} device names that clean to nothing, left`);
    if (g('changedMeanwhile')) console.log(`  changed meanwhile: ${g('changedMeanwhile')} documents were written by someone else while this ran, left; run it again`);
    console.log('');
  }
  console.log(`${APPLY ? 'Done.' : 'Dry run done: nothing was changed.'} Total: ${Object.entries(total).map(([k, v]) => `${k}=${v}`).join(' ')}`);
} finally {
  await client.close();
}
