import 'server-only';
import { scoped, type Scope } from '../scope';
import { cleanMachine } from './code-locations';

// One computer, several names (Groundwork S4, the "facts" question). A device has its Work OS name (shown everywhere) and `hosts`: the hostnames the hook
// reported on it (lowercase, at most 10, the newest last). A caller that names a computer by an old hostname gets the device when the name is the
// device's own name or id, or a host that exactly one of the person's computers has. Two of the person's computers with the same host: ambiguous, the
// caller must name the device.

export type NamedDevice = { _id: string; name: string; ownerId?: string; hosts?: string[] };

/** The device a reported name means: its id or its name first (any case); else a host that exactly one of the person's devices has. `ambiguous`: two of theirs have it. */
export function pickDevice<D extends NamedDevice>(devices: D[], reported: string, userId: string): { device?: D; ambiguous?: true } {
  const name = reported.trim().slice(0, 40);
  if (!name) return {};
  const lower = name.toLowerCase();
  const clean = cleanMachine(name); // "Victus Knight" and "victus-knight" are one name
  const byName = devices.find(d => d._id === name || d.name.toLowerCase() === lower || (clean && cleanMachine(d.name) === clean));
  if (byName) return { device: byName };
  const byHost = devices.filter(d => d.ownerId === userId && d.hosts?.includes(lower));
  if (byHost.length === 1) return { device: byHost[0] };
  return byHost.length > 1 ? { ambiguous: true } : {};
}

/** The person's live devices, with what pickDevice reads. */
export async function liveDevices(s: Scope): Promise<NamedDevice[]> {
  return (await scoped(s)).devices.find({ revokedAt: null }, { projection: { name: 1, ownerId: 1, hosts: 1 } }).toArray();
}

/** Every cleaned name one computer goes by (what a quiet folder or a code location may have been written with): the name given, its device's name and its hosts. Just the name given when no single device matches. */
export async function machineNames(s: Scope, machine: string | null | undefined): Promise<string[]> {
  const m = cleanMachine(machine);
  if (!m) return [];
  const { device } = pickDevice(await liveDevices(s), m, s.userId);
  if (!device) return [m];
  return [...new Set([m, cleanMachine(device._id), cleanMachine(device.name), ...(device.hosts ?? []).map(cleanMachine)].filter(Boolean))];
}
