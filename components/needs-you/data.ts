'use client';

import { useConvexAuth, useQuery } from 'convex/react';
import { makeFunctionReference } from 'convex/server';
import { useMemo, useRef, useState } from 'react';
import { create } from 'zustand';
import { useLastSeen } from '@/hooks/use-last-seen';
import type {
  NeedsYouSnapshot,
  ObligationAction,
  ObligationActionResponse,
  ObligationAlbatrossResponse,
  ObligationDraftResponse,
  ObligationReplyResponse,
  ObligationView,
} from '@/lib/obligations/contract';
import { NEWER_MAIL } from '@/lib/obligations/contract';
import { needsYouForDisk } from '@/lib/shell/last-seen-rules';

/*
 * The server side of Needs you (docs/needs-you-phase-1.md, S3 to S8) lands in
 * the same PR as this page, so this branch has no generated references for
 * it. The names here are the contract.
 */

export const needsYouQuery = makeFunctionReference<'query', Record<string, never>, NeedsYouSnapshot>(
  'obligations:needsYou',
);

/** "Push me when something needs me" alone (S8). It writes no other preference field. */
export const setObligationPush = makeFunctionReference<'mutation', { enabled: boolean }, string>(
  'albatrossNotifications:setObligationPush',
);

function useLiveSnapshot(): NeedsYouSnapshot | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(needsYouQuery, isAuthenticated ? {} : 'skip');
}

/** The list as the user saw it last, then the live one. Undefined with nothing to show. */
export function useNeedsYouSnapshot(): NeedsYouSnapshot | undefined {
  return useLastSeen('needs-you', useLiveSnapshot(), needsYouForDisk);
}

/** True when the server answered in this visit. An arrival toast must not compare with an old list. */
export function useNeedsYouIsLive(): boolean {
  return useLiveSnapshot() !== undefined;
}

/** The open items of one Albatross and the items closed today (phase 3, S2). */
export const workObligationsQuery = makeFunctionReference<'query', { workId: string }, ObligationView[]>(
  'obligationViews:forWork',
);

/** The items of one Work thread. Undefined while they load, or before sign-in. */
export function useWorkObligations(workId: string): ObligationView[] | undefined {
  const { isAuthenticated } = useConvexAuth();
  return useQuery(workObligationsQuery, isAuthenticated ? { workId } : 'skip');
}

type Fetch = typeof fetch;

/** Done, a reply, a draft, and a handover change what Albatross can offer (use-capabilities.ts). */
const changeListeners = new Set<() => void>();
export function onObligationChange(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => changeListeners.delete(listener);
}

/**
 * The server said no, so nothing changed. Each other error leaves the result
 * open: the connection can end after the change is saved.
 */
export class RequestRefused extends Error {}

async function post<T>(url: string, body: unknown, failure: string, fetcher: Fetch): Promise<T> {
  const response = await fetcher(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }).catch(() => {
    throw new Error(failure);
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const reason = (data && typeof data.error === 'string' && data.error) || failure;
    throw response.status < 500 ? new RequestRefused(reason) : new Error(reason);
  }
  for (const listener of changeListeners) listener();
  return data as T;
}

const obligationPath = (id: string) => `/api/obligations/${encodeURIComponent(id)}`;

/** Done, Later, Not mine, and Undo. */
export function postObligationAction(
  id: string,
  action: ObligationAction,
  fetcher: Fetch = fetch,
): Promise<ObligationActionResponse> {
  return post(obligationPath(id), action, 'Could not save this change.', fetcher);
}

/**
 * The same, for an item on the screen. An answer to an invitation is for the
 * event that the user saw, and a close is for the mail that the user saw.
 */
export function postSeenObligationAction(
  obligation: Pick<ObligationView, 'id' | 'updatedAt' | 'messageId'>,
  action: ObligationAction,
  fetcher: Fetch = fetch,
): Promise<ObligationActionResponse> {
  const { id, updatedAt, messageId } = obligation;
  if (action.action === 'rsvp') return postObligationAction(id, { version: updatedAt, ...action }, fetcher);
  const seen = action.action === 'undo' || !messageId ? action : { messageId, ...action };
  return postObligationAction(id, seen, fetcher);
}

/** The prepared reply of a mail `reply` obligation. */
export function postObligationDraft(id: string, fetcher: Fetch = fetch): Promise<ObligationDraftResponse> {
  return post(`${obligationPath(id)}/draft`, {}, 'Could not prepare a draft.', fetcher);
}

/** Sends the reply in the thread and closes the obligation. */
export function postObligationReply(
  id: string,
  body: string,
  fetcher: Fetch = fetch,
  messageId?: string,
): Promise<ObligationReplyResponse> {
  const reply = messageId ? { body, messageId } : { body };
  return post(`${obligationPath(id)}/reply`, reply, 'Could not send the reply.', fetcher);
}

type MailItem = Pick<ObligationView, 'id' | 'messageId'>;

/**
 * The mail that the user read before they wrote a reply. The list is live, so
 * a newer mail can take its place while they write. The reply names the mail
 * that they read, and the server refuses it when a newer one came. After that
 * answer the next press is for the mail that is on the screen now.
 */
export function useReadMail(items: readonly MailItem[]) {
  const latest = useRef(items);
  latest.current = items;
  const [read] = useState(() => new Map<string, string>());
  return useMemo(
    () => ({
      /** The reply opens. */
      open({ id, messageId }: MailItem) {
        if (messageId && !read.has(id)) read.set(id, messageId);
      },
      async send<Item extends MailItem, Result>(item: Item, run: (item: Item) => Promise<Result>) {
        const shown = latest.current.find((entry) => entry.id === item.id) ?? item;
        try {
          return await run({ ...item, messageId: read.get(item.id) ?? shown.messageId });
        } catch (caught) {
          if (caught instanceof Error && caught.message === NEWER_MAIL) read.delete(item.id);
          throw caught;
        }
      },
    }),
    [read],
  );
}

/**
 * "Start in Albatross": with a `workId`, the item goes into that thread and a
 * run starts; without one, a new Albatross starts from the item. The
 * instruction is what the user asked for in "Ask Albatross to handle it".
 * The server refuses the start when the item has a newer mail than `messageId`.
 */
export function postObligationAlbatross(
  id: string,
  fetcher: Fetch = fetch,
  homeVersion?: number,
  instruction?: string,
  messageId?: string,
): Promise<ObligationAlbatrossResponse> {
  return post(
    `${obligationPath(id)}/albatross`,
    { homeVersion, ...(instruction ? { instruction } : {}), ...(messageId ? { messageId } : {}) },
    'Could not start this in Albatross.',
    fetcher,
  );
}

/**
 * The same, for an item on the screen. An instruction is for the version that
 * the user read. Without one, a press on an item that has work already goes to
 * that work, so it has no version to compare. The start always names the mail
 * that the user saw.
 */
export function postSeenObligationAlbatross(
  obligation: Pick<ObligationView, 'id' | 'updatedAt' | 'workId' | 'messageId'>,
  instruction?: string,
  fetcher: Fetch = fetch,
): Promise<ObligationAlbatrossResponse> {
  const version = instruction || !obligation.workId ? obligation.updatedAt : undefined;
  return postObligationAlbatross(obligation.id, fetcher, version, instruction, obligation.messageId);
}

/* A one-shot request to open one item on the page. The arrival toast sets
 * it; the page consumes it once. Transient, never persisted. */
interface NeedsYouOpenState {
  request: { id: string; at: number } | null;
  open: (id: string) => void;
  clear: () => void;
}

export const useNeedsYouOpenRequest = create<NeedsYouOpenState>((set) => ({
  request: null,
  open: (id) => set({ request: { id, at: Date.now() } }),
  clear: () => set({ request: null }),
}));

export function requestNeedsYouItem(id: string) {
  useNeedsYouOpenRequest.getState().open(id);
}
