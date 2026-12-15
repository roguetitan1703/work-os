// Groundwork S6 (R6, scripts/backfill-device-names.mjs). Old rows, State where keys, quiet folders and code locations name a computer by its hostname.
// The script (dry run by default) maps them through the session records only: host joins the device's hosts, that record's presence rows get the
// device id and name, unmapped rows are left, a host two of the person's devices have is left, the newer where wins, and a second run changes nothing.
// Seed profile: none.
import { execFileSync, spawn } from 'node:child_process';
import { DBNAME, ME, check, finish, rawDb } from './lib.mjs';

const OTHER = 'bf-other-user';
const THIRD = 'bf-third-user';
const org = ME.orgId, me = ME.userId;
const now = new Date();
const d = (id, name, ownerId, hosts = []) => ({ _id: id, name, ownerId, orgId: org, hosts, hash: id, prefix: id.slice(0, 8), createdAt: now, lastSeenAt: null, revokedAt: null });
const rec = (id, ownerId, deviceId, host, ago) => ({ _id: id, orgId: org, ownerId, deviceId, host, ccSessions: [id], projectId: null, createdAt: now, lastSeen: new Date(now.getTime() - ago) });
const pres = (id, userId, session, machine) => ({ _id: id, orgId: org, userId, session, key: session ?? id, machine, projectId: null, label: id, lastSeen: now });
const snap = async () => JSON.stringify(await Promise.all(['devices', 'presence', 'states', 'settings', 'projects', 'agentIdentities'].map(n => rawDb.collection(n).find({}).sort({ _id: 1 }).toArray())));
const cwd = new URL('../..', import.meta.url);
const runRaw = args => execFileSync(process.execPath, ['scripts/backfill-device-names.mjs', ...args], { env: { ...process.env }, cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const run = (...a) => execFileSync(process.execPath, ['scripts/backfill-device-names.mjs', '--db', DBNAME, '--org', org, ...a], { env: { ...process.env }, cwd: new URL('../..', import.meta.url), encoding: 'utf8' });

try {
  await rawDb.collection('devices').insertMany([d('bf-a', 'Victus-Knight', me), d('bf-b', 'Laptop', me), d('bf-c', 'Desk', me), d('bf-o', 'Other-PC', OTHER), d('bf-e', '!!!', me), d('bf-d', 'Dotty', me), d('bf-m1', 'Twin', me), d('bf-m2', 'Twin', OTHER)]);
  await rawDb.collection('agentIdentities').insertMany([
    rec('bf-r1', me, 'bf-a', 'VICTUS', 3000), rec('bf-r2', me, 'bf-b', 'shared', 2000), rec('bf-r3', me, 'bf-c', 'shared', 1000), rec('bf-r4', OTHER, 'bf-o', 'VICTUS', 500), rec('bf-r5', me, 'bf-e', 'emptybox', 400),
    rec('bf-r6', me, 'bf-d', 'Oms-MacBook.local', 300), rec('bf-r7', me, 'bf-m1', 'twinbox', 200), rec('bf-r8', OTHER, 'bf-m2', 'twinbox2', 100),
  ]);
  await rawDb.collection('presence').insertMany([
    pres('bf-p1', me, 'bf-r1', 'VICTUS'), pres('bf-p2', me, 'bf-r2', 'shared'), pres('bf-p3', me, 'bf-none', 'OLDBOX'), pres('bf-p4', OTHER, 'bf-r4', 'VICTUS'), pres('bf-p5', THIRD, 'bf-zzz', 'VICTUS'), pres('bf-p6', me, 'bf-r5', 'emptybox'),
  ]);
  const w = (by, at, branch) => ({ by, at: new Date(at), branch });
  await rawDb.collection('states').insertMany([
    { _id: 'bf-s1', orgId: org, projectId: 'bf-s1', where: { VICTUS: w(me, '2020-01-01', 'old') } },
    { _id: 'bf-s2', orgId: org, projectId: 'bf-s2', where: { VICTUS: w(me, '2024-01-01', 'new'), 'Victus-Knight': w(me, '2022-01-01', 'mid') } },
    { _id: 'bf-s3', orgId: org, projectId: 'bf-s3', where: { shared: w(me, '2024-01-01', 'amb') } },
    { _id: 'bf-s4', orgId: org, projectId: 'bf-s4', where: { VICTUS: w(THIRD, '2024-01-01', 'third') } },
    // two old keys for one device, and one already under the name: the newest of the three wins, none is lost to another
    { _id: 'bf-s5', orgId: org, projectId: 'bf-s5', where: { VICTUS: w(me, '2021-01-01', 'upper'), victus: w(me, '2023-01-01', 'lower-newest'), 'Victus-Knight': w(me, '2022-01-01', 'existing') } },
    { _id: 'bf-s6', orgId: org, projectId: 'bf-s6', where: { VICTUS: w(me, '2023-01-01', 'upper-newest'), victus: w(me, '2021-01-01', 'lower') } },
    { _id: 'bf-s7', orgId: org, projectId: 'bf-s7', where: { VICTUS: w(me, '2020-01-01', 'a'), victus: w(me, '2021-01-01', 'b'), 'Victus-Knight': w(me, '2024-01-01', 'existing-newest') } },
    // all newer than the entry already under the name: the newest of the three wins (the old merge kept the first it met)
    { _id: 'bf-s9', orgId: org, projectId: 'bf-s9', where: { VICTUS: w(me, '2023-01-01', 'nine-2023'), victus: w(me, '2022-01-01', 'nine-2022'), 'Victus-Knight': w(me, '2021-01-01', 'nine-2021') } },
    // device names are unique per owner only: another person's entry under the name, or two people moving to one name, are all left and counted
    { _id: 'bf-s10', orgId: org, projectId: 'bf-s10', where: { VICTUS: w(me, '2024-01-01', 'mine'), 'Victus-Knight': w(OTHER, '2023-01-01', 'theirs') } },
    { _id: 'bf-s11', orgId: org, projectId: 'bf-s11', where: { twinbox: w(me, '2024-01-01', 'twin-me'), twinbox2: w(OTHER, '2024-01-01', 'twin-other') } },
    // a dotted hostname: setWhere kept it as Oms-MacBook_local, which no host equals
    { _id: 'bf-s12', orgId: org, projectId: 'bf-s12', where: { 'Oms-MacBook_local': w(me, '2024-01-01', 'dotted') } },
    // a device whose name cleans to nothing is never written
    { _id: 'bf-s8', orgId: org, projectId: 'bf-s8', where: { emptybox: w(me, '2024-01-01', 'empty') } },
  ]);
  await rawDb.collection('settings').insertOne({ _id: `quietFolders:${me}`, orgId: org, items: [{ machine: 'victus', path: 'c:/q', at: now }, { machine: 'shared', path: 'c:/s', at: now }, { machine: 'oldbox', path: 'c:/x', at: now }, { machine: 'emptybox', path: 'c:/e', at: now }] });
  await rawDb.collection('projects').insertOne({ _id: 'bf-proj2', orgId: org, name: 'bf2', code: [
    { path: 'C:/Code/X', machine: 'victus', by: me }, { path: 'c:/code/x', machine: 'victus-knight', by: me }, { path: 'C:/Code/X', machine: 'victus', by: me, subdir: 'api' }, { path: 'c:/e', machine: 'emptybox', by: me },
  ] });
  await rawDb.collection('projects').insertOne({ _id: 'bf-proj', orgId: org, name: 'bf', code: [{ path: 'c:/code', machine: 'victus', by: me }, { path: 'c:/s', machine: 'shared', by: me }, { path: 'c:/o', machine: 'victus', by: THIRD }] });

  // dry run changes nothing and says what it would do
  const before = await snap();
  const dry = run();
  check('the dry run changes nothing', (await snap()) === before);
  check('the dry run prints counts and says it is a dry run', /DRY RUN/.test(dry) && /presence rows: 3 mapped/.test(dry) && /unmapped, left/.test(dry), dry);
  check('the dry run counts the ambiguous hosts and the already named', /ambiguous hosts: 1 /.test(dry) && /where keys: [^\n]*; \d+ already named/.test(dry) && /[1-9]\d* collision/.test(dry) && /1 device names that clean to nothing/.test(dry), dry);
  check('the dry run prints no text of any row', !/OLDBOX|c:\/q|third/i.test(dry));

  // the real run
  const out = run('--apply');
  check('the real run says it applied', /APPLY/.test(out) && /Done\./.test(out), out);
  const dev = id => rawDb.collection('devices').findOne({ _id: id });
  check('the device gets its record\'s host lowercased', (await dev('bf-a')).hosts.join() === 'victus');
  check('two devices of one person can each hold the same host', (await dev('bf-b')).hosts.includes('shared') && (await dev('bf-c')).hosts.includes('shared'));
  const p = id => rawDb.collection('presence').findOne({ _id: id });
  const p1 = await p('bf-p1'), p2 = await p('bf-p2'), p4 = await p('bf-p4');
  check('a row of a mapped record gets the device id and name', p1.machine === 'bf-a' && p1.machineName === 'Victus-Knight', JSON.stringify(p1));
  check('a row of a record whose host two devices share still maps through its own record', p2.machine === 'bf-b' && p2.machineName === 'Laptop');
  check('another person\'s row maps to their own device', p4.machine === 'bf-o' && p4.machineName === 'Other-PC');
  const p3 = await p('bf-p3'), p5 = await p('bf-p5');
  check('an unmapped row is left as it was', p3.machine === 'OLDBOX' && !p3.machineName);
  check('another person\'s unmapped VICTUS row is left as it was', p5.machine === 'VICTUS' && !p5.machineName);
  const st = id => rawDb.collection('states').findOne({ _id: id });
  const s1 = await st('bf-s1'), s2 = await st('bf-s2'), s3 = await st('bf-s3'), s4 = await st('bf-s4');
  check('a where key moves to the device name', s1.where['Victus-Knight']?.branch === 'old' && !s1.where.VICTUS, JSON.stringify(s1.where));
  check('when both exist the newer where wins', s2.where['Victus-Knight']?.branch === 'new' && !s2.where.VICTUS, JSON.stringify(s2.where));
  check('a host two of the person\'s devices have is left (ambiguous)', s3.where.shared?.branch === 'amb' && Object.keys(s3.where).length === 1, JSON.stringify(s3.where));
  check('a where of a person with no device for the host is left', s4.where.VICTUS?.branch === 'third');
  const q = (await rawDb.collection('settings').findOne({ _id: `quietFolders:${me}` })).items.map(i => `${i.machine}:${i.path}`).sort().join();
  check('a quiet folder moves to the device name; the ambiguous and unmapped ones stay', q === 'emptybox:c:/e,oldbox:c:/x,shared:c:/s,victus-knight:c:/q', q);
  const code = (await rawDb.collection('projects').findOne({ _id: 'bf-proj' })).code.map(l => `${l.machine}:${l.path}`).sort().join();
  check('a code location moves to the device name; the ambiguous one and another person\'s stay', code === 'shared:c:/s,victus-knight:c:/code,victus:c:/o', code);
  const s5 = await st('bf-s5'), s6 = await st('bf-s6'), s7 = await st('bf-s7'), s8 = await st('bf-s8');
  check('three-way merge: two old keys and one under the name: the newest wins, the others go', Object.keys(s5.where).join() === 'Victus-Knight' && s5.where['Victus-Knight'].branch === 'lower-newest', JSON.stringify(s5.where));
  check('two old keys into one name: the newer wins whichever came first', Object.keys(s6.where).join() === 'Victus-Knight' && s6.where['Victus-Knight'].branch === 'upper-newest', JSON.stringify(s6.where));
  check('an entry already under the name and newer than both old keys stays', Object.keys(s7.where).join() === 'Victus-Knight' && s7.where['Victus-Knight'].branch === 'existing-newest', JSON.stringify(s7.where));
  check('a device whose name cleans to nothing: its where key, quiet folder, code location and presence row are left alone', s8.where.emptybox?.branch === 'empty' && Object.keys(s8.where).length === 1 && q.includes('emptybox:c:/e') && (await p('bf-p6')).machine === 'emptybox' && !(await p('bf-p6')).machineName && !JSON.stringify(await rawDb.collection('settings').findOne({ _id: `quietFolders:${me}` })).includes('!!!'), JSON.stringify([s8.where, q]));
  const code2 = (await rawDb.collection('projects').findOne({ _id: 'bf-proj2' })).code.map(l => `${l.machine}:${l.path}:${l.subdir ?? ''}`).sort().join();
  check('code locations that become equal fold by the same key cleanCodeLocations uses (path compared normalized); a different subdir stays', code2 === 'emptybox:c:/e:,victus-knight:C:/Code/X:,victus-knight:C:/Code/X:api', code2);
  const s9 = await st('bf-s9'), s10 = await st('bf-s10'), s11 = await st('bf-s11'), s12 = await st('bf-s12');
  check('all three newer than the entry under the name: the newest wins', Object.keys(s9.where).join() === 'Victus-Knight' && s9.where['Victus-Knight'].branch === 'nine-2023', JSON.stringify(s9.where));
  check('another person\'s entry under the name: everything is left', s10.where.VICTUS?.branch === 'mine' && s10.where['Victus-Knight']?.branch === 'theirs' && Object.keys(s10.where).length === 2, JSON.stringify(s10.where));
  check('two people moving to one name: everything is left', s11.where.twinbox?.branch === 'twin-me' && s11.where.twinbox2?.branch === 'twin-other' && !s11.where.Twin, JSON.stringify(s11.where));
  check('a where key made from a dotted hostname moves to the device name', Object.keys(s12.where).join() === 'Dotty' && s12.where.Dotty.branch === 'dotted', JSON.stringify(s12.where));
  check('slots are not rewritten', (await rawDb.collection('slots').countDocuments({})) === 0);

  // a second run finds nothing
  const after = await snap();
  const again = run('--apply');
  check('a second real run changes nothing', (await snap()) === after);
  check('the second run reports nothing moved or mapped', /presence rows: 0 mapped/.test(again) && /where keys: 0 moved/.test(again) && /hosts: 0 added/.test(again), again);

  // a live write between the read and the update is not overwritten: that State is skipped and counted
  await rawDb.collection('states').insertOne({ _id: 'bf-race', orgId: org, projectId: 'bf-race', where: { VICTUS: w(me, '2020-01-01', 'race-old') } });
  const child = spawn(process.execPath, ['scripts/backfill-device-names.mjs', '--db', DBNAME, '--org', org, '--apply'], { env: { ...process.env, BACKFILL_E2E_PAUSE_STATE: 'bf-race' }, cwd });
  let raceOut = '';
  child.stdout.on('data', c => (raceOut += c));
  let closed = false;
  child.on('close', () => { closed = true; });
  const paused = await new Promise(r => { const t0 = Date.now(); const iv = setInterval(() => { const ok = /PAUSING bf-race/.test(raceOut); if (ok || closed || Date.now() - t0 > 30000) { clearInterval(iv); r(ok); } }, 20); });
  check('the race test reached the pause marker', paused, raceOut);
  if (!paused) child.kill();
  await rawDb.collection('states').updateOne({ _id: 'bf-race' }, { $set: { 'where.VICTUS.branch': 'race-live' } });
  if (!closed) await new Promise(r => child.on('close', r));
  const race = await st('bf-race');
  check('a live write between the read and the update is kept, and the script says it skipped that State', race.where.VICTUS?.branch === 'race-live' && !race.where['Victus-Knight'] && /changed meanwhile: 1 /.test(raceOut), JSON.stringify(race.where) + raceOut);
  run('--apply');
  check('the next run takes it', (await st('bf-race')).where['Victus-Knight']?.branch === 'race-live');

  // --db and --org are checked: empty, missing or malformed ones are refused before anything is read
  const refused = args => { try { runRaw(args); return false; } catch (e) { return e.status === 2; } };
  check('an empty --db, an empty --org, a flag with no value and a malformed value are refused', refused(['--db', '']) && refused(['--db', DBNAME, '--org', '']) && refused(['--db', '--apply']) && refused(['--db', DBNAME, '--org']) && refused(['--db', 'a.b']) && refused(['--db', DBNAME, '--org', '{"$ne":1}']) && refused(['--db', 'x'.repeat(65)]) && refused([]));
} catch (e) {
  check('backfill ran to the end', false, String(e?.stack || e));
}
await finish();
