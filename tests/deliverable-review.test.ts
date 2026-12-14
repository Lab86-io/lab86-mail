import { expect, test } from 'bun:test';
import { deliverableReview } from '../lib/albatross/deliverable-review';
import { createDefaultDocumentModel } from '../lib/documents/model';
import { reviewSpreadsheet } from '../lib/documents/spreadsheet-server';

test('a deliverable needs a matching revision, real content and a visual review of the final slides', async () => {
  const check = deliverableReview();
  const file = { ok: true, documentId: 'doc', revision: 1 };
  const read = async () => ({
    document: { documentId: 'doc', currentRevision: 1, kind: 'deck' },
    text: 'First quarter',
  });
  const create = (changes = {}) => check.check('document_create', { ...file, ...changes }, read);
  expect(await create({ status: 'proposed' })).toBeUndefined();
  expect(await create({ ok: false })).toBeUndefined();
  expect(await check.check('document_get', file, read)).toBeUndefined();
  expect(
    await create({ visualReview: { status: 'passed' }, notes: ['All 8 slides passed.'] }),
  ).toBeUndefined();
  expect(
    await create({ visualReview: { status: 'passed' }, notes: ['An attachment was skipped.'] }),
  ).toContain('notes');
  expect(await create({ visualReview: { status: 'passed' }, publishError: 'offline' })).toContain(
    'Publishing',
  );
  expect(await create()).toContain('visual check');
  expect(await create({ visualReview: { status: 'needs_review' } })).toContain('visual check');
  expect(check.pending()).toHaveLength(1);
  expect(
    await check.check('document_review_slides', { ...file, visualReview: { status: 'passed' } }, read),
  ).toBeUndefined();
  expect(check.pending()).toHaveLength(0);
  expect(await create({ revision: 2 })).toContain('changed');
  await create({ visualReview: { status: 'passed' } });
  expect(check.pending()[0]?.revision).toBe(2);
  expect(
    await check.check('document_edit', { ...file, revision: 3 }, async () => {
      throw Error('offline');
    }),
  ).toContain('verify');
});
test('sheet errors, DOCX blanks and forgotten placeholders block the handoff until fixed', async () => {
  const audit = deliverableReview();
  const file = { ok: true, documentId: 'doc', revision: 1 };
  const sheet = (text: string, notes?: string[]) =>
    audit.check('document_edit', { ...file, notes }, async (name, id) => {
      expect(name).toBe('document_get');
      return { text, document: { documentId: id, currentRevision: 1, kind: 'sheet' } };
    });
  for (const text of ['#REF!', '#DIV/0!', '#VALUE!']) expect(await sheet(text)).toContain('spreadsheet');
  for (const text of ['', '[insert date]', '{{Owner}}', 'TBD'])
    expect(await sheet(text)).toContain('placeholder');
  expect(await sheet('C1: 2', ['omitted'])).toContain('notes');
  expect(await sheet('C1: 2')).toBeUndefined();
  for (const filled of [false, true]) {
    const warning = await audit.check('word_document_create', file, async (name, id) => {
      expect(name).toBe('word_document_get');
      return { documentId: id, revision: 1, blanks: [{ filled }], paragraphs: [{ text: 'Signed' }] };
    });
    if (filled) expect(warning).toBeUndefined();
    else expect(warning).toContain('unfilled');
  }
  expect(audit.pending()).toHaveLength(0);
});

test('recalculates saved formulas in the spreadsheet engine and points to broken cells', async () => {
  const model = createDefaultDocumentModel('sheet', 'Budget');
  if (model.kind !== 'sheet' || model.version !== 1) throw Error('Expected initial grid');
  model.sheets[0].cells = {
    A1: { value: 3 },
    A2: { value: 7 },
    A3: { formula: '=SUM(A1:A2)' },
    B2: { formula: '=A1/0' },
  };
  const result = await deliverableReview().check(
    'document_create',
    { ok: true, documentId: 'budget', revision: 1 },
    async () => ({
      document: { kind: 'sheet', documentId: 'budget', currentRevision: 1, model },
      text: 'A3: =SUM(A1:A2)',
    }),
  );
  expect(result).toContain('Sheet 1 B2');
  Reflect.deleteProperty(model.sheets[0].cells, 'B2');
  expect(await reviewSpreadsheet(model)).toEqual({ checked: 1, errors: [] });
  await expect(reviewSpreadsheet(createDefaultDocumentModel('doc', 'Other'))).rejects.toThrow('Expected');
}, 15000);
