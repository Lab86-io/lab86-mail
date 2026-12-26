import { z } from 'zod';
import { isReplyCandidate, mailAddresses, type ReplyMessage } from '../albatross/reply-watch';

export const agentDefinition = z.object({
  name: z.string().trim().min(1).max(70),
  accountId: z.string().min(1).max(300),
  sender: z.string().trim().max(254).toLowerCase(),
  subject: z.string().trim().max(120),
  instruction: z.string().trim().min(1).max(800),
  action: z.enum(['reply', 'task', 'track', 'research']),
  fields: z.array(z.string().trim().min(1).max(36)).max(4),
});
export type AgentDefinition = z.infer<typeof agentDefinition>;
export function definitionProblem(rule: AgentDefinition) {
  if (!rule.sender && !rule.subject) return 'Enter a sender, a domain or part of a subject.';
  if (rule.sender && !/^(?:[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@)?(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(rule.sender))
    return 'Use one address or domain, like example.com.';
  if (new Set(rule.fields.map((f) => f.toLowerCase())).size !== rule.fields.length)
    return 'Give each column a different name.';
}
export const agentStatuses = [
  'queued',
  'reading',
  'ready',
  'tracked',
  'executing',
  'done',
  'dismissed',
  'failed',
  'uncertain',
  'outdated',
  'skipped',
] as const;
export type AgentStatus = (typeof agentStatuses)[number];
export const agentStatusLabels: Record<AgentStatus, string> = {
  queued: 'Queued',
  reading: 'Reading',
  ready: 'Needs review',
  tracked: 'Tracking',
  executing: 'In progress',
  done: 'Completed',
  dismissed: 'Dismissed',
  failed: 'Needs retry',
  uncertain: 'Check result',
  outdated: 'Mail changed',
  skipped: 'No match',
};
export type MailAgent = AgentDefinition & {
  _id: string;
  status: 'proposed' | 'active' | 'paused';
  updatedAt: number;
};
export const mailFact = z.object({
  kind: z.enum(['commitment', 'deadline', 'role', 'preference', 'change', 'meeting']),
  quote: z.string(),
});
export type MailFact = z.infer<typeof mailFact>;
export type AgentItem = {
  facts?: MailFact[];
  previous?: { messageId: string; values: string[] };
  resultId?: string;
  _id: string;
  accountId: string;
  agentId: string;
  threadId: string;
  messageId: string;
  sender: string;
  subject: string;
  receivedAt: number;
  updatedAt: number;
  status: AgentStatus;
  excerpt?: string;
  summary?: string;
  text?: string;
  values?: string[];
  receipt?: string;
  workId?: string;
};
export type AgentDesk = {
  monitors?: { workId: string; title: string; until: number; remaining: number; status?: string }[];
  recentWork?: {
    workId: string;
    title: string;
    status: string;
    summary?: string;
  }[];
  accounts: { accountId: string; email: string }[];
  agents: MailAgent[];
  items: AgentItem[];
  paused: boolean;
  more: boolean;
};
export function needsReview(status: AgentStatus) {
  return status === 'ready' || status === 'failed' || status === 'uncertain';
}
export const decisionSchema = z.object({
  facts: z.array(mailFact).optional(),
  match: z.boolean(),
  summary: z.string(),
  text: z.string(),
  values: z.array(z.string()),
});
export type AgentDecision = z.infer<typeof decisionSchema>;
export type AgentJob = {
  prior?: { messageId: string; receivedAt: number; facts: MailFact[] }[];
  agent: MailAgent;
  item: AgentItem;
  userId: string;
  lease: number;
  body: string;
};
const workInstruction = z.string().trim().min(1).max(2000);
const decisionRef = z.object({ itemId: z.string().min(1).max(80), version: z.number() });
export const agentCommand = z.discriminatedUnion('op', [
  z.object({ op: z.literal('delegate'), decision: decisionRef, text: workInstruction }),
  z.object({
    op: z.literal('work'),
    requestId: z.string().uuid(),
    selection: z
      .object({
        areaId: z.string().min(1).max(180),
        linkIds: z.array(z.string().min(1).max(180)).min(1).max(12),
        limit: z.number().int().min(0).max(5),
        related: z.boolean().optional(),
        prepare: z.boolean().optional(),
        budget: z.union([z.literal(1), z.literal(3), z.literal(5)]).optional(),
      })
      .strict()
      .optional(),
    decision: decisionRef.optional(),
    text: workInstruction,
  }),
  z.object({ op: z.literal('stopMonitoring'), workId: z.string().min(1) }),
  z.object({ op: z.literal('create'), rule: agentDefinition }),
  z.object({ op: z.enum(['activate', 'pause', 'scan', 'remove']), agentId: z.string().min(1) }),
  z.object({ op: z.enum(['dismiss', 'retry', 'close']), itemId: z.string().min(1), version: z.number() }),
  z.object({
    op: z.literal('approve'),
    itemId: z.string().min(1),
    version: z.number(),
    text: z.string().trim().min(1).max(4000),
  }),
]);
export type AgentCommand = z.infer<typeof agentCommand>;

export function matchingSender(
  rule: AgentDefinition,
  message: Omit<ReplyMessage, 'accountId'>,
  self: string[],
) {
  const from = mailAddresses(message.from);
  if (from.length !== 1 || (rule.sender && from[0] !== rule.sender && !from[0].endsWith(`@${rule.sender}`)))
    return;
  if (!message.subject.toLowerCase().includes(rule.subject.toLowerCase())) return;
  if (
    /\b(?:one.time (?:code|password)|verification code|sign.in code|login code|password reset|security code|OTP)\b/i.test(
      `${message.subject} ${message.snippet}`,
    )
  )
    return;
  if (
    !isReplyCandidate(
      {
        id: '',
        accountId: rule.accountId,
        threadId: '',
        senderEmails: from,
        requirement: '',
        after: 0,
        startedAt: 0,
      },
      { ...message, accountId: rule.accountId },
      self,
    )
  )
    return;
  return from[0];
}
