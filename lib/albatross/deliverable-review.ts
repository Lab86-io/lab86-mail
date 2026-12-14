// Check the saved revision under the same access rules as the writer. Never
// issue another write to "verify" the first one, even on an ambiguous result.
import { type AlbatrossDocumentModel, sheetGridModel } from '../documents/model';
import { reviewSpreadsheet } from '../documents/spreadsheet-server';

type Saved = {
  document?: {
    documentId: string;
    currentRevision: number;
    kind: string;
    model?: AlbatrossDocumentModel;
    google?: { syncedRevision: number };
  };
  documentId?: string;
  revision?: number;
  text?: string;
  paragraphs?: { text: string }[];
  blanks?: { filled: boolean }[];
};
type Written = {
  ok?: boolean;
  status?: string;
  documentId?: string;
  revision?: number;
  visualReview?: { status: string };
  notes?: string[];
  publishError?: string;
  syncedRevision?: number;
};
const writes = new Set([
  'document_create',
  'document_edit',
  'document_apply_instruction',
  'document_review_slides',
  'word_document_create',
  'word_document_edit',
]);

async function problem(word: boolean, result: Written, saved: Saved) {
  const id = word ? saved.documentId : saved.document?.documentId;
  const revision = word ? saved.revision : saved.document?.currentRevision;
  if (id !== result.documentId || revision !== result.revision)
    return 'The saved file changed. Check the latest revision.';
  if (saved.document?.kind === 'deck' && result.visualReview?.status !== 'passed')
    return 'The latest slides still need a visual check. Review this revision before sharing.';
  if (word && saved.blanks?.some((b) => !b.filled)) return 'This document has unfilled fields.';
  const text = (word ? saved.paragraphs?.map((p) => p.text).join('\n') : saved.text)?.trim();
  const grid = saved.document?.model && sheetGridModel(saved.document.model);
  if (
    !text ||
    (grid &&
      !grid.sheets.some((sheet) =>
        Object.values(sheet.cells).some((cell) => cell.formula?.trim() || String(cell.value ?? '').trim()),
      )) ||
    /\b(?:lorem ipsum|TBD|TK_PLACEHOLDER)\b|\[(?:insert|replace|your name|fill in)\b|\{\{[^}]+\}\}/i.test(
      text,
    )
  )
    return 'Check the file for empty content or unfinished placeholders.';
  if (
    saved.document?.kind === 'sheet' &&
    /#(?:REF!|DIV\/0!|NAME\?|VALUE!|NUM!|NULL!|N\/A\b|SPILL!)/i.test(text)
  )
    return 'Check the spreadsheet for broken references or calculation errors.';
  if (saved.document?.kind === 'sheet' && saved.document.model) {
    const { errors } = await reviewSpreadsheet(saved.document.model);
    if (errors.length)
      return `Calculation errors in ${errors.join(', ')}. Check these cells before using the totals.`;
  }
  // A successful slide composition also sends its normal summary in notes.
  if (
    result.notes?.some(
      (note) => saved.document?.kind !== 'deck' || /was skipped|did not build|not used/i.test(note),
    )
  )
    return 'Check the file notes for missing content.';
}

export type FileReview = {
  id: string;
  revision: number;
  warning?: string;
  unpublished: boolean;
  syncedRevision?: number;
  url?: string;
};

export function deliverableReview(
  previous: readonly FileReview[] = [],
  persist?: (reviews: FileReview[]) => Promise<void>,
) {
  type Entry = Omit<FileReview, 'id'>;
  const files = new Map<string, Entry>(previous.map(({ id, ...entry }) => [id, entry]));
  // A retried tool can replay a successful write from before a later clean edit.
  // Keep its latest revision even after every warning has been resolved.
  const snapshot = () =>
    Array.from(files, ([id, entry]) => ({
      id,
      revision: entry.revision,
      unpublished: entry.unpublished,
      ...(entry.syncedRevision !== undefined ? { syncedRevision: entry.syncedRevision } : {}),
      ...(entry.url ? { url: entry.url } : {}),
      ...(entry.warning ? { warning: entry.warning } : {}),
    }));
  const warning = (entry: Entry) =>
    entry.warning ??
    (entry.unpublished ? 'The private file was saved. Publishing did not finish.' : undefined);
  function confirmSync(entry: Entry) {
    entry.syncedRevision = entry.revision;
    entry.unpublished = false;
  }
  return {
    snapshot,
    // The model also sees the raw tool result. Do not repeat a stale publish
    // error there or change the original checkpoint.
    output(result: unknown, reviewWarning?: string) {
      const write = result as Written;
      if (
        write?.ok &&
        write.publishError &&
        write.documentId &&
        write.revision !== undefined &&
        files.get(write.documentId)?.syncedRevision === write.revision
      ) {
        const { publishError: _, ...saved } = write;
        result = { ...saved, syncedRevision: write.revision };
      }
      return reviewWarning ? { ...(result as object), reviewWarning } : result;
    },
    pending: () =>
      snapshot().flatMap((entry) => {
        const message = warning(entry);
        return message ? [{ ...entry, warning: message }] : [];
      }),
    async check(name: string, result: Written, read: (tool: string, id: string) => Promise<Saved>) {
      const id = result?.documentId;
      const revision = result?.revision;
      if (!result?.ok || result.status === 'proposed' || !id) return;
      const current = files.get(id);
      // A visual check can update the draft. Only a confirmed sync of that
      // revision can discharge a previous failed publish.
      if (name === 'document_publish_google') {
        if (
          current &&
          result.syncedRevision === current.revision &&
          current.syncedRevision !== current.revision
        ) {
          confirmSync(current);
          await persist?.(snapshot());
        }
        return;
      }
      if (!writes.has(name) || revision === undefined || (current && current.revision > revision)) return;
      const word = name.startsWith('word_');
      const entry: Entry = {
        revision,
        ...(current?.url ? { url: current.url } : {}),
        unpublished: !!result.publishError || !!current?.unpublished,
        warning: 'Could not verify the saved revision. Open it before using it.',
      };
      // Only an explicit sync distinguishes a published revision from a
      // private one that has never been submitted for publication.
      if (current?.syncedRevision === revision) confirmSync(entry);
      files.set(id, entry);
      // If the worker disappears during readback, the retry still requires verification.
      await persist?.(snapshot());
      try {
        const saved = await read(word ? 'word_document_get' : 'document_get', id);
        if (
          saved.document?.documentId === id &&
          saved.document.currentRevision === revision &&
          saved.document.google?.syncedRevision === revision
        )
          confirmSync(entry);
        entry.warning = await problem(word, result, saved);
      } catch {
        // Losing read access is a review condition. The write already succeeded.
      }
      await persist?.(snapshot());
      return warning(entry);
    },
  };
}
