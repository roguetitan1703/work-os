// Replay (22 Nov, production): /clear in a Claude Code session in a folder Work OS had not filed. The SessionStart hook ran (hook session id S);
// the agent then called start_work over the Work OS OAuth connector ("Claude Code (work-os)", loopback redirects) with no session id and typed
// machine "Victus", account "om-max". That made a shared row k:oauth_<client>_<user>:<project>; other sessions' no-id calls kept it Working and
// messages to it never reached S. The hook runs here as the installed copy (temp worker folder, device key), as in flow-h2.mjs.
// Checks: 1 one row for S with the hook's computer and account, no k:oauth_ row; 2 other no-id calls never touch S's row; 3 a message to S is
// delivered to S and a no-id message_status / set_doing from the OAuth client changes neither its unread messages nor its doing; 4 start_work
// {link, session: S} over the OAuth client places S. Seed profile: none.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto, { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { B, MCP, ME, check, finish, mkDevice, rawDb } from './lib.mjs';
import { must, mcpH, mkOAuth } from './flow-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wos-replay-nosid-'));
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

  // 1. The agent calls start_work over the OAuth client, no session id, typing machine and account.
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

  // 3. A message to S reaches S; a no-id message_status / set_doing from OAuth neither marks it read nor changes S's doing.
  await safe('check 3', async () => {
    const me = `${ME.userId}:${sSid}`;
    await must(MCP, 'send_message', { to: sSid, kind: 'fyi', body: 'REPLAY-ONE for S' });
    const out1 = hook('user-prompt', { session_id: S, transcript_path: transcript, cwd: unfiled, prompt: 'hello', hook_event_name: 'UserPromptSubmit' });
    check('3: a message sent to S is delivered to S by the hook', /REPLAY-ONE/.test(out1), out1.slice(0, 200) || 'nothing delivered');
    const m2 = await must(MCP, 'send_message', { to: sSid, kind: 'fyi', body: 'REPLAY-TWO for S' });
    const active = (await rawDb.collection('presence').find({ userId: ME.userId, ccSession: { $exists: true } }).toArray()).filter(open);
    check('3: setup: exactly one hook session is active', active.length === 1, String(active.length));
    const doingBefore = JSON.stringify((await hookRows(S)).find(open)?.doing ?? null);
    const st = await oauthCall('message_status', {});
    const seen = (await rawDb.collection('messages').findOne({ _id: m2.id }))?.seenBy ?? [];
    check('3: a no-id message_status over OAuth does not mark S\'s message read', !seen.includes(me) && !/REPLAY-TWO/.test(st.text), JSON.stringify([seen, st.text.slice(0, 200)]));
    const out2 = hook('user-prompt', { session_id: S, transcript_path: transcript, cwd: unfiled, prompt: 'again', hook_event_name: 'UserPromptSubmit' });
    check('3: and it is still deliverable to S', /REPLAY-TWO/.test(out2), out2.slice(0, 200) || 'nothing delivered');
    const d = await oauthCall('set_doing', { task: task.ref });
    const doingAfter = JSON.stringify((await hookRows(S)).find(open)?.doing ?? null);
    check('3: a no-id set_doing over OAuth does not change S\'s doing', doingAfter === doingBefore, `${doingBefore} -> ${doingAfter} (${d.text.slice(0, 120)})`);
  });

  // 2. A second session's no-id calls never refresh or show S's row as Working.
  await safe('check 2', async () => {
    hook('stop', { session_id: S, transcript_path: transcript, cwd: unfiled, hook_event_name: 'Stop', stop_hook_active: false });
    check('2: setup: S ended its turn', (await hookRows(S)).find(open)?.activity?.state === 'idle', JSON.stringify((await hookRows(S)).find(open)?.activity ?? null));
    startHook(randomUUID(), 'startup');
    await new Promise(r => setTimeout(r, 1500));
    const before = (await hookRows(S)).find(open);
    await new Promise(r => setTimeout(r, 1200));
    for (const [n, a] of [['start_work', { project: P, path: unfiled, label: 'other session' }], ['set_doing', { task: task.ref }], ['message_status', {}], ['list_sessions', {}]]) await oauthCall(n, a);
    const after = (await hookRows(S)).find(open);
    check('2: the other session\'s no-id calls leave S\'s row untouched (no refresh)', JSON.stringify(before) === JSON.stringify(after), JSON.stringify([before?.lastSeen, after?.lastSeen]));
    const roster = await must(MCP, 'list_sessions', {});
    const rowS = roster.sessions.find(x => x.session === sSid);
    check('2: S is not shown as Working', !!rowS && !/working/i.test(String(rowS.state ?? rowS.status ?? '')), JSON.stringify(rowS));
    const oa2 = (await oauthRows()).filter(open);
    check('2: the no-id calls made no shared k:oauth_ row that shows Working', oa2.length === 0, JSON.stringify(oa2.map(x => [x.key, x.lastSeen, x.state])));
  });

  // 4. start_work {link, session: S} over OAuth places S.
  await safe('check 4', async () => {
    const C = randomUUID();
    startHook(C, 'startup');
    const cRow = (await hookRows(C))[0];
    const typed = { project: P, link: true, path: unfiled, machine: 'Victus', account: 'om-max' };
    const upd = pre(C, 'start_work', { ...typed, session: C });
    const r = await oauthCall('start_work', { ...typed, ...(upd ?? {}), session: C });
    const rows = await hookRows(C);
    const row = rows.find(open);
    check('4: start_work {link, session: S} over OAuth answers', !r.isError, r.text.slice(0, 200));
    check('4: S is placed: one row, on the project, with the hook\'s computer and account', rows.filter(open).length === 1 && row?.projectId === pid && (row.machineName ?? row.machine) === PC && row.account === ACCT && row.session === cRow?.session, JSON.stringify(rows.map(x => [x.projectId, x.machineName ?? x.machine, x.account, x.session])));
    check('4: list_sessions shows C once', (await must(MCP, 'list_sessions', {})).sessions.filter(x => x.session === cRow?.session).length === 1);
  });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
await finish();
