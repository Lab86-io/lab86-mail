import { mobileJSON, mobileRequestID } from '@/lib/mobile/v1/http';
import { widgetErrorResponse } from '@/lib/mobile/widget/http';
import { loadWidgetInbox, parseWidgetScope, widgetRowLimit } from '@/lib/mobile/widget/inbox';
import { endWidgetSession, requireWidgetContext } from '@/lib/mobile/widget/session';
import { enforceLocalRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaults = {
  context: (request: Request) => requireWidgetContext(request),
  load: loadWidgetInbox as (...args: Parameters<typeof loadWidgetInbox>) => Promise<unknown>,
};

/** The rows of the Inbox widget. WidgetKit asks for them while the app is closed. */
export function createWidgetInboxGet(deps: typeof defaults = defaults) {
  return async function widgetInboxGet(request: Request) {
    const requestID = mobileRequestID(request);
    try {
      const context = await deps.context(request);
      enforceLocalRateLimit({
        userId: context.userId,
        key: 'widget-inbox',
        limit: 60,
        windowMs: 5 * 60_000,
      });
      const params = new URL(request.url).searchParams;
      const scope = parseWidgetScope(params.get('scope'));
      const inbox = await deps.load(context, scope, widgetRowLimit(params.get('limit')));
      return mobileJSON(inbox, { headers: { 'cache-control': 'no-store' } }, requestID);
    } catch (error) {
      return widgetErrorResponse(error, requestID);
    }
  };
}

export const GET = createWidgetInboxGet();

/** Sign-out: the device ends its widget token with the token itself. */
export function createWidgetInboxDelete(end: (request: Request) => Promise<void> = endWidgetSession) {
  return async function widgetInboxDelete(request: Request) {
    const requestID = mobileRequestID(request);
    try {
      // A caller without a real token has no user id, so one limit covers all of them.
      enforceLocalRateLimit({ userId: 'anyone', key: 'widget-end', limit: 300, windowMs: 5 * 60_000 });
      await end(request);
      return mobileJSON({ ok: true }, undefined, requestID);
    } catch (error) {
      return widgetErrorResponse(error, requestID);
    }
  };
}

export const DELETE = createWidgetInboxDelete();
