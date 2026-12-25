'use client';

import type { ReactNode } from 'react';
import { memo, useEffect, useRef, useState } from 'react';
import { Steps, StepsContent, StepsTrigger } from '@/components/odysseyui/steps';
import {
  ThoughtChain,
  ThoughtChainContent,
  ThoughtChainItem,
  ThoughtChainStep,
  ThoughtChainTrigger,
} from '@/components/odysseyui/thought-chain';
import {
  rowSentence,
  settleWorkLogRows,
  shouldCollapseWorkLog,
  WORK_LOG_FOLD_MIN,
  type WorkLogRow,
  workLogHeader,
} from '@/lib/chat/work-log';
import { ShapeCard } from './shapes/shape-card';
import { TOOL_UI_RENDERED_TOOLS } from './tool-ui-part';

export type RenderRichTool = (toolName: string, output: any) => ReactNode;

export interface WorkLogProps {
  rows: WorkLogRow[];
  /** The assistant turn is over: the header says what was done, and a long block folds. */
  finished: boolean;
  /** Renders a successful show_* output with its designed component. */
  renderRich?: RenderRichTool;
}

/**
 * While the turn runs, the log lists what is done. The step that runs now is
 * the companion's line at the end of the conversation, so it is not here too.
 * After the turn, three or more good steps fold into one line.
 */
function WorkLogComponent({ rows: inputRows, finished, renderRich }: WorkLogProps) {
  const settled = settleWorkLogRows(inputRows, finished);
  const carried = finished ? null : settled.filter((row) => row.state === 'running').at(-1);
  const rows = carried ? settled.filter((row) => row !== carried) : settled;
  const header = workLogHeader(settled);
  const collapsible = shouldCollapseWorkLog(settled, finished);
  const [open, setOpen] = useState(!collapsible);
  const touchedRef = useRef(false);
  const wasCollapsibleRef = useRef(collapsible);
  useEffect(() => {
    if (collapsible && !wasCollapsibleRef.current && !touchedRef.current) setOpen(false);
    wasCollapsibleRef.current = collapsible;
  }, [collapsible]);

  if (!rows.length) return null;
  // One or two rows say everything themselves. A longer log has a line that folds it.
  const foldable = settled.length >= WORK_LOG_FOLD_MIN;
  const chain = (
    <ThoughtChain>
      {rows.map((row) => (
        <WorkLogRowView key={row.toolCallId} row={row} renderRich={renderRich} />
      ))}
    </ThoughtChain>
  );

  return (
    <Steps
      data-slot="work-log"
      className="min-w-0"
      data-work-state={header.running ? 'working' : header.failed ? 'failed' : finished ? 'finished' : 'done'}
      open={open}
      onOpenChange={(next) => {
        touchedRef.current = true;
        setOpen(next);
      }}
    >
      {foldable && (!header.running || !open) ? (
        <StepsTrigger className={header.failed ? 'text-[var(--color-danger)]' : undefined}>
          {header.text}
        </StepsTrigger>
      ) : null}
      {foldable ? (
        <StepsContent forceMount className="data-[state=closed]:hidden" bar={null}>
          {chain}
        </StepsContent>
      ) : (
        chain
      )}
    </Steps>
  );
}

export const WorkLog = memo(WorkLogComponent);
WorkLog.displayName = 'WorkLog';

function WorkLogRowView({
  row,
  renderRich,
  _isLast,
}: {
  row: WorkLogRow;
  renderRich?: RenderRichTool;
  _isLast?: boolean;
}) {
  const part = row.part;
  const rich =
    row.state === 'done' && TOOL_UI_RENDERED_TOOLS.has(row.toolName) && part.output?.ok && renderRich
      ? renderRich(row.toolName, part.output)
      : null;
  const content = rich ?? (row.shape ? <ShapeCard shape={row.shape} /> : null);
  return (
    <ThoughtChainStep
      _isLast={_isLast}
      data-tool={row.toolName}
      data-tone={row.state}
      status={row.state === 'running' ? 'active' : row.state === 'failed' ? 'failed' : 'done'}
    >
      <ThoughtChainTrigger expandable={content != null || Boolean(part.errorText)}>
        {rowSentence(row)}
      </ThoughtChainTrigger>
      <ThoughtChainContent>
        {row.state === 'failed' && part.errorText ? (
          <ThoughtChainItem>
            <span className="text-[var(--color-danger)]">{part.errorText}</span>
          </ThoughtChainItem>
        ) : null}
        {content != null ? <div className="assistant-tool-result pt-1.5">{content}</div> : null}
      </ThoughtChainContent>
    </ThoughtChainStep>
  );
}
