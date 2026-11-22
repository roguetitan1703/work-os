// Replay of Om's real case (plan note 18463bb8c3): a Claude Code desktop session, /clear, an unfiled folder, then start_work { link } over
// OAuth with no session id. Claude Code reaches Work OS over OAuth (loopback client, agent 'claude-code'); it used to land on one shared
// `k:oauth_...` row per person. Now the call is matched to its Work OS hook session (lib/session/resolve.ts).
//   1 hook start in an unfiled folder: the answer names the session   2 a prompt   3 OAuth start_work { project, folder, link } with no
//   session: ONE row, the hook's facts   4 five more no-id calls: no k: row, still idle   5 a message to the row reaches the session
//   6 two active hook sessions, no bind: an unlinked row, never Working   7 a bind for one: that one   8 unknown id refused over OAuth,
//   a static key unchanged   9 the roster shows the hook row.
// Seed profile: none.
import crypto from 'node:crypto';
import { B, MCP, ME, EMAIL, PW, check, finish, launch, mkDevice, rawDb } from './lib.mjs';
import { must, sleep, mkOAuth } from './flow-lib.mjs';
import { bindHash } from '../../worker/hook-work-os-tools.mjs';

const MCP_URL = `${B}/api/mcp`;
const col = n => rawDb.collection(n);
const U = ME.userId;
const uid = () => crypto.randomUUID();
const b64u = b => Buffer.from(b).toString('base64url');
let rid = 0;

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
const hook = async (path, cred, body = {}) => {
  const r = await fetch(B + path, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', authorization: `Bearer ${cred}`, 'x-work-os-hook': '5' }, body: JSON.stringify(body) });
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
// The hook's note for one exact call (tool and arguments): what the PreToolUse hook posts.
const bindFor = (T, tool, args) => hook('/api/agent/event', T, { event: 'mcp', tool, hash: bindHash(tool, args) });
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

  // 1. the hook starts in an unfiled folder: the answer names the session
  const s1 = await hook('/api/agent/start', dev.key, unfiledBody(C1, 'clrFoldA', 7001));
  const T1 = s1.json?.token ?? '';
  const S = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: C1 }))?._id;
  check('1 unfiled start: 200, unfiled, a token, and the answer names the session', s1.status === 200 && s1.json?.unfiled === true && /^wst_/.test(T1) && !!S && s1.json?.session === S, s1.text.slice(0, 200));
  check('1 the unfiled row is on the roster with the hook\'s model', (await col('presence').findOne({ _id: `${U}:s:${S}:none` }))?.model === 'hook-model-1');

  // 2. a prompt
  const e2 = await hook('/api/agent/event', T1, { event: 'prompt' });
  check('2 a prompt event lands', e2.status === 200, e2.text.slice(0, 120));

  // 3. OAuth start_work { project, folder, link } with no session id, and claims the model made up
  // The hook's PreToolUse note for this call: only a bind (or a given id) places a session; the 2-minute guess never does.
  const a3 = { project: P, folder: 'clrFoldA', link: true, machine: 'Victus', account: 'om-max', model: 'Opus 4.8' };
  await bindFor(T1, 'start_work', a3);
  const w3 = await oauthCall(oauth, 'start_work', a3);
  check('3 start_work over OAuth with no session answers, as the hook session', !w3.isError && w3.json?.session === S && w3.json?.project?.id === pidP, w3.text.slice(0, 300));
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

  // 4. five more calls with no id: no k: row, the hook row stays idle
  for (const [n, a] of [['list_tasks', { project: P }], ['get_state', { project: P }], ['list_tasks', {}], ['message_status', {}], ['get_state', { project: P }]]) await oauthCall(oauth, n, a);
  check('4 five more no-id OAuth calls made no k: row and no other open row', (await koauth()) === 0 && (await openRows()).length === 1);
  check('4 the hook row is idle on the roster', (await roster()).find(x => x.id === row._id)?.state === 'idle', JSON.stringify(await roster()));

  // 5. a message to the session reaches it
  const m5 = await oauthCall(oauth, 'send_message', { project: P, kind: 'fyi', body: 'Clear replay message', to: S });
  const mm = await col('messages').findOne({ body: 'Clear replay message' });
  check('5 a message to the session is addressed to U:S', !m5.isError && mm?.toSids?.join() === `${U}:${S}`, `${m5.text.slice(0, 160)} ${JSON.stringify(mm?.toSids)}`);

  // 9. the roster (Sessions default filter) shows the hook row once
  check('9 the roster shows the hook row once', (await roster()).filter(x => x.id === row._id).length === 1);

  // 6. two active hook sessions, no bind: an unlinked row of its own
  await sleep(11_000); // the "active session" answer is kept 10 s per person
  const s6 = await hook('/api/agent/start', dev.key, unfiledBody(C2, 'clrFoldB', 7002));
  const T2 = s6.json?.token ?? '';
  const S2 = (await col('agentIdentities').findOne({ ownerId: U, deviceId: dev.id, ccSessions: C2 }))?._id;
  await hook('/api/agent/event', T2, { event: 'prompt' });
  await hook('/api/agent/event', T1, { event: 'prompt' });
  const w6 = await oauthCall(oauth, 'start_work', { project: P, machine: 'Victus', account: 'om-max', model: 'Opus 4.8' });
  const U6 = w6.json?.session;
  const r6 = U6 ? await col('presence').findOne({ _id: `${U}:s:${U6}:${pidP}` }) : null;
  check('6 two active sessions and no bind: the call gets a session of its own', !w6.isError && !!U6 && U6 !== S && U6 !== S2, w6.text.slice(0, 200));
  check('6 that row is unlinked, with no computer name, account or model', r6?.unlinked === true && !r6?.machineName && !r6?.account && !r6?.model, JSON.stringify({ u: r6?.unlinked, n: r6?.machineName, a: r6?.account, m: r6?.model }));
  check('6 it tells the caller to pass its id', /could not tell which Claude Code session/.test(w6.json?.sessionNote ?? ''), String(w6.json?.sessionNote));
  check('6 it is idle on the roster, never Working', (await roster()).find(x => x.id === `${U}:s:${U6}:${pidP}`)?.state === 'idle');
  await oauthCall(oauth, 'list_tasks', { project: P });
  check('6 another no-id call makes no k: row', (await koauth()) === 0);

  // 7. a bind for one of them: that one
  const b7 = await bindFor(T2, 'start_work', { project: P });
  check('7 the bind event is accepted', b7.status === 200 && b7.json?.ok === true, b7.text.slice(0, 120));
  check('7 a bind for a name that is not a tool, or a tool on another event, is refused (400)', (await hook('/api/agent/event', T2, { event: 'mcp', tool: 'rm_rf', hash: '0123456789abcdef' })).status === 400 && (await hook('/api/agent/event', T2, { event: 'mcp', tool: 'start_work' })).status === 400 && (await hook('/api/agent/event', T2, { event: 'prompt', tool: 'start_work' })).status === 400);
  const w7 = await oauthCall(oauth, 'start_work', { project: P });
  check('7 start_work after a bind is the session that bound', !w7.isError && w7.json?.session === S2, w7.text.slice(0, 200));
  check('7 the bind was taken: it cannot be used twice', (await col('mcpBinds').countDocuments({ userId: U })) === 0);

  // 8. unknown ids
  const u8 = await oauthCall(oauth, 'list_tasks', { project: P, session: 'no-such-session-1' });
  check('8 an unknown session id over OAuth Claude Code is refused', u8.isError && /Unknown session id/.test(u8.text), u8.text.slice(0, 200));
  const u8b = await oauthCall(oauth, 'start_work', { project: P, session: 'no-such-session-1' });
  check('8 start_work too', u8b.isError && /Unknown session id/.test(u8b.text), u8b.text.slice(0, 200));
  const k8 = await rpc(MCP, 'list_tasks', { project: P }, { 'x-work-os-session': 'arbitrary-static-1' });
  check('8 a static key with an arbitrary session id still works', k8.status === 200 && !k8.isError && !/Unknown session id/.test(k8.text), k8.text.slice(0, 200));
  check('8 the hook session\'s own id is accepted over OAuth', !(await oauthCall(oauth, 'list_tasks', { project: P, session: S })).isError);
  check('8 end: still no shared k:oauth row', (await koauth()) === 0);

  // 10. two Claude Code sessions on one OAuth client: two addresses; mail for one is not readable by the other
  await oauthCall(oauth, 'send_message', { project: P, kind: 'fyi', body: 'mail for session two', to: S2, session: S });
  await oauthCall(oauth, 'send_message', { project: P, kind: 'fyi', body: 'mail for session one', to: S, session: S2 });
  const mTwo = await col('messages').findOne({ body: 'mail for session two' });
  const mOne = await col('messages').findOne({ body: 'mail for session one' });
  check('10 two sessions, two addresses', mTwo?.toSids?.join() === `${U}:${S2}` && mOne?.toSids?.join() === `${U}:${S}` && S !== S2, JSON.stringify([mTwo?.toSids, mOne?.toSids]));
  await bindFor(T2, 'message_status', {});
  const r2 = await oauthCall(oauth, 'message_status', {});
  check("10 session two (by its bind) reads its mail and not session one's", r2.text.includes('mail for session two') && !r2.text.includes('mail for session one'), r2.text.slice(0, 300));
  await bindFor(T1, 'message_status', {});
  const r1 = await oauthCall(oauth, 'message_status', {});
  check("10 session one (by its bind) reads its mail and not session two's", r1.text.includes('mail for session one') && !r1.text.includes('mail for session two'), r1.text.slice(0, 300));

  // 16. two parallel calls of one tool with different arguments each take their own bind
  await bindFor(T1, 'start_work', { project: P });
  await bindFor(T2, 'start_work', { project: P, label: 'parallel two' });
  const [pa, pb] = await Promise.all([oauthCall(oauth, 'start_work', { project: P, label: 'parallel two' }), oauthCall(oauth, 'start_work', { project: P })]);
  check('16 parallel start_work calls with different arguments each get their own session', pa.json?.session === S2 && pb.json?.session === S, JSON.stringify([pa.json?.session, pb.json?.session, S, S2]));
  check('16 both binds were taken', (await col('mcpBinds').countDocuments({ userId: U })) === 0);

  // 11. a claude.ai chat call while a desktop bind exists stays chat (another argument does not take it); with a matching bind it is that hook session
  const chat = await mkOAuth({ userId: U, orgId: ME.orgId });
  await bindFor(T1, 'start_work', { project: P });
  const c11 = await oauthCall(chat, 'start_work', { project: P, label: 'a chat' });
  check('11 a chat call with other arguments stays chat: no session id', !c11.isError && !c11.json?.session, c11.text.slice(0, 200));
  check('11 the desktop bind is still there', (await col('mcpBinds').countDocuments({ userId: U })) === 1);
  const c13 = await oauthCall(chat, 'start_work', { project: P });
  check('13 a claude.ai OAuth caller with a matching bind is that hook session', !c13.isError && c13.json?.session === S, c13.text.slice(0, 200));
  const c13b = await oauthCall(chat, 'start_work', { project: P });
  check('13 and with no bind it is chat again', !c13b.isError && !c13b.json?.session, c13b.text.slice(0, 200));

  // 15. a static key's call with no session takes and drops the note that was meant for it
  await bindFor(T1, 'list_projects', {});
  await rpc(MCP, 'list_projects', {});
  check('15 the static key call took the note: none is left behind', (await col('mcpBinds').countDocuments({ userId: U })) === 0);

  // 14. a note older than its window is not used
  await col('mcpBinds').insertOne({ _id: uid(), userId: U, sid: S, tool: 'start_work', hash: bindHash('start_work', { project: P, label: 'late' }), at: new Date(Date.now() - 20_000) });
  const w14 = await oauthCall(oauth, 'start_work', { project: P, label: 'late' });
  check('14 a 20 s old note is not used: the call is not that session', !w14.isError && w14.json?.session !== S, w14.text.slice(0, 200));
  await col('mcpBinds').deleteMany({ userId: U });

  // 12. a guess never places a session: one session active, no bind, start_work gets an unlinked row and leaves the session alone
  const s12 = await hook('/api/agent/start', dev.key, unfiledBody(uid(), 'clrFoldB', 7003));
  const T3 = s12.json?.token ?? '';
  const S3 = s12.json?.session;
  await col('presence').updateMany({ session: { $in: [S, S2] } }, { $set: { endedAt: new Date() } });
  await hook('/api/agent/event', T3, { event: 'prompt' });
  await sleep(11_000); // the "active session" answer is kept 10 s per person
  const k12 = await koauth(); // the chat of step 11 has its own k: row, as a chat should
  const l12 = await oauthCall(oauth, 'list_tasks', { project: P });
  check('12 an ordinary tool with one active session works and makes no k: row', !l12.isError && (await koauth()) === k12, l12.text.slice(0, 160));
  const w12 = await oauthCall(oauth, 'start_work', { project: P });
  const i3 = await col('agentIdentities').findOne({ _id: S3 });
  check('12 start_work by the active guess gets an unlinked row, not that session', !w12.isError && !!w12.json?.session && w12.json.session !== S3, w12.text.slice(0, 200));
  check('12 the guessed session is not placed: still unfiled, its row open', i3?.projectId == null && !(await col('presence').findOne({ _id: `${U}:s:${S3}:none` }))?.endedAt, JSON.stringify({ p: i3?.projectId }));

  // 17. another OAuth app (not Claude Code): its key row and a made-up id, as before
  const cursor = await mkOAuth({ userId: U, orgId: ME.orgId, name: 'Cursor', redirectUris: ['http://localhost:54555/callback'] });
  const k0 = await koauth();
  const w17 = await oauthCall(cursor, 'start_work', { project: P });
  check('17 another OAuth app keeps its key row (no session id, a k: row)', !w17.isError && !w17.json?.session && (await koauth()) === k0 + 1, w17.text.slice(0, 200));
  const l17 = await oauthCall(cursor, 'list_tasks', { project: P, session: 'made-up-id-17' });
  check('17 and a made-up session id is accepted as before', !l17.isError && !/Unknown session id/.test(l17.text), l17.text.slice(0, 200));
} catch (e) {
  check('clear-oauth-replay suite (error)', false, e?.stack || String(e));
} finally {
  await browser.close().catch(() => {});
}
await finish();
