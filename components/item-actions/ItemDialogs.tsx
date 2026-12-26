'use client';

// The two dialogs of the item actions. Both show the exact item first. One
// asks before an answer goes to another person. The other gives the item to
// Albatross with an instruction that the user can change. A list mounts one
// ItemDialogHost for all of its rows.

import { useEffect, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { askAboutItem } from '@/lib/item-actions/attach';
import type { ItemAction, ItemKind, ItemSubject } from '@/lib/item-actions/contract';
import { DELEGATION_PROMISE, INSTRUCTION_MAX, proposedInstruction } from '@/lib/item-actions/delegation';
import { SERIES_NOTE, safeTimeZone } from '@/lib/obligations/labels';
import { todayRowLine } from '@/lib/obligations/today-page';

/** "Tuesday, November 3, 2:00 PM": the whole date, so the user confirms the right day. */
export function eventTime(startAt: number, timezone?: string) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: safeTimeZone(timezone),
  }).format(startAt);
}

/** The item as the user knows it: its title, then who and when. */
function ItemCard({ item, timezone }: { item: ItemSubject; timezone?: string }) {
  const from = item.from && item.from !== item.title ? item.from : '';
  return (
    <div
      data-item-card
      className="min-w-0 rounded-ui border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3.5 py-3"
    >
      <p className="line-clamp-3 text-pretty font-display text-[15px] font-medium leading-snug text-[var(--color-text)]">
        {todayRowLine(item.title)}
      </p>
      {item.startAt ? (
        <p className="mt-1 text-[13px] text-[var(--color-text)]">{eventTime(item.startAt, timezone)}</p>
      ) : null}
      {from || item.place ? (
        <p className="mt-0.5 truncate text-[13px] text-[var(--color-text-muted)]">
          {from ? `From ${from}` : item.place}
        </p>
      ) : null}
    </div>
  );
}

const ANSWERS: Partial<Record<ItemAction['id'], string>> = {
  accept: 'Accept this invitation?',
  maybe: 'Answer maybe?',
  decline: 'Decline this invitation?',
  discard: 'Discard this draft?',
};

/** Who gets an answer to an invitation, and for which dates. A name alone does not say which person. */
export function answerNote(item: Pick<ItemSubject, 'from' | 'email' | 'obligationId'>): string {
  const address = item.email && item.email !== item.from ? ` (${item.email})` : '';
  const who = item.from ? `${item.from}${address} and the calendar get` : 'The organizer gets';
  const note = `${who} your answer at once. It has no Undo.`;
  return item.obligationId ? `${note} ${SERIES_NOTE}` : note;
}

export function ConfirmItemDialog({
  item,
  action,
  timezone,
  busy = false,
  error,
  onConfirm,
  onClose,
}: {
  item: ItemSubject;
  action: ItemAction;
  timezone?: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-item-confirm={action.id} className="sm:max-w-md">
        <DialogHeader className="text-left">
          <DialogTitle>{ANSWERS[action.id] ?? `${action.label}?`}</DialogTitle>
          <DialogDescription>
            {action.effect === 'leaves' ? answerNote(item) : 'This has no Undo.'}
          </DialogDescription>
        </DialogHeader>
        <ItemCard item={item} timezone={timezone} />
        {error ? (
          <p role="alert" className="text-[13px] text-[var(--color-danger)]">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" className="pointer-coarse:h-11" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant={action.danger ? 'destructive' : 'default'}
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? 'Sending…' : action.label}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Albatross already works on these. New background work beside it would do the
 * same thing two times, so the instruction goes to Ask.
 */
const IN_WORK: ReadonlySet<ItemKind> = new Set(['approval', 'question', 'agent_result']);

export function DelegateDialog({
  item,
  timezone,
  busy = false,
  error,
  onStart,
  onAsk,
  onClose,
}: {
  item: ItemSubject;
  timezone?: string;
  busy?: boolean;
  error?: string | null;
  /** Background work, after the user confirmed the instruction. */
  onStart: (instruction: string) => void;
  /** The same instruction in Ask, with the item attached. */
  onAsk: (instruction: string) => void;
  onClose: () => void;
}) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(() => proposedInstruction(item));
  const instruction = text.trim();
  const canStart = !IN_WORK.has(item.kind);
  const submit = canStart ? onStart : onAsk;
  // The caret goes to the end: the user adds to the instruction more than they replace it.
  useEffect(() => {
    const node = field.current;
    node?.setSelectionRange?.(node.value.length, node.value.length);
  }, []);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        data-item-delegate={item.kind}
        className="sm:max-w-lg"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          field.current?.focus();
        }}
      >
        <DialogHeader className="text-left">
          <DialogTitle>Ask Albatross to handle it</DialogTitle>
          <DialogDescription>{DELEGATION_PROMISE}</DialogDescription>
        </DialogHeader>
        <ItemCard item={item} timezone={timezone} />
        <div>
          <label htmlFor={id} className="mb-1.5 block text-[13px] font-medium text-[var(--color-text)]">
            What to do
          </label>
          <Textarea
            id={id}
            ref={field}
            value={text}
            maxLength={INSTRUCTION_MAX}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || busy || !instruction) return;
              event.preventDefault();
              submit(instruction);
            }}
            className="min-h-20 leading-relaxed"
          />
        </div>
        {error ? (
          <p role="alert" className="text-[13px] text-[var(--color-danger)]">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          {canStart ? (
            <Button
              variant="ghost"
              className="pointer-coarse:h-11"
              disabled={busy || !instruction}
              onClick={() => onAsk(instruction)}
            >
              Talk it through in Ask
            </Button>
          ) : null}
          <Button
            className="pointer-coarse:h-11"
            disabled={busy || !instruction}
            onClick={() => submit(instruction)}
          >
            {canStart ? (busy ? 'Starting…' : 'Start work') : 'Ask'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export interface ItemDialogRequest {
  item: ItemSubject;
  action: ItemAction;
}

/** The dialog of the action that waits for the user, with its progress and its error. */
export function ItemDialogHost({
  request,
  timezone,
  onConfirm,
  onClose,
}: {
  request: ItemDialogRequest | null;
  timezone?: string;
  /** Runs the action. The answer is the line that says why it failed, or null. */
  onConfirm: (request: ItemDialogRequest, instruction?: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!request) return null;
  const close = () => {
    // A request that runs keeps its dialog, so its answer has a place.
    if (busy) return;
    setError(null);
    onClose();
  };
  const confirm = async (instruction?: string) => {
    setBusy(true);
    setError(null);
    const failure = await onConfirm(request, instruction);
    setBusy(false);
    if (failure) setError(failure);
    else onClose();
  };
  const shared = { item: request.item, timezone, busy, error, onClose: close };
  return request.action.id === 'ask' ? (
    <DelegateDialog
      {...shared}
      onStart={(instruction) => void confirm(instruction)}
      onAsk={(instruction) => {
        askAboutItem(request.item, instruction);
        close();
      }}
    />
  ) : (
    <ConfirmItemDialog {...shared} action={request.action} onConfirm={() => void confirm()} />
  );
}
