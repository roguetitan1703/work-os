// Replay (22 Nov): a message is read only when its text was printed. A session S starts unfiled, is placed on project P by start_work, and
// its messages must reach it through the hooks: a start brief asked by a protocol-6 hook marks nothing and lists the unread ids.
// Invariant I (after every hook run): every message that has S's key in seenBy was framed ("[[work-os message <id> ") in some hook output.
// A the case (refile, then the prompt) · B a resume with 7 messages · D plainStart · C key path (legacy messages) · E an old hook (protocol 5)
// keeps marking · F the model's own start_work marks and shows. Setup copied from replay-no-sid.mjs. Seed profile: none.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { B, MCP, ME, check, finish, mkDevice, mkKey, rawDb } from './lib.mjs';
import { must, mcpH, mkOAuth } from './flow-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-replay-readprinted-'));
const safe = async (label, fn) => { try { await fn(); } catch (e) { check(`${label}: did not crash`, false, String(e?.stack || e).slice(0, 400)); } };
try {
  const PC = 'Real-PC', ACCT = 'realacct';
  const pc = await mkDevice('replay-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: PC } });
  const P = 'Delpat OS';
  const pid = (await must(MCP, 'add_project', { name: P, code: [{ remote: 'acme/delpat-os-replay' }] })).project.id;
  const task = await must(MCP, 'add_task', { title: 'Replay task', project: P });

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
  const startHook = (sid, source = 'clear') => hook('session-start', { session_id: sid, transcript_path: transcript, cwd: unfiled, hook_event_name: 'SessionStart', source });
  const hookRows = async cc => rawDb.collection('presence').find({ ccSession: cc }).toArray();
  const open = r => !r.endedAt;
  const oauthRows = async () => (await rawDb.collection('presence').find({}).toArray()).filter(r => /^k:oauth_/.test(String(r.key ?? '')) || String(r.keyId ?? '').startsWith('oauth_') || String(r._id).includes('oauth_'));
  const oauthCall = (name, args) => mcpH(oa, name, args);
  // The worker's PreToolUse hook sees the MCP call first; whatever input it rewrites (updatedInput) is what the tool gets.
  const pre = (sid, name, args) => {
    const out = hook('pre-tool', { session_id: sid, cwd: unfiled, tool_name: `mcp__work-os__${name}`, tool_input: args, permission_mode: 'default' });
    try { return JSON.parse(out)?.hookSpecificOutput?.updatedInput ?? null; } catch { return null; }
  };

  const S = randomUUID();
  const sOut = startHook(S);
  const sRows = await hookRows(S);
  check('setup: the unfiled SessionStart made one row for S', /not filed in Work OS/.test(sOut) && sRows.length === 1, `${sOut.slice(0, 100)} rows=${sRows.length}`);
  const sSid = sRows[0]?.session;

  await safe('check 1', async () => {
    const typed = { project: P, path: unfiled, machine: 'Victus', account: 'om-max', label: 'delpat-os orchestrator' };
    const upd = pre(S, 'start_work', typed);
    const r = await oauthCall('start_work', upd ? { ...typed, ...upd } : typed);
    const rows = await hookRows(S);
    const mine = (await rawDb.collection('presence').find({ userId: ME.userId }).toArray()).filter(open);
    const oa1 = await oauthRows();
    check('1: start_work with no session id over Claude Code OAuth answers', !r.isError, r.text.slice(0, 200));
    check('1: exactly one open row for that session (hook session S)', rows.filter(open).length === 1 && mine.length === 1, `S rows=${rows.filter(open).length} open rows of the person=${mine.length}: ${JSON.stringify(mine.map(x => [x.key, x.machineName ?? x.machine, x.account, x.projectId]))}`);
    check('1: no k:oauth_ row', oa1.length === 0, JSON.stringify(oa1.map(x => [x.key, x.machine, x.account])));
    const row = rows.find(open);
    check('1: the computer and account shown are the hook\'s, not the typed ones', !!row && row.projectId === pid && (row.machineName ?? row.machine) === PC && row.account === ACCT && row.machine !== 'Victus' && row.account !== 'om-max', JSON.stringify([row?.projectId, row?.machineName, row?.machine, row?.account]));
  });

  // Every hook output, in order; framed(id) counts the full frames of both frameInbox (the brief) and frameDeliveries.
  const outs = [];
  const me = `${ME.userId}:${sSid}`;
  const tracked = [];
  const run = (event, input) => { const o = hook(event, input); outs.push(o); return o; };
  const prompt = (text = 'next') => run('user-prompt', { session_id: S, transcript_path: transcript, cwd: unfiled, prompt: text, hook_event_name: 'UserPromptSubmit' });
  const framed = id => outs.join('\n').split(`[[work-os message ${id} `).length - 1;
  const seenOf = async id => (await rawDb.collection('messages').findOne({ _id: id }))?.seenBy ?? [];
  const send = async (body, to = sSid) => { const m = await must(MCP, 'send_message', { to, kind: 'fyi', body }); tracked.push(m.id); return m.id; };
  const invariant = async label => {
    const bad = [];
    for (const id of tracked) if ((await seenOf(id)).includes(me) && framed(id) < 1) bad.push(id);
    check(`I (${label}): every message S has read was printed`, bad.length === 0, `read, never printed: ${bad.join(', ')}`);
  };

  await safe('setup', async () => {
    const mine = (await hookRows(S)).find(open);
    check('setup: S is on P', mine?.projectId === pid, JSON.stringify([mine?.projectId, pid]));
  });

  // A. The case: a message sent to S, the next prompt refiles S (the unfiled marker) and must carry the text.
  await safe('check A', async () => {
    const a = await send('REPLAY-A for S');
    const outA = prompt('hello');
    check('A1: the message is in the prompt that filed S', /REPLAY-A/.test(outA), outA.slice(0, 200) || 'nothing printed');
    await invariant('A, after the first prompt');
    const outA2 = prompt('again');
    check('A2: acked after the print, and not framed again', (await seenOf(a)).includes(me) && framed(a) === 1 && !/REPLAY-A/.test(outA2), JSON.stringify([await seenOf(a), framed(a)]));
    await invariant('A, after the second prompt');
  });

  // B. A resume of the placed session with 7 long messages waiting: the brief lists ids and marks nothing; delivery prints each once.
  await safe('check B', async () => {
    const ids = [];
    for (let n = 1; n <= 7; n++) ids.push(await send(`REPLAY-B${n} ` + 'x'.repeat(1400)));
    const outB = run('session-start', { session_id: S, transcript_path: transcript, cwd: unfiled, hook_event_name: 'SessionStart', source: 'resume' });
    check('B1: a brief that lists all 7 ids and frames none', /Work OS brief for project Delpat OS/.test(outB) && ids.every(id => outB.includes(id) && framed(id) === 0), outB.slice(0, 300));
    const marked = [];
    for (const id of ids) if ((await seenOf(id)).includes(me)) marked.push(id);
    check('B2: the brief marked none of them read', marked.length === 0, marked.join(', '));
    await invariant('B, after the resume');
    for (let n = 0; n < 6; n++) { prompt(`b${n}`); await invariant(`B, prompt ${n + 1}`); }
    check('B3: each message printed exactly once', ids.every(id => framed(id) === 1), JSON.stringify(ids.map(framed)));
    const unread = [];
    for (const id of ids) if (!(await seenOf(id)).includes(me)) unread.push(id);
    if (unread.length) prompt('last');
    check('B4: all 7 read once the last prompt acked', (await Promise.all(ids.map(seenOf))).every(x => x.includes(me)), unread.join(', '));
    await invariant('B, last');
  });

  // D. plainStart: the token file is gone and the marker says the server cannot renew: the prompt falls back to a plain start.
  await safe('check D', async () => {
    const d = await send('REPLAY-D for S');
    fs.rmSync(path.join(path.dirname(hookFile), 'sessions', `${S}.json`), { force: true });
    const mf = path.join(tmp, 'markers', `${S}.json`);
    const mk = JSON.parse(fs.readFileSync(mf, 'utf8'));
    delete mk.renewFailAt; delete mk.renewedAt; delete mk.renewDead; mk.renewBad = true;
    fs.writeFileSync(mf, JSON.stringify(mk));
    const outD = prompt('after plain start');
    check('D1: the message is in that prompt', /REPLAY-D/.test(outD), outD.slice(0, 200) || 'nothing printed');
    await invariant('D');
  });

  // C. The key path: a second folder filed by path, six legacy messages (no seenBy), a SessionStart with WORK_OS_KEY and no worker answer.
  await safe('check C', async () => {
    const keyDir = path.join(tmp, 'scratch-key');
    fs.mkdirSync(keyDir);
    const key = await mkKey({ agent: 'claude-code' });
    await must(MCP, 'start_work', { project: P, link: true, path: keyDir, machine: os.hostname().slice(0, 40) }, { 'x-work-os-hook': '5' }); // Groundwork S5: a typed machine counts only with the hook header (an old key-path hook copy, protocol 5)
    const ids = [];
    for (let n = 1; n <= 6; n++) {
      const id = randomUUID(); ids.push(id);
      await rawDb.collection('messages').insertOne({ _id: id, orgId: ME.orgId, ownerId: ME.userId, visibility: 'org', sharedWith: [], projectId: pid, from: { userId: ME.userId, word: 'person' }, kind: 'fyi', body: `REPLAY-C${n} legacy`, refs: {}, thread: id, status: 'unread', at: new Date(), createdAt: new Date() });
    }
    const C2 = randomUUID();
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      const hook = await import(${JSON.stringify(pathToFileURL(hookFile).href)});
      hook.deps.deviceKey = () => ${JSON.stringify(pc.key)};
      process.stdout.write(await hook.main('session-start', JSON.stringify(${JSON.stringify({ session_id: C2, transcript_path: transcript, cwd: keyDir, hook_event_name: 'SessionStart', source: 'startup' })})));
    `], { env: { ...env, WORK_OS_KEY: key, WORK_OS_URL: B }, encoding: 'utf8', timeout: 30000 });
    const outC = r.stdout || '';
    outs.push(outC);
    check('C1: a brief that lists the 6 ids with message_status and frames none', /Work OS brief/.test(outC) && /message_status/.test(outC) && ids.every(id => outC.includes(id) && !outC.includes(`[[work-os message ${id} `)), (outC || r.stderr).slice(0, 300));
    const docs = await rawDb.collection('messages').find({ _id: { $in: ids } }).toArray();
    check('C2: all 6 are still unread', docs.every(d => d.status === 'unread' && !(d.seenBy ?? []).length), JSON.stringify(docs.map(d => [d.status, d.seenBy])));
  });

  // E. An old hook (protocol 5) keeps today's marking.
  await safe('check E', async () => {
    const e = await send('REPLAY-E for S');
    const tokFile = path.join(path.dirname(hookFile), 'sessions', `${S}.json`);
    const token = fs.existsSync(tokFile) ? JSON.parse(fs.readFileSync(tokFile, 'utf8')).token : '';
    const r = await fetch(B + '/api/agent/start', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-work-os-hook': '5' }, body: JSON.stringify({ folders: [], path: unfiled, ccSession: S }) });
    check('E1: a protocol-5 start marks the message read (as before)', (await seenOf(e)).includes(me), `status ${r.status} token=${!!token} ${JSON.stringify(await seenOf(e))}`);
  });

  // F. The model's own start_work shows what it marks.
  await safe('check F', async () => {
    const f = await send('REPLAY-F for S');
    const r = await oauthCall('start_work', { project: P, session: S }); // the hook puts the Claude Code session id in, not the record id (lib/session/resolve.ts)
    check('F1: the answer has the text and the message is read', /REPLAY-F/.test(r.text) && (await seenOf(f)).includes(me), r.text.slice(0, 200));
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
await finish();
