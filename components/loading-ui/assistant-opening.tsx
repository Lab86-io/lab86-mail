'use client';

import { X } from 'lucide-react';
import { Waiting, WaitingBar } from './waiting';

/**
 * The chat panel while its code loads. A fast load shows nothing. On a phone the
 * panel covers the page, so the way back is there from the start.
 */
export function AssistantOpening({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null;
  return (
    <div className="flex h-full flex-col">
      <div className="mx-3 mb-1 mt-2 flex shrink-0 items-center justify-between py-1.5 text-[13px]">
        <span className="font-medium text-[var(--color-text)]">Albatross</span>
        <button
          type="button"
          aria-label="Close chat"
          onClick={onClose}
          className="grid size-11 place-items-center rounded-ui text-[var(--color-text-muted)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)] focus-visible:outline-2 focus-visible:outline-[var(--color-ring)] md:size-8"
        >
          <X className="size-4" />
        </button>
      </div>
      <Waiting label="Loading the chat" className="flex min-h-0 flex-1 flex-col">
        <div className="flex h-full flex-col justify-end p-3">
          <div className="rounded-ui border border-[var(--color-border)] p-3">
            <WaitingBar className="h-3 w-40" />
            <div className="h-14" />
          </div>
        </div>
      </Waiting>
    </div>
  );
}
