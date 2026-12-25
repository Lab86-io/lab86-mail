'use client';

import type { ContactAccountStatus } from '@/lib/contacts/lookup';
import { cn } from '@/lib/utils';

/** The plain line for one mailbox's contacts, or null when the user has nothing to do or to wait for. */
export function contactStatusText(status: ContactAccountStatus): string | null {
  switch (status.state) {
    case 'needsReconnect':
      return 'Contacts need permission.';
    case 'syncing':
      return 'Getting your contacts.';
    case 'pending':
      return 'Getting your contacts.';
    case 'error':
      return 'Contacts did not update. Albatross tries again by itself.';
    default:
      // Ready and unsupported need nothing. A paused mailbox shows the mail
      // reconnect line instead.
      return null;
  }
}

/**
 * Settings, Mailboxes: the contact state under each mailbox, with a
 * "Reconnect to add contacts" link when the grant lacks a contact scope. The
 * link runs the usual connect flow; Nylas updates the same grant.
 */
export function ContactsStatusLine({
  status,
  reconnectHref,
}: {
  status?: ContactAccountStatus;
  reconnectHref: string;
}) {
  if (!status) return null;
  const text = contactStatusText(status);
  if (!text) return null;
  return (
    <div
      data-slot="contacts-status"
      className={cn(
        'mt-0.5 truncate text-[11px]',
        status.state === 'needsReconnect' || status.state === 'error'
          ? 'text-[var(--color-text-muted)]'
          : 'text-[var(--color-text-faint)]',
      )}
    >
      {text}
      {status.needsReconnect ? (
        <>
          {' '}
          <a href={reconnectHref} className="font-medium text-[var(--color-accent)] underline">
            Reconnect to add contacts
          </a>
        </>
      ) : null}
    </div>
  );
}
