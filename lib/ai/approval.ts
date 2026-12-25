// Server-enforced approval for agent tools that reach another person or
// cannot be undone.
//
// Each tool in the registry declares a risk class (lib/tools/registry.ts).
// The agent marks every tool in an approval class with the AI SDK
// `needsApproval` flag. The SDK then stops at a `tool-approval-request` chunk
// and runs the tool only when the next request carries an approved response
// for that call. The client cannot skip the step, and the model cannot
// approve its own call.
//
// Pure module: the web chat imports approvalSummary to draw the card, and the
// agent stream sends the same summary to native clients as a
// `data-tool-approval` chunk.

import { decodeMailText } from '../shared/format';

type Rec = Record<string, unknown>;

/**
 * What one tool call can touch.
 * - `read`: nothing changes.
 * - `write_self`: the user's own data changes, and Activity shows it with Undo.
 * - `reach_person`: another person sees the result (mail, invitations, answers).
 * - `delegate`: a background worker can keep using connected tools after chat closes.
 * - `destructive`: the change cannot be undone.
 */
export type ToolRisk = 'read' | 'write_self' | 'reach_person' | 'destructive' | 'delegate';
export const TOOL_RISKS: readonly ToolRisk[] = [
  'read',
  'write_self',
  'reach_person',
  'destructive',
  'delegate',
];

/** Risk classes whose agent calls always wait for the user's answer. */
export const APPROVAL_RISKS: ReadonlySet<ToolRisk> = new Set<ToolRisk>([
  'reach_person',
  'destructive',
  'delegate',
]);

export interface ApprovalSummary {
  title: string;
  description?: string;
  metadata: Array<{ label: string; value: string }>;
  /** The words that go out, in full, when the call sends a message. */
  message?: string;
  confirmLabel: string;
  denyLabel: string;
  intent: 'default' | 'destructive';
}

/**
 * Agent tools in an approval risk class. This client-safe list mirrors the
 * registry: tests/agent-approval-platform.test.ts fails when an agent tool's
 * declared risk and this list disagree.
 */
export const APPROVAL_GATED_TOOLS: ReadonlySet<string> = new Set([
  'albatross_start_work',
  // reach_person
  'schedule_send',
  'calendar_create_event',
  'calendar_update_event',
  'calendar_delete_event',
  'calendar_delete_recurring_series',
  'calendar_rsvp_event',
  // destructive
  'cancel_scheduled',
  'delete_draft',
  'delete_smart_label',
  'forget',
  'calendar_unsubscribe_calendar',
  'tasks_delete_board',
  'tasks_delete_column',
  // reach_person: the list owner gets the request, and it cannot be undone.
  'unsubscribe_sender',
]);

function rec(value: unknown): Rec {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Rec) : {};
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function attendeeList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry) => {
      const row = rec(entry);
      const email = text(row.email);
      const name = text(row.name);
      return name && email ? `${name} <${email}>` : email || name;
    })
    .filter(Boolean);
}

/** Attendees sent as JSON text run as a list, so they count. Other text fails the field check. */
function mayInvite(value: unknown): boolean {
  if (typeof value !== 'string') return attendeeList(value).length > 0;
  try {
    return attendeeList(JSON.parse(value)).length > 0;
  } catch {
    return false;
  }
}

/**
 * For a gated tool, whether this exact call needs the user's answer. Calendar
 * writes reach another person only when they invite or notify someone; a
 * private hold or a silent delete (which Undo can restore) goes through.
 */
export function approvalConditionMet(toolName: string, input: unknown): boolean {
  const args = rec(input);
  switch (toolName) {
    case 'calendar_create_event':
      return mayInvite(args.attendees);
    case 'calendar_update_event':
      return mayInvite(args.attendees) || args.notifyParticipants === true;
    case 'calendar_delete_event':
    case 'calendar_delete_recurring_series':
      return args.notifyParticipants === true;
    default:
      return true;
  }
}

/** True when this call reaches another person or cannot be undone, and must wait for the user. */
export function toolNeedsApproval(toolName: string, input: unknown): boolean {
  return APPROVAL_GATED_TOOLS.has(toolName) && approvalConditionMet(toolName, input);
}

/** The AI SDK tool-part states of a call that waits for, or was stopped by, the approval gate. */
const APPROVAL_PART_STATES: ReadonlySet<string> = new Set([
  'approval-requested',
  'approval-responded',
  'output-denied',
]);

/**
 * True while a chat tool part waits for the user's approval, or after the
 * user answered it and before the call has a result. The chat must show the
 * approval card for such a part. A work log row cannot take the answer, so a
 * part in a log stays open until the turn ends, and then shows as failed.
 */
export function isToolApprovalPart(part: unknown): boolean {
  const value = rec(part);
  return (
    typeof value.state === 'string' &&
    APPROVAL_PART_STATES.has(value.state) &&
    typeof rec(value.approval).id === 'string'
  );
}

const UNSUBSCRIBE_METHODS: Record<string, string> = {
  one_click: 'One-click request',
  mailto: 'An email from your mailbox',
  link: 'The sender’s web page',
};

function joinPeople(people: string[], max = people.length): string {
  if (people.length <= max) return people.join(', ');
  return `${people.slice(0, max).join(', ')}, and ${people.length - max} more`;
}

function whenText(value: unknown, timeZone?: string): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    try {
      return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(
        new Date(value),
      );
    } catch {
      return new Date(value).toISOString();
    }
  }
  const raw = text(value);
  if (!raw) return '';
  // A timestamp with a zone converts to the user's zone. A naive timestamp is
  // already the user's wall-clock time, so it shows as written.
  if (/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw) && !Number.isNaN(Date.parse(raw))) {
    return whenText(Date.parse(raw), timeZone);
  }
  return raw.replace('T', ' ').slice(0, 16);
}

function eventName(args: Rec): string {
  return text(args.title) || text(args.matchTitle) || 'this event';
}

function row(label: string, value: string) {
  return value ? [{ label, value }] : [];
}

/**
 * The character of one HTML reference: "&#36;" is "$". A name that is not
 * known, and a character that shows nothing or turns the text around, stays as
 * written, so the card hides nothing.
 */
function characterOf(reference: string): string {
  const character = decodeMailText(reference);
  return /[^\s\P{C}]/u.test(character) ? reference : character;
}

/**
 * The words that go out. The sender takes the HTML when there is any, also when
 * it has no words, so the card shows the same one. A link shows its address.
 */
function messageOf(args: Rec): { message?: string } {
  const html = typeof args.html === 'string' ? args.html : '';
  if (!html) return text(args.body) ? { message: text(args.body) } : {};
  const words = html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<a\b[^>]*?href\s*=\s*["']?([^"'\s>]+)[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
      const address = String(href).replace(/^mailto:/i, '');
      return String(label).includes(address) ? label : `${label} (${address})`;
    })
    .replace(/<img\b[^>]*>/gi, '[picture]')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&#?\w+;/g, characterOf)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return words ? { message: words } : {};
}

const REPEAT_UNITS: Record<string, string> = {
  DAILY: 'day',
  WEEKLY: 'week',
  MONTHLY: 'month',
  YEARLY: 'year',
};
const REPEAT_DAYS: Record<string, string> = {
  MO: 'Monday',
  TU: 'Tuesday',
  WE: 'Wednesday',
  TH: 'Thursday',
  FR: 'Friday',
  SA: 'Saturday',
  SU: 'Sunday',
};
const REPEAT_PARTS = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL', 'WKST']);

/** One repeat rule in words, or the rule as it is when the words cannot say all of it. */
function repeatRule(rule: string): string {
  const parts = new Map(
    rule
      .replace(/^RRULE:/i, '')
      .split(';')
      .map((part) => part.toUpperCase().split('=', 2) as [string, string]),
  );
  const unit = REPEAT_UNITS[parts.get('FREQ') ?? ''];
  const days = parts.get('BYDAY')?.split(',') ?? [];
  const until = /^(\d{4})(\d\d)(\d\d)/.exec(parts.get('UNTIL') ?? '');
  if (
    !unit ||
    [...parts.keys()].some((part) => !REPEAT_PARTS.has(part)) ||
    days.some((day) => !REPEAT_DAYS[day]) ||
    (parts.has('UNTIL') && !until)
  )
    return rule;
  const every = Number(parts.get('INTERVAL') ?? 1);
  // "Every 2 weeks" depends on the day that starts a week. Other rules here do not.
  const weekStart = unit === 'week' && every > 1 && days.length ? parts.get('WKST') : undefined;
  if (weekStart && !REPEAT_DAYS[weekStart]) return rule;
  const count = Number(parts.get('COUNT') ?? 0);
  return [
    every > 1 ? `Every ${every} ${unit}s` : `Every ${unit}`,
    days.length ? ` on ${days.map((day) => REPEAT_DAYS[day]).join(', ')}` : '',
    count ? `, ${count} times` : '',
    until ? `, until ${until[1]}-${until[2]}-${until[3]}` : '',
    weekStart ? `. A week starts on ${REPEAT_DAYS[weekStart]}` : '',
  ].join('');
}

/** What an invitation says besides its time and its people. The card shows all that goes out. */
function eventDetails(args: Rec) {
  const rules = Array.isArray(args.recurrence) ? args.recurrence.map(text).filter(Boolean) : [];
  return [
    ...row('Repeats', args.clearRecurrence === true ? 'Never' : rules.map(repeatRule).join(', ')),
    ...row('Where', args.location === '' ? 'No place' : text(args.location)),
    ...row('Video call', args.conferencing === 'google_meet' ? 'Google Meet' : ''),
  ];
}

/** The note of an event, which each invitee reads. */
function eventNote(args: Rec): { message?: string } {
  return text(args.description) ? { message: text(args.description) } : {};
}

/** The name of each file that goes with the message. A file with no name counts as one file. */
function attachmentNames(value: unknown): string {
  if (!Array.isArray(value)) return '';
  return value
    .map((entry) => {
      const file = rec(entry);
      return text(file.name) || text(file.url).split(/[?#]/)[0].split('/').pop() || 'One file';
    })
    .join(', ');
}

/** The approval card for one gated call. `maxPeople` is how many invitees it names. */
export function approvalSummary(
  toolName: string,
  input: unknown,
  timeZone?: string,
  options: { maxPeople?: number } = {},
): ApprovalSummary {
  const args = rec(input);
  const attendees = attendeeList(args.attendees);
  switch (toolName) {
    case 'albatross_start_work':
      return {
        title: 'Start background work?',
        description: text(args.instruction),
        metadata: [
          {
            label: 'Access',
            value: args.selectionKey
              ? args.checks
                ? `Only selected mail and supported attachments. Up to ${String(args.checks)} additional checks on changes over 7 days. Estimated $1 budget per check.`
                : 'Only selected mail and supported attachments. One read-only investigation. Estimated $1 budget.'
              : 'Connected tools and private workspace changes. Invitations still need approval.',
          },
        ],
        confirmLabel: 'Start work',
        denyLabel: 'Cancel',
        intent: 'default',
      };
    case 'schedule_send': {
      const to = text(args.to);
      const when = whenText(args.scheduledFor, timeZone);
      const outgoing = messageOf(args);
      return {
        title: `Schedule this email to ${to || 'the recipient'}`,
        description: 'It goes out at that time with no further check.',
        metadata: [
          ...row('To', to),
          ...row('Cc', text(args.cc)),
          ...row('Bcc', text(args.bcc)),
          ...row('Subject', text(args.subject)),
          ...row('Send at', when),
          ...row('From', text(args.from) || text(args.account)),
          ...row('Files', attachmentNames(args.attachments)),
          // The sender adds it below the words. The card cannot know if it is on.
          ...row(
            'Signature',
            args.includeSignature === false ? 'Left off' : 'Added below, if this mailbox has one',
          ),
          ...row('Message', outgoing.message ? '' : 'It has no words'),
        ],
        ...outgoing,
        confirmLabel: 'Schedule',
        denyLabel: 'Cancel',
        intent: 'default',
      };
    }
    case 'calendar_create_event':
      return {
        title: `Send invitations for “${eventName(args)}”`,
        description: 'This creates the event and emails an invitation to each attendee.',
        metadata: [
          ...row('Event', eventName(args)),
          ...row('Starts', whenText(args.startIso, timeZone)),
          ...row('Ends', whenText(args.endIso, timeZone)),
          ...eventDetails(args),
          ...row('Invitees', joinPeople(attendees, options.maxPeople)),
          ...row('Calendar', text(args.account)),
        ],
        ...eventNote(args),
        confirmLabel: 'Send invitations',
        denyLabel: 'Cancel',
        intent: 'default',
      };
    case 'calendar_update_event': {
      const notify = args.notifyParticipants === true;
      const current = text(args.matchTitle) || eventName(args);
      const renamed =
        text(args.matchTitle) && text(args.title) !== text(args.matchTitle) ? text(args.title) : '';
      return {
        title: `Update “${current}”`,
        description: [
          attendees.length ? 'This changes who is invited.' : '',
          notify ? 'Each attendee gets an email about the change.' : '',
        ]
          .filter(Boolean)
          .join(' '),
        metadata: [
          ...row('Event', current),
          ...row('New title', renamed),
          ...row('Starts', whenText(args.startIso, timeZone)),
          ...row('Ends', whenText(args.endIso, timeZone)),
          ...eventDetails(args),
          ...row('Invitees', joinPeople(attendees, options.maxPeople)),
        ],
        ...eventNote(args),
        confirmLabel: notify ? 'Update and notify' : 'Update event',
        denyLabel: 'Cancel',
        intent: 'default',
      };
    }
    case 'calendar_delete_event':
    case 'calendar_delete_recurring_series':
      return {
        title: `Cancel “${eventName(args)}” and notify attendees`,
        description:
          toolName === 'calendar_delete_recurring_series' || args.deleteSeries === true
            ? 'This deletes every event in the series and emails a cancellation to each attendee.'
            : 'This deletes the event and emails a cancellation to each attendee.',
        metadata: [...row('Event', eventName(args))],
        confirmLabel: 'Cancel event',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'calendar_rsvp_event': {
      const answer = RSVP_ANSWERS[text(args.status)] || text(args.status);
      return {
        title: answer ? `Answer the invitation: ${answer}` : 'Answer the invitation',
        description: 'The organizer gets your answer by email.',
        metadata: [...row('Answer', answer), ...row('Calendar', text(args.account))],
        confirmLabel: 'Send answer',
        denyLabel: 'Cancel',
        intent: 'default',
      };
    }
    case 'cancel_scheduled':
      return {
        title: 'Cancel this scheduled email',
        description: 'The email does not go out. This cannot be undone.',
        metadata: [...row('From', text(args.account))],
        confirmLabel: 'Cancel email',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'delete_draft':
      return {
        title: 'Delete this draft',
        description: 'The draft is removed. This cannot be undone.',
        metadata: [],
        confirmLabel: 'Delete draft',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'delete_smart_label':
      return {
        title: 'Delete this label',
        description:
          'The label goes away, and the rules that file mail under it turn off. This cannot be undone.',
        metadata: [],
        confirmLabel: 'Delete label',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'forget':
      return {
        title: `Forget what Albatross knows about ${text(args.email) || 'this person'}`,
        description: 'Every stored note about this person is deleted. This cannot be undone.',
        metadata: [...row('Person', text(args.email))],
        confirmLabel: 'Forget',
        denyLabel: 'Keep notes',
        intent: 'destructive',
      };
    case 'calendar_unsubscribe_calendar':
      return {
        title: `Remove the calendar ${text(args.name) ? `“${text(args.name)}”` : 'from this account'}`,
        description: 'Its events leave Albatross. To get them back, you subscribe again with the provider.',
        metadata: [
          ...row('Calendar', text(args.name) || text(args.calendarId)),
          ...row('Account', text(args.account)),
        ],
        confirmLabel: 'Remove calendar',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'tasks_delete_board':
      return {
        title: 'Delete this board',
        description: 'The board, its columns, and every card on it are deleted. This cannot be undone.',
        metadata: [],
        confirmLabel: 'Delete board',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'tasks_delete_column':
      return {
        title: `Delete the column ${text(args.column) ? `“${text(args.column)}”` : ''}`.trim(),
        description: 'The column and every card in it are deleted. This cannot be undone.',
        metadata: [...row('Column', text(args.column))],
        confirmLabel: 'Delete column',
        denyLabel: 'Keep it',
        intent: 'destructive',
      };
    case 'unsubscribe_sender':
      return {
        title: 'Unsubscribe from this mailing list',
        description: 'The sender gets an unsubscribe request. This cannot be undone.',
        metadata: [
          ...row('How', UNSUBSCRIBE_METHODS[text(args.method)] || 'The way the sender offers'),
          ...row('Mailbox', text(args.account)),
        ],
        confirmLabel: 'Unsubscribe',
        denyLabel: 'Keep getting it',
        intent: 'destructive',
      };
    default:
      return {
        title: 'Approve this action',
        metadata: [],
        confirmLabel: 'Approve',
        denyLabel: 'Cancel',
        intent: 'default',
      };
  }
}

const RSVP_ANSWERS: Record<string, string> = { yes: 'Yes', no: 'No', maybe: 'Maybe' };

/** How many people a queued approval names before "and 3 more". */
const QUEUED_PEOPLE_MAX = 12;

function personText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  return attendeeList([value])[0] ?? '';
}

/**
 * What goes out and to whom, for the row of a call that waits in the approval
 * queue. The caller repairs the args first (repairToolArgs in
 * lib/tools/registry.ts). The time shows only with a known zone, because a
 * server clock must not name the hour for the user. Empty when the call names
 * nobody.
 */
export function approvalRecipientLine(
  toolName: string,
  input: unknown,
  options: { timeZone?: string; event?: { title?: unknown; organizer?: unknown } | null } = {},
): string {
  const args = rec(input);
  const summary = approvalSummary(toolName, input, options.timeZone, { maxPeople: QUEUED_PEOPLE_MAX });
  const value = (label: string) => summary.metadata.find((entry) => entry.label === label)?.value ?? '';
  const sentences = (...parts: string[]) => parts.filter(Boolean).join(' ');
  switch (toolName) {
    case 'calendar_create_event': {
      const to = value('Invitees');
      const starts = options.timeZone ? value('Starts') : '';
      const repeats = value('Repeats');
      return sentences(
        to ? `To ${to}.` : '',
        starts ? `Starts ${starts}.` : '',
        repeats ? `Repeats: ${repeats}.` : '',
      );
    }
    case 'calendar_rsvp_event': {
      const eventTitle = text(options.event?.title);
      const organizer = personText(options.event?.organizer);
      return sentences(
        `Your answer: ${value('Answer') || 'a reply'}${eventTitle ? ` to “${eventTitle}”` : ''}.`,
        `${organizer || 'The organizer'} gets it by email.`,
      );
    }
    case 'send_message':
      return sentences(
        text(args.to) ? `To ${text(args.to)}.` : '',
        text(args.subject) ? `Subject: ${text(args.subject)}.` : '',
      );
    default:
      return '';
  }
}

type ChatMessageLike = { role?: string; parts?: unknown[] };

/** Approval ids the user answered in the last assistant message, still waiting for the server. */
export function respondedApprovalIds(messages: ChatMessageLike[]): string[] {
  const last = messages[messages.length - 1];
  if (!last || last.role !== 'assistant') return [];
  return (last.parts || [])
    .map((part) => rec(part))
    .filter((part) => part.state === 'approval-responded')
    .map((part) => text(rec(part.approval).id))
    .filter(Boolean);
}

/**
 * sendAutomaticallyWhen predicate for approval answers. It continues the run
 * once per answered approval, and only when the SDK agrees that every call of
 * the last step is settled.
 */
export function createApprovalAutoContinueGuard(isComplete: (messages: ChatMessageLike[]) => boolean) {
  const continued = new Set<string>();
  return (messages: ChatMessageLike[]): boolean => {
    const ids = respondedApprovalIds(messages).filter((id) => !continued.has(id));
    if (!ids.length || !isComplete(messages)) return false;
    for (const id of ids) continued.add(id);
    return true;
  };
}
