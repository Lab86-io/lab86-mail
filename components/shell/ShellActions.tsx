'use client';

import { Search } from 'lucide-react';
import { useState } from 'react';
import { Companion, useCompanionPose } from '@/components/companion/Companion';
import { buttonVariants } from '@/components/ui/button';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import './assistant-workspace.css';

/** The rail's one quiet door: Search. Capture moved into the floating
 * assistant launcher, so the rail no longer stacks a second Hold button.
 * `captureLabel`/`onCapture` stay accepted for callers that still pass them;
 * they render nothing. Navigation state remains owned by the shell. */
export function RailPrimaryActions({
  searchShortcut,
  onSearch,
}: {
  captureLabel?: string;
  searchShortcut: string;
  onCapture?: () => void;
  onSearch: () => void;
}) {
  return (
    <SidebarMenu className="gap-2">
      <SidebarMenuItem>
        <SidebarMenuButton
          tooltip={`Search everything (${searchShortcut} or /)`}
          aria-label={`Search everything (${searchShortcut} or slash)`}
          aria-keyshortcuts="Meta+F Control+F /"
          title={`Search everything (${searchShortcut} or /)`}
          onClick={onSearch}
          className={cn(
            buttonVariants({ variant: 'outline' }),
            'h-10 justify-start gap-2 px-2.5 text-[12.5px]',
          )}
        >
          <Search className="size-4 shrink-0 text-[var(--color-text-muted)]" aria-hidden />
          <span>Search</span>
          <span className="shell-key-hint ml-auto group-data-[collapsible=icon]:hidden" aria-hidden>
            <kbd className="control-key">{searchShortcut}</kbd>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

/** The launcher's accessible name never changes, whatever phrase is showing. */
export const ASSISTANT_LAUNCHER_NAME = 'Ask Albatross or get this off my mind';

/** One floating door for both Ask and Hold. The companion waits on it.
 * `line` is what Albatross does now, or that an answer waits; it replaces the
 * one word and never changes the accessible name. */
export function AssistantLauncher({
  placement,
  shortcut,
  line = '',
  working = false,
  failed = false,
  onOpen,
}: {
  placement: 'stacked' | 'corner';
  shortcut: string;
  line?: string;
  working?: boolean;
  /** The last reply stopped with an error, so the bird does not land. */
  failed?: boolean;
  onOpen: () => void;
}) {
  const [near, setNear] = useState(false);
  const pose = useCompanionPose({ working, listening: near, failed });
  return (
    <>
      {/* A button hides what changes inside it from a screen reader, so the news has its own place. */}
      <span role="status" className="sr-only">
        {working ? '' : line}
      </span>
      <button
        type="button"
        onClick={onOpen}
        onPointerEnter={() => setNear(true)}
        onPointerLeave={() => setNear(false)}
        onFocus={() => setNear(true)}
        onBlur={() => setNear(false)}
        title={`${ASSISTANT_LAUNCHER_NAME} (${shortcut})`}
        aria-label={ASSISTANT_LAUNCHER_NAME}
        aria-describedby={line ? 'assistant-launcher-line' : undefined}
        aria-keyshortcuts="Meta+K Control+K"
        data-assistant-launcher=""
        data-placement={placement}
        data-working={working ? 'true' : 'false'}
        className="assistant-launcher"
      >
        <Companion pose={pose} size={32} progress={0.35} />
        <span id="assistant-launcher-line" className="assistant-launcher__copy">
          {line || 'Ask'}
        </span>
        {line ? null : (
          <kbd className="control-key assistant-launcher__key shell-key-hint" aria-hidden>
            {shortcut}
          </kbd>
        )}
      </button>
    </>
  );
}
