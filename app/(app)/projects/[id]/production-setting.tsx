'use client';

import { useEffect, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { setProductionAction } from '@/app/actions';
import { ResponsiveSheet } from '@/components/responsive-sheet';
import { Select } from '@/components/ui/select';
import { productionForm, productionLines, type ProductionView } from '@/lib/production-view';

const iconBtn = 'h-11 md:h-8 px-3 rounded-full inline-flex items-center justify-center gap-1 text-meta font-medium text-muted-foreground active:bg-muted/60 hover:bg-muted/40 shrink-0 disabled:opacity-50';
const btn = 'h-11 md:h-9 px-4 rounded-full text-sm font-semibold shrink-0 disabled:opacity-50 inline-flex items-center justify-center gap-1.5';
const area =
  'w-full min-w-0 rounded-xl md:rounded-md border border-input bg-background dark:bg-input/30 px-3 py-2 text-base md:text-sm text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 font-mono read-only:opacity-60';
const lines = (xs: string[]) => xs.join('\n');
const split = (s: string) => s.split(/[\n,]/).map(x => x.trim()).filter(Boolean);

/**
 * Production: whether this project is live, and what the Work OS hook treats as its production (H8, docs/flows/agent-system.md
 * section 10). On a live project, or one not set yet, an agent needs the owner's yes (a release Need) to push, tag or release there, or
 * to run a production command; on a project marked not live it does not. One row like the repository rows, one Change button, the same
 * sheet as the other settings. Set here only, never by an agent; only the owner marks it not live or narrows it. Every line comes from
 * lib/production-view.ts (productionLines, productionForm).
 */
export function ProductionSetting({ projectId, initial }: { projectId: string; initial: ProductionView }) {
  const [view, setView] = useState<ProductionView>(initial);
  const [open, setOpen] = useState(false);
  useEffect(() => setView(initial), [initial]); // a refresh after a stale sheet brings the current view
  const router = useRouter();
  const l = productionLines(view);

  return (
    <div className="space-y-1.5" data-part="production">
      <h3 className="text-meta md:text-xs font-semibold text-foreground px-1 md:px-0">Production</h3>
      <p className="text-meta md:text-xs text-muted-foreground px-1 md:px-0">{l.rule}</p>
      <div className="rounded-2xl md:rounded-lg border border-border/70 md:border-border bg-card overflow-hidden">
        <div className="flex items-center gap-2 pl-4 md:pl-3 pr-1 py-1.5 min-h-14 md:min-h-11" data-production-row>
          <ShieldCheck className="w-4 h-4 md:w-3.5 md:h-3.5 text-muted-foreground shrink-0" />
          <div className="flex-1 min-w-0">
            <div className="text-body md:text-sm break-words" data-production-summary>{l.summary}</div>
            <div className="text-meta md:text-xs text-muted-foreground truncate">{l.detail}</div>
          </div>
          <button type="button" className={iconBtn} onClick={() => setOpen(true)} data-production-change>
            Change
          </button>
        </div>
      </div>
      {open && <ProductionSheet projectId={projectId} view={view} onSaved={v => { setView(v); setOpen(false); }} onStale={() => { setOpen(false); router.refresh(); }} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ProductionSheet({ projectId, view, onSaved, onStale, onClose }: { projectId: string; view: ProductionView; onSaved: (v: ProductionView) => void; onStale: () => void; onClose: () => void }) {
  const form = productionForm(view);
  const l = productionLines(view);
  const owner = view.owner || 'the owner';
  const [choice, setChoice] = useState<'yes' | 'no'>(form.choice);
  const [branches, setBranches] = useState(lines(view.branches));
  const [remotes, setRemotes] = useState(lines(view.remotes));
  const [targets, setTargets] = useState(lines(view.targets));
  const [pending, start] = useTransition();

  const save = () =>
    start(async () => {
      const seen = { seenAt: view.at, seenCode: view.code };
      const r = await setProductionAction(projectId, choice === 'no' ? { live: 'no', ...seen } : { live: 'yes', branches: split(branches), remotes: split(remotes), targets: split(targets), ...seen });
      if (!r.ok) {
        toast.error(r.error);
        if (/changed just now/.test(r.error)) onStale();
        return;
      }
      toast(choice === 'no' ? 'Production marked not live' : 'Production saved');
      onSaved(r.data);
    });

  return (
    <ResponsiveSheet title="Production" onClose={onClose}>
      <div className="space-y-3 pb-2" data-production-sheet>
        <p className="text-meta md:text-xs text-muted-foreground">{l.sheet}</p>
        <label className="block space-y-1">
          <span className="text-meta md:text-xs font-semibold text-foreground">This project's production is</span>
          <Select className="h-11 md:h-9 w-full rounded-xl md:rounded-md px-3 text-base md:text-sm" value={choice} onChange={e => setChoice(e.target.value === 'no' ? 'no' : 'yes')} disabled={pending || !form.saveAllowed} aria-label="Live or not live" data-production-live>
            <option value="yes">Live</option>
            <option value="no" disabled={!form.offAllowed}>Not live</option>
          </Select>
          {!form.offAllowed && <p className="text-meta md:text-xs text-muted-foreground">Only {owner} can mark it not live.</p>}
        </label>
        {choice === 'yes' && (
          <div className="space-y-3">
            <label className="block space-y-1">
              <span className="text-meta md:text-xs font-semibold text-foreground">Branches (one per line)</span>
              <textarea className={area} rows={2} value={branches} onChange={e => setBranches(e.target.value)} readOnly={form.listsLocked} placeholder="main" aria-label="Branches" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
            <label className="block space-y-1">
              <span className="text-meta md:text-xs font-semibold text-foreground">Repositories (owner/repo, one per line)</span>
              <textarea className={area} rows={2} value={remotes} onChange={e => setRemotes(e.target.value)} readOnly={form.listsLocked} placeholder="owner/repo" aria-label="Repositories" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
            <label className="block space-y-1">
              <span className="text-meta md:text-xs font-semibold text-foreground">Command targets (Supabase project refs, one per line)</span>
              <textarea className={area} rows={2} value={targets} onChange={e => setTargets(e.target.value)} readOnly={form.listsLocked} placeholder="None" aria-label="Command targets" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </label>
            {form.listsLocked && <p className="text-meta md:text-xs text-muted-foreground">Only {owner} changes these.</p>}
          </div>
        )}
        {view.via === 'chat' && view.quote && <p className="text-meta md:text-xs text-muted-foreground break-words">Said in chat: “{view.quote}”</p>}
        {form.saveAllowed && (
          <div className="flex gap-2">
            <button type="button" className={`${btn} flex-1 bg-foreground text-background`} onClick={save} disabled={pending} data-production-save>
              Save
            </button>
          </div>
        )}
      </div>
    </ResponsiveSheet>
  );
}
