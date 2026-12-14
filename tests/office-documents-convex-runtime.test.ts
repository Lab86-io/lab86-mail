import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { convexTest } from 'convex-test';
import { api, internal } from '../convex/_generated/api';
import schema from '../convex/schema';
import { exportDocument } from '../lib/documents/export';
import { createDefaultDocumentModel } from '../lib/documents/model';
import { validateOfficeArchive } from '../lib/documents/office-security';
import { publicOfficeFile } from '../lib/documents/office-service';

const office = (api as any).officeDocuments;
const modules = {
  '../convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  '../convex/officeDocuments.ts': () => import('../convex/officeDocuments'),
  '../convex/agentExecution.ts': () => import('../convex/agentExecution'),
  '../convex/accounts.ts': () => import('../convex/accounts'),
};
const secret = 'office-runtime-secret';
const userId = 'office-owner';
const auth = { internalSecret: secret, userId };
let previous: string | undefined;
beforeAll(() => {
  previous = process.env.LAB86_CONVEX_INTERNAL_SECRET;
  process.env.LAB86_CONVEX_INTERNAL_SECRET = secret;
});
afterAll(() => {
  if (previous === undefined) delete process.env.LAB86_CONVEX_INTERNAL_SECRET;
  else process.env.LAB86_CONVEX_INTERNAL_SECRET = previous;
});

describe('Word files from an agent tool call', () => {
  const execution = { runId: 'run-1', key: 'key-1' };
  const identity = { ...auth, ...execution };
  const template = { kind: 'invoice' as const, dataJson: '{"items":[]}', renderedSha256: 'first' };
  const claim = (t: ReturnType<typeof convexTest>) =>
    t.mutation((api as any).agentExecution.beginTool, {
      ...identity,
      toolName: 'word_document_create',
      mutating: true,
    });
  const newFile = async (t: ReturnType<typeof convexTest>, extra: Record<string, unknown> = {}) =>
    t.mutation(office.create, {
      ...auth,
      documentId: 'word-agent',
      title: 'Invoice.docx',
      extension: 'docx',
      storageId: await t.run((ctx) => ctx.storage.store(new Blob(['word']))),
      size: 4,
      sha256: 'first',
      ...extra,
    });
  const effect = (t: ReturnType<typeof convexTest>) =>
    t.run(async (ctx) => (await ctx.db.query('agentToolExecutions').first())?.effect);

  test('creation records its effect and its template data in the same transaction', async () => {
    const t = convexTest(schema, modules);
    await claim(t);
    const sourceRefs = [{ kind: 'mail', accountId: 'account', id: 'thread' }];
    await newFile(t, { template, execution, sourceRefs });
    expect(await effect(t)).toEqual({ documentId: 'word-agent', revision: 1 });
    const file = await t.query(office.get, { ...auth, documentId: 'word-agent' });
    expect(file.template).toEqual(template);
    expect(file.sourceRefs).toEqual(sourceRefs);
    // A retry of the same call sees the saved file instead of a clean claim.
    expect(await claim(t)).toMatchObject({ claimed: false, effect: { documentId: 'word-agent' } });
  });

  test('a call that ended cannot land a late file or a late revision', async () => {
    const t = convexTest(schema, modules);
    await claim(t);
    await t.mutation((api as any).agentExecution.finishTool, { ...identity, status: 'unknown' });
    await expect(newFile(t, { execution })).rejects.toThrow('no longer active');
    expect(await t.query(office.get, { ...auth, documentId: 'word-agent' })).toBeNull();

    await newFile(t);
    await expect(
      t.mutation(office.saveEditedVersion, {
        ...auth,
        documentId: 'word-agent',
        expectedRevision: 1,
        storageId: await t.run((ctx) => ctx.storage.store(new Blob(['next']))),
        size: 4,
        sha256: 'second',
        execution,
      }),
    ).rejects.toThrow('no longer active');
    expect((await t.query(office.get, { ...auth, documentId: 'word-agent' })).currentRevision).toBe(1);
  });

  test('an edit records its effect, and only a render replaces the template data', async () => {
    const t = convexTest(schema, modules);
    await newFile(t, { template });
    const save = async (sha256: string, revision: number, extra: Record<string, unknown> = {}) =>
      t.mutation(office.saveEditedVersion, {
        ...auth,
        documentId: 'word-agent',
        expectedRevision: revision,
        storageId: await t.run((ctx) => ctx.storage.store(new Blob([sha256]))),
        size: 4,
        sha256,
        ...extra,
      });
    await claim(t);
    const rendered = { ...template, dataJson: '{"items":[1]}', renderedSha256: 'second' };
    expect(await save('second', 1, { template: rendered, execution })).toEqual({ ok: true, revision: 2 });
    expect(await effect(t)).toEqual({ documentId: 'word-agent', revision: 2 });
    expect((await t.query(office.get, { ...auth, documentId: 'word-agent' })).template).toEqual(rendered);
    // A save with no render leaves the data, and its hash then no longer matches the file.
    await save('third', 2);
    const file = await t.query(office.get, { ...auth, documentId: 'word-agent' });
    expect(file.template.renderedSha256).not.toBe(file.version.sha256);
  });

  test('the template data stays on the server', async () => {
    const t = convexTest(schema, modules);
    await newFile(t, { template });
    const file = await t.query(office.get, { ...auth, documentId: 'word-agent' });
    expect(publicOfficeFile(file)).not.toHaveProperty('template');
  });
});

describe('binary Office working copies', () => {
  test('Word AI edits coordinate with the exact live session, reject stale revisions and retain immutable history', async () => {
    const t = convexTest(schema, modules);
    const upload = () => t.run((ctx) => ctx.storage.store(new Blob(['word'])));
    await t.mutation(office.create, {
      ...auth,
      documentId: 'word-ai',
      title: 'Draft.docx',
      extension: 'docx',
      storageId: await upload(),
      size: 4,
      sha256: 'original',
    });
    await t.mutation(office.startSession, {
      ...auth,
      documentId: 'word-ai',
      sessionId: 'editor',
      key: 'editor',
      expectedRevision: 1,
    });
    const lock = { ...auth, documentId: 'word-ai', sessionId: 'editor', value: 'lock' };
    expect(await t.mutation(office.wopiLock, { ...lock, operation: 'LOCK' })).toMatchObject({ ok: true });
    const request = { ...auth, documentId: 'word-ai', requestId: 'request-1' };
    expect(await t.mutation(office.coordinateEdit, { ...request, action: 'request' })).toMatchObject({
      ok: true,
      ready: false,
    });
    expect(
      await t.mutation(office.coordinateEdit, { ...request, requestId: 'another', action: 'request' }),
    ).toMatchObject({ ok: false });
    expect(
      await t.mutation(office.coordinateEdit, { ...request, action: 'prepare', sessionId: 'wrong' }),
    ).toMatchObject({ ok: false });
    const requested = await t.query(office.get, { ...auth, documentId: 'word-ai' });
    expect(requested.aiEdit.expiresAt - Date.now()).toBeGreaterThan(120_000);
    await t.run(async (ctx) => {
      const document = await ctx.db.query('officeDocuments').first();
      await ctx.db.patch(document!._id, { aiEdit: { ...document!.aiEdit!, expiresAt: Date.now() + 1000 } });
    });
    expect(
      await t.mutation(office.coordinateEdit, { ...request, action: 'prepare', sessionId: 'editor' }),
    ).toMatchObject({ ok: true });
    expect(
      (await t.query(office.get, { ...auth, documentId: 'word-ai' })).aiEdit.expiresAt - Date.now(),
    ).toBeGreaterThan(120_000);
    expect(
      await t.mutation(office.startSession, {
        ...auth,
        documentId: 'word-ai',
        sessionId: 'other',
        key: 'other',
        expectedRevision: 1,
      }),
    ).toMatchObject({ ok: false, code: 'EDIT_IN_PROGRESS' });
    const rejected = await upload();
    const edit = {
      ...auth,
      documentId: 'word-ai',
      expectedRevision: 1,
      size: 4,
      sha256: 'changed',
      requestId: 'request-1',
    };
    expect(await t.mutation(office.saveEditedVersion, { ...edit, storageId: rejected })).toMatchObject({
      ok: false,
      code: 'LOCKED',
    });
    expect(await t.run((ctx) => ctx.storage.get(rejected))).toBeNull();
    await t.mutation(office.wopiLock, { ...lock, operation: 'UNLOCK' });
    expect(
      await t.mutation(office.saveEditedVersion, { ...edit, requestId: 'wrong', storageId: await upload() }),
    ).toMatchObject({ ok: false, code: 'LOCKED' });
    expect(await t.mutation(office.saveEditedVersion, { ...edit, storageId: await upload() })).toMatchObject({
      ok: true,
      revision: 2,
    });
    await t.mutation(office.coordinateEdit, { ...request, action: 'complete' });
    const document = await t.query(office.get, { ...auth, documentId: 'word-ai' });
    expect(document.versions).toHaveLength(2);
    expect(document.currentRevision).toBe(2);
    expect(document.aiEdit.state).toBe('complete');
    expect(await t.mutation(office.saveEditedVersion, { ...edit, storageId: await upload() })).toMatchObject({
      ok: false,
      code: 'LOCKED',
    });
    const { requestId: _request, ...plain } = edit;
    expect(await t.mutation(office.saveEditedVersion, { ...plain, storageId: await upload() })).toMatchObject(
      { ok: false, code: 'REVISION_CONFLICT' },
    );
    expect(
      await t.mutation(office.saveEditedVersion, { ...plain, userId: 'other', storageId: await upload() }),
    ).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(
      await t.mutation(office.rename, { ...auth, documentId: 'word-ai', title: 'Quarterly update' }),
    ).toMatchObject({ ok: true });
    expect((await t.query(office.get, { ...auth, documentId: 'word-ai' })).title).toBe(
      'Quarterly update.docx',
    );
    expect(
      await t.mutation(office.rename, { ...auth, userId: 'other', documentId: 'word-ai', title: 'Wrong' }),
    ).toMatchObject({ ok: false });
  });
  test('user deletion removes original workbook bytes and preserves other owners', async () => {
    const t = convexTest(schema, modules);
    const uploads = new Map<string, string>();
    for (const owner of [userId, 'other-workbook-owner']) {
      const storageId = await t.run((ctx) => ctx.storage.store(new Blob([owner])));
      uploads.set(owner, storageId);
      await t.run((ctx) =>
        ctx.db.insert('documents', {
          userId: owner,
          documentId: `workbook-${owner}`,
          kind: 'sheet',
          title: 'Original workbook',
          model: createDefaultDocumentModel('sheet'),
          currentRevision: 1,
          sourceRefs: [],
          createdAt: 1,
          updatedAt: 1,
          importSource: {
            format: 'xlsx',
            filename: 'Original.xlsx',
            mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            size: owner.length,
            sha256: owner,
            storageId,
            warnings: [],
            importedAt: 1,
            revision: 1,
          },
        }),
      );
    }
    await t.mutation(api.accounts.deleteUserCascade, auth);
    expect(await t.run(async (ctx) => Boolean(await ctx.storage.get(uploads.get(userId) as any)))).toBe(
      false,
    );
    expect(
      await t.run(async (ctx) => Boolean(await ctx.storage.get(uploads.get('other-workbook-owner') as any))),
    ).toBe(true);
    const remaining = await t.run((ctx) => ctx.db.query('documents').collect());
    expect(remaining.map((row) => row.userId)).toEqual(['other-workbook-owner']);
  });

  test('deleting an account removes its private Office bytes without touching another owner', async () => {
    const t = convexTest(schema, modules);
    const uploads = new Map<string, string>();
    for (const ownerId of [userId, 'retained-user']) {
      const storageId = await t.run((ctx) => ctx.storage.store(new Blob([ownerId])));
      uploads.set(ownerId, storageId);
      await t.mutation(office.create, {
        ...auth,
        userId: ownerId,
        documentId: ownerId,
        title: 'Private.docx',
        extension: 'docx',
        storageId,
        size: ownerId.length,
        sha256: ownerId,
      });
    }
    await t.mutation(internal.accounts.purgeUserDataBatch, { userId });
    expect(await t.query(office.list, auth)).toHaveLength(0);
    expect(await t.run(async (ctx) => Boolean(await ctx.storage.get(uploads.get(userId) as any)))).toBe(
      false,
    );
    expect(await t.query(office.list, { ...auth, userId: 'retained-user' })).toHaveLength(1);
    expect(
      await t.run(async (ctx) => Boolean(await ctx.storage.get(uploads.get('retained-user') as any))),
    ).toBe(true);
  });
  test('round-trips original DOCX/XLSX/PPTX bytes and isolates ownership', async () => {
    const t = convexTest(schema, modules);
    for (const kind of ['doc', 'sheet', 'deck'] as const) {
      const file = await exportDocument({
        documentId: kind,
        title: 'Synthetic file',
        kind,
        model: createDefaultDocumentModel(kind, kind),
        currentRevision: 1,
        sourceRefs: [],
        createdAt: 1,
        updatedAt: 1,
      });
      const bytes = new Uint8Array(file.bytes);
      const storageId = await t.run((ctx) => ctx.storage.store(new Blob([bytes])));
      await t.mutation(office.create, {
        ...auth,
        documentId: kind,
        title: `Synthetic.${file.extension}`,
        extension: file.extension,
        storageId,
        size: bytes.length,
        sha256: validateOfficeArchive(bytes, file.extension),
      });
      const record = await t.query(office.get, { ...auth, documentId: kind });
      expect(record.currentRevision).toBe(1);
      expect(record.versions[0].recovery).toBe(false);
      const retained = await t.run(async (ctx) => (await ctx.storage.get(storageId))!.arrayBuffer());
      expect(new Uint8Array(retained)).toEqual(bytes);
      expect(await t.query(office.get, { ...auth, userId: 'someone-else', documentId: kind })).toBeNull();
    }
    expect(await t.query(office.list, { ...auth, userId: 'someone-else' })).toEqual([]);
    await expect(t.query(office.list, { userId, internalSecret: 'wrong' })).rejects.toThrow();
  });

  test('saves once, preserves concurrent conflict as recovery, and rejects foreign/expired sessions', async () => {
    const t = convexTest(schema, modules);
    const store = (text: string) => t.run((ctx) => ctx.storage.store(new Blob([text])));
    const original = await store('original');
    await t.mutation(office.create, {
      ...auth,
      documentId: 'file',
      title: 'File.docx',
      extension: 'docx',
      storageId: original,
      size: 8,
      sha256: 'original',
    });
    for (const sessionId of ['a', 'b'])
      expect(
        await t.mutation(office.startSession, {
          ...auth,
          documentId: 'file',
          sessionId,
          key: sessionId,
          expectedRevision: 1,
        }),
      ).toMatchObject({ ok: true });
    const change = await store('first change');
    const first = {
      ...auth,
      documentId: 'file',
      sessionId: 'a',
      key: 'a',
      expectedRevision: 1,
      storageId: change,
      size: 12,
      sha256: 'changed',
    };
    expect(await t.mutation(office.saveVersion, first)).toMatchObject({ ok: true, revision: 2 });
    expect(
      await t.mutation(office.saveVersion, { ...first, storageId: await store('first change') }),
    ).toMatchObject({ ok: true, revision: 2 });
    const conflict = {
      ...auth,
      documentId: 'file',
      sessionId: 'b',
      key: 'b',
      expectedRevision: 1,
      storageId: await store('concurrent change'),
      size: 17,
      sha256: 'conflict',
    };
    expect(await t.mutation(office.saveVersion, conflict)).toMatchObject({
      ok: false,
      code: 'REVISION_CONFLICT',
      revision: 3,
    });
    const document = await t.query(office.get, { ...auth, documentId: 'file' });
    expect(document.currentRevision).toBe(2);
    expect(document.versions).toHaveLength(3);
    expect(document.versions.find((row: { revision: number }) => row.revision === 3).recovery).toBe(true);
    expect(
      new Uint8Array(await t.run(async (ctx) => (await ctx.storage.get(original))!.arrayBuffer())),
    ).toEqual(new TextEncoder().encode('original'));
    expect(
      await t.query(office.getSession, { ...auth, userId: 'other', documentId: 'file', sessionId: 'a' }),
    ).toBeNull();
    expect(await t.mutation(office.saveVersion, { ...first, userId: 'other' })).toMatchObject({
      ok: false,
      code: 'SESSION_INVALID',
    });
    await t.run(async (ctx) => {
      for (const row of await ctx.db.query('officeSessions').collect())
        await ctx.db.patch(row._id, { expiresAt: 1 });
    });
    expect(await t.query(office.getSession, { ...auth, documentId: 'file', sessionId: 'a' })).toBeNull();
    expect(await t.mutation(office.saveVersion, first)).toMatchObject({ ok: false, code: 'SESSION_INVALID' });
  });

  test('a save of the unchanged bytes adds no revision (OFF-1)', async () => {
    const t = convexTest(schema, modules);
    const store = (text: string) => t.run((ctx) => ctx.storage.store(new Blob([text])));
    await t.mutation(office.create, {
      ...auth,
      documentId: 'same',
      title: 'Same.docx',
      extension: 'docx',
      storageId: await store('original'),
      size: 8,
      sha256: 'original',
    });
    await t.mutation(office.startSession, {
      ...auth,
      documentId: 'same',
      sessionId: 'fresh',
      key: 'fresh',
      expectedRevision: 1,
    });
    const echo = await store('original');
    expect(
      await t.mutation(office.saveVersion, {
        ...auth,
        documentId: 'same',
        sessionId: 'fresh',
        key: 'fresh',
        expectedRevision: 1,
        storageId: echo,
        size: 8,
        sha256: 'original',
        saveRequestId: 'save-1',
      }),
    ).toMatchObject({ ok: true, revision: 1 });
    const document = await t.query(office.get, { ...auth, documentId: 'same' });
    expect(document.currentRevision).toBe(1);
    expect(document.versions).toHaveLength(1);
    expect(document.lastWopiSave).toEqual({ id: 'save-1', revision: 1 });
    expect(await t.run((ctx) => ctx.db.system.get(echo))).toBeNull();
  });

  test('retains ambiguous A to B to A content as recovery instead of falsely acknowledging a revert', async () => {
    const t = convexTest(schema, modules);
    const store = (text: string) => t.run((ctx) => ctx.storage.store(new Blob([text])));
    await t.mutation(office.create, {
      ...auth,
      documentId: 'revert',
      title: 'Revert.docx',
      extension: 'docx',
      storageId: await store('original'),
      size: 8,
      sha256: 'original',
    });
    await t.mutation(office.startSession, {
      ...auth,
      documentId: 'revert',
      sessionId: 'session',
      key: 'key',
      expectedRevision: 1,
    });
    const save = async (text: string) => {
      const record = await t.query(office.get, { ...auth, documentId: 'revert' });
      return t.mutation(office.saveVersion, {
        ...auth,
        documentId: 'revert',
        sessionId: 'session',
        key: 'key',
        expectedRevision: record.currentRevision,
        storageId: await store(text),
        size: text.length,
        sha256: text,
      });
    };
    expect(await save('A')).toMatchObject({ ok: true, revision: 2 });
    expect(await save('B')).toMatchObject({ ok: true, revision: 3 });
    expect(await save('A')).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', revision: 4 });
    expect(await save('A')).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', revision: 4 });
    const record = await t.query(office.get, { ...auth, documentId: 'revert' });
    expect(record.currentRevision).toBe(3);
    expect(record.versions).toHaveLength(4);
    expect(record.versions[0]).toMatchObject({ revision: 4, recovery: true, sha256: 'A' });
  });

  test('keeps a slower first-seen callback as recovery when another transfer commits first', async () => {
    const t = convexTest(schema, modules);
    const store = (text: string) => t.run((ctx) => ctx.storage.store(new Blob([text])));
    await t.mutation(office.create, {
      ...auth,
      documentId: 'out-of-order',
      title: 'Out of order.docx',
      extension: 'docx',
      storageId: await store('original'),
      size: 8,
      sha256: 'original',
    });
    await t.mutation(office.startSession, {
      ...auth,
      documentId: 'out-of-order',
      sessionId: 'ordered-session',
      key: 'ordered-key',
      expectedRevision: 1,
    });
    // Both callback handlers saw revision 1 before beginning their transfers.
    const callback = {
      ...auth,
      documentId: 'out-of-order',
      sessionId: 'ordered-session',
      key: 'ordered-key',
      expectedRevision: 1,
    };
    expect(
      await t.mutation(office.saveVersion, {
        ...callback,
        storageId: await store('newer B'),
        size: 7,
        sha256: 'newer-B',
      }),
    ).toMatchObject({ ok: true, revision: 2 });
    expect(
      await t.mutation(office.saveVersion, {
        ...callback,
        storageId: await store('older A'),
        size: 7,
        sha256: 'older-A',
      }),
    ).toMatchObject({ ok: false, code: 'REVISION_CONFLICT', revision: 3 });
    const record = await t.query(office.get, { ...auth, documentId: 'out-of-order' });
    expect(record.currentRevision).toBe(2);
    expect(record.version.sha256).toBe('newer-B');
    expect(record.versions[0]).toMatchObject({ revision: 3, recovery: true, sha256: 'older-A' });
    expect(
      await t.query(office.getSession, { ...auth, documentId: 'out-of-order', sessionId: 'ordered-session' }),
    ).toMatchObject({ lastRevision: 2 });
  });
});

describe('Collabora locks and Google save state', () => {
  test('locks are exclusive, expire, bind writes to the editor, and protect Google sync state', async () => {
    const t = convexTest(schema, modules);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['original'])));
    await t.mutation(office.create, {
      ...auth,
      documentId: 'wopi',
      title: 'File.docx',
      extension: 'docx',
      storageId,
      size: 8,
      sha256: 'original',
      google: {
        connectionId: 'connection',
        fileId: 'google-file',
        session: 'initial-token',
        syncedRevision: 1,
      },
    });
    for (const sessionId of ['a', 'b'])
      await t.mutation(office.startSession, {
        ...auth,
        documentId: 'wopi',
        sessionId,
        key: sessionId,
        expectedRevision: 1,
      });
    const lock = (sessionId: string, operation: string, value: string) =>
      t.mutation(office.wopiLock, { ...auth, documentId: 'wopi', sessionId, operation, value });
    expect(await lock('a', 'LOCK', 'first')).toEqual({ ok: true, value: 'first' });
    expect(await lock('b', 'LOCK', 'second')).toEqual({ ok: false, value: 'first' });
    expect(await lock('b', 'REFRESH_LOCK', 'first')).toEqual({ ok: true, value: 'first' });
    expect(await lock('a', 'REFRESH_LOCK', 'first')).toEqual({ ok: true, value: 'first' });
    const changed = await t.run((ctx) => ctx.storage.store(new Blob(['change'])));
    const save = {
      ...auth,
      documentId: 'wopi',
      sessionId: 'a',
      key: 'a',
      expectedRevision: 1,
      storageId: changed,
      size: 6,
      sha256: 'change',
    };
    expect(await t.mutation(office.saveVersion, { ...save, wopiLock: 'wrong' })).toMatchObject({
      ok: false,
      code: 'LOCK_CONFLICT',
    });
    expect(
      await t.mutation(office.saveVersion, { ...save, wopiLock: 'first', saveRequestId: 'verified-save' }),
    ).toMatchObject({
      ok: true,
      revision: 2,
    });
    expect(
      await t.mutation(office.linkGoogle, {
        ...auth,
        documentId: 'wopi',
        expectedSession: 'stale',
        session: 'new-token',
        syncedRevision: 2,
      }),
    ).toEqual({ ok: false });
    expect(
      await t.mutation(office.linkGoogle, {
        ...auth,
        documentId: 'wopi',
        expectedSession: 'initial-token',
        session: 'new-token',
        syncedRevision: 2,
      }),
    ).toEqual({ ok: true });
    expect((await t.query(office.get, { ...auth, documentId: 'wopi' })).lastWopiSave).toEqual({
      id: 'verified-save',
      revision: 2,
    });
    await t.run(async (ctx) => {
      const document = await ctx.db.query('officeDocuments').first();
      await ctx.db.patch(document!._id, { wopiLock: { value: 'first', sessionId: 'a', expiresAt: 1 } });
    });
    expect(await lock('b', 'LOCK', 'second')).toEqual({ ok: true, value: 'second' });
    expect(await lock('b', 'UNLOCK', 'second')).toEqual({ ok: true, value: '' });
  });
});

test('two authorized sessions share a document lock and alternate saves without stale-session conflicts', async () => {
  const t = convexTest(schema, modules);
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['original'])));
  await t.mutation(office.create, {
    ...auth,
    documentId: 'shared',
    title: 'Shared.docx',
    extension: 'docx',
    storageId,
    size: 8,
    sha256: 'original',
  });
  for (const sessionId of ['a', 'b'])
    await t.mutation(office.startSession, {
      ...auth,
      documentId: 'shared',
      sessionId,
      key: sessionId,
      expectedRevision: 1,
    });
  expect(
    await t.mutation(office.wopiLock, {
      ...auth,
      documentId: 'shared',
      sessionId: 'a',
      operation: 'LOCK',
      value: 'document-lock',
    }),
  ).toMatchObject({ ok: true });
  for (const [index, sessionId] of ['a', 'b', 'a'].entries()) {
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob([`edit-${index}`])));
    expect(
      await t.mutation(office.saveVersion, {
        ...auth,
        documentId: 'shared',
        sessionId,
        key: sessionId,
        expectedRevision: index + 1,
        wopiLock: 'document-lock',
        storageId,
        size: 6,
        sha256: `hash-${index}`,
      }),
    ).toMatchObject({ ok: true, revision: index + 2 });
  }
  expect(
    await t.mutation(office.wopiLock, {
      ...auth,
      userId: 'stranger',
      documentId: 'shared',
      sessionId: 'b',
      operation: 'UNLOCK',
      value: 'document-lock',
    }),
  ).toMatchObject({ ok: false });
  expect(
    await t.mutation(office.wopiLock, {
      ...auth,
      documentId: 'shared',
      sessionId: 'b',
      operation: 'UNLOCK',
      value: 'document-lock',
    }),
  ).toEqual({ ok: true, value: '' });
});

test('Google refresh keeps one identity, preserves history, refuses concurrent edits, and revokes stale editors', async () => {
  const t = convexTest(schema, modules);
  const store = () => t.run((ctx) => ctx.storage.store(new Blob(['synthetic'])));
  await t.mutation(office.create, {
    ...auth,
    documentId: 'google-stable',
    title: 'Original.docx',
    extension: 'docx',
    storageId: await store(),
    size: 9,
    sha256: 'original',
    google: {
      connectionId: 'connection',
      fileId: 'provider-file',
      session: 'old-session',
      syncedRevision: 1,
    },
  });
  expect(
    (await t.query(office.findGoogle, { ...auth, connectionId: 'connection', fileId: 'provider-file' }))
      .documentId,
  ).toBe('google-stable');
  expect(
    await t.query(office.findGoogle, {
      ...auth,
      userId: 'stranger',
      connectionId: 'connection',
      fileId: 'provider-file',
    }),
  ).toBeNull();
  await t.mutation(office.startSession, {
    ...auth,
    documentId: 'google-stable',
    sessionId: 'old-editor',
    key: 'old-editor',
    expectedRevision: 1,
  });
  const refresh = {
    ...auth,
    documentId: 'google-stable',
    expectedRevision: 1,
    expectedSession: 'old-session',
    session: 'new-session',
    sha256: 'changed',
    size: 9,
    title: 'Updated.docx',
    extension: 'docx',
  };
  const rejected = await store();
  expect(
    await t.mutation(office.refreshGoogle, { ...refresh, expectedSession: 'wrong', storageId: rejected }),
  ).toEqual({ ok: false });
  expect(await t.run((ctx) => ctx.storage.get(rejected))).toBeNull();
  await t.mutation(office.wopiLock, {
    ...auth,
    documentId: 'google-stable',
    sessionId: 'old-editor',
    operation: 'LOCK',
    value: 'active',
  });
  expect(await t.mutation(office.refreshGoogle, { ...refresh, storageId: await store() })).toEqual({
    ok: false,
  });
  await t.mutation(office.wopiLock, {
    ...auth,
    documentId: 'google-stable',
    sessionId: 'old-editor',
    operation: 'UNLOCK',
    value: 'active',
  });
  expect(await t.mutation(office.refreshGoogle, { ...refresh, storageId: await store() })).toEqual({
    ok: true,
    revision: 2,
  });
  const current = await t.query(office.get, { ...auth, documentId: 'google-stable' });
  expect(current.google).toMatchObject({ session: 'new-session', syncedRevision: 2 });
  expect(current.versions).toHaveLength(2);
  expect(
    await t.query(office.getSession, { ...auth, documentId: 'google-stable', sessionId: 'old-editor' }),
  ).toBeNull();
  expect(await t.mutation(office.refreshGoogle, { ...refresh, storageId: await store() })).toEqual({
    ok: false,
  });
  await t.run(async (ctx) => {
    const doc = await ctx.db.query('officeDocuments').first();
    await ctx.db.patch(doc!._id, { currentRevision: 3 });
  });
  expect(
    await t.mutation(office.refreshGoogle, {
      ...refresh,
      expectedRevision: 3,
      expectedSession: 'new-session',
      storageId: await store(),
    }),
  ).toEqual({ ok: false });
});

test('Google session CAS conflicts retain the completed provider version durably until reconciled', async () => {
  const t = convexTest(schema, modules);
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob(['synthetic'])));
  await t.mutation(office.create, {
    ...auth,
    documentId: 'pending',
    title: 'Pending.docx',
    extension: 'docx',
    storageId,
    size: 9,
    sha256: 'original',
    google: {
      connectionId: 'connection',
      fileId: 'provider-file',
      session: 'concurrent-refresh',
      syncedRevision: 1,
    },
  });
  const receipt = {
    ...auth,
    documentId: 'pending',
    expectedSession: 'before-refresh',
    session: 'saved-token',
    syncedRevision: 1,
    providerVersion: '2',
  };
  expect(await t.mutation(office.linkGoogle, receipt)).toEqual({ ok: false });
  let current = await t.query(office.get, { ...auth, documentId: 'pending' });
  expect(current.google.session).toBe('concurrent-refresh');
  expect(current.google.pendingSave).toEqual({ session: 'saved-token', revision: 1, providerVersion: '2' });
  await t.mutation(office.linkGoogle, { ...receipt, providerVersion: '1', session: 'older-write' });
  current = await t.query(office.get, { ...auth, documentId: 'pending' });
  expect(current.google.pendingSave.session).toBe('saved-token');
  expect(await t.mutation(office.linkGoogle, { ...receipt, expectedSession: 'concurrent-refresh' })).toEqual({
    ok: true,
  });
  current = await t.query(office.get, { ...auth, documentId: 'pending' });
  expect(current.google.session).toBe('saved-token');
  expect(current.google.pendingSave).toBeUndefined();
});
