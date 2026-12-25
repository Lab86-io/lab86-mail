'use client';

// Adapted from Odyssey UI; see README.md for upstream source and local changes.

import { useControllableState } from '@radix-ui/react-use-controllable-state';
import { Check, ChevronDown, Circle, CircleAlert } from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import React, { createContext, useContext } from 'react';
import { RevealDot } from '@/components/ai-elements/reveal-dot';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';
import { ShimmerText } from './text-shimmer';

export type ThoughtChainStatus = 'done' | 'active' | 'pending' | 'failed';
type Status = ThoughtChainStatus;

type StepContextType = {
  open: boolean;
  setOpen: React.Dispatch<React.SetStateAction<boolean>>;
  status: Status;
};

const StepContext = createContext<StepContextType | null>(null);

const labelStyles: Record<Status, string> = {
  failed: 'text-[var(--color-danger)]',
  done: 'text-muted-foreground',
  active: 'text-foreground',
  pending: 'text-muted-foreground',
};

/** One small mark per step. A list of many steps stays quiet. */
function StatusIcon({ status }: { status: Status }) {
  if (status === 'failed') return <CircleAlert className="size-3.5 text-[var(--color-danger)]" />;
  if (status === 'done') return <Check className="size-3.5 text-[var(--color-success)]" strokeWidth={2.5} />;
  if (status === 'active') return <RevealDot />;
  return <Circle className="size-2 text-muted-foreground" />;
}

export function ThoughtChain({ children, ...props }: React.ComponentProps<'div'>) {
  const steps = React.Children.toArray(children);
  const total = steps.length;

  return (
    <div data-slot="thought-chain" {...props}>
      {steps.map((step, index) =>
        React.isValidElement(step)
          ? React.cloneElement(step as React.ReactElement<{ _isLast?: boolean }>, {
              _isLast: index === total - 1,
            })
          : step,
      )}
    </div>
  );
}

export function ThoughtChainStep({
  children,
  status = 'pending',
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  _isLast = false,
  className,
  ...props
}: {
  children: React.ReactNode;
  status?: Status;
  defaultOpen?: boolean;
  _isLast?: boolean;
} & React.ComponentProps<typeof Collapsible>) {
  const [open, setOpen] = useControllableState({
    prop: controlledOpen,
    defaultProp: defaultOpen,
    onChange: onOpenChange,
  });

  return (
    <StepContext.Provider value={{ open, setOpen, status }}>
      <Collapsible
        data-slot="thought-chain-step"
        data-status={status}
        open={open}
        onOpenChange={setOpen}
        className={className}
        {...props}
      >
        <div className="flex min-w-0 gap-2">
          <span className="flex h-5 w-4 shrink-0 items-center justify-center">
            <StatusIcon status={status} />
          </span>
          <div className={cn('min-w-0 flex-1', !_isLast && 'pb-1.5')}>{children}</div>
        </div>
      </Collapsible>
    </StepContext.Provider>
  );
}

export function ThoughtChainTrigger({
  children,
  expandable = true,
}: {
  children: React.ReactNode;
  expandable?: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const { open, status } = useContext(StepContext)!;

  return (
    <CollapsibleTrigger
      disabled={!expandable}
      className="flex min-h-5 w-full min-w-0 cursor-pointer select-none flex-wrap items-center gap-1.5 rounded-sm text-left focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-default"
    >
      <span className={cn('min-w-0 break-words text-[13px] leading-5', labelStyles[status])}>
        {status === 'active' ? (
          typeof children === 'string' ? (
            <ShimmerText text={children} />
          ) : (
            children
          )
        ) : (
          children
        )}
      </span>

      {expandable && (
        <motion.span
          animate={{ rotate: open ? 180 : 0 }}
          transition={{ duration: reduceMotion ? 0 : 0.2, ease: 'easeInOut' }}
          className="flex items-center text-muted-foreground"
        >
          <ChevronDown className="size-3.5" />
        </motion.span>
      )}
      <span className="sr-only">
        {{ done: 'Done', failed: 'Failed', pending: 'Pending', active: 'In progress' }[status]}
      </span>
    </CollapsibleTrigger>
  );
}

export function ThoughtChainContent({ children }: { children: React.ReactNode }) {
  const { open } = useContext(StepContext)!;
  const reduceMotion = useReducedMotion();

  return (
    <CollapsibleContent forceMount>
      <motion.div
        initial={false}
        animate={{ opacity: open ? 1 : 0, height: open ? 'auto' : 0 }}
        transition={{ duration: reduceMotion ? 0 : 0.22, ease: 'easeInOut' }}
        className="overflow-hidden"
        aria-hidden={!open}
        inert={!open}
      >
        <div className="mt-1 pl-0.5">{children}</div>
      </motion.div>
    </CollapsibleContent>
  );
}

export function ThoughtChainItem({ children }: { children: React.ReactNode }) {
  const reduceMotion = useReducedMotion();
  return (
    <motion.div
      initial={reduceMotion ? false : { opacity: 0, y: -4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.3, ease: 'easeOut' }}
      className="flex items-start gap-2 py-1.25"
    >
      <span className="mt-1.75 size-1 shrink-0 rounded-full bg-border" />
      <span className="text-[12px] leading-[1.55] text-muted-foreground">{children}</span>
    </motion.div>
  );
}
