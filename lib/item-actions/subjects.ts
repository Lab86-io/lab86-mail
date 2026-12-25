// The things that a surface already holds, as items with actions. Each surface
// keeps its own data: it only names what the actions need.

import type { ItemSubject } from './contract';
import { holdsSignInCode } from './rules';

/** Only a link that a browser can open safely becomes an action. */
function httpsLink(raw: string | undefined): string | undefined {
  try {
    return raw && new URL(raw).protocol === 'https:' ? raw : undefined;
  } catch {
    return undefined;
  }
}

/** A row of a mail list, or the mail that is open. */
export function mailSubject(
  kind: 'mail_row' | 'mail_open',
  mail: {
    accountId: string;
    threadId: string;
    messageId?: string;
    subject?: string;
    from?: string;
    /** The first words of the mail: a sign-in code is often there, and not in the subject. */
    preview?: string;
    /** The smart category of the thread. */
    category?: string;
    /** The reader read the whole thread, and a message of it holds a code. */
    signInCode?: boolean;
  },
): ItemSubject {
  return {
    kind,
    id: mail.threadId,
    title: mail.subject?.trim() || '(no subject)',
    ...(mail.from ? { from: mail.from } : {}),
    place: 'Mail',
    accountId: mail.accountId,
    threadId: mail.threadId,
    ...(mail.messageId ? { messageId: mail.messageId } : {}),
    ...(mail.signInCode || mail.category === 'codes' || holdsSignInCode(mail.subject, mail.preview)
      ? { facts: { signInCode: true } }
      : {}),
  };
}

export function contactSubject(contact: { name: string; email: string }, accountId: string): ItemSubject {
  return {
    kind: 'contact',
    id: contact.email,
    title: contact.name || contact.email,
    ...(contact.name ? { from: contact.name } : {}),
    email: contact.email,
    accountId,
  };
}

export function fileSubject(file: { id: string; name: string; webUrl?: string }, place: string): ItemSubject {
  const url = httpsLink(file.webUrl);
  return { kind: 'file', id: file.id, title: file.name, place, ...(url ? { url } : {}) };
}

/** A send that did not go out, or that nobody can confirm. */
export function failedSendSubject(send: {
  id: string;
  subject?: string;
  to?: string;
  account?: string;
  /** The provider got it, and then no answer came back: it can be out already. */
  uncertain?: boolean;
}): ItemSubject {
  return {
    kind: 'failed_send',
    id: send.id,
    title: send.subject?.trim() || send.to?.trim() || 'Your message',
    ...(send.to ? { from: send.to } : {}),
    ...(send.account ? { accountId: send.account } : {}),
    facts: { outcome: send.uncertain ? 'uncertain' : 'failed' },
  };
}

/** What an inbox agent found or prepared for one mail. */
export function agentItemSubject(item: {
  _id: string;
  subject: string;
  sender: string;
  accountId: string;
  threadId: string;
  messageId: string;
  workId?: string;
  status: string;
}): ItemSubject {
  return {
    kind: 'agent_result',
    id: item._id,
    title: item.subject.trim() || item.sender,
    from: item.sender,
    accountId: item.accountId,
    threadId: item.threadId,
    messageId: item.messageId,
    ...(item.workId ? { workId: item.workId } : {}),
    facts: { outcome: item.status === 'failed' ? 'failed' : 'ready' },
  };
}
