// Replay of Om's real case (plan note 18463bb8c3): a Claude Code desktop session, /clear, an unfiled folder, then start_work { link } over
// OAuth with no session id. Claude Code reaches Work OS over OAuth (loopback client, agent 'claude-code'); it used to land on one shared
// `k:oauth_...` row per person. Now the call is matched to its Work OS hook session (lib/session/resolve.ts).
//   1 hook start in an unfiled folder: the answer names the session   2 a prompt   3 OAuth start_work { project, folder, link, session: S } (the
//   hook puts S into the call): ONE row, the hook's facts   4 no-id calls: refused or empty, no k: row, still idle   5 a message to the row
//   6 no id: an unlinked row, never Working   8 unknown id counts as no id   9 the roster   10 two sessions, two addresses   17 another OAuth app
//   a-i: record facts for a static key, a chat, link + path, link moves the session, NO_HOST, slot leases and parent, presentRow, no State hold without a session.
// The hook puts the session's Claude Code id (C1, C2, CC) into the call, never the record id (S): a record id typed by a model names no record.
// Checks of the first version of this replay that are gone, because the design they tested was replaced (no check was weakened to pass):
//   6 "two active sessions and no bind: an unlinked row" / "it tells the caller to pass its id", 7 (the bind event, a bind for a non-tool, start_work
//   after a bind, a bind used twice), 10 (the two sessions told apart by their binds), 11 (a chat keeps the desktop bind), 12 (the active-session guess
//   gets an unlinked row, is not placed), 13 (an OAuth caller with a matching bind), 14 and 15 (a 20 s old note is not used; a static key leaves no note),
//   16 (parallel start_work calls, both binds taken): the PreToolUse bind note (60 s TTL) and the "one active session" guess were removed when the
//   hook began putting the session's own id into every Work OS call (migration step 1, Option A); there is no note or guess left to test. Their
//   replacements: 4 (no-id calls refused or empty), 6 (a no-id start_work is an unlinked row, never Working), 8 (an unknown id counts as no id), 10 (two
//   sessions by id). 8 "an unknown session id over OAuth is refused" became "counts as no id": list_tasks works, start_work makes an unlinked row,
//   message_status refuses with No session id.
// Seed profile: none.
import crypto from 'node:crypto';
import { B, MCP, ME, EMAIL, PW, check, finish, launch, mkDevice, rawDb } from './lib.mjs';
import { must, sleep, mkOAuth } from './flow-lib.mjs';

const MCP_URL = `${B}/api/mcp`;
const col = n => rawDb.collection(n);
const U = ME.userId;
const uid = () => crypto.randomUUID();
const b64u = b => Buffer.from(b).toString('base64url');
let rid = 0;
// Groundwork S5: a typed machine counts only on a call that carries the hook header; the slot calls that type one here are an old hook copy's (protocol 5).
const OLD_HOOK = { 'x-work-os-hook': '5' };

// ---- the OAuth client (as Claude Code runs it: a loopback address) ----
const post = (path, body, json = true) =>
  fetch(B + path, { method: 'POST', headers: { 'content-type': json ? 'application/json' : 'application/x-www-form-urlencoded', accept: 'application/json' }, body: json ? JSON.stringify(body) : new URLSearchParams(body).toString() }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
const rpc = (token, name, args, extraHeaders = {}) =>
  fetch(MCP_URL, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}`, ...extraHeaders }, body: JSON.stringify({ jsonrpc: '2.0', id: ++rid, method: 'tools/call', params: { name, arguments: args } }) }).then(async r => {
    const t = await r.text();
    const line = t.split('\n').find(l => l.startsWith('data:'));
    let b = null;
    try { b = JSON.parse(line ? line.slice(5) : t); } catch { /* not json */ }
    const text = b?.result?.content?.[0]?.text ?? JSON.stringify(b?.error ?? b);
    let json = null;
    try { json = JSON.parse(text); } catch { /* text */ }
    return { status: r.status, text, json, isError: !!b?.result?.isError || !!b?.error };
  });
const oauthCall = (token, name, args = {}) => rpc(token, name, args);
async function oauthToken(browser) {
  const CALLBACK = 'http://localhost:54399/callback';
  const reg = (await post('/api/auth/oauth2/register', { client_name: 'Claude Code (work-os)', redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' })).body;
  const verifier = b64u(crypto.randomBytes(32));
  const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: CALLBACK, scope: 'workos offline_access', state: 'st1', resource: MCP_URL, code_challenge: challenge, code_challenge_method: 'S256' });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  let landed = null;
  page.on('request', r => { if (r.url().startsWith(CALLBACK)) landed ??= r.url(); });
  const path = () => { try { return new URL(page.url()).pathname; } catch { return ''; } };
  const until = async (ok, what) => {
    for (let i = 0; i < 100 && !landed && !ok(); i++) await sleep(200);
    if (!landed && !ok()) throw new Error(`oauth: stuck waiting for ${what} at ${page.url()}`);
  };
  await page.goto(`${B}/api/auth/oauth2/authorize?${q}`).catch(() => {});
  await until(() => path().startsWith('/login') || path().startsWith('/oauth/consent'), 'login or consent');
  if (!landed && path().startsWith('/login')) {
    await page.waitForSelector('form button[type=submit]:not([disabled])', { timeout: 20000 });
    await page.fill('input[name=email]', EMAIL);
    await page.fill('input[name=password]', PW);
    await page.click('button[type=submit]');
    await until(() => path().startsWith('/oauth/consent'), 'consent after sign-in');
  }
  if (!landed) {
    await page.waitForSelector('[data-oauth-consent]', { timeout: 15000 });
    await page.click('[data-consent=allow]');
    await until(() => false, 'the redirect to the app');
  }
  const code = new URL(landed ?? page.url()).searchParams.get('code');
  await ctx.close();
  const t = await post('/api/auth/oauth2/token', { grant_type: 'authorization_code', code, redirect_uri: CALLBACK, client_id: reg.client_id, code_verifier: verifier, resource: MCP_URL }, false);
  return t.body?.access_token;
}

// ---- the hook ----
const hook = async (path, cred, body = {}, protocol = '7') => {
  const r = await fetch(B + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', authorization: `Bearer ${cred}`, 'x-work-os-hook': protocol }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};
const cookieOf = async () => {
  const r = await fetch(B + '/api/auth/sign-in/email', { method: 'POST', headers: { origin: B, 'content-type': 'application/json' }, body: JSON.stringify({ email: EMAIL, password: PW }), redirect: 'manual' });
  return r.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => !/=$/.test(c)).concat('wos.sessions.filter=11').join('; ');
};
const roster = async () => {
  const h = await (await fetch(B + '/claude?tab=workers', { headers: { cookie: await cookieOf() } })).text();
  return [...h.matchAll(/<li[^>]*data-worker="([^"]*)"[^>]*>/g)].map(m => ({ id: m[1], state: /data-state="(\w+)"/.exec(m[0])?.[1] }));
};
const folder = (dev, id, projectId) => ({ _id: `${dev.id}:${id}`, deviceId: dev.id, folderId: id, name: `C:/code/${id}`, git: true, remote: `acme/${id}`, projectId, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: U });
const openRows = () => col('presence').find({ userId: U, endedAt: { $exists: false } }).toArray();
const koauth = () => col('presence').countDocuments({ _id: { $regex: ':k:oauth_' } });

const browser = await launch({ args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1'] });
try {
  const P = 'Clear Replay P';
  const pidP = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/clear-p' }] })).project.id;
  const dev = await mkDevice('Victus-Knight');
  await col('devices').updateOne({ _id: dev.id }, { $set: { ownerId: U, orgId: ME.orgId } });
  await col('workerFolders').insertMany([folder(dev, 'clrFoldA', null), folder(dev, 'clrFoldB', null)]);
  const oauth = await oauthToken(browser);
  check('setup: an OAuth token for a Claude Code loopback client', !!oauth, String(oauth));
  const C1 = uid();
  const C2 = uid();
  const unfiledBody = (cc, fid, pid) => ({ folders: [fid], path: `C:/code/${fid}`, machine: 'Victus-hostname', ccSession: cc, source: 'startup', proc: { pid, procStart: `13300000000000${pid}` }, model: 'hook-model-1', account: 'hook-acct' });
  const act = async text => (await col('activity').find({}).toArray()).find(x => JSON.stringify(x).includes(text));

  // 1. the hook starts in an unfiled folder: the answer names the session
  const s1 = await hook('/api/agent/start', dev.key, unfiledBody(C1, 'clrFoldA', 7001));
  const T1 = s1.json?.token ?? '';
  const S = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: C1 }))?._id;
  check('1 unfiled start: 200, unfiled, a token, and the answer names the session', s1.status === 200 && s1.json?.unfiled === true && /^wst_/.test(T1) && !!S && s1.json?.session === S, s1.text.slice(0, 200));
  check('1 the unfiled row is on the roster with the hook\'s model', (await col('presence').findOne({ _id: `${U}:s:${S}:none` }))?.model === 'hook-model-1');

  // 2. a prompt
  const e2 = await hook('/api/agent/event', T1, { event: 'prompt' });
  check('2 a prompt event lands', e2.status === 200, e2.text.slice(0, 120));

  // 3. OAuth start_work { project, folder, link } with the session id the hook puts into the call, and claims the model made up
  const a3 = { project: P, folder: 'clrFoldA', link: true, machine: 'Victus', account: 'om-max', model: 'Opus 4.8', session: C1 };
  const w3 = await oauthCall(oauth, 'start_work', a3);
  check('3 start_work over OAuth with the hook\'s session id answers, as the hook session', !w3.isError && w3.json?.session === S && w3.json?.project?.id === pidP, w3.text.slice(0, 300));
  const open3 = await openRows();
  const row = open3[0];
  check('3 exactly one open row for the user, on the project, id U:s:S:P', open3.length === 1 && row._id === `${U}:s:${S}:${pidP}`, JSON.stringify(open3.map(r => r._id)));
  check('3 the computer is the hook\'s device name, not what the call said', row?.machine === dev.id && row?.machineName === 'Victus-Knight', JSON.stringify({ m: row?.machine, n: row?.machineName }));
  check('3 account and model are the hook\'s, not the call\'s', row?.account === 'hook-acct' && row?.model === 'hook-model-1', JSON.stringify({ a: row?.account, m: row?.model }));
  check('3 the row is Claude Code with a Claude Code session id, not an oauth key row', row?.agent === 'claude-code' && !!row?.ccSession, JSON.stringify({ ai: row?.ai, agent: row?.agent, key: row?.keyId }));
  check('3 the unfiled row ended', !!(await col('presence').findOne({ _id: `${U}:s:${S}:none` }))?.endedAt);
  check('3 no shared k:oauth row exists', (await koauth()) === 0);
  check('3 the session record is on the project, and the folder is linked', (await col('agentIdentities').findOne({ _id: S }))?.projectId === pidP && (await col('workerFolders').findOne({ folderId: 'clrFoldA' }))?.projectId === pidP);
  const e3 = await hook('/api/agent/event', T1, { event: 'prompt' });
  check('3 the next hook event lands on that row', e3.status === 200 && ['working', 'on'].includes((await col('presence').findOne({ _id: row._id }))?.activity?.state), e3.text.slice(0, 120));
  await hook('/api/agent/event', T1, { event: 'stop' }); // the turn ends: idle

  // 4. no-id calls over OAuth: refused or empty, no k: row, the hook row stays idle
  for (const [n, a] of [['list_tasks', { project: P }], ['get_state', { project: P }], ['list_tasks', {}], ['get_state', { project: P }]]) await oauthCall(oauth, n, a);
  const ms4 = await oauthCall(oauth, 'message_status', {});
  check('4 a no-id message_status over OAuth is refused with No session id', ms4.isError && /No session id/.test(ms4.text), ms4.text.slice(0, 200));
  const fb4 = await oauthCall(oauth, 'feedback', { project: P, text: 'clr-fb-1' });
  const fbEntry = await act('clr-fb-1');
  check('4 a no-id feedback answers with no refusals (the refusal just made was not noted under a shared key)', !fb4.isError && !fb4.json?.refusals && !JSON.stringify(fbEntry ?? {}).includes('"refusals":[{'), `${fb4.text.slice(0, 200)} ${JSON.stringify(fbEntry ?? null).slice(0, 200)}`);
  check('4 no-id OAuth calls made no k: row and no other open row', (await koauth()) === 0 && (await openRows()).length === 1);
  check('4 the hook row is idle on the roster', (await roster()).find(x => x.id === row._id)?.state === 'idle', JSON.stringify(await roster()));

  // 5. a message to the session reaches it
  const m5 = await oauthCall(oauth, 'send_message', { project: P, kind: 'fyi', body: 'Clear replay message', to: S, session: C1 });
  const mm = await col('messages').findOne({ body: 'Clear replay message' });
  check('5 a message to the session is addressed to U:S', !m5.isError && mm?.toSids?.join() === `${U}:${S}`, `${m5.text.slice(0, 160)} ${JSON.stringify(mm?.toSids)}`);

  // 9. the roster (Sessions default filter) shows the hook row once
  check('9 the roster shows the hook row once', (await roster()).filter(x => x.id === row._id).length === 1);

  // 6. no id: start_work gets an unlinked row of its own, never Working
  const s6 = await hook('/api/agent/start', dev.key, unfiledBody(C2, 'clrFoldB', 7002));
  const T2 = s6.json?.token ?? '';
  const S2 = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: C2 }))?._id;
  await hook('/api/agent/event', T2, { event: 'prompt' });
  const w6 = await oauthCall(oauth, 'start_work', { project: P, machine: 'Victus', account: 'om-max', model: 'Opus 4.8' });
  const U6 = w6.json?.session;
  const r6 = U6 ? await col('presence').findOne({ _id: `${U}:s:${U6}:${pidP}` }) : null;
  check('6 a no-id start_work gets a session of its own', !w6.isError && !!U6 && U6 !== S && U6 !== S2, w6.text.slice(0, 200));
  check('6 that row is unlinked, with no computer name, account or model', r6?.unlinked === true && !r6?.machineName && !r6?.account && !r6?.model, JSON.stringify({ u: r6?.unlinked, n: r6?.machineName, a: r6?.account, m: r6?.model }));
  check('6 it tells the caller it carried no session id', /carried no session id/.test(w6.json?.sessionNote ?? ''), String(w6.json?.sessionNote));
  check('6 it is idle on the roster, never Working', (await roster()).find(x => x.id === `${U}:s:${U6}:${pidP}`)?.state === 'idle');
  await oauthCall(oauth, 'list_tasks', { project: P });
  check('6 another no-id call makes no k: row', (await koauth()) === 0);

  // 8. unknown ids count as no id
  const rowsBefore8 = (await openRows()).length;
  const u8 = await oauthCall(oauth, 'list_tasks', { project: P, session: 'no-such-session-1' });
  check('8 an unknown session id over OAuth Claude Code: list_tasks works, no forYou, no row', !u8.isError && !u8.json?.forYou && (await openRows()).length === rowsBefore8, u8.text.slice(0, 200));
  const u8b = await oauthCall(oauth, 'start_work', { project: P, session: 'no-such-session-1' });
  check('8 start_work gets an unlinked row whose session is not the unknown id', !u8b.isError && !!u8b.json?.session && u8b.json.session !== 'no-such-session-1', u8b.text.slice(0, 200));
  const u8c = await oauthCall(oauth, 'message_status', { session: 'no-such-session-1' });
  check('8 message_status refuses with No session id', u8c.isError && /No session id/.test(u8c.text), u8c.text.slice(0, 200));
  const k8 = await rpc(MCP, 'list_tasks', { project: P }, { 'x-work-os-session': 'arbitrary-static-1' });
  check('8 a static key with an arbitrary session id still works', k8.status === 200 && !k8.isError, k8.text.slice(0, 200));
  check('8 the hook session\'s own id is accepted over OAuth', !(await oauthCall(oauth, 'list_tasks', { project: P, session: C1 })).isError);
  await rpc(oauth, 'add_task', { title: 'clr-hdr-1', project: P }, { 'x-work-os-session': 'unknown-hdr-1' });
  const hdr = await act('clr-hdr-1');
  check('8 an unknown header id is not stamped on history', !!hdr && !JSON.stringify(hdr).includes('unknown-hdr-1'), JSON.stringify(hdr ?? null).slice(0, 300));
  await oauthCall(oauth, 'add_task', { title: 'clr-sess-1', project: P, session: C1 });
  const hs = await act('clr-sess-1');
  check('8 add_task with session S: its activity entry carries S', !!hs && JSON.stringify(hs).includes(S), JSON.stringify(hs ?? null).slice(0, 300));
  check('8 end: still no shared k:oauth row', (await koauth()) === 0);

  // 10. two Claude Code sessions on one OAuth client: two addresses; mail for one is not readable by the other
  await oauthCall(oauth, 'send_message', { kind: 'fyi', body: 'mail for session two', to: S2, session: C1 });
  await oauthCall(oauth, 'send_message', { project: P, kind: 'fyi', body: 'mail for session one', to: S, session: C2 });
  const mTwo = await col('messages').findOne({ body: 'mail for session two' });
  const mOne = await col('messages').findOne({ body: 'mail for session one' });
  check('10 two sessions, two addresses', mTwo?.toSids?.join() === `${U}:${S2}` && mOne?.toSids?.join() === `${U}:${S}` && S !== S2, JSON.stringify([mTwo?.toSids, mOne?.toSids]));
  const r2 = await oauthCall(oauth, 'message_status', { session: C2 });
  check("10 session two reads its mail and not session one's", r2.text.includes('mail for session two') && !r2.text.includes('mail for session one'), r2.text.slice(0, 300));
  const r1 = await oauthCall(oauth, 'message_status', { session: C1 });
  check("10 session one reads its mail and not session two's", r1.text.includes('mail for session one') && !r1.text.includes('mail for session two'), r1.text.slice(0, 300));

  // 17. another OAuth app (not Claude Code): its key row and a made-up id, as before
  const cursor = await mkOAuth({ userId: U, orgId: ME.orgId, name: 'Cursor', redirectUris: ['http://localhost:54555/callback'] });
  const k0 = await koauth();
  const w17 = await oauthCall(cursor, 'start_work', { project: P });
  check('17 another OAuth app keeps its key row (no session id, a k: row)', !w17.isError && !w17.json?.session && (await koauth()) === k0 + 1, w17.text.slice(0, 200));
  const l17 = await oauthCall(cursor, 'list_tasks', { project: P, session: 'made-up-id-17' });
  check('17 and a made-up session id is accepted as before', !l17.isError, l17.text.slice(0, 200));

  // a. a static key given the session's Claude Code id (what the hook puts in) gets the record's facts; given the record id (typable) it does not
  const wa = await rpc(MCP, 'start_work', { project: P, session: C1, model: 'typed-model' });
  const ra = await col('presence').findOne({ _id: `${U}:s:${S}:${pidP}` });
  check('a a static key given the Claude Code session id gets the record\'s facts', !wa.isError && ra?.model === 'hook-model-1' && ra?.machine === dev.id, JSON.stringify([wa.text.slice(0, 120), ra?.model, ra?.machine]));

  const wa2 = await rpc(MCP, 'start_work', { project: P, session: S, model: 'typed-model-2' });
  const rowS1 = await col('presence').findOne({ _id: `${U}:s:${S}:${pidP}` });
  const ra2 = await col('presence').findOne({ session: S, model: 'typed-model-2' });
  check('a2 a static key typing the record id counts as no id: S\'s hook row keeps its hook model, computer and project, and no row of S carries the typed model', !wa2.isError && !ra2 && rowS1?.model === 'hook-model-1' && rowS1?.machine === dev.id && !rowS1?.endedAt && (await col('agentIdentities').findOne({ _id: S }))?.projectId === pidP, `${wa2.text.slice(0, 120)} ${JSON.stringify([rowS1?.model, rowS1?.machine, ra2?.session])}`);

  // b. a chat typing a session's record id (S2: a chat can see it) or another session's Claude Code id (C2) is not placed and gets no record facts
  const chat = await mkOAuth({ userId: U, orgId: ME.orgId });
  const wb = await oauthCall(chat, 'start_work', { project: P, session: S2, model: 'chat-model' });
  const wb2 = await oauthCall(chat, 'start_work', { project: P, session: C2, model: 'chat-model' });
  const rb = await col('presence').find({ session: S2, projectId: pidP }).toArray();
  check('b a chat typing S2 (the record id) or C2 (its Claude Code id) is not placed and gets no record facts', !wb.isError && !wb2.isError && !rb.some(x => x.model === 'hook-model-1' && !x.endedAt) && (await col('agentIdentities').findOne({ _id: S2 }))?.projectId == null, `${wb.text.slice(0, 100)} ${wb2.text.slice(0, 100)} ${JSON.stringify(rb.map(x => [x.model, x.endedAt]))}`);

  // b2 (a chat typing a session's record id acts as no one): S is placed on P and has mail; the chat typing S neither reads it, nor writes onto S's rows
  const mail6 = await rpc(MCP, 'send_message', { project: P, kind: 'fyi', body: 'clr-b2-mail', to: S, session: C1 });
  const rowSb = JSON.stringify(await col('presence').findOne({ _id: `${U}:s:${S}:${pidP}` }));
  const idsB = await col('presence').countDocuments({ session: S });
  const mb1 = await oauthCall(chat, 'message_status', { id: mail6.json?.id, status: 'seen', session: S });
  const mb2 = await oauthCall(chat, 'message_status', { session: S });
  const b2ref = (await must(MCP, 'add_task', { title: 'clr-b2-task', project: P })).created?.ref;
  const mb3 = await oauthCall(chat, 'set_doing', { task: b2ref, session: S });
  const mb4 = await oauthCall(chat, 'start_work', { project: P, session: S, model: 'chat-typed-model', label: 'chat typed label' });
  const mb5 = await oauthCall(chat, 'ask', { project: P, kind: 'question', ask: 'clr-b2 question?', session: S });
  const m6 = await col('messages').findOne({ _id: mail6.json?.id });
  check('b2 a chat typing S (placed on P) does not mark S\'s messages seen', !!m6 && !(m6.seenBy ?? []).includes(`${U}:${S}`) && !/clr-b2-mail/.test(mb2.text), `${mb1.text.slice(0, 100)} ${mb2.text.slice(0, 100)} ${JSON.stringify(m6?.seenBy)}`);
  const kDoing = await col('presence').find({ userId: U, _id: { $regex: ':k:oauth_' }, 'doing.taskId': (await col('tasks').findOne({ title: 'clr-b2-task' }))?._id }).toArray();
  check('b2 the chat\'s set_doing landed on the chat\'s own k: row (no session of its own), not on S', !mb3.isError && kDoing.length === 1 && !kDoing[0].session && !(await col('presence').findOne({ session: S, 'doing.taskId': (await col('tasks').findOne({ title: 'clr-b2-task' }))?._id })), `${mb3.text.slice(0, 120)} ${JSON.stringify(kDoing.map(r => [r._id, r.session]))}`);
  const needB = await col('needs').findOne({ ask: 'clr-b2 question?' });
  check('b2 ...nor writes on S\'s rows: S\'s row is unchanged, no doing, no new row of S, no Need asked as S', JSON.stringify(await col('presence').findOne({ _id: `${U}:s:${S}:${pidP}` })) === rowSb && (await col('presence').countDocuments({ session: S })) === idsB && !mb4.json?.session?.startsWith?.(S) && mb4.json?.session !== S && (!needB || needB.from?.session !== S), `${mb3.text.slice(0, 100)} | ${mb4.text.slice(0, 120)} | ${JSON.stringify(needB?.from)}`);

  // r. rollout (one deploy, either order safe): a session whose latest start came from a hook older than protocol 7 keeps the old rule (Claude Code's client may type the record id);
  // one started by protocol 7 gets only its Claude Code ids
  const CO = uid();
  const sOld = await hook('/api/agent/start', dev.key, { ...unfiledBody(CO, 'clrFoldA', 7011), folders: ['clrFoldA'] }, '6');
  const SO = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: CO }))?._id;
  check('r setup: a protocol 6 hook start made a record', sOld.status === 200 && !!SO && (await col('presence').findOne({ session: SO }))?.hook === 6, sOld.text.slice(0, 160));
  const rOld = await oauthCall(oauth, 'start_work', { project: P, session: SO, model: 'typed-old' });
  const rowOld = await col('presence').findOne({ _id: `${U}:s:${SO}:${pidP}` });
  check('r protocol 6 session + a typed record id over OAuth: accepted as before (that session\'s row, the hook\'s facts)', !rOld.isError && rOld.json?.session === SO && rowOld?.model === 'hook-model-1' && rowOld?.machine === dev.id, `${rOld.text.slice(0, 160)} ${JSON.stringify([rowOld?.model, rowOld?.machine])}`);
  const CN = uid();
  const sNew = await hook('/api/agent/start', dev.key, { ...unfiledBody(CN, 'clrFoldA', 7012), folders: ['clrFoldA'] }, '7');
  const SN = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: CN }))?._id;
  const rNew = await oauthCall(oauth, 'start_work', { project: P, session: SN, model: 'typed-new' });
  const rowNew = await col('presence').findOne({ _id: `${U}:s:${SN}:${pidP}` });
  check('r protocol 7 session + a typed record id over OAuth: no id (a row of its own, never Working; the session\'s row untouched)', sNew.status === 200 && !!SN && !rNew.isError && rNew.json?.session !== SN && !(await col('presence').findOne({ session: SN, model: 'typed-new' })) && rowNew?.model === 'hook-model-1', `${rNew.text.slice(0, 160)} ${JSON.stringify(rowNew && [rowNew.model, rowNew.endedAt])}`);
  const rNew2 = await oauthCall(oauth, 'start_work', { project: P, session: CN });
  check('r ...and its Claude Code id still names it', !rNew2.isError && rNew2.json?.session === SN, rNew2.text.slice(0, 160));

  // r2. the brief's sessionNote follows the session's hook protocol: a hook below 7 injects nothing, so its model is told to pass the id; protocol 7 passes nothing
  const wk7 = await rpc(MCP, 'start_work', { project: P, session: uid() }, { 'x-work-os-hook': '7' });
  const wk6 = await rpc(MCP, 'start_work', { project: P, session: uid() }, { 'x-work-os-hook': '6' });
  check('r2 a protocol 6 start\'s brief.sessionNote says to pass the session id', !wk6.isError && /Pass this session id as session/.test(wk6.json?.sessionNote ?? '') && !/pass nothing/.test(wk6.json?.sessionNote ?? ''), (wk6.json?.sessionNote ?? wk6.text).slice(0, 200));
  check('r2 a protocol 7 start\'s brief.sessionNote says the hook puts the id into every call', /hook puts your session id/.test(wk7.json?.sessionNote ?? ''), (wk7.json?.sessionNote ?? wk7.text).slice(0, 200));
  check('r2 the model\'s own start_work (no header) is told by its record\'s start protocol: 6 pass the id, 7 pass nothing', /Pass this session id as session/.test(rOld.json?.sessionNote ?? '') && /hook puts your session id/.test(rNew2.json?.sessionNote ?? ''), `${(rOld.json?.sessionNote ?? rOld.text).slice(0, 100)} | ${(rNew2.json?.sessionNote ?? rNew2.text).slice(0, 100)}`);

  // r3. an old hook on the key path (protocol 5: it sends no session, the server makes an id with no record) plus the OAuth MCP entry: the model types that id over OAuth and it is that session
  const wk5 = await rpc(MCP, 'start_work', { project: P }, { 'x-work-os-hook': '5' });
  const U5 = wk5.json?.session;
  const d5 = await oauthCall(oauth, 'set_doing', { task: (await must(MCP, 'add_task', { title: 'clr-r3-task', project: P })).created?.ref, session: U5 });
  const row5 = U5 ? await col('presence').findOne({ userId: U, session: U5, doing: { $exists: true } }) : null;
  check('r3 an old key-path hook start (no record) + its id typed over OAuth: accepted as that session (the doing is on its row, not No session id)', !!U5 && !d5.isError && !/No session id/.test(d5.text) && !!row5, `${U5} ${d5.text.slice(0, 160)}`);

  // r3b. a model's start_work labelled "Claude Code" never lowers that row's stored hook protocol (the exception stays on)
  const sw5 = await oauthCall(oauth, 'start_work', { project: P, session: U5, label: 'Claude Code' });
  const d5b = await oauthCall(oauth, 'set_doing', { task: (await must(MCP, 'add_task', { title: 'clr-r3b-task', project: P })).created?.ref, session: U5 });
  check('r3b a model start_work labelled "Claude Code" keeps the old key-path row\'s hook (5): its id is still accepted', (await col('presence').findOne({ userId: U, session: U5 }))?.hook === 5 && !d5b.isError && !/No session id/.test(d5b.text), `${sw5.text.slice(0, 80)} | ${d5b.text.slice(0, 80)} ${(await col('presence').findOne({ userId: U, session: U5 }))?.hook}`);

  // r4. a model cannot bring the old rule back: a protocol 7 session, then the model's own start_work with label "Claude Code", then a typed record id from the non-injecting client: still no id
  await oauthCall(oauth, 'start_work', { project: P, session: CN, label: 'Claude Code' });
  const rNew3 = await oauthCall(oauth, 'start_work', { project: P, session: SN, model: 'typed-new-3' });
  check('r4 protocol 7 session, a model start_work labelled "Claude Code", then a typed record id over OAuth: still no id', !rNew3.isError && rNew3.json?.session !== SN && !(await col('presence').findOne({ session: SN, model: 'typed-new-3' })), `${rNew3.text.slice(0, 160)}`);

  // r5. never two records with one Claude Code id for one person: a key-path start on a host name, then the worker's start of the same id adopts that record
  const CD = uid();
  const wkD = await rpc(MCP, 'start_work', { project: P, session: CD, machine: 'clr-host-d' }, { 'x-work-os-hook': '7' });
  const sD = await hook('/api/agent/start', dev.key, { ...unfiledBody(CD, 'clrFoldA', 7013), folders: ['clrFoldA'] }, '7');
  const recsD = await col('agentIdentities').find({ ownerId: U, ccSessions: CD }).toArray();
  check('r5 a key-path record then the worker\'s start of the same Claude Code id: one record (the key start\'s, now on this computer)', !wkD.isError && sD.status === 200 && recsD.length === 1 && recsD[0].deviceId === dev.id && wkD.json?.session === recsD[0]._id, `${wkD.json?.session} ${sD.text.slice(0, 120)} ${JSON.stringify(recsD.map(r => [r._id, r.deviceId]))}`);

  // r6. a key-path start in a folder no project owns still makes the record (before the unmatched answer)
  const CU = uid();
  const wkU = await rpc(MCP, 'start_work', { remote: 'nowhere/clr-none-xyz', session: CU, machine: 'clr-host-u' }, { 'x-work-os-hook': '7' });
  const recU = await col('agentIdentities').findOne({ ownerId: U, ccSessions: CU });
  check('r6 a key-path hook start in an unmatched folder: answers unmatched and the record exists', wkU.json?.unmatched === true && !!recU, `${wkU.text.slice(0, 120)} ${JSON.stringify(recU)}`);

  // r7. B1: a record id typed for a session whose latest start was protocol 7 is no id for anyone, even when an earlier protocol 6 start left a row (hook 6) on another project
  const pidX = (await must(MCP, 'add_project', { name: 'Clear Replay X', code: [{ remote: 'acme/clear-x' }] })).project.id;
  await col('workerFolders').insertOne(folder(dev, 'clrFoldX', pidX));
  const CR = uid();
  await hook('/api/agent/start', dev.key, { ...unfiledBody(CR, 'clrFoldA', 7021), folders: ['clrFoldA'] }, '6');
  const SR = (await col('agentIdentities').findOne({ ownerId: U, ccSessions: CR }))?._id;
  const rowRP = `${U}:s:${SR}:${pidP}`;
  await hook('/api/agent/start', dev.key, { ...unfiledBody(CR, 'clrFoldX', 7022), folders: ['clrFoldX'], source: 'clear' }, '7');
  const recR = await col('agentIdentities').findOne({ _id: SR });
  const rpBefore = JSON.stringify(await col('presence').findOne({ _id: rowRP }));
  const rr = await oauthCall(oauth, 'start_work', { project: P, session: SR });
  check('r7 setup: the protocol 7 start moved R to X and ended its P row (hook 6)', !!SR && recR?.projectId === pidX && recR?.startHook === 7 && !!JSON.parse(rpBefore)?.endedAt && JSON.parse(rpBefore)?.hook === 6, `${SR} ${JSON.stringify([recR?.projectId, recR?.startHook])} ${JSON.stringify([JSON.parse(rpBefore)?.endedAt, JSON.parse(rpBefore)?.hook])}`);
  check('r7 a typed record id of R (latest start protocol 7) over OAuth: no id, and R\'s ended P row stays unchanged', rr.json?.session !== SR && JSON.stringify(await col('presence').findOne({ _id: rowRP })) === rpBefore, `${rr.text.slice(0, 160)}`);

  // r8. an older hook's start of an existing record (unfiled answer) stamps its protocol too
  const CF = uid();
  await hook('/api/agent/start', dev.key, { ...unfiledBody(CF, 'clrFoldN', 7023), folders: ['clrFoldN'] }, '7');
  const SF = (await col('agentIdentities').findOne({ ownerId: U, ccSessions: CF }))?._id;
  const old2 = await hook('/api/agent/start', dev.key, { ...unfiledBody(CF, 'clrFoldN', 7023), folders: ['clrFoldN'] }, '2');
  check('r8 a protocol 2 start of an existing record with no project stamps startHook 2', old2.status === 404 && (await col('agentIdentities').findOne({ _id: SF }))?.startHook === 2, `${old2.status} ${(await col('agentIdentities').findOne({ _id: SF }))?.startHook}`);

  // c. link + path with typed machine 'Victus' files the path under the record's host
  const CC = uid();
  const s3 = await hook('/api/agent/start', dev.key, { ...unfiledBody(CC, 'clrFoldC', 7003), folders: [] });
  const S3 = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: CC }))?._id;
  const wc = await oauthCall(oauth, 'start_work', { project: P, link: true, path: 'C:/code/clrFoldC', machine: 'Victus', session: CC });
  const fc = ((await col('projects').findOne({ _id: pidP }))?.code ?? []).find(l => /clrFoldC/.test(l.path ?? ''));
  check('c link + path with typed machine files the path under the record\'s host', !wc.isError && !!fc && fc.machine === 'victus-hostname', `${s3.status} ${wc.text.slice(0, 200)} ${JSON.stringify(fc)}`);

  // d. already on a project: link with another folder moves it to Q like a no-link start_work does (review fix 2, Option A: the session enters a project by its own start_work).
  //    The earlier "stays on P and moves at its next start" answer was false for a path link and is gone.
  await col('workerFolders').insertOne(folder(dev, 'clrFoldD', null));
  const Q = 'Clear Replay Q';
  const pidQ = (await must(MCP, 'add_project', { name: Q, code: [{ remote: 'acme/clear-q' }] })).project.id;
  const wd = await oauthCall(oauth, 'start_work', { project: Q, link: true, folder: 'clrFoldD', session: C1 });
  check('d the link answers, files clrFoldD on Q and does not say it stays on P', !wd.isError && wd.json?.filed?.how === 'folder' && !wd.json?.alreadyOn && !/moves at its next start/.test(wd.json?.message ?? ''), wd.text.slice(0, 400));
  check('d clrFoldD is on Q; S is on Q: record on Q, one open row of S, on Q, none open on P', (await col('workerFolders').findOne({ folderId: 'clrFoldD' }))?.projectId === pidQ && (await col('agentIdentities').findOne({ _id: S }))?.projectId === pidQ && (await col('presence').countDocuments({ session: S, projectId: pidQ, endedAt: { $exists: false } })) === 1 && (await col('presence').countDocuments({ session: S, projectId: pidP, endedAt: { $exists: false } })) === 0);

  // e. a record with host unset: link + path is refused, nothing filed
  await col('agentIdentities').updateOne({ _id: S3 }, { $unset: { host: '' } });
  const we = await oauthCall(oauth, 'start_work', { project: P, link: true, path: 'C:/code/clrFoldE', machine: 'Victus', session: CC });
  check('e a record with no host: refused (restart the session), nothing filed', we.isError && /does not know this session's computer/.test(we.text) && !((await col('projects').findOne({ _id: pidP }))?.code ?? []).some(l => /clrFoldE/.test(l.path ?? '')), we.text.slice(0, 200));

  // f. slots with no session, by lease (pass 1 over OAuth with no session, pass 2 over a static key with no session)
  const LEASE = /^l-[a-z2-9]{10}$/;
  const slotDoc = async M => col('slots').findOne({ machine: M });
  for (const [who, tok, M] of [['OAuth', oauth, 'slot-pc-oauth'], ['key', MCP, 'slot-pc-key']]) {
    // The OAuth code client is a subagent of S: no hook header and no machine, the pre-tool hook's `parent` (S's record gives the computer). The key caller has no record: an old hook copy types the machine.
    const caller = t => (who === 'OAuth' ? rpc(tok, 'slot', { ...t, machine: undefined, parent: S }) : rpc(tok, 'slot', t, OLD_HOOK));
    const SK = who === 'OAuth' ? dev.id : `u:${U}:${M}`;
    const kf0 = await koauth();
    const acq = (extra = {}) => caller({ machine: M, action: 'acquire', kind: 'heavy', ...extra });
    const rel = (extra = {}) => caller({ machine: M, action: 'release', kind: 'heavy', ...extra });
    const nomach = await rpc(tok, 'slot', { action: 'acquire', kind: 'heavy' }, who === 'OAuth' ? {} : OLD_HOOK);
    check(`f(${who}) no machine and no session: No computer is known`, nomach.isError && /No computer is known/.test(nomach.text), nomach.text.slice(0, 160));
    const A = await acq();
    check(`f(${who}) A acquires with a lease and the keep-this-lease note`, A.json?.acquired === true && LEASE.test(A.json?.lease ?? '') && /Keep this lease/.test(A.json?.note ?? ''), A.text.slice(0, 300));
    const Bq = await acq();
    check(`f(${who}) B: acquired, a different lease, held 2`, Bq.json?.acquired === true && Bq.json?.lease !== A.json?.lease && Bq.json?.held === 2, Bq.text.slice(0, 300));
    const Cq = await acq();
    check(`f(${who}) C: refused at the cap with retryAfterSeconds`, Cq.json?.acquired === false && Cq.json?.held === 2 && !!Cq.json?.retryAfterSeconds, Cq.text.slice(0, 300));
    const Br = await acq({ lease: Bq.json?.lease });
    check(`f(${who}) B again with its lease renews (held stays 2)`, Br.json?.acquired === true && Br.json?.lease === Bq.json?.lease && Br.json?.held === 2, Br.text.slice(0, 300));
    const r0 = await rel();
    check(`f(${who}) release with no lease: released false and the by-lease note, held 2`, !r0.isError && r0.json?.released === false && /releases by lease/.test(r0.json?.note ?? '') && r0.json?.held === 2, r0.text.slice(0, 300));
    const rB = await rel({ lease: Bq.json?.lease });
    check(`f(${who}) release with B's lease: released, held 1; A's hold stays`, rB.json?.released === true && rB.json?.held === 1 && !!(await slotDoc(SK))?.holds?.some(h => h.h.endsWith(`:lease:${A.json?.lease}`)), rB.text.slice(0, 300));
    const rX = await rel({ lease: 'l-aaaaaaaaaa' });
    check(`f(${who}) release with a made-up lease: released false`, rX.json?.released === false, rX.text.slice(0, 200));
    const made = 'l-zzzzzzzzzz';
    const Am = await acq({ lease: made });
    check(`f(${who}) acquire with a made-up lease answers another lease, held 2, none stores the made-up one`, Am.json?.acquired === true && Am.json?.lease !== made && Am.json?.held === 2 && !(await slotDoc(SK))?.holds?.some(h => h.h.includes(made)), Am.text.slice(0, 300));
    const rAm = await rel({ lease: Am.json?.lease });
    check(`f(${who}) release the answered lease: released, held 1`, rAm.json?.released === true && rAm.json?.held === 1, rAm.text.slice(0, 200));
    check(`f(${who}) holders show 'no session', never a lease; no k: row`, [A, Bq, Cq, Br, Am].every(x => (x.json?.holders ?? []).every(h => h.session === 'no session')) && (await koauth()) === kf0);
    const rA = await rel({ lease: A.json?.lease });
    check(`f(${who}) release with A's lease: held 0`, rA.json?.released === true && rA.json?.held === 0, rA.text.slice(0, 200));
  }
  // a hold from before the deploy: the key's own k:<keyId> hold, released with no lease
  const ML = 'slot-pc-legacy';
  const L0 = await rpc(MCP, 'slot', { machine: ML, action: 'acquire', kind: 'heavy' }, OLD_HOOK);
  await rpc(MCP, 'slot', { machine: ML, action: 'release', kind: 'heavy', lease: L0.json?.lease }, OLD_HOOK);
  const kr = await rpc(MCP, 'start_work', { project: P });
  const keyId = (await col('presence').findOne({ session: kr.json?.session }))?.keyId;
  await col('slots').updateOne({ machine: `u:${U}:${ML}` }, { $push: { holds: { h: `${U}:k:${keyId}`, session: `k:${keyId}`, userId: U, until: new Date(Date.now() + 30 * 60_000) } } });
  const rL = await rpc(MCP, 'slot', { machine: ML, action: 'release', kind: 'heavy' }, OLD_HOOK);
  check('f(legacy) a hold from before the deploy is released with no lease', !!keyId && rL.json?.released === true && rL.json?.held === 0, `${keyId} ${rL.text.slice(0, 200)}`);

  // f2. the computer of a subagent's slot (parent)
  const heldIn = async id => (await col('slots').findOne({ machine: id }))?.holds?.length ?? 0;
  const f1 = await rpc(oauth, 'slot', { parent: S, action: 'acquire', kind: 'heavy' });
  check('f2 parent S with no machine: the hold is in the device document, not a u: one', f1.json?.acquired === true && (await heldIn(dev.id)) >= 1 && !(await col('slots').findOne({ machine: { $in: [`u:${U}:victus`, `u:${U}:victus-knight`] } })), f1.text.slice(0, 300));
  await rpc(oauth, 'slot', { parent: S, action: 'release', kind: 'heavy', lease: f1.json?.lease });
  const f2 = await rpc(oauth, 'slot', { parent: S, machine: 'slot-pc-oauth', action: 'acquire', kind: 'heavy' });
  check('f2 parent S with a typed machine: the record wins, the device document holds it', f2.json?.acquired === true && f2.json?.machine === dev.id && (await heldIn(dev.id)) >= 1, f2.text.slice(0, 300));
  await rpc(oauth, 'slot', { parent: S, action: 'release', kind: 'heavy', lease: f2.json?.lease });
  const f3 = await rpc(oauth, 'slot', { parent: 'clr-no-such-rec', action: 'acquire', kind: 'heavy' });
  check('f2 an unknown parent: No computer is known', f3.isError && /No computer is known/.test(f3.text), f3.text.slice(0, 200));
  await col('agentIdentities').insertMany([{ _id: 'clr-other-rec', ownerId: 'someone-else', deviceId: dev.id, orgId: ME.orgId, ccSessions: [] }, { _id: 'clr-org-rec', ownerId: U, orgId: 'clr-other-org', deviceId: dev.id, ccSessions: [] }]);
  const f4 = await rpc(oauth, 'slot', { parent: 'clr-other-rec', action: 'acquire', kind: 'heavy' });
  const f5 = await rpc(oauth, 'slot', { parent: 'clr-org-rec', action: 'acquire', kind: 'heavy' });
  check('f2 another person\'s record, and the person\'s own record in another organization, give no computer', f4.isError && /No computer is known/.test(f4.text) && f5.isError && /No computer is known/.test(f5.text), `${f4.text.slice(0, 120)} | ${f5.text.slice(0, 120)}`);
  const f6 = await rpc(oauth, 'slot', { session: C1, machine: 'Victus', action: 'acquire', kind: 'heavy' });
  check('f2 session S with machine Victus: held under S in the device document', f6.json?.acquired === true && (f6.json?.holders ?? []).some(h => h.session === S) && !(await col('slots').findOne({ machine: `u:${U}:victus` })), f6.text.slice(0, 300));
  await rpc(oauth, 'slot', { session: C1, machine: 'Victus', action: 'release', kind: 'heavy' });

  // g. a presence row of a static-key session is never touched over OAuth
  const R = 'clr-static-R';
  const keyIdG = keyId;
  await col('presence').insertOne({ _id: `${U}:s:${R}:${pidP}`, userId: U, orgId: ME.orgId, key: `s:${R}`, session: R, keyId: keyIdG, projectId: pidP, machine: 'static-box', model: 'static-model', lastSeen: new Date(), createdAt: new Date(), agent: 'claude' });
  const rowR0 = JSON.stringify(await col('presence').findOne({ _id: `${U}:s:${R}:${pidP}` }));
  const lg = await oauthCall(oauth, 'list_tasks', { project: P, session: R });
  const wg = await oauthCall(oauth, 'start_work', { project: P, session: R, model: 'Opus 4.8' });
  const rowsG = await col('presence').find({ userId: U, projectId: pidP, unlinked: true }).toArray();
  check('g over OAuth: a static-key session id gets no forYou and is not adopted', !lg.json?.forYou && !wg.isError && !!wg.json?.session && wg.json.session !== R && rowsG.some(x => x.session === wg.json.session && !x.keyId), `${lg.text.slice(0, 100)} ${wg.text.slice(0, 160)}`);
  check('g R\'s row is unchanged', JSON.stringify(await col('presence').findOne({ _id: `${U}:s:${R}:${pidP}` })) === rowR0);

  // h. presentRow with a static key and no id never borrows R's row
  const tk = await must(MCP, 'add_task', { title: 'clr-h-task', project: P });
  const tref = tk.created?.ref;
  await rpc(MCP, 'send_message', { project: P, kind: 'fyi', body: 'clr-h-mail', to: R, session: C1 });
  const lh = await rpc(MCP, 'list_tasks', { project: P });
  check('h static key, no id: list_tasks has no forYou', lh.status === 200 && !lh.isError && !lh.json?.forYou, lh.text.slice(0, 160));
  const dh = await rpc(MCP, 'set_doing', { task: tref });
  check('h set_doing with no session: not registered as present, R\'s doing unchanged', dh.isError && /not registered as present/i.test(dh.text) && JSON.stringify(await col('presence').findOne({ _id: `${U}:s:${R}:${pidP}` })) === rowR0, dh.text.slice(0, 200));
  const sh = await rpc(MCP, 'slot', { action: 'acquire', kind: 'heavy' });
  check('h slot with no machine: No computer is known', sh.isError && /No computer is known/.test(sh.text), sh.text.slice(0, 160));
  const wh = await rpc(MCP, 'start_work', { project: P });
  const X = wh.json?.session;
  const dh2 = await rpc(MCP, 'set_doing', { task: tref });
  const dh3 = await rpc(MCP, 'set_doing', { task: tref, session: X });
  check('h a no-session start_work names session X; no-session set_doing still refused; with X accepted', !!X && X !== R && dh2.isError && /not registered as present/i.test(dh2.text) && !dh3.isError, `${X} ${dh2.text.slice(0, 100)} ${dh3.text.slice(0, 100)}`);
  const doingX = (await col('presence').find({ session: X }).toArray()).find(r => r.doing);
  check('h the doing landed on X\'s row, not R\'s', !!doingX?.doing && JSON.stringify(await col('presence').findOne({ _id: `${U}:s:${R}:${pidP}` })) === rowR0, `${X} ${dh3.text.slice(0, 200)} ${JSON.stringify((await col('presence').find({ userId: U, doing: { $exists: true } }).toArray()).map(r => [r._id, r.session]))}`);
  const mh = await rpc(MCP, 'message_status', { session: R });
  check('h the same static key with session R still reads R\'s mail', !mh.isError, mh.text.slice(0, 160));

  // k. the hook's key path (WORK_OS_KEY, no worker): the hook's start_work (protocol 7, the header it sends) carries Claude Code's own session id and makes the session's record
  // (ccSessions [CK]); every later call carries the same id, over the static key or over OAuth (the PC's OAuth MCP entry, the real setup), so set_doing lands on the start's row
  const CK = uid();
  const wk = await rpc(MCP, 'start_work', { project: P, session: CK }, { 'x-work-os-hook': '7' });
  const recK = await col('agentIdentities').findOne({ ownerId: U, ccSessions: CK });
  const dk = await oauthCall(oauth, 'set_doing', { task: tref, session: CK });
  const rowsK = await col('presence').find({ userId: U, doing: { $exists: true }, endedAt: { $exists: false }, session: recK?._id ?? 'none' }).toArray();
  check('k a key-path hook start_work makes the session record (ccSessions [CK]) and answers its id', !wk.isError && !!recK && wk.json?.session === recK._id && recK.projectId === pidP, `${wk.text.slice(0, 100)} ${JSON.stringify(recK)}`);
  check('k then set_doing over OAuth with the Claude Code id: one session, the doing on the start\'s row, no No session id', !dk.isError && !/No session id/.test(dk.text) && rowsK.length === 1 && rowsK[0].projectId === pidP, `${dk.text.slice(0, 120)} ${JSON.stringify(rowsK.map(r => r._id))}`);
  const dk2 = await rpc(MCP, 'set_doing', { task: tref, session: CK });
  check('k and the same id over the static key reaches the same row', !dk2.isError, dk2.text.slice(0, 120));

  // i. State writes from a noKey call
  const stOf = async () => (await must(MCP, 'get_state', { project: P })).version;
  await rpc(MCP, 'start_work', { project: P, session: C1 });
  const sn = await rpc(MCP, 'save_state', { project: P, session: C1, ops: [{ op: 'set_now', text: 'clr-now' }], base_version: await stOf() });
  await rpc(MCP, 'save_state', { project: P, session: C1, ops: [{ op: 'add_next', text: 'clr-next-held' }] });
  const nextHeld = ((await must(MCP, 'get_state', { project: P })).state?.next ?? []).find(l => /clr-next-held/.test(l.text));
  check('i setup: S holds Now and has a Next line', !sn.isError && !!nextHeld, sn.text.slice(0, 200));
  const v0 = await stOf();
  const i1 = await oauthCall(oauth, 'save_state', { project: P, ops: [{ op: 'set_now', text: 'clr-now-2' }], base_version: v0 });
  check('i no session: set_now is refused, version unchanged', i1.isError && (await stOf()) === v0, i1.text.slice(0, 250));
  const i4 = await oauthCall(oauth, 'save_state', { project: P, ops: [{ op: 'edit_line', id: nextHeld?.id, text: 'clr-edited-held' }] });
  const stH = (await must(MCP, 'get_state', { project: P })).state;
  check('i no session: edit_line on S\'s held Next line is refused, the line is unchanged', i4.isError && !(stH.next ?? []).some(l => /clr-edited-held/.test(l.text)), i4.text.slice(0, 250));
  await col('states').updateOne({ projectId: pidP }, { $unset: { 'now.hold': '' } });
  const i5 = await oauthCall(oauth, 'save_state', { project: P, ops: [{ op: 'add_next', text: 'clr-next-nosession' }] });
  const stN = await col('states').findOne({ projectId: pidP });
  check('i no session: add_next accepted, Now stays unheld', !i5.isError && !stN?.now?.hold, i5.text.slice(0, 250));
  await hook('/api/agent/event', T1, { event: 'stop' });
  const i6 = await oauthCall(oauth, 'save_state', { project: P, ops: [{ op: 'edit_line', id: nextHeld?.id, text: 'clr-edited-held-2' }] });
  check('i S idle and Now unheld, no session: edit_line on S\'s held Next line is still refused', i6.isError, i6.text.slice(0, 250));
  const i7 = await oauthCall(oauth, 'save_state', { project: P, ops: [{ op: 'add_decision', text: 'clr-decision-nosession' }] });
  const dec = await col('stateDecisions').findOne({ projectId: pidP, text: 'clr-decision-nosession' });
  check('i no session: add_decision accepted with no src', !i7.isError && !!dec && !dec.src, `${i7.text.slice(0, 150)} ${JSON.stringify(dec)}`);
} catch (e) {
  check('clear-oauth-replay suite (error)', false, e?.stack || String(e));
} finally {
  await browser.close().catch(() => {});
}
await finish();
