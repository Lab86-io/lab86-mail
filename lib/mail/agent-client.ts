import type { AgentCommand } from './agents';
export async function sendAgentCommand(command: AgentCommand) {
  const response = await fetch('/api/mail-agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result as { agentId?: string; queued?: number; receipt?: string; workId?: string };
}
