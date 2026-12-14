import { attachmentText } from '../ai/chat-upload-content';
import { fetchEmailAttachment } from '../attachments/fetch-store';
import { extractContent, MAX_DOWNLOAD_BYTES, supportedContent } from '../content/extract';
import { truncateText } from '../shared/text';
import type { readThreadOutput } from '../tools/mail';

type Thread = ReturnType<typeof readThreadOutput>;
type Pair = Pick<Thread, 'account' | 'threadId'>;

// Only read ids returned by the verified thread, never a model-supplied file
// locator. Bound network work, expanded text and provider spend across the run.
export function selectionReader(userId: string, sources: Pair[], fetchFile = fetchEmailAttachment) {
  let remaining = 8;
  let characters = 36_000;
  const seen = new Set<string>();
  const partial = new Set<string>();
  const identity = (t: Pair) => JSON.stringify([t.account, t.threadId]);
  const allowed = new Set(sources.map(identity));
  const results = new Map<string, Promise<{ text?: string; partial: boolean }>>();
  async function read(
    account: string,
    messageId: string,
    file: NonNullable<Thread['messages'][number]['attachments']>[number],
  ) {
    const { attachmentId, filename, mimeType = '', size = 0 } = file;
    if (
      !attachmentId ||
      size > MAX_DOWNLOAD_BYTES ||
      !supportedContent(mimeType, filename) ||
      !remaining ||
      !characters
    )
      return { partial: true };
    remaining--;
    try {
      const { bytes } = await fetchFile(userId, account, attachmentId, messageId, filename);
      if (!bytes.length || bytes.length > MAX_DOWNLOAD_BYTES) return { partial: true };
      const office = /\.(docx|xlsx|pptx)$/i.test(filename);
      const result = office
        ? { text: await attachmentText(bytes, filename, 'application/octet-stream'), partial: false }
        : await extractContent(bytes, mimeType, filename);
      const text = truncateText(result.text, Math.min(characters, 9000));
      characters = Math.max(0, characters - text.length);
      return { text, partial: result.partial || !text.trim() || text.length < result.text.length };
    } catch {
      return { partial: true };
    }
  }
  return {
    allows: (target: Pair) => allowed.has(identity(target)),
    complete: () => seen.size === allowed.size && partial.size === 0,
    enrich: async (thread: Thread) => {
      if (!thread || !allowed.has(identity(thread)) || !thread.messages?.length)
        return { ok: false, message: 'Selected conversation unavailable.' };
      let incomplete =
        thread.truncated || thread.messages.some((m) => !m.body?.trim() || m.body.endsWith('…'));
      partial.add(identity(thread));
      const files = [];
      for (const message of thread.messages) {
        for (const file of message.attachments ?? []) {
          if (files.length >= 12) {
            return { ...thread, files, filesTruncated: true };
          }
          const key = JSON.stringify([thread.account, message.messageId, file.attachmentId]);
          if (!results.has(key)) results.set(key, read(thread.account, message.messageId, file));
          const result = await results.get(key);
          if (result?.partial) incomplete = true;
          files.push({ messageId: message.messageId, filename: file.filename, ...result });
        }
      }
      seen.add(identity(thread));
      if (!incomplete) partial.delete(identity(thread));
      return { ...thread, files, incomplete };
    },
  };
}
