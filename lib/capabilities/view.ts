import {
  CAPABILITY_GROUP_LABELS,
  CAPABILITY_GROUPS,
  CAPABILITY_NEED_LABELS,
  type CapabilityGroup,
  type CapabilityNeed,
  type RankedCapability,
} from './types';

// The sections of "What Albatross can do": one for each thing the user wants,
// and one short list of the connections that would add more.

/** The rows a long section shows before "Show more". */
const CAPABILITY_SECTION_ROWS = 3;

/** How many rows to show first. One hidden row is not worth a button, so it stays in the list. */
export function firstRows(total: number) {
  return total <= CAPABILITY_SECTION_ROWS + 1 ? total : CAPABILITY_SECTION_ROWS;
}

export interface CapabilitySection {
  id: CapabilityGroup;
  label: string;
  rows: RankedCapability[];
}
export interface CapabilityConnection {
  href: string;
  /** "Slack, Jira, and GitHub" */
  names: string;
  /** One line: what the connection gives. */
  detail: string;
}

const MAILBOX_LINE = 'Most of this list starts from your mail.';
const CALENDAR_LINE = 'Then it can find times and prepare meetings.';
const SOURCE_LINE = 'Then you can search there from Ask.';

function sentenceList(names: readonly string[]) {
  return new Intl.ListFormat('en-US', { type: 'conjunction' }).format(names);
}

export function capabilitySections(rows: readonly RankedCapability[]): CapabilitySection[] {
  return CAPABILITY_GROUPS.map((id) => ({
    id,
    label: CAPABILITY_GROUP_LABELS[id],
    rows: rows.filter((row) => row.state === 'ready' && row.group === id),
  })).filter((section) => section.rows.length > 0);
}

/** One line for each place that connects something. A mailbox comes first: most entries need it. */
export function capabilityConnections(rows: readonly RankedCapability[]): CapabilityConnection[] {
  const places = new Map<string, Set<CapabilityNeed>>();
  for (const row of rows) {
    if (row.state !== 'connect' || row.start.kind !== 'open' || !row.missing[0]) continue;
    const place = places.get(row.start.href) ?? new Set<CapabilityNeed>();
    place.add(row.missing[0]);
    places.set(row.start.href, place);
  }
  return [...places]
    .sort(([, a], [, b]) => Number(b.has('mailbox')) - Number(a.has('mailbox')) || b.size - a.size)
    .map(([href, needs]) => ({
      href,
      // A new mailbox brings its calendar, so it alone names the place.
      names: sentenceList(
        needs.has('mailbox')
          ? [CAPABILITY_NEED_LABELS.mailbox]
          : [...needs].map((need) => CAPABILITY_NEED_LABELS[need]),
      ),
      detail: needs.has('mailbox') ? MAILBOX_LINE : needs.has('calendar') ? CALENDAR_LINE : SOURCE_LINE,
    }));
}
