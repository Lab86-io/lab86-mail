import { mobileJSON, mobileRequestID } from '@/lib/mobile/v1/http';
import { runWidgetAction } from '@/lib/mobile/widget/actions';
import { widgetErrorResponse } from '@/lib/mobile/widget/http';
import { requireWidgetContext } from '@/lib/mobile/widget/session';
import { enforceUserRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaults = {
  context: (request: Request) => requireWidgetContext(request),
  rateLimit: enforceUserRateLimit as (input: {
    userId: string;
    key: string;
    limit: number;
    windowMs: number;
  }) => Promise<unknown>,
  run: runWidgetAction as (...args: Parameters<typeof runWidgetAction>) => Promise<unknown>,
};

/** Done, Archive, and Undo from a button on the Inbox widget. */
export function createWidgetActionPost(deps: typeof defaults = defaults) {
  return async function widgetActionPost(request: Request) {
    const requestID = mobileRequestID(request);
    try {
      const context = await deps.context(request);
      await deps.rateLimit({
        userId: context.userId,
        key: 'widget-action',
        limit: 60,
        windowMs: 5 * 60_000,
      });
      return mobileJSON(await deps.run(context, await request.json()), undefined, requestID);
    } catch (error) {
      return widgetErrorResponse(error, requestID);
    }
  };
}

export const POST = createWidgetActionPost();
