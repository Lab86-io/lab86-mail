import { stepRunsEnabled } from '../albatross/step-run-policy';
import { listCloudFileConnections } from '../files/connections';
import { api, convexQuery } from '../hosted/convex';
import { listUserConnections } from '../mcp/connections';
import { capabilitiesForProvider } from '../mobile/v1/capabilities';
import { listNylasAccounts } from '../nylas/provider';
import { type NeedsYouSnapshot, needsYouFlagFor } from '../obligations/contract';
import { withDeadline } from '../shared/deadline';
import type { AccountProvider } from '../shared/types';
import { browserbaseConfigured } from '../web/browserbase-client';
import { rankCapabilities } from './rank';
import type { CapabilityEvent, CapabilityFlag, CapabilityNeed, RankedCapability } from './types';

// Reads the situation of one user and puts the catalogue in order for it.
// Each read can fail alone: without the items there are no examples, and a
// connection that nobody could read is never called missing.

const READ_MS = 4_000;
/** Today and tomorrow, in any time zone. One of the two can have 25 hours. */
const EVENT_WINDOW_MS = 49 * 60 * 60_000;
const EVENT_LIMIT = 40;

const MCP_NEEDS: Record<string, CapabilityNeed> = {
  jira: 'atlassian',
  slack: 'slack',
  github: 'github',
  granola: 'granola',
};

interface EventRow {
  accountId?: string;
  providerEventId: string;
  title?: string;
  startAt: number;
  endAt: number;
  allDay?: boolean;
  status?: string;
}

export const capabilityDefaults = {
  snapshot: (userId: string) => convexQuery<NeedsYouSnapshot>(api.obligationViews.snapshotFor, { userId }),
  events: async (userId: string, startAt: number, endAt: number) =>
    (
      await convexQuery<{ events: EventRow[] }>(api.calendarData.listEventsPage, {
        userId,
        startAt,
        endAt,
        limit: EVENT_LIMIT,
      })
    ).events,
  accounts: async (userId: string): Promise<Array<{ provider: AccountProvider }>> =>
    listNylasAccounts(userId),
  connections: async (userId: string): Promise<Array<{ server: string; status: string }>> =>
    listUserConnections(userId),
  drives: async (userId: string): Promise<Array<{ status: string }>> => listCloudFileConnections(userId),
  needsYou: (userId: string) => needsYouFlagFor(userId),
  web: () => browserbaseConfigured(),
  stepRuns: () => stepRunsEnabled(),
  now: () => Date.now(),
};
export type CapabilityDependencies = typeof capabilityDefaults;

/** What the user has. Null is a read that failed: what it would show counts as connected. */
function connectedNeeds(
  accounts: Array<{ provider: AccountProvider }> | null,
  connections: Array<{ server: string; status: string }> | null,
  drives: Array<{ status: string }> | null,
): CapabilityNeed[] {
  const needs = new Set<CapabilityNeed>([
    ...(accounts ? [] : (['mailbox', 'calendar'] as const)),
    ...(connections ? [] : Object.values(MCP_NEEDS)),
    ...(drives ? [] : (['drive'] as const)),
  ]);
  for (const { provider } of accounts ?? []) {
    needs.add('mailbox');
    if (capabilitiesForProvider(provider).calendar) needs.add('calendar');
  }
  for (const { server, status } of connections ?? [])
    if (status === 'connected' && MCP_NEEDS[server]) needs.add(MCP_NEEDS[server]);
  if (drives?.some(({ status }) => status === 'connected')) needs.add('drive');
  return [...needs];
}

export async function loadCapabilities(
  userId: string,
  overrides: Partial<CapabilityDependencies> = {},
): Promise<RankedCapability[]> {
  const deps = { ...capabilityDefaults, ...overrides };
  const now = deps.now();
  const read = <T>(name: string, run: () => Promise<T>): Promise<T | null> =>
    withDeadline(Promise.resolve().then(run), READ_MS, `capabilities ${name}`).catch((error) => {
      console.error(`[capabilities] ${name} failed`, error instanceof Error ? error.name : 'error');
      return null;
    });
  const needsYou = deps.needsYou(userId);
  const [snapshot, events, accounts, connections, drives] = await Promise.all([
    needsYou ? read('items', () => deps.snapshot(userId)) : null,
    read('events', () => deps.events(userId, now, now + EVENT_WINDOW_MS)),
    read('accounts', () => deps.accounts(userId)),
    read('connections', () => deps.connections(userId)),
    read('drives', () => deps.drives(userId)),
  ]);
  const flags: CapabilityFlag[] = [];
  if (needsYou && snapshot?.enabled !== false) flags.push('needsYou');
  if (deps.web()) flags.push('web');
  if (deps.stepRuns()) flags.push('stepRuns');
  return rankCapabilities({
    now,
    timezone: snapshot?.timezone || 'UTC',
    connected: connectedNeeds(accounts, connections, drives),
    flags,
    items: snapshot?.enabled ? snapshot.items : [],
    // Without the user's zone, a clock time in a suggestion would be wrong.
    events: snapshot?.timezone
      ? (events ?? [])
          .filter((event) => event.status !== 'cancelled')
          .map(
            (event): CapabilityEvent => ({
              id: `${event.accountId ?? ''}:${event.providerEventId}`,
              title: event.title ?? '',
              startAt: event.startAt,
              endAt: event.endAt,
              allDay: event.allDay,
            }),
          )
      : [],
  });
}
