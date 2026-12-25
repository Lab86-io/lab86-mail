import { startOfLocalDay } from '../obligations/rules';
import { truncateText } from '../shared/text';
import type {
  Capability,
  CapabilityEvent,
  CapabilityExample,
  CapabilityItem,
  CapabilitySignals,
} from './types';

// The things that Albatross really does today. Add an entry only when a user
// can start it now. tests/capabilities.test.ts proves that each tool is one
// the assistant holds and that each route file exists.
//
// An example is about one real open item or event. Its words go to the
// assistant as the user's request, so a title from a mail is cut short, loses
// its quotes and line breaks, and always sits inside quotation marks.

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;
/** A local day has at most 25 hours. */
const AFTER_ANY_DAY = 26 * HOUR;

function words(text: string, max: number) {
  const clean = text
    .replace(/[\p{Cc}\p{Cf}"“”«»`<>]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= max) return clean;
  const cut = truncateText(clean, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.!?-]+$/u, '')}…`;
}
const titleOf = (value: { title: string }) => `“${words(value.title, 60)}”`;
const personOf = (item: CapabilityItem) => words(item.asker, 32);

/** "Dr. Reed", "J. R. Ode", and "Reed Studio Inc." have a full stop inside a name. */
const NAME_STOP = /\b(?:Dr|Mrs?|Ms|Prof|St|Jr|Sr|Inc|Ltd|Co|\p{L})\./gu;
/**
 * The person in the request that goes to the assistant. A sender chooses the
 * name of a mail, so the name sits inside quotation marks as a title does. A
 * name that holds a sentence stays out: the title and the source are enough.
 */
const askerOf = (item: CapabilityItem) => {
  const name = personOf(item);
  return /[.:;!?…\n]/.test(name.replace(NAME_STOP, '')) ? 'the sender' : `“${name}”`;
};

function urgencyOf(item: CapabilityItem, now: number) {
  if (item.dueAt !== undefined && item.dueAt <= now + 3 * HOUR) return 40;
  if (item.due === 'today') return 32;
  if (item.due === 'soon') return 18;
  return item.due === 'later' ? 6 : 10;
}

/** The items that an example can use: open, and never a sign-in code. */
export function exampleItems(signals: CapabilitySignals): CapabilityItem[] {
  const codes = signals.items.flatMap((item) => (item.code?.value ? [item.code.value] : []));
  return signals.items
    .filter(
      (item) =>
        item.state === 'open' &&
        item.kind !== 'code' &&
        words(item.title, 60) &&
        words(item.asker, 32) &&
        !codes.some((code) => item.title.includes(code) || item.asker.includes(code)),
    )
    .sort((a, b) => urgencyOf(b, signals.now) - urgencyOf(a, signals.now));
}

/** An example from the most urgent open item that passes the test. */
function fromItem(
  test: (item: CapabilityItem) => boolean,
  label: (item: CapabilityItem) => string,
  prompt: (item: CapabilityItem) => string,
) {
  return (signals: CapabilitySignals): CapabilityExample | null => {
    const item = exampleItems(signals).find(test);
    if (!item) return null;
    return {
      label: label(item),
      start: { kind: 'ask', prompt: prompt(item) },
      subjectId: item.id,
      urgency: urgencyOf(item, signals.now),
    };
  };
}

function clock(at: number, timezone: string) {
  return new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: timezone })
    .format(at)
    .replace(/[\s\u202f]+/g, ' ');
}

/** The next meeting that starts today or tomorrow, with the words for its time. */
function nextMeeting(signals: CapabilitySignals): { event: CapabilityEvent; when: string } | null {
  const { now, timezone } = signals;
  const tomorrow = startOfLocalDay(startOfLocalDay(now, timezone) + AFTER_ANY_DAY, timezone);
  const dayAfter = startOfLocalDay(tomorrow + AFTER_ANY_DAY, timezone);
  const event = signals.events
    .filter((row) => !row.allDay && row.startAt > now && row.startAt < dayAfter && words(row.title, 60))
    .sort((a, b) => a.startAt - b.startAt)[0];
  if (!event) return null;
  const at = clock(event.startAt, timezone);
  return { event, when: event.startAt < tomorrow ? `at ${at}` : `tomorrow at ${at}` };
}

const isMail = (item: CapabilityItem) => item.source === 'mail';
const isTask = (item: CapabilityItem) => item.kind === 'action' || item.kind === 'prepare';
const FORM = /\b(?:form|w-?9|application|waiver|questionnaire|paperwork)\b/i;
const MEETING = /\b(?:meet(?:ing)?|call|reschedule|availab\w+|time to (?:talk|chat|meet)|catch up)\b/i;

export const CAPABILITIES: readonly Capability[] = [
  // Decide
  {
    id: 'first-today',
    group: 'decide',
    title: 'Pick what comes first today',
    detail: 'Weighs what you owe, your calendar, and open work.',
    button: 'Ask',
    needs: ['mailbox'],
    via: { tools: ['needs_you_list', 'calendar_list_events'] },
    flag: 'needsYou',
    start: { kind: 'ask', prompt: 'What needs me first today?' },
    base: 30,
    example: (signals) => {
      const due = exampleItems(signals).filter((item) => item.due === 'today').length;
      if (due < 2) return null;
      return {
        label: `${due} things are due today. What comes first?`,
        start: { kind: 'ask', prompt: 'What needs me first today?' },
        urgency: 36,
      };
    },
  },
  {
    id: 'answer-invitation',
    group: 'decide',
    title: 'Answer an invitation',
    detail: 'Checks every calendar. It asks before it answers.',
    button: 'Check',
    needs: ['calendar'],
    via: { tools: ['calendar_list_events', 'calendar_rsvp_event'] },
    start: {
      kind: 'ask',
      prompt: 'Which invitations did I not answer yet? Check them against my calendar.',
    },
    base: 12,
    example: fromItem(
      (item) => item.kind === 'rsvp',
      (item) => `Can I go to ${titleOf(item)}?`,
      (item) =>
        `Can I go to ${titleOf(item)}? Check the time against my calendars and tell me what is in the way.`,
    ),
  },
  {
    id: 'explain-mail',
    group: 'decide',
    title: 'Get the point of a long conversation',
    detail: 'Says what changed and what they want from you.',
    button: 'Explain',
    needs: ['mailbox'],
    via: { tools: ['read_thread', 'summarize_thread'] },
    start: {
      kind: 'ask',
      prompt: 'Which long conversation from this week needs me most? Say what they want from me.',
    },
    base: 14,
    example: fromItem(
      (item) => isMail(item) && item.kind !== 'waiting' && item.kind !== 'rsvp',
      (item) => `What does ${personOf(item)} need from me?`,
      (item) =>
        `Read the conversation with ${askerOf(item)} about ${titleOf(item)}. What do they need from me, and by when?`,
    ),
  },

  // Find
  {
    id: 'find-mail',
    group: 'find',
    title: 'Find an email in any account',
    detail: 'Searches every connected mailbox at once.',
    button: 'Search',
    needs: ['mailbox'],
    via: { tools: ['search_threads', 'corpus_search'] },
    start: { kind: 'ask', prompt: 'Help me find an email. Ask me what I remember about it.' },
    base: 20,
    // A person who has not answered belongs to "Watch for a reply".
    example: fromItem(
      (item) => isMail(item) && item.kind !== 'waiting',
      (item) => `Find what ${personOf(item)} sent me before`,
      (item) => `Find the earlier emails and attachments from ${askerOf(item)}, in all of my accounts.`,
    ),
  },
  {
    id: 'research-web',
    group: 'find',
    title: 'Research a question on the web',
    detail: 'Reads several pages and links each source.',
    button: 'Research',
    needs: [],
    via: { tools: ['web_research'] },
    flag: 'web',
    start: { kind: 'ask', prompt: 'Research something on the web for me. Ask me for the question.' },
    base: 11,
  },
  {
    id: 'find-file',
    group: 'find',
    title: 'Find a file in Drive or OneDrive',
    detail: 'Searches your connected drives.',
    button: 'Search',
    needs: ['drive'],
    via: { tools: ['cloud_file_search'] },
    start: { kind: 'ask', prompt: 'Find a file in my drives. Ask me what it is about.' },
    base: 13,
  },
  {
    id: 'search-slack',
    group: 'find',
    title: 'Search Slack',
    detail: 'Searches every channel and message that you can see.',
    button: 'Search',
    needs: ['slack'],
    via: { tools: ['slack_search', 'slack_read_thread'] },
    start: { kind: 'ask', prompt: 'What did people ask me in Slack this week that I did not answer?' },
    base: 12,
    example: fromItem(
      (item) => item.source === 'slack',
      (item) => `What did ${personOf(item)} say in Slack?`,
      (item) => `Read the Slack thread with ${askerOf(item)} about ${titleOf(item)}. What is still open?`,
    ),
  },
  {
    id: 'search-jira',
    group: 'find',
    title: 'Read a Jira issue',
    detail: 'Reads the description and the comments.',
    button: 'Read',
    needs: ['atlassian'],
    via: { tools: ['atlassian_search', 'jira_read_issue'] },
    start: { kind: 'ask', prompt: 'Which Jira issues assigned to me changed this week?' },
    base: 11,
    example: fromItem(
      (item) => item.source === 'atlassian',
      (item) => `Where does ${titleOf(item)} stand?`,
      (item) => `Find the Jira issue ${titleOf(item)}. Where does it stand, and what is my next step?`,
    ),
  },
  {
    id: 'review-code',
    group: 'find',
    title: 'See the pull requests that wait for you',
    detail: 'Lists each review and issue with your name on it.',
    button: 'Check',
    needs: ['github'],
    via: { tools: ['mcp_list_items', 'github_search'] },
    start: { kind: 'ask', prompt: 'Which GitHub pull requests and issues wait for me?' },
    base: 11,
  },
  {
    id: 'read-meeting',
    group: 'find',
    title: 'Read what a meeting decided',
    detail: 'Lists the decisions and who owns each one.',
    button: 'Read',
    needs: ['granola'],
    via: { tools: ['mcp_list_items', 'mcp_search'] },
    start: { kind: 'ask', prompt: 'What did my latest Granola meeting decide, and what did I promise?' },
    base: 12,
  },

  // Write
  {
    id: 'draft-reply',
    group: 'write',
    title: 'Draft a reply that sounds like you',
    detail: 'Reads the conversation first. You send it.',
    button: 'Draft',
    needs: ['mailbox'],
    via: { tools: ['read_thread', 'draft_reply'] },
    start: {
      kind: 'ask',
      prompt: 'Who waits for my reply? Draft the most important one and show it to me.',
    },
    base: 24,
    example: fromItem(
      // A prepared draft has its own button on Home, so the offer is about a mail without one.
      (item) => item.kind === 'reply' && isMail(item) && !item.draftReady,
      (item) => `Draft my reply to ${personOf(item)}`,
      (item) =>
        `Draft my reply to ${askerOf(item)} about ${titleOf(item)}. Show me the draft and do not send it.`,
    ),
  },
  {
    id: 'make-document',
    group: 'write',
    title: 'Make a document, a sheet, or a deck',
    detail: 'You edit it here and export it to Office.',
    button: 'Make',
    needs: [],
    via: { tools: ['document_create', 'word_document_create', 'document_export'] },
    start: {
      kind: 'ask',
      prompt: 'Help me make a document, a spreadsheet, or a deck. Ask me what it is for.',
    },
    base: 13,
    example: fromItem(
      (item) => item.kind === 'prepare',
      (item) => `Write the notes for ${titleOf(item)}`,
      (item) => `Make a one-page document that gets me ready for ${titleOf(item)}. Use my mail and calendar.`,
    ),
  },
  {
    id: 'fill-form',
    group: 'write',
    title: 'Fill in a PDF form',
    detail: 'Fills in what it knows. You sign it.',
    button: 'Fill in',
    needs: ['mailbox'],
    via: { tools: ['mail_attachment_save', 'pdf_form_fields', 'pdf_form_fill'] },
    start: { kind: 'ask', prompt: 'Find the latest PDF form in my mail and fill in what you know.' },
    base: 9,
    example: fromItem(
      (item) => isMail(item) && isTask(item) && FORM.test(item.title),
      (item) => `Fill in the form from ${personOf(item)}`,
      (item) =>
        `Find the form from ${askerOf(item)} about ${titleOf(item)}. Fill in what you know and list what is missing.`,
    ),
  },
  {
    id: 'send-later',
    group: 'write',
    title: 'Send an email later',
    detail: 'It goes out at the time that you choose.',
    button: 'Write',
    needs: ['mailbox'],
    via: { tools: ['schedule_send', 'save_draft'] },
    start: {
      kind: 'ask',
      prompt: 'Help me write an email to send later. Ask me who it is for, what it says, and when.',
    },
    base: 8,
  },

  // Plan
  {
    id: 'prepare-meeting',
    group: 'plan',
    title: 'Get ready for a meeting',
    detail: 'Finds the mail, files, and promises behind it.',
    button: 'Prepare',
    needs: ['calendar', 'mailbox'],
    via: { tools: ['calendar_list_events', 'corpus_search'] },
    start: { kind: 'ask', prompt: 'Get me ready for my next meeting. Use my mail and my files.' },
    base: 18,
    example: (signals) => {
      const next = nextMeeting(signals);
      if (!next) return null;
      const soon = next.event.startAt - signals.now;
      return {
        label: `Get me ready for ${titleOf(next.event)} ${next.when}`,
        start: {
          kind: 'ask',
          prompt: `Get me ready for ${titleOf(next.event)} ${next.when}. Who comes, what did we last say, and what do I owe them?`,
        },
        subjectId: next.event.id,
        urgency: soon <= 3 * HOUR ? 38 : soon <= DAY / 2 ? 26 : 12,
      };
    },
  },
  {
    id: 'find-time',
    group: 'plan',
    title: 'Find a time that works',
    detail: 'Compares every calendar and offers open times.',
    button: 'Find times',
    needs: ['calendar'],
    via: { tools: ['calendar_suggest_times', 'calendar_free_busy'] },
    start: { kind: 'ask', prompt: 'Find three open hours for me this week.' },
    base: 15,
    example: fromItem(
      (item) => item.kind === 'reply' && MEETING.test(item.title),
      (item) => `Find a time to meet ${personOf(item)}`,
      (item) =>
        `Find three times that work for ${askerOf(item)} about ${titleOf(item)}, and draft the answer.`,
    ),
  },
  {
    id: 'plan-goal',
    group: 'plan',
    title: 'Turn a goal into steps',
    detail: 'Keeps the plan and closes the steps that are done.',
    button: 'Plan',
    needs: [],
    via: { tools: ['albatross_capture_work', 'albatross_get_work_context'] },
    start: { kind: 'ask', prompt: 'Help me plan something I want to finish. Ask me what it is.' },
    base: 14,
    example: fromItem(
      (item) => isTask(item) && !item.workId && item.due !== 'today',
      (item) => `Plan the steps for ${titleOf(item)}`,
      (item) => `Keep ${titleOf(item)} from ${askerOf(item)} as work, and plan the steps to finish it.`,
    ),
  },

  // Delegate
  {
    id: 'hand-over',
    group: 'delegate',
    title: 'Hand over a task',
    detail: 'Works in the background and brings back the result.',
    button: 'Hand over',
    needs: [],
    via: { tools: ['albatross_start_work'], routes: ['/api/albatross/capture'] },
    flag: 'stepRuns',
    start: {
      kind: 'ask',
      prompt: 'Take a task from me and work on it in the background. Ask me what it is first.',
    },
    base: 22,
    example: fromItem(
      (item) => isTask(item) && !item.workId,
      (item) => `Work on ${titleOf(item)} for me`,
      (item) =>
        `Work on ${titleOf(item)} from ${askerOf(item)} in the background. Show me the instruction before you start.`,
    ),
  },
  {
    id: 'watch-reply',
    group: 'delegate',
    title: 'Watch for a reply',
    detail: 'Tells you when the answer arrives.',
    button: 'Watch',
    needs: ['mailbox'],
    via: { tools: ['watch_mail_reply', 'mail_follow_ups'] },
    start: {
      kind: 'ask',
      prompt: 'Which emails that I sent this week still wait for an answer? Offer to watch them.',
    },
    base: 16,
    example: fromItem(
      (item) => item.kind === 'waiting' && isMail(item),
      (item) => `Tell me when ${personOf(item)} answers`,
      (item) =>
        `Watch for the reply from ${askerOf(item)} about ${titleOf(item)} and tell me when it arrives.`,
    ),
  },
  {
    id: 'mail-agent',
    group: 'delegate',
    title: 'Give one kind of mail to an agent',
    detail: 'Prepares a reply, a task, or a table row to approve.',
    button: 'Set up',
    needs: ['mailbox'],
    via: { tools: ['propose_mail_agent', 'mail_agent_desk'], routes: ['/api/mail-agents'] },
    start: { kind: 'open', href: '/?view=agents' },
    base: 10,
  },
  {
    id: 'stop-newsletters',
    group: 'delegate',
    title: 'Stop newsletters',
    detail: 'Finds the unopened ones. You choose which to stop.',
    button: 'Find them',
    needs: ['mailbox'],
    via: { tools: ['search_threads', 'get_unsubscribe_options', 'unsubscribe_sender'] },
    start: {
      kind: 'ask',
      prompt:
        'List the newsletters from this month that I did not open. I choose the ones to unsubscribe from.',
    },
    base: 9,
  },
];
