import type { HeldSealedAttachment } from '@/lib/files/draft-attachments';
import { api, convexMutation, convexQuery } from '@/lib/hosted/convex';
import type { sendNylasMessage } from '@/lib/nylas/provider';

const outbox = api.mailOutbox;
/**
 * A held send. `sealedAttachments` are files with saved details from
 * Passwords and IDs: the outbox keeps their references only, and the
 * dispatch fills them when the hold ends (lib/files/draft-attachments.ts), so
 * a saved value is never in storage.
 */
export type OutboxPayload = Omit<Parameters<typeof sendNylasMessage>[0], 'sendAt' | 'useDraft'> & {
  sealedAttachments?: HeldSealedAttachment[];
};
export type OutboxReceipt = { id: string; fireAt: number; undoSeconds: number; status: string };
export async function enqueueOutbox(
  userId: string,
  key: string,
  undoSeconds: number,
  payload: OutboxPayload,
): Promise<OutboxReceipt> {
  const url = await convexMutation<string>(outbox.uploadUrl, {});
  // Store attachments outside Convex documents' size limit. Buffer.toJSON must
  // not leak into the provider payload; the Nylas SDK accepts base64 content.
  const attachments = payload.attachments?.map((attachment) => ({
    ...attachment,
    content: Buffer.isBuffer(attachment.content) ? attachment.content.toString('base64') : attachment.content,
  }));
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...payload, userId, attachments }),
  });
  if (!response.ok) throw new Error('Could not hold the message. Nothing was sent.');
  const { storageId } = await response.json();
  return convexMutation(outbox.enqueue, { userId, key, undoSeconds, payloadId: storageId });
}
export const cancelOutbox = (userId: string, key: string) =>
  convexMutation<boolean>(outbox.cancel, { userId, key });
/** `held` is false when the outbox has no record of this send: it did not arrive, or its record is too old. */
export async function outboxStatus(userId: string, key: string) {
  const answer = await convexQuery<Partial<OutboxReceipt> & { status: string }>(outbox.status, {
    userId,
    key,
  });
  return { ...answer, held: answer.status !== 'unknown' || Boolean(answer.id) };
}
export const claimOutbox = (userId: string, key: string) =>
  convexMutation<{ url: string } | null>(outbox.claim, { userId, key });
export const completeOutbox = (
  userId: string,
  key: string,
  status: 'sent' | 'failed' | 'unknown',
  messageId?: string,
) => convexMutation(outbox.complete, { userId, key, status, messageId });
