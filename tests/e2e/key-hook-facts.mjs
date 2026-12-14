// Groundwork S5 (R3, case typed-names): a machine, model or account a model typed is ignored; the hook's own facts are stored. Seed profile: none.
//   replay: a start_work with no hook header and no session record that types machine "Victus", account "om-max" and model "Opus 4.8" stores none of them
//           (the row has no machine name, no account, no model); a heavy slot asked for by a typed machine, with no hook header, is refused.
//   hook facts win: with the hook header, the header facts (host, model, account) are stored over what the call's arguments say.
//   guard (an old hook copy, protocol 5, no fact headers): the same typed arguments sent with the hook header are stored, and a slot by a typed machine works.
//   An account that looks like a key, sent as a header fact, is not stored.
import { MCP, ME, check, finish, mkDevice, mkKey, rawDb } from './lib.mjs';
import { mcpH, must } from './flow-lib.mjs';

const rowOf = () => rawDb.collection('presence').findOne({}, { sort: { lastSeen: -1 } }); // the row the call just wrote
const sk = 'sk-' + 'a'.repeat(40);
try {
  await must(MCP, 'add_project', { name: 'Facts Alpha' });
  const pc = await mkDevice('facts-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'Victus-Knight', hosts: ['victus'] } });
  const typed = { project: 'Facts Alpha', machine: 'Victus', account: 'om-max', model: 'Opus 4.8' };

  // replay: no hook header
  const kA = await mkKey({ agent: 'claude-code', name: 'facts-typed' });
  const a = await mcpH(kA, 'start_work', typed);
  check('a typed start_work answers', !a.isError, a.text.slice(0, 200));
  const ra = await rowOf();
  check('typed account is not stored', ra && ra.account === undefined, String(ra?.account));
  check('typed model is not stored', ra && ra.model === undefined, String(ra?.model));
  check('typed machine is not stored (no machine name, no machine)', ra && ra.machineName === undefined && !ra.machine, `${ra?.machineName} / ${ra?.machine}`);
  const sa = await mcpH(kA, 'slot', { machine: 'Victus-Knight', action: 'acquire', kind: 'heavy' });
  check('a slot by a typed machine with no hook header is refused', sa.isError === true && /No computer is known for this session/.test(sa.text), sa.text.slice(0, 200));

  // hook facts: header facts over arguments
  const kC = await mkKey({ agent: 'claude-code', name: 'facts-headers' });
  const hdr = { 'x-work-os-hook': '6', 'x-work-os-host': 'victus', 'x-work-os-model': encodeURIComponent('Opus 4.8'), 'x-work-os-account': 'om' };
  const c = await mcpH(kC, 'start_work', { project: 'Facts Alpha', machine: 'Other', account: 'om-max', model: 'Opus 4.7' }, hdr);
  check('a hook start with fact headers answers', !c.isError, c.text.slice(0, 200));
  const rc = await rowOf();
  check('the header account is stored over the argument', rc?.account === 'om', String(rc?.account));
  check('the header model is stored over the argument', rc?.model === 'Opus 4.8', String(rc?.model));
  check('the header host names the device', rc?.machineName === 'Victus-Knight', String(rc?.machineName));

  // guard: an old hook copy (header protocol, no fact headers) is stored as before
  const kB = await mkKey({ agent: 'claude-code', name: 'facts-oldhook' });
  const old = { 'x-work-os-hook': '5' };
  const b = await mcpH(kB, 'start_work', typed, old);
  check('an old hook copy start answers', !b.isError, b.text.slice(0, 200));
  const rb = await rowOf();
  check('with the hook header the typed account is stored', rb?.account === 'om-max', String(rb?.account));
  check('with the hook header the typed model is stored', rb?.model === 'Opus 4.8', String(rb?.model));
  check('with the hook header the typed machine finds the device', rb?.machineName === 'Victus-Knight', String(rb?.machineName));
  const sb = await mcpH(kB, 'slot', { machine: 'Victus-Knight', action: 'acquire', kind: 'heavy' }, old);
  check('a slot by a typed machine with the hook header is taken', sb.json?.acquired === true && sb.json?.machine === pc.id, sb.text.slice(0, 200));
  await mcpH(kB, 'slot', { machine: 'Victus-Knight', action: 'release', kind: 'heavy', lease: sb.json?.lease }, old);

  // a key-shaped account header is dropped
  const kD = await mkKey({ agent: 'claude-code', name: 'facts-keyshaped' });
  await mcpH(kD, 'start_work', { project: 'Facts Alpha' }, { 'x-work-os-hook': '6', 'x-work-os-account': sk });
  const rd = await rowOf();
  check('an account header that looks like a key is not stored', rd && rd.account === undefined, String(rd?.account));
  // R3 (the plan's case typed-names, as a hook session sees it): a session the hook started (account om, the model from its header, the device's machine),
  // then a call with no hook header that types other values for the same session: the row keeps what the hook stored.
  const kE = await mkKey({ agent: 'claude-code', name: 'facts-r3' });
  const sidE = 'e3c9d1a2-5b7f-4c1e-9a10-0f2d3c4b5a69';
  await mcpH(kE, 'start_work', { project: 'Facts Alpha', session: sidE }, { 'x-work-os-hook': '7', 'x-work-os-host': 'victus', 'x-work-os-model': encodeURIComponent('Opus 4.8'), 'x-work-os-account': 'om' });
  const typedAgain = await mcpH(kE, 'start_work', { project: 'Facts Alpha', session: sidE, machine: 'Victus', account: 'om-max', model: 'Opus 4.7' });
  check('R3: the hook-less typed start_work of a hook session answers', !typedAgain.isError, typedAgain.text.slice(0, 200));
  const rows = await rawDb.collection('presence').find({ $or: [{ ccSession: sidE }, { session: { $exists: true } }] }).sort({ lastSeen: -1 }).toArray();
  const re = rows.find(r => r.ccSession === sidE) ?? rows[0];
  check('R3: the row keeps account om', re?.account === 'om', String(re?.account));
  check('R3: the row keeps the device machine name', re?.machineName === 'Victus-Knight', String(re?.machineName));
  check('R3: the row keeps the header model', re?.model === 'Opus 4.8', String(re?.model));

  // Item 1: a key-path hook session in a folder no project owns. The start answer carries ccIds (so the pre-tool hook injects Claude Code's own id), and the model's
  // later link call, which has that id and no machine, files the folder on the session's own computer; a call with no record and no machine says no computer is known.
  const kF = await mkKey({ agent: 'claude-code', name: 'facts-unfiled' });
  const sidF = 'a1b2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
  const uf = await mcpH(kF, 'start_work', { path: 'C:/facts/unfiled', session: sidF }, { 'x-work-os-hook': '7', 'x-work-os-host': 'victus' });
  check('an unfiled hook start answers unmatched with ccIds', uf.json?.unmatched === true && uf.json?.ccIds === true, uf.text.slice(0, 200));
  const lk = await mcpH(kF, 'start_work', { project: 'Facts Alpha', path: 'C:/facts/unfiled', link: true, session: sidF });
  check('the model\'s link call with the injected id and no machine files the folder', !lk.isError && lk.json?.filed?.how?.startsWith('path'), lk.text.slice(0, 200));
  const nm = await mcpH(kF, 'start_work', { project: 'Facts Alpha', path: 'C:/facts/nowhere', link: true });
  check('a link with no record and no machine says no computer is known', nm.isError === true && /No computer is known/.test(nm.text), nm.text.slice(0, 200));

  // Item 2: a row with no hook fact (typed values stored before S5) is not read back: a slot by that session finds no computer.
  const sidG = 'old-typed-row-1';
  await rawDb.collection('presence').insertOne({ _id: 'old-typed-row-1', userId: ME.userId, orgId: ME.orgId, ownerId: ME.userId, key: sidG, session: sidG, machine: pc.id, account: 'om-max', model: 'Opus 4.7', projectId: null, ai: 'x', agent: 'claude-code', label: '', lastSeen: new Date(), createdAt: new Date() });
  const og = await mcpH(kF, 'slot', { action: 'acquire', kind: 'heavy', session: sidG });
  check('a row with no hook fact gives no computer', og.isError === true && /No computer is known/.test(og.text), og.text.slice(0, 200));
  await rawDb.collection('presence').updateOne({ _id: 'old-typed-row-1' }, { $set: { hook: 7 } });
  const og2 = await mcpH(kF, 'slot', { action: 'acquire', kind: 'heavy', session: sidG });
  check('the same row written by a hook gives its computer', og2.json?.acquired === true && og2.json?.machine === pc.id, og2.text.slice(0, 200));
  await mcpH(kF, 'slot', { action: 'release', kind: 'heavy', session: sidG, lease: og2.json?.lease });

  // Item 3: a subagent whose parent has no record takes the computer from the parent's presence row.
  const sidH = 'parent-no-record-1';
  await rawDb.collection('presence').insertOne({ _id: 'parent-no-record-1', userId: ME.userId, orgId: ME.orgId, ownerId: ME.userId, key: sidH, session: sidH, machine: pc.id, machineName: 'Victus-Knight', hook: 6, projectId: null, ai: 'x', agent: 'claude-code', label: '', lastSeen: new Date(), createdAt: new Date() });
  const sp = await mcpH(kF, 'slot', { action: 'acquire', kind: 'heavy', parent: sidH });
  check('a slot with a parent that has only a presence row takes the parent\'s computer', sp.json?.acquired === true && sp.json?.machine === pc.id, sp.text.slice(0, 200));
  await mcpH(kF, 'slot', { action: 'release', kind: 'heavy', parent: sidH, lease: sp.json?.lease });
} catch (e) {
  check('key-hook-facts ran to the end', false, String(e?.stack || e));
}
await finish();
