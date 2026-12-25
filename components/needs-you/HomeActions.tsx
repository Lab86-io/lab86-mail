'use client';

import { useConvexAuth, useQuery_experimental as useQuery } from 'convex/react';
import { ArrowRightCircle, Mail } from 'lucide-react';
import { type ReactNode, useMemo } from 'react';
import { HomeDecisions, openAgents } from '@/components/agents/AgentReviewLink';
import { ItemActions } from '@/components/item-actions/ItemActions';
import type { ItemActionHandlers } from '@/components/item-actions/useItemActions';
import type { NotificationItem } from '@/components/notifications/model';
import { PreparedWork } from '@/components/report/PreparedWork';
import { readyForYouRowsWithSecure, useHandoffRowActions } from '@/components/report/ReadyForYou';
import { api } from '@/convex/_generated/api';
import { useLastSeen } from '@/hooks/use-last-seen';
import { nextBehaviour, type ReadyForYouRow, type StepRunHandoffItem } from '@/lib/albatross/step-run-client';
import type { ItemSubject } from '@/lib/item-actions/contract';
import { sendAgentCommand } from '@/lib/mail/agent-client';
import { type AgentDesk, needsReview } from '@/lib/mail/agents';

export interface HomeAction {
  replyTo?: { accountId: string; threadId: string; messageId: string };
  id: string;
  kind: 'decision' | 'handoff';
  title: string;
  detail: string;
  verb: string;
  disabled?: boolean;
  open: () => void;
  act: () => void;
  /** The Albatross that did the work. */
  workId?: string;
  /** Takes the result off the list. The result stays in Agents. */
  dismiss?: () => Promise<void>;
}

/** A result of Albatross as an item: the user reviews it, asks for a change, or puts it away. */
export function homeActionSubject(action: HomeAction): ItemSubject {
  const { workId, replyTo } = action;
  return {
    kind: 'agent_result',
    id: action.id,
    title: action.title,
    ...(workId ? { workId } : {}),
    ...replyTo,
    facts: { outcome: 'ready' },
  };
}

export function decisionActions(desk: AgentDesk, review: (id: string) => void, busy: boolean): HomeAction[] {
  const labels = { reply: 'Review reply', task: 'Review task', research: 'Review research', track: 'Review' };
  return desk.items
    .filter((item) => needsReview(item.status))
    .map((item) => {
      const agent = desk.agents.find((agent) => agent._id === item.agentId);
      const open = () => review(item._id);
      return {
        id: `decision:${item._id}`,
        kind: 'decision',
        replyTo:
          agent?.action === 'reply' && item.status === 'ready'
            ? { accountId: item.accountId, threadId: item.threadId, messageId: item.messageId }
            : undefined,
        title: item.subject.trim() || item.sender,
        detail: item.summary?.trim() || agent?.name || item.sender,
        verb:
          item.status === 'uncertain'
            ? 'Check result'
            : item.status === 'failed'
              ? 'Review error'
              : agent
                ? labels[agent.action]
                : 'Review',
        disabled: busy,
        open,
        act: open,
        dismiss: async () => {
          await sendAgentCommand({ op: 'dismiss', itemId: item._id, version: item.updatedAt });
        },
      };
    });
}

// Only an exact question or approval is the same action. A second request
// from the same Work, or a package with other files to review, stays visible.
export function homeHandoffs(items: readonly StepRunHandoffItem[], extras: readonly NotificationItem[]) {
  const ids = new Set(extras.filter((extra) => extra.attention).map((extra) => extra.id));
  return readyForYouRowsWithSecure(
    items.filter(({ run }) => {
      if (run.state !== 'handed_off' || (run.items?.length ?? 0) > 1) return true;
      const next = nextBehaviour(run.next);
      if (next?.kind === 'show_question' && next.id) return !ids.has(`question:${next.id}`);
      if (next?.kind === 'open_approval' && next.id) return !ids.has(`approval:${next.id}`);
      return true;
    }),
  );
}

export function HomeActionRow({ action, now = Date.now() }: { action: HomeAction; now?: number }) {
  const item = useMemo(() => homeActionSubject(action), [action]);
  const handlers = useMemo((): ItemActionHandlers => {
    const { dismiss } = action;
    return {
      review: () => {
        action.act();
        return undefined;
      },
      ...(dismiss
        ? {
            dismiss: async () => {
              await dismiss();
              return { word: 'Dismissed' };
            },
          }
        : {}),
    };
  }, [action]);
  const Icon = action.kind === 'decision' ? Mail : ArrowRightCircle;
  return (
    <div
      data-home-action={action.id}
      className="flex min-w-0 flex-col gap-1.5 @[560px]:flex-row @[560px]:items-center @[560px]:gap-3 border-b border-[var(--color-list-divider,var(--color-border))] py-2.5"
    >
      <button
        type="button"
        disabled={action.disabled}
        onClick={action.open}
        className="grid min-h-11 min-w-0 flex-1 grid-cols-[32px_minmax(0,1fr)] items-start gap-3 rounded-ui text-left hover:bg-[var(--color-hover-soft)]"
      >
        <span className="grid size-7 place-items-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
          <Icon aria-hidden className="size-[15px]" />
        </span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-medium text-[var(--color-text)]">
            {action.title}
          </span>
          <span className="line-clamp-2 text-[13px] leading-[18px] text-[var(--color-text-muted)] @[560px]:line-clamp-1">
            {action.detail}
          </span>
        </span>
      </button>
      <ItemActions
        item={item}
        now={now}
        handlers={handlers}
        bestLabel={action.verb}
        busy={action.disabled}
        size="row"
        tone="soft"
        className="pl-[44px] @[560px]:w-[180px] @[560px]:shrink-0 @[560px]:pl-0"
      />
    </div>
  );
}

const empty: AgentDesk = { accounts: [], agents: [], items: [], paused: false, more: false };

export function HomeActions({
  includeDrafts,
  extras,
  children,
}: {
  includeDrafts: boolean;
  extras: readonly NotificationItem[];
  children: (actions: HomeAction[], footer: ReactNode, more: boolean) => ReactNode;
}) {
  const { isAuthenticated } = useConvexAuth();
  // A return to Home keeps these rows in place while the reads start again.
  const attention = useQuery({ query: api.mailAgents.attention, args: isAuthenticated ? {} : 'skip' });
  const runs = useQuery({
    query: api.albatrossStepRuns.openHandoffs,
    args: isAuthenticated ? { limit: 20 } : 'skip',
  });
  const desk =
    useLastSeen('home-decisions', attention.status === 'success' ? attention.data : undefined) ?? empty;
  const handed = useLastSeen(
    'home-handoffs',
    runs.status === 'success' ? (runs.data as StepRunHandoffItem[]) : undefined,
  );
  const rows = homeHandoffs(handed ?? [], extras);
  const { openWork, act } = useHandoffRowActions();
  const working = rows.filter((row) => row.working);
  const handoffs = rows
    .filter((row) => !row.working)
    .map(
      (row: ReadyForYouRow): HomeAction => ({
        id: `handoff:${row.runId}`,
        kind: 'handoff',
        title: row.workTitle,
        detail: row.line || row.stepTitle,
        verb: row.action?.label || 'Open',
        open: () => openWork(row.workId),
        act: () => act(row),
        workId: row.workId,
      }),
    );
  const footer = (
    <div className="text-[13px] text-[var(--color-text-muted)] empty:hidden">
      {attention.status === 'error' ? (
        <button type="button" className="block py-3" onClick={openAgents}>
          Decisions could not load. Open Agents
        </button>
      ) : null}
      {runs.status === 'error' ? (
        <p role="alert" className="py-3">
          Couldn’t load work waiting for you.
        </p>
      ) : null}
      {includeDrafts ? <PreparedWork compact /> : null}
      {working.length > 0 ? (
        <details>
          <summary className="cursor-pointer truncate py-3">
            {working.length} in progress: {working[0].workTitle}
          </summary>
          {working.map((row) => (
            <button
              key={row.runId}
              type="button"
              className="block w-full py-2 text-left hover:underline"
              onClick={() => openWork(row.workId)}
            >
              <span className="block font-medium text-[var(--color-text)]">{row.workTitle}</span>
              {row.stepTitle}
            </button>
          ))}
        </details>
      ) : null}
    </div>
  );
  return (
    <HomeDecisions desk={desk}>
      {(review, busy) => children([...decisionActions(desk, review, busy), ...handoffs], footer, desk.more)}
    </HomeDecisions>
  );
}
