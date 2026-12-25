import { Bell, FileText, MailCheck, MessageCircle, PanelLeft, Search } from 'lucide-react';
import { BriefSkeleton } from '@/components/report/BriefSkeleton';
import { CalendarWaiting, MailWaiting, PageWaiting } from './waiting';
import '../shell/assistant-workspace.css';
import './shell-frame.css';

const ROWS = [
  { view: 'today', label: 'Home', Icon: FileText },
  { view: 'mail', label: 'Inbox', Icon: MailCheck },
  { view: 'chat', label: 'Ask', Icon: MessageCircle },
] as const;

/**
 * The app before its code arrives: the rail and the page, in the HTML of the
 * first answer. The shell then takes the same place, so nothing moves. It is a
 * picture and not a control, so a screen reader hears one line.
 */
export function ShellFrame() {
  return (
    <div className="shell-frame app-paper bg-[var(--color-bg)]" data-shell-frame>
      <p role="status" className="sr-only">
        Albatross opens.
      </p>
      <div aria-hidden className="shell-frame__rail rail-wash font-display">
        <div className="flex flex-col gap-3 p-2">
          <div className="flex items-center justify-between gap-2 px-1 pt-1">
            <span className="whitespace-nowrap">
              <span className="block text-[17px] font-semibold leading-none tracking-tight text-[var(--color-text)]">
                Albatross
              </span>
              <span className="mt-0.5 block text-[10.5px] leading-none text-[var(--color-text-faint)]">
                by Lab86
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-1 text-[var(--color-text-muted)]">
              <span className="grid size-8 place-items-center">
                <Bell className="size-4" />
              </span>
              <span className="grid size-8 place-items-center">
                <PanelLeft className="size-4" />
              </span>
            </span>
          </div>
          <div className="corner-smooth flex h-10 items-center gap-2 rounded-[var(--radius-control)] border border-[var(--color-control-border)] bg-[var(--color-control)] px-2.5 text-[12.5px] font-medium text-[var(--color-text)]">
            <Search className="size-4 shrink-0 text-[var(--color-text-muted)]" />
            Search
          </div>
        </div>
        <div className="flex flex-col p-2 text-[var(--color-text)]">
          <div className="flex flex-col gap-1">
            {ROWS.map(({ view, label, Icon }) => (
              <div key={view} className={`shell-frame__row shell-frame__row--${view}`}>
                <Icon className="size-4 shrink-0" />
                {label}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="relative flex h-dvh min-w-0 flex-1 flex-col overflow-hidden">
        <div className="workspace-panel flex-col">
          <div
            aria-hidden
            className="shell-frame__bar flex shrink-0 items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-1 text-sm"
          >
            <span className="grid size-11 shrink-0 place-items-center text-[var(--color-text-muted)]">
              <PanelLeft className="size-4" />
            </span>
            <span className="flex h-11 items-center gap-2 px-3 font-medium text-[var(--color-text-muted)]">
              <Search className="size-4 shrink-0" />
              Search Albatross
            </span>
          </div>
          <div aria-hidden className="shell-frame__view shell-frame__view--today">
            <BriefSkeleton masthead />
          </div>
          <div aria-hidden className="shell-frame__view shell-frame__view--mail">
            <MailWaiting />
          </div>
          <div aria-hidden className="shell-frame__view shell-frame__view--calendar">
            <CalendarWaiting />
          </div>
          <div aria-hidden className="shell-frame__view shell-frame__view--page">
            <PageWaiting />
          </div>
        </div>
      </div>
    </div>
  );
}
