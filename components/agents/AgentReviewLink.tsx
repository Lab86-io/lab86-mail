'use client';

import { useConvexAuth, useQuery_experimental as useQuery } from 'convex/react';
import { api } from '@/convex/_generated/api';
import { useClientStore } from '@/lib/client-state';

export function AgentReviewLink({ inMail = false }: { inMail?: boolean }) {
  const { isAuthenticated } = useConvexAuth();
  const result = useQuery({ query: api.mailAgents.count, args: isAuthenticated ? {} : 'skip' });
  const count = result.status === 'success' ? result.data : 0;
  if (!count && !inMail) return null;
  return (
    <button
      type="button"
      className={
        inMail
          ? 'shrink-0 rounded-[var(--radius-control)] px-2 py-1 text-[12.5px] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]'
          : 'shrink-0 bg-[var(--color-accent-soft)] px-5 py-2 text-[13px] font-medium text-[var(--color-accent)] hover:underline'
      }
      onClick={() => useClientStore.getState().setPrimaryView('agents')}
    >
      {inMail ? 'Agents' : 'Review agent decisions'}
      {count > 0 && <span className="ml-1.5 tabular-nums">{count >= 100 ? '99+' : count}</span>}
    </button>
  );
}
