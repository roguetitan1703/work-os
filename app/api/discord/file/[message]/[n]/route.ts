import { NextResponse } from 'next/server';
import { callerFromRequest } from '@/lib/caller';
import { freshFileUrl } from '@/lib/discord/read';

// A bug-channel report's file link: GET /api/discord/file/<message id>/<n>. Discord signs its file links for 24 hours, so a
// report stores this address instead (lib/discord/to-task.ts); here the post is fetched again with the bot and the reader is sent
// to the fresh link (302). Only for a signed-in person or a Claude chat key (proxy.ts, and checked again here); what they may see
// is decided by the task's scope (freshFileUrl): another organization's report, a private one and any task that is not a
// bug-channel report are 404. Agents read the file itself with discord_attachment.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'private, no-store', 'Referrer-Policy': 'no-referrer' };

export async function GET(req: Request, ctx: { params: Promise<{ message: string; n: string }> }) {
  const caller = await callerFromRequest(req);
  if (!caller) return NextResponse.json({ error: 'unauthorized' }, { status: 401 });
  const { message, n } = await ctx.params;
  const num = /^\d{1,2}$/.test(n) ? Number(n) : 0;
  if (!/^\d{15,22}$/.test(message) || num < 1 || num > 10) return new NextResponse('not found', { status: 404, headers: HEADERS });
  let url: string | null;
  try {
    url = await freshFileUrl({ userId: caller.userId, orgId: caller.orgId }, message, num);
  } catch (e) {
    console.error('[discord] file link failed:', e instanceof Error ? e.message : e);
    return new NextResponse('Discord did not answer; try again', { status: 502, headers: HEADERS });
  }
  if (!url) return new NextResponse('not found', { status: 404, headers: HEADERS });
  return NextResponse.redirect(url, { status: 302, headers: HEADERS });
}
