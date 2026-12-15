// One computer, several names: the pure rules (Groundwork S4 and S6, the "facts" question). No imports at all, so that node can run this file as it is
// (scripts/backfill-device-names.mjs and the unit tests import it with its .ts extension). lib/data/machine-names.ts and code-locations.ts re-export it.

export type NamedDevice = { _id: string; name: string; ownerId?: string; hosts?: string[] };

/** What a hostname the hook reports must look like to be kept as a device's alias, and how many aliases a device keeps (app/api/agent/start/route.ts, scripts/backfill-device-names.mjs). */
export const HOST_OK = /^[a-z0-9._-]{1,40}$/;
export const MAX_HOSTS = 10;

/** A computer's name as the hook sends it, for comparing: lowercase, anything but a-z 0-9 . _ - becomes a dash, at most 40. */
export function cleanMachine(input: string | null | undefined): string {
  return (input ?? '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
}

/** The key under which a State keeps a computer's Where entry (lib/data/states.ts setWhere). */
export const machineKey = (m: string): string => m.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40) || 'machine';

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

/** Folder path for comparison: forward slashes, no trailing slash, lowercase (Windows paths are case-insensitive). */
export function normalizePath(input: string | null | undefined): string | null {
  const s = (input ?? '').trim().replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/+$/, '');
  if (!s) return null;
  // Windows paths (D:/…, or WSL/Git Bash forms /mnt/d/…, /d/…) are case-insensitive.
  const windows = /^[a-z]:/i.test(s) || (input ?? '').includes('\\') || /^\/mnt\/[a-z](\/|$)/i.test(s) || /^\/[a-z](\/|$)/i.test(s);
  return windows ? s.toLowerCase() : s;
}

/** What makes two code locations the same one (cleanCodeLocations drops the second; the backfill folds on it too). */
export function codeLocationKey(loc: { remote?: string; path?: string; subdir?: string; branch?: string; host?: string; machine?: string; by?: string }): string {
  return JSON.stringify([loc.remote, loc.path && normalizePath(loc.path), loc.subdir, loc.branch, loc.host, loc.machine, loc.by]);
}
