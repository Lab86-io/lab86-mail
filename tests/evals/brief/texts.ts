import type { EvalItem, EvalMessage, EvalSource } from './types';

// The words that an invented item holds. The score looks for each quote in them.

/** The subject that the ledger reads for one message: its own, or the subject of the thread. */
export function subjectOf(
  source: Extract<EvalSource, { type: 'mail' }>,
  message: EvalMessage,
  index: number,
) {
  return message.subject ?? (index ? `Re: ${source.subject}` : source.subject);
}

/** The subject and the words of each mail message, by its id. */
export function messageTexts(items: readonly EvalItem[]): Map<string, string> {
  return new Map(
    items.flatMap(({ id, source }) =>
      source.type === 'mail'
        ? source.messages.map((entry, index): [string, string] => [
            `${id}-m${index + 1}`,
            `${subjectOf(source, entry, index)}\n${entry.body}`,
          ])
        : [],
    ),
  );
}

/** The words of a mail, an event, or a file. Undefined for a connector item: its row has the words. */
export function writtenText({ source }: EvalItem): string | undefined {
  if (source.type === 'mail')
    return source.messages
      .flatMap((entry, index) => [subjectOf(source, entry, index), entry.body])
      .join('\n');
  if (source.type === 'event') return [source.title, source.description ?? ''].join('\n');
  if (source.type === 'drive') return [source.title, source.text].join('\n');
  return undefined;
}
