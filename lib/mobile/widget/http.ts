import { mobileErrorResponse, mobileJSON } from '@/lib/mobile/v1/http';
import { WidgetSessionError } from './session';

/** The v1 error body, and one more code: the widget must ask for a new sign-in. */
export function widgetErrorResponse(error: unknown, requestID: string): Response {
  if (!(error instanceof WidgetSessionError)) return mobileErrorResponse(error, requestID);
  return mobileJSON(
    { ok: false, requestID, error: { code: 'WIDGET_SIGN_IN', message: error.message, retryable: false } },
    { status: 401 },
    requestID,
  );
}
