#!/usr/bin/env node
// Ends the shared Claude Code OAuth rows (plan note 18463bb8c3, step 6). Before Claude Code over OAuth was matched to its hook session, every
// no-id call from any session of one OAuth client landed on one row per person and project: id `<userId>:k:oauth_…:<project>`, no session id, agent
// 'claude-code'. Nothing makes such a row any more; this ends the ones left (a row that ends stops showing as present; messages and Needs addressed
// to it stay where they are and are only counted, once per address). Only rows of Claude Code's own OAuth client: a client registered as "Claude Code ..."
// with loopback addresses only (the rule of lib/oauth.ts isClaudeCodeClient, copied below); other OAuth apps (Cursor, VS Code, ChatGPT) are left alone.
//
//   node --experimental-strip-types --no-warnings scripts/end-oauth-code-rows.mjs --db <database> [--org <orgId>]                  dry run: the rows and what is addressed to them
//   node --experimental-strip-types --no-warnings scripts/end-oauth-code-rows.mjs --db <database> [--org <orgId>] --apply [--force]  ends them (sets endedAt and swept)
//
// Environment: MONGODB_URI (or a MONGO_*_URI name, as the app reads it). The database is always named on the command line.
// A row seen in the last 30 minutes is skipped (it may be live) unless --force. Only agent 'claude-code' rows with no session id: a claude.ai chat
// (agent 'claude') is never touched. A second --apply finds nothing. Prints counts only, never any text.
import { MongoClient } from 'mongodb';

const args = process.argv.slice(2);
const val = f => (args.indexOf(f) >= 0 && args[args.indexOf(f) + 1] && !args[args.indexOf(f) + 1].startsWith('--') ? args[args.indexOf(f) + 1] : null);
const source = val('--db');
const onlyOrg = val('--org');
const APPLY = args.includes('--apply');
const FORCE = args.includes('--force');
const die = msg => {
  console.error(msg);
  process.exit(2);
};
if (!source) die('Name the database: node --experimental-strip-types scripts/end-oauth-code-rows.mjs --db <database> [--org <orgId>] [--apply] [--force]');
const uri =
  process.env.MONGODB_URI ||
  Object.entries(process.env).find(([k, v]) => /(^|_)MONGODB_URI$|(^|_)MONGO_URL$|(^|_)MONGO_URI$/i.test(k) && v?.startsWith('mongodb'))?.[1];
if (!uri) die('MONGODB_URI is not set.');
const host = u => u.replace(/\/\/[^@]*@/, '//<credentials>@').replace(/\?.*$/, '');
const RECENT_MS = 30 * 60_000;
const isLoopbackUri = u => {
  try {
    const x = new URL(String(u));
    return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
  } catch {
    return false;
  }
};
// The same test as lib/oauth.ts isClaudeCodeClient: change both together.
const isClaudeCode = c => typeof c.name === 'string' && c.name.trim().toLowerCase().startsWith('claude code') && Array.isArray(c.redirectUris) && c.redirectUris.length > 0 && c.redirectUris.every(isLoopbackUri);

const client = new MongoClient(uri);
await client.connect();
try {
  const db = client.db(source);
  const presence = db.collection('presence');
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN (nothing changes; add --apply)'} on database "${source}" at ${host(uri)}${onlyOrg ? ` (organization ${onlyOrg})` : ''}${FORCE ? ' (--force: recent rows too)' : ''}\n`);
  const clients = new Map((await db.collection('oauthClient').find({}).toArray()).filter(isClaudeCode).map(c => [String(c.clientId), String(c.name).replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 60)]));
  console.log(`${clients.size} Claude Code OAuth client(s) registered.`);
  const clientOf = r => [...clients.keys()].find(id => r.keyId === `oauth_${id}_${r.userId}`);
  const all = await presence.find({ _id: { $regex: ':k:oauth_' }, session: { $exists: false }, agent: 'claude-code', endedAt: { $exists: false }, ...(onlyOrg ? { orgId: onlyOrg } : {}) }).toArray();
  const rows = all.filter(r => clientOf(r)); // other OAuth apps' rows stay
  console.log(`${all.length} open OAuth row(s) of agent claude-code; ${rows.length} are Claude Code's own client, ${all.length - rows.length} belong to other apps and are left.`);
  const perClient = new Map(); // client name -> { rows, skipped }
  const counted = new Set(); // addresses whose messages and Needs are already counted
  const now = Date.now();
  let ended = 0;
  let skipped = 0;
  const total = { unread: 0, seen: 0, needs: 0 };
  for (const r of rows) {
    const cname = clients.get(clientOf(r));
    const pc = perClient.get(cname) ?? { rows: 0, skipped: 0 };
    perClient.set(cname, pc);
    const recent = r.lastSeen && now - new Date(r.lastSeen).getTime() < RECENT_MS;
    if (recent && !FORCE) {
      skipped++;
      pc.skipped++;
      console.log(`  skipped a row of project ${r.projectId ?? 'none'}: seen in the last 30 minutes (--force ends it anyway)`);
      continue;
    }
    // What is addressed to the row's address (userId:keyId) stays; it is only counted.
    // Once per address (one key id), not once per project row: the same messages and Needs are not counted again.
    const addr = `${r.userId}:${r.keyId}`;
    const first = !counted.has(addr);
    counted.add(addr);
    const unread = first ? await db.collection('messages').countDocuments({ toSids: addr, status: 'unread' }) : 0;
    const seen = first ? await db.collection('messages').countDocuments({ toSids: addr, status: { $ne: 'unread' } }) : 0;
    const needs = first ? await db.collection('needs').countDocuments({ 'from.keyId': r.keyId, 'from.session': { $exists: false }, status: 'open' }) : 0;
    total.unread += unread;
    total.seen += seen;
    total.needs += needs;
    pc.rows++;
    console.log(`  [${cname}] project ${r.projectId ?? 'none'}: ${first ? `${unread} unread and ${seen} read messages and ${needs} open Needs addressed to its address (left as they are)` : 'same address as an earlier row, counted there'}`);
    if (APPLY) {
      const res = await presence.updateOne({ _id: r._id, endedAt: { $exists: false } }, { $set: { endedAt: new Date(now), swept: new Date(now) } });
      ended += res.modifiedCount;
    }
  }
  console.log('Per client:');
  for (const [n, c] of perClient) console.log(`  ${n}: ${c.rows} row(s) ${APPLY ? 'ended' : 'would end'}, ${c.skipped} skipped`);
  console.log(`\n${rows.length} open shared Claude Code row(s): ${APPLY ? `${ended} ended` : `${rows.length - skipped} would end`}, ${skipped} skipped. Addressed to them and left: ${total.unread} unread, ${total.seen} read, ${total.needs} open Needs.`);
} finally {
  await client.close();
}
