import { expect, test } from 'bun:test';
import { getFunctionName } from 'convex/server';
import { classifyContent, embedContent, searchContent } from '../lib/content/intelligence';
import { syncMailAttachments } from '../lib/content/mail-attachments';
import { HISTORY_RECHECK_MS, syncMcpContent } from '../lib/content/mcp-sync';
import { localContentVersion, runContentCycle } from '../lib/content/sync';
import { createContentSearch } from '../lib/tools/content';
import { assessment as jevAssessment } from './fixtures/jev';

const item: any = {
  _id: 'item',
  source: 'document',
  connectionId: 'library',
  externalId: 'doc',
  title: 'Launch',
  text: 'Jakob must prepare approval.',
  version: '1',
  modifiedAt: Date.now(),
  indexedAt: Date.now(),
  partial: false,
  ownerIdentities: ['Jakob'],
};
const answers: any = {
  kind: { type: 'choice', choice: 'request', confidence: 0.9 },
  work: { type: 'choice', choice: 'w0', confidence: 0.99 },
  actionable: { type: 'noul', noul: 0.95 },
  resolved: { type: 'noul', noul: 0.1 },
};

test('classification supplies trusted owner identity, validates answer types and requires confident work matching', async () => {
  const calls: any[] = [];
  const deps: any = {
    resolveClassifierRuntime: async () => ({ apiKey: 'fake' }),
    evaluateClassifier: async (args: any) => {
      calls.push(args);
      return { model: 'typesafe/jev-1.13', answers };
    },
    recordClassifierUsage: async () => {},
  };
  expect(await classifyContent('owner', item, [{ id: 'work', text: 'Launch' }], deps)).toMatchObject({
    actionable: true,
    resolved: false,
    workId: 'work',
  });
  expect(calls[0].state.ownerIdentities).toEqual(['Jakob']);
  deps.evaluateClassifier = async () => ({
    model: 'typesafe/jev-1.13',
    answers: {
      ...answers,
      kind: { ...answers.kind, choice: 'noise' },
      work: { ...answers.work, confidence: 0.4 },
    },
  });
  expect(await classifyContent('owner', item, [{ id: 'work', text: 'Launch' }], deps)).toMatchObject({
    actionable: false,
    workId: null,
  });
  deps.evaluateClassifier = async () => ({
    model: 'typesafe/jev-1.13',
    answers: { ...answers, actionable: { type: 'choice' } },
  });
  await expect(classifyContent('owner', item, [], deps)).rejects.toThrow('Invalid');
});

test('embedding parsing restores provider order, records usage and rejects malformed dimensions', async () => {
  const usage: any[] = [];
  const deps: any = {
    resolveOpenRouterUtilityRuntime: async () => ({ apiKey: 'fake' }),
    recordClassifierUsage: async (...args: any[]) => usage.push(args),
  };
  const fetcher: any = async (url: string, args: any) => {
    expect(url).toBe('https://openrouter.ai/api/v1/embeddings');
    expect(JSON.parse(args.body).dimensions).toBe(1536);
    // Embeddings go only to endpoints that do not train on the data.
    expect(JSON.parse(args.body).provider).toEqual({ data_collection: 'deny' });
    return Response.json({
      data: [
        { index: 1, embedding: Array(1536).fill(0.2) },
        { index: 0, embedding: Array(1536).fill(0.1) },
      ],
      usage: { prompt_tokens: 20 },
    });
  };
  const result = await embedContent('owner', ['a', 'b'], undefined, fetcher, deps);
  expect(result.map((v) => v[0])).toEqual([0.1, 0.2]);
  expect(usage[0][2].usage).toEqual({ input_tokens: 20, output_tokens: 0 });
  // OpenRouter reports the real cost; the usage record carries it.
  await embedContent(
    'owner',
    ['a'],
    undefined,
    (async () =>
      Response.json({
        data: [{ index: 0, embedding: Array(1536).fill(0.1) }],
        usage: { prompt_tokens: 7, cost: 0.00000014 },
      })) as unknown as typeof fetch,
    deps,
  );
  expect(usage[1][2].usage).toEqual({ input_tokens: 7, output_tokens: 0, cost: 0.00000014 });
  expect(await embedContent('owner', [], undefined, fetcher, deps)).toEqual([]);
  await expect(
    embedContent(
      'owner',
      ['a'],
      undefined,
      (async () => Response.json({ data: [{ index: 0, embedding: [1] }] })) as unknown as typeof fetch,
      deps,
    ),
  ).rejects.toThrow('Invalid');
  await expect(
    embedContent(
      'owner',
      ['a'],
      undefined,
      (async () => new Response('', { status: 503 })) as unknown as typeof fetch,
      deps,
    ),
  ).rejects.toThrow('unavailable');
});

test('semantic fusion retains exact matches, deduplicates overlapping hits, and falls back on provider failure', async () => {
  const related = { ...item, _id: 'semantic' };
  const deps: any = {
    convexQuery: async () => [item],
    embedContent: async () => [[0.1]],
    vectorSearch: async () => [related, item],
  };
  const result = await searchContent('owner', 'approval', {}, deps);
  expect(result.items.map((r) => r._id)).toEqual(['item', 'semantic']);
  deps.embedContent = async () => {
    throw new Error('provider unavailable');
  };
  expect(await searchContent('owner', 'approval', {}, deps)).toEqual({
    items: [item],
    semanticUnavailable: true,
  });
  expect(await searchContent('owner', 'approval', { semantic: false }, deps)).toEqual({
    items: [item],
    semanticUnavailable: false,
  });
});

test('attachment sync deduplicates metadata, downloads in the owner account, and retries transient failures', async () => {
  const writes: any[] = [];
  const reads: any[] = [];
  const file = {
    connectionId: 'mail',
    messageId: 'message',
    attachmentId: 'attachment',
    filename: 'approval.txt',
    mimeType: 'text/plain',
    size: undefined,
    modifiedAt: 1,
  };
  const deps: any = {
    convexQuery: async () => ({}),
    convexMutation: async (_ref: any, args: any) => writes.push(args),
    readMailAttachmentBytes: async (ref: any, options: any) => {
      reads.push({ ref, options });
      return { bytes: new TextEncoder().encode('Signed approval'), source: 'store' };
    },
    extractContent: async (bytes: Uint8Array) => ({ text: new TextDecoder().decode(bytes), partial: false }),
  };
  await syncMailAttachments(
    'owner',
    [file, file, { ...file, attachmentId: 'video', filename: 'video.mp4', mimeType: 'video/mp4' }],
    deps,
  );
  // Storage first, 8 MB read cap, and a provider file is stored by the queue policy.
  expect(reads).toEqual([
    {
      ref: { userId: 'owner', account: 'mail', messageId: 'message', attachmentId: 'attachment' },
      options: {
        maxBytes: 8 * 1024 * 1024,
        fill: 'policy',
        hint: { filename: 'approval.txt', mimeType: 'text/plain', size: undefined, receivedAt: 1 },
      },
    },
  ]);
  expect(writes[0].items[0].text).toContain('Signed approval');
  expect(writes[1].items[0].partial).toBe(true);
  const saved = writes[0].items[0];
  deps.convexQuery = async () => ({ [`attachment:mail:${saved.externalId}`]: saved.version });
  await syncMailAttachments('owner', [file], deps);
  expect(reads).toHaveLength(1);
  deps.convexQuery = async () => ({});
  deps.readMailAttachmentBytes = async () => {
    throw new Error('transient');
  };
  await syncMailAttachments('owner', [file], deps);
  expect(writes).toHaveLength(2);
  await syncMailAttachments('owner', [], deps);
});

function mcpHarness(server: string, canPage = true) {
  const calls: any[] = [];
  const writes: any[] = [];
  let closed = 0;
  const tool =
    server === 'slack' ? 'search_messages' : server === 'jira' ? 'searchJiraIssuesUsingJql' : 'list_meetings';
  const handle: any = {
    toolNames: new Set([tool, 'get_meetings']),
    toolSchemas: new Map([
      [tool, { properties: canPage ? { page: {}, startAt: {}, sort: {}, sort_dir: {} } : {} }],
      ['get_meetings', { properties: { meeting_ids: { type: 'array' } } }],
    ]),
    close: async () => {
      closed++;
    },
  };
  const deps: any = {
    listUserConnections: async () => [
      {
        connectionId: 'connected',
        server,
        status: 'connected',
        includeInSearch: true,
        includeInBrief: true,
        serverUrl: 'https://example.test',
      },
    ],
    getConnectionToken: async () => ({ token: 'fake' }),
    connectMcp: async () => handle,
    callMcpTool: async (_handle: any, name: string, args: any) => {
      calls.push({ name, args });
      return {
        structuredContent: [
          { id: 'one', title: 'Approval', text: 'Jakob needs approval', notes: 'The approver is Jane.' },
        ],
      };
    },
    convexMutation: async (ref: any, args: any) => {
      writes.push({ name: getFunctionName(ref), ...args });
      return {
        lease: 'lease',
        cursor: server === 'granola' ? null : { offset: server === 'slack' ? 2 : 100 },
      };
    },
  };
  return { deps, calls, writes, closed: () => closed };
}

test('connected tools page only with advertised parameters and explicitly report limited provider coverage', async () => {
  for (const server of ['slack', 'jira', 'granola']) {
    const h = mcpHarness(server);
    await syncMcpContent('owner', h.deps);
    expect(h.closed()).toBe(1);
    expect(h.writes.some((w) => w.name === 'mcp:upsertItems')).toBe(true);
    expect(h.writes.at(-1).status).toBe(server === 'granola' ? 'provider_limited' : 'indexing');
    if (server === 'slack') expect(h.calls.map((c) => c.args.page)).toEqual([1, 2]);
    if (server === 'jira') expect(h.calls.map((c) => c.args.startAt)).toEqual([0, 100]);
    if (server === 'granola') expect(h.calls[1].args.meeting_ids).toEqual(['one']);
  }
  const limited = mcpHarness('slack', false);
  await syncMcpContent('owner', limited.deps);
  expect(limited.calls[0].args.page).toBeUndefined();
  expect(limited.writes.at(-1).status).toBe('provider_limited');
  const failed = mcpHarness('slack');
  failed.deps.callMcpTool = async () => {
    throw new Error('provider');
  };
  await syncMcpContent('owner', failed.deps);
  expect(failed.writes.at(-1).status).toBe('error');
  expect(failed.closed()).toBe(1);
});

test('the connector history walk records completion and then stops walking', async () => {
  // Slack: the page after the last one is empty, so the walk is complete.
  const slack = mcpHarness('slack');
  slack.deps.convexMutation = async (ref: any, args: any) => {
    slack.writes.push({ name: getFunctionName(ref), ...args });
    return { lease: 'lease', cursor: { offset: 3 } };
  };
  slack.deps.callMcpTool = async (_handle: any, name: string, args: any) => {
    slack.calls.push({ name, args });
    return { structuredContent: args.page === 3 ? [] : [{ id: 'new', text: 'Newest message' }] };
  };
  const before = Date.now();
  await syncMcpContent('owner', slack.deps);
  expect(slack.calls.map((c) => c.args.page)).toEqual([1, 3]);
  const done = slack.writes.at(-1);
  expect(done.status).toBe('provider_limited');
  expect(done.cursor).toMatchObject({ offset: 1, complete: true });
  expect(done.cursor.checkedAt).toBeGreaterThanOrEqual(before);

  // A complete walk with a recent check makes no source call at all.
  const quiet = mcpHarness('jira');
  quiet.deps.convexMutation = async (ref: any, args: any) => {
    quiet.writes.push({ name: getFunctionName(ref), ...args });
    return { lease: 'lease', cursor: { offset: 0, complete: true, checkedAt: Date.now() - 60_000 } };
  };
  await syncMcpContent('owner', quiet.deps);
  expect(quiet.calls).toEqual([]);
  expect(quiet.closed()).toBe(0);
  expect(quiet.writes.map((w) => w.name)).toEqual(['content:claimSync', 'content:finishSync']);
  expect(quiet.writes.at(-1)).toMatchObject({ indexed: 0, status: 'provider_limited' });
  // No cursor in the call: the saved cursor (and its check time) stays.
  expect(quiet.writes.at(-1).cursor).toBeUndefined();

  // An hour later it reads only the first page and keeps new or changed items.
  const checkedAt = Date.now() - 2 * HISTORY_RECHECK_MS;
  const recheck = mcpHarness('jira');
  recheck.deps.convexMutation = async (ref: any, args: any) => {
    recheck.writes.push({ name: getFunctionName(ref), ...args });
    return { lease: 'lease', cursor: { offset: 0, complete: true, checkedAt } };
  };
  recheck.deps.callMcpTool = async (_handle: any, name: string, args: any) => {
    recheck.calls.push({ name, args });
    return {
      structuredContent: [
        { id: 'changed', title: 'Changed', updated: new Date(checkedAt + 60_000).toISOString() },
        { id: 'old', title: 'Old', updated: new Date(checkedAt - 86_400_000).toISOString() },
      ],
    };
  };
  await syncMcpContent('owner', recheck.deps);
  expect(recheck.calls.map((c) => c.args.startAt)).toEqual([0]);
  const upserted = recheck.writes.find((w) => w.name === 'mcp:upsertItems');
  expect(upserted.items.map((item: any) => item.externalId)).toEqual(['changed']);
  expect(recheck.writes.at(-1)).toMatchObject({ indexed: 1, cursor: { offset: 0, complete: true } });
  expect(recheck.writes.at(-1).cursor.checkedAt).toBeGreaterThan(checkedAt);
});

test('the Granola history walk details 10 ids at a time, ends, and later details only new meetings', async () => {
  const meetings = Array.from({ length: 25 }, (_, i) => ({ id: `m${i}`, title: `Meeting ${i}` }));
  const run = async (cursor: unknown, listed = meetings) => {
    const h = mcpHarness('granola');
    h.deps.convexMutation = async (ref: any, args: any) => {
      h.writes.push({ name: getFunctionName(ref), ...args });
      return { lease: 'lease', cursor };
    };
    h.deps.callMcpTool = async (_handle: any, name: string, args: any) => {
      h.calls.push({ name, args });
      if (name === 'list_meetings') return { structuredContent: { meetings: listed } };
      return {
        structuredContent: {
          meetings: args.meeting_ids.map((id: string) => ({ id, title: `Detailed ${id}` })),
        },
      };
    };
    await syncMcpContent('owner', h.deps);
    return h;
  };
  const details = (h: any) =>
    h.calls.filter((c: any) => c.name === 'get_meetings').map((c: any) => c.args.meeting_ids);

  const first = await run(null);
  expect(details(first).map((ids: string[]) => ids.length)).toEqual([10, 10]);
  expect(first.writes.at(-1)).toMatchObject({ status: 'indexing', cursor: { offset: 20 }, indexed: 20 });

  const second = await run({ offset: 20 });
  expect(details(second)).toEqual([['m20', 'm21', 'm22', 'm23', 'm24']]);
  const complete = second.writes.at(-1);
  expect(complete.status).toBe('provider_limited');
  expect(complete.cursor.complete).toBe(true);
  expect(complete.cursor.known).toHaveLength(25);

  const later = await run({ ...complete.cursor, checkedAt: 0 }, [{ id: 'm25', title: 'New' }, ...meetings]);
  expect(details(later)).toEqual([['m25']]);
  expect(later.writes.at(-1).cursor.known).toContain('m25');
  expect(later.writes.at(-1).indexed).toBe(1);
});

test('connected tools skip content history while the sign-in needs a reconnect (AI-7)', async () => {
  const h = mcpHarness('slack');
  const [row] = await h.deps.listUserConnections();
  h.deps.listUserConnections = async () => [
    { ...row, connectionId: 'broken', status: 'error' },
    { ...row, connectionId: 'gone', status: 'disconnected' },
  ];
  await syncMcpContent('owner', h.deps);
  expect(h.writes).toEqual([]);
  expect(h.closed()).toBe(0);
});

test('content cycle independently commits successful classifications when embeddings fail and still prepares work', async () => {
  const writes: any[] = [];
  let preparations = 0;
  let classified = 0;
  const deps: any = {
    convexMutation: async (ref: any, args: any) => {
      const name = getFunctionName(ref);
      writes.push({ name, ...args });
      return name.endsWith(':claimSync')
        ? { lease: 'lease' }
        : name.endsWith(':claimItems')
          ? [
              { ...item, lease: 'a' },
              { ...item, _id: 'cached', lease: 'b', labels: { kind: 'request' }, embeddingVersion: '1' },
            ]
          : { changed: args.items?.length || 0 };
    },
    convexQuery: async (ref: any, args: any) => {
      if (getFunctionName(ref).endsWith(':workCandidates')) return [];
      if (args.source === 'mcp') throw new Error('temporary source failure');
      return {
        items: [{ ...item, source: args.source }],
        cursor: args.recent ? null : 'next',
        attachments: [],
      };
    },
    syncCloudContent: async () => {},
    syncMailAttachments: async () => {},
    syncMcpContent: async () => {},
    loadJevPolicy: async () => ({ preferences: { enabled: true } }),
    classifyContent: async () => {
      classified++;
      return { kind: 'request' };
    },
    embedContent: async () => {
      throw new Error('embedding outage');
    },
    prepareBriefWork: async () => {
      preparations++;
    },
  };
  expect(await runContentCycle('owner', deps)).toEqual({ started: true, processed: 2 });
  expect(classified).toBe(1);
  expect(preparations).toBe(1);
  expect(writes.find((w) => w.name.endsWith(':completeItem'))).toMatchObject({
    labels: { kind: 'request' },
    vectors: undefined,
  });
  expect(writes.find((w) => w.name.endsWith(':finishSync') && w.connectionId === '__mcp').status).toBe(
    'error',
  );
  expect(writes.at(-1).connectionId).toBe('__cycle');
  deps.convexMutation = async () => null;
  expect(await runContentCycle('owner', deps)).toEqual({ started: false });
});

test('agent content search requires identity and returns bounded excerpts with exact provenance', async () => {
  const tool = createContentSearch(async () => ({
    items: [{ ...item, text: `${'x'.repeat(9000)} Signed approval required.` }],
    semanticUnavailable: false,
  }));
  await expect(tool.handler({ query: 'approval', semantic: true }, { agent: 'ai' })).rejects.toThrow(
    'authenticated',
  );
  const result = await tool.handler({ query: 'approval', semantic: true }, { agent: 'ai', userId: 'owner' });
  expect(result.items[0].content).toContain('Signed approval');
  expect(result.items[0].partial).toBe(true);
  expect(result.items[0].url).toBe('/?view=files&document=doc');
});

test('native search translates indexed sources into openable results and preserves partial coverage notices', async () => {
  const { searchIndexedContent } = await import('../lib/search/global-search');
  const result = await searchIndexedContent('approval', true, undefined, (async () =>
    Response.json({
      items: [
        item,
        { ...item, _id: 'mail', source: 'mail' },
        {
          ...item,
          _id: 'cloud',
          source: 'google_drive',
          connectionId: 'drive',
          externalId: 'file',
          url: 'https://drive.google.com/file/d/file',
          partial: true,
        },
      ],
      semanticUnavailable: true,
    })) as any);
  expect(result.items).toHaveLength(2);
  expect(result.items[0].target).toEqual({ kind: 'document', documentId: 'doc' });
  expect(result.items[1].id).toBe('cloud:drive:file');
  expect(result.items[1].detail).toContain('(part of the file)');
  expect(result.warnings).toHaveLength(1);
  await expect(
    searchIndexedContent(
      'approval',
      false,
      undefined,
      (async () => new Response('', { status: 503 })) as any,
    ),
  ).rejects.toThrow('could not');
  await expect(
    searchIndexedContent('approval', false, undefined, (async () => Response.json({})) as any),
  ).rejects.toThrow('incomplete');
});

test('permanent attachment failures become partial records and stop starving later files', async () => {
  const versions: Record<string, string> = {};
  const writes: any[] = [];
  const files = Array.from({ length: 9 }, (_, i) => ({
    connectionId: 'mail',
    messageId: 'message',
    attachmentId: String(i),
    filename: `${i}.pdf`,
    mimeType: 'application/pdf',
    size: 20,
    modifiedAt: 1,
  }));
  const deps: any = {
    convexQuery: async () => versions,
    convexMutation: async (_ref: any, args: any) => {
      for (const item of args.items) {
        writes.push(item);
        versions[`attachment:mail:${item.externalId}`] = item.version;
      }
    },
    readMailAttachmentBytes: async ({ attachmentId }: any) => {
      if (attachmentId === '0') return null;
      if (attachmentId === '1') throw Object.assign(new Error('gone'), { statusCode: 404 });
      return { bytes: new TextEncoder().encode(attachmentId), source: 'provider' };
    },
    extractContent: async (bytes: Uint8Array) => {
      if (new TextDecoder().decode(bytes) !== '8')
        throw Object.assign(new Error('Malformed PDF'), { name: 'InvalidPDFException' });
      return { text: 'Useful final file', partial: false };
    },
  };
  await syncMailAttachments('owner', files, deps);
  expect(writes).toHaveLength(8);
  expect(writes.every((w) => w.partial)).toBe(true);
  await syncMailAttachments('owner', files, deps);
  expect(writes).toHaveLength(9);
  expect(writes[8].text).toContain('Useful final file');
  expect(writes[8].partial).toBe(false);
});

test('a new Jev pass on unchanged mail keeps the content version; a new category changes it', async () => {
  const mail = { title: 'Budget approval', text: 'Please confirm the budget.', deleted: false };
  const verdict = jevAssessment();
  const version = localContentVersion(mail, verdict);
  // Time of the pass, model, and raw probabilities do not change the meaning.
  expect(
    localContentVersion(mail, {
      ...verdict,
      evaluatedAt: verdict.evaluatedAt + 60_000,
      model: 'typesafe/jev-1.13-20261001',
      probabilities: { ...verdict.probabilities, reply: 0.97 },
      confidence: 0.91,
    }),
  ).toBe(version);
  expect(localContentVersion(mail, { ...verdict, purpose: 'promotion' })).not.toBe(version);
  expect(localContentVersion(mail, { ...verdict, obligations: [] })).not.toBe(version);
  expect(localContentVersion({ ...mail, text: 'The budget is approved.' }, verdict)).not.toBe(version);
  // Items with no verdict (documents, connector items) keep their old version.
  expect(localContentVersion(mail)).toBe(localContentVersion(mail, undefined));

  // The content cycle writes this version for a mail item.
  const upserts: any[] = [];
  const deps: any = {
    convexMutation: async (ref: any, args: any) => {
      const name = getFunctionName(ref);
      if (name.endsWith(':claimSync')) return { lease: 'lease' };
      if (name.endsWith(':upsert')) upserts.push(...args.items);
      if (name.endsWith(':claimItems')) return [];
      return { changed: args.items?.length || 0 };
    },
    convexQuery: async (ref: any) => {
      const name = getFunctionName(ref);
      if (name.endsWith(':workCandidates')) return [];
      // Mail comes from the change feed (IO-1), the other sources from pages.
      const items = name.endsWith(':mailChanges')
        ? [{ ...mail, source: 'mail', connectionId: 'a', externalId: 't', mailAssessment: verdict }]
        : [];
      return {
        items,
        cursor: null,
        attachments: [],
        watermark: { updatedAt: 1, creationTime: 1 },
        more: false,
      };
    },
    syncCloudContent: async () => {},
    syncMailAttachments: async () => {},
    syncMcpContent: async () => {},
    loadJevPolicy: async () => ({ preferences: { enabled: true } }),
    prepareBriefWork: async () => {},
  };
  await runContentCycle('owner', deps);
  expect(upserts).toHaveLength(1);
  expect(upserts[0].version).toBe(version);
  expect(upserts[0].mailAssessment).toBeUndefined();
});
