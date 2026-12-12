import { z } from 'zod';
import { AREA_MAIL_FILTERS } from '../albatross/area-mail';
import { api, convexMutation, convexQuery } from '../hosted/convex';
import { truncateText } from '../shared/text';
import { defineTool } from './registry';

function owner(userId?: string | null) {
  if (!userId) throw new Error('Not authenticated.');
  return userId;
}

type InboxPage = {
  isDone: boolean;
  continueCursor: string;
  page: Array<{
    linkId: string;
    accountId: string;
    providerThreadId: string;
    subject: string;
    fromAddress: string;
    snippet: string;
    lastDate: number;
    unread: boolean;
    starred: boolean;
    needsReply: boolean;
    linkStatus: string;
  }>;
};

export const areaInbox = defineTool({
  name: 'area_inbox',
  category: 'mail',
  mutating: false,
  description:
    'Read mail filed in one Area, one page of recent filings at a time. Search matches sender, subject or snippet. Read relevant threads with read_thread. A page can have zero matches and still have a nextCursor. Only a null cursor ends the scan.',
  input: z.object({
    areaId: z.string().min(1),
    query: z.string().max(200).optional(),
    filter: z.enum(AREA_MAIL_FILTERS).optional(),
    cursor: z.string().max(4096).optional(),
  }),
  output: z.object({ items: z.array(z.unknown()), nextCursor: z.string().nullable() }),
  async handler({ cursor, ...args }, ctx) {
    const result = await convexQuery<InboxPage>(
      api.albatross.areaInbox,
      {
        ...args,
        userId: owner(ctx.userId),
        paginationOpts: { numItems: 40, cursor: cursor ?? null },
      },
      ctx.abortSignal,
    );
    return {
      nextCursor: result.isDone ? null : result.continueCursor,
      items: result.page.map((row) => ({
        accountId: row.accountId,
        threadId: row.providerThreadId,
        linkId: row.linkId,
        subject: truncateText(row.subject, 240),
        fromAddress: truncateText(row.fromAddress, 180),
        snippet: truncateText(row.snippet, 320),
        lastDate: row.lastDate,
        unread: row.unread,
        starred: row.starred,
        needsReply: row.needsReply,
        linkStatus: row.linkStatus,
      })),
    };
  },
});

export const watchMailReply = defineTool({
  name: 'watch_mail_reply',
  description:
    'Only when the user asks to track a reply to sent mail. Create a background follow-up and notify the user when a relevant reply arrives. Repeating the same sent message returns its existing requirement. If outsideArea is true, explain that the existing watch belongs outside this Area and offer to open its Work. Never sends mail. For an existing Work use albatross_record_progress instead.',
  category: 'mail',
  mutating: true,
  risk: 'write_self',
  input: z.object({
    accountId: z.string().min(1),
    threadId: z.string().min(1),
    areaId: z.string().optional(),
    requirement: z.string().trim().min(1).max(600).describe('What the user wants the reply to address'),
  }),
  output: z.object({
    workId: z.string(),
    created: z.boolean(),
    requirement: z.string(),
    outsideArea: z.boolean().optional(),
  }),
  async handler(args, ctx) {
    return convexMutation<{ workId: string; created: boolean; requirement: string; outsideArea?: boolean }>(
      api.albatrossReplies.followUp,
      { ...args, userId: owner(ctx.userId) },
    );
  },
});

export const mailFollowUps = defineTool({
  name: 'mail_follow_ups',
  description:
    'List up to 200 waiting mail follow-ups and whether checks are paused. Set includeReplies for the latest 30 answered follow-ups with their source messages. Optionally restrict to an Area.',
  category: 'mail',
  mutating: false,
  input: z.object({ areaId: z.string().optional(), includeReplies: z.boolean().optional() }),
  output: z.object({
    paused: z.boolean(),
    items: z.array(z.unknown()),
    replies: z.array(z.unknown()).optional(),
  }),
  async handler(args, ctx) {
    return convexQuery<{ paused: boolean; items: unknown[]; replies?: unknown[] }>(
      api.albatrossReplies.followUps,
      { ...args, userId: owner(ctx.userId) },
      ctx.abortSignal,
    );
  },
});

export const stopMailFollowUp = defineTool({
  name: 'stop_mail_follow_up',
  description:
    'Stop a standalone mail follow-up only at the user’s request. Use its exact workId from mail_follow_ups. Leaves the email unchanged.',
  category: 'mail',
  mutating: true,
  risk: 'write_self',
  input: z.object({ workId: z.string().min(1), areaId: z.string().optional() }),
  output: z.object({ stopped: z.boolean() }),
  async handler(args, ctx) {
    return convexMutation<{ stopped: boolean }>(api.albatrossReplies.stopFollowUp, {
      ...args,
      userId: owner(ctx.userId),
    });
  },
});
