// Where a session's machine, model and account come from (Groundwork S5, the "facts" question). Pure, no imports, so a unit test can load it; factsOf in
// lib/session/start-args.ts loads the inputs and calls it. Field by field: the session's record (its device); else the hook's header facts; else the call's own
// arguments, only when the hook made the call (`hook`); else the facts on the session's own presence row. A value a model typed (a call with no hook header) is never read.

export type FactFields = { machine?: string; model?: string; account?: string };
export type ChosenFacts = { machine: string; model?: string; account?: string };

const one = (v: string | undefined | null): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

export function chooseFacts(src: {
  /** The session record's device id. */
  recordDevice?: string;
  /** The hook's fact headers, already checked (lib/fact-headers.ts). Present only on a call that carried the hook header. */
  header?: { host?: string; model?: string; account?: string };
  /** The call's own machine, model and account arguments. */
  typed?: FactFields;
  /** The request carried the hook header: the call is the hook's, so its arguments are the hook's. */
  hook: boolean;
  /** The facts on the session's own presence row. */
  row?: FactFields | null;
}): ChosenFacts {
  const t = src.hook ? src.typed : undefined;
  const machine = one(src.recordDevice) ?? one(src.header?.host) ?? one(t?.machine) ?? one(src.row?.machine) ?? '';
  const model = one(src.header?.model) ?? one(t?.model) ?? one(src.row?.model);
  const account = one(src.header?.account) ?? one(t?.account) ?? one(src.row?.account);
  return { machine, ...(model ? { model } : {}), ...(account ? { account } : {}) };
}
