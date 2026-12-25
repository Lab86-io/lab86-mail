import { requireCurrentUser } from '@/lib/auth/current-user';
import { MobileInputError, mobileErrorResponse, mobileJSON, mobileRequestID } from '@/lib/mobile/v1/http';
import { issueWidgetSession, widgetSessionDefaults } from '@/lib/mobile/widget/session';
import { enforceUserRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaults = {
  requireCurrentUser,
  rateLimit: enforceUserRateLimit as (input: {
    userId: string;
    key: string;
    limit: number;
    windowMs: number;
  }) => Promise<unknown>,
  sessions: widgetSessionDefaults,
};

async function deviceID(request: Request): Promise<string> {
  const body = (await request.json()) as { deviceID?: unknown } | null;
  const value = typeof body?.deviceID === 'string' ? body.deviceID.trim() : '';
  if (!/^[A-Za-z0-9._-]{8,200}$/.test(value)) throw new MobileInputError('deviceID is required.');
  return value;
}

/** The signed-in app gets the token of the Inbox widget here, and ends it at sign-out. */
export function createWidgetSessionHandlers(deps: typeof defaults = defaults) {
  return {
    async POST(request: Request) {
      const requestID = mobileRequestID(request);
      try {
        const { userId } = await deps.requireCurrentUser();
        const deviceId = await deviceID(request);
        await deps.rateLimit({ userId, key: 'widget-session', limit: 20, windowMs: 60 * 60_000 });
        const session = await issueWidgetSession({ userId, deviceId }, deps.sessions);
        return mobileJSON(session, { headers: { 'cache-control': 'no-store' } }, requestID);
      } catch (error) {
        return mobileErrorResponse(error, requestID);
      }
    },
    async DELETE(request: Request) {
      const requestID = mobileRequestID(request);
      try {
        const { userId } = await deps.requireCurrentUser();
        await deps.sessions.revoke({ userId, deviceId: await deviceID(request) });
        return mobileJSON({ ok: true }, undefined, requestID);
      } catch (error) {
        return mobileErrorResponse(error, requestID);
      }
    },
  };
}

export const { POST, DELETE } = createWidgetSessionHandlers();
