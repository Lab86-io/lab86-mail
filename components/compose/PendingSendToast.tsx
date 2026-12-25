'use client';

import { Ellipsis, Send, Undo2 } from 'lucide-react';
import { ItemMenu } from '@/components/item-actions/ItemMenu';
import { useClientStore } from '@/lib/client-state';
import { failedSendSubject } from '@/lib/item-actions/subjects';
import { QUICK_SEARCH_QUERIES } from '@/lib/mail/search/constants';
import type { DurablePendingSend } from './PendingSendProvider';

/** "Restore draft" opens the message again, and the user sends it from there. */
const TOAST_BUTTONS = ['send_again', 'discard', 'open_mail'] as const;

/** The server deletes the record of a send after 7 days. After that, no record proves nothing. */
const NO_RECORD_IS_PROOF_MS = 6 * 24 * 3_600_000;

/** The only place that says if the message went out. */
function openSent() {
  const store = useClientStore.getState();
  // The list can show other accounts than the one that sent this message.
  store.setAccountFilter([]);
  store.setQuery(QUICK_SEARCH_QUERIES.sent);
  store.setSelectedThread(null);
  store.setPrimaryView('mail');
}

export function PendingSendToast({
  record,
  now,
  cancelling,
  onUndo,
  onRestore,
}: {
  record: DurablePendingSend;
  now: number;
  cancelling: boolean;
  onUndo: () => void;
  onRestore: () => void;
}) {
  const remaining = Math.max(0, record.fireAt - now);
  const seconds = Math.ceil(remaining / 1_000);
  const preparing = record.status === 'preparing';
  // The time is over and nobody confirmed it. It can be out, so the next step is to look, and not to send again.
  const unconfirmed = record.status === 'unknown' && seconds === 0;
  // The request stopped before the server got it, for example at a reload. The
  // draft comes back through Undo: that also stops a request that arrives late.
  const neverArrived = unconfirmed && Boolean(record.notHeld) && now - record.fireAt < NO_RECORD_IS_PROOF_MS;
  const uncertain = unconfirmed && !neverArrived;
  const canUndo =
    !unconfirmed &&
    (preparing ||
      ((record.status === 'pending' || record.status === 'unknown') &&
        (seconds > 0 || record.id.startsWith('outbox:'))));
  const recoverable = record.status === 'failed' || record.status === 'cancelled';
  const progress = Math.min(1, remaining / Math.max(1, record.undoSeconds * 1_000));
  const label = cancelling
    ? 'Cancelling send…'
    : preparing
      ? 'Preparing send…'
      : canUndo
        ? 'Ready to send'
        : recoverable
          ? record.status === 'failed'
            ? 'Send failed'
            : 'Send cancelled'
          : neverArrived
            ? 'Not sent. The server did not get this message.'
            : uncertain
              ? 'Not confirmed. It can be sent already.'
              : 'Confirming send…';

  return (
    <section
      aria-label={`Send status: ${record.draft.subject || 'Message'}`}
      className="pointer-events-auto flex items-center gap-3 rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-3 shadow-xl"
    >
      <div className="relative grid size-10 shrink-0 place-items-center text-[var(--color-accent)]">
        {canUndo ? (
          <>
            <svg viewBox="0 0 40 40" className="absolute inset-0 size-10 -rotate-90" aria-hidden="true">
              <circle
                cx="20"
                cy="20"
                r="17"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                opacity="0.15"
              />
              <circle
                cx="20"
                cy="20"
                r="17"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                pathLength="1"
                strokeDasharray="1"
                strokeDashoffset={1 - progress}
                strokeLinecap="round"
              />
            </svg>
            <span
              role="timer"
              aria-label={`Sending in ${seconds} seconds`}
              className="font-mono text-[11px] font-medium tabular-nums"
            >
              {seconds >= 60
                ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
                : `${seconds}s`}
            </span>
          </>
        ) : recoverable || neverArrived ? (
          <Undo2 className="size-4" aria-hidden="true" />
        ) : (
          <Send className="size-4" aria-hidden="true" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <p role="status" className="text-[12.5px] font-medium text-[var(--color-text)]">
          {label}
        </p>
        <p className="truncate text-[11px] text-[var(--color-text-muted)]" title={record.draft.subject}>
          {record.draft.subject || record.draft.to || 'Your message'}
        </p>
      </div>
      {canUndo || cancelling ? (
        <button
          type="button"
          disabled={cancelling}
          onClick={onUndo}
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] px-3 text-[12px] font-medium text-[var(--color-text)] shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-accent)] disabled:opacity-60"
        >
          {cancelling ? 'Undoing…' : 'Undo send'}
        </button>
      ) : recoverable || unconfirmed ? (
        <>
          <button
            type="button"
            onClick={neverArrived ? onUndo : uncertain ? openSent : onRestore}
            className="h-9 shrink-0 rounded-lg border border-[var(--color-control-border)] px-3 text-[12px] font-medium text-[var(--color-text)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
          >
            {uncertain ? 'Check Sent' : 'Restore draft'}
          </button>
          {record.status !== 'cancelled' ? (
            <ItemMenu
              item={failedSendSubject({
                id: record.id,
                subject: record.draft.subject,
                to: record.draft.to,
                account: record.draft.account,
                uncertain,
              })}
              exclude={TOAST_BUTTONS}
              trigger={
                <button
                  type="button"
                  aria-label="More actions for this message"
                  className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-control)] text-[var(--color-text-muted)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)] focus-visible:outline-2 focus-visible:outline-[var(--color-accent)]"
                >
                  <Ellipsis className="size-4" aria-hidden />
                </button>
              }
            />
          ) : null}
        </>
      ) : null}
    </section>
  );
}
