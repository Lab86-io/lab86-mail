'use client';

import {
  CalendarDays,
  ChevronDown,
  CircleCheck,
  FileText,
  GitBranch,
  GitPullRequest,
  Hash,
  KeyRound,
  type LucideIcon,
  Mail,
  Mic,
  SquareKanban,
} from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';
import { ApprovalDecisionPills, useApprovalView } from '@/components/albatross/ApprovalDecision';
import { ItemActionBar, type RunItemAction } from '@/components/item-actions/ItemActionBar';
import { ItemResult } from '@/components/item-actions/ItemActions';
import type { NotificationItem } from '@/components/notifications/model';
import { Avatar } from '@/components/ui/avatar';
import { type ApprovalView, approvalRowLine } from '@/lib/albatross/approval-decision';
import type { ItemAction } from '@/lib/item-actions/contract';
import {
  OBLIGATION_SOURCE_LABELS,
  type ObligationSource,
  type ObligationView,
} from '@/lib/obligations/contract';
import type { NeedsYouEntry, NeedsYouGroup } from '@/lib/obligations/groups';
import { isClosedObligation } from '@/lib/obligations/groups';
import {
  agoLabel,
  type DueLabel,
  type DueTone,
  dueLabel,
  rowLeadKind,
  spacedCode,
  whenLabel,
} from '@/lib/obligations/labels';
import { todayRowLine } from '@/lib/obligations/today-page';
import { cn } from '@/lib/utils';

export type NeedsYouListEntry = NeedsYouEntry<NotificationItem>;

const DUE_TONE: Record<DueTone, string> = {
  plain: 'text-[var(--color-text-muted)]',
  // Time is short: the same colour on Home, on the page, and in the detail.
  today: 'font-medium text-[var(--color-accent-2)]',
  hot: 'font-medium text-[var(--color-accent-2)]',
  done: 'font-medium text-[var(--color-success)]',
};

/** One monochrome glyph for each source. Never a logo. */
const SOURCE_GLYPHS: Record<ObligationSource, LucideIcon> = {
  mail: Mail,
  slack: Hash,
  atlassian: SquareKanban,
  granola: Mic,
  drive: FileText,
  github: GitPullRequest,
  bitbucket: GitBranch,
  calendar: CalendarDays,
};

/** The round source mark: a glyph in the control color. The size follows the avatar beside it. */
export function SourceGlyph({
  source,
  size = 28,
  glyph,
  className,
}: {
  source: ObligationSource;
  size?: number;
  /** The size of the glyph, when half of `size` is too small to read. */
  glyph?: number;
  className?: string;
}) {
  const Glyph = SOURCE_GLYPHS[source] ?? Mail;
  return (
    <span
      aria-hidden
      data-needs-you-glyph={source}
      className={cn(
        'grid shrink-0 place-items-center rounded-full border border-[var(--color-avatar-ring)] bg-[var(--color-control)] text-[var(--color-text-muted)]',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <Glyph style={{ width: glyph ?? size / 2, height: glyph ?? size / 2 }} />
    </span>
  );
}

/** The lead of one obligation: initials for a person, a source glyph for a system, a key for a code. */
export function ObligationLead({
  obligation,
  size = 28,
  className,
}: {
  obligation: ObligationView;
  size?: number;
  className?: string;
}) {
  const kind = rowLeadKind(obligation);
  if (kind === 'code') {
    return (
      <span
        aria-hidden
        className={cn(
          'grid shrink-0 place-items-center rounded-full border border-[var(--color-avatar-ring)] bg-[var(--color-control)] text-[var(--color-text-muted)]',
          className,
        )}
        style={{ width: size, height: size }}
      >
        <KeyRound style={{ width: size / 2, height: size / 2 }} />
      </span>
    );
  }
  if (kind === 'glyph') return <SourceGlyph source={obligation.source} size={size} className={className} />;
  return <Avatar name={obligation.asker} size={size} className={className} />;
}

/** The round lead of a row: initials for a person, a glyph for a code, a source, or an Albatross. */
export function RowLead({ entry }: { entry: NeedsYouListEntry }) {
  if (entry.type === 'albatross') {
    return (
      <span
        aria-hidden
        className="mt-px grid size-7 shrink-0 place-items-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]"
      >
        <CircleCheck className="size-[15px]" />
      </span>
    );
  }
  return <ObligationLead obligation={entry.obligation} className="mt-px" />;
}

function albatrossDue(item: NotificationItem): DueLabel {
  if (item.kind === 'checkin') return { text: 'Today', tone: 'today' };
  return { text: 'Your turn', tone: 'plain' };
}

/** The words of one row, so the row and the tests agree. An approval row says what goes out and to whom. */
export function rowWords(entry: NeedsYouListEntry, now: number, timezone: string, approval?: ApprovalView) {
  if (entry.type === 'albatross') {
    const { item } = entry;
    const when = item.createdAt ? whenLabel(item.createdAt, now, timezone) : '';
    if (approval)
      return {
        name: item.title,
        place: '',
        line: approval.line ?? approvalRowLine(item.body),
        when,
        due: { text: approval.word, tone: approval.tone } as DueLabel,
      };
    return {
      name: item.kind === 'checkin' ? 'Daily check-in' : item.context.replace(/ · you put this down$/, ''),
      place: '',
      line: item.title,
      when,
      due: albatrossDue(item),
    };
  }
  const { obligation } = entry;
  const closed = isClosedObligation(obligation);
  return {
    name: obligation.asker,
    place: placeWord(obligation),
    line: obligation.kind === 'code' && closed ? 'Verification code.' : todayRowLine(obligation.title),
    when:
      obligation.kind === 'code' && !closed
        ? agoLabel(obligation.createdAt, now)
        : whenLabel(obligation.createdAt, now, timezone),
    due: dueLabel(obligation, now, timezone),
  };
}

/**
 * The mark on the avatar names the source, so the words name only the place,
 * and not when the row already says it: "Answer the invitation: Standup".
 */
function placeWord({ sourceLabel, asker, title }: ObligationView) {
  const place = sourceLabel?.trim();
  return place && place !== asker && !title.includes(place) ? place : '';
}

export interface NeedsYouRowProps {
  entry: NeedsYouListEntry;
  now: number;
  timezone: string;
  selected: boolean;
  /** The one row in the tab order. */
  focusable: boolean;
  copied?: boolean;
  busy?: boolean;
  onOpen: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  /** What the user can do here, best first (lib/item-actions). */
  actions?: readonly ItemAction[];
  onAction?: RunItemAction;
  /** What just happened, in place of the actions: "Done", "Put off", "Accepted". */
  resultWord?: string;
  /** Undo beside that word, while the window is open. An answer that went out has none. */
  onUndo?: () => void;
  /** No side padding: the row sits in a measure that already has its inset (the Home list). */
  flush?: boolean;
  /** The Home list: larger words, and the actions at the right of a wide row or under a narrow one. */
  home?: boolean;
  /** How many more items this row stands for: notices of one sender, or one matter in more places. */
  bundled?: number;
  /** Something under the row belongs to it, and draws the line. */
  undivided?: boolean;
  /** The first row of the Home list: only its first action has the solid fill. */
  lead?: boolean;
  /** A row of the Home list that is not due today: its first action stays neutral. */
  quiet?: boolean;
  registerRef: (node: HTMLButtonElement | null) => void;
}

const FULL_DAYS: Record<string, string> = {
  Mon: 'Monday',
  Tue: 'Tuesday',
  Wed: 'Wednesday',
  Thu: 'Thursday',
  Fri: 'Friday',
  Sat: 'Saturday',
  Sun: 'Sunday',
};

/** A due word alone asks the reader to guess: "Fri" reads "Due Fri"; an invitation says when it starts. */
export function dueSentenceWord(obligation: Pick<ObligationView, 'kind'>, text: string): string {
  if (obligation.kind === 'code' && /^\d/.test(text)) return `Expires in ${text}`;
  if (!text || obligation.kind === 'code' || obligation.kind === 'waiting' || /^(over|past)/i.test(text))
    return text;
  // A change is news about a time. Nobody owes it.
  if (obligation.kind === 'change') return text.replace(/^(Today|Tomorrow) /, '$1, ');
  const word = /^(Today|Tomorrow|Yesterday|Soon|Later)\b/.test(text)
    ? text.charAt(0).toLowerCase() + text.slice(1)
    : (FULL_DAYS[text] ?? text);
  const when = word.replace(/^(today|tomorrow|yesterday) /, '$1, ');
  // A preparation without a time is due on a day. The event itself starts at a time.
  const starts = obligation.kind === 'rsvp' || (obligation.kind === 'prepare' && /\d:\d\d/.test(text));
  return `${starts ? 'Starts' : 'Due'} ${when}`;
}

/** A row that stands for more items: notices of one sender, or one matter in more than one place. */
export function joinedWords(entry: NeedsYouListEntry, more: number) {
  if (entry.type !== 'obligation' || entry.obligation.kind === 'change') return `${more + 1} notices`;
  return `${OBLIGATION_SOURCE_LABELS[entry.obligation.source]} and ${more} more`;
}

export function NeedsYouRow({
  entry,
  now,
  timezone,
  selected,
  focusable,
  copied,
  busy,
  onOpen,
  onKeyDown,
  actions = [],
  onAction,
  resultWord,
  onUndo,
  flush,
  home,
  bundled = 0,
  lead,
  quiet,
  registerRef,
  undivided = false,
}: NeedsYouRowProps) {
  const approval = entry.type === 'albatross' ? entry.item.approval : undefined;
  const approvalView = useApprovalView(approval);
  const words = rowWords(entry, now, timezone, approvalView);
  const obligation = entry.type === 'obligation' ? entry.obligation : null;
  const closed = obligation ? isClosedObligation(obligation) : false;
  const code = obligation?.kind === 'code' && !closed ? obligation.code : null;
  const reason = home && lead && !closed && obligation?.kind !== 'code' ? obligation?.why?.trim() : '';
  const result = resultWord ?? (onUndo && closed ? words.due.text : undefined);
  const { due } = words;
  const urgent = obligation?.pushLevel === 'time_sensitive' && !closed;
  const dueWord = obligation && !closed ? dueSentenceWord(obligation, due.text) : due.text;
  const decides = Boolean(approval && approvalView?.canDecide);
  const place = bundled > 0 ? joinedWords(entry, bundled) : words.place;
  // The mark on the picture names the place already. A screen reader still hears it.
  const marked = Boolean(obligation && obligation.source !== 'mail' && rowLeadKind(obligation) === 'person');
  const showsActions = !result && !closed && Boolean(onAction) && actions.length > 0;
  // A code never goes into a label that a screen reader or a log can keep.
  const name = obligation?.kind === 'code' ? 'sign-in code' : words.line;
  const dueLine = result ? null : dueWord ? (
    <span
      data-needs-you-due
      className={cn('whitespace-nowrap', urgent && due.tone === 'plain' ? DUE_TONE.hot : DUE_TONE[due.tone])}
    >
      {dueWord}
      {due.sub && !home && obligation?.kind !== 'code' ? ` ${due.sub}` : ''}
    </span>
  ) : urgent ? (
    <span data-needs-you-due className="whitespace-nowrap font-medium text-[var(--color-accent-2)]">
      Urgent today
    </span>
  ) : null;
  return (
    <li
      data-needs-you-row={entry.id}
      className={cn(
        'group relative border-[var(--color-list-divider,var(--color-border))]',
        !undivided && 'border-b',
      )}
    >
      <button
        type="button"
        ref={registerRef}
        tabIndex={focusable ? 0 : -1}
        aria-current={selected ? 'true' : undefined}
        onClick={onOpen}
        onKeyDown={onKeyDown}
        className={cn(
          'grid w-full items-start gap-x-3 text-left transition-colors hover:bg-[var(--color-hover-soft)] focus-visible:rounded-ui focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-ring)]',
          home
            ? cn(
                'grid-cols-[32px_minmax(0,1fr)] pb-1.5 pt-2.5 @[560px]:py-2.5',
                decides ? '@[560px]:pr-[268px]' : '@[560px]:pr-[192px]',
              )
            : 'grid-cols-[28px_minmax(0,1fr)] py-[11px]',
          flush ? 'px-0' : 'px-5',
          selected && 'bg-[var(--color-selected-soft)]',
          closed && 'opacity-[0.72]',
        )}
      >
        <span className="relative">
          <RowLead entry={entry} />
          {obligation && marked ? (
            <SourceGlyph
              source={obligation.source}
              size={18}
              glyph={10}
              className="absolute -bottom-[5px] -right-[7px] border-2 border-[var(--color-content)] bg-[color-mix(in_oklab,var(--color-text)_10%,var(--color-content))]"
            />
          ) : null}
        </span>
        <span className="min-w-0">
          <span
            className={cn(
              'flex min-w-0 items-baseline gap-x-2 leading-[18px]',
              home
                ? 'flex-wrap text-[13px]'
                : // The actions sit at the end of this line. The title under it has the whole width.
                  cn('text-[12px]', showsActions && 'min-h-7 items-center pr-[158px] pointer-coarse:pr-0'),
            )}
          >
            <span
              className={cn(
                'max-w-[75%] shrink-0 truncate',
                home
                  ? 'font-medium text-[color-mix(in_oklab,var(--color-text)_82%,var(--color-content))]'
                  : 'font-display text-[14px] font-medium text-[var(--color-text)]',
              )}
            >
              {words.name}
            </span>
            {place ? (
              <span
                data-needs-you-source
                className={cn(
                  'min-w-0 truncate text-[var(--color-text-muted)]',
                  home && marked && bundled === 0 && 'sr-only',
                )}
              >
                {place}
              </span>
            ) : null}
            {home ? dueLine : null}
          </span>
          {code ? (
            <span className="mt-[3px] flex items-baseline gap-3">
              <span
                data-needs-you-code
                className="text-[22px] font-medium leading-6 tracking-[0.06em] tabular-nums text-[var(--color-text)]"
              >
                {spacedCode(code.value)}
              </span>
              <span className="text-[12px] text-[var(--color-text-muted)]">Verification code</span>
            </span>
          ) : (
            <span
              className={cn(
                'mt-0.5 line-clamp-2 text-pretty',
                home
                  ? 'text-[15px] font-medium leading-[21px] tracking-[-0.003em]'
                  : 'text-[13px] leading-[18px]',
                closed ? 'text-[var(--color-text-muted)]' : 'text-[var(--color-text)]',
              )}
            >
              {words.line}
            </span>
          )}
          {reason && reason !== words.line && reason !== obligation?.title ? (
            <span className="mt-0.5 line-clamp-2 text-[13px] leading-[18px] text-[var(--color-text-muted)]">
              {reason}
            </span>
          ) : null}
          {home ? null : (
            <span className="mt-1 flex min-w-0 items-baseline gap-x-3 text-[12px] leading-4 text-[var(--color-text-muted)]">
              {dueLine}
              {/* One time in a row: when it is due, or when it came. The detail has both. */}
              {words.when && !dueLine ? (
                <span className="whitespace-nowrap tabular-nums">{words.when}</span>
              ) : null}
              {obligation?.workTitle?.trim() ? (
                <span className="min-w-0 truncate">{obligation.workTitle.trim()}</span>
              ) : null}
            </span>
          )}
        </span>
      </button>
      {result ? (
        <span
          className={cn(
            'absolute top-1/2 -translate-y-1/2 rounded-[var(--radius-control)] bg-[var(--color-content)] pl-3',
            flush ? 'right-0' : 'right-3',
          )}
        >
          <ItemResult word={result} onUndo={onUndo} />
        </span>
      ) : decides || showsActions ? (
        <span
          className={cn(
            'flex items-center gap-1',
            home
              ? 'flex-wrap pb-2.5 pl-[44px] @[560px]:absolute @[560px]:right-0 @[560px]:top-1/2 @[560px]:-translate-y-1/2 @[560px]:flex-nowrap @[560px]:pb-0 @[560px]:pl-0'
              : // A thumb needs 44 px, and that covers the title. So on a touch screen they stand under it.
                cn(
                  'absolute top-[9px] pointer-coarse:static pointer-coarse:pb-2.5',
                  flush ? 'right-0 pointer-coarse:pl-10' : 'right-3 pointer-coarse:pl-[60px]',
                ),
          )}
        >
          {approval && decides ? (
            <ApprovalDecisionPills
              approval={approval}
              size={home ? 'block' : 'row'}
              className={home ? 'flex w-[220px] gap-2' : 'flex'}
            />
          ) : null}
          {showsActions && onAction ? (
            <ItemActionBar
              actions={actions}
              name={name}
              onRun={onAction}
              size={home ? 'row' : 'compact'}
              tone={home ? (lead ? 'solid' : quiet ? 'quiet' : 'soft') : 'quiet'}
              busy={busy}
              bestLabel={copied ? 'Copied' : undefined}
              menuOnly={decides}
              tabIndex={home || focusable ? 0 : -1}
              className={decides && home ? 'grid-cols-[44px]' : undefined}
            />
          ) : null}
        </span>
      ) : null}
    </li>
  );
}

export function GroupHead({
  group,
  first,
  action,
}: {
  group: Pick<NeedsYouGroup<NotificationItem>, 'id' | 'label' | 'entries'>;
  /** The first group of the list sits closer to the header. */
  first?: boolean;
  action?: ReactNode;
}) {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between gap-3 border-b border-[var(--color-border)] px-5 pb-2',
        first ? 'pt-3.5' : 'pt-[22px]',
      )}
    >
      <h2 className="text-[12px] font-semibold text-[var(--color-text-muted)]">
        {group.label}
        <span className="ml-2 font-normal tabular-nums text-[var(--color-text-faint)]">
          {group.entries.length}
        </span>
      </h2>
      {action}
    </div>
  );
}

/** The collapsed head of Closed today. Enter or Space opens it. */
export function ClosedGroupHead({
  count,
  open,
  onToggle,
}: {
  count: number;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={cn('px-5 pb-2 pt-[18px]', open && 'border-b border-[var(--color-border)]')}>
      <h2 className="text-[12px] font-semibold text-[var(--color-text-muted)]">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="inline-flex items-center gap-1.5 rounded-ui focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          Closed today
          <span className="font-normal tabular-nums text-[var(--color-text-faint)]">{count}</span>
          <ChevronDown
            aria-hidden
            className={cn(
              'size-3 text-[var(--color-text-faint)] transition-transform',
              !open && '-rotate-90',
            )}
          />
        </button>
      </h2>
    </div>
  );
}
