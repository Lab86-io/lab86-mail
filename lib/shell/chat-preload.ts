// Starts the read of the last conversation before the reader opens Ask, so the
// words are there when the panel arrives. The answer stays in memory for a
// short time, for one user, and is used once: a conversation can grow on
// another device.

import { lastSeenOwner } from './last-seen';

const KEEP_MS = 60_000;

/** Ask opens the last conversation again only while it is this recent. */
export const CHAT_RESTORE_WINDOW_MS = 30 * 60_000;

type Fetch = typeof fetch;
let waiting: { id: string; at: number; owner: string | null; answer: Promise<unknown> } | null = null;

/** The conversation. A refused read is a failure, so that no error text opens as a chat. */
async function read(id: string, fetcher: Fetch): Promise<any> {
  const response = await fetcher(`/api/chats?id=${encodeURIComponent(id)}&validateInbox=1`);
  if (!response.ok) throw new Error(`The conversation did not load (${response.status}).`);
  return response.json();
}

/** Starts the read once. A failed read leaves nothing, so the open asks again. */
export function preloadChat(id: string | null | undefined, fetcher: Fetch = fetch) {
  if (!id || (waiting?.id === id && Date.now() - waiting.at < KEEP_MS)) return;
  const answer = read(id, fetcher);
  const entry = { id, at: Date.now(), owner: lastSeenOwner(), answer };
  waiting = entry;
  entry.answer.catch(() => {
    if (waiting === entry) waiting = null;
  });
}

/** The answer of the preload when it is young and good, or a new read. */
export function readChat(id: string, fetcher: Fetch = fetch): Promise<any> {
  const entry = waiting;
  waiting = null;
  const again = () => read(id, fetcher);
  if (entry?.id === id && entry.owner === lastSeenOwner() && Date.now() - entry.at < KEEP_MS)
    return entry.answer.catch(again);
  return again();
}
