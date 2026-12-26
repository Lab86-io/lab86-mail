'use client';

import type { ReactNode } from 'react';
import { Companion, useCompanionPose } from '@/components/companion/Companion';
import { ShimmerText } from '@/components/odysseyui/text-shimmer';
import { type AssistantStatus, assistantWorks } from '@/components/shell/assistant-status';
import { Button } from '@/components/ui/button';

// The end of the conversation. The companion stands here after the last reply.
// While Albatross works it flies, and the line beside it says what happens
// now. A stopped reply gives its reason here, with the way to go on.

export function stoppedReason(message: string): string {
  return /network|fetch|connection|terminated/i.test(message)
    ? 'The connection stopped. Continue checks the saved work first.'
    : message;
}

export function AssistantTail({
  status,
  error,
  onContinue,
  continueLabel = 'Continue',
  action,
  runWorks = false,
}: {
  status: AssistantStatus;
  error?: Error | null;
  onContinue: () => void;
  /** The word on that button. */
  continueLabel?: string;
  /** What you can do with the last reply. It shows when the reply is complete. */
  action?: ReactNode;
  /** A run works in this thread. Its own card says on what. */
  runWorks?: boolean;
}) {
  const working = assistantWorks(status);
  const pose = useCompanionPose({
    working: working || runWorks,
    listening: status.phase === 'asking',
    failed: status.phase === 'error',
  });
  return (
    <div className="assistant-tail" data-phase={status.phase}>
      <Companion pose={pose} size={36} className="assistant-tail__bird" />
      {/* Always mounted, so a screen reader hears each change. */}
      <span role="status" className="assistant-tail__line">
        {status.text ? <ShimmerText key={status.text} text={status.text} duration={1.8} /> : null}
        {status.phase === 'writing' ? <span className="sr-only">Writing</span> : null}
        {status.phase === 'asking' ? <span className="sr-only">Albatross waits for your answer</span> : null}
      </span>
      {error && !working ? (
        <div role="alert" className="assistant-tail__error">
          <p>{stoppedReason(error.message)}</p>
          <Button type="button" variant="outline" size="sm" onClick={onContinue}>
            {continueLabel}
          </Button>
        </div>
      ) : status.phase === 'idle' && action ? (
        <div className="assistant-tail__action">{action}</div>
      ) : null}
    </div>
  );
}
