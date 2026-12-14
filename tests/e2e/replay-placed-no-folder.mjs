// case: migration-step1
// Replay (22 Nov, found on builder-b while building the no-session-id fix): a hook session S that start_work (over Claude Code's OAuth client, the
// id put in by the PreToolUse hook) has PLACED on a project, in a folder Work OS has not filed (there is no linked folder of P on this computer).
// Option A: the folder decides a session's project only when it enters one; after that the placement stands until the session enters another
// project or its person can no longer read the project. Unlinking a folder, or never having one, does not take a live session off its project.
// Checks: 1 wait answers 200 and wakes; 2 a Stop with nudge answers 200 (guard); 3 state answers 200 for P; 4 release answers 200; 5 a compact
// SessionStart answers a brief for P with elsewhere:true; 6 a renew keeps the record on P; 7 send_message {to: S} with no project reaches S's P row;
// 8 a folder-backed session whose folder is missing still gets delivery (guard); 9 start_work {project: Q} by S, already on P, moves it to Q;
// 10 a session whose person can no longer read its project: state, release and wait answer 404 "can no longer read", an event delivers nothing.
// Review fixes (step 1): 11 a folder linked to Q, start_work placing the session on P, then a compaction and a /clear start in that same folder: it stays on
// P (a start of an existing record in the folder it worked in is not entering a folder); a new session in the folder, and the session in another folder
// linked to Q, still take Q; 12 a model-typed id never moves another session: A types B's record id, over OAuth and over a static key, with start_work
// {project: Q}: B stays on P, its rows stay open; 13 an unlinked row never stores a typed computer name, even one that is a real device's name;
// 14 start_work {link, path} by a placed session moves it like the no-link call (no "moves at its next start" answer).
// 15 a hook start of a session with no folder key on its record or rows (an old record) enters the folder: the folder's project wins.
// Third review: 16 a session that started in an unfiled folder U (no project), placed on P by start_work, keeps P when U is linked to Q and a compaction starts in U.
// Seed profile: none.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { B, MCP, ME, check, finish, makeUser, mkDevice, rawDb } from './lib.mjs';
import { must, mcpH, mkOAuth } from './flow-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-replay-placed-'));
const safe = async (label, fn) => { try { await fn(); } catch (e) { check(`${label}: did not crash`, false, String(e?.stack || e).slice(0, 400)); } };
try {
  const PC = 'Real-PC', ACCT = 'realacct';
  const pc = await mkDevice('replay-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: PC } });
  const P = 'Delpat OS';
  const pid = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/delpat-os-replay' }] })).project.id;
  const task = await must(MCP, 'add_task', { title: 'Replay task', project: P });
  await must(MCP, 'save_state', { project: P, ops: [{ op: 'add_next', text: 'P line' }] }); // setup: the state route answers 404 for a project with no State (checks 3, 6)

  // The OAuth client Claude Code registers: its name and loopback redirects.
  const oa = await mkOAuth({ userId: ME.userId, orgId: ME.orgId, name: 'Claude Code (work-os)' });
  const tokHash = crypto.createHash('sha256').update(oa.slice('wosat_'.length), 'utf8').digest('base64url');
  const cid = (await rawDb.collection('oauthAccessToken').findOne({ token: tokHash })).clientId;
  await rawDb.collection('oauthClient').updateOne({ clientId: cid }, { $set: { redirectUris: ['http://127.0.0.1:54321/callback', 'http://localhost:54321/callback'] } });

  // The installed hook copy.
  const worker = path.join(tmp, 'work-os-worker');
  const settings = path.join(tmp, 'claude', 'settings.json');
  const fakeTmp = path.join(tmp, 'faketmp');
  fs.mkdirSync(fakeTmp);
  const env = { ...process.env, WORK_OS_WORKER_DIR: worker, CLAUDE_SETTINGS_PATH: settings, WORK_OS_HOOK_DIR: path.join(tmp, 'markers'), TEMP: fakeTmp, TMP: fakeTmp, TMPDIR: fakeTmp, CLAUDE_CODE_USER_EMAIL: `${ACCT}@example.test` };
  delete env.WORK_OS_KEY; delete env.WORK_OS_URL; delete env.CLAUDE_CODE_ACCOUNT_UUID; delete env.CLAUDE_CODE_ENTRYPOINT;
  fs.mkdirSync(worker, { recursive: true });
  fs.writeFileSync(path.join(worker, 'config.json'), JSON.stringify({ baseUrl: B }));
  fs.writeFileSync(path.join(worker, 'state.json'), JSON.stringify({ folders: {} })); // the folders are known and none is this one: unfiled
  const inst = pathToFileURL(path.join(ROOT, 'worker', 'hooks-install.mjs')).href;
  const i = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(inst)}); m.install({ force: true });`], { env, encoding: 'utf8' });
  const cmd = JSON.parse(fs.readFileSync(settings, 'utf8')).hooks.SessionStart[0].hooks[0].command;
  const hookFile = /^node "(.+)" session-start$/.exec(cmd)?.[1];
  check('setup: the hook copy is installed', i.status === 0 && !!hookFile, i.stderr);
  // Runs one hook event of the installed copy (a guarded dynamic import inside the child: a missing module is a failed check, not a crash).
  const hook = (event, input) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      let hook; try { hook = await import(${JSON.stringify(pathToFileURL(hookFile).href)}); } catch (e) { process.stdout.write('IMPORTFAIL ' + e.message); process.exit(0); }
      hook.deps.deviceKey = () => ${JSON.stringify(pc.key)};
      process.stdout.write(await hook.main(${JSON.stringify(event)}, JSON.stringify(${JSON.stringify(input)})));
    `], { env, encoding: 'utf8', timeout: 30000 });
    return r.stdout || '';
  };
  const unfiled = path.join(tmp, 'scratch-unfiled');
  fs.mkdirSync(unfiled);
  const transcript = path.join(tmp, 't.jsonl');
  fs.writeFileSync(transcript, '{"type":"user","message":"hi"}\n');
  const startHook = (sid, source = 'clear', cwd = unfiled) => hook('session-start', { session_id: sid, transcript_path: transcript, cwd, hook_event_name: 'SessionStart', source });
  const hookRows = async cc => rawDb.collection('presence').find({ ccSession: cc }).toArray();
  const open = r => !r.endedAt;
  const oauthRows = async () => (await rawDb.collection('presence').find({}).toArray()).filter(r => /^k:oauth_/.test(String(r.key ?? '')) || String(r.keyId ?? '').startsWith('oauth_') || String(r._id).includes('oauth_'));
  const oauthCall = (name, args) => mcpH(oa, name, args);
  // The worker's PreToolUse hook sees the MCP call first; whatever input it rewrites (updatedInput) is what the tool gets.
  const pre = (sid, name, args, cwd = unfiled) => {
    const out = hook('pre-tool', { session_id: sid, cwd, tool_name: `mcp__work-os__${name}`, tool_input: args, permission_mode: 'default' });
    try { return JSON.parse(out)?.hookSpecificOutput?.updatedInput ?? null; } catch { return null; }
  };

  const call = async (url, cred, body = {}) => {
    const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', 'x-work-os-hook': '7', ...(cred ? { authorization: `Bearer ${cred}` } : {}) }, body: JSON.stringify(body) });
    const text = await r.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, text, json };
  };
  const ev = (tok, body) => call('/api/agent/event', tok, body);
  // The session token the installed hook kept for a session (worker/hook-lib.mjs keepToken: <hook folder>/sessions/<id>.json).
  const tokenOf = sid => { try { return JSON.parse(fs.readFileSync(path.join(path.dirname(hookFile), 'sessions', sid.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 80) + '.json'), 'utf8')).token ?? ''; } catch { return ''; } };
  // start_work as Claude Code does it: the PreToolUse hook rewrites the input (puts the session id in), the call goes over the OAuth client.
  const placeOn = async (sid, project, cwd = unfiled) => {
    const typed = { project, path: cwd, label: 'placed session' };
    const upd = pre(sid, 'start_work', typed, cwd);
    return oauthCall('start_work', upd ? { ...typed, ...upd } : typed);
  };
  const openRow = async (cc, pj) => (await hookRows(cc)).find(r => open(r) && (pj === undefined || r.projectId === pj));

  const Q = 'Replay Other';
  const qid = (await must(MCP, 'add_project', { name: Q, code: [{ remote: 'acme/replay-other' }] })).project.id;
  await must(MCP, 'save_state', { project: Q, ops: [{ op: 'add_next', text: 'Q line' }] }); // setup: check 9's state route

  // S: unfiled SessionStart, then placed on P by start_work.
  const S = randomUUID();
  const sOut = startHook(S);
  const sRows = await hookRows(S);
  check('setup: the unfiled SessionStart made one row for S', /not filed in Work OS/.test(sOut) && sRows.length === 1, `${sOut.slice(0, 100)} rows=${sRows.length}`);
  const sSid = sRows[0]?.session;
  let tokS = tokenOf(S);
  const placed = await placeOn(S, P);
  const recS = await rawDb.collection('agentIdentities').findOne({ _id: sSid });
  check('setup: start_work {project} placed S on P (the record, and an open row of P)', !placed.isError && recS?.projectId === pid && !!(await openRow(S, pid)) && /^wst_/.test(tokS), `${placed.text.slice(0, 160)} rec=${recS?.projectId} tok=${tokS.slice(0, 4)}`);
  const sendS = (body, extra = {}) => mcpH(MCP, 'send_message', { to: sSid, kind: 'fyi', body, ...extra });
  const ackAll = async (tok, d) => { if (d?.ids?.length) await ev(tok, { event: 'tool', ack: d.ids }); };

  // 7. A message to S by its id, no project given: reaches S's open row on P (the ended unfiled row is not a second answer).
  await safe('check 7', async () => {
    const m = await sendS('PLACED-SEVEN for S');
    const d = await ev(tokS, { event: 'prompt', deliver: true });
    check('7: send_message {to: S} with no project is accepted', !m.isError, m.text.slice(0, 200));
    check('7: and the hook hands it to S on its next prompt', /PLACED-SEVEN/.test(d.json?.deliver?.text ?? ''), d.text.slice(0, 200));
    await ackAll(tokS, d.json?.deliver);
  });

  // 2. (guard) A Stop with the nudge facts answers 200.
  await safe('check 2', async () => {
    const r = await ev(tokS, { event: 'stop', nudge: { asks: false, quiet: true } });
    check('2: a Stop event with nudge answers 200 (a session placed with no folder here)', r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
  });

  // 1. wait: 200 and the message wakes it.
  await safe('check 1', async () => {
    // setup: the sender is a session (an agent that names no session has chain 2 and never wakes a session: lib/data/messages.ts chain, deliver.ts wakeWorthy)
    const lead = await must(MCP, 'start_work', { project: P, label: 'lead' });
    await must(MCP, 'send_message', { to: sSid, project: P, kind: 'request', body: 'PLACED-ONE wake', session: lead.session });
    const w = await call('/api/agent/wait', tokS, {});
    check('1: wait answers 200 for a placed session with no folder here, and wakes with the message', w.status === 200 && w.json?.wake === true && /PLACED-ONE/.test(w.json?.text ?? ''), `${w.status} ${w.text.slice(0, 200)}`);
    await ev(tokS, { event: 'tool', ack: w.json?.ack ?? [] });
  });

  // 3. state
  await safe('check 3', async () => {
    const r = await call('/api/agent/state', tokS, {});
    check('3: state answers 200 with the copy of P', r.status === 200 && r.json?.project === pid && typeof r.json?.markdown === 'string', `${r.status} ${r.text.slice(0, 200)}`);
  });

  // 4. release
  await safe('check 4', async () => {
    const r = await call('/api/agent/release', tokS, { what: 'push' });
    check('4: release answers 200 for P', r.status === 200, `${r.status} ${r.text.slice(0, 200)}`);
  });

  // 5. A compact SessionStart of the placed session: its brief, elsewhere, not unfiled.
  await safe('check 5', async () => {
    const r = await call('/api/agent/start', pc.key, { folders: [], path: unfiled, ccSession: S, source: 'compact', machine: PC });
    check('5: a compact start answers a brief for P with elsewhere: true, not unfiled', r.status === 200 && r.json?.elsewhere === true && !r.json?.unfiled && !!r.json?.brief && /Delpat OS/.test(JSON.stringify(r.json.brief)), `${r.status} ${r.text.slice(0, 240)}`);
    if (r.json?.token) tokS = r.json.token;
  });

  // 6. renew keeps the record on P
  await safe('check 6', async () => {
    const r = await call('/api/agent/start', pc.key, { renew: true, ccSession: S });
    const rec = await rawDb.collection('agentIdentities').findOne({ _id: sSid });
    const st = await call('/api/agent/state', r.json?.token ?? '', {});
    check('6: a renew answers a token and the record stays on P (not unfiled)', r.status === 200 && !!r.json?.token && rec?.projectId === pid && st.status === 200 && st.json?.project === pid, `${r.status} ${r.text.slice(0, 120)} rec=${rec?.projectId} state=${st.status}`);
    if (r.json?.token) tokS = r.json.token;
  });

  // 8. (guard) A folder-backed session whose folder the worker no longer reports still gets delivery.
  await safe('check 8', async () => {
    const P8 = 'Replay Folder';
    const p8 = (await must(MCP, 'add_project', { name: P8, code: [{ remote: 'acme/replay-folder' }] })).project.id;
    await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:rpfold8`, deviceId: pc.id, folderId: 'rpfold8', name: 'C:/code/replay-folder', git: true, remote: 'acme/replay-folder', projectId: p8, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
    const C8 = randomUUID();
    const st = await call('/api/agent/start', pc.key, { folders: ['rpfold8'], path: 'C:/code/replay-folder', ccSession: C8, source: 'startup', machine: PC });
    const sid8 = st.json?.brief?.session;
    await must(MCP, 'send_message', { to: sid8, project: P8, kind: 'fyi', body: 'FOLDER-EIGHT for 8' });
    await rawDb.collection('workerFolders').updateOne({ _id: `${pc.id}:rpfold8` }, { $set: { missing: true } });
    const d = await ev(st.json?.token ?? '', { event: 'prompt', deliver: true });
    check('8: a folder-backed session whose folder is now missing still gets delivery', st.status === 200 && /FOLDER-EIGHT/.test(d.json?.deliver?.text ?? ''), `${st.status} ${d.status} ${d.text.slice(0, 200)}`);
  });

  // 9. A session already on P, and working, calls start_work {project: Q}: it moves to Q (a session of its own, so the checks above cannot change it).
  await safe('check 9', async () => {
    const N = randomUUID();
    startHook(N, 'startup'); // a new session, not a /clear of S (which stays in the claude process and keeps S's record)
    const nSid = (await hookRows(N))[0]?.session;
    const nTok = tokenOf(N);
    const pl = await placeOn(N, P);
    check('9: setup: a session is placed on P', !pl.isError && (await rawDb.collection('agentIdentities').findOne({ _id: nSid }))?.projectId === pid && /^wst_/.test(nTok), `${pl.text.slice(0, 160)} sid=${nSid} tok=${nTok.slice(0, 4)}`);
    await ev(nTok, { event: 'prompt' }); // it is working now: its P row is busy
    const r = await placeOn(N, Q);
    const rec = await rawDb.collection('agentIdentities').findOne({ _id: nSid });
    const m = await mcpH(MCP, 'send_message', { to: nSid, kind: 'fyi', body: 'PLACED-NINE for N' });
    const dm = await rawDb.collection('messages').findOne({ _id: m.json?.id });
    const pRow = await rawDb.collection('presence').findOne({ session: nSid, projectId: pid });
    const st = await call('/api/agent/state', nTok, {});
    check('9: start_work {project: Q} by a placed session answers', !r.isError, r.text.slice(0, 200));
    check('9: the record moved to Q and the P row ended (one open row of the session, on Q)', rec?.projectId === qid && !!pRow?.endedAt && !!(await openRow(N, qid)) && (await hookRows(N)).filter(open).length === 1, `rec=${rec?.projectId} pEnded=${!!pRow?.endedAt} open=${(await hookRows(N)).filter(open).length}`);
    check('9: send_message {to: session} with no project reaches it on Q', !m.isError && dm?.projectId === qid, `${m.text.slice(0, 160)} ${JSON.stringify(dm?.projectId)}`);
    check('9: the state route answers for Q', st.status === 200 && st.json?.project === qid, `${st.status} ${st.text.slice(0, 160)}`);
  });

  // 10. A session whose person can no longer read its project (review fixes 5 and 6).
  await safe('check 10', async () => {
    const TESS = await makeUser({ email: 'tess-replay@example.test', name: 'Tess Replay', orgId: ME.orgId, role: 'member' });
    const L = 'Replay Lost';
    const lid = (await must(MCP, 'add_project', { name: L, code: [{ remote: 'acme/replay-lost' }] })).project.id;
    const T = randomUUID();
    startHook(T, 'startup'); // 'startup', not 'clear': a /clear stays in the claude process and keeps the session record
    const tSid = (await hookRows(T))[0]?.session;
    const tTok = tokenOf(T);
    const pl = await placeOn(T, L);
    check('10: setup: a second session is placed on the project', !pl.isError && (await rawDb.collection('agentIdentities').findOne({ _id: tSid }))?.projectId === lid && /^wst_/.test(tTok), `${pl.text.slice(0, 160)} sid=${tSid} tok=${tTok.slice(0, 4)} rec=${JSON.stringify(await rawDb.collection('agentIdentities').findOne({ _id: tSid }))?.slice(0, 200)}`);
    // The message goes first, while its person still reads the project; then the access is removed.
    await must(MCP, 'send_message', { to: tSid, project: L, kind: 'fyi', body: 'LOST-TEN for T' });
    await rawDb.collection('projects').updateOne({ _id: lid }, { $set: { ownerId: TESS.userId, visibility: 'members', sharedWith: [] } });
    const stt = await call('/api/agent/state', tTok, {});
    const rel = await call('/api/agent/release', tTok, { what: 'push' });
    const wt = await call('/api/agent/wait', tTok, {});
    for (const [n, r] of [['state', stt], ['release', rel], ['wait', wt]]) check(`10: ${n} answers 404 with "can no longer read"`, r.status === 404 && /can no longer read/.test(r.text), `${r.status} ${r.text.slice(0, 160)}`);
    const d = await ev(tTok, { event: 'prompt', deliver: true });
    check('10: the next prompt event is recorded (200) and delivers nothing', d.status === 200 && !d.json?.deliver, `${d.status} ${d.text.slice(0, 200)}`);
  });

  // 11. The hook's start of an existing session in its folder does not move a session that start_work placed elsewhere (Option A).
  await safe('check 11', async () => {
    for (const f of ['rpf11', 'rpf11b']) await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:${f}`, deviceId: pc.id, folderId: f, name: `C:/code/${f}`, git: false, projectId: qid, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
    const C11 = randomUUID();
    const st = await call('/api/agent/start', pc.key, { folders: ['rpf11'], path: 'C:/code/rpf11', ccSession: C11, source: 'startup', machine: PC });
    const sid11 = st.json?.brief?.session;
    check('11: setup: a new session in the folder linked to Q starts on Q', st.status === 200 && (await rawDb.collection('agentIdentities').findOne({ _id: sid11 }))?.projectId === qid, `${st.status} ${st.text.slice(0, 160)}`);
    const pl = await oauthCall('start_work', { project: P, path: 'C:/code/rpf11', label: 'placed 11', session: C11 });
    check('11: setup: start_work {project: P} placed it on P', !pl.isError && (await rawDb.collection('agentIdentities').findOne({ _id: sid11 }))?.projectId === pid, pl.text.slice(0, 200));
    for (const source of ['compact', 'clear']) {
      const r = await call('/api/agent/start', pc.key, { folders: ['rpf11'], path: 'C:/code/rpf11', ccSession: C11, source, machine: PC });
      const rec = await rawDb.collection('agentIdentities').findOne({ _id: sid11 });
      const rows = (await hookRows(C11)).filter(open);
      check(`11: a ${source} start in the folder linked to Q leaves the session on P (a brief for P, record on P, one open row, on P)`, r.status === 200 && r.json?.elsewhere === true && rec?.projectId === pid && rows.length === 1 && rows[0].projectId === pid, `${r.status} ${r.text.slice(0, 160)} rec=${rec?.projectId} rows=${JSON.stringify(rows.map(x => x.projectId))}`);
    }
    const other = await call('/api/agent/start', pc.key, { folders: ['rpf11b'], path: 'C:/code/rpf11-other', ccSession: C11, source: 'resume', machine: PC });
    check('11: the same session in another folder (linked to Q) takes the folder\'s project', other.status === 200 && (await rawDb.collection('agentIdentities').findOne({ _id: sid11 }))?.projectId === qid && !other.json?.elsewhere, `${other.status} ${other.text.slice(0, 160)}`);
    const fresh = await call('/api/agent/start', pc.key, { folders: ['rpf11'], path: 'C:/code/rpf11', ccSession: randomUUID(), source: 'startup', machine: PC });
    check('11: a new session in the folder takes Q', fresh.status === 200 && (await rawDb.collection('agentIdentities').findOne({ _id: fresh.json?.brief?.session }))?.projectId === qid, `${fresh.status} ${fresh.text.slice(0, 160)}`);
  });

  // 12. A model-typed session id never moves or closes another session.
  await safe('check 12', async () => {
    const Bc = randomUUID();
    const bs = await call('/api/agent/start', pc.key, { folders: [], path: unfiled, ccSession: Bc, source: 'startup', machine: PC });
    const bSid = (await rawDb.collection('agentIdentities').findOne({ ccSessions: Bc }))?._id;
    const plB = await oauthCall('start_work', { project: P, path: unfiled, label: 'B', session: Bc });
    const snap = async () => JSON.stringify([(await rawDb.collection('agentIdentities').findOne({ _id: bSid }))?.projectId, (await rawDb.collection('presence').find({ session: bSid }).sort({ _id: 1 }).toArray()).map(x => [x._id, !!x.endedAt])]);
    check('12: setup: B is on P with an open row', bs.status === 200 && !plB.isError && (await rawDb.collection('agentIdentities').findOne({ _id: bSid }))?.projectId === pid && !!(await openRow(Bc, pid)), plB.text.slice(0, 200));
    const before = await snap();
    const viaOauth = await oauthCall('start_work', { project: Q, path: unfiled, label: 'A typed B', session: bSid });
    check('12: over OAuth, A typing B\'s record id and start_work {project: Q}: B stays on P and its rows are as they were', !viaOauth.isError && (await snap()) === before, `${viaOauth.text.slice(0, 160)} ${before} -> ${await snap()}`);
    const viaKey = await mcpH(MCP, 'start_work', { project: Q, label: 'A typed B', session: bSid });
    check('12: over a static key too: B stays on P and its rows stay open', !viaKey.isError && (await rawDb.collection('agentIdentities').findOne({ _id: bSid }))?.projectId === pid && !!(await openRow(Bc, pid)), `${viaKey.text.slice(0, 160)} rec=${(await rawDb.collection('agentIdentities').findOne({ _id: bSid }))?.projectId}`);
    check('12: over a static key B has no open row on Q (the typed record id is no id: the call gets its key row) and its rows are as they were', !(await rawDb.collection('presence').findOne({ session: bSid, projectId: qid, endedAt: { $exists: false } })) && (await snap()) === before, await snap());
    const own = await oauthCall('start_work', { project: Q, path: unfiled, label: 'B itself', session: Bc });
    check('12: control: B\'s own call (its Claude Code id) moves it to Q', !own.isError && (await rawDb.collection('agentIdentities').findOne({ _id: bSid }))?.projectId === qid, own.text.slice(0, 200));
  });

  // 13. An unlinked row never stores a typed computer name, not even a real device's.
  await safe('check 13', async () => {
    const r = await oauthCall('start_work', { project: P, path: unfiled, machine: PC, label: 'unlinked 13' });
    const sid = r.json?.session;
    const row = sid ? await rawDb.collection('presence').findOne({ session: sid, unlinked: true }) : null;
    check('13: a no-id start_work typing a real device name makes an unlinked row with no computer', !r.isError && !!row && !row.machine && !row.machineName, `${r.text.slice(0, 120)} ${JSON.stringify([row?.machine, row?.machineName])}`);
  });

  // 14. start_work {link, path} by a placed session moves it (the path link used to leave it and promise "moves at its next start").
  await safe('check 14', async () => {
    const Cc = randomUUID();
    startHook(Cc, 'startup');
    const cSid = (await hookRows(Cc))[0]?.session;
    await placeOn(Cc, P);
    const r = await oauthCall('start_work', { project: Q, link: true, path: path.join(tmp, 'link14'), label: 'link 14', session: Cc });
    const rec = await rawDb.collection('agentIdentities').findOne({ _id: cSid });
    check('14: start_work {link, path} by a placed session moves it to Q, one open row, and does not promise a later move', !r.isError && rec?.projectId === qid && (await hookRows(Cc)).filter(open).length === 1 && !!(await openRow(Cc, qid)) && !/moves at its next start/.test(r.text), `${r.text.slice(0, 200)} rec=${rec?.projectId}`);
  });

  // 15. No folder key anywhere (an old record: neither the record nor a row kept one): a hook start cannot say it is the same folder, so it enters: the folder's project wins.
  await safe('check 15', async () => {
    const C15 = randomUUID();
    const st = await call('/api/agent/start', pc.key, { folders: ['rpf11'], path: 'C:/code/rpf11', ccSession: C15, source: 'startup', machine: PC });
    const sid15 = st.json?.brief?.session;
    await oauthCall('start_work', { project: P, path: 'C:/code/rpf11', label: 'placed 15', session: C15 });
    const keeps = await call('/api/agent/start', pc.key, { folders: ['rpf11'], path: 'C:/code/rpf11', ccSession: C15, source: 'compact', machine: PC });
    check('15: control: the record keeps the folder key, so a compaction in the same folder leaves the session on P', keeps.status === 200 && (await rawDb.collection('agentIdentities').findOne({ _id: sid15 }))?.projectId === pid && !!(await rawDb.collection('agentIdentities').findOne({ _id: sid15 }))?.folderKey, `${keeps.status} ${keeps.text.slice(0, 120)}`);
    await rawDb.collection('agentIdentities').updateOne({ _id: sid15 }, { $unset: { folderKey: '' } });
    await rawDb.collection('presence').updateMany({ session: sid15 }, { $unset: { folderKey: '' } });
    const r = await call('/api/agent/start', pc.key, { folders: ['rpf11'], path: 'C:/code/rpf11', ccSession: C15, source: 'compact', machine: PC });
    check('15: with no folder key on the record or any row, the start enters the folder: the folder\'s project (Q) wins', r.status === 200 && (await rawDb.collection('agentIdentities').findOne({ _id: sid15 }))?.projectId === qid && !r.json?.elsewhere, `${r.status} ${r.text.slice(0, 160)}`);
  });

  // 16. A session that started in an unfiled folder U (no project: noProjectStart) and was placed on P by start_work keeps P when U is linked to Q later and a compaction starts there:
  // the folder key of that start is on its record (it did not enter U's new project; Option A).
  await safe('check 16', async () => {
    await rawDb.collection('workerFolders').insertOne({ _id: `${pc.id}:rpf16`, deviceId: pc.id, folderId: 'rpf16', name: 'C:/code/rpf16', git: false, projectId: null, linkedAt: null, seenAt: new Date(), missing: false, orgId: ME.orgId, ownerId: ME.userId });
    const C16 = randomUUID();
    const st = await call('/api/agent/start', pc.key, { folders: ['rpf16'], path: 'C:/code/rpf16', ccSession: C16, source: 'startup', machine: PC });
    const sid16 = st.json?.session;
    check('16: setup: a start in the unfiled folder U is unfiled, and its record keeps the folder key', st.status === 200 && st.json?.unfiled === true && !!sid16 && !!(await rawDb.collection('agentIdentities').findOne({ _id: sid16 }))?.folderKey, `${st.status} ${st.text.slice(0, 160)}`);
    const pl = await oauthCall('start_work', { project: P, path: 'C:/code/rpf16', label: 'placed 16', session: C16 });
    check('16: setup: start_work placed it on P', !pl.isError && (await rawDb.collection('agentIdentities').findOne({ _id: sid16 }))?.projectId === pid, pl.text.slice(0, 160));
    await rawDb.collection('workerFolders').updateOne({ _id: `${pc.id}:rpf16` }, { $set: { projectId: qid, linkedAt: new Date() } });
    const r = await call('/api/agent/start', pc.key, { folders: ['rpf16'], path: 'C:/code/rpf16', ccSession: C16, source: 'compact', machine: PC });
    const rows = (await hookRows(C16)).filter(open);
    check('16: a compaction in U, now linked to Q, leaves the session on P (a brief for P, record on P, one open row, on P)', r.status === 200 && r.json?.elsewhere === true && (await rawDb.collection('agentIdentities').findOne({ _id: sid16 }))?.projectId === pid && rows.length === 1 && rows[0].projectId === pid, `${r.status} ${r.text.slice(0, 160)} rows=${JSON.stringify(rows.map(x => x.projectId))}`);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
await finish();
