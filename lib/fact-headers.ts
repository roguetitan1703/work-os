// The hook's fact headers (Groundwork S4): host, model, account, account id. Pure (no imports) so a unit test can load it; lib/request-context.ts re-exports it.
// Each value is percent-encoded by the hook (worker/hook-lib.mjs hookFactHeaders), decoded here inside a try and checked; anything else is ignored.

const decoded = (v: string | null): string | undefined => {
  if (v == null) return undefined;
  try {
    return decodeURIComponent(v).trim();
  } catch {
    return undefined; // a bad percent sequence is no value, never an error
  }
};

/** `X-Work-OS-Host` (the hook's hostname, percent-encoded): letters, digits, dot, underscore, hyphen, 1 to 40, returned lowercased. Anything else is ignored. */
export function hostHeader(v: string | null): string | undefined {
  const s = decoded(v);
  return s && /^[A-Za-z0-9._-]{1,40}$/.test(s) ? s.toLowerCase() : undefined;
}

/** `X-Work-OS-Model` (percent-encoded): letters, digits, space and ._()-, 1 to 60. Anything else is ignored. */
export function modelHeader(v: string | null): string | undefined {
  const s = decoded(v);
  return s && /^[A-Za-z0-9 ._()-]{1,60}$/.test(s) ? s : undefined;
}

/**
 * Does this account text look like an email, a key or a token (sk-, wkr_, wos_, ghp_, xox prefix, an @, or 32 or more token characters)? The one test: the start route,
 * start_work, the presence row and accountHeader all use it, so a label of that shape is never stored.
 */
export const keyShaped = (account: string): boolean => /@|^\s*(sk-|wkr_|wos_|ghp_|xox)/i.test(account) || /[A-Za-z0-9_-]{32,}/.test(account);

/** `X-Work-OS-Account` (percent-encoded): the account label, one line with no @, 1 to 40 (the start route and setIdentity cut at 40), not key-shaped (keyShaped). Anything else is ignored. */
export function accountHeader(v: string | null): string | undefined {
  const s = decoded(v);
  return s && s.length <= 40 && !/[\r\n\u0000-\u001f]/.test(s) && !keyShaped(s) ? s : undefined;
}

/** `X-Work-OS-Account-Id`: the account's hash id, 16 lowercase hex. Anything else is ignored. */
export function accountIdHeader(v: string | null): string | undefined {
  const s = decoded(v);
  return s && /^[0-9a-f]{16}$/.test(s) ? s : undefined;
}

/** The hook's fact headers of a request, or undefined with none valid. Call it only when the hook header is set. */
export function factsHeaders(h: Headers): { host?: string; model?: string; account?: string; accountId?: string } | undefined {
  const f = { host: hostHeader(h.get('x-work-os-host')), model: modelHeader(h.get('x-work-os-model')), account: accountHeader(h.get('x-work-os-account')), accountId: accountIdHeader(h.get('x-work-os-account-id')) };
  const out = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined));
  return Object.keys(out).length ? out : undefined;
}

