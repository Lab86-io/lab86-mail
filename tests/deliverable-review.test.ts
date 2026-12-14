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
  await check.check('document_publish_google', { ok: true, documentId: 'doc', syncedRevision: 1 }, read);
  expect(check.pending()).toHaveLength(0);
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

test('reviewing updated slides never implies they were published', async () => {
  const audit = deliverableReview();
  const file = { ok: true, documentId: 'deck' };
  const saved = (currentRevision: number) => async () => ({
    document: { documentId: 'deck', kind: 'deck', currentRevision },
    text: 'Q3 results',
  });
  expect(
    await audit.check(
      'document_create',
      { ...file, revision: 1, publishError: 'Review before publishing' },
      saved(1),
    ),
  ).toContain('visual check');
  let savedChecks = audit.snapshot();
  const retry = deliverableReview(savedChecks, async (reviews) => {
    savedChecks = reviews;
  });
  expect(retry.pending()[0]?.warning).toContain('visual check');
  expect(
    await retry.check(
      'document_review_slides',
      { ...file, revision: 2, visualReview: { status: 'passed' } },
      saved(2),
    ),
  ).toContain('Publishing');
  expect(savedChecks).toEqual([{ id: 'deck', revision: 2, unpublished: true }]);
  await retry.check('document_publish_google', { ...file, syncedRevision: 1 }, saved(2));
  expect(retry.pending()[0]?.warning).toContain('Publishing');
  await retry.check('document_publish_google', { ...file, syncedRevision: 2 }, saved(2));
  expect(retry.pending()).toHaveLength(0);
  expect(savedChecks).toEqual([{ id: 'deck', revision: 2, unpublished: false, syncedRevision: 2 }]);
  const restored = deliverableReview(savedChecks);
  let reads = 0;
  await restored.check('document_edit', { ...file, revision: 1 }, async () => {
    reads++;
    return saved(2)();
  });
  expect(reads).toBe(0);
  expect(restored.pending()).toEqual([]);
  await restored.check('document_edit', { ...file, revision: 3 }, saved(3));
  expect(restored.pending()[0]?.warning).toContain('visual check');
});

test('a replayed publish error cannot undo a confirmed sync, including after a retry', async () => {
  const file = { ok: true, documentId: 'brief', revision: 1 };
  const failed = { ...file, publishError: 'Offline' };
  const read =
    (currentRevision: number, text = 'Quarterly results') =>
    async () => ({
      document: { documentId: file.documentId, kind: 'doc', currentRevision },
      text,
    });
  const audit = deliverableReview();
  // A clean private save alone does not confirm publication.
  await audit.check('document_create', file, read(1));
  const firstWarning = await audit.check('document_create', failed, read(1));
  expect(firstWarning).toContain('Publishing');
  expect(audit.output(failed, firstWarning)).toEqual({ ...failed, reviewWarning: firstWarning });
  await audit.check('document_publish_google', { ...file, syncedRevision: 1 }, read(1));
  expect(await audit.check('document_create', failed, read(1))).toBeUndefined();
  const retry = deliverableReview(audit.snapshot());
  expect(await retry.check('document_create', failed, read(1))).toBeUndefined();
  expect(retry.pending()).toEqual([]);
  expect(retry.output(failed)).toEqual({ ...file, syncedRevision: 1 });
  expect(failed.publishError).toBe('Offline');
  // The successful sync must never bypass independent content checks.
  const warning = await retry.check('document_create', failed, read(1, 'TBD'));
  expect(warning).toContain('placeholder');
  expect(retry.output(failed, warning)).toEqual({ ...file, syncedRevision: 1, reviewWarning: warning });
  expect(await retry.check('document_edit', { ...failed, revision: 2 }, read(2))).toContain('Publishing');
  await retry.check('document_publish_google', { ...file, syncedRevision: 1 }, read(2));
  expect(retry.pending()[0]?.warning).toContain('Publishing');
});

test('a saved Google link confirms only the matching document and revision on readback', async () => {
  const file = { ok: true, documentId: 'brief', revision: 3, publishError: 'Offline' };
  const audit = deliverableReview();
  const check = (documentId: string, syncedRevision: number) =>
    audit.check('document_create', file, async () => ({
      document: { documentId, currentRevision: 3, kind: 'doc', google: { syncedRevision } },
      text: 'Quarterly results',
    }));
  expect(await check('other', 3)).toContain('changed');
  expect(audit.snapshot()[0].unpublished).toBe(true);
  expect(await check('brief', 2)).toContain('Publishing');
  expect(await check('brief', 3)).toBeUndefined();
  expect(audit.snapshot()).toEqual([{ id: 'brief', revision: 3, syncedRevision: 3, unpublished: false }]);
});

test('a spreadsheet needs actual cell content beyond tab names and formatting', async () => {
  const model = createDefaultDocumentModel('sheet', 'Empty');
  if (model.kind !== 'sheet' || model.version !== 1) throw Error('grid');
  const check = () =>
    deliverableReview().check(
      'document_create',
      { ok: true, documentId: 'sheet', revision: 1 },
      async () => ({
        document: { documentId: 'sheet', currentRevision: 1, kind: 'sheet', model },
        text: 'Sheet 1',
      }),
    );
  expect(await check()).toContain('empty content');
  model.sheets[0].cells = { A1: { value: '   ' }, A2: { format: 'currency' } };
  expect(await check()).toContain('empty content');
  model.sheets[0].cells = { A1: { value: 0 } };
  expect(await check()).toBeUndefined();
  model.sheets[0].cells = { A1: { value: false } };
  expect(await check()).toBeUndefined();
}, 15000);
