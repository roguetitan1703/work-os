// Flow live (plan docs/plans/production-per-project.md, Part 1): each project says whether its production is live. The server half:
// the brief's `live`, the release and prompt answers that carry the project's id, the not-live answer, the app's Live / Not live
// sheet with its owner rule and stale check, `remotesFromCode`, the migration and its rollback. The hook half is Part 2.
// Seed profile: none.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { B, DBNAME, EMAIL, ME, MCP, PW, check, finish, launch, login, makeUser, mkDevice, mkKey, rawDb } from './lib.mjs';
import { mcpH, must } from './flow-lib.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const call = async (url, cred, body = {}, { headers = {}, raw, method = 'POST' } = {}) => {
  const r = await fetch(B + url, { method, redirect: 'manual', headers: { 'content-type': 'application/json', ...(cred ? { authorization: `Bearer ${cred}` } : {}), ...headers }, body: method === 'GET' ? undefined : (raw ?? JSON.stringify(body)) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json, headers: r.headers };
};
const folder = (dev, who, fid, remote, projectId) => ({ _id: `${dev.id}:${fid}`, deviceId: dev.id, folderId: fid, name: `C:/code/${fid}`, git: true, remote, projectId, linkedAt: new Date(), seenAt: new Date(), missing: false, orgId: who.orgId, ownerId: who.userId });
async function deviceOf(who, name) {
  const dev = await mkDevice(name);
  await rawDb.collection('devices').updateOne({ _id: dev.id }, { $set: { ownerId: who.userId, orgId: who.orgId, name } });
  return dev;
}
const HOOK = { 'X-Work-OS-Hook': '1' };

// Server actions, called the way the browser does (the build's manifest gives the export its id).
const MANIFEST = JSON.parse(fs.readFileSync(path.join(ROOT, '.next/server/server-reference-manifest.json'), 'utf8')).node;
function actionOf(name) {
  for (const [id, e] of Object.entries(MANIFEST)) {
    const ws = e.exportedName ? [e] : Object.values(e.workers);
    if (!ws.some(w => w.exportedName === name && /(^|\/)app\/actions\.ts$/.test(w.filename))) continue;
    const page = Object.keys(e.workers).find(x => !x.includes('[')) ?? Object.keys(e.workers)[0];
    return { id, url: '/' + page.replace(/^app\//, '').replace(/\/page$/, '').split('/').filter(x => !/^\(.*\)$/.test(x)).join('/') };
  }
  return null;
}
async function signIn(email, password = PW) {
  const r = await fetch(B + '/api/auth/sign-in/email', { method: 'POST', headers: { origin: B, 'content-type': 'application/json' }, body: JSON.stringify({ email, password }), redirect: 'manual' });
  return r.headers.getSetCookie().map(c => c.split(';')[0]).filter(c => !/=$/.test(c)).concat('wos.sessions.filter=11').join('; ');
}
async function act(cookie, name, ...args) {
  const a = actionOf(name);
  if (!a) return { ok: false, text: `${name} not in the build` };
  const r = await fetch(B + a.url, { method: 'POST', redirect: 'manual', headers: { cookie, origin: B, 'next-action': a.id, 'content-type': 'text/plain;charset=UTF-8', accept: 'text/x-component' }, body: JSON.stringify(args) });
  const text = await r.text();
  return { ok: /"ok":true/.test(text), text };
}

const proj = id => rawDb.collection('projects').findOne({ _id: id });
const prodOf = async id => { const p = await proj(id); return { live: p.live, production: p.production, productionAt: p.productionAt }; };
const codeOf = p => (p.code ?? []).map(l => String(l.remote ?? '').toLowerCase()).filter(Boolean);
const seen = async id => { const p = await proj(id); return { seenAt: p.productionAt ? new Date(p.productionAt).toISOString() : null, seenCode: codeOf(p) }; };
const lists = p => ({ remotes: p.production?.remotes ?? [], branches: p.production?.branches ?? [], targets: p.production?.targets ?? [] });
const five = x => JSON.stringify({ remotes: x?.remotes, branches: x?.branches, targets: x?.targets });
/** Sets production through the action with the lists given, or Not live. */
const save = async (cookie, id, input) => act(cookie, 'setProductionAction', id, { ...input, ...(await seen(id)) });

try {
  const T = await makeUser({ email: 'tess-live@example.test', name: 'Tess', orgId: ME.orgId, role: 'member' }); // before the first call: member names are cached
  const kOm = await mkKey({ agent: 'claude-code', name: 'Live Om Code' });
  const mk = async (name, remote) => (await must(kOm, 'add_project', { name, visibility: 'org', ...(remote ? { code: [{ remote }] } : {}) })).project.id;
  const pc = await deviceOf(ME, 'live-pc');
  const startOn = async (fid, remote, projectId) => {
    await rawDb.collection('workerFolders').insertOne(folder(pc, ME, fid, remote, projectId));
    const r = await call('/api/agent/start', pc.key, { folders: [fid], remote: remote ? `https://github.com/${remote}.git` : undefined, branch: 'main', path: `C:/code/${fid}`, label: `Live ${fid}`, ccSession: randomUUID(), source: 'startup' });
    return { ...r, brief: r.json?.brief, token: r.json?.token };
  };
  const prompt = token => call('/api/agent/event', token, { event: 'prompt' });
  const rel = (token, body = { what: 'push', name: 'main' }) => call('/api/agent/release', token, body);
  const cookie = await signIn(EMAIL);
  const tcookie = await signIn('tess-live@example.test');

  // ---- a) an unmarked project is guarded and says unset ----
  const ONE = await mk('Live One', 'acme/live-one');
  const s1 = await startOn('lfold1', 'acme/live-one', ONE);
  const brief1 = s1.brief;
  const rel1 = await rel(s1.token);
  check('a: the brief carries today\'s production for an unmarked project', JSON.stringify(brief1?.production) === JSON.stringify({ remotes: ['acme/live-one'], branches: ['main', 'master'], targets: [] }), JSON.stringify(brief1?.production) + s1.status + s1.text.slice(0, 200));
  check('a: an unmarked project says unset and the release answer carries its id', brief1?.live === 'unset' && rel1.json?.projectId === brief1?.project?.id && rel1.json?.project === 'Live One' && rel1.json?.allowed === false, JSON.stringify([brief1?.live, rel1.json]));

  // ---- b) a project marked not live answers so, for its own project ----
  const OFF = await mk('Off One', 'acme/off-one');
  const sOff = await startOn('lfold2', 'acme/off-one', OFF);
  await rawDb.collection('projects').updateOne({ _id: OFF }, { $set: { production: { remotes: ['acme/off-one'], branches: ['main', 'master'], targets: [], off: true } } });
  const rOff = await rel(sOff.token);
  check('b: the release route says not live and names the project by id', rOff.json?.live === false && rOff.json?.projectId === OFF && rOff.json?.project === 'Off One' && rOff.json?.allowed === false && !('open' in rOff.json), rOff.text);
  check('b: a not-live answer writes no feed row', (await rawDb.collection('activity').countDocuments({ type: 'production', projectId: OFF })) === 0);
  const ask = await mcpH(kOm, 'ask', { project: OFF, kind: 'approve', release: true, ask: 'Release Off One' });
  const N = ask.json?.need?.ref;
  const rOpen = await rel(sOff.token);
  check('b: with a release Need open, the not-live answer keeps open and owner', rOpen.json?.live === false && rOpen.json?.open === N && rOpen.json?.owner === 'E2E' && rOpen.json?.projectId === OFF && Object.keys(rOpen.json).sort().join() === 'allowed,live,open,owner,project,projectId', rOpen.text);
  await rawDb.collection('needs').updateOne({ orgId: ME.orgId, ref: N }, { $set: { status: 'answered', releaseUntil: new Date(Date.now() + 3_600_000), answer: { option: 'yes', by: ME.userId, via: 'app', at: new Date() } } });
  const rYes = await rel(sOff.token);
  check('b: with that Need answered, the grant comes first: allowed true with the project', rYes.json?.allowed === true && rYes.json?.projectId === OFF && rYes.json?.need === N, rYes.text);

  const OFF2 = await mk('Off Two', 'acme/off-two');
  const sOff2 = await startOn('lfold3', 'acme/off-two', OFF2);
  const browser = await launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await login(page, { phone: false, next: `/projects/${OFF2}?tab=info` });
  const row = page.locator('[data-part="production"]');
  await row.waitFor({ timeout: 20000 });
  await row.locator('[data-production-change]').click();
  const sheet = page.locator('[data-production-sheet]');
  await sheet.waitFor({ timeout: 10000 });
  await sheet.locator('[data-production-live]').click();
  await page.getByRole('option', { name: 'Not live' }).click();
  await sheet.locator('[data-production-save]').click();
  await sheet.waitFor({ state: 'detached', timeout: 15000 });
  const off2 = await proj(OFF2);
  check('b: Not live in the app stores live no, keeps the lists and writes no off', off2.live === 'no' && five(off2.production) === five({ remotes: ['acme/off-two'], branches: ['main', 'master'], targets: [] }) && !('off' in off2.production), JSON.stringify(off2.production));
  check('b: the row reads Not live and the line above says agents push without asking', (await row.locator('[data-production-summary]').innerText()) === 'Not live' && /Agents push and release here without asking/.test(await row.innerText()), await row.innerText());
  const b2 = await call('/api/agent/start', pc.key, { folders: ['lfold3'], remote: 'https://github.com/acme/off-two.git', branch: 'main', path: 'C:/code/lfold3', ccSession: randomUUID(), source: 'startup' });
  check('b: a new brief has production null and live no', b2.json?.brief?.production === null && b2.json?.brief?.live === 'no', JSON.stringify([b2.json?.brief?.production, b2.json?.brief?.live]));
  const ev2 = await prompt(sOff2.token);
  check('b: a prompt event answers production null with the project name and id', ev2.json?.production === null && ev2.json?.productionProject === 'Off Two' && ev2.json?.productionProjectId === OFF2, ev2.text);
  const rel2 = await rel(sOff2.token);
  check('b: its release call answers live false with that id', rel2.json?.live === false && rel2.json?.projectId === OFF2, rel2.text);
  await ctx.close();

  // ---- c5) agent tools store no production ----
  await mcpH(kOm, 'update_project', { project: 'Live One', live: 'no', production: { off: true }, description: 'live touched' });
  await mcpH(kOm, 'apply_changes', { ops: [{ op: 'update_project', project: 'Live One', live: 'no', production: { off: true, remotes: [], branches: [], targets: [] } }] });
  const one0 = await proj(ONE);
  check('c5: no tool stores live', !('live' in one0) && !one0.production && !one0.productionBy);

  // ---- c8a) the owner turns it off and on in the app ----
  const off = await save(cookie, ONE, { live: 'no' });
  const oneOff = await proj(ONE);
  const bOff = await mcpH(kOm, 'start_work', { project: 'Live One' }, HOOK);
  check('c8a: not live is stored as live no, without off', off.ok && oneOff.live === 'no' && !oneOff.production?.off && oneOff.productionVia === 'app' && oneOff.productionBy === ME.userId && !!oneOff.productionAt, off.text.slice(0, 300) + JSON.stringify(oneOff.production));
  check('c8a: the lists are kept and the brief has production null', five(oneOff.production) === five({ remotes: ['acme/live-one'], branches: ['main', 'master'], targets: [] }) && bOff.json?.production === null && bOff.json?.live === 'no', JSON.stringify(bOff.json?.production));
  const on = await save(cookie, ONE, { live: 'yes', remotes: ['acme/live-one'], branches: ['main', 'master'], targets: [] });
  const oneOn = await proj(ONE);
  const bOn = await mcpH(kOm, 'start_work', { project: 'Live One' }, HOOK);
  check('c8a: Live again stores live yes and the brief equals the lists', on.ok && oneOn.live === 'yes' && five(bOn.json?.production) === five(lists(oneOn)) && bOn.json?.live === 'yes', on.text.slice(0, 300) + JSON.stringify(bOn.json?.production));

  // ---- c10) a member cannot guard less ----
  const tp = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const tpage = await tp.newPage();
  await login(tpage, { phone: false, email: 'tess-live@example.test', next: `/projects/${ONE}?tab=info` });
  const trow = tpage.locator('[data-part="production"]');
  await trow.waitFor({ timeout: 20000 });
  await trow.locator('[data-production-change]').click();
  const tsheet = tpage.locator('[data-production-sheet]');
  await tsheet.waitFor({ timeout: 10000 });
  const tText = await tsheet.innerText();
  check('c10: Tess sees Only E2E can mark it not live, the lists read-only, and no Save', /Only E2E can mark it not live/.test(tText) && /Only E2E changes these/.test(tText) && (await tsheet.locator('[data-production-save]').count()) === 0 && (await tsheet.locator('textarea[readonly], textarea[disabled]').count()) === 3, tText);
  await tp.close();
  const m1 = await save(tcookie, ONE, { live: 'no' });
  check('c10: Tess cannot mark a live project not live', !m1.ok && /Only E2E can mark it not live\./.test(m1.text), m1.text.slice(0, 300));
  const m2 = await save(tcookie, ONE, { live: 'yes', ...lists(oneOn) });
  const oneAfter = await proj(ONE);
  check('c10: Tess cannot save on a live project, and nothing is stored', !m2.ok && /Only E2E changes production here\./.test(m2.text) && JSON.stringify(oneAfter.production) === JSON.stringify(oneOn.production) && oneAfter.live === 'yes', m2.text.slice(0, 300));
  const TA = await mk('Tess Unset A', 'acme/tess-a');
  const m3 = await save(tcookie, TA, { live: 'yes', remotes: ['acme/tess-a'], branches: ['main', 'master', 'release'], targets: [] });
  const ta = await proj(TA);
  check('c10: on an unset project Tess saves Live with every entry kept plus branch release', m3.ok && ta.live === 'yes' && ta.production.branches.includes('release') && ta.productionBy === T.userId && ta.productionVia === 'app', m3.text.slice(0, 300) + JSON.stringify(ta.production));
  const TB = await mk('Tess Unset B', 'acme/tess-b');
  const m4 = await save(tcookie, TB, { live: 'yes', remotes: ['acme/tess-b'], branches: ['master'], targets: [] });
  const tb = await proj(TB);
  check('c10: dropping main from an unset project is refused and nothing is stored', !m4.ok && /Only E2E can remove main from production\./.test(m4.text) && !('live' in tb) && !tb.production, m4.text.slice(0, 300));
  const TO = await mk('Tess Off', 'acme/tess-off');
  await rawDb.collection('projects').updateOne({ _id: TO }, { $set: { live: 'no', production: { remotes: ['acme/tess-off'], branches: ['main'], targets: [] }, productionAt: new Date(), productionVia: 'app', productionBy: ME.userId } });
  const m5 = await save(tcookie, TO, { live: 'yes', remotes: ['acme/tess-off'], branches: ['dev'], targets: [] });
  const to = await proj(TO);
  check('c10: on a not-live project Tess saves Live with any lists', m5.ok && to.live === 'yes' && JSON.stringify(to.production.branches) === '["dev"]', m5.text.slice(0, 300) + JSON.stringify(to.production));

  // ---- c11) an app save that keeps the code list follows the code ----
  const THREE = await mk('Live Three', 'acme/live-three');
  const s3 = await startOn('lfold4', 'acme/live-three', THREE);
  const c11 = await save(cookie, THREE, { live: 'yes', remotes: ['acme/live-three'], branches: ['main', 'master'], targets: [] });
  check('c11: an app save that equals the code list follows it', c11.ok && (await proj(THREE)).production?.remotesFromCode === true, c11.text.slice(0, 300));
  await mcpH(kOm, 'update_project', { project: THREE, code: [{ remote: 'acme/live-three' }, { remote: 'acme/live-three-api' }] });
  const three1 = await proj(THREE);
  const b3 = await mcpH(kOm, 'start_work', { project: THREE }, HOOK);
  check('c11: a code remote added later joins the brief and the stored list', b3.json?.production?.remotes?.includes('acme/live-three-api') && three1.production.remotes.includes('acme/live-three-api'), JSON.stringify([b3.json?.production, three1.production]));

  // ---- c17) a prompt answer follows a change made in the app ----
  const ev3 = await prompt(s3.token);
  const st3 = (await proj(THREE)).production;
  check('c17: the prompt answer carries production by id, list by list equal to the stored ones', ev3.json?.productionProjectId === THREE && ev3.json?.productionProject === 'Live Three' && five(ev3.json?.production) === five(st3), ev3.text);

  // ---- c15) an old tab is refused ----
  const before15 = JSON.stringify(await proj(THREE));
  const o1 = await act(cookie, 'setProductionAction', THREE, { remotes: ['acme/x'], branches: ['x'], targets: [] });
  const o2 = await act(cookie, 'setProductionAction', THREE, null);
  const o3 = await act(cookie, 'setProductionAction', THREE, { off: true, remotes: [], branches: [], targets: [] });
  check('c15: the old shape is refused', !o1.ok && !o2.ok && !o3.ok && JSON.stringify(await proj(THREE)) === before15, [o1, o2, o3].map(o => o.text.slice(0, 120)).join(' | '));

  // ---- c16) a stale sheet is refused ----
  const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p2 = await c2.newPage();
  await login(p2, { phone: false, next: `/projects/${THREE}?tab=info` });
  const row2 = p2.locator('[data-part="production"]');
  await row2.waitFor({ timeout: 20000 });
  await row2.locator('[data-production-change]').click();
  const sh2 = p2.locator('[data-production-sheet]');
  await sh2.waitFor({ timeout: 10000 });
  await rawDb.collection('projects').updateOne({ _id: THREE }, { $set: { productionAt: new Date(Date.now() + 60_000) } });
  const before16 = JSON.stringify(await prodOf(THREE));
  await sh2.locator('[data-production-save]').click();
  await p2.getByText('Production changed just now; open it again.').first().waitFor({ timeout: 15000 }).catch(() => {});
  const t16 = await p2.locator('body').innerText();
  check('c16: a stale sheet is refused (the time changed) and nothing is stored', /changed just now/.test(t16) && JSON.stringify(await prodOf(THREE)) === before16, t16.slice(0, 200));
  await p2.goto(`${B}/projects/${THREE}?tab=info`);
  await row2.waitFor({ timeout: 20000 });
  await row2.locator('[data-production-change]').click();
  await sh2.waitFor({ timeout: 10000 });
  await mcpH(kOm, 'update_project', { project: THREE, code: [{ remote: 'acme/live-three' }, { remote: 'acme/live-three-api' }, { remote: 'acme/live-three-web' }] });
  const before16b = JSON.stringify(await prodOf(THREE));
  await sh2.locator('[data-production-save]').click();
  await p2.waitForTimeout(1500);
  const t16b = await p2.locator('body').innerText();
  check('c16: a stale sheet is refused (a code remote was added meanwhile) and nothing is stored', /changed just now/.test(t16b) && JSON.stringify(await prodOf(THREE)) === before16b, t16b.slice(0, 200));
  // c16c: nothing stored (unset, no production), so only the seenCode comparison can catch a code remote added meanwhile
  const FOUR = await mk('Live Four', 'acme/live-four');
  await p2.goto(`${B}/projects/${FOUR}?tab=info`);
  await row2.waitFor({ timeout: 20000 });
  await row2.locator('[data-production-change]').click();
  await sh2.waitFor({ timeout: 10000 });
  await mcpH(kOm, 'update_project', { project: FOUR, code: [{ remote: 'acme/live-four' }, { remote: 'acme/live-four-api' }] });
  const four0 = await proj(FOUR);
  await sh2.locator('[data-production-save]').click();
  await p2.waitForTimeout(1500);
  const t16c = await p2.locator('body').innerText();
  const four1 = await proj(FOUR);
  check('c16: a stale sheet is refused (a code remote was added to a project with nothing stored) and nothing is stored', !four0.production && !('live' in four0) && /changed just now/.test(t16c) && !four1.production && !('live' in four1), t16c.slice(0, 200));
  await c2.close();
  // an agent dropping a code remote keeps the setting as it is (productionKeptOnCodeChange, now also with the flag)
  await rawDb.collection('projects').updateOne({ _id: THREE }, { $set: { productionAt: new Date() } });
  await mcpH(kOm, 'update_project', { project: THREE, code: [{ remote: 'acme/live-three-api' }] });
  const three2 = await proj(THREE);
  check('c11: an agent dropping a remote leaves the stored remotes as they were and drops the flag', three2.production.remotes.includes('acme/live-three') && !('remotesFromCode' in three2.production), JSON.stringify(three2.production));
  await browser.close();

  // ---- d) the migration keeps every guard; rollback and roll-forward keep the person's choices ----
  const MO = await makeUser({ email: 'mig-owner@example.test', name: 'Mig Owner', orgName: 'Mig Org' });
  const kMig = await mkKey({ agent: 'claude-code', userId: MO.userId, orgId: MO.orgId, name: 'mig code' });
  const mcookie = await signIn('mig-owner@example.test');
  const BEFORE = new Date(Date.now() - 3_600_000);
  const mm = async (name, remote, set, createdAt) => {
    const id = (await must(kMig, 'add_project', { name, visibility: 'org', ...(remote ? { code: [{ remote }] } : {}) })).project.id;
    await rawDb.collection('projects').updateOne({ _id: id }, { $set: { createdAt, ...set } });
    return id;
  };
  const old = new Date(BEFORE.getTime() - 86_400_000);
  const P1 = await mm('Mig One', 'acme/mig-one', {}, old);
  const P2 = await mm('Mig Two', 'acme/mig-two', { production: { remotes: ['acme/mig-two'], branches: ['release'], targets: ['ref1'] } }, old);
  const P3 = await mm('Mig Three', 'acme/mig-three', { production: { remotes: ['acme/mig-three'], branches: ['main'], targets: [], off: true } }, old);
  const P4 = await mm('Mig Four', null, {}, old);
  const P5 = await mm('Mig Five', 'acme/mig-five', {}, new Date(BEFORE.getTime() + 2 * 3_600_000));
  const ids = [P1, P2, P3, P4, P5];
  const briefs = async () => { const out = []; for (const id of ids) out.push(JSON.stringify((await mcpH(kMig, 'start_work', { project: id }, HOOK)).json?.production)); return out; };
  const before = await briefs();
  const run = (...flags) => spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', path.join(ROOT, 'scripts/migrate-production-live.mjs'), '--db', DBNAME, '--org', MO.orgId, ...flags], { encoding: 'utf8', env: process.env });
  const dry = run('--before', BEFORE.toISOString());
  check('d: the dry run prints "1 newer project left unset"', dry.status === 0 && /1 newer project left unset/.test(dry.stdout), dry.stdout + dry.stderr);
  const noBefore = run('--apply');
  check('d: --apply without --before exits non-zero and writes nothing', noBefore.status !== 0 && (await rawDb.collection('projects').countDocuments({ orgId: MO.orgId, live: { $exists: true } })) === 0, noBefore.stdout + noBefore.stderr);
  const ap = run('--apply', '--before', BEFORE.toISOString());
  const dry2 = run('--before', BEFORE.toISOString());
  const docs = async () => Promise.all(ids.map(proj));
  const d1 = await docs();
  check('d: --apply records every earlier project and a dry run then says 0 to record', ap.status === 0 && dry2.status === 0 && /0 project\(s\) to record/.test(dry2.stdout), ap.stdout + ap.stderr + dry2.stdout);
  check('d: live is yes, yes, no, yes and absent on the fifth; via migration on the first four', d1.map(d => d.live ?? '-').join() === 'yes,yes,no,yes,-' && d1.slice(0, 4).every(d => d.productionVia === 'migration') && !('productionVia' in d1[4]) && !('off' in (d1[2].production ?? {})), JSON.stringify(d1.map(d => [d.live, d.productionVia])));
  const after = await briefs();
  check('d: each brief production equals, byte for byte, the one before', after.join('|') === before.join('|'), JSON.stringify([before, after]));
  await mcpH(kMig, 'update_project', { project: P1, code: [{ remote: 'acme/mig-one' }, { remote: 'acme/mig-one-api' }] });
  check('d: a code remote added after the run still joins the guard', (await briefs())[0].includes('acme/mig-one-api'));
  const s8 = await save(mcookie, P2, { live: 'no' });
  const beforeRollback = await briefs();
  check('d: the owner sets the second project Not live in the app (its brief is null)', s8.ok && beforeRollback[1] === 'null', s8.text.slice(0, 200));
  const rb = run('--rollback');
  const d2 = await docs();
  const back = await briefs();
  check('d: --rollback unsets live, via, at and quote everywhere', rb.status === 0 && d2.every(d => !('live' in d) && !('productionVia' in d) && !('productionAt' in d) && !('productionQuote' in d)), rb.stdout + rb.stderr);
  check('d: after the rollback the first, fourth and fifth are as seeded, the second and third are off with their lists', !d2[0].production && !d2[3].production && !d2[4].production && d2[1].production.off === true && d2[2].production.off === true && JSON.stringify(d2[1].production.branches) === '["release"]' && d2[0].code.some(l => l.remote === 'acme/mig-one-api'), JSON.stringify(d2.map(d => d.production)));
  check('d: every brief production equals the one before the rollback', back.join('|') === beforeRollback.join('|'), JSON.stringify([beforeRollback, back]));
  const s10 = await save(mcookie, P4, { live: 'no' });
  const snap = async skip => JSON.stringify((await docs()).filter(d => d._id !== skip));
  const others = await snap(P4);
  const rb2 = run('--rollback');
  const d4 = await proj(P4);
  check('d: a second --rollback turns what the new code wrote in between into off, and changes no other document', s10.ok && rb2.status === 0 && d4.production?.off === true && !('live' in d4) && (await snap(P4)) === others, rb2.stdout + rb2.stderr + s10.text.slice(0, 200));
  const ap2 = run('--apply', '--before', new Date(BEFORE.getTime() + 4 * 3_600_000).toISOString());
  const d5 = await docs();
  const fwd = await briefs();
  check('d: the roll-forward gives each project its rolled-back state', ap2.status === 0 && d5.map(d => d.live).join() === 'yes,no,no,no,yes', ap2.stdout + ap2.stderr + JSON.stringify(d5.map(d => d.live)));
  check('d: and every brief production equals the one before the rollback, except the fourth, which is null', fwd.every((b, i) => (i === 3 ? b === 'null' : b === beforeRollback[i])), JSON.stringify([beforeRollback, fwd]));
} catch (e) {
  check('flow-live ran to the end', false, String(e?.stack ?? e));
}
await finish();
