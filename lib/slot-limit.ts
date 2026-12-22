/** Heavy slots a computer allows at once: the person's setting, else the default. Read only through lib/data/slots.ts. */
export const DEFAULT_SLOTS = 2;
export const MIN_SLOTS = 1;
export const MAX_SLOTS = 10;
export const validSlots = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= MIN_SLOTS && (n as number) <= MAX_SLOTS;
export const slotLimit = (own: number | undefined): number => Math.min(MAX_SLOTS, Math.max(MIN_SLOTS, own ?? DEFAULT_SLOTS));
