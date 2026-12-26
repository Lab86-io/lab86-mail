import { X } from 'lucide-react';
import { Avatar } from '@/components/ui/avatar';
import { formatDate, shortFrom } from '@/lib/shared/format';
import { MessageLinesWaiting } from './waiting';

/** What the mail list already knows about a thread. */
export interface ThreadHead {
  subject?: string;
  from?: string;
  fromAddress?: string;
  senderName?: string;
  date?: number | string;
  lastDate?: number;
}

/**
 * The live store has no such thread, and a new read of the mailbox answered
 * that it holds no message of it. The text of an earlier visit must then not
 * stay in its place. A read that failed proves nothing: that text stays readable.
 */
export const threadIsGone = (
  live: { status: string; hasData: boolean },
  second: { isNew: boolean; failed: boolean; messageCount?: number },
) =>
  live.status === 'success' && !live.hasData && second.isNew && !second.failed && second.messageCount === 0;

/**
 * The server says that there is no such thread, and the only text is from an
 * earlier read. That text proves nothing, so the second read runs again.
 */
export const mustReadAgain = (
  live: { status: string; hasData: boolean },
  second: { hasData: boolean; isNew: boolean },
) => live.status === 'success' && !live.hasData && second.hasData && !second.isNew;

/** The key of a thread's head. The list writes it at the tap, and the reader reads it. */
export const threadHeadKey = (account: string, threadId: string) => `thread-head:${account}:${threadId}`;

/**
 * An opening thread. The list already showed the subject and the sender, so
 * they stay on the screen, in the place where the reader keeps them. Only the
 * message itself is still on its way.
 */
export function ThreadOpening({ head, onClose }: { head?: ThreadHead; onClose: () => void }) {
  const sender = head ? head.senderName || shortFrom(head.from || head.fromAddress || '') : '';
  return (
    <>
      <div className="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--color-border)] px-3">
        {head?.subject ? (
          <h1
            title={head.subject}
            className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold leading-tight tracking-[-0.01em]"
          >
            {head.subject}
          </h1>
        ) : (
          <span className="flex-1" />
        )}
        <button
          type="button"
          aria-label="Close"
          onClick={onClose}
          className="grid size-8 place-items-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)] focus-visible:outline-2 focus-visible:outline-[var(--color-ring)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <div className="flex-1 px-5 pt-4">
        <div className="mt-2 grid grid-cols-[30px_1fr_auto] items-center gap-3 border-b border-[var(--color-border)] py-2.5">
          {sender ? (
            <>
              <Avatar name={sender} size={26} />
              <span className="truncate font-display text-[13px] font-semibold text-[var(--color-text)]">
                {sender}
              </span>
              <span className="min-h-7 px-2 py-1 text-[11px] text-[var(--color-text-faint)]">
                {formatDate(head?.lastDate ?? head?.date)}
              </span>
            </>
          ) : (
            <span className="col-span-3 min-h-7" />
          )}
        </div>
        <MessageLinesWaiting />
      </div>
    </>
  );
}
