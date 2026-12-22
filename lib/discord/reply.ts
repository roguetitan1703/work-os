import 'server-only';
import { InputError, NotFoundError } from '../data/errors';
import { orgWide, scoped, type Scope } from '../scope';
import { assertNotBlocked, BlockedChannelError, fetchMessage, guildContext, NotVisibleError } from './client';
import type { DiscordLink } from './client';
import { doneText } from './buttons';
import { clipText, editReply, mdLink, postReply, recordedComponents } from './recorded';
import { replyStep, type LineSource } from './unanswered';

// discord_reply (plan v4 section 6): the one line an agent says back on Discord about a task that came from there. A task has one
// line. On a bug-channel report the first call turns the bot's "Recorded #N" reply into "Recorded #N: <text>" (its buttons stay), or,
// when the post only got an emoji, posts it; on another Discord task it is a reply under the original message, its id kept. A later
// call is refused and quotes the line; with replace: true it edits that same message. Nothing is posted twice under one message.
// What a call does is decided from the task alone (replyStep, unanswered.ts). A message the agent did not get from Discord is never
// answered, and nothing is ever posted to a channel at large: only under the message the task was made from. Mentions are off (the
// bot cannot ping anyone).

export const REPLY_MAX = 140;

type Said = { task: number; did: 'edited the Recorded reply' | 'posted the Recorded reply' | 'posted a new reply' | 'replaced the line' };

/** Links and addresses are not posted (a reply is plain words): [x](url) becomes x, a bare URL goes. */
export function plainLine(text: string): string {
  return text
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<?\b(?:https?:\/\/|www\.)[^\s<>]+>?/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function replyOnDiscord(s: Scope, link: DiscordLink, ref: number, text: string, replace = false, baseUrl = (process.env.APP_URL ?? '').replace(/\/+$/, '')): Promise<Said> {
  const line = plainLine(text);
  if (!line) throw new InputError('Say what to post: one short line.');
  if (line.length > REPLY_MAX) throw new InputError(`One short line, ${REPLY_MAX} characters at most (this is ${line.length}).`);
  const t = await (await scoped(s)).tasks.findOne({ ref });
  if (!t) throw new NotFoundError(`Task #${ref} not found.`);
  const src = t.source;
  if (!src || src.kind !== 'discord') throw new InputError(`#${ref} did not come from Discord, so there is nothing to answer there.`);
  // Only where the caller's own Discord account can read: a task from a channel they cannot see is not answered by them.
  try {
    await assertNotBlocked(await guildContext(link), src.channelId);
  } catch (e) {
    if (e instanceof BlockedChannelError || e instanceof NotVisibleError) throw new InputError(`#${ref}'s Discord channel is not readable for your account, so it is not answered.`);
    throw e;
  }
  const finished = t.status === 'Done' || t.status === 'Dropped';
  /** The line as it stands in the Recorded reply. */
  const recorded = () => `${finished ? doneText(ref, baseUrl) : `Recorded ${baseUrl ? mdLink(`#${ref}`, `${baseUrl}/tasks/${ref}`) : `#${ref}`}`}: ${line}`;
  const col = (await orgWide(s.orgId)).tasks;
  const notTaken = 'Discord did not take the reply (the message may be gone, or the bot may not be allowed to post there).';
  const beingPosted = `#${ref}'s line is being posted on Discord right now. Nothing was posted by this call; try again in a moment.`;
  /** Take the task's one line before writing to Discord, so two calls at once write once. False: another call has it. */
  const claim = async (only: Record<string, unknown> = {}) => (await col.updateOne({ _id: t._id, 'source.noted': { $ne: true }, ...only }, { $set: { 'source.noted': true, updatedAt: new Date() } })).modifiedCount > 0;
  const giveBack = () => col.updateOne({ _id: t._id }, { $unset: { 'source.noted': '' } });

  /** One pass over the task as `cur` has it; `raced`: a claim was lost and this is the second and last look. */
  const say = async (cur: LineSource, raced: boolean): Promise<Said> => {
    const again = async () => {
      if (raced) throw new InputError(beingPosted);
      return say(((await (await scoped(s)).tasks.findOne({ ref }))?.source ?? {}) as LineSource, true);
    };
    const next = replyStep(cur, replace);
    if (next.step === 'no-message' || (next.step === 'has-line' && !next.at)) {
      throw new InputError(raced ? beingPosted : `#${ref} already has its line on Discord, but its message was not kept, so it cannot be replaced. Nothing was posted.`);
    }
    if (next.step === 'has-line') {
      let quoted = '';
      try {
        quoted = clipText(plainLine((await fetchMessage(next.at!.channelId, next.at!.messageId)).content), 160);
      } catch {
        // The refusal stands without the quote.
      }
      throw new InputError(`#${ref} already has its line on Discord${quoted ? `: "${quoted}"` : ''}. A task gets one line. To change it, call discord_reply again with replace: true; that edits the same message and posts nothing new.`);
    }
    if (next.step === 'replace') {
      if (!(await editReply(next.channelId, next.messageId, next.messageId === cur.replyId ? recorded() : line))) throw new InputError('Discord did not take the edit (the message may be gone). Nothing was posted.');
      await col.updateOne({ _id: t._id }, { $set: { updatedAt: new Date() } });
      return { task: ref, did: 'replaced the line' };
    }
    // A report the bot marked with an emoji has no reply yet: the first line posts "Recorded #N: <text>" with the buttons, and keeps it so Done and Undo work.
    if (next.step === 'post-recorded') {
      if (!(await claim({ 'source.replyId': { $exists: false } }))) return again();
      // A report already Done or Dropped gets no buttons: Undo would trash a finished task.
      const rid = await postReply(src.channelId, src.messageId, recorded(), finished ? [] : await recordedComponents(s.orgId, ref));
      if (!rid) {
        await giveBack();
        throw new InputError(notTaken);
      }
      await col.updateOne({ _id: t._id }, { $set: { 'source.replyId': rid, 'source.replyChannelId': src.channelId, updatedAt: new Date() } });
      return { task: ref, did: 'posted the Recorded reply' };
    }
    if (!(await claim())) return again();
    // A Recorded reply that cannot be edited: the line is posted under the message instead, on the same claim.
    if (next.step === 'edit-recorded' && (await editReply(next.channelId, next.messageId, recorded()))) return { task: ref, did: 'edited the Recorded reply' };
    const id = await postReply(src.channelId, src.messageId, line);
    if (!id) {
      await giveBack();
      throw new InputError(notTaken);
    }
    // The line's id is kept as a seen id, so a Discord reply to it is a comment on the report; the line also counts as news (updatedAt).
    await col.updateOne({ _id: t._id }, { $set: { 'source.lineId': id, updatedAt: new Date() }, $push: { 'source.seenIds': { $each: [id], $slice: -300 } } } as never);
    return { task: ref, did: 'posted a new reply' };
  };
  return say(src, false);
}
