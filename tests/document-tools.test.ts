import { afterEach, describe, expect, mock, test } from 'bun:test';
import { z } from 'zod';
import { DECK_THEMES, referenceDeck } from '../lib/documents/deck-fixtures';
import { compositionArtwork } from '../lib/documents/deck-imagery';
import { documentEditsSchema } from '../lib/documents/edits';
import { type AlbatrossDocumentRecord, createDefaultDocumentModel } from '../lib/documents/model';
import { isArtworkSource } from '../lib/documents/presentation-compositions';
import {
  __setDocumentToolDepsForTest,
  documentApplyInstruction,
  documentCreate,
  documentCreateModelInput,
  documentEdit,
  documentExport,
  documentGet,
  documentList,
  documentPublishGoogle,
  documentReviewSlides,
  documentSuggestChanges,
} from '../lib/tools/documents';
import { __setCloudFileToolDepsForTest, cloudFileSearch, googleFileImport } from '../lib/tools/files';
import { poolArtworks } from './fixtures/presentation-briefs';
import { passingVisualReview } from './fixtures/visual-review';
import { runTool, toolContext } from './tools/harness';

function record(overrides: Partial<AlbatrossDocumentRecord> = {}): AlbatrossDocumentRecord {
  return {
    documentId: 'document-1',
    kind: 'doc',
    title: 'Decision memo',
    model: createDefaultDocumentModel('doc', 'document-1'),
    currentRevision: 2,
    sourceRefs: [{ kind: 'mail', id: 'thread-1' }],
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  };
}

afterEach(() => {
  __setDocumentToolDepsForTest();
  __setCloudFileToolDepsForTest();
});

describe('document tools', () => {
  test('visual review resumes the same saved presentation and protects concurrent edits', async () => {
    const deck = record({ kind: 'deck', model: referenceDeck('editorial') });
    let conflict = false;
    const save = mock(async (input: any) =>
      conflict
        ? { ok: false, code: 'REVISION_CONFLICT' }
        : { ok: true, document: { ...deck, model: input.model, currentRevision: 3 } },
    );
    __setDocumentToolDepsForTest({
      getDocument: (async () => deck) as any,
      reviewDeckVisuals: passingVisualReview,
      updateDocument: save as any,
    });
    const result = await runTool(documentReviewSlides.handler, {
      documentId: deck.documentId,
      revision: deck.currentRevision,
    });
    expect(result).toMatchObject({
      documentId: deck.documentId,
      revision: 3,
      visualReview: { status: 'passed', totalSlides: 6 },
    });
    expect(save.mock.calls[0][0]).toMatchObject({
      documentId: deck.documentId,
      expectedRevision: 2,
      actor: 'ai',
    });
    conflict = true;
    await expect(
      runTool(documentReviewSlides.handler, { documentId: deck.documentId, revision: deck.currentRevision }),
    ).rejects.toThrow('changed during visual review');
  });

  test('visual review never commits after cancellation and refuses non-presentations', async () => {
    const save = mock(async () => {
      throw new Error('Must not save');
    });
    const controller = new AbortController();
    __setDocumentToolDepsForTest({ getDocument: (async () => record()) as any, updateDocument: save });
    await expect(
      runTool(documentReviewSlides.handler, { documentId: 'document-1', revision: 2 }),
    ).rejects.toThrow('Presentation not found');
    __setDocumentToolDepsForTest({
      getDocument: (async () => record({ kind: 'deck', model: referenceDeck('editorial') })) as any,
      updateDocument: save,
      reviewDeckVisuals: async (model) => {
        controller.abort(new Error('Stopped'));
        return passingVisualReview(model);
      },
    });
    await expect(
      runTool(
        documentReviewSlides.handler,
        { documentId: 'document-1', revision: 2 },
        { abortSignal: controller.signal },
      ),
    ).rejects.toThrow('Stopped');
    expect(save).not.toHaveBeenCalled();
  });
  test('visual review of a stale revision checks nothing and names the current revision', async () => {
    const review = mock(passingVisualReview);
    __setDocumentToolDepsForTest({
      getDocument: (async () => record({ kind: 'deck', model: referenceDeck('editorial') })) as any,
      reviewDeckVisuals: review,
    });
    const result = await runTool(documentReviewSlides.handler, { documentId: 'document-1', revision: 1 });
    expect(result).toMatchObject({ ok: false, status: 'conflict', revision: 2 });
    expect(result.summary).toContain('at revision 2');
    expect(review).not.toHaveBeenCalled();
    expect(documentReviewSlides.output.safeParse(result).success).toBe(true);
  });
  test.each([
    documentSuggestChanges,
    documentApplyInstruction,
  ])('%s cannot commit generated edits after cancellation', async (tool) => {
    const controller = new AbortController();
    const save = mock(async () => {
      throw new Error('must not save');
    });
    __setDocumentToolDepsForTest({
      getDocument: (async () => record()) as any,
      generateDocumentProposal: async (input) => {
        expect(input.abortSignal).toBe(controller.signal);
        controller.abort(new Error('Cancelled generation'));
        return { title: 'PubMed', summary: 'Late result', model: createDefaultDocumentModel('doc') };
      },
      createDocumentSuggestion: save,
      updateDocument: save,
    });
    await expect(
      runTool(
        tool.handler as any,
        { documentId: 'document-1', instruction: 'Rewrite' },
        { abortSignal: controller.signal },
      ),
    ).rejects.toThrow('Cancelled generation');
    expect(save).not.toHaveBeenCalled();
  });

  test('explicit engine edits save directly through the Odoo engine', async () => {
    const current = record({
      kind: 'sheet',
      model: {
        kind: 'sheet',
        version: 2,
        engine: 'o-spreadsheet',
        engineVersion: '19.0.50',
        workbook: {
          version: 1,
          sheets: [{ id: 'sheet-1', name: 'Budget', colNumber: 26, rowNumber: 100, cells: {} }],
        },
      },
    });
    const update = mock(async (input: any) => ({
      ok: true,
      document: { ...current, model: input.model, currentRevision: 3 },
    }));
    const suggestion = mock(async (_input: unknown) => ({ ok: true, suggestionId: 'review-1' }));
    __setDocumentToolDepsForTest({
      getDocument: (async () => ({ ...current, suggestions: [] })) as any,
      generateDocumentProposal: (async () => ({
        title: 'Budget',
        summary: 'Set the first cell',
        model: {
          kind: 'sheet-changes',
          version: 1,
          changes: [{ sheet: 'sheet-1', cell: 'A1', content: '42' }],
        },
      })) as any,
      createDocumentSuggestion: suggestion as any,
      updateDocument: update as any,
    });

    const result = await runTool(documentApplyInstruction.handler, {
      documentId: current.documentId,
      instruction: 'Set A1 to 42',
      sourceContext: undefined,
    });
    expect(result).toMatchObject({
      ok: true,
      documentId: current.documentId,
      revision: 3,
      openPath: '/?view=files&document=document-1',
    });
    expect(suggestion).not.toHaveBeenCalled();
    expect(update).toHaveBeenCalledTimes(1);
    expect(update.mock.calls[0][0]).toMatchObject({
      expectedRevision: 2,
      model: { kind: 'sheet', version: 2, workbook: { sheets: [{ cells: { A1: '42' } }] } },
    });
    expect(current.currentRevision).toBe(2);
  });

  test('creates a grounded private file, records undo, and optionally publishes it', async () => {
    const proposal = mock(async (..._args: unknown[]) => ({
      title: 'Generated memo',
      summary: 'Drafted from source material',
      model: createDefaultDocumentModel('doc', 'generated'),
    }));
    const create = mock(async (input: any) =>
      record({
        title: input.title,
        model: input.model,
      }),
    );
    const recordOperation = mock(async (..._args: unknown[]) => 'operation-1');
    const publish = mock(async () => ({
      connectionId: 'google-1',
      fileId: 'file-1',
      mimeType: 'application/vnd.google-apps.document',
      webUrl: 'https://docs.google.com/document/d/file-1/edit',
      providerVersion: '3',
      syncedRevision: 2,
    }));
    __setDocumentToolDepsForTest({
      createDocument: create as any,
      generateDocumentProposal: proposal as any,
      publishDocumentToGoogle: publish as any,
      recordOperation: recordOperation as any,
    });

    const result = await runTool(
      documentCreate.handler,
      {
        kind: 'doc',
        title: 'Requested title',
        instructions: 'Draft the decision',
        sourceContext: 'Grounded source',
        sourceRefs: [{ kind: 'mail', id: 'thread-1' }],
        publishToGoogle: true,
        googleConnectionId: 'google-1',
      },
      toolContext(),
    );

    expect(result).toMatchObject({
      ok: true,
      documentId: 'document-1',
      title: 'Requested title',
      googleUrl: 'https://docs.google.com/document/d/file-1/edit',
    });
    expect(proposal.mock.calls[0][0]).toMatchObject({
      userId: 'test_user_tools',
      instruction: 'Draft the decision',
    });
    expect(recordOperation.mock.calls[0][0]).toMatchObject({
      tool: 'document_create',
      inverse: { kind: 'documents.archive', payload: { documentId: 'document-1' } },
    });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  test('creates a manual file without AI or Google and requires authentication', async () => {
    const create = mock(async (input: any) =>
      record({ kind: 'sheet', title: input.title, model: createDefaultDocumentModel('sheet') }),
    );
    const proposal = mock(async (..._args: unknown[]) => {
      throw new Error('must not generate');
    });
    const publish = mock(async () => {
      throw new Error('must not publish');
    });
    __setDocumentToolDepsForTest({
      createDocument: create as any,
      generateDocumentProposal: proposal as any,
      publishDocumentToGoogle: publish as any,
      recordOperation: (async () => 'operation') as any,
    });

    const result = await runTool(documentCreate.handler, {
      kind: 'sheet',
      title: 'Manual model',
      publishToGoogle: false,
    });
    expect(result).toMatchObject({ kind: 'sheet', googleUrl: undefined });
    expect(proposal).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    await expect(
      runTool(
        documentCreate.handler,
        { kind: 'doc', title: 'No user', publishToGoogle: false },
        toolContext({ userId: null }),
      ),
    ).rejects.toThrow('Not authenticated');
  });

  test('returns the created file when optional Google publishing fails', async () => {
    __setDocumentToolDepsForTest({
      createDocument: (async () => record()) as any,
      publishDocumentToGoogle: (async () => {
        throw new Error('Reconnect Google Drive.');
      }) as any,
      recordOperation: (async () => 'operation') as any,
    });

    const result = await runTool(documentCreate.handler, {
      kind: 'doc',
      title: 'Private fallback',
      publishToGoogle: true,
    });

    expect(result).toMatchObject({
      ok: true,
      documentId: 'document-1',
      googleUrl: undefined,
      publishError: 'Reconnect Google Drive.',
    });
  });

  test('lists, reads, exports, and publishes user-owned documents', async () => {
    const listed = [
      record({
        google: {
          connectionId: 'google-1',
          fileId: 'file-1',
          mimeType: 'application/vnd.google-apps.document',
          webUrl: 'https://docs.google.com/document/d/file-1/edit',
          providerVersion: '4',
          syncedRevision: 2,
          lastSyncedAt: 2_000,
        },
      }),
    ];
    const get = mock(async (_userId: string, documentId: string) =>
      documentId === 'missing' ? null : ({ ...listed[0], suggestions: [] } as any),
    );
    __setDocumentToolDepsForTest({
      getDocument: get as any,
      listDocumentSummaries: (async () => listed) as any,
      publishDocumentToGoogle: (async () => ({
        connectionId: 'google-1',
        fileId: 'file-1',
        mimeType: 'application/vnd.google-apps.document',
        webUrl: 'https://docs.google.com/document/d/file-1/edit',
        providerVersion: '5',
        syncedRevision: 2,
      })) as any,
    });

    const list = await runTool(documentList.handler, { kind: undefined, limit: 50 });
    expect(list.documents[0]).toMatchObject({
      documentId: 'document-1',
      revision: 2,
      googleUrl: 'https://docs.google.com/document/d/file-1/edit',
    });
    const read = await runTool(documentGet.handler, { documentId: 'document-1' });
    expect(read.document.documentId).toBe('document-1');
    expect(typeof read.text).toBe('string');
    const exported = await runTool(documentExport.handler, { documentId: 'document-1', revision: 2 });
    expect(exported).toMatchObject({ downloadPath: '/api/documents/document-1/export' });
    const published = await runTool(documentPublishGoogle.handler, {
      documentId: 'document-1',
      connectionId: 'google-1',
    });
    expect(published).toMatchObject({
      ok: true,
      documentId: 'document-1',
      fileId: 'file-1',
      syncedRevision: 2,
    });

    await expect(runTool(documentGet.handler, { documentId: 'missing' })).rejects.toThrow(
      'Document not found',
    );
    await expect(runTool(documentExport.handler, { documentId: 'missing', revision: 1 })).rejects.toThrow(
      'Document not found',
    );
    await expect(
      runTool(documentPublishGoogle.handler, { documentId: 'missing', connectionId: undefined }),
    ).rejects.toThrow('Document not found');
  });

  test('creates reviewable suggestions and applies explicit instructions as revisions', async () => {
    const current = { ...record(), suggestions: [] };
    const proposal = mock(async (..._args: unknown[]) => ({
      title: 'Revised memo',
      summary: 'Made the recommendation clearer',
      model: {
        kind: 'doc' as const,
        version: 1 as const,
        blocks: [{ id: 'p', type: 'paragraph' as const, text: 'Choose Acme.' }],
      },
    }));
    const update = mock(async (..._args: unknown[]) => ({
      ok: true as const,
      document: record({ title: 'Revised memo', currentRevision: 3 }),
    }));
    const createSuggestion = mock(async (_input: unknown) => ({ ok: true, suggestionId: 'suggestion-1' }));
    __setDocumentToolDepsForTest({
      createDocumentSuggestion: createSuggestion as any,
      generateDocumentProposal: proposal as any,
      getDocument: (async (_userId: string, documentId: string) =>
        documentId === 'missing' ? null : current) as any,
      updateDocument: update as any,
    });

    const suggestion = await runTool(documentSuggestChanges.handler, {
      documentId: 'document-1',
      instruction: 'Clarify the choice',
      sourceContext: 'Acme scored highest',
    });
    expect(suggestion).toMatchObject({
      suggestionId: 'suggestion-1',
      title: 'Revised memo',
      openPath: '/?view=files&document=document-1',
    });
    expect(createSuggestion.mock.calls[0][0]).toMatchObject({ baseRevision: 2 });
    const applied = await runTool(documentApplyInstruction.handler, {
      documentId: 'document-1',
      instruction: 'Apply the clearer choice',
      sourceContext: undefined,
    });
    expect(applied).toMatchObject({ revision: 3, summary: 'Made the recommendation clearer' });
    expect(update.mock.calls[0][0]).toMatchObject({
      expectedRevision: 2,
      actor: 'ai',
    });

    await expect(
      runTool(documentSuggestChanges.handler, {
        documentId: 'missing',
        instruction: 'No file',
        sourceContext: undefined,
      }),
    ).rejects.toThrow('Document not found');

    __setDocumentToolDepsForTest({
      generateDocumentProposal: proposal as any,
      getDocument: (async () => current) as any,
      updateDocument: (async () => ({ ok: false, code: 'REVISION_CONFLICT' })) as any,
    });
    await expect(
      runTool(documentApplyInstruction.handler, {
        documentId: 'document-1',
        instruction: 'Race the editor',
        sourceContext: undefined,
      }),
    ).rejects.toThrow('file changed while Albatross was editing');
  });

  test('an explicit deck_restyle applies a version 2 revision directly and the tools describe it', async () => {
    const current = record({ kind: 'deck', model: referenceDeck('editorial') });
    const update = mock(async (input: any) => ({
      ok: true,
      document: { ...current, model: input.model, currentRevision: 3 },
    }));
    const suggestion = mock(async () => ({ ok: true, suggestionId: 'never' }));
    __setDocumentToolDepsForTest({
      getDocument: (async () => ({ ...current, suggestions: [] })) as any,
      createDocumentSuggestion: suggestion as any,
      updateDocument: update as any,
    });
    const result = await runTool(documentEdit.handler, {
      documentId: current.documentId,
      expectedRevision: 2,
      mode: 'apply',
      summary: 'Signal palette with sans fonts',
      operations: [{ op: 'deck_restyle', palette: 'signal', fontPair: 'sans', scope: 'theme' }],
    });
    expect(result).toMatchObject({ ok: true, status: 'applied', revision: 3 });
    expect(suggestion).not.toHaveBeenCalled();
    expect(update.mock.calls[0][0]).toMatchObject({
      expectedRevision: 2,
      actor: 'ai',
      model: { kind: 'deck', version: 2, theme: DECK_THEMES.signal },
    });
    const chart = referenceDeck('editorial').slides[3].elements.find((e) => e.id === 'm-chart');
    expect(
      update.mock.calls[0][0].model.slides[3].elements.find((e: any) => e.id === 'm-chart'),
    ).toMatchObject({
      series: chart?.type === 'chart' ? chart.series : null,
    });
    expect(documentEdit.description).toContain('deck_restyle');
    expect(documentEdit.description).toContain('theme-and-layout');
    expect(documentEdit.description).toContain('mode apply');
    const brief = JSON.stringify(z.toJSONSchema(documentCreateModelInput(true), { io: 'input' }));
    expect(brief).toContain('image-left');
    expect(brief).toContain('editorial');
    expect(documentEdit.input.shape.operations).toBe(documentEditsSchema);
  });

  test('a presentation takes the user’s image uploads first and passes the artwork choice through', async () => {
    const uploads = mock(async () => ({
      assets: [{ assetId: 'asset-1', src: 'https://owned/asset-1', alt: 'Harbor photo', aspect: 1.5 }],
      notes: ['brief.pdf is not an image and was skipped.'],
    }));
    const proposal = mock(async (..._args: unknown[]) => ({
      title: 'Harbor Works',
      summary: 'Six slides. Added 2 public-domain paintings with credits.',
      model: referenceDeck('editorial'),
    }));
    const create = mock(async (input: any) =>
      record({ kind: 'deck', title: input.title, model: input.model }),
    );
    __setDocumentToolDepsForTest({
      assetsFromUploads: uploads as any,
      createDocument: create as any,
      generateDocumentProposal: proposal as any,
      recordOperation: (async () => 'operation-1') as any,
    });
    const result = await runTool(
      documentCreate.handler,
      {
        kind: 'deck',
        title: 'Harbor Works',
        instructions: 'Six slides on the dredging plan',
        imageUploadIds: ['upload-1', 'upload-2'],
        artwork: 'none',
      },
      toolContext(),
    );
    expect(uploads).toHaveBeenCalledWith('test_user_tools', ['upload-1', 'upload-2']);
    expect(proposal.mock.calls[0][0]).toMatchObject({
      kind: 'deck',
      artwork: 'none',
      assets: [{ assetId: 'asset-1', src: 'https://owned/asset-1' }],
    });
    expect(result).toMatchObject({ ok: true });
    expect(result.notes).toContain('brief.pdf is not an image and was skipped.');
    expect(result.notes).toContain('Six slides. Added 2 public-domain paintings with credits.');
    expect(documentCreate.description).toContain('imageUploadIds');
    expect(documentCreate.description).not.toMatch(/\bAI\b/);

    // Uploads on a text document are noted and never read; presentation review notes remain visible even without uploads.
    uploads.mockClear();
    proposal.mockClear();
    proposal.mockImplementationOnce((async () => ({
      title: 'Memo',
      summary: 'A memo.',
      model: createDefaultDocumentModel('doc'),
    })) as any);
    const memo = await runTool(
      documentCreate.handler,
      { kind: 'doc', title: 'Memo', instructions: 'Draft', imageUploadIds: ['upload-1'] },
      toolContext(),
    );
    expect(uploads).not.toHaveBeenCalled();
    expect(memo.notes).toEqual(['Image uploads apply to presentations only and were not used.']);
    expect(proposal.mock.calls[0][0]).not.toHaveProperty('assets');
    const plain = await runTool(
      documentCreate.handler,
      { kind: 'deck', title: 'Plain', instructions: 'Draft' },
      toolContext(),
    );
    expect(plain.notes).toContain('Six slides. Added 2 public-domain paintings with credits.');
    expect(proposal.mock.calls[1][0]).not.toHaveProperty('artwork');
  });

  test('deck_restyle with imagery paintings resolves artwork first; failures become a note', async () => {
    const current = record({ kind: 'deck', model: referenceDeck('editorial') });
    const artworks = poolArtworks(2).map(compositionArtwork);
    const resolve = mock(async (..._args: unknown[]) => ({
      artworks: { statement: artworks[0], close: artworks[1] },
      imagery: { mode: 'paintings' as const, subject: 'valley' },
      notes: [],
    }));
    const update = mock(async (input: any) => ({
      ok: true,
      document: { ...current, model: input.model, currentRevision: 3 },
    }));
    const suggestion = mock(async () => ({ ok: true, suggestionId: 'suggestion-1' }));
    __setDocumentToolDepsForTest({
      getDocument: (async () => ({ ...current, suggestions: [] })) as any,
      artworksForDeck: resolve as any,
      createDocumentSuggestion: suggestion as any,
      updateDocument: update as any,
    });
    const applied = await runTool(documentEdit.handler, {
      documentId: current.documentId,
      expectedRevision: 2,
      mode: 'apply',
      summary: 'Paintings on the open slides',
      operations: [{ op: 'deck_restyle', imagery: 'paintings' }],
    });
    expect(applied).toMatchObject({ ok: true, status: 'applied', summary: 'Paintings on the open slides' });
    expect(resolve.mock.calls[0][0]).toBe(current.model);
    expect(resolve.mock.calls[0][1]).toEqual({ userId: 'test_user_tools' });
    const model = update.mock.calls[0][0].model;
    expect(model.theme.imagery).toEqual({ mode: 'paintings', subject: 'valley' });
    expect(model.slides[1].backgroundImage).toMatchObject({ assetId: 'art-1' });
    expect(model.slides[5].elements.some((e: any) => e.type === 'image' && isArtworkSource(e.source))).toBe(
      true,
    );

    __setDocumentToolDepsForTest({
      getDocument: (async () => ({ ...current, suggestions: [] })) as any,
      artworksForDeck: (async () => ({ artworks: {}, imagery: { mode: 'paintings' }, notes: [] })) as any,
      createDocumentSuggestion: suggestion as any,
      updateDocument: update as any,
    });
    const empty = await runTool(documentEdit.handler, {
      documentId: current.documentId,
      expectedRevision: 2,
      summary: 'Paintings',
      operations: [{ op: 'deck_restyle', imagery: 'paintings' }],
    });
    expect(empty).toMatchObject({
      status: 'proposed',
      summary:
        'Not yet applied. A reviewable suggestion is ready in Files: Paintings No artwork was available for these slides.',
    });

    __setDocumentToolDepsForTest({
      getDocument: (async () => ({ ...current, suggestions: [] })) as any,
      artworksForDeck: (async () => {
        throw new Error('museum down');
      }) as any,
      createDocumentSuggestion: suggestion as any,
      updateDocument: update as any,
    });
    const failed = await runTool(documentEdit.handler, {
      documentId: current.documentId,
      expectedRevision: 2,
      mode: 'apply',
      summary: 'Signal with paintings',
      operations: [{ op: 'deck_restyle', palette: 'signal', imagery: 'paintings' }],
    });
    expect(failed.summary).toBe(
      'Signal with paintings Artwork could not be added; the slides stay typographic.',
    );
    expect(update.mock.calls[1][0].model.theme.colors).toEqual(DECK_THEMES.signal.colors);
    expect(documentEdit.description).toContain('imagery paintings');
  });

  test('does not claim a proposal exists if its file disappeared during generation', async () => {
    const current = { ...record(), suggestions: [] };
    __setDocumentToolDepsForTest({
      getDocument: (async () => current) as any,
      generateDocumentProposal: (async () => ({
        title: 'Updated file',
        summary: 'Proposed changes',
        model: current.model,
      })) as any,
      createDocumentSuggestion: (async () => ({ ok: false, suggestionId: 'unsaved' })) as any,
    });
    await expect(
      runTool(documentSuggestChanges.handler, {
        documentId: current.documentId,
        instruction: 'Suggest a clearer introduction',
      }),
    ).rejects.toThrow('suggestion could not be saved');

    __setDocumentToolDepsForTest({
      getDocument: (async () => current) as any,
      generateDocumentProposal: (async () => ({
        title: 'Updated sheet',
        summary: 'Proposed cell changes',
        model: {
          kind: 'sheet-changes',
          version: 1,
          changes: [{ sheetId: 'sheet-1', cell: 'A1', content: '123' }],
        },
      })) as any,
      createDocumentSuggestion: (async () => ({ ok: false, suggestionId: 'unsaved' })) as any,
    });
    await expect(
      runTool(documentApplyInstruction.handler, {
        documentId: current.documentId,
        instruction: 'Update the forecast',
      }),
    ).rejects.toThrow('Spreadsheet commands require a spreadsheet');
  });
});

describe('cloud file tools', () => {
  test('exposes single-connection continuation without skipping a truncated provider page', async () => {
    const browse = mock(async (..._args: unknown[]) => ({ items: [], nextCursor: 'next-page' }));
    __setCloudFileToolDepsForTest({
      listCloudFileConnections: (async () => [{ connectionId: 'drive', provider: 'google_drive' }]) as any,
      browseCloudFiles: browse as any,
    });
    const result = await runTool(cloudFileSearch.handler, {
      query: 'plan',
      connectionId: 'drive',
      cursor: 'previous',
      limit: 12,
    });
    expect(result.nextCursor).toBe('next-page');
    expect(result.hasMore).toBe(true);
    expect(browse.mock.calls[0]).toEqual([
      expect.objectContaining({ connectionId: 'drive', cursor: 'previous', pageSize: 12 }),
    ]);
    await expect(
      runTool(cloudFileSearch.handler, { query: 'plan', cursor: 'previous', limit: 12 }),
    ).rejects.toThrow('connectionId is required');
  });
  test('searches every selected provider, tolerates one failure, and enforces connection identity', async () => {
    const browse = mock(async (input: any) => {
      if (input.connectionId === 'onedrive-1') throw new Error('provider unavailable');
      return {
        items: [
          {
            id: 'file-1',
            name: 'Decision memo',
            provider: 'google_drive',
            connectionId: input.connectionId,
            mimeType: 'application/vnd.google-apps.document',
            modifiedAt: 2_000,
            webUrl: 'https://docs.google.com/document/d/file-1/edit',
            isFolder: false,
          },
          {
            id: 'folder-1',
            name: 'Briefs',
            provider: 'google_drive',
            connectionId: input.connectionId,
            isFolder: true,
          },
        ],
      };
    });
    __setCloudFileToolDepsForTest({
      browseCloudFiles: browse as any,
      listCloudFileConnections: (async () => [
        { connectionId: 'google-1', provider: 'google_drive', status: 'connected', scopes: [] },
        { connectionId: 'onedrive-1', provider: 'onedrive', status: 'connected', scopes: [] },
      ]) as any,
    });

    const result = await runTool(cloudFileSearch.handler, {
      query: 'decision',
      connectionId: undefined,
      limit: 1,
    });
    expect(result.files).toEqual([
      expect.objectContaining({ id: 'file-1', provider: 'google_drive', isFolder: false }),
    ]);
    expect(result.errors).toEqual([{ connectionId: 'onedrive-1', error: 'provider unavailable' }]);
    expect(browse).toHaveBeenCalledTimes(2);

    await expect(
      runTool(cloudFileSearch.handler, {
        query: '',
        connectionId: 'missing',
        limit: 50,
      }),
    ).rejects.toThrow('File connection not found');
    await expect(
      runTool(
        cloudFileSearch.handler,
        { query: '', connectionId: undefined, limit: 50 },
        toolContext({ userId: null }),
      ),
    ).rejects.toThrow('Not authenticated');
  });

  test('reuses existing Google imports and creates a linked canonical file once', async () => {
    const existing = record({ documentId: 'existing-document' });
    __setCloudFileToolDepsForTest({
      findDocumentByGoogleFile: (async (input: any) =>
        input.fileId === 'existing-file' ? existing : null) as any,
    });

    const reused = await runTool(googleFileImport.handler, {
      connectionId: 'google-1',
      fileId: 'existing-file',
      mimeType: 'application/vnd.google-apps.document',
      webUrl: undefined,
    });
    expect(reused).toMatchObject({
      documentId: 'existing-document',
      existing: true,
      revision: 2,
    });

    const createAndLink = mock(async (input: any) => ({
      document: record({
        documentId: 'imported-document',
        kind: input.kind,
        title: input.title,
        model: input.model,
        currentRevision: 1,
        sourceRefs: input.sourceRefs,
      }),
      linked: { ok: true },
    }));
    __setCloudFileToolDepsForTest({
      createAndLinkGoogleDocument: createAndLink as any,
      findDocumentByGoogleFile: (async () => null) as any,
      importGoogleNativeFile: (async () => ({
        kind: 'sheet',
        title: 'Vendor comparison',
        model: createDefaultDocumentModel('sheet', 'imported'),
        webUrl: 'https://docs.google.com/spreadsheets/d/new/edit',
        providerVersion: '8',
      })) as any,
    });
    const imported = await runTool(googleFileImport.handler, {
      connectionId: 'google-1',
      fileId: 'new-file',
      mimeType: 'application/vnd.google-apps.spreadsheet',
      webUrl: undefined,
    });
    expect(imported).toMatchObject({
      documentId: 'imported-document',
      kind: 'sheet',
      existing: false,
      revision: 1,
    });
    expect(createAndLink.mock.calls[0][0].sourceRefs[0]).toMatchObject({
      kind: 'google_drive',
      id: 'new-file',
    });
    expect(createAndLink.mock.calls[0][0]).toMatchObject({
      providerVersion: '8',
      connectionId: 'google-1',
      fileId: 'new-file',
    });
  });

  test('rejects a new Google import if the canonical provider link cannot be committed', async () => {
    __setCloudFileToolDepsForTest({
      createAndLinkGoogleDocument: (async () => ({
        document: record({
          documentId: 'orphan-candidate',
          currentRevision: 1,
          sourceRefs: [],
        }),
        linked: { ok: false, code: 'ALREADY_LINKED' },
      })) as any,
      findDocumentByGoogleFile: (async () => null) as any,
      importGoogleNativeFile: (async () => ({
        kind: 'doc',
        title: 'Imported document',
        model: createDefaultDocumentModel('doc'),
        providerVersion: '4',
      })) as any,
    });

    await expect(
      runTool(googleFileImport.handler, {
        connectionId: 'google-1',
        fileId: 'already-linked',
        mimeType: 'application/vnd.google-apps.document',
        webUrl: undefined,
      }),
    ).rejects.toThrow('already linked');
  });
});
