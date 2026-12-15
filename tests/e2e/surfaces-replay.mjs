// Groundwork S8, pages (docs/plans/groundwork.md section 7: R5a, case surfaces-disagree, and the project-header case the lead found on the
// S7 UI check). Every surface says state()'s word for a session (lib/session/state.ts): the Sessions list of a project page, the Claude
// page, Today's "Projects now" and its Claude card, and the Now line of the project header.
//   R5a  One session: its last wait poll 57 minutes ago (lastSeen), its last event idle 90 minutes ago, its process running. The roster says
//        idle (it carries the worker's evidence); Today's "Projects now" passed none and said off. A check at 20 minutes would pass on dev.
//   R5a-header  The header: a session that holds Now and is gone says "off · Now is free to take" in the project header while its Sessions row says "Off · last active
//        14 seconds ago". After S8 both say the same word. The row's last-active time comes from the computer's own list (the process
//        stopped 14 seconds ago), which is why the two disagreed.
//   Review (15 Dec): a session the computer lists with no hook row (a `claude -p` run) and a transcript written seconds ago reads Working on the
//        Claude page and counts in "N working"; on 1d5a0aa it read idle.
// Seed profile: none. Browser: 1280 wide.
import { randomUUID } from 'node:crypto';
import { B, ME, MCP, check, finish, launch, fillLogin, rawDb } from './lib.mjs';
import { must } from './flow-lib.mjs';

const ago = min => new Date(Date.now() - min * 60_000);
const hdr = s => ({ 'X-Work-OS-Session': s });

const devId = randomUUID();
await rawDb.collection('devices').insertOne({ _id: devId, name: 'Surf-PC', ownerId: ME.userId, orgId: ME.orgId, hash: randomUUID(), prefix: 'wkr_sf', createdAt: new Date(), lastSeenAt: new Date(), revokedAt: null });
const mkProject = async (name, remote) => {
  const pid = (await must(MCP, 'add_project', { name, code: [{ remote }] })).project.id;
  // A State with a Now: a fixture session writes it and its row is removed again.
  const fx = `fx-${remote.replace(/\W/g, '-')}`;
  await must(MCP, 'start_work', { project: name, session: fx }, hdr(fx));
  await must(MCP, 'save_state', { project: name, base_version: 0, session: fx, ops: [{ op: 'set_now', text: `${name} goal, long enough to read` }] });
  await rawDb.collection('presence').deleteMany({ session: fx });
  return { pid, proj: await rawDb.collection('projects').findOne({ _id: pid }) };
};
const P1 = await mkProject('Surf Idle', 'acme/surf-idle');
const P2 = await mkProject('Surf Header', 'acme/surf-header');

const items = [];
const mk = (P, sid, label, o) => {
  const cc = randomUUID();
  const row = {
    _id: `${ME.userId}:s:${sid}:${P.pid}`, projectId: P.pid, userId: ME.userId, key: sid, session: sid, label, labelSource: 'title', tool: 'desktop',
    machine: devId, machineName: 'Surf-PC', ai: 'Claude Code', agent: 'claude-code', model: 'Opus 4.7', account: 'om', branch: 'dev',
    lastSeen: o.lastSeen, createdAt: ago(60 * 24), forYouCursor: ago(0), named: [], writesSinceSave: 0, ccSession: cc, hook: 4,
    activity: o.activity, activeAt: o.activity.at,
    orgId: ME.orgId, ownerId: P.proj.visibility === 'org' ? ME.userId : P.proj.ownerId, visibility: P.proj.visibility, sharedWith: P.proj.sharedWith ?? [],
  };
  items.push({ sessionId: cc, folder: 'surf', title: label, lastActiveAt: o.listActive, subagentsActive: 0, startedByWorkOs: false, running: o.running });
  return row;
};
await rawDb.collection('presence').insertMany([
  // R5a: last wait poll 57 minutes ago, idle 90 minutes ago (under the 2 hours of Quiet), its process running.
  mk(P1, 'surf-idle', 'SF idle', { lastSeen: ago(57), activity: { state: 'idle', at: ago(90) }, running: true, listActive: ago(90) }),
  // R5a-header: holds Now; quiet for 3 hours; the computer lists its process as stopped 15 seconds ago.
  mk(P2, 'surf-holder', 'SF holder', { lastSeen: ago(180), activity: { state: 'idle', at: ago(180) }, running: false, listActive: ago(0.25) }),
]);
// Review: listed by the computer, no hook row, process running, transcript written 20 seconds ago.
const listedId = randomUUID();
items.push({ sessionId: listedId, folder: 'surf-p', title: 'SF listed', lastActiveAt: ago(0.33), subagentsActive: 0, startedByWorkOs: false, running: true });
await rawDb.collection('devices').updateOne({ _id: devId }, { $set: { claudeSessions: { at: new Date(), items } } });
await rawDb.collection('states').updateOne({ _id: P2.pid }, { $set: { 'now.hold': { key: `${ME.userId}:surf-holder`, label: 'SF holder', at: ago(200) } } });

const rid = (sid, P) => `${ME.userId}:s:${sid}:${P.pid}`;
const br = await launch();
try {
  const ctx = await br.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', e => errs.push(e.message));
  await p.goto(B + '/login?next=/today');
  await fillLogin(p); // every session shows: Everyone, Quiet and off
  await p.locator('button[type=submit]').click();
  await p.waitForURL(u => u.pathname === '/today', { timeout: 20000 });

  // ── R5a: one session, three surfaces.
  const idleId = rid('surf-idle', P1);
  await p.goto(B + `/projects/${P1.pid}`);
  await p.locator('[data-card="workers"]').first().waitFor();
  const sessionsWord = await p.locator(`[data-card="workers"] [data-worker="${idleId}"]`).first().getAttribute('data-state');
  await p.goto(B + '/claude');
  await p.waitForSelector('[data-section="sessions"]');
  const claudeWord = await p.locator(`[data-section="sessions"] [data-worker="${idleId}"]`).first().getAttribute('data-state');
  await p.goto(B + '/today');
  await p.locator('[data-section="claude-card"]:visible').first().waitFor();
  const cardRow = p.locator(`[data-section="claude-card"]:visible [data-worker="${idleId}"]`);
  const cardWord = (await cardRow.count()) ? await cardRow.first().getAttribute('data-state') : 'off';
  // Today's "Projects now" counts a session that is live and not quiet; a project it does not list has no such session.
  const projectRow = p.locator(`[data-project-row="${P1.pid}"]:visible`);
  const counted = (await projectRow.count()) > 0 && (await projectRow.locator('[data-project-sessions]').count()) > 0;
  const todayWord = counted ? sessionsWord : 'off';
  const words = [sessionsWord, claudeWord, cardWord, todayWord];
  check('R5a: the Sessions list says idle for it', sessionsWord === 'idle', String(sessionsWord));
  check('R5a: Sessions, Claude and Today say one word (Sessions, Claude, the Claude card, Projects now)', new Set(words).size === 1, JSON.stringify(words));
  check('R5a: Projects now counts the session ("1 session")', counted && /1 session/.test(await projectRow.locator('[data-project-sessions]').innerText()), String(counted));

  // ── R5a-header: the project header and the Sessions row of the Now holder.
  const holderId = rid('surf-holder', P2);
  await p.goto(B + `/projects/${P2.pid}`);
  await p.locator('[data-now-holder]').first().waitFor();
  const header = (await p.locator('[data-now-holder]').first().innerText()).replace(/\s*·\s*$/, '').trim();
  const row = p.locator(`[data-worker="${holderId}"]:visible`).first();
  const rowBadge = (await row.locator('[data-worker-state]:visible').first().innerText()).trim().toLowerCase();
  const rowText = await row.innerText();
  // "SF holder, off" (hold lapsed) or "held by SF holder (idle)" (in force): the word is after the comma, or in the parentheses.
  const headerWord = (/,\s*([a-z ]+)$/i.exec(header)?.[1] ?? /\(([a-z ]+)\)$/i.exec(header)?.[1] ?? '').trim().toLowerCase();
  check('R5a-header: setup: the header names the holder and its row says last active seconds ago', /SF holder/.test(header) && /last active \d+ seconds? ago/.test(rowText), `${header} | ${rowText.replace(/\s+/g, ' ').slice(0, 160)}`);
  check('R5a-header: the header says "Now is free to take" in its own span', (await p.locator('[data-now-free]').count()) === 1 && /Now is free to take/.test(await p.locator('[data-now-free]').first().innerText()), header);
  check('R5a-header: the Sessions row says off', rowBadge === 'off', rowBadge);
  check('R5a-header: the project header and the Sessions row say the same word', headerWord === rowBadge, `header "${header}" (word "${headerWord}") vs row "${rowBadge}"`);
  await p.goto(B + '/claude');
  await p.waitForSelector('[data-section="sessions"]');
  const claudeHolder = await p.locator(`[data-worker="${holderId}"]`).first().getAttribute('data-state');
  check('R5a-header: the Claude page says off for it too', claudeHolder === 'off', String(claudeHolder));
  // Review: a listed session with no hook row and a fresh transcript is Working, and counts in "N working".
  const listedWord = await p.locator(`[data-section="sessions"] [data-session-row="${devId}:${listedId}"]`).first().getAttribute('data-state');
  const label = await p.locator('[data-section="sessions"]').first().innerText();
  check('listed no-hook session with a fresh transcript reads Working on the Claude page', listedWord === 'working', String(listedWord));
  check('the Sessions count says "1 working"', /Sessions\s*·\s*1 working/.test(label.replace(/\s+/g, ' ')), label.replace(/\s+/g, ' ').slice(0, 80));
  check('no script errors', errs.length === 0, errs.join(' | '));
  await ctx.close();
} finally {
  await br.close();
}
await finish();
