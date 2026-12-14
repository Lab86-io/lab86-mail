// Check the saved revision under the same access rules as the writer. Never
// issue another write to "verify" the first one, even on an ambiguous result.
import type { AlbatrossDocumentModel } from '../documents/model';
import { reviewSpreadsheet } from '../documents/spreadsheet-server';

type Saved = {
  document?: { documentId: string; currentRevision: number; kind: string; model?: AlbatrossDocumentModel };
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
  if (
    !text ||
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
  if (result.publishError) return 'The private file was saved. Publishing did not finish.';
  // A successful slide composition also sends its normal summary in notes.
  if (
    result.notes?.some(
      (note) => saved.document?.kind !== 'deck' || /was skipped|did not build|not used/i.test(note),
    )
  )
    return 'Check the file notes for missing content.';
}

export function deliverableReview() {
  const files = new Map<string, { revision: number; warning?: string }>();
  return {
    pending: () => Array.from(files, ([id, entry]) => ({ id, ...entry })).filter((e) => e.warning),
    async check(name: string, result: Written, read: (tool: string, id: string) => Promise<Saved>) {
      const id = result?.documentId;
      const revision = result?.revision;
      if (!writes.has(name) || !result?.ok || result.status === 'proposed' || !id || revision === undefined)
        return;
      const word = name.startsWith('word_');
      const current = files.get(id);
      if (current && current.revision > revision) return;
      const entry = {
        revision,
        warning: 'Could not verify the saved revision. Open it before using it.' as string | undefined,
      };
      files.set(id, entry);
      try {
        const saved = await read(word ? 'word_document_get' : 'document_get', id);
        entry.warning = await problem(word, result, saved);
      } catch {
        // Losing read access is a review condition. The write already succeeded.
      }
      return entry.warning;
    },
  };
}
