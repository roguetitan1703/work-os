// Groundwork S6 (R6, scripts/backfill-device-names.mjs). Old rows, State where keys, quiet folders and code locations name a computer by its hostname.
// The script (dry run by default) maps them through the session records only: host joins the device's hosts, that record's presence rows get the
// device id and name, unmapped rows are left, a host two of the person's devices have is left, the newer where wins, and a second run changes nothing.
// Seed profile: none.
import { execFileSync } from 'node:child_process';
import { DBNAME, ME, check, finish, rawDb } from './lib.mjs';

const OTHER = 'bf-other-user';
const THIRD = 'bf-third-user';
const org = ME.orgId, me = ME.userId;
const now = new Date();
const d = (id, name, ownerId, hosts = []) => ({ _id: id, name, ownerId, orgId: org, hosts, hash: id, prefix: id.slice(0, 8), createdAt: now, lastSeenAt: null, revokedAt: null });
const rec = (id, ownerId, deviceId, host, ago) => ({ _id: id, orgId: org, ownerId, deviceId, host, ccSessions: [id], projectId: null, createdAt: now, lastSeen: new Date(now.getTime() - ago) });
const pres = (id, userId, session, machine) => ({ _id: id, orgId: org, userId, session, key: session ?? id, machine, projectId: null, label: id, lastSeen: now });
const snap = async () => JSON.stringify(await Promise.all(['devices', 'presence', 'states', 'settings', 'projects', 'agentIdentities'].map(n => rawDb.collection(n).find({}).sort({ _id: 1 }).toArray())));
const run = (...a) => execFileSync(process.execPath, ['scripts/backfill-device-names.mjs', '--db', DBNAME, '--org', org, ...a], { env: { ...process.env }, cwd: new URL('../..', import.meta.url), encoding: 'utf8' });

try {
  await rawDb.collection('devices').insertMany([d('bf-a', 'Victus-Knight', me), d('bf-b', 'Laptop', me), d('bf-c', 'Desk', me), d('bf-o', 'Other-PC', OTHER)]);
  await rawDb.collection('agentIdentities').insertMany([
    rec('bf-r1', me, 'bf-a', 'VICTUS', 3000), rec('bf-r2', me, 'bf-b', 'shared', 2000), rec('bf-r3', me, 'bf-c', 'shared', 1000), rec('bf-r4', OTHER, 'bf-o', 'VICTUS', 500),
  ]);
  await rawDb.collection('presence').insertMany([
    pres('bf-p1', me, 'bf-r1', 'VICTUS'), pres('bf-p2', me, 'bf-r2', 'shared'), pres('bf-p3', me, 'bf-none', 'OLDBOX'), pres('bf-p4', OTHER, 'bf-r4', 'VICTUS'), pres('bf-p5', THIRD, 'bf-zzz', 'VICTUS'),
  ]);
  const w = (by, at, branch) => ({ by, at: new Date(at), branch });
  await rawDb.collection('states').insertMany([
    { _id: 'bf-s1', orgId: org, projectId: 'bf-s1', where: { VICTUS: w(me, '2020-01-01', 'old') } },
    { _id: 'bf-s2', orgId: org, projectId: 'bf-s2', where: { VICTUS: w(me, '2024-01-01', 'new'), 'Victus-Knight': w(me, '2022-01-01', 'mid') } },
    { _id: 'bf-s3', orgId: org, projectId: 'bf-s3', where: { shared: w(me, '2024-01-01', 'amb') } },
    { _id: 'bf-s4', orgId: org, projectId: 'bf-s4', where: { VICTUS: w(THIRD, '2024-01-01', 'third') } },
  ]);
  await rawDb.collection('settings').insertOne({ _id: `quietFolders:${me}`, orgId: org, items: [{ machine: 'victus', path: 'c:/q', at: now }, { machine: 'shared', path: 'c:/s', at: now }, { machine: 'oldbox', path: 'c:/x', at: now }] });
  await rawDb.collection('projects').insertOne({ _id: 'bf-proj', orgId: org, name: 'bf', code: [{ path: 'c:/code', machine: 'victus', by: me }, { path: 'c:/s', machine: 'shared', by: me }, { path: 'c:/o', machine: 'victus', by: THIRD }] });

  // dry run changes nothing and says what it would do
  const before = await snap();
  const dry = run();
  check('the dry run changes nothing', (await snap()) === before);
  check('the dry run prints counts and says it is a dry run', /DRY RUN/.test(dry) && /presence rows: 3 mapped/.test(dry) && /unmapped, left/.test(dry), dry);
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
  check('a quiet folder moves to the device name; the ambiguous and unmapped ones stay', q === 'oldbox:c:/x,shared:c:/s,victus-knight:c:/q', q);
  const code = (await rawDb.collection('projects').findOne({ _id: 'bf-proj' })).code.map(l => `${l.machine}:${l.path}`).sort().join();
  check('a code location moves to the device name; the ambiguous one and another person\'s stay', code === 'shared:c:/s,victus-knight:c:/code,victus:c:/o', code);
  check('slots are not rewritten', (await rawDb.collection('slots').countDocuments({})) === 0);

  // a second run finds nothing
  const after = await snap();
  const again = run('--apply');
  check('a second real run changes nothing', (await snap()) === after);
  check('the second run reports nothing moved or mapped', /presence rows: 0 mapped/.test(again) && /where keys: 0 moved/.test(again) && /hosts: 0 added/.test(again), again);
} catch (e) {
  check('backfill ran to the end', false, String(e?.stack || e));
}
await finish();
