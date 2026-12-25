'use client';

// The app behind the item actions: the routes, the tools, and the screens that
// each surface already uses. Nothing here is a second way to do a thing.

import { postObligationAction, postObligationAlbatross } from '@/components/needs-you/data';
import { callTool } from '@/lib/api-client';
import { useClientStore } from '@/lib/client-state';
import type { ItemSubject } from '@/lib/item-actions/contract';
import type { ItemActionDeps } from '@/lib/item-actions/run';
import { sendAgentCommand } from '@/lib/mail/agent-client';

function openEvent(item: ItemSubject) {
  const store = useClientStore.getState();
  if (item.accountId && item.calendarId && item.eventId && item.startAt)
    store.setCalendarSearchTarget({
      accountId: item.accountId,
      calendarId: item.calendarId,
      eventId: item.eventId,
      startIso: new Date(item.startAt).toISOString(),
    });
  store.setPrimaryView('calendar');
}

export const appItemActionDeps: ItemActionDeps = {
  tool: (name, args) => callTool(name, args),
  obligation: (id, action) => postObligationAction(id, action),
  startObligation: (id, { version, instruction }) => postObligationAlbatross(id, fetch, version, instruction),
  startWork: async (text) => ({
    workId: (await sendAgentCommand({ op: 'work', requestId: crypto.randomUUID(), text })).workId,
  }),
  openUrl: (url) => {
    window.open(url, '_blank', 'noopener,noreferrer');
  },
  openMail: (threadAccount, selectedThreadId) => useClientStore.setState({ threadAccount, selectedThreadId }),
  openEvent,
  openTask: (cardId) => {
    const store = useClientStore.getState();
    store.setPendingOpenCardId(cardId);
    store.setPrimaryView('tasks');
  },
  openWork: (workId) => {
    const store = useClientStore.getState();
    store.setPrimaryView('albatrosses');
    store.setSelectedWorkId(workId);
  },
  openReply: (item) =>
    useClientStore.getState().openComposeReply({
      mode: 'reply',
      threadId: item.threadId as string,
      messageId: item.messageId as string,
      account: item.accountId as string,
    }),
  write: (item) =>
    useClientStore.getState().openComposeNew({
      to: item.email,
      ...(item.kind === 'contact' ? {} : { subject: item.title }),
    }),
  findMail: (email) => {
    const store = useClientStore.getState();
    store.setQuery(`(from:${email} OR to:${email}) -in:trash -in:spam`);
    store.setSelectedThread(null);
    store.setPrimaryView('mail');
  },
  now: () => Date.now(),
};
