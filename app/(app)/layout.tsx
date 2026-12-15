import { Sidebar } from '@/components/sidebar';
import { CurrentBlockBar } from '@/components/current-block-bar';
import { PageTint } from '@/components/page-tint';
import { TabBar } from '@/components/mobile/tab-bar';
import { PullToRefresh } from '@/components/mobile/pull-to-refresh';
import { Preloader } from '@/components/preloader';
import { StartClaude } from '@/components/start-claude';
import { unreadCount } from '@/lib/notify';
import { AppContextProvider } from '@/components/app-context';
import { listProjectsNav, listRecentProjects } from '@/lib/data/projects';
import { overdueCount } from '@/lib/data/summary';
import { systemStatusLevel } from '@/lib/data/nav-counts';
import { todayStr } from '@/lib/dates';
import { redirect } from 'next/navigation';
import { getCaller } from '@/lib/caller';
import { memberNames, orgName } from '@/lib/people';
import { isOperator } from '@/lib/operator';
import { deviceMap } from '@/lib/data/launcher';
import { getOrgModes } from '@/lib/org-modes';
import { getSchedule } from '@/lib/user-schedule';
import { openNeedCount } from '@/lib/data/needs';
import { whatsNewState } from '@/lib/whats-new-seen';
import { NavTracker } from '@/components/nav-tracker';
import { GlobalShortcuts } from '@/components/shortcuts';
import { GlobalSearch } from '@/components/global-search';
import { LiveRefresh } from '@/components/live-refresh';

// Every page reads live data (the MCP connector writes too), so never prerender.
export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  // The render stamp the page's stream is judged against: taken before any read, so a write that lands after a read below is never older than it.
  // eslint-disable-next-line react-hooks/purity -- a server render runs once per request; the stamp marks it
  const renderStamp = Date.now();
  // proxy.ts checked the session cookie; this also needs a membership (an account in no organization sees nothing).
  const caller = await getCaller();
  if (!caller) redirect('/login');
  const s = { userId: caller.userId, orgId: caller.orgId };
  const operator = isOperator(caller);
  const [projects, overdue, unread, status, people, modes, schedule, recent, org, computers, needs, news] = await Promise.all([
    listProjectsNav(s),
    overdueCount(s),
    unreadCount(s),
    operator ? systemStatusLevel(s).catch(() => 'ok' as const) : Promise.resolve('ok' as const), // server health is the operator's
    memberNames(s.orgId),
    getOrgModes(s.orgId),
    getSchedule(s),
    listRecentProjects(s, 5).catch(() => []),
    orgName(s.orgId).catch(() => ''),
    deviceMap(caller).then(m => m.size > 0).catch(() => false),
    openNeedCount(s).catch(() => 0),
    whatsNewState(caller).catch(() => null),
  ]);
  return (
    <AppContextProvider
      today={todayStr(caller.tz)}
      unread={unread}
      me={s.userId}
      orgId={s.orgId}
      people={people}
      tz={caller.tz}
      modes={modes}
      plan={schedule.blocks.length ? { blocks: schedule.blocks, colors: schedule.colors, taskModes: schedule.taskModes } : null}
      account={{ name: caller.name || caller.email, email: caller.email, org, operator }}
      hasComputers={computers}
      recent={recent.map(p => ({ id: p.id, name: p.name, private: p.visibility === 'private' }))}
      badges={{ overdue, status, needs, whatsNew: !!news?.unseen.length, newBadges: news?.badges ?? [] }}
      projects={projects.map(p => ({ id: p.id, name: p.name, status: p.status, visibility: p.visibility }))}
    >
      <PageTint />
      <NavTracker />
      <GlobalShortcuts />
      <GlobalSearch />
      <Sidebar showSignOut />
      <main id="app-main" className="flex-1 min-w-0 overflow-y-auto overscroll-contain relative z-10 pb-[calc(env(safe-area-inset-bottom)+6rem)] md:pb-12">
        <div className="px-4 pt-3 md:p-6">{children}</div>
      </main>
      <CurrentBlockBar />
      <TabBar />
      <PullToRefresh targetId="app-main" />
      <StartClaude />
      <Preloader />
      <LiveRefresh stamp={renderStamp} />
    </AppContextProvider>
  );
}
