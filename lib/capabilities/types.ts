import type { ObligationView } from '../obligations/contract';

// What Albatross can do (docs in lib/capabilities/catalog.ts). Pure module:
// the web client, the server, and the mobile contract import it.

/** What the user wants. The order is the order on the page. */
export const CAPABILITY_GROUPS = ['decide', 'find', 'write', 'plan', 'delegate'] as const;
export type CapabilityGroup = (typeof CAPABILITY_GROUPS)[number];

export const CAPABILITY_GROUP_LABELS: Record<CapabilityGroup, string> = {
  decide: 'Decide',
  find: 'Find',
  write: 'Write',
  plan: 'Plan',
  delegate: 'Hand over',
};

/** What an entry needs from the user before it works. */
export const CAPABILITY_NEEDS = [
  'mailbox',
  'calendar',
  'drive',
  'slack',
  'atlassian',
  'github',
  'granola',
] as const;
export type CapabilityNeed = (typeof CAPABILITY_NEEDS)[number];

export const CAPABILITY_NEED_LABELS: Record<CapabilityNeed, string> = {
  mailbox: 'a mailbox',
  calendar: 'a calendar',
  drive: 'Google Drive or OneDrive',
  slack: 'Slack',
  atlassian: 'Jira',
  github: 'GitHub',
  granola: 'Granola',
};

/** Server switches. An entry whose switch is off does not exist for the user. */
export const CAPABILITY_FLAGS = ['needsYou', 'web', 'stepRuns'] as const;
export type CapabilityFlag = (typeof CAPABILITY_FLAGS)[number];

/** How an entry starts: a request to Ask, or a place in the app. */
export type CapabilityStart = { kind: 'ask'; prompt: string } | { kind: 'open'; href: string };

/** The part of an open item that an example reads. */
export type CapabilityItem = Pick<
  ObligationView,
  'id' | 'kind' | 'state' | 'source' | 'title' | 'asker' | 'due'
> &
  Partial<Pick<ObligationView, 'dueAt' | 'workId' | 'snoozedUntil' | 'code' | 'eventStart' | 'draftReady'>>;

export interface CapabilityEvent {
  id: string;
  title: string;
  startAt: number;
  endAt: number;
  allDay?: boolean;
}

/** The user's situation now. Null `connected` means that nobody could read it. */
export interface CapabilitySignals {
  now: number;
  timezone: string;
  connected: readonly CapabilityNeed[] | null;
  flags: readonly CapabilityFlag[];
  items: readonly CapabilityItem[];
  events: readonly CapabilityEvent[];
}

export interface CapabilityExample {
  /** The words on the suggestion: a request about one real item. */
  label: string;
  start: CapabilityStart;
  /** The item or the event it uses. One item gives at most one example. */
  subjectId?: string;
  /** 0 to 40. An item that is due now comes before one that can wait. */
  urgency: number;
}

export interface Capability {
  id: string;
  group: CapabilityGroup;
  /** A short verb phrase: "Draft a reply". */
  title: string;
  /** One line that says what happens. */
  detail: string;
  /** The button that starts it, with a concrete verb. */
  button: string;
  needs: readonly CapabilityNeed[];
  flag?: CapabilityFlag;
  /** What does the work. A test proves that each one exists. */
  via: { tools: readonly string[]; routes?: readonly string[] };
  /** The start without an example. */
  start: CapabilityStart;
  /** 0 to 30: how useful it is when no item speaks for it. */
  base: number;
  example?: (signals: CapabilitySignals) => CapabilityExample | null;
}

/** One entry for one user, ready to draw. The mobile contract uses this shape. */
export interface RankedCapability {
  id: string;
  group: CapabilityGroup;
  title: string;
  detail: string;
  button: string;
  /** `connect`: the user must connect `missing` first, and `start` opens that place. */
  state: 'ready' | 'connect';
  missing: CapabilityNeed[];
  /** The words for a suggestion row: the example, or the title. */
  label: string;
  /** True when `label` and `start` are about one of the user's own items. */
  personal: boolean;
  start: CapabilityStart;
}
