// The person's words, once, for the hook and the server (docs/plans/production-per-project.md 6.5.3). Pure: no imports but node:crypto.
// The hook hashes the quote a model passes to mark_live only when it is inside a prompt the person typed; the server takes that hash
// back when mark_live runs. Both sides must read the same words the same way, so there is one module.
import { createHash } from 'node:crypto';

const EDGE = /^[\s"'.,!?]+|[\s"'.,!?]+$/g;

/** NFKC, lowercase, curly quotes made straight, spaces collapsed, quotes and .,!? trimmed at the ends. */
export function normQuote(s) {
  return String(s ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/\s+/g, ' ')
    .replace(EDGE, '');
}

/** sha256 hex of the normalised quote. */
export function quoteHash(s) {
  return createHash('sha256').update(normQuote(s), 'utf8').digest('hex');
}

/** At least two words and at most 120 characters after normalising. */
export function quoteOk(s) {
  if (typeof s !== 'string') return false;
  const n = normQuote(s);
  return n.length <= 120 && n.split(' ').filter(Boolean).length >= 2;
}

const WORD = /[\p{L}\p{N}_]/u;

/** The normalised quote is inside the normalised text, on word boundaries ("live on main" is not in "live on maintenance"). */
export function quoteIn(quote, text) {
  const q = normQuote(quote);
  const t = normQuote(text);
  if (!q) return false;
  let from = 0;
  for (;;) {
    const i = t.indexOf(q, from);
    if (i < 0) return false;
    const before = i === 0 ? '' : t[i - 1];
    const after = t[i + q.length] ?? '';
    if (!(before && WORD.test(before)) && !(after && WORD.test(after))) return true;
    from = i + 1;
  }
}

/** The branch, exactly as given (NFKC and an end trim, case kept), is a whole word of the quote. */
export const branchOf = (b) => String(b ?? '').normalize('NFKC').replace(EDGE, '');

export function branchInQuote(branch, quote) {
  const b = branchOf(branch);
  if (!b) return false;
  return String(quote ?? '').normalize('NFKC').split(/\s+/).some((w) => w.replace(EDGE, '') === b);
}
