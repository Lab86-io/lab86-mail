import { describe, expect, mock, spyOn, test } from 'bun:test';
import { z } from 'zod';
import { liftToolsForAgent } from '../lib/ai/loop';
import { AgentBrowser, type AgentPage } from '../lib/albatross/browser-agent';
import type { RunSource } from '../lib/albatross/goal-run-contract';
import {
  artifactFromToolResult,
  buildRunnerTools,
  describeToolCall,
  GOAL_RUN_ONLY_TOOLS,
  goalHandoffInputSchema,
  handoffInputSchema,
  RUNNER_REGISTRY_TOOLS,
  type RunArtifact,
  type RunnerToolHost,
  stepHandoffInputSchema,
  touchedArtifact,
} from '../lib/albatross/step-run-tools';
import { TOOLS } from '../lib/tools';

const SNAPSHOT = [
  '- textbox "Email" [ref=e1]',
  '- textbox "Password" [ref=e2]',
  '- combobox "Reason" [ref=e3]',
  '- button "Continue" [ref=e4] [cursor=pointer]',
  '- button "Submit dispute" [ref=e5]',
].join('\n');

function fakePage(snapshot = SNAPSHOT): AgentPage {
  return {
    goto: async () => undefined,
    url: () => 'https://www.bank.example/dispute',
    title: async () => 'Dispute',
    snapshot: async () => snapshot,
    click: async () => undefined,
    fill: async () => undefined,
    select: async () => undefined,
    press: async () => undefined,
    back: async () => undefined,
    wait: async () => undefined,
    inputKind: async () => null,
    text: async () => '',
  };
}

function makeHost(overrides: Partial<RunnerToolHost> = {}, page: AgentPage = fakePage()) {
  const logs: string[] = [];
  const artifacts: RunArtifact[] = [];
  const statuses: string[] = [];
  const approvals: any[] = [];
  const finish = mock((_handoff: unknown) => undefined);
  const agentBrowser = new AgentBrowser(page);
  const host: RunnerToolHost = {
    log: async (line) => {
      logs.push(line);
    },
    artifact: async (artifact) => {
      artifacts.push(artifact);
    },
    browser: async () => agentBrowser,
    browserStatus: async (detail) => {
      statuses.push(detail);
    },
    enqueueApproval: async (input) => {
      approvals.push(input);
      return 'approval-1';
    },
    finish,
    browserAvailable: false,
    ...overrides,
  };
  return { host, logs, artifacts, statuses, approvals, finish };
}

function baseTool(result: unknown) {
  return {
    description: 'base description',
    inputSchema: z.object({}).passthrough(),
    execute: mock(async (_args: unknown, _options?: unknown) => result),
  };
}

describe('describeToolCall', () => {
  test('mail searches show the query when there is one', () => {
    for (const name of ['search_threads', 'corpus_search', 'nl_search']) {
      expect(describeToolCall(name, { query: '  refund   from bank ' }, null)).toBe(
        'Searched your mail for “refund from bank”.',
      );
      expect(describeToolCall(name, {}, null)).toBe('Searched your mail.');
    }
    expect(describeToolCall('search_threads', { query: 42 }, null)).toBe('Searched your mail.');
    expect(describeToolCall('search_threads', { query: 'q'.repeat(200) }, null)).toBe(
      `Searched your mail for “${'q'.repeat(80)}”.`,
    );
  });

  test('reads, drafts, and calendar calls', () => {
    expect(describeToolCall('get_thread', {}, {})).toBe('Read a mail thread.');
    expect(describeToolCall('read_thread', {}, {})).toBe('Read a mail thread.');
    expect(describeToolCall('save_draft', {}, { draft: { subject: 'Dispute' } })).toBe(
      'Saved a draft: “Dispute”.',
    );
    expect(describeToolCall('save_draft', { subject: 'From args' }, {})).toBe('Saved a draft: “From args”.');
    expect(describeToolCall('save_draft', {}, {})).toBe('Saved a draft.');
    expect(describeToolCall('update_draft', {}, {})).toBe('Changed the draft.');
    expect(describeToolCall('calendar_create_event', { title: 'Focus' }, {})).toBe(
      'Added a hold to your calendar: “Focus”.',
    );
    expect(describeToolCall('calendar_create_event', {}, {})).toBe('Added a hold to your calendar.');
    for (const name of [
      'calendar_list_events',
      'calendar_search_events',
      'calendar_free_busy',
      'calendar_suggest_times',
    ])
      expect(describeToolCall(name, {}, {})).toBe('Checked your calendar.');
  });

  test('tasks, documents, the web, files, and memory', () => {
    expect(describeToolCall('tasks_create_card', { title: 'Call the bank' }, {})).toBe(
      'Added a task: “Call the bank”.',
    );
    expect(describeToolCall('tasks_create_card', {}, {})).toBe('Added a task.');
    expect(describeToolCall('document_create', {}, { title: 'Comparison' })).toBe('Wrote “Comparison”.');
    expect(describeToolCall('word_document_create', { title: 'Letter' }, {})).toBe('Wrote “Letter”.');
    expect(describeToolCall('document_create', {}, null)).toBe('Wrote “a document”.');
    // A conflict or a review edit changed nothing, so the log does not say that it did.
    expect(describeToolCall('document_edit', {}, { ok: true, status: 'applied' })).toBe(
      'Changed the document.',
    );
    expect(describeToolCall('word_document_edit', {}, { ok: true })).toBe('Changed the document.');
    expect(describeToolCall('document_edit', {}, { ok: true, status: 'proposed' })).toBe(
      'Proposed a change to the document.',
    );
    expect(describeToolCall('document_edit', {}, { ok: false, status: 'conflict' })).toBe(
      'Could not change the document. The file changed first.',
    );
    expect(describeToolCall('document_export', {}, { ok: false, status: 'blanks' })).toBe(
      'Could not make the file. The file has empty blanks.',
    );
    expect(describeToolCall('document_create', {}, { ok: false })).toBe('Could not write the document.');
    expect(describeToolCall('content_search', {}, { ok: false })).toBeNull();
    for (const name of ['document_edit', 'document_apply_instruction', 'word_document_edit'])
      expect(describeToolCall(name, {}, {})).toBe('Changed the document.');
    expect(describeToolCall('document_publish_google', {}, {})).toBe('Saved the document to Google Drive.');
    expect(describeToolCall('browserbase_search', { query: 'dispute form' }, {})).toBe(
      'Searched the web for “dispute form”.',
    );
    expect(describeToolCall('browserbase_search', {}, {})).toBe('Searched the web.');
    expect(describeToolCall('browserbase_fetch', { url: 'https://www.bank.example/help' }, {})).toBe(
      'Read bank.example.',
    );
    expect(describeToolCall('browserbase_fetch', { url: 'not a url' }, {})).toBe('Read not a url.');
    expect(describeToolCall('browserbase_fetch', {}, {})).toBe('Read a web page.');
    expect(describeToolCall('cloud_file_search', {}, {})).toBe('Searched your files.');
    expect(describeToolCall('remember', {}, {})).toBe('Saved a note for later.');
  });

  test('a quiet read has no line', () => {
    expect(describeToolCall('list_accounts', {}, {})).toBeNull();
    expect(describeToolCall('recall', { query: 'x' }, {})).toBeNull();
  });
});

describe('artifactFromToolResult', () => {
  test('no result and a failed result make nothing', () => {
    expect(artifactFromToolResult('save_draft', {}, null)).toBeNull();
    expect(artifactFromToolResult('save_draft', {}, { ok: false, draft: { id: 'd' } })).toBeNull();
  });

  test('a saved draft', () => {
    expect(
      artifactFromToolResult(
        'save_draft',
        {},
        { ok: true, draft: { id: 'draft-1', subject: 'Dispute', account: 'acct-1' } },
      ),
    ).toEqual({ kind: 'draft', id: 'draft-1', title: 'Dispute', accountId: 'acct-1' });
    expect(
      artifactFromToolResult('save_draft', {}, { draft: { _id: 'draft-2', accountId: 'acct-2' } }),
    ).toEqual({
      kind: 'draft',
      id: 'draft-2',
      title: 'Draft',
      accountId: 'acct-2',
    });
    expect(
      artifactFromToolResult('save_draft', { subject: 'Args', account: 'acct-3' }, { ok: true }),
    ).toEqual({
      kind: 'draft',
      title: 'Args',
      accountId: 'acct-3',
    });
    expect(artifactFromToolResult('save_draft', {}, { ok: true })).toEqual({ kind: 'draft', title: 'Draft' });
  });

  test('a document', () => {
    for (const name of ['document_create', 'word_document_create']) {
      expect(
        artifactFromToolResult(
          name,
          {},
          { documentId: 'doc-1', title: 'Plan', openPath: '/documents/doc-1' },
        ),
      ).toEqual({ kind: 'document', id: 'doc-1', title: 'Plan', url: '/documents/doc-1' });
      expect(artifactFromToolResult(name, { title: 'From args' }, { documentId: 7 })).toEqual({
        kind: 'document',
        id: '7',
        title: 'From args',
      });
      expect(artifactFromToolResult(name, {}, { documentId: 'doc-2' })?.title).toBe('Document');
      expect(artifactFromToolResult(name, {}, { ok: true })).toBeNull();
    }
  });

  test('a calendar hold', () => {
    expect(
      artifactFromToolResult(
        'calendar_create_event',
        { title: 'Focus', account: 'acct-1' },
        { eventId: 'evt-1', htmlLink: 'https://calendar.example/evt-1' },
      ),
    ).toEqual({
      kind: 'event',
      id: 'evt-1',
      title: 'Focus',
      url: 'https://calendar.example/evt-1',
      accountId: 'acct-1',
    });
    expect(artifactFromToolResult('calendar_create_event', {}, { eventId: 'evt-2' })).toEqual({
      kind: 'event',
      id: 'evt-2',
      title: 'Calendar hold',
    });
    expect(artifactFromToolResult('calendar_create_event', {}, { ok: true })).toBeNull();
  });

  test('a task card', () => {
    expect(artifactFromToolResult('tasks_create_card', { title: 'Call' }, { cardId: 'card-1' })).toEqual({
      kind: 'card',
      id: 'card-1',
      title: 'Call',
    });
    expect(artifactFromToolResult('tasks_create_card', {}, { cardId: 'card-2' })?.title).toBe('Task');
    expect(artifactFromToolResult('tasks_create_card', {}, { ok: true })).toBeNull();
  });

  test('other tools make nothing', () => {
    expect(artifactFromToolResult('recall', {}, { ok: true, documentId: 'x' })).toBeNull();
  });
});

describe('handoffInputSchema', () => {
  test('accepts a full handoff and refuses a long label', () => {
    const valid = {
      outcome: 'ready_for_you',
      summary: 'I wrote the letter.',
      next: { kind: 'review_draft', label: 'Read and send', detail: 'Read the draft and send it.' },
    };
    expect(handoffInputSchema.safeParse(valid).success).toBe(true);
    expect(
      handoffInputSchema.safeParse({ ...valid, next: { ...valid.next, label: 'L'.repeat(49) } }).success,
    ).toBe(false);
    expect(handoffInputSchema.safeParse({ ...valid, outcome: 'stopped' }).success).toBe(false);
  });
});

describe('buildRunnerTools', () => {
  test('keeps only runner registry tools that can execute, plus the run tools', () => {
    const lifted: Record<string, any> = {
      save_draft: baseTool({ ok: true }),
      list_drafts: baseTool({ ok: true }),
      send_message: baseTool({ ok: true }),
      delete_draft: baseTool({ ok: true }),
      list_accounts: { description: 'no execute' },
    };
    const { host } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    expect(Object.keys(tools).sort()).toEqual(['list_drafts', 'save_draft', 'step_handoff', 'step_note']);
    expect(tools.save_draft.description).toBe('base description');
    expect(tools.save_draft.inputSchema).toBe(lifted.save_draft.inputSchema);
    expect(RUNNER_REGISTRY_TOOLS).not.toContain('send_message' as any);
  });

  test('a normal call runs the base tool, logs a line, and records the artifact', async () => {
    const result = { ok: true, draft: { id: 'draft-1', subject: 'Dispute', account: 'acct-1' } };
    const lifted = { save_draft: baseTool(result), list_drafts: baseTool({ ok: true, drafts: [] }) };
    const { host, logs, artifacts } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    const options = { toolCallId: 'call-1' };
    expect(await tools.save_draft.execute({ subject: 'Dispute' }, options)).toBe(result);
    expect(lifted.save_draft.execute).toHaveBeenCalledWith({ subject: 'Dispute' }, options);
    expect(logs).toEqual(['Saved a draft: “Dispute”.']);
    expect(artifacts).toEqual([{ kind: 'draft', id: 'draft-1', title: 'Dispute', accountId: 'acct-1' }]);

    await tools.list_drafts.execute({});
    expect(logs).toHaveLength(1);
    expect(artifacts).toHaveLength(1);
  });

  test('a tool that throws logs a plain failure, then the error goes on to the model', async () => {
    const lifted: Record<string, any> = {
      word_document_edit: {
        description: 'base',
        inputSchema: {},
        execute: async () => {
          throw new Error('secret detail from the server');
        },
      },
    };
    const { host, logs } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    await expect(tools.word_document_edit.execute({})).rejects.toThrow('secret detail from the server');
    expect(logs).toEqual(['Could not change the document.']);
  });

  test('a conflict from document_edit does not log a change and records no artifact', async () => {
    const lifted = { document_edit: baseTool({ ok: false, status: 'conflict', documentId: 'd1' }) };
    const { host, logs, artifacts } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    await tools.document_edit.execute({});
    expect(logs).toEqual(['Could not change the document. The file changed first.']);
    expect(artifacts).toEqual([]);
  });

  test('a calendar invite with attendees is queued for approval and never runs', async () => {
    const lifted = { calendar_create_event: baseTool({ ok: true, eventId: 'evt-1' }) };
    const { host, logs, artifacts, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    const args = { title: 'Team lunch', attendees: [{ email: 'sam@example.com' }] };
    const result = await tools.calendar_create_event.execute(args);
    expect(lifted.calendar_create_event.execute).not.toHaveBeenCalled();
    expect(approvals).toEqual([
      {
        kind: 'calendar_invite',
        title: 'Send the invite: Team lunch',
        recipients: 'To sam@example.com.',
        toolName: 'calendar_create_event',
        toolArgs: args,
      },
    ]);
    expect(artifacts).toEqual([{ kind: 'approval', id: 'approval-1', title: 'Send the invite: Team lunch' }]);
    expect(logs).toEqual(['Prepared the invite for your approval.']);
    expect(result).toMatchObject({ ok: true, status: 'queued_for_approval', approvalId: 'approval-1' });
    expect(result.message).toContain('next.kind approve');
  });

  test('a calendar invite with attendees as JSON text is queued too', async () => {
    const lifted = { calendar_create_event: baseTool({ ok: true, eventId: 'evt-1' }) };
    const { host, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    const args = { title: 'Team lunch', attendees: JSON.stringify([{ email: 'sam@example.com' }]) };
    const result = await tools.calendar_create_event.execute(args);
    expect(lifted.calendar_create_event.execute).not.toHaveBeenCalled();
    expect(approvals).toHaveLength(1);
    expect(result).toMatchObject({ status: 'queued_for_approval' });
  });

  test('the queued row names people from the repaired args: a list can arrive as JSON text', async () => {
    const lifted = { calendar_create_event: baseTool({ ok: true, eventId: 'evt-1' }) };
    const { host, approvals } = makeHost({ timezone: 'America/Chicago' });
    const tools = buildRunnerTools(lifted, host);
    await tools.calendar_create_event.execute({
      account: 'a',
      title: 'Team lunch',
      startIso: '2031-01-02T18:00:00Z',
      endIso: '2031-01-02T19:00:00Z',
      attendees: JSON.stringify([
        { email: 'sam@example.com', name: 'Sam Lee' },
        { email: 'kai@example.com' },
      ]),
    });
    expect(approvals[0].recipients).toBe(
      'To Sam Lee <sam@example.com>, kai@example.com. Starts Jan 2, 2031, 12:00 PM.',
    );
    // The stored call keeps what the model sent; invokeTool repairs it when it runs.
    expect(typeof approvals[0].toolArgs.attendees).toBe('string');
  });

  test('a queued answer to an invite reads the event, so the row names it and the organizer', async () => {
    const lifted = {
      calendar_rsvp_event: baseTool({ ok: true }),
      calendar_event_detail: baseTool({
        event: { title: 'Team lunch', organizer: { name: 'Dana Reyes', email: 'dana@example.com' } },
      }),
    };
    const { host, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    const args = { account: 'a', calendarId: 'c', eventId: 'e', status: 'yes' };
    await tools.calendar_rsvp_event.execute(args);
    expect(lifted.calendar_event_detail.execute).toHaveBeenCalledTimes(1);
    expect(lifted.calendar_event_detail.execute.mock.calls[0][0]).toEqual({
      account: 'a',
      calendarId: 'c',
      eventId: 'e',
    });
    expect(approvals[0].recipients).toBe(
      'Your answer: Yes to “Team lunch”. Dana Reyes <dana@example.com> gets it by email.',
    );
  });

  test('when the event read fails, the answer still queues with honest words', async () => {
    const lifted = {
      calendar_rsvp_event: baseTool({ ok: true }),
      calendar_event_detail: {
        ...baseTool(null),
        execute: mock(async () => {
          throw new Error('Calendar event not found in the local corpus.');
        }),
      },
    };
    const { host, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    await tools.calendar_rsvp_event.execute({ account: 'a', calendarId: 'c', eventId: 'e', status: 'no' });
    expect(approvals[0].recipients).toBe('Your answer: No. The organizer gets it by email.');
  });

  test('attendees as other text go to the tool for its field errors, with no approval', async () => {
    const lifted = { calendar_create_event: baseTool({ ok: false, error: 'attendees: expected a list' }) };
    const { host, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    await tools.calendar_create_event.execute({ title: 'Team lunch', attendees: 'Sam' });
    expect(lifted.calendar_create_event.execute).toHaveBeenCalledTimes(1);
    expect(approvals).toHaveLength(0);
  });

  test('with the real lifted gate, only a call that can run asks', async () => {
    const handler = spyOn(TOOLS.calendar_create_event, 'handler').mockResolvedValue({ ok: true } as any);
    const { host, approvals } = makeHost();
    const tools = buildRunnerTools(liftToolsForAgent('batch', 'UTC'), host);
    const event = {
      account: 'a',
      title: 'Team lunch',
      startIso: '2031-01-02T10:00',
      endIso: '2031-01-02T11:00',
    };
    try {
      // A row with no address and a list as JSON text.
      await expect(
        tools.calendar_create_event.execute({ ...event, attendees: [{ name: 'Sam' }] }, {}),
      ).rejects.toThrow();
      expect(approvals).toHaveLength(0);
      const result = await tools.calendar_create_event.execute(
        { ...event, attendees: JSON.stringify([{ email: 'sam@example.com' }]) },
        {},
      );
      expect(result).toMatchObject({ status: 'queued_for_approval' });
      expect(approvals).toHaveLength(1);
      expect(handler).not.toHaveBeenCalled();
    } finally {
      handler.mockRestore();
    }
  });

  test('the invite title falls back to the summary, then to "event"', async () => {
    const { host, approvals } = makeHost();
    const tools = buildRunnerTools({ calendar_create_event: baseTool({ ok: true }) }, host);
    await tools.calendar_create_event.execute({ summary: 'Sync', attendees: [{ name: 'Sam' }] });
    await tools.calendar_create_event.execute({ attendees: [{ email: 'a@example.com' }] });
    expect(approvals.map((entry) => entry.title)).toEqual([
      'Send the invite: Sync',
      'Send the invite: event',
    ]);
  });

  test('a calendar hold without attendees runs the base tool', async () => {
    const lifted = { calendar_create_event: baseTool({ ok: true, eventId: 'evt-1' }) };
    const { host, logs, artifacts, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    await tools.calendar_create_event.execute({ title: 'Focus' });
    await tools.calendar_create_event.execute({ title: 'Focus 2', attendees: [{}] });
    expect(lifted.calendar_create_event.execute).toHaveBeenCalledTimes(2);
    expect(approvals).toEqual([]);
    expect(logs[0]).toBe('Added a hold to your calendar: “Focus”.');
    expect(artifacts[0]).toEqual({ kind: 'event', id: 'evt-1', title: 'Focus' });
  });

  test('an RSVP is always queued', async () => {
    const lifted = { calendar_rsvp_event: baseTool({ ok: true }) };
    const { host, logs, approvals } = makeHost();
    const tools = buildRunnerTools(lifted, host);
    await tools.calendar_rsvp_event.execute({ status: 'yes' });
    await tools.calendar_rsvp_event.execute({ response: 'maybe' });
    await tools.calendar_rsvp_event.execute({});
    expect(lifted.calendar_rsvp_event.execute).not.toHaveBeenCalled();
    expect(approvals.map((entry) => [entry.kind, entry.title])).toEqual([
      ['calendar_rsvp', 'Answer the invite: yes'],
      ['calendar_rsvp', 'Answer the invite: maybe'],
      ['calendar_rsvp', 'Answer the invite: reply'],
    ]);
    expect(logs).toEqual([
      'Prepared your answer to the invite.',
      'Prepared your answer to the invite.',
      'Prepared your answer to the invite.',
    ]);
  });

  test('step_note adds a log line', async () => {
    const { host, logs } = makeHost();
    const tools = buildRunnerTools({}, host);
    expect(await tools.step_note.execute({ line: 'Found the dispute form.' })).toEqual({ ok: true });
    expect(logs).toEqual(['Found the dispute form.']);
  });

  test('step_handoff checks its input, finishes once, and refuses a second call', async () => {
    const { host, finish } = makeHost();
    const tools = buildRunnerTools({}, host);
    const missingNext = await tools.step_handoff.execute({ outcome: 'ready_for_you', summary: 'Wrote it.' });
    expect(missingNext).toEqual({
      ok: false,
      message: 'next is required unless the outcome is done. Call step_handoff again.',
    });
    const missingQuestion = await tools.step_handoff.execute({
      outcome: 'needs_answer',
      summary: 'I need a fact.',
      next: { kind: 'answer', label: 'Answer', detail: 'Pick one.' },
    });
    expect(missingQuestion).toEqual({
      ok: false,
      message: 'question.form (or question.prompt) is required for needs_answer. Call step_handoff again.',
    });
    expect(finish).not.toHaveBeenCalled();

    const done = { outcome: 'done', summary: 'Filed it.', evidence: 'Case 42.' };
    expect(await tools.step_handoff.execute(done)).toEqual({ ok: true });
    expect(finish).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(done);
    expect(await tools.step_handoff.execute(done)).toEqual({ ok: false, message: 'The run already ended.' });
    expect(finish).toHaveBeenCalledTimes(1);
  });

  test('step_handoff accepts needs_answer with a question', async () => {
    const { host, finish } = makeHost();
    const tools = buildRunnerTools({}, host);
    const input = {
      outcome: 'needs_answer',
      summary: 'I need the date.',
      next: { kind: 'answer', label: 'Pick a date', detail: 'Pick one.' },
      question: { prompt: 'Which date?', options: [{ id: 'a', label: 'Monday' }] },
    };
    expect(await tools.step_handoff.execute(input)).toEqual({ ok: true });
    expect(finish).toHaveBeenCalledWith(input);
  });

  test('browser tools are absent when the browser is not available', () => {
    const { host } = makeHost({ browserAvailable: false });
    const tools = buildRunnerTools({}, host);
    expect(Object.keys(tools).some((name) => name.startsWith('browser_'))).toBe(false);
  });

  test('browser tools are present when the browser is available', () => {
    const { host } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    expect(
      Object.keys(tools)
        .filter((name) => name.startsWith('browser_'))
        .sort(),
    ).toEqual([
      'browser_back',
      'browser_click',
      'browser_download',
      'browser_open',
      'browser_press',
      'browser_select',
      'browser_snapshot',
      'browser_type',
      'browser_wait',
    ]);
  });

  test('browser_open returns the page view, sets the status, and logs the host', async () => {
    const { host, statuses, logs } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    const result = await tools.browser_open.execute({ url: 'https://www.bank.example/dispute' });
    expect(result).toEqual({
      ok: true,
      url: 'https://www.bank.example/dispute',
      title: 'Dispute',
      snapshot: SNAPSHOT.replace(' [cursor=pointer]', ''),
    });
    expect(statuses).toEqual(['Opening bank.example']);
    expect(logs).toEqual(['Opened bank.example.']);
  });

  test('browser_open with a refused URL fails and logs nothing', async () => {
    const { host, logs } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    expect(await tools.browser_open.execute({ url: 'file:///etc/passwd' })).toEqual({
      ok: false,
      message: 'Only public http and https pages can be opened.',
    });
    expect(logs).toEqual([]);
  });

  test('browser_open logs the requested URL when the page has none', async () => {
    const page = { ...fakePage(), url: () => '' };
    const { host, logs } = makeHost({ browserAvailable: true }, page);
    const tools = buildRunnerTools({}, host);
    await tools.browser_open.execute({ url: 'https://county.example/form' });
    expect(logs).toEqual(['Opened county.example.']);
  });

  test('browser_click returns the page and uses why as the status', async () => {
    const { host, statuses } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    await tools.browser_snapshot.execute({});
    expect((await tools.browser_click.execute({ ref: 'e4', why: 'Opening the dispute form' })).ok).toBe(true);
    expect((await tools.browser_click.execute({ ref: 'e4' })).ok).toBe(true);
    expect(statuses).toEqual(['Reading the page', 'Opening the dispute form', 'Working on the page']);
  });

  test('a page rule becomes a needs_user result', async () => {
    const { host } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    await tools.browser_snapshot.execute({});
    const click = await tools.browser_click.execute({ ref: 'e5' });
    expect(click).toMatchObject({ ok: false, status: 'needs_user', reason: 'final_action' });
    expect(click.message).toContain('"Submit dispute" commits the user.');
    const type = await tools.browser_type.execute({ ref: 'e2', text: 'hunter2' });
    expect(type).toMatchObject({ ok: false, status: 'needs_user', reason: 'secret' });
    const submit = await tools.browser_type.execute({ ref: 'e1', text: 'me@example.com', submit: true });
    expect(submit).toMatchObject({ ok: false, status: 'needs_user', reason: 'submit' });
  });

  test('other page errors become a short failure message', async () => {
    const { host } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    const unknownRef = await tools.browser_click.execute({ ref: 'e4' });
    expect(unknownRef).toEqual({
      ok: false,
      message: 'Ref e4 is not in the latest snapshot. Call browser_snapshot first.',
    });
    expect(await tools.browser_press.execute({ key: 'Enter' })).toMatchObject({ ok: false });
  });

  test('a failed browser start never sets a status', async () => {
    const statuses: string[] = [];
    const { host } = makeHost({
      browserAvailable: true,
      browser: async () => {
        throw new Error(`Browserbase is down ${'x'.repeat(400)}`);
      },
      browserStatus: async (detail) => {
        statuses.push(detail);
      },
    });
    const tools = buildRunnerTools({}, host);
    const result = await tools.browser_back.execute({});
    expect(result.ok).toBe(false);
    expect(result.message).toHaveLength(300);
    expect(statuses).toEqual([]);
  });

  test('a thrown value that is not an Error gets the fixed message', async () => {
    const { host } = makeHost({
      browserAvailable: true,
      browser: async () => {
        throw 'boom';
      },
    });
    const tools = buildRunnerTools({}, host);
    expect(await tools.browser_wait.execute({ seconds: 2 })).toEqual({
      ok: false,
      message: 'The page action failed.',
    });
  });

  test('type, select, press, back, and wait run on the page with their statuses', async () => {
    const { host, statuses } = makeHost({ browserAvailable: true });
    const tools = buildRunnerTools({}, host);
    await tools.browser_snapshot.execute({ find: 'email' });
    expect((await tools.browser_type.execute({ ref: 'e1', text: 'me@example.com' })).ok).toBe(true);
    expect((await tools.browser_select.execute({ ref: 'e3', values: ['Double charge'] })).ok).toBe(true);
    expect((await tools.browser_press.execute({ key: 'Tab' })).ok).toBe(true);
    expect((await tools.browser_back.execute({})).ok).toBe(true);
    expect((await tools.browser_wait.execute({ seconds: 2 })).ok).toBe(true);
    expect(statuses).toEqual([
      'Reading the page',
      'Filling in the form',
      'Choosing an option',
      'Working on the page',
      'Going back',
      'Waiting for the page',
    ]);
  });

  test('browser_snapshot passes find and marks a cut snapshot', async () => {
    const long = Array.from({ length: 1_000 }, (_, index) => `- link "Item ${index}" [ref=e${index}]`).join(
      '\n',
    );
    const { host } = makeHost({ browserAvailable: true }, fakePage(long));
    const tools = buildRunnerTools({}, host);
    const full = await tools.browser_snapshot.execute({});
    expect(full.truncated).toBe(true);
    const found = await tools.browser_snapshot.execute({ find: '999' });
    expect(found.truncated).toBeUndefined();
    expect(found.snapshot).toContain('[ref=e999]');
  });
});

// ---------------------------------------------------------------------------
// Goal runs (docs/albatross-goal-runs.md).
// ---------------------------------------------------------------------------

const GOAL_ONLY = [
  'presentation_plan',
  'web_research',
  'web_file_save',
  'mail_attachment_save',
  'pdf_form_fields',
  'pdf_form_fill',
];

function goalHost(overrides: Partial<RunnerToolHost> = {}) {
  const sources: RunSource[] = [];
  const touched: RunArtifact[] = [];
  const checklists: Array<Array<{ text: string; state: string }>> = [];
  const updates: any[] = [];
  const made = makeHost({
    goal: true,
    sources: (found) => {
      sources.push(...found);
    },
    touch: async (artifact) => {
      touched.push(artifact);
    },
    checklist: async (items) => {
      checklists.push(items);
      return items.map((item, index) => ({ id: `c${index + 1}`, text: item.text, state: item.state as any }));
    },
    updateGoal: async (update) => {
      updates.push(update);
      return { ok: true };
    },
    ...overrides,
  });
  return { ...made, sources, touched, checklists, updates };
}

describe('goal run tools', () => {
  test('the registry list names the goal tools, and only goal runs get them', () => {
    for (const name of GOAL_ONLY) {
      expect(RUNNER_REGISTRY_TOOLS).toContain(name as any);
      expect(GOAL_RUN_ONLY_TOOLS.has(name)).toBe(true);
    }
    const lifted = Object.fromEntries(
      ['save_draft', 'presentation_plan', 'document_review_slides'].map((name) => [
        name,
        baseTool({ ok: true }),
      ]),
    );
    const step = buildRunnerTools(lifted, makeHost().host);
    expect(Object.keys(step).sort()).toEqual([
      'document_review_slides',
      'save_draft',
      'step_handoff',
      'step_note',
    ]);
    // A goal tool that the registry does not have yet is skipped without an error.
    const goal = buildRunnerTools(lifted, goalHost().host);
    expect(Object.keys(goal).sort()).toEqual([
      'checklist_set',
      'document_review_slides',
      'goal_update',
      'presentation_plan',
      'save_draft',
      'step_handoff',
    ]);
  });

  test('a goal handoff takes items and unsure; a step handoff does not offer them', () => {
    const valid = {
      outcome: 'ready_for_you',
      summary: 'I made the invoice and the draft.',
      next: { kind: 'review_draft', label: 'Read and send', detail: 'Read the draft.' },
      items: [
        { kind: 'draft', id: 'd1', title: 'July invoice', state: 'check' },
        { kind: 'document', id: 'w1', title: 'Invoice 7', state: 'blanks', blanks: ['hourly rate'] },
      ],
      unsure: ['I used 78 hours from the Jira worklog.'],
    };
    expect(handoffInputSchema.safeParse(valid).success).toBe(true);
    expect(goalHandoffInputSchema.safeParse(valid).success).toBe(true);
    expect(goalHandoffInputSchema.safeParse({ ...valid, unsure: ['a', 'b', 'c', 'd', 'e'] }).success).toBe(
      false,
    );
    expect(
      goalHandoffInputSchema.safeParse({ ...valid, items: [{ ...valid.items[0], kind: 'card' }] }).success,
    ).toBe(false);
    expect(Object.keys(stepHandoffInputSchema.shape)).not.toContain('items');
    expect(Object.keys(stepHandoffInputSchema.shape)).not.toContain('unsure');
    expect(goalHandoffInputSchema.shape.outcome.description).toContain('outcome of the goal');
    // Model-facing schemas never carry a pattern.
    expect(JSON.stringify(z.toJSONSchema(goalHandoffInputSchema))).not.toContain('"pattern"');
  });

  test('log lines for the goal tools', () => {
    expect(describeToolCall('goal_update', { outcome: 'The client has the invoice' }, {})).toBe(
      'Changed the goal: “The client has the invoice”.',
    );
    expect(describeToolCall('goal_update', { proofs: ['x'] }, {})).toBe('Changed what proves the goal.');
    const outcome =
      'A kickoff note for the Bramble Press review is drafted in an email to Dana Reyes for the user to read and send, with the scope, the people, and the first milestones in it, and the dates from the thread.';
    const line = describeToolCall('goal_update', { outcome }, {}) as string;
    expect(line.length).toBeLessThanOrEqual(200);
    expect(line).toEndWith(' in…”.');
    expect(describeToolCall('goal_update', { outcome: 'x'.repeat(400) }, {})).toEndWith('x…”.');
    expect(describeToolCall('presentation_plan', {}, {})).toBe('Planned the presentation.');
    expect(describeToolCall('document_review_slides', {}, {})).toBe('Checked the slides.');
    expect(describeToolCall('web_research', { question: 'W-9 rules' }, {})).toBe('Researched “W-9 rules”.');
    expect(describeToolCall('web_research', {}, {})).toBe('Researched on the web.');
    expect(
      describeToolCall(
        'web_file_save',
        { url: 'https://www.irs.gov/pub/irs-pdf/fw9.pdf' },
        { title: 'fw9.pdf', sourceUrl: 'https://www.irs.gov/pub/irs-pdf/fw9.pdf' },
      ),
    ).toBe('Saved “fw9.pdf” from irs.gov.');
    expect(describeToolCall('web_file_save', {}, {})).toBe('Saved a file.');
    expect(describeToolCall('mail_attachment_save', {}, { title: 'Direct deposit.pdf' })).toBe(
      'Saved “Direct deposit.pdf” from mail.',
    );
    expect(describeToolCall('mail_attachment_save', {}, {})).toBe('Saved an attachment from mail.');
    expect(describeToolCall('pdf_form_fields', {}, {})).toBe('Read the fields of the form.');
    expect(describeToolCall('pdf_form_fill', {}, { title: 'W-9 filled' })).toBe('Filled in “W-9 filled”.');
    expect(describeToolCall('pdf_form_fill', {}, {})).toBe('Filled in the form.');
    expect(describeToolCall('document_export', {}, { fileId: 'f1', title: 'Invoice 7.pdf' })).toBe(
      'Made a PDF: “Invoice 7.pdf”.',
    );
    expect(describeToolCall('document_export', {}, { downloadPath: '/x' })).toBeNull();
  });

  test('a deck is a deck in a goal run and a document in a step run; saved files are files', () => {
    const deck = {
      ok: true,
      documentId: 'deck-1',
      title: 'Plan',
      kind: 'deck',
      openPath: '/?document=deck-1',
    };
    expect(artifactFromToolResult('document_create', { kind: 'deck' }, deck, { goal: true })?.kind).toBe(
      'deck',
    );
    expect(artifactFromToolResult('document_create', { kind: 'deck' }, deck)?.kind).toBe('document');
    expect(
      artifactFromToolResult('document_create', { kind: 'doc' }, { ...deck, kind: 'doc' }, { goal: true })
        ?.kind,
    ).toBe('document');
    const saved = { ok: true, fileId: 'file-1', title: 'fw9.pdf', openPath: '/?view=files&file=file-1' };
    for (const name of ['web_file_save', 'mail_attachment_save', 'pdf_form_fill', 'document_export'])
      expect(artifactFromToolResult(name, {}, saved)).toEqual({
        kind: 'file',
        id: 'file-1',
        title: 'fw9.pdf',
        url: '/?view=files&file=file-1',
      });
    expect(artifactFromToolResult('document_export', {}, { ok: true, downloadPath: '/x' })).toBeNull();
    expect(artifactFromToolResult('web_file_save', {}, { ok: true, fileId: 'f2' })?.title).toBe('File');
  });

  test('edits name the thing they changed', () => {
    expect(
      touchedArtifact('update_draft', { id: 'd1', patch: { subject: 'July invoice' } }, { ok: true }),
    ).toEqual({ kind: 'draft', id: 'd1', title: 'July invoice' });
    expect(touchedArtifact('update_draft', { id: 'd1', patch: {} }, { ok: true })?.title).toBe('Draft');
    expect(touchedArtifact('update_draft', {}, { ok: true })).toBeNull();
    expect(
      touchedArtifact(
        'word_document_edit',
        { documentId: 'w1' },
        { ok: true, documentId: 'w1', title: 'Invoice 7', openPath: '/?view=files&office=w1' },
      ),
    ).toEqual({ kind: 'document', id: 'w1', title: 'Invoice 7', url: '/?view=files&office=w1' });
    expect(
      touchedArtifact(
        'document_edit',
        {},
        { ok: true, status: 'applied', documentId: 'deck-1', kind: 'deck' },
      ),
    ).toEqual({ kind: 'deck', id: 'deck-1', title: 'Presentation' });
    expect(
      touchedArtifact('document_edit', {}, { ok: false, status: 'conflict', documentId: 'x' }),
    ).toBeNull();
    expect(
      touchedArtifact('document_edit', {}, { ok: true, status: 'proposed', documentId: 'x' }),
    ).toBeNull();
    expect(touchedArtifact('document_review_slides', { documentId: 'deck-2' }, { ok: true })?.kind).toBe(
      'deck',
    );
    expect(touchedArtifact('document_edit', {}, { ok: true })).toBeNull();
    expect(touchedArtifact('save_draft', {}, { ok: true })).toBeNull();
    expect(touchedArtifact('update_draft', { id: 'd1' }, null)).toBeNull();
  });

  test('a goal call reports its sources and the thing an edit changed', async () => {
    const lifted = {
      read_thread: baseTool({ account: 'acct-1', threadId: 't1', subject: 'July hours', messages: [] }),
      update_draft: baseTool({ ok: true }),
      save_draft: baseTool({ ok: true, draft: { id: 'd2', subject: 'New' } }),
    };
    const state = goalHost();
    const tools = buildRunnerTools(lifted, state.host);
    await tools.read_thread.execute({ account: 'acct-1', threadId: 't1' });
    await tools.update_draft.execute({ id: 'd1', patch: { subject: 'July invoice' } });
    await tools.save_draft.execute({ subject: 'New' });
    expect(state.sources).toEqual([{ kind: 'mail', title: 'July hours', id: 't1', accountId: 'acct-1' }]);
    expect(state.touched).toEqual([{ kind: 'draft', id: 'd1', title: 'July invoice' }]);
    // A made thing is an artifact, not a touch.
    expect(state.artifacts).toEqual([{ kind: 'draft', id: 'd2', title: 'New' }]);

    // A step run reports neither.
    const step = makeHost({ sources: state.host.sources, touch: state.host.touch });
    const stepTools = buildRunnerTools(lifted, step.host);
    await stepTools.update_draft.execute({ id: 'd9', patch: {} });
    expect(state.touched).toHaveLength(1);
  });

  test('checklist_set stores the full list; goal_update checks its input and logs', async () => {
    const state = goalHost();
    const tools = buildRunnerTools({}, state.host);
    expect(
      await tools.checklist_set.execute({
        items: [
          { text: 'Find the July hours', state: 'doing' },
          { text: 'Sign the W-9', state: 'yours' },
        ],
      }),
    ).toEqual({ ok: true, items: 2 });
    expect(state.checklists).toHaveLength(1);
    expect(await tools.goal_update.execute({})).toEqual({
      ok: false,
      message: 'Send outcome, proofs, or both.',
    });
    expect(await tools.goal_update.execute({ outcome: 'The client has the invoice' })).toEqual({ ok: true });
    expect(state.updates).toEqual([{ outcome: 'The client has the invoice' }]);
    expect(state.logs).toEqual(['Changed the goal: “The client has the invoice”.']);

    const refused = goalHost({
      updateGoal: async () => ({ ok: false, message: 'This Albatross is closed.' }),
    });
    const refusedTools = buildRunnerTools({}, refused.host);
    expect((await refusedTools.goal_update.execute({ proofs: ['A reply came'] })).ok).toBe(false);
    expect(refused.logs).toEqual([]);

    const bare = makeHost({ goal: true });
    const bareTools = buildRunnerTools({}, bare.host);
    expect(await bareTools.checklist_set.execute({ items: [{ text: 'x', state: 'todo' }] })).toEqual({
      ok: true,
      items: 0,
    });
    expect((await bareTools.goal_update.execute({ outcome: 'x' })).ok).toBe(false);
  });
});
