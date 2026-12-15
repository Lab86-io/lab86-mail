'use client';

import { useConvexAuth, useQuery_experimental as useQuery } from 'convex/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/convex/_generated/api';
import { useClientStore } from '@/lib/client-state';
import { sendAgentCommand } from '@/lib/mail/agent-client';
import type { AgentCommand, AgentDesk } from '@/lib/mail/agents';
import { Decision, openAgentWork } from './AgentSurface';
import styles from './agents.module.css';

export function AgentReviewLink({ inMail = false }: { inMail?: boolean }) {
  const { isAuthenticated } = useConvexAuth();
  const result = useQuery({
    query: api.mailAgents.attention,
    args: isAuthenticated && !inMail ? {} : 'skip',
  });
  const count = useQuery({ query: api.mailAgents.count, args: isAuthenticated && inMail ? {} : 'skip' });
  if (inMail)
    return (
      <button
        type="button"
        className="shrink-0 rounded-[var(--radius-control)] px-2 py-1 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]"
        onClick={openAgents}
      >
        Agents
        {count.status === 'success' && count.data > 0 ? ` (${count.data >= 100 ? '99+' : count.data})` : ''}
      </button>
    );
  if (result.status === 'error')
    return (
      <button type="button" className="text-sm" onClick={openAgents}>
        Decisions unavailable · Open Agents
      </button>
    );
  return result.status === 'success' ? <HomeDecisions desk={result.data} /> : null;
}
// Today owns a reader sheet. Changing the primary view here would drop the
// user's position, expanded actions and an unsent reply on Home.
export function openHomeThread(accountId: string, threadId: string) {
  useClientStore.setState({ threadAccount: accountId, selectedThreadId: threadId });
}

export function openAgents() {
  useClientStore.getState().setPrimaryView('agents');
}

export function HomeDecisions({
  desk,
  send = sendAgentCommand,
  children,
}: {
  desk: AgentDesk;
  send?: typeof sendAgentCommand;
  children?: (review: (id: string) => void, busy: boolean) => ReactNode;
}) {
  const [id, select] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const version = useRef(0);
  useEffect(
    () => () => {
      version.current++;
    },
    [],
  );
  const item = desk.items.find((row) => row._id === id);
  const agent = desk.agents.find((a) => a._id === item?.agentId);
  const close = () => {
    version.current++;
    select('');
    setError('');
  };
  const run = async (command: AgentCommand) => {
    const stamp = version.current;
    setBusy(true);
    setError('');
    try {
      const result = await send(command);
      if (stamp === version.current) {
        close();
        if (result.workId) openAgentWork(result.workId);
        else if (result.receipt) toast.success(result.receipt);
      }
      return true;
    } catch (e) {
      if (stamp === version.current)
        setError(e instanceof Error ? e.message : 'Check the decision before retrying.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  if (!children && !desk.items.length && !id) return null;
  return (
    <>
      {children ? (
        children(select, busy)
      ) : (
        <section
          className="shrink-0 border-b border-[var(--color-border)] px-5 py-2 text-[13px]"
          aria-label="Mail decisions"
        >
          <div className="mx-auto flex max-w-3xl items-center gap-3">
            <button
              type="button"
              disabled={busy}
              className="flex min-w-0 flex-1 items-baseline gap-2 text-left hover:underline"
              onClick={() => select(desk.items[0]?._id ?? '')}
            >
              <span className="shrink-0 font-semibold text-[var(--color-accent)]">
                {desk.items[0]?.status === 'ready'
                  ? 'Review'
                  : desk.items[0]?.status === 'failed'
                    ? 'Needs retry'
                    : 'Check result'}
              </span>
              <span className="truncate">
                {desk.items[0]?.summary || desk.items[0]?.subject || desk.items[0]?.sender}
              </span>
            </button>
            <button
              type="button"
              className="shrink-0 text-[var(--color-text-muted)] hover:underline"
              onClick={openAgents}
            >
              All decisions
            </button>
          </div>
        </section>
      )}
      <Dialog
        open={!!id}
        onOpenChange={(open) => {
          if (!open) close();
        }}
      >
        <DialogContent showCloseButton={false} className="max-h-[85dvh] overflow-auto p-0">
          <DialogTitle className="sr-only">Review decision</DialogTitle>
          <DialogDescription className="sr-only">Check the source and proposed action.</DialogDescription>
          {error && (
            <p role="alert" className="px-5 pt-4 text-sm">
              {error}
            </p>
          )}
          {item && agent ? (
            <div className={styles.desk}>
              <Decision
                key={item._id + item.updatedAt}
                item={item}
                agent={agent}
                account={desk.accounts.find((a) => a.accountId === item.accountId)?.email}
                paused={desk.paused || agent.status !== 'active'}
                busy={busy}
                run={run}
                close={close}
                open={() => {
                  close();
                  openHomeThread(item.accountId, item.threadId);
                }}
              />
            </div>
          ) : (
            <button type="button" className="p-6 text-sm" onClick={close}>
              {busy ? 'Checking result…' : 'This decision changed. Close review'}
            </button>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
