import { after, type NextRequest } from 'next/server';
import { isInternalCronRequest } from '@/lib/cron-auth';
import { processAgentItem } from '@/lib/mail/agent-runtime';
export const runtime = 'nodejs';
export function createAgentWorker(deps = { after, run: processAgentItem }) {
  return async (request: NextRequest) => {
    if (!isInternalCronRequest(request)) return new Response(null, { status: 401 });
    const body = await request.json().catch(() => null);
    if (typeof body?.id !== 'string' || !body.id) return new Response(null, { status: 400 });
    deps.after(() => deps.run(body.id));
    return Response.json({ accepted: true }, { status: 202 });
  };
}
export const POST = createAgentWorker();
