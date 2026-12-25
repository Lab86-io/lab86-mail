import { createHash, randomBytes } from 'node:crypto';
import { api, convexMutation, convexQuery } from '@/lib/hosted/convex';

// The sign-in of the Inbox widget (docs/inbox-widget.md). The app asks for a
// token with its Clerk session and keeps it in the shared Keychain. The widget
// sends it in WIDGET_TOKEN_HEADER. No new setting is necessary: the token is
// random, and the server stores only its hash.

export const WIDGET_TOKEN_HEADER = 'x-lab86-widget-token';
/** The app renews the token when it opens. A phone that is not used signs its widget out. */
export const WIDGET_SESSION_MS = 30 * 24 * 60 * 60_000;
const TOKEN_PATTERN = /^wgt_[A-Za-z0-9_-]{43}$/;

export interface WidgetContext {
  userId: string;
  expiresAt: number;
  accounts: Array<{ id: string; email: string; name: string | null }>;
  areas: Array<{ id: string; name: string }>;
}

export class WidgetSessionError extends Error {
  constructor() {
    super('Open Albatross to sign in to the widget again.');
    this.name = 'WidgetSessionError';
  }
}

export function hashWidgetToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export interface WidgetSessionDependencies {
  create(input: { userId: string; deviceId: string; tokenHash: string; expiresAt: number }): Promise<unknown>;
  randomToken(): string;
  now(): number;
}

export const widgetSessionDefaults: WidgetSessionDependencies = {
  create: (input) => convexMutation(api.widgetSessions.create, input),
  randomToken: () => `wgt_${randomBytes(32).toString('base64url')}`,
  now: () => Date.now(),
};

export async function issueWidgetSession(
  input: { userId: string; deviceId: string },
  deps: WidgetSessionDependencies = widgetSessionDefaults,
): Promise<{ token: string; expiresAt: number }> {
  const token = deps.randomToken();
  const expiresAt = deps.now() + WIDGET_SESSION_MS;
  await deps.create({ ...input, tokenHash: hashWidgetToken(token), expiresAt });
  return { token, expiresAt };
}

function widgetToken(request: Request): string {
  const token = request.headers.get(WIDGET_TOKEN_HEADER)?.trim() || '';
  if (!TOKEN_PATTERN.test(token)) throw new WidgetSessionError();
  return token;
}

/** The owner of the widget token on a request. Throws WidgetSessionError when there is none. */
export async function requireWidgetContext(
  request: Request,
  read: (tokenHash: string) => Promise<WidgetContext | null> = (tokenHash) =>
    convexQuery<WidgetContext | null>(api.widgetSessions.context, { tokenHash }),
): Promise<WidgetContext> {
  const context = await read(hashWidgetToken(widgetToken(request)));
  if (!context) throw new WidgetSessionError();
  return context;
}

/** Ends the session of the token on the request. A second call changes nothing. */
export async function endWidgetSession(
  request: Request,
  revoke: (tokenHash: string) => Promise<unknown> = (tokenHash) =>
    convexMutation(api.widgetSessions.revoke, { tokenHash }),
): Promise<void> {
  await revoke(hashWidgetToken(widgetToken(request)));
}
