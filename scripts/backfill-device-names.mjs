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
//      ambiguous and left. A where key that already exists under the device name: the newer `at` wins. Slots are not rewritten.
// A second --apply finds nothing to do.
import { MongoClient } from 'mongodb';

const args = process.argv.slice(2);
const val = f => (args.indexOf(f) >= 0 && args[args.indexOf(f) + 1] && !args[args.indexOf(f) + 1].startsWith('--') ? args[args.indexOf(f) + 1] : null);
const source = val('--db');
const onlyOrg = val('--org');
const APPLY = args.includes('--apply');
const die = msg => {
  console.error(msg);
  process.exit(2);
};
if (!source) die('Name the database: node scripts/backfill-device-names.mjs --db <database> [--org <orgId>] [--apply]');
const uri =
  process.env.MONGODB_URI ||
  Object.entries(process.env).find(([k, v]) => /(^|_)MONGODB_URI$|(^|_)MONGO_URL$|(^|_)MONGO_URI$/i.test(k) && v?.startsWith('mongodb'))?.[1];
if (!uri) die('MONGODB_URI is not set.');
const hostOfUri = u => u.replace(/\/\/[^@]*@/, '//<credentials>@').replace(/\?.*$/, '');

// The same rules as the app (a scripts/ file cannot import the TypeScript helpers: their imports have no file extension for node):
// cleanMachine is lib/data/code-locations.ts, machineKey is lib/data/states.ts, HOST_OK and MAX_HOSTS are app/api/agent/start/route.ts.
const cleanMachine = s => (s ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const machineKey = m => m.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'machine';
const HOST_OK = /^[a-z0-9._-]{1,40}$/;
const MAX_HOSTS = 10;
const t = d => (d ? new Date(d).getTime() : 0);

/** The device a reported name means among one person's devices: its name first (any case); else a host exactly one of them has. */
function pick(devices, reported) {
  const lower = (reported ?? '').trim().toLowerCase();
  if (!lower) return {};
  const byName = devices.find(d => d.name.toLowerCase() === lower || cleanMachine(d.name) === cleanMachine(lower));
  if (byName) return { device: byName };
  const byHost = devices.filter(d => d.hosts.includes(lower) || d.hosts.includes(cleanMachine(lower)));
  if (byHost.length === 1) return { device: byHost[0] };
  return byHost.length > 1 ? { ambiguous: true } : {};
}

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
      before: Array.isArray(d.hosts) ? d.hosts.length : 0,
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
      if (APPLY) await C.devices.updateOne({ _id: d._id }, { $set: { hosts: d.hosts } });
    }

    // 2. presence rows.
    const candidates = { orgId, machine: { $type: 'string', $ne: '' }, machineName: { $exists: false } };
    const unmappedBefore = await C.presence.countDocuments(candidates);
    let mappedRows = 0;
    for (const { r, d, host } of mapped) {
      const f = { ...candidates, userId: r.ownerId, session: r._id, $expr: { $eq: [{ $toLower: '$machine' }, host] } };
      const k = await C.presence.countDocuments(f);
      if (!k) continue;
      mappedRows += k;
      if (APPLY) await C.presence.updateMany(f, { $set: { machine: d._id, machineName: d.name } });
    }
    bump('presenceMapped', mappedRows);
    bump('presenceUnmappedLeft', unmappedBefore - mappedRows);

    // 3. State where keys, quiet folders, code locations: host to device name, only when the person has one device for it.
    const target = (userId, reported) => {
      const { device, ambiguous } = pick(mineOf(userId), reported);
      return { device, ambiguous };
    };
    // where keys
    for await (const st of C.states.find({ orgId, where: { $type: 'object' } }, { projection: { where: 1 } })) {
      const set = {};
      const unset = {};
      for (const [key, w] of Object.entries(st.where ?? {})) {
        if (!w?.by) {
          bump('whereLeftNoPerson');
          continue;
        }
        const { device, ambiguous } = target(w.by, key);
        if (ambiguous) {
          bump('whereAmbiguousLeft');
          continue;
        }
        if (!device) {
          bump('whereUnmappedLeft');
          continue;
        }
        const to = machineKey(device.name);
        if (to === key) continue;
        const there = (st.where ?? {})[to] ?? set[`where.${to}`];
        if (there && t(there.at) >= t(w.at)) bump('whereNewerKept');
        else set[`where.${to}`] = w;
        unset[`where.${key}`] = '';
        bump('whereMoved');
      }
      if (APPLY && Object.keys(unset).length) await C.states.updateOne({ _id: st._id }, { $set: set, $unset: unset });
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
      if (APPLY && changed) await C.settings.updateOne({ _id: doc._id }, { $set: { items: folded } });
    }
    // code locations
    for await (const p of C.projects.find({ orgId, 'code.machine': { $exists: true } }, { projection: { code: 1 } })) {
      let changed = false;
      const out = [];
      for (const loc of p.code ?? []) {
        if (!loc.machine) {
          out.push(loc);
          continue;
        }
        if (!loc.by) {
          bump('codeLeftNoPerson');
          out.push(loc);
          continue;
        }
        const { device, ambiguous } = target(loc.by, loc.machine);
        const name = device ? cleanMachine(device.name) : '';
        if (ambiguous) bump('codeAmbiguousLeft');
        else if (!device) bump('codeUnmappedLeft');
        if (!device || name === cleanMachine(loc.machine)) {
          out.push(loc);
          continue;
        }
        changed = true;
        bump('codeMoved');
        const next = { ...loc, machine: name };
        if (!out.some(o => o.machine === name && o.path === next.path && o.by === next.by && o.remote === next.remote)) out.push(next);
      }
      if (APPLY && changed) await C.projects.updateOne({ _id: p._id }, { $set: { code: out } });
    }

    const g = k => n[k] ?? 0;
    console.log(`organization ${orgId}`);
    console.log(`  records: ${records.length} with a host; ${g('recordsNoLiveDevice')} with no live device of their person, ${g('recordsBadHost')} with a host that is no hostname`);
    console.log(`  hosts: ${g('hostsAdded')} added to ${g('devicesGainingHosts')} devices; ${g('hostsDropped') + g('hostsOverCap')} not added (cap ${MAX_HOSTS})`);
    console.log(`  presence rows: ${g('presenceMapped')} mapped to their device; ${g('presenceUnmappedLeft')} unmapped, left`);
    console.log(`  where keys: ${g('whereMoved')} moved (${g('whereNewerKept')} where the newer was already under the name); ${g('whereAmbiguousLeft')} ambiguous, ${g('whereUnmappedLeft')} unmapped, left`);
    console.log(`  quiet folders: ${g('quietMoved')} moved; ${g('quietAmbiguousLeft')} ambiguous, ${g('quietUnmappedLeft')} unmapped, left`);
    console.log(`  code locations: ${g('codeMoved')} moved; ${g('codeAmbiguousLeft')} ambiguous, ${g('codeUnmappedLeft')} unmapped, ${g('codeLeftNoPerson')} with no person, left`);
    console.log('');
  }
  console.log(`${APPLY ? 'Done.' : 'Dry run done: nothing was changed.'} Total: ${Object.entries(total).map(([k, v]) => `${k}=${v}`).join(' ')}`);
} finally {
  await client.close();
}
