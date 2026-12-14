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
} catch (e) {
  check('key-hook-facts ran to the end', false, String(e?.stack || e));
}
await finish();
