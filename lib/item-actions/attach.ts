// The item that the user gave to Ask. The first message of a conversation
// carries it, and it stays with that conversation, so "it" keeps its meaning in
// the next message. It is memory only: a reload starts without it. The message
// holds no title, because the title is the word of another person.

import { useClientStore } from '../client-state';
import type { ItemSubject } from './contract';
import { askContext, askMessage } from './delegation';
import { isSecretItem } from './rules';

interface Waiting {
  item: ItemSubject;
  /** The message that carries the item. Another message never takes it. */
  message: string;
}

const MAX_SESSIONS = 20;
let waiting: Waiting | null = null;
const taken = new Map<string, ItemSubject>();

/** Opens Ask with the item and one instruction. Ask sends the message when it is free. */
export function askAboutItem(
  item: ItemSubject,
  instruction: string,
  ask: (prompt: string) => boolean = (prompt) => useClientStore.getState().askAssistant(prompt),
): boolean {
  if (isSecretItem(item)) return false;
  const message = askMessage(item, instruction);
  if (!ask(message)) return false;
  waiting = { item, message };
  return true;
}

/** The context of the attached item for this message of this conversation, or an empty string. */
export function attachedItemContext(sessionId: string | null, message: string): string {
  if (!sessionId) return '';
  if (waiting && waiting.message === message) {
    taken.delete(sessionId);
    taken.set(sessionId, waiting.item);
    waiting = null;
    for (const key of taken.keys()) {
      if (taken.size <= MAX_SESSIONS) break;
      taken.delete(key);
    }
  }
  const item = taken.get(sessionId);
  return item ? askContext(item) : '';
}

/** For the tests. */
export function clearAttachedItems() {
  waiting = null;
  taken.clear();
}
