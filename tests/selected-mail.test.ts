import { expect, test } from 'bun:test';
import { approvalSummary } from '../lib/ai/approval';
import { selectionReader } from '../lib/albatross/selected-mail';
import { BriefEditionMeter } from '../lib/brief/budget';
import { MAX_DOWNLOAD_BYTES } from '../lib/content/extract';
import { sendAgentCommand } from '../lib/mail/agent-client';
import { readThreadOutput } from '../lib/tools/mail';

const pair = { account: 'A', threadId: '1' };
const thread = (attachments: object[] = [], maxCharsPerMessage = 200) =>
  readThreadOutput(
    { messages: [{ id: 'm', textBody: 'Pricing terms', attachments }] },
    { ...pair, maxCharsPerMessage, maxMessages: 12 },
  );
const file = { attachmentId: 'f1', filename: 'quote.txt' };
type Fetch = NonNullable<Parameters<typeof selectionReader>[2]>;
test('only the bound mailbox and thread can contribute evidence and repeats share attachment results', async () => {
  const calls: unknown[] = [];
  const reader = selectionReader('owner', [pair], (async (...args: unknown[]) => {
    calls.push(args);
    return { bytes: Buffer.from('Cost 42') };
  }) as unknown as Fetch);
  expect(reader.allows({ ...pair, account: 'B' })).toBe(false);
  expect(await reader.enrich({ ...thread([file]), account: 'B' })).toMatchObject({ ok: false });
  expect(await reader.enrich({ ...thread(), messages: [] })).toMatchObject({ ok: false });
  expect(reader.complete()).toBe(false);
  for (let i = 0; i < 2; i++)
    expect(await reader.enrich(thread([file]))).toMatchObject({
      files: [{ messageId: 'm', filename: 'quote.txt', text: 'Cost 42', partial: false }],
    });
  expect(calls).toEqual([['owner', 'A', 'f1', 'm', 'quote.txt']]);
  expect(reader.complete()).toBe(true);
  await reader.enrich(thread([], 2));
  expect(reader.complete()).toBe(false);
  await reader.enrich(thread());
  expect(reader.complete()).toBe(true);
});
test('unreadable, unsupported and oversized files give partial results with bounded downloads', async () => {
  let count = 0;
  const reader = selectionReader('owner', [pair], (async (_owner: string, _account: string, id: string) => {
    count++;
    if (id === 'offline') throw Error('offline');
    return { bytes: Buffer.from(id === 'empty' ? '' : id === 'large' ? 'x'.repeat(11000) : 'abc') };
  }) as unknown as Fetch);
  for (const [attachmentId, filename, size] of [
    ['img', 'x.png', 1],
    ['huge', 'x.txt', MAX_DOWNLOAD_BYTES + 1],
    ['office', 'x.docx', 10],
    ['offline', 'a.csv', 2],
    ['empty', 'b.csv', 1],
    ['large', 'c.txt', 11000],
  ]) {
    expect(await reader.enrich(thread([{ attachmentId, filename, size }]))).toMatchObject({
      incomplete: true,
    });
    expect(reader.complete()).toBe(false);
  }
  const files = Array.from({ length: 15 }, (_, i) => ({ ...file, attachmentId: String(i) }));
  expect(await reader.enrich(thread(files))).toMatchObject({ filesTruncated: true });
  expect(count).toBe(8);
});
test('agent commands send a structured body, including stop, and report API failures', async () => {
  const original = globalThis.fetch;
  try {
    const command = { op: 'stopMonitoring', workId: 'watch' } as const;
    for (const [body, status] of [
      [{ receipt: 'Stopped' }, 200],
      [{ error: 'Stale' }, 409],
      [{}, 500],
    ] as const) {
      globalThis.fetch = (async (url: unknown, init: RequestInit) => {
        expect(url).toBe('/api/mail-agents');
        expect(JSON.parse(String(init.body))).toEqual(command);
        return Response.json(body, { status });
      }) as unknown as typeof fetch;
      if (status === 200) expect(await sendAgentCommand(command)).toEqual(body);
      else
        await expect(sendAgentCommand(command)).rejects.toThrow(status === 409 ? 'Stale' : 'Request failed.');
    }
  } finally {
    globalThis.fetch = original;
  }
});

test('the approval names the monitoring interval and cost meters can only be tightened', () => {
  const approval = approvalSummary('albatross_start_work', {
    instruction: 'Monitor',
    selectionKey: 'key',
    checks: 3,
  });
  expect(approval.metadata[0].value).toContain('3 additional checks');
  const meter = new BriefEditionMeter({ costBudgetUsd: 4, prior: { costUsd: 1 } });
  meter.restrictCost(8);
  expect(meter.costBudgetUsd).toBe(4);
  meter.restrictCost(1);
  expect(meter.exhausted).toBe('cost');
});
