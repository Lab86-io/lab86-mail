import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { createCapabilitiesGet } from '../app/api/capabilities/route';
import { createMobileCapabilitiesGet } from '../app/api/mobile/v1/capabilities/route';
import { AuthRequiredError } from '../lib/auth/current-user';
import {
  type CapabilityDependencies,
  capabilityDefaults,
  loadCapabilities,
} from '../lib/capabilities/service';
import { capabilityListV1 } from '../lib/mobile/v1/capability-list';
import { CapabilityListSchema } from '../lib/mobile/v1/contract';
import { mobileOpenAPIV1 } from '../lib/mobile/v1/openapi';
import type { ObligationView } from '../lib/obligations/contract';

// 2026-12-24, 9:00 in New York.
const NOW = Date.UTC(2026, 11, 24, 14);
const HOUR = 3_600_000;
const reply: ObligationView = {
  id: 'o1',
  kind: 'reply',
  state: 'open',
  source: 'mail',
  sourceKey: 'mail:a:t',
  title: 'Confirm the photo dates',
  asker: 'Maya Reed',
  due: 'today',
  pushLevel: 'none',
  probability: 0.9,
  createdAt: NOW - HOUR,
  updatedAt: NOW - HOUR,
};
function deps(over: Partial<CapabilityDependencies> = {}): CapabilityDependencies {
  return {
    snapshot: async () => ({ enabled: true, timezone: 'America/New_York', items: [reply] }),
    events: async () => [
      {
        providerEventId: 'e0',
        title: 'Cancelled call',
        startAt: NOW + HOUR,
        endAt: NOW + 2 * HOUR,
        status: 'cancelled',
      },
      { providerEventId: 'e1', title: 'Planning', startAt: NOW + 5 * HOUR, endAt: NOW + 6 * HOUR },
    ],
    accounts: async () => [{ provider: 'google' }],
    connections: async () => [
      { server: 'slack', status: 'connected' },
      { server: 'jira', status: 'error' },
      { server: 'bitbucket', status: 'connected' },
    ],
    drives: async () => [{ status: 'connected' }],
    needsYou: () => true,
    web: () => true,
    stepRuns: () => true,
    now: () => NOW,
    ...over,
  };
}
const byId = (rows: Awaited<ReturnType<typeof loadCapabilities>>, id: string) =>
  rows.find((row) => row.id === id);

const errors = spyOn(console, 'error').mockImplementation(() => {});
afterEach(() => errors.mockClear());

describe('loadCapabilities', () => {
  test('uses the live items, the next meeting, and the real connections', async () => {
    const rows = await loadCapabilities('u1', deps());
    expect(rows[0]).toMatchObject({ id: 'draft-reply', label: 'Draft my reply to Maya Reed' });
    expect(byId(rows, 'prepare-meeting')?.label).toBe('Get me ready for “Planning” at 2:00 PM');
    expect(byId(rows, 'search-slack')?.state).toBe('ready');
    expect(byId(rows, 'find-file')?.state).toBe('ready');
    // A broken connection needs a new sign-in, so the entry offers that.
    expect(byId(rows, 'search-jira')).toMatchObject({ state: 'connect', missing: ['atlassian'] });
    expect(byId(rows, 'review-code')?.state).toBe('connect');
  });

  test('a mailbox without a calendar does not promise calendar work', async () => {
    const rows = await loadCapabilities('u1', deps({ accounts: async () => [{ provider: 'imap' }] }));
    expect(byId(rows, 'find-time')).toMatchObject({ state: 'connect', missing: ['calendar'] });
    expect(byId(rows, 'draft-reply')?.state).toBe('ready');
  });

  test('switches that are off remove their entries, and Needs you is not read', async () => {
    let reads = 0;
    const rows = await loadCapabilities(
      'u1',
      deps({
        needsYou: () => false,
        web: () => false,
        stepRuns: () => false,
        snapshot: async () => {
          reads += 1;
          return { enabled: true, timezone: 'UTC', items: [reply] };
        },
      }),
    );
    expect(reads).toBe(0);
    for (const id of ['first-today', 'research-web', 'hand-over']) expect(byId(rows, id)).toBeUndefined();
    expect(rows.some((row) => row.personal)).toBe(false);
  });

  test('a snapshot that says the ledger is off also turns the entry off', async () => {
    const rows = await loadCapabilities(
      'u1',
      deps({ snapshot: async () => ({ enabled: false, timezone: 'UTC', items: [] }) }),
    );
    expect(byId(rows, 'first-today')).toBeUndefined();
  });

  test('a failed read keeps the list and claims nothing about connections', async () => {
    const down = async () => {
      throw new Error('private detail');
    };
    const rows = await loadCapabilities(
      'u1',
      deps({ snapshot: down, events: down, accounts: down, connections: down, drives: down }),
    );
    expect(rows.length).toBeGreaterThan(10);
    expect(rows.every((row) => row.state === 'ready' && !row.personal)).toBe(true);
    expect(JSON.stringify(errors.mock.calls)).not.toContain('private detail');
  });

  test('one failed read hides nothing that the other reads say', async () => {
    const down = async () => {
      throw new Error('private detail');
    };
    // No mailbox is a fact, also when nobody could read the drives.
    const noMail = await loadCapabilities('u1', deps({ accounts: async () => [], drives: down }));
    expect(byId(noMail, 'draft-reply')).toMatchObject({ state: 'connect', missing: ['mailbox'] });
    expect(byId(noMail, 'find-file')?.state).toBe('ready');
    expect(byId(noMail, 'search-jira')?.state).toBe('connect');
    // The connections are not known, so none of them is missing. The drive is.
    const noDrive = await loadCapabilities('u1', deps({ drives: async () => [], connections: down }));
    expect(byId(noDrive, 'search-jira')?.state).toBe('ready');
    expect(byId(noDrive, 'find-file')).toMatchObject({ state: 'connect', missing: ['drive'] });
    // The same for the mailboxes and their calendars.
    const unknownMail = await loadCapabilities('u1', deps({ accounts: down, drives: async () => [] }));
    expect(byId(unknownMail, 'draft-reply')?.state).toBe('ready');
    expect(byId(unknownMail, 'find-time')?.state).toBe('ready');
  });

  test('a meeting late tomorrow shows, also when the clocks go back today', async () => {
    // 2026-11-01, 0:30 in New York. This day has 25 hours.
    const now = Date.UTC(2026, 10, 1, 4, 30);
    const call = { providerEventId: 'e1', title: 'Night call', startAt: Date.UTC(2026, 10, 3, 4, 45) };
    const rows = await loadCapabilities(
      'u1',
      deps({
        now: () => now,
        events: async (_userId, startAt, endAt) =>
          [{ ...call, endAt: call.startAt + HOUR }].filter(
            (event) => event.endAt > startAt && event.startAt < endAt,
          ),
      }),
    );
    expect(byId(rows, 'prepare-meeting')?.label).toBe('Get me ready for “Night call” tomorrow at 11:45 PM');
  });

  test('the default switches read the environment', () => {
    expect(typeof capabilityDefaults.web()).toBe('boolean');
    expect(typeof capabilityDefaults.stepRuns()).toBe('boolean');
    expect(capabilityDefaults.needsYou('')).toBe(false);
    expect(Math.abs(capabilityDefaults.now() - Date.now())).toBeLessThan(1000);
  });
});

describe('the routes', () => {
  const requireCurrentUser = (async () => ({ userId: 'u1' })) as any;
  const signedOut = (async () => {
    throw new AuthRequiredError('Sign in required.');
  }) as any;
  const load = (userId: string) => loadCapabilities(userId, deps());

  test('web: the ranked list, a 401, and a quiet 500', async () => {
    const ok = await createCapabilitiesGet({ requireCurrentUser, loadCapabilities: load })();
    expect((await ok.json()).capabilities[0].id).toBe('draft-reply');
    expect((await createCapabilitiesGet({ requireCurrentUser: signedOut })()).status).toBe(401);
    const failed = await createCapabilitiesGet({
      requireCurrentUser,
      loadCapabilities: async () => {
        throw new Error('private detail');
      },
    })();
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain('private detail');
  });

  test('mobile: each row matches the contract and starts with a prompt or a place', async () => {
    const request = new Request('https://albatross.test/api/mobile/v1/capabilities');
    const response = await createMobileCapabilitiesGet({ requireCurrentUser, loadCapabilities: load })(
      request,
    );
    const list = CapabilityListSchema.parse(await response.json());
    expect(list.items[0]).toMatchObject({ id: 'draft-reply', ready: true, personal: true });
    for (const row of list.items) expect(Boolean(row.prompt) !== Boolean(row.href)).toBe(true);
    const denied = createMobileCapabilitiesGet({ requireCurrentUser: signedOut, loadCapabilities: load });
    expect((await denied(request)).status).toBe(401);
  });

  test('the OpenAPI document names the list', () => {
    const document = mobileOpenAPIV1() as any;
    expect(document.paths['/api/mobile/v1/capabilities'].get.operationId).toBe('getMobileCapabilities');
    expect(capabilityListV1([], new Date(NOW))).toEqual({
      version: 1,
      items: [],
      serverTime: '2026-12-24T14:00:00.000Z',
    });
  });
});
