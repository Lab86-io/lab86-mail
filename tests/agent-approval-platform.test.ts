import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider';
import type { ModelMessage } from 'ai';
import { MockLanguageModelV3 } from 'ai/test';
import { POST } from '../app/api/agent/route';
import {
  APPROVAL_GATED_TOOLS,
  approvalRecipientLine,
  approvalSummary,
  createApprovalAutoContinueGuard,
  respondedApprovalIds,
  toolNeedsApproval,
} from '../lib/ai/approval';
import * as gateway from '../lib/ai/gateway';
import { AGENT_TOOL_NAMES, forwardAgentStream, liftToolsForAgent, runAgent } from '../lib/ai/loop';
import { sanitizeToolPairs } from '../lib/ai/message-sanitize';
import { buildSystemPrompt, isWebOnlyTool, normalizeClientPlatform } from '../lib/ai/system-prompt';
import * as narrative from '../lib/narrative/service';
import * as memories from '../lib/store/memories';
import { TOOLS } from '../lib/tools';

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0).reverse()) restore();
});

function model(...turns: LanguageModelV3StreamPart[][]) {
  let index = 0;
  return new MockLanguageModelV3({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          for (const part of turns[index++] ?? []) controller.enqueue(part);
          controller.close();
        },
      }),
    }),
  });
}

function finish(reason: 'stop' | 'tool-calls' = 'stop'): LanguageModelV3StreamPart {
  return {
    type: 'finish',
    finishReason: { unified: reason, raw: reason },
    usage: {
      inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
      outputTokens: { total: 2, text: 2, reasoning: 0 },
    },
  };
}

function text(value: string): LanguageModelV3StreamPart[] {
  return [
    { type: 'text-start', id: 't' },
    { type: 'text-delta', id: 't', delta: value },
    { type: 'text-end', id: 't' },
  ];
}

const SEND = {
  account: 'acct_1',
  to: 'sam@example.test',
  subject: 'Quarterly numbers',
  body: 'Here they are.',
  scheduledFor: Date.UTC(2031, 0, 2, 15, 0),
};

async function run(
  models: MockLanguageModelV3[],
  messages: ModelMessage[],
  extra: Partial<Parameters<typeof runAgent>[0]> = {},
) {
  const runtimeSpy = spyOn(gateway, 'resolveAgentRuntimes').mockResolvedValue(
    models.map((entry, index) => ({
      userId: 'owner',
      source: 'lab86',
      provider: 'openai',
      modelName: `model-${index}`,
      model: entry,
    })) as any,
  );
  const usage = spyOn(gateway, 'recordAgentUsage').mockResolvedValue(undefined);
  const context = spyOn(narrative, 'narrativePrompt').mockResolvedValue('');
  const memory = spyOn(memories, 'listMemories').mockResolvedValue([]);
  const platform = spyOn(gateway, 'hasPlatformAi').mockReturnValue(true);
  for (const spy of [runtimeSpy, usage, context, memory, platform]) restores.push(() => spy.mockRestore());
  const agent = await runAgent({ runId: 'approval-run', userId: 'owner', messages, ...extra });
  const events = (await agent.toUIMessageStreamResponse().text())
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)));
  return { events, steps: await agent.steps };
}

function handlerSpy(name: string) {
  const spy = spyOn(TOOLS[name], 'handler').mockResolvedValue({ ok: true, scheduleId: 'sched_1' } as any);
  restores.push(() => spy.mockRestore());
  return spy;
}

describe('server-enforced approval for tools that reach another person', () => {
  test('a spoken background request waits for the exact instruction, then runs once with the same call id', async () => {
    const toolName = 'albatross_start_work';
    const handler = handlerSpy(toolName);
    const input = {
      instruction: 'Compare the three vendor quotes against my meeting notes and report the tradeoffs.',
    };
    const toolCallId = 'background-123';
    const { events } = await run(
      [
        model([
          { type: 'tool-call', toolCallId, toolName, input: JSON.stringify(input) },
          finish('tool-calls'),
        ]),
      ],
      [{ role: 'user', content: 'Keep working on that.' }],
      { clientPlatform: 'ios' },
    );
    expect(handler).not.toHaveBeenCalled();
    expect(events.find((e) => e.type === 'data-tool-approval')?.data).toMatchObject({
      title: 'Start background work?',
      description: input.instruction,
      confirmLabel: 'Start work',
    });
    for (const approved of [false, true]) {
      await run(
        [model([...text('OK'), finish()])],
        sanitizeToolPairs([
          { role: 'user', content: 'Keep working on that.' },
          {
            role: 'assistant',
            content: [
              { type: 'tool-call', toolCallId, toolName, input },
              { type: 'tool-approval-request', approvalId: 'confirm', toolCallId },
            ],
          },
          { role: 'tool', content: [{ type: 'tool-approval-response', approvalId: 'confirm', approved }] },
        ]),
        { userId: null, clientPlatform: 'ios' },
      );
      expect(handler).toHaveBeenCalledTimes(approved ? 1 : 0);
    }
    expect(handler.mock.calls[0][1]).toMatchObject({ agent: 'ai', toolCallId });
    const paused = liftToolsForAgent('batch', 'UTC', undefined, { pausedRisks: new Set(['write_self']) });
    expect((await paused[toolName].execute(input)).ok).toBe(false);
  });

  test('schedule_send stops at an approval request and never runs without an answer', async () => {
    const handler = handlerSpy('schedule_send');
    const { events } = await run(
      [
        model([
          { type: 'tool-call', toolCallId: 'send-1', toolName: 'schedule_send', input: JSON.stringify(SEND) },
          finish('tool-calls'),
        ]),
      ],
      [{ role: 'user', content: 'Schedule the numbers to Sam for Thursday.' }],
      { userTimezone: 'UTC' },
    );
    expect(handler).not.toHaveBeenCalled();
    const request = events.find((event) => event.type === 'tool-approval-request');
    expect(request).toMatchObject({ toolCallId: 'send-1' });
    // Native clients get the card text beside the request.
    const card = events.find((event) => event.type === 'data-tool-approval');
    expect(card).toMatchObject({
      id: 'send-1',
      data: {
        approvalId: request.approvalId,
        toolName: 'schedule_send',
        title: 'Schedule this email to sam@example.test',
        confirmLabel: 'Schedule',
      },
    });
    expect(card.data.metadata).toContainEqual({ label: 'Send at', value: 'Jan 2, 2031, 3:00 PM' });
  });

  const pending = (approved: boolean): ModelMessage[] => [
    { role: 'user', content: 'Schedule the numbers to Sam for Thursday.' },
    {
      role: 'assistant',
      content: [
        { type: 'tool-call', toolCallId: 'send-1', toolName: 'schedule_send', input: SEND },
        { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'send-1' },
      ],
    },
    { role: 'tool', content: [{ type: 'tool-approval-response', approvalId: 'approval-1', approved }] },
  ];

  test('an approved answer runs the call once on the next request', async () => {
    const handler = handlerSpy('schedule_send');
    // No signed-in run here, so the call skips the Convex execution checkpoint.
    const { events } = await run(
      [model([...text('Scheduled.'), finish()])],
      sanitizeToolPairs(pending(true)),
      {
        userId: null,
      },
    );
    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler.mock.calls[0][0]).toMatchObject({ to: 'sam@example.test', subject: 'Quarterly numbers' });
    expect(
      events.some((event) => event.type === 'tool-output-available' && event.toolCallId === 'send-1'),
    ).toBe(true);
  });

  describe('a list sent as JSON text', () => {
    const INVITE = {
      account: 'acct_1',
      title: 'Budget review',
      startIso: '2031-01-02T10:00',
      endIso: '2031-01-02T11:00',
      attendees: [{ email: 'sam@example.test' }],
    };
    const asText = { ...INVITE, attendees: JSON.stringify(INVITE.attendees) };

    test('the gate reads the text as the list that would run', () => {
      const lifted = liftToolsForAgent('batch', 'UTC');
      const needs = (name: string, input: unknown) => lifted[name].needsApproval(input, {});
      expect(needs('calendar_create_event', asText)).toBe(true);
      expect(
        needs('calendar_update_event', {
          eventId: 'e',
          attendees: JSON.stringify([{ email: 'sam@example.test' }]),
        }),
      ).toBe(true);
      // Text that is not the expected list stays malformed, and the model gets the field errors.
      expect(needs('calendar_create_event', { ...INVITE, attendees: 'Sam' })).toBe(false);
    });

    test('an invitation stops at the approval card and the card names the attendee', async () => {
      const handler = handlerSpy('calendar_create_event');
      const { events } = await run(
        [
          model([
            {
              type: 'tool-call',
              toolCallId: 'invite-1',
              toolName: 'calendar_create_event',
              input: JSON.stringify(asText),
            },
            finish('tool-calls'),
          ]),
        ],
        [{ role: 'user', content: 'Invite Sam to the budget review.' }],
        { userTimezone: 'UTC' },
      );
      expect(handler).not.toHaveBeenCalled();
      expect(events.find((event) => event.type === 'tool-approval-request')).toMatchObject({
        toolCallId: 'invite-1',
      });
      const card = events.find((event) => event.type === 'data-tool-approval');
      expect(JSON.stringify(card.data.metadata)).toContain('sam@example.test');
    });

    test('an approved call stored as text runs once with the repaired list', async () => {
      const handler = handlerSpy('calendar_create_event');
      await run(
        [model([...text('Sent.'), finish()])],
        sanitizeToolPairs([
          { role: 'user', content: 'Invite Sam to the budget review.' },
          {
            role: 'assistant',
            content: [
              { type: 'tool-call', toolCallId: 'invite-1', toolName: 'calendar_create_event', input: asText },
              { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'invite-1' },
            ],
          },
          {
            role: 'tool',
            content: [{ type: 'tool-approval-response', approvalId: 'approval-1', approved: true }],
          },
        ]),
        { userId: null },
      );
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0]).toMatchObject({ attendees: INVITE.attendees });
    });
  });

  test('the same bad args are refused the second time with no run', async () => {
    const handler = handlerSpy('schedule_send');
    const lifted = liftToolsForAgent('batch', 'UTC');
    const bad = { to: 'sam@example.test' };
    await expect(lifted.schedule_send.execute(bad, {})).rejects.toThrow();
    await expect(lifted.schedule_send.execute(bad, {})).rejects.toThrow('already rejected');
    expect(handler).not.toHaveBeenCalled();
  });

  test('a handler failure reaches the caller and the log', async () => {
    const spy = spyOn(TOOLS.schedule_send, 'handler').mockRejectedValue(new Error('provider refused'));
    restores.push(() => spy.mockRestore());
    const warn = spyOn(console, 'warn').mockImplementation(() => {});
    restores.push(() => warn.mockRestore());
    const lifted = liftToolsForAgent('batch', 'UTC');
    await expect(lifted.schedule_send.execute(SEND, {})).rejects.toThrow('provider refused');
    expect(warn.mock.calls.some((call) => call[0] === '[agent-tool-error]')).toBe(true);
  });

  test('a denied answer never runs the call', async () => {
    const handler = handlerSpy('schedule_send');
    const { events } = await run(
      [model([...text('Not sent.'), finish()])],
      sanitizeToolPairs(pending(false)),
    );
    expect(handler).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'tool-output-denied' && event.toolCallId === 'send-1')).toBe(
      true,
    );
  });

  test('the gate covers invitations and attendee notices, and skips private writes', () => {
    const lifted = liftToolsForAgent('batch', 'UTC');
    for (const name of APPROVAL_GATED_TOOLS) expect(typeof lifted[name].needsApproval).toBe('function');
    for (const name of ['archive_thread', 'tasks_create_card', 'save_draft'])
      expect(lifted[name].needsApproval).toBeUndefined();
    const needs = (name: string, input: unknown) => lifted[name].needsApproval(input, {});
    const event = { account: 'a', title: 'Review', startIso: '2031-01-02T10:00', endIso: '2031-01-02T11:00' };
    expect(needs('schedule_send', SEND)).toBe(true);
    // Malformed input skips the gate so the model gets its field errors first.
    expect(needs('schedule_send', { to: 'sam@example.test' })).toBe(false);
    expect(needs('calendar_create_event', event)).toBe(false);
    expect(needs('calendar_create_event', { ...event, attendees: [{ email: 'sam@example.test' }] })).toBe(
      true,
    );
    expect(needs('calendar_update_event', { matchTitle: 'Review', title: 'Review 2' })).toBe(false);
    expect(needs('calendar_update_event', { matchTitle: 'Review', notifyParticipants: true })).toBe(true);
    expect(needs('calendar_update_event', { eventId: 'e', attendees: [{ email: 'sam@example.test' }] })).toBe(
      true,
    );
    expect(needs('calendar_delete_event', { matchTitle: 'Review' })).toBe(false);
    expect(needs('calendar_delete_event', { matchTitle: 'Review', notifyParticipants: true })).toBe(true);
    expect(needs('calendar_delete_recurring_series', { title: 'Standup', notifyParticipants: true })).toBe(
      true,
    );
    expect(toolNeedsApproval('archive_thread', {})).toBe(false);
    // Attendees that arrive as text may still run as a list, so they ask.
    expect(toolNeedsApproval('calendar_create_event', { attendees: '[{"email":"s@example.test"}]' })).toBe(
      true,
    );
    expect(toolNeedsApproval('calendar_create_event', { attendees: ' [ ] ' })).toBe(false);
    expect(toolNeedsApproval('calendar_create_event', { attendees: '' })).toBe(false);
    // Other text cannot run, so it gets the field errors and no card.
    expect(toolNeedsApproval('calendar_create_event', { attendees: 'Sam' })).toBe(false);
    // An answer to an invitation reaches the organizer, so it asks too.
    expect(needs('calendar_rsvp_event', { account: 'a', calendarId: 'c', eventId: 'e', status: 'yes' })).toBe(
      true,
    );
  });

  test('the card of a scheduled mail holds the words that go out, and the files', () => {
    const card = approvalSummary('schedule_send', {
      account: 'work@example.test',
      to: 'maya@example.test',
      subject: 'Dates',
      body: 'Old words',
      html: '<style>p{}</style><p>Hi Maya,</p><p>Thursday &amp; Friday work.<br>Alex</p>',
      attachments: [
        { name: 'Dates.pdf' },
        { url: 'https://example.test/files/map.png?x=1' },
        { account: 'a', messageId: 'm', attachmentId: 'f' },
      ],
    });
    // HTML goes out in place of the plain body.
    expect(card.message).toBe('Hi Maya,\nThursday & Friday work.\nAlex');
    expect(card.metadata).toContainEqual({ label: 'Files', value: 'Dates.pdf, map.png, One file' });
    expect(approvalSummary('schedule_send', { to: 'a', body: 'Plain words' }).message).toBe('Plain words');
    expect(approvalSummary('schedule_send', { to: 'a' }).message).toBeUndefined();
  });

  test('the card reads each HTML reference one time, as the mail of the recipient does', () => {
    const message = (args: Record<string, unknown>) =>
      approvalSummary('schedule_send', { to: 'maya@example.test', ...args }).message;
    expect(message({ html: 'Pay &#36;100 or &#x20AC;90 &mdash; it&rsquo;s your choice&#46;' })).toBe(
      'Pay $100 or €90 — it’s your choice.',
    );
    // The writer shows a reference as text, so it stays text.
    expect(message({ html: 'Write &amp;#36; and &amp;lt;' })).toBe('Write &#36; and &lt;');
    // The card hides nothing: a name that it does not know, and a character that turns the text around.
    expect(message({ html: 'Pay &curren;100 &#8238;001 &#128;5' })).toBe(
      'Pay &curren;100 &#8238;001 &#128;5',
    );
    // Plain words go out as they are.
    expect(message({ body: 'Pay &#36;100' })).toBe('Pay &#36;100');
  });

  test('the card never shows words that the sender leaves out', () => {
    const card = (args: Record<string, unknown>) =>
      approvalSummary('schedule_send', { to: 'maya@example.test', ...args });
    const noWords = { label: 'Message', value: 'It has no words' };
    // The sender takes the HTML, so the plain words do not go out.
    for (const html of [' ', '<p></p>', '<style>p{}</style>']) {
      const empty = card({ body: 'These words stay behind', html });
      expect(empty.message).toBeUndefined();
      expect(empty.metadata).toContainEqual(noWords);
    }
    expect(card({ body: 'Plain', html: '' }).message).toBe('Plain');
    // A link shows where it goes, and a picture is not silent.
    expect(
      card({
        html: '<p>See <a class="x" href="https://example.test/pay">the invoice</a></p><img src="x.png">',
      }).message,
    ).toBe('See the invoice (https://example.test/pay)\n[picture]');
    expect(card({ html: '<a href="mailto:lee@example.test">lee@example.test</a>' }).message).toBe(
      'lee@example.test',
    );
    const signature = (args: Record<string, unknown>) =>
      card({ body: 'Hi', ...args }).metadata.find((entry) => entry.label === 'Signature')?.value;
    expect(signature({})).toBe('Added below, if this mailbox has one');
    expect(signature({ includeSignature: false })).toBe('Left off');
    expect(card({ body: 'Hi' }).metadata).not.toContainEqual(noWords);
  });

  test('each gated call has a plain approval card', () => {
    const invite = approvalSummary(
      'calendar_create_event',
      {
        account: 'work@example.test',
        title: 'Review',
        startIso: '2031-01-02T10:00',
        attendees: [1, 2, 3, 4, 5].map((n) => ({ email: `p${n}@example.test` })),
      },
      'UTC',
    );
    expect(invite.title).toBe('Send invitations for “Review”');
    expect(invite.metadata).toContainEqual({
      label: 'Invitees',
      value: 'p1@example.test, p2@example.test, p3@example.test, p4@example.test, p5@example.test',
    });
    expect(invite.metadata).toContainEqual({ label: 'Starts', value: '2031-01-02 10:00' });
    const update = approvalSummary(
      'calendar_update_event',
      {
        matchTitle: 'Review',
        title: 'Budget review',
        notifyParticipants: true,
        startIso: '2031-01-02T15:00:00Z',
      },
      'America/New_York',
    );
    expect(update.title).toBe('Update “Review”');
    expect(update.confirmLabel).toBe('Update and notify');
    expect(update.metadata).toContainEqual({ label: 'New title', value: 'Budget review' });
    expect(update.metadata).toContainEqual({ label: 'Starts', value: 'Jan 2, 2031, 10:00 AM' });
    const cancel = approvalSummary('calendar_delete_event', { matchTitle: 'Standup', deleteSeries: true });
    expect(cancel).toMatchObject({ intent: 'destructive', denyLabel: 'Keep it' });
    expect(cancel.description).toContain('every event in the series');
    expect(approvalSummary('unknown_tool', {}).title).toBe('Approve this action');
    for (const summary of [invite, update, cancel])
      expect(`${summary.title} ${summary.description}`).not.toMatch(/\bAI\b/);
  });

  test('the card of an invitation says all that goes out', () => {
    const base = {
      account: 'work@example.test',
      title: 'Review',
      startIso: '2031-01-02T10:00',
      attendees: [{ email: 'sam@example.test' }],
    };
    const card = approvalSummary('calendar_create_event', {
      ...base,
      recurrence: ['RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10'],
      location: 'Room 4',
      conferencing: 'google_meet',
      description: 'Bring the plan.',
    });
    expect(card.metadata).toContainEqual({
      label: 'Repeats',
      value: 'Every 2 weeks on Monday, Wednesday, 10 times',
    });
    expect(card.metadata).toContainEqual({ label: 'Where', value: 'Room 4' });
    expect(card.metadata).toContainEqual({ label: 'Video call', value: 'Google Meet' });
    expect(card.message).toBe('Bring the plan.');
    const plain = approvalSummary('calendar_create_event', base);
    expect(plain.metadata.map((entry) => entry.label)).toEqual(['Event', 'Starts', 'Invitees', 'Calendar']);
    expect(plain).not.toHaveProperty('message');

    const repeats = (toolArgs: Record<string, unknown>) =>
      approvalSummary('calendar_update_event', { matchTitle: 'Review', ...toolArgs }).metadata.find(
        (entry) => entry.label === 'Repeats',
      )?.value;
    expect(repeats({ recurrence: ['RRULE:FREQ=DAILY;UNTIL=20310301T000000Z'] })).toBe(
      'Every day, until 2031-03-01',
    );
    expect(repeats({ clearRecurrence: true })).toBe('Never');
    // A rule that the words cannot say in full shows as it is.
    const second = 'RRULE:FREQ=MONTHLY;BYDAY=2TU';
    expect(repeats({ recurrence: [second] })).toBe(second);
    expect(repeats({ recurrence: ['EXDATE:20310301'] })).toBe('EXDATE:20310301');
    // The first day of the week changes the dates of "every 2 weeks", and no dates of "every week".
    const weeks = (last: string) =>
      repeats({ recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=TU,SU;COUNT=4;${last}`] });
    expect(weeks('INTERVAL=2;WKST=MO')).toBe(
      'Every 2 weeks on Tuesday, Sunday, 4 times. A week starts on Monday',
    );
    expect(weeks('INTERVAL=2;WKST=SU')).toBe(
      'Every 2 weeks on Tuesday, Sunday, 4 times. A week starts on Sunday',
    );
    expect(weeks('WKST=SU')).toBe('Every week on Tuesday, Sunday, 4 times');
    expect(weeks('INTERVAL=2;WKST=XX')).toBe('RRULE:FREQ=WEEKLY;BYDAY=TU,SU;COUNT=4;INTERVAL=2;WKST=XX');
    expect(
      approvalSummary('calendar_update_event', { matchTitle: 'Review', location: '' }).metadata,
    ).toContainEqual({ label: 'Where', value: 'No place' });
    expect(
      approvalRecipientLine('calendar_create_event', { ...base, recurrence: ['RRULE:FREQ=WEEKLY'] }),
    ).toBe('To sam@example.test. Repeats: Every week.');
  });

  test('history keeps answered approvals and drops unanswered ones', () => {
    const unanswered: ModelMessage[] = [
      { role: 'user', content: 'Send it.' },
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Waiting for approval.' },
          { type: 'tool-call', toolCallId: 'c1', toolName: 'schedule_send', input: SEND },
          { type: 'tool-approval-request', approvalId: 'a1', toolCallId: 'c1' },
        ],
      },
      { role: 'user', content: 'Never mind.' },
    ];
    const cleaned = sanitizeToolPairs(unanswered) as any[];
    expect(cleaned[1].content).toEqual([{ type: 'text', text: 'Waiting for approval.' }]);
    const answered = sanitizeToolPairs([
      {
        role: 'assistant',
        content: [
          { type: 'tool-call', toolCallId: 'c1', toolName: 'schedule_send', input: SEND },
          { type: 'tool-approval-request', approvalId: 'a1', toolCallId: 'c1' },
        ],
      },
      {
        role: 'tool',
        content: [
          { type: 'tool-approval-response', approvalId: 'a1', approved: true },
          { type: 'tool-approval-response', approvalId: 'stray', approved: true },
        ],
      },
    ] as ModelMessage[]) as any[];
    expect(answered[0].content).toHaveLength(2);
    expect(answered[1].content).toEqual([
      { type: 'tool-approval-response', approvalId: 'a1', approved: true },
    ]);
  });

  test('the web chat continues once per answered approval', () => {
    const answered = [
      { role: 'user', parts: [] },
      {
        role: 'assistant',
        parts: [
          { type: 'tool-schedule_send', state: 'approval-responded', approval: { id: 'a1', approved: true } },
        ],
      },
    ];
    expect(respondedApprovalIds(answered)).toEqual(['a1']);
    let complete = true;
    const guard = createApprovalAutoContinueGuard(() => complete);
    expect(guard(answered)).toBe(true);
    expect(guard(answered)).toBe(false);
    const other = createApprovalAutoContinueGuard(() => complete);
    complete = false;
    expect(other(answered)).toBe(false);
    expect(respondedApprovalIds([{ role: 'user', parts: [] }])).toEqual([]);
  });

  test('forwardAgentStream skips the approval card when it never saw the call', async () => {
    const written: any[] = [];
    async function* chunks() {
      yield { type: 'tool-approval-request', approvalId: 'a', toolCallId: 'unknown' };
    }
    await forwardAgentStream({ write: (chunk: any) => written.push(chunk) } as any, chunks());
    expect(written.map((chunk) => chunk.type)).toEqual(['tool-approval-request']);
  });
});

describe('native chats get a native tool set and prompt', () => {
  test('ios and macos omit web-only UI tools and point drafting at show_message_draft', () => {
    const web = Object.keys(liftToolsForAgent('b', 'UTC'));
    expect(web).toContain('ui_open_reply');
    for (const platform of ['ios', 'macos'] as const) {
      const native = Object.keys(liftToolsForAgent('b', 'UTC', undefined, { clientPlatform: platform }));
      expect(native.some(isWebOnlyTool)).toBe(false);
      expect(native).toContain('show_message_draft');
      const prompt = buildSystemPrompt({ email: 'u@example.test' }, { clientPlatform: platform });
      expect(prompt).not.toMatch(/\bui_[a-z_]+/);
      expect(prompt).not.toContain('ui_extras');
      expect(prompt).toContain('then call show_message_draft with the reply');
      expect(prompt).toContain('Never say that a reply or compose window is open.');
    }
    const webPrompt = buildSystemPrompt();
    expect(webPrompt).toContain('ui_open_reply');
    expect(webPrompt).toContain('ui_extras');
  });

  test('the agent route reads clientPlatform and defaults to web', async () => {
    expect(normalizeClientPlatform('ios')).toBe('ios');
    expect(normalizeClientPlatform('macos')).toBe('macos');
    expect(normalizeClientPlatform('android')).toBe('web');
    expect(normalizeClientPlatform(undefined)).toBe('web');
    expect(typeof POST).toBe('function');
  });

  test('a native run sends the model no ui tools and the native prompt', async () => {
    const mock = model([...text('Done.'), finish()]);
    await run([mock], [{ role: 'user', content: 'Reply to Sam.' }], { clientPlatform: 'ios' });
    const call = mock.doStreamCalls[0];
    const names = (call.tools ?? []).map((entry: any) => entry.name);
    expect(names).toContain('show_message_draft');
    expect(names.some((name: string) => name.startsWith('ui_'))).toBe(false);
    const system = JSON.stringify(call.prompt[0]);
    expect(system).toContain('This chat runs in the native app.');
  });
});

describe('user-facing failure text', () => {
  test('a rejected key names the settings section and never says AI', async () => {
    const failing = new MockLanguageModelV3({
      doStream: async () => {
        throw Object.assign(new Error('Unauthorized'), { statusCode: 401 });
      },
    });
    const { events } = await run([failing], [{ role: 'user', content: 'Hi' }]);
    const message = events
      .filter((event) => event.type === 'text-delta')
      .map((event) => event.delta)
      .join('');
    expect(message).toContain('Open Settings, then Intelligence');
    expect(message).not.toMatch(/\bAI\b/);
  });

  test('a provider failure after retries never says AI', async () => {
    const failing = new MockLanguageModelV3({
      doStream: async () => {
        throw Object.assign(new Error('Invalid JSON response'), { statusCode: 502, responseBody: 'x' });
      },
    });
    const { events } = await run([failing], [{ role: 'user', content: 'Hi' }]);
    const message = events
      .filter((event) => event.type === 'text-delta')
      .map((event) => event.delta)
      .join('');
    expect(message).toContain('model provider');
    expect(message).not.toMatch(/\bAI\b/);
  });
});

describe('approvalRecipientLine', () => {
  const people = (count: number) =>
    Array.from({ length: count }, (_, index) => ({ email: `person${index}@example.com` }));

  test('an invite names its people and, with a known zone, its time', () => {
    const args = {
      title: 'Kickoff',
      startIso: '2031-01-02T18:00:00Z',
      attendees: [{ email: 'dana@example.com', name: 'Dana Reyes' }, { email: 'sam@example.com' }],
    };
    expect(approvalRecipientLine('calendar_create_event', args, { timeZone: 'America/New_York' })).toBe(
      'To Dana Reyes <dana@example.com>, sam@example.com. Starts Jan 2, 2031, 1:00 PM.',
    );
    // A server clock must not name the hour for the user.
    expect(approvalRecipientLine('calendar_create_event', args)).toBe(
      'To Dana Reyes <dana@example.com>, sam@example.com.',
    );
  });

  test('an invite that repeats says so, and a zone that nobody knows shows the exact time', () => {
    const args = {
      title: 'Standup',
      startIso: '2031-01-02T18:00:00Z',
      recurrence: ['RRULE:FREQ=WEEKLY'],
      attendees: people(1),
    };
    expect(approvalRecipientLine('calendar_create_event', args, { timeZone: 'Not/AZone' })).toBe(
      'To person0@example.com. Starts 2031-01-02T18:00:00.000Z. Repeats: Every week.',
    );
  });

  test('a long list names twelve people and counts the rest, where the card names all of them', () => {
    const args = { attendees: people(14) };
    const line = approvalRecipientLine('calendar_create_event', args);
    expect(line).toContain('person11@example.com');
    expect(line).not.toContain('person12@example.com');
    expect(line).toContain('and 2 more');
    const card = approvalSummary('calendar_create_event', args);
    expect(card.metadata.find((row) => row.label === 'Invitees')?.value).toContain('person13@example.com');
  });

  test('an answer to an invite says who gets it', () => {
    expect(approvalRecipientLine('calendar_rsvp_event', { status: 'maybe' })).toBe(
      'Your answer: Maybe. The organizer gets it by email.',
    );
    expect(
      approvalRecipientLine(
        'calendar_rsvp_event',
        { status: 'yes' },
        { event: { title: 'Kickoff', organizer: 'dana@example.com' } },
      ),
    ).toBe('Your answer: Yes to “Kickoff”. dana@example.com gets it by email.');
    expect(approvalRecipientLine('calendar_rsvp_event', {})).toBe(
      'Your answer: a reply. The organizer gets it by email.',
    );
  });

  test('an email names its recipient and subject, and other calls have no line', () => {
    expect(approvalRecipientLine('send_message', { to: 'dana@example.com', subject: 'Kickoff' })).toBe(
      'To dana@example.com. Subject: Kickoff.',
    );
    expect(approvalRecipientLine('send_message', {})).toBe('');
    expect(approvalRecipientLine('external_action', { to: 'dana@example.com' })).toBe('');
    expect(approvalRecipientLine('calendar_create_event', {})).toBe('');
  });
});

describe('deciding an approval from chat', () => {
  // The card shows the call's args, and these calls hold only an approval id:
  // it could not say what goes out or to whom. The chat lists approvals, and
  // the user decides on the surfaces that show the recipient.
  test('the agent can list approvals but cannot decide them', () => {
    expect(AGENT_TOOL_NAMES.has('albatross_list_approval_queue')).toBe(true);
    expect(AGENT_TOOL_NAMES.has('albatross_approve_action')).toBe(false);
    expect(AGENT_TOOL_NAMES.has('albatross_reject_action')).toBe(false);
    const card = approvalSummary('albatross_approve_action', { approvalId: 'ap1' });
    expect(card.metadata).toEqual([]);
    expect(card.title).toBe('Approve this action');
  });
});
