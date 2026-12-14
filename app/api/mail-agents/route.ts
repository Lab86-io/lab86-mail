import { ConvexError } from 'convex/values';
import { goalRunsEnabled } from '@/lib/albatross/goal-run-contract';
import { stepRunsEnabled } from '@/lib/albatross/step-run-policy';
import { AuthRequiredError, requireCurrentUser } from '@/lib/auth/current-user';
import { api, convexMutation, convexQuery } from '@/lib/hosted/convex';
import { approveAgentItem } from '@/lib/mail/agent-runtime';
import { agentCommand, definitionProblem } from '@/lib/mail/agents';
import { enforceUserRateLimit, RateLimitError, rateLimitJson } from '@/lib/rate-limit';
import { detectSecretShapes } from '@/lib/secure/redact';

export const runtime = 'nodejs';
function problem(error: string, status = 400) {
  return Response.json({ error }, { status });
}
export function createAgentRoute(
  deps = {
    user: requireCurrentUser,
    limit: enforceUserRateLimit,
    mutate: convexMutation,
    query: convexQuery,
    approve: approveAgentItem,
  },
) {
  return async (request: Request) => {
    try {
      const user = await deps.user();
      const { userId } = user;
      await deps.limit({ userId, key: 'mail-agents', limit: 60, windowMs: 60000 });
      if (request.method === 'GET') {
        const params = new URL(request.url).searchParams;
        if (params.get('attention') === '1')
          return Response.json(await deps.query(api.mailAgents.attention, { userId }), {
            headers: { 'Cache-Control': 'private, no-store' },
          });
        const agentId = params.get('agentId');
        return Response.json(
          await deps.query(api.mailAgents.desk, agentId ? { userId, agentId } : { userId }),
          {
            headers: { 'Cache-Control': 'private, no-store' },
          },
        );
      }
      if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json'))
        return problem('Expected JSON.', 415);
      const parsed = agentCommand.safeParse(await request.json().catch(() => null));
      if (!parsed.success) return problem('Check the fields and try again.');
      const cmd = parsed.data;
      if (cmd.op === 'create') {
        const error = definitionProblem(cmd.rule);
        if (error) return problem(error);
        const agentId = await deps.mutate(api.mailAgents.create, { userId, proposed: false, rule: cmd.rule });
        return Response.json({ agentId });
      }
      if (cmd.op === 'work' || cmd.op === 'delegate') {
        if (!stepRunsEnabled()) return problem('Background work is turned off.', 403);
        if (detectSecretShapes(cmd.text).length)
          return problem('Remove sensitive numbers or keys before starting work.');
        const result = await deps.mutate<{ outdated?: boolean }>(api.mailAgents.startWork, {
          ...cmd,
          userId,
          goal: goalRunsEnabled(userId),
        });
        if (result.outdated) return problem('The email changed. Review the latest message.', 409);
        return Response.json(result);
      }
      if (cmd.op === 'stopMonitoring') {
        await deps.mutate(api.mailAgents.stopMonitoring, { userId, workId: cmd.workId });
        return Response.json({ receipt: 'Monitoring stopped' });
      }
      if (cmd.op === 'approve') {
        const result = await deps.approve(user, cmd);
        return result.error ? problem(result.error, 409) : Response.json(result);
      }
      const result =
        'agentId' in cmd
          ? await deps.mutate(api.mailAgents.control, { ...cmd, userId })
          : await deps.mutate(api.mailAgents.decide, { ...cmd, userId });
      return Response.json(result ?? { ok: true });
    } catch (error) {
      if (error instanceof AuthRequiredError) return problem('Sign in to use agents.', 401);
      if (error instanceof RateLimitError) return rateLimitJson(error);
      if (error instanceof ConvexError && typeof error.data === 'string') return problem(error.data, 409);
      return problem('Could not confirm the change. Check the current status before trying again.', 500);
    }
  };
}
export const GET = createAgentRoute();
export const POST = GET;
