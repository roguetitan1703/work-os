// Groundwork S4 (R3a, host alias). A computer has one Work OS name (its device) and the hostnames the hook reported for it (device.hosts, lowercase,
// at most 10). A slot asked for by the hostname and one asked for by a session of that computer are the same pool; with two of the person's computers
// sharing a hostname, a slot by that hostname is refused (the caller names the device). The start body's `machine` stays the hostname; its record keeps
// it lowercased. Seed profile: none.
import { randomUUID } from 'node:crypto';
import { B, MCP, ME, check, finish, mkDevice, mkKey, rawDb } from './lib.mjs';
import { mcpH } from './flow-lib.mjs';

// Groundwork S5: a typed machine counts only on a call that carries the hook header; these calls are an old hook copy's (protocol 5).
const OLD = { 'x-work-os-hook': '5' };
const post = async (url, cred, body, headers = {}) => {
  const r = await fetch(B + url, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/json', 'x-work-os-hook': '7', authorization: `Bearer ${cred}`, ...headers }, body: JSON.stringify(body) });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, text, json };
};

try {
  const pc = await mkDevice('alias-pc');
  await rawDb.collection('devices').updateOne({ _id: pc.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'Victus-Knight' } });
  const cc = randomUUID();
  // a hook start from the PC; its folder belongs to no project, so the session is on the roster with no project
  const st = await post('/api/agent/start', pc.key, { machine: 'VICTUS', ccSession: cc, source: 'startup', path: 'C:/alias/none' });
  check('hook start answers 200', st.status === 200, st.text.slice(0, 200));
  const dev = await rawDb.collection('devices').findOne({ _id: pc.id });
  check('the device keeps the host lowercased', Array.isArray(dev.hosts) && dev.hosts.includes('victus'), JSON.stringify(dev.hosts));
  await post('/api/agent/start', pc.key, { machine: 'VICTUS', ccSession: randomUUID(), source: 'startup', path: 'C:/alias/none' });
  check('the same host is not pushed twice', ((await rawDb.collection('devices').findOne({ _id: pc.id })).hosts ?? []).filter(h => h === 'victus').length === 1);

  // pool A: a slot by the hook session (its record's device); pool B: a slot by the old row's machine name VICTUS (a chat, no session)
  const codeKey = await mkKey({ agent: 'claude-code' });
  const a = await mcpH(codeKey, 'slot', { action: 'acquire', kind: 'heavy' }, { 'x-work-os-hook': '7', 'x-work-os-session': cc });
  const b = await mcpH(MCP, 'slot', { machine: 'VICTUS', action: 'acquire', kind: 'heavy' }, OLD);
  check('both slot calls acquired', a.json?.acquired === true && b.json?.acquired === true, a.text.slice(0, 200) + ' | ' + b.text.slice(0, 200));
  const poolA = a.json?.machine, poolB = b.json?.machine;
  check('a hook start with host VICTUS and an old row with machine VICTUS share one slot pool', poolA === poolB, `${poolA} vs ${poolB}`);
  check('that pool is the device', poolA === pc.id, String(poolA));
  await mcpH(MCP, 'slot', { machine: 'VICTUS', action: 'release', kind: 'heavy', lease: b.json?.lease }, OLD);
  await mcpH(codeKey, 'slot', { action: 'release', kind: 'heavy' }, { 'x-work-os-hook': '7', 'x-work-os-session': cc });

  // two of the person's computers with the host: a slot by the host is refused
  const pc2 = await mkDevice('alias-pc-2');
  await rawDb.collection('devices').updateOne({ _id: pc2.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'Other-PC', hosts: ['victus'] } });
  const amb = await mcpH(MCP, 'slot', { machine: 'VICTUS', action: 'acquire', kind: 'heavy' }, OLD);
  check('with two devices sharing the host, a slot by host is refused', amb.isError === true && amb.json?.acquired !== true, amb.text.slice(0, 200));
  const byName = await mcpH(MCP, 'slot', { machine: 'Other-PC', action: 'acquire', kind: 'heavy' }, OLD);
  check('a slot by the device name still works', byName.json?.acquired === true && byName.json?.machine === pc2.id, byName.text.slice(0, 200));
  await mcpH(MCP, 'slot', { machine: 'Other-PC', action: 'release', kind: 'heavy', lease: byName.json?.lease }, OLD);

  // a device named with a space is found by its cleaned name (machineNames cleans the name before pickDevice compares), and its hosts come with it
  const pc3 = await mkDevice('alias-pc-3');
  await rawDb.collection('devices').updateOne({ _id: pc3.id }, { $set: { ownerId: ME.userId, orgId: ME.orgId, name: 'Spaced Name', hosts: ['spacedhost'] } });
  const sp = await mcpH(MCP, 'slot', { machine: 'spaced-name', action: 'acquire', kind: 'heavy' }, OLD);
  check('a device named with a space is found by its cleaned name', sp.json?.acquired === true && sp.json?.machine === pc3.id, sp.text.slice(0, 200));
  await mcpH(MCP, 'slot', { machine: 'spaced-name', action: 'release', kind: 'heavy', lease: sp.json?.lease }, OLD);

  // a folder marked not Work OS under the device's id (a worker or an older call named the computer by its id) is quiet for a call by the host (machineNames includes the id)
  const qid = await mcpH(MCP, 'start_work', { path: 'C:/alias/quiet-by-id', machine: pc3.id, not_work_os: true }, OLD);
  const qhost = await mcpH(MCP, 'start_work', { path: 'C:/alias/quiet-by-id/sub', machine: 'spacedhost' }, OLD);
  check('a folder marked not Work OS under the device id is quiet for the host name', !qid.isError && qhost.json?.unmatched === true && qhost.json?.quiet === true, qhost.text.slice(0, 200));

  // at most 10 hosts per device, the newest kept
  for (let i = 0; i < 12; i++) await post('/api/agent/start', pc.key, { machine: `Host-${i}`, ccSession: randomUUID(), source: 'startup', path: 'C:/alias/none' });
  const hosts = (await rawDb.collection('devices').findOne({ _id: pc.id })).hosts ?? [];
  check('a device keeps at most 10 hosts, all lowercase, the newest last', hosts.length === 10 && hosts.at(-1) === 'host-11' && hosts.every(h => h === h.toLowerCase()), JSON.stringify(hosts));
} catch (e) {
  check('device-alias ran to the end', false, String(e?.stack || e));
}
await finish();
