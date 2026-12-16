import { NextResponse } from 'next/server';
import { pruneAlertLog, recordRun, runAlerts, type AlertItem } from '@/lib/alerts';
import { reconcileDispatched } from '@/lib/data/dispatcher';
import { spawnDueOccurrences } from '@/lib/data/tasks';
import { closeStaleReports } from '@/lib/discord/stale';
import { pruneInbox } from '@/lib/notify';
import { allMemberships } from '@/lib/people';
import { timezoneOf } from '@/lib/profile';
import { parseCronAt } from '@/lib/cron-at';
import { runWithRequestContext } from '@/lib/request-context';

// Alert check, called every 15 minutes by the server's work-os-alerts.timer (deploy/cron-alerts.sh; was cron-job.org).
//   GET/POST /api/cron/alerts   Authorization: Bearer <CRON_SECRET>   (the header only: a secret in the URL ends up in logs)
//   ?dry=1  → report what would be sent, send nothing
// Runs once per person (every membership), each with their own tasks, settings and devices (docs/ops/multi-user.md).
// First, once for all organizations: the next copy of each recurring task that is due (lib/data/tasks.ts spawnDueOccurrences), and the
// bug-channel reports to close (lib/discord/stale.ts closeStaleReports).
// Excluded from proxy.ts; this secret is the only way in.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 30;

function authorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
  if (given.length !== secret.length) return false;
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= secret.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

async function handle(req: Request) {
  if (!process.env.CRON_SECRET) return NextResponse.json({ error: 'CRON_SECRET is not set' }, { status: 503 });
  if (!authorized(req)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const url = new URL(req.url);
  const baseUrl = (process.env.APP_URL || url.origin).replace(/\/+$/, '');
  // ?at=<ISO> simulates another time; ignored in production unless CRON_ALLOW_AT=1 on an e2e database; clamped to a week elsewhere (lib/cron-at.ts).
  const at = parseCronAt(url.searchParams.get('at'));
  if (at === null) return NextResponse.json({ error: 'at is not a valid date' }, { status: 400 });
  const dry = url.searchParams.get('dry') === '1';
  let quiet = false;
  let sent = 0;
  const items: AlertItem[] = [];
  const messages: string[] = [];
  const errors: string[] = [];
  const memberships = await allMemberships();
  // Recurring tasks repeat on the calendar: before the alerts, so a copy due today is in them. Safe when runs overlap.
  let copies = 0;
  let closed = 0;
  if (!dry) {
    const r = await spawnDueOccurrences(memberships.map(m => m.orgId), { now: at }).catch(e => ({ made: 0, errors: [`recurring: ${e instanceof Error ? e.message : String(e)}`] }));
    copies = r.made;
    errors.push(...r.errors);
    // Bug-channel reports Blocked after a line on Discord with no news for 7 days are closed (lib/discord/stale.ts).
    const c = await closeStaleReports(memberships.map(m => m.orgId), { now: at, baseUrl }).catch(e => ({ closed: 0, errors: [`stale reports: ${e instanceof Error ? e.message : String(e)}`] }));
    closed = c.closed;
    errors.push(...c.errors);
  }
  for (const s of memberships) {
    // Each person in their own timezone ("today", alert hours, quiet hours).
    const tz = await timezoneOf(s).catch(() => undefined);
    const r = await runWithRequestContext({ userId: s.userId, tz }, async () => {
      // Task dispatcher: requeue a claim that never started, stop one whose computer went silent (docs/ops/dispatcher.md). Their alerts go out in the run below.
      if (!dry) await reconcileDispatched(s, at).catch(e => console.error('[dispatcher] reconcile failed', e instanceof Error ? e.message : e));
      return runAlerts(s, { dryRun: dry, baseUrl, now: at }).catch(e => ({ quiet: false, dryRun: dry, sent: 0, messages: [] as string[], items: [] as AlertItem[], error: e instanceof Error ? e.message : String(e) }));
    });
    quiet ||= r.quiet;
    sent += r.sent;
    items.push(...r.items);
    messages.push(...r.messages);
    if (r.error) errors.push(r.error);
    if (!r.dryRun && !at) await recordRun(s, r.error ? `error: ${r.error}` : r.quiet ? 'quiet hours' : r.items.length ? `sent ${r.items.length} alerts` : 'nothing due');
  }
  if (!dry && new Date().getUTCHours() === 3 && new Date().getUTCMinutes() < 15) await Promise.all([pruneAlertLog(), pruneInbox()]);
  const error = errors.length ? errors.join('; ') : undefined;
  return NextResponse.json(
    { quiet, dryRun: dry, alerts: items.length, sent, copies, closed, ...(error ? { error } : {}), ...(dry ? { preview: messages } : {}) },
    { status: error ? 502 : 200 },
  );
}

export const GET = handle;
export const POST = handle;
