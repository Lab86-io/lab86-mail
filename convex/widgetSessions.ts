import { v } from 'convex/values';
import { mutation, query } from './_generated/server';
import { now, requireInternalSecret } from './lib';

// The Inbox widget of the phone app (docs/inbox-widget.md). WidgetKit runs the
// widget outside the app, so it has no Clerk session. The signed-in app asks
// for one session row per device; the device keeps the token in its Keychain
// and this table keeps only the SHA-256 of it. A session can list a few mail
// rows and close one of them. It cannot read a message body, send, or delete.

/** One person can have this many phones and tablets with a widget. */
export const MAX_WIDGET_SESSIONS = 12;
const MAX_ACCOUNTS = 30;
const MAX_AREAS = 60;

export const create = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    deviceId: v.string(),
    tokenHash: v.string(),
    expiresAt: v.number(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const at = now();
    const rows = await ctx.db
      .query('widgetSessions')
      .withIndex('by_user', (q) => q.eq('userId', args.userId))
      .collect();
    // A new token replaces the old one of this device, and old rows go away.
    const kept = [];
    for (const row of rows) {
      if (row.deviceId === args.deviceId || row.expiresAt <= at) await ctx.db.delete(row._id);
      else kept.push(row);
    }
    kept.sort((left, right) => right.createdAt - left.createdAt);
    for (const row of kept.slice(MAX_WIDGET_SESSIONS - 1)) await ctx.db.delete(row._id);
    await ctx.db.insert('widgetSessions', {
      userId: args.userId,
      deviceId: args.deviceId,
      tokenHash: args.tokenHash,
      createdAt: at,
      expiresAt: args.expiresAt,
    });
    return { expiresAt: args.expiresAt };
  },
});

/** The device ends its own session with the token it holds, also after the app signed out. */
export const revoke = mutation({
  args: { internalSecret: v.optional(v.string()), tokenHash: v.string() },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const session = await ctx.db
      .query('widgetSessions')
      .withIndex('by_token', (q) => q.eq('tokenHash', args.tokenHash))
      .unique();
    if (session) await ctx.db.delete(session._id);
    return { revoked: Boolean(session) };
  },
});

/**
 * The owner of a widget token, with the names that the widget settings list.
 * Null for a token that is unknown, revoked, or past its end.
 */
export const context = query({
  args: { internalSecret: v.optional(v.string()), tokenHash: v.string() },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const session = await ctx.db
      .query('widgetSessions')
      .withIndex('by_token', (q) => q.eq('tokenHash', args.tokenHash))
      .unique();
    if (!session || session.expiresAt <= now()) return null;
    const [accounts, areas] = await Promise.all([
      ctx.db
        .query('connectedAccounts')
        .withIndex('by_user', (q) => q.eq('userId', session.userId))
        // Old accounts leave before the limit, so they cannot push out one that is connected.
        .filter((q) => q.neq(q.field('status'), 'disconnected'))
        .take(MAX_ACCOUNTS),
      ctx.db
        .query('areas')
        .withIndex('by_user_status', (q) => q.eq('userId', session.userId).eq('status', 'active'))
        .take(MAX_AREAS),
    ]);
    return {
      userId: session.userId,
      expiresAt: session.expiresAt,
      accounts: accounts.map((row) => ({
        id: row.accountId,
        email: row.email,
        name: row.displayName ?? null,
      })),
      areas: areas
        .sort((a, b) => (a.priority ?? 99) - (b.priority ?? 99) || a.name.localeCompare(b.name))
        .map((row) => ({ id: String(row._id), name: row.name })),
    };
  },
});
