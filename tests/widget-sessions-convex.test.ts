import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { convexTest, type TestConvex } from 'convex-test';
import { api } from '../convex/_generated/api';
import { USER_INLINE_TABLES } from '../convex/accounts';
import schema from '../convex/schema';
import { MAX_WIDGET_SESSIONS } from '../convex/widgetSessions';
import { REDACTED, redactExportRow } from '../lib/hosted/export-redaction';

const modules = {
  '../convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  '../convex/widgetSessions.ts': () => import('../convex/widgetSessions'),
};
const SECRET = 'synthetic-widget';
const NOW = Date.UTC(2026, 11, 25, 9);
const DAY = 86_400_000;
const sessions = api.widgetSessions;

let previous: string | undefined;
beforeAll(() => {
  previous = process.env.LAB86_CONVEX_INTERNAL_SECRET;
  process.env.LAB86_CONVEX_INTERNAL_SECRET = SECRET;
});
beforeEach(() => setSystemTime(new Date(NOW)));
afterAll(() => {
  setSystemTime();
  if (previous === undefined) delete process.env.LAB86_CONVEX_INTERNAL_SECRET;
  else process.env.LAB86_CONVEX_INTERNAL_SECRET = previous;
});

const create = (t: TestConvex<typeof schema>, tokenHash: string, deviceId = 'phone', userId = 'owner') =>
  t.mutation(sessions.create, {
    internalSecret: SECRET,
    userId,
    deviceId,
    tokenHash,
    expiresAt: NOW + 45 * DAY,
  });
const context = (t: TestConvex<typeof schema>, tokenHash: string) =>
  t.query(sessions.context, { internalSecret: SECRET, tokenHash });

const account = (accountId: string, status: 'connected' | 'disconnected') => ({
  userId: 'owner',
  accountId,
  email: `${accountId}@example.test`,
  provider: 'google' as const,
  grantId: accountId,
  status,
  scopes: [],
  createdAt: NOW,
  updatedAt: NOW,
});

describe('widget sessions', () => {
  test('a token finds its owner, the connected accounts, and the active Areas', async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (const [accountId, status] of [
        ['acct-a', 'connected'],
        ['acct-b', 'disconnected'],
      ] as const)
        await ctx.db.insert('connectedAccounts', account(accountId, status));
      for (const [name, status, userId] of [
        ['Kitchen', 'active', 'owner'],
        ['Old job', 'archived', 'owner'],
        ['Not mine', 'active', 'someone-else'],
      ] as const)
        await ctx.db.insert('areas', { userId, name, kind: 'home', status, createdAt: NOW, updatedAt: NOW });
    });
    await create(t, 'hash-1');
    const found = await context(t, 'hash-1');
    expect(found?.userId).toBe('owner');
    expect(found?.accounts).toEqual([{ id: 'acct-a', email: 'acct-a@example.test', name: null }]);
    expect(found?.areas.map((area) => area.name)).toEqual(['Kitchen']);
    expect(await context(t, 'hash-unknown')).toBeNull();
  });

  test('many old accounts do not push out the connected one', async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      for (let index = 0; index < 60; index += 1)
        await ctx.db.insert('connectedAccounts', account(`old-${index}`, 'disconnected'));
      await ctx.db.insert('connectedAccounts', account('current', 'connected'));
    });
    await create(t, 'hash-1');
    expect((await context(t, 'hash-1'))?.accounts.map((row) => row.id)).toEqual(['current']);
  });

  test('a new token replaces the old one of the device only', async () => {
    const t = convexTest(schema, modules);
    await create(t, 'phone-1');
    await create(t, 'tablet-1', 'tablet');
    await create(t, 'phone-2');
    expect(await context(t, 'phone-1')).toBeNull();
    expect((await context(t, 'phone-2'))?.userId).toBe('owner');
    expect((await context(t, 'tablet-1'))?.userId).toBe('owner');
  });

  test('sign-out ends the token at once, and a second call changes nothing', async () => {
    const t = convexTest(schema, modules);
    await create(t, 'phone-1');
    await create(t, 'tablet-1', 'tablet');
    const revoke = (tokenHash: string) => t.mutation(sessions.revoke, { internalSecret: SECRET, tokenHash });
    expect(await revoke('phone-1')).toEqual({ revoked: true });
    expect(await context(t, 'phone-1')).toBeNull();
    expect(await context(t, 'tablet-1')).not.toBeNull();
    expect(await revoke('phone-1')).toEqual({ revoked: false });
  });

  test('a session ends by itself, and old rows go away', async () => {
    const t = convexTest(schema, modules);
    await create(t, 'phone-1');
    setSystemTime(new Date(NOW + 46 * DAY));
    expect(await context(t, 'phone-1')).toBeNull();
    for (let index = 0; index < MAX_WIDGET_SESSIONS + 3; index += 1) {
      setSystemTime(new Date(NOW + 46 * DAY + index));
      await t.mutation(sessions.create, {
        internalSecret: SECRET,
        userId: 'owner',
        deviceId: `device-${index}`,
        tokenHash: `hash-${index}`,
        expiresAt: NOW + 90 * DAY,
      });
    }
    const rows = await t.run((ctx) => ctx.db.query('widgetSessions').collect());
    expect(rows).toHaveLength(MAX_WIDGET_SESSIONS);
    expect(rows.some((row) => row.tokenHash === 'phone-1')).toBe(false);
    expect(await context(t, 'hash-0')).toBeNull();
  });

  test('every function needs the internal secret', async () => {
    const t = convexTest(schema, modules);
    await expect(t.query(sessions.context, { tokenHash: 'x' })).rejects.toThrow('internal secret');
    await expect(t.mutation(sessions.revoke, { tokenHash: 'x' })).rejects.toThrow('internal secret');
  });

  test('account deletion sweeps the table and the export hides the hash', () => {
    expect(USER_INLINE_TABLES).toContain('widgetSessions');
    expect(redactExportRow('widgetSessions', { deviceId: 'phone', tokenHash: 'abc' })).toEqual({
      deviceId: 'phone',
      tokenHash: REDACTED,
    });
  });
});
