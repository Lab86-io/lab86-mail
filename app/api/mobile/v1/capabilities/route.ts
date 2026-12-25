import { requireCurrentUser } from '@/lib/auth/current-user';
import { loadCapabilities } from '@/lib/capabilities/service';
import { capabilityListV1 } from '@/lib/mobile/v1/capability-list';
import { mobileErrorResponse, mobileJSON, mobileRequestID } from '@/lib/mobile/v1/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaults = { requireCurrentUser, loadCapabilities: (userId: string) => loadCapabilities(userId) };

// CapabilityList in the mobile v1 contract: the same list as GET /api/capabilities.
export function createMobileCapabilitiesGet(deps = defaults) {
  return async function mobileCapabilitiesGet(request: Request) {
    const requestID = mobileRequestID(request);
    try {
      const user = await deps.requireCurrentUser();
      return mobileJSON(
        capabilityListV1(await deps.loadCapabilities(user.userId), new Date()),
        undefined,
        requestID,
      );
    } catch (error) {
      return mobileErrorResponse(error, requestID);
    }
  };
}

export const GET = createMobileCapabilitiesGet();
