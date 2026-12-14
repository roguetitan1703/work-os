// Identity step 2, detection: a hook session with no word for 10 minutes while "working" is idle; with no word at all for 30
// minutes it is off unless the worker's list says its process runs; the worker's "stopped" makes it off at once; the old 8 hour
// rule is gone; a session waiting in /api/agent/wait is alive (the wait refreshes its row once a minute, even when it was
// quiet for over 30 minutes); send_message says "off ... it gets this at its next turn if it is still open" for an off row and never "present now".
// Seed profile: none.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { B, EMAIL, MCP, ME, PW, check, finish, mkDevice, mkKey, rawDb } from './lib.mjs';
import { must, mcpH } from './flow-lib.mjs';

// The app's server actions, for G2 (an answered Need goes through answerNeed, as in the app): the action id comes from the build's manifest.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MANIFEST = () => JSON.parse(fs.readFileSync(path.join(ROOT, '.next/server/server-reference-manifest.json'), 'utf8')).node;
function actionOf(name, file) {
  for (const [id, e] of Object.entries(MANIFEST())) {
    const ws = e.exportedName ? [e] : Object.values(e.workers);
    if (!ws.some(w => w.exportedName === name && file.test(w.filename))) continue;
    const page = Object.keys(e.workers).find(x => !x.includes('[')) ?? Object.keys(e.workers)[0];
    return { id, url: '/' + page.replace(/^app\//, '').replace(/\/page$/, '').split('/').filter(x => !/^\(.*\)$/.test(x)).join('/') };
  }
  return null;
}
async function signIn(email, password = PW) {
  const r = await fetch(B + '/api/auth/sign-in/email', { method: 'POST', headers: { origin: B, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }), redirect: 'manual' });
  return r.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => !/=$/.test(c)).concat('wos.sessions.filter=11').join('; ');
}
async function act(cookie, name, file, ...args) {
  const a = actionOf(name, file);
  if (!a) return { ok: false, text: `${name} not in the build` };
  const r = await fetch(B + a.url, { method: 'POST', redirect: 'manual', headers: { cookie, origin: B, 'next-action': a.id, 'content-type': 'text/plain;charset=UTF-8', accept: 'text/x-component' }, body: JSON.stringify(args) });
  const text = await r.text();
  return { ok: /"ok":true/.test(text), text };
}

const call = async (url, cred, body = {}) => {
  const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', ...(cred ? { authorization: `Bearer ${cred}` } : {}) }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const ago = min => new Date(Date.now() - min * 60_000);
const folder = (dev, who, fid, remote, projectId) => ({ _id: `${dev.id}:${fid}`, deviceId: dev.id, folderId: fid, name: `C:/code/${fid}`, git: true, remote, projectId, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: who.orgId, ownerId: who.userId });

try {
  const P = 'Detect One';
  const ONE = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/detect-one' }] })).project.id;
  const pc = await mkDevice('detect-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'detect-pc' } });
  await rawDb.collection('workerFolders').insertOne(folder(pc, ME, 'fold1', 'acme/detect-one', ONE));
  const rowId = sid => `${ME.userId}:s:${sid}:${ONE}`;
  const setRow = (sid, set) => rawDb.collection('presence').updateOne({ _id: rowId(sid) }, { $set: set });
  const daemonList = items => rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { claudeSessions: { at: new Date(), items } } });
  const item = (sessionId, running) => ({ sessionId, folder: 'f', title: 't', lastActiveAt: new Date(), subagentsActive: 0, startedByWorkOs: false, running });
  const sess = async (label = 'detective') => {
    const cc = randomUUID();
    const r = await call('/api/agent/start', pc.key, { folders: ['fold1'], remote: 'https://github.com/acme/detect-one.git', branch: 'main', path: 'C:/code/detect-one', label, ccSession: cc, source: 'startup', machine: 'detect-pc' });
    return { token: r.json.token, sid: r.json.brief.session, cc };
  };
  const rosterState = async sid => {
    const out = await must(MCP, 'list_sessions', { project: P, include_off: true });
    return out.sessions.find(x => x.session === sid)?.state;
  };
  const note = async body => (await must(MCP, 'send_message', { project: P, kind: 'fyi', body, to: 'detective' })).target;

  await daemonList([]);
  const A = await sess();
  await setRow(A.sid, { activity: { state: 'working', at: ago(5) }, lastSeen: ago(5) });
  check('working, last event 5 min ago: working', (await rosterState(A.sid)) === 'working');
  await setRow(A.sid, { activity: { state: 'working', at: ago(12) }, lastSeen: ago(12) });
  check('working, quiet for 12 min: idle (10 min rule)', (await rosterState(A.sid)) === 'idle');
  await setRow(A.sid, { activity: { state: 'working', at: ago(31) }, lastSeen: ago(31) });
  check('working, quiet for 31 min, no daemon word: off (30 min rule)', (await rosterState(A.sid)) === 'off');
  await daemonList([item(A.cc, true)]);
  check('…but the daemon says the process runs: idle', (await rosterState(A.sid)) === 'idle');
  await daemonList([item(A.cc, false)]);
  await setRow(A.sid, { activity: { state: 'idle', at: ago(1) }, lastSeen: ago(1) });
  check('idle a minute ago, the daemon says stopped: off at once', (await rosterState(A.sid)) === 'off');
  await daemonList([]);
  await setRow(A.sid, { activity: { state: 'idle', at: ago(60) }, lastSeen: ago(60) });
  check('idle for an hour: off (no 8 hour rule)', (await rosterState(A.sid)) === 'off');

  // send_message names the state
  const offNote = await note('to an off session');
  check('send_message to an off session: off, it gets this at its next turn if it is still open, never present', /detective: off/.test(offNote) && /it gets this at its next turn if it is still open/.test(offNote) && !/present now/.test(offNote), offNote);
  await setRow(A.sid, { activity: { state: 'idle', at: ago(2) }, lastSeen: ago(2) });
  check('…an idle one is not called off', !/: off/.test(await note('to an idle session')));
  // a row with no hook (call-based): off after 30 quiet minutes, never present
  await rawDb.collection('presence').updateOne({ _id: rowId(A.sid) }, { $unset: { activity: '' }, $set: { lastSeen: ago(45) } });
  const plain = await note('to a call-based row quiet for 45 min');
  check('a call-based row quiet for 45 min: off, never present', /detective: off/.test(plain) && !/present now/.test(plain), plain);
  await rawDb.collection('presence').updateOne({ _id: rowId(A.sid) }, { $set: { lastSeen: ago(3) } });
  check('a call-based row seen 3 min ago: present now', /present now/.test(await note('to a call-based row seen 3 min ago')));

  // the wait refreshes the row (the call-based row above becomes a hook row again)
  const W = await sess();
  await setRow(W.sid, { activity: { state: 'idle', at: ago(50) }, lastSeen: ago(50) });
  check('setup: an idle hook row quiet for 50 min is off', (await rosterState(W.sid)) === 'off');
  const w = await call('/api/agent/wait', W.token, {});
  const row = await rawDb.collection('presence').findOne({ _id: rowId(W.sid) });
  check('a wait on that row refreshes lastSeen (it is alive) and the row is idle again', Date.now() - row.lastSeen.getTime() < 120_000 && (await rosterState(W.sid)) === 'idle', `${w.status} ${w.text.slice(0, 100)} ${row.lastSeen}`);
  check('…the wait did not say busy for a row that is alive', w.status === 200 && !w.json?.busy, w.text.slice(0, 200));

  // R2, case idle-off-no-wake (Groundwork S2): a hook session open and idle 90 minutes (its last wait poll 60 minutes ago, no wait open now), its
  // process running on a computer whose list is current. It is not off: a message says it reads it at its next turn. (Without S3b no poll is open, so no "woken now".)
  const R = await sess('r2-idle');
  await setRow(R.sid, { activity: { state: 'idle', at: ago(90) }, lastSeen: ago(60) });
  await daemonList([item(R.cc, true)]);
  check('R2: setup: the same row reads idle in the roster (the process runs)', (await rosterState(R.sid)) === 'idle');
  // Sent as a session of its own (a message from a key with no session is an agent's word at chain 2, which never wakes anyone).
  const cc2 = await mkKey({ agent: 'claude-code', name: 'R2 sender' });
  await must(cc2, 'start_work', { project: P, session: 'r2-sender' }, { 'X-Work-OS-Session': 'r2-sender' });
  const r2 = (await must(cc2, 'send_message', { to: 'r2-idle', project: P, kind: 'fyi', body: 'to an open idle session', session: 'r2-sender' }, { 'X-Work-OS-Session': 'r2-sender' })).target;
  check('R2: a message to an open idle session (90 min, process running) says it reads it at its next turn, no wait open', /idle; it reads it at its next turn/.test(r2) && /no wait open/.test(r2) && !/: off/.test(r2), r2);

  // G2, guard (Groundwork S2, review finding 1): an answered Need stays with a live asker. Two askers, each with a live sibling that holds Now:
  // a chat row seen 2 minutes ago, and a hook row idle 5 minutes with no wait open. Nobody is handed the answer; the asker gets it on its next call.
  const cc = await mkKey({ agent: 'claude-code', name: 'G2 cc' });
  const hdr = sess => ({ 'X-Work-OS-Session': sess });
  const evH = async (tok, body) => { const r = await fetch(B + '/api/agent/event', { method: 'POST', headers: { 'content-type': 'application/json', 'x-work-os-hook': '3', authorization: `Bearer ${tok}` }, body: JSON.stringify(body) }); const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } return { status: r.status, text, json }; };
  const H = await sess('g2-holder');
  await setRow(H.sid, { activity: { state: 'idle', at: ago(1) }, lastSeen: ago(1) });
  await rawDb.collection('states').updateOne({ _id: ONE }, { $set: { orgId: ME.orgId, 'now.hold': { key: `${ME.userId}:${H.sid}`, label: 'g2-holder', at: new Date() } } }, { upsert: true });
  const ask = async (sid, text) => (await must(cc, 'ask', { project: P, to: 'me', kind: 'decide', ask: text, options: [{ label: 'Yes now', means: 'go' }, { label: 'Later', means: 'wait' }], session: sid }, hdr(sid))).need;
  await must(cc, 'start_work', { project: P, session: 'g2chat' }, hdr('g2chat'));
  await must(cc, 'start_work', { project: P, session: 'g2hook' }, hdr('g2hook'));
  const nChat = await ask('g2chat', 'G2 chat asker?');
  const nHook = await ask('g2hook', 'G2 hook asker?');
  await rawDb.collection('presence').updateOne({ session: 'g2chat', projectId: ONE }, { $set: { lastSeen: ago(2) }, $unset: { activity: '' } });
  await rawDb.collection('presence').updateOne({ session: 'g2hook', projectId: ONE }, { $set: { activity: { state: 'idle', at: ago(5) }, lastSeen: ago(5), ccSession: randomUUID() } });
  const cookie = await signIn(EMAIL);
  const needDoc = id => rawDb.collection('needs').findOne({ _id: id });
  for (const n of [nChat, nHook]) {
    const d = await needDoc(n.id);
    const a = await act(cookie, 'answerNeedAction', /needs\/actions\.ts$/, n.id, d.options[0].id, 'go ahead');
    check(`G2: Need #${n.ref} answered in the app`, a.ok && (await needDoc(n.id)).status === 'answered', a.text.slice(0, 160));
    check(`G2: Need #${n.ref}: a live asker keeps its answer (handedTo not set)`, (await needDoc(n.id)).handedTo === undefined, JSON.stringify((await needDoc(n.id)).handedTo));
  }
  const hd = await evH(H.token, { event: 'prompt', deliver: true });
  check('G2: the holder\'s next prompt does not carry either answer', hd.status === 200 && !/was answered/.test(hd.json?.deliver?.text ?? '') && !(hd.json?.deliver?.needs ?? []).length, hd.text.slice(0, 300));
  const fyChat = await mcpH(cc, 'list_sessions', { project: P }, hdr('g2chat'));
  check(`G2: the chat asker's next call carries "Need #${nChat.ref} was answered"`, new RegExp(`Need #${nChat.ref} was answered`).test(fyChat.text), fyChat.text.slice(0, 300));
  const hk = await mcpH(cc, 'list_sessions', { project: P }, hdr('g2hook'));
  check(`G2: the hook asker's next call carries "Need #${nHook.ref} was answered"`, new RegExp(`Need #${nHook.ref} was answered`).test(hk.text), hk.text.slice(0, 300));
} catch (e) {
  check('detection (error)', false, e?.stack || String(e));
}
await finish();
