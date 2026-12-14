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

type Selection = NonNullable<Extract<AgentCommand, { op: 'work' }>['selection']>;

// Keep ambiguous starts with the Area, even if the dialog closes or the selection changes.
export function createSelectionStarter() {
  const pending = new Map<string, string>();
  return async (text: string, selection: Selection) => {
    const key = JSON.stringify([text, selection]);
    const requestId = pending.get(key) ?? crypto.randomUUID();
    pending.set(key, requestId);
    const result = await sendAgentCommand({ op: 'work', text, selection, requestId });
    if (!result.workId) throw Error('Check Work before retrying.');
    if (pending.get(key) === requestId) pending.delete(key);
    return result.workId;
  };
}
