#!/usr/bin/env node
// Each project says whether its production is live (`live`: 'yes' | 'no'; plan docs/plans/production-per-project.md, Part 1). This script
// records every project that existed before the deploy of that code with the setting it already had: a stored `production.off` becomes
// `live: 'no'`, everything else becomes `live: 'yes'`. It writes no list: `production` is left exactly as stored (absent stays absent, so the
// default keeps following the project's code list). No guard changes: the hook's config is the same before and after.
//
//   node scripts/migrate-production-live.mjs --db <database> [--org <orgId>] [--before <ISO time>]             dry run: counts, never names
//   node scripts/migrate-production-live.mjs --db <database> [--org <orgId>] --apply --before <ISO time>       records the projects made before that time
//   node scripts/migrate-production-live.mjs --db <database> [--org <orgId>] --rollback                        gives the old code its fields back (only with Om's yes)
//
// Order: deploy the new code first, then run --apply --before <the time of that deploy> (journalctl -u work-os-update, or the deploy's own
// output; a time a little before the deploy is safe). A project made after the deploy stays unset: guarded as before, and (Part 2) asked.
// --apply refuses to run without --before. Every update's filter carries { live: {$exists: false}, createdAt: {$lt: before} }, so a project a
// person or a session already set is never touched and a second --apply changes nothing. A project with no createdAt is left unset too.
//
// --rollback: BEFORE the previous build is deployed again (docs/ops/hosting.md). It sets production.off on every `live: 'no'` project (writing
// the lists where nothing is stored), then unsets live, productionVia, productionAt and productionQuote everywhere. production keeps its lists
// and remotesFromCode; productionBy stays (the old page reads it). As soon as the old build passes its health check, run --rollback again:
// it changes only the documents the new code wrote in between. Roll-forward: revert the revert on master, deploy, then --apply --before <that deploy's time>.
//
// Environment: MONGODB_URI (or a MONGO_*_URI name). The database is always named on the command line. Prints counts, never project names.
import { MongoClient } from 'mongodb';

const args = process.argv.slice(2);
const die = msg => {
  console.error(msg);
  process.exit(2);
};
const val = f => {
  const i = args.indexOf(f);
  if (i < 0) return null;
  if (!args[i + 1] || args[i + 1].startsWith('--')) die(`${f} needs a value.`);
  return args[i + 1];
};
const source = val('--db');
const onlyOrg = val('--org');
const beforeText = val('--before');
const APPLY = args.includes('--apply');
const ROLLBACK = args.includes('--rollback');
const USAGE = 'node scripts/migrate-production-live.mjs --db <database> [--org <orgId>] [--before <ISO time>] [--apply | --rollback]';
if (!source) die(`Name the database: ${USAGE}`);
if (APPLY && ROLLBACK) die('Give --apply or --rollback, not both.');
if (ROLLBACK && beforeText) die('--rollback takes no --before.');
if (APPLY && !beforeText) die('--apply needs --before <ISO time>: the time of the deploy that brought the new code (a project made after it stays unset).');
let before = null;
if (beforeText) {
  before = new Date(beforeText);
  if (Number.isNaN(before.getTime())) die(`--before "${beforeText}" is not a time (write it like 2026-12-16T03:00:00Z).`);
}
const uri =
  process.env.MONGODB_URI ||
  Object.entries(process.env).find(([k, v]) => /(^|_)MONGODB_URI$|(^|_)MONGO_URL$|(^|_)MONGO_URI$/i.test(k) && v?.startsWith('mongodb'))?.[1];
if (!uri) die('MONGODB_URI is not set.');
const host = u => u.replace(/\/\/[^@]*@/, '//<credentials>@').replace(/\?.*$/, '');

const client = new MongoClient(uri);
await client.connect();
try {
  const projects = client.db(source).collection('projects');
  const scope = onlyOrg ? { orgId: onlyOrg } : {};
  console.log(`${APPLY ? 'APPLY' : ROLLBACK ? 'ROLLBACK' : 'DRY RUN (nothing changes; add --apply --before <time>)'} on database "${source}" at ${host(uri)}${onlyOrg ? ` (organization ${onlyOrg})` : ''}\n`);

  if (ROLLBACK) {
    // 1. Every `live: 'no'` project gets production.off, where nothing is stored with empty lists (the old code ignores them while off).
    const a = await projects.updateMany({ ...scope, live: 'no', production: { $exists: false } }, { $set: { production: { remotes: [], branches: [], targets: [], off: true } } });
    const b = await projects.updateMany({ ...scope, live: 'no', production: { $exists: true } }, { $set: { 'production.off': true } });
    // 2. Then the new fields go, everywhere. The old code's fields are the only truth.
    const c = await projects.updateMany({ ...scope, $or: [{ live: { $exists: true } }, { productionVia: { $exists: true } }, { productionAt: { $exists: true } }, { productionQuote: { $exists: true } }] }, { $unset: { live: '', productionVia: '', productionAt: '', productionQuote: '' } });
    console.log(`Marked off: ${a.modifiedCount + b.modifiedCount} project(s) (${a.modifiedCount} with lists written).`);
    console.log(`Unset live, productionVia, productionAt and productionQuote on ${c.modifiedCount} project(s).`);
    console.log('\nNext: sudo work-os-deploy --rollback now, and revert the merge on master (else 03:00 deploys the new code again). When the old build passes its health check, run --rollback once more.');
  } else {
    const open = { ...scope, live: { $exists: false } };
    const recordable = before ? { ...open, createdAt: { $lt: before } } : null;
    const [already, noCreated, follows] = await Promise.all([
      projects.countDocuments({ ...scope, live: { $exists: true } }),
      projects.countDocuments({ ...open, createdAt: { $exists: false } }),
      projects.countDocuments({ ...scope, 'production.remotesFromCode': true }),
    ]);
    const toOff = recordable ? await projects.countDocuments({ ...recordable, 'production.off': true }) : null;
    const toLive = recordable ? await projects.countDocuments({ ...recordable, 'production.off': { $ne: true } }) : null;
    const newer = before ? await projects.countDocuments({ ...open, createdAt: { $gte: before } }) : null;
    console.log(`${already} project(s) already record live or not live (left as they are).`);
    if (recordable) {
      console.log(`${toOff + toLive} project(s) to record: ${toLive} as live (production left as stored), ${toOff} as not live (a stored off).`);
      console.log(`${newer} newer project${newer === 1 ? '' : 's'} left unset (made at or after ${before.toISOString()}: guarded as before, and asked).`);
    } else {
      console.log('The number of projects to record and of newer projects is not known without --before <ISO time>.');
    }
    console.log(`${noCreated} project(s) with no createdAt left unset (guarded as before, and asked).`);
    console.log(`${follows} project(s) have remotes that follow the code list (remotesFromCode): under the old code their stored remotes stay as stored after a rollback.`);
    if (APPLY) {
      // The two filters are disjoint (off true / not true), so the order does not matter.
      const off = await projects.updateMany({ ...recordable, 'production.off': true }, { $set: { live: 'no', productionVia: 'migration', productionAt: new Date() }, $unset: { 'production.off': '' } });
      const live = await projects.updateMany({ ...recordable, 'production.off': { $ne: true } }, { $set: { live: 'yes', productionVia: 'migration', productionAt: new Date() } });
      console.log(`\nRecorded ${live.modifiedCount} project(s) as live and ${off.modifiedCount} as not live.`);
    }
  }
} finally {
  await client.close();
}
