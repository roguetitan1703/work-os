import Link from '@/components/intent-link';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { getCaller } from '@/lib/caller';
import { Activity, Play, SlidersHorizontal } from 'lucide-react';
import { NavIcon } from '@/components/nav-icons';
import { MobileHeader } from '@/components/mobile/tab-bar';
import { claudeOverview } from '@/lib/data/claude-overview';
import { claudeTasks } from '@/lib/data/dispatcher';
import { deviceMap } from '@/lib/data/launcher';
import { roster } from '@/lib/data/roster';
import { FILTER_COOKIE, mergeSessions, parseFilter } from '@/lib/session-item';
import { cn } from '@/lib/utils';
import { baseUrl } from '../settings/base-url';
import { AutoRefresh } from './auto-refresh';
import { SessionsTab } from './now-tab';
import { SetupTab } from './setup-tab';
import { openNeedsToMe } from '@/lib/data/needs';
import { asksBySession, withAskerSessions } from '@/lib/data/need-sessions';

export const metadata = { title: 'Claude · Work OS' };

const TABS = [
  { id: 'sessions', label: 'Sessions', icon: Activity },
  { id: 'setup', label: 'Set up', icon: SlidersHorizontal },
] as const;
type TabId = (typeof TABS)[number]['id'];

type Props = { searchParams: Promise<{ tab?: string; s?: string }> };

export default async function ClaudePage({ searchParams }: Props) {
  // The render stamp the page's stream is judged against: taken before any read, so a write that lands after a read below is never older than it.
  // eslint-disable-next-line react-hooks/purity -- a server render runs once per request
  const renderStamp = Date.now();
  const sp = await searchParams;
  // Old links: Now and Workers were two lists of the same sessions; both land on the one Sessions list.
  const tab: TabId = sp.tab === 'setup' ? 'setup' : 'sessions';
  const me = await getCaller();
  if (!me) redirect('/login');
  const sc = { userId: me.userId, orgId: me.orgId };
  const [overview, tasks, workers, needs] =
    tab === 'sessions'
      ? await Promise.all([claudeOverview(me), claudeTasks(me), roster(sc, { results: true }), openNeedsToMe(sc).then(n => withAskerSessions(sc, n))])
      : [null, null, null, []];
  const asks = asksBySession(needs, me.userId);
  // Start Claude has nothing to start on until a computer exists; until then the page offers Set up Claude instead.
  const hasComputers = overview ? overview.hasComputers : (await deviceMap(me)).size > 0;
  // eslint-disable-next-line react-hooks/purity -- a server render runs once per request
  const now = Date.now();
  const view = overview && workers ? mergeSessions(workers.workers, overview.sessions, { tz: me.tz, now }) : null;
  const url = tab === 'setup' ? `${await baseUrl()}/api/mcp` : '';
  const startBtn = !hasComputers ? (
    <Link
      href="/claude?tab=setup"
      replace
      scroll={false}
      data-set-up-claude
      className="h-11 md:h-9 px-5 md:px-4 rounded-full md:rounded-md text-sm font-semibold inline-flex items-center justify-center gap-1.5 bg-foreground text-background"
    >
      Set up Claude
    </Link>
  ) : (
    <Link
      href={`/claude?tab=${tab}&start=1`}
      scroll={false}
      data-start-claude
      className="h-11 md:h-9 px-5 md:px-4 rounded-full md:rounded-md text-sm font-semibold inline-flex items-center justify-center gap-1.5 bg-foreground text-background"
    >
      <Play className="w-4 h-4" /> Start Claude
      <kbd className="hidden md:inline ml-1 text-label font-mono border border-background/40 rounded px-1">S</kbd>
    </Link>
  );

  return (
    <div className="max-w-6xl space-y-4 md:space-y-5 min-w-0">
      <MobileHeader title="Claude" />
      <div className="hidden md:flex items-center justify-between gap-3">
        <h1 className="text-2xl font-bold text-foreground">Claude</h1>
        {startBtn}
      </div>
      <div className="md:hidden">{startBtn}</div>

      <nav aria-label="Claude sections" className="inline-flex max-w-full gap-1 rounded-2xl bg-muted/60 p-1">
        {TABS.map(t => (
          <Link
            key={t.id}
            href={t.id === 'sessions' ? '/claude' : `/claude?tab=${t.id}`}
            replace
            scroll={false}
            aria-current={t.id === tab ? 'page' : undefined}
            data-tab={t.id}
            className={cn(
              'inline-flex items-center justify-center h-11 md:h-9 px-3.5 sm:px-5 rounded-xl text-sm font-medium whitespace-nowrap',
              t.id === tab ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground active:bg-background/60 hover:text-foreground',
            )}
          >
            <NavIcon icon={t.icon} size={16} className="mr-2 hidden sm:block" />
            {t.label}
          </Link>
        ))}
      </nav>

      {/* Set up refreshes too: it waits for a computer to connect and shows it when it does. */}
      <AutoRefresh stamp={renderStamp} />
      {tab === 'sessions' && view && overview && tasks && workers && (
        <SessionsTab
          view={view}
          filter={parseFilter((await cookies()).get(FILTER_COOKIE)?.value)}
          tz={me.tz}
          openId={sp.s}
          couldBeRunning={workers.couldBeRunning}
          machines={workers.machines}
          hasComputers={overview.hasComputers}
          claudeTasks={tasks}
          reopen={overview.reopen}
          asks={asks}
        />
      )}
      {tab === 'setup' && <SetupTab url={url} />}
    </div>
  );
}
