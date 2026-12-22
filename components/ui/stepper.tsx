'use client';

import { Minus, Plus } from 'lucide-react';
import { IconButton } from '@/components/ui/icon-button';

const side = 'hover:bg-transparent dark:hover:bg-transparent disabled:opacity-40';

/** A number changed one step at a time, between `min` and `max`; no `value` (not known) shows a dash and changes nothing. `fewer` and `more` name the two buttons. */
export function Stepper({ value, min, max, disabled, onChange, fewer, more }: { value?: number; min: number; max: number; disabled?: boolean; onChange: (next: number) => void; fewer: string; more: string }) {
  return (
    <div className="inline-flex items-center rounded-lg border border-border bg-card shrink-0">
      <IconButton type="button" label={fewer} className={side} disabled={disabled || value === undefined || value <= min} onClick={() => onChange(value! - 1)}>
        <Minus aria-hidden />
      </IconButton>
      <span className="w-8 text-center text-body font-medium tabular-nums" aria-live="polite" data-cap-value>
        {value ?? '—'}
      </span>
      <IconButton type="button" label={more} className={side} disabled={disabled || value === undefined || value >= max} onClick={() => onChange(value! + 1)}>
        <Plus aria-hidden />
      </IconButton>
    </div>
  );
}
