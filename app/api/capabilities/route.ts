import { NextResponse } from 'next/server';
import { AuthRequiredError, requireCurrentUser } from '@/lib/auth/current-user';
import { loadCapabilities } from '@/lib/capabilities/service';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const defaults = { requireCurrentUser, loadCapabilities: (userId: string) => loadCapabilities(userId) };

/** GET: what Albatross can do for this user now, the most useful first. */
export function createCapabilitiesGet(overrides: Partial<typeof defaults> = {}) {
  const deps = { ...defaults, ...overrides };
  return async function GET() {
    try {
      const user = await deps.requireCurrentUser();
      return NextResponse.json({ ok: true, capabilities: await deps.loadCapabilities(user.userId) });
    } catch (error) {
      if (error instanceof AuthRequiredError)
        return NextResponse.json({ ok: false, error: error.message }, { status: 401 });
      console.error('[capabilities] failed', error instanceof Error ? error.name : 'error');
      return NextResponse.json({ ok: false, error: 'Could not load this list.' }, { status: 500 });
    }
  };
}

export const GET = createCapabilitiesGet();
