// Per-step tool selection for the chat agent.
//
// The agent defines more than 200 tools, but a model step should carry far
// fewer: OpenAI's direct Chat Completions API rejects more than 128 tool
// definitions outright, and every definition is prefill the provider bills
// and reads on every step. A CORE set is always active. The rest sits in
// named groups that turn on for the chat scope (a Work or Area context), from
// the words of the request, or when the model asks for them through the
// `enable_tools` tool. The active set never exceeds MAX_ACTIVE_TOOLS. Scope
// groups always stay; when a requested group does not fit, the least recently
// requested group is dropped first, and enable_tools reports what it dropped.
//
// The core set stays small on purpose. A chat turn sends the whole core schema
// on each step, and a test holds a ceiling on its size (tests/tool-groups.test.ts).
// A new rare tool goes in a group, and a tool with a large schema needs a reason
// to be core.

import { z } from 'zod';
import { OPEN_DOCUMENT_CONTEXT } from '../shell/assistant-context';

export const MAX_ACTIVE_TOOLS = 128;
export const ENABLE_TOOLS_NAME = 'enable_tools';

export const TOOL_GROUPS = {
  documents: {
    label: 'Albatross documents, spreadsheets, and decks: create and edit them, and spreadsheet formula help',
    tools: ['document_create', 'document_edit', 'spreadsheet_capabilities'],
  },
  presentations: {
    label: 'Presentation plans and the visual picker questions; load it together with documents',
    tools: ['presentation_plan', 'ask_presentation_choices'],
  },
  work_progress: {
    label:
      'Progress on an existing Albatross Work: read its context, handle a step, record progress, replan, complete, list items, metrics, and projects',
    tools: [
      'albatross_get_work_context',
      'albatross_handle_step',
      'albatross_record_progress',
      'albatross_replan_work',
      'albatross_complete_work',
      'albatross_list_add',
      'albatross_metric_log',
      'albatross_list_projects',
    ],
  },
  personal_forms: {
    label: 'Personal details (read and save) and ask_form, one form with typed fields',
    tools: ['personal_details_get', 'personal_details_save', 'ask_form'],
  },
  connectors: {
    label: 'Connected tools: GitHub, Granola, Bitbucket, and other linked sources, and a task from an item',
    tools: ['mcp_search', 'mcp_list_items', 'mcp_create_task', 'mcp_connection_status', 'github_search'],
  },
  display_data: {
    label: 'Data and source cards: chart, stats, progress tracker, citations, and link preview',
    tools: ['show_chart', 'show_stats', 'show_progress', 'show_citations', 'show_link_preview'],
  },
  projects_routines: {
    label: 'Albatross projects, sprints, routines, approvals, and intent plans',
    tools: [
      'albatross_apply_intent_plan',
      'albatross_list_approval_queue',
      'albatross_create_project',
      'albatross_create_routine',
      'albatross_list_routines',
      'albatross_set_routine_consent',
      'albatross_run_routine_now',
      'albatross_get_project_pane',
      'albatross_create_sprint',
      'albatross_list_sprints',
      'albatross_split_work',
    ],
  },
  mail_follow_up: {
    label:
      'Read an Area inbox and manage background reply watches or propose recurring inbox agents and trackers',
    tools: [
      'propose_mail_agent',
      'mail_agent_desk',
      'area_inbox',
      'watch_mail_reply',
      'mail_follow_ups',
      'stop_mail_follow_up',
    ],
  },
  areas: {
    label: 'Area identity, facts, artifact status, and discovery',
    tools: [
      'area_create',
      'area_update_identity',
      'area_archive',
      'area_artifact_set_status',
      'area_add_fact',
      'area_fact_set_status',
      'area_domain_activity',
      'area_discover_context',
    ],
  },
  smart_labels: {
    label: 'Smart labels, rules, classification corrections, and mail in one smart category',
    tools: [
      'list_smart_category',
      'list_smart_labels',
      'create_smart_label',
      'preview_smart_label',
      'update_smart_label',
      'delete_smart_label',
      'list_smart_rules',
      'create_smart_rule',
      'set_smart_rule_enabled',
      'apply_smart_correction',
    ],
  },
  narrative: {
    label: 'Narrative memory search, reads, and change records',
    tools: [
      'narrative_search',
      'narrative_task_context',
      'narrative_read',
      'narrative_sources',
      'narrative_changes_since',
      'narrative_record_change',
    ],
  },
  documents_more: {
    label: 'Document proposals, broad edits, Google publish, and export',
    tools: [
      'document_suggest_changes',
      'document_apply_instruction',
      'document_review_slides',
      'document_publish_google',
      'document_export',
      'word_document_create',
      'word_document_get',
      'word_document_edit',
    ],
  },
  board_admin: {
    label:
      'Task board and column administration, card deletion, and files, links, and calendar events on cards',
    tools: [
      'tasks_delete_card',
      'tasks_attach_file',
      'tasks_attach_link',
      'tasks_attach_calendar_event_link',
      'tasks_create_board',
      'tasks_rename_board',
      'tasks_delete_board',
      'tasks_create_column',
      'tasks_rename_column',
      'tasks_delete_column',
    ],
  },
  calendar_admin: {
    label: 'Calendar event counts, sync, primary lookup, series deletion, and unsubscribe',
    tools: [
      'calendar_count_events',
      'calendar_sync_now',
      'calendar_get_primary',
      'calendar_delete_recurring_series',
      'calendar_unsubscribe_calendar',
    ],
  },
  mail_more: {
    label:
      "Scheduled send list and cancel, snoozed mail list, undo send, the user's saved replies, bulk archive or trash",
    tools: [
      'bulk_move_threads',
      'list_saved_replies',
      'list_scheduled',
      'cancel_scheduled',
      'list_snoozed',
      'undo_send',
    ],
  },
  mail_insight: {
    label:
      'Natural-language mail search, bulk triage, translation, draft critique, action items, thread timeline',
    tools: [
      'nl_search',
      'bulk_triage',
      'translate_thread',
      'pre_send_critique',
      'extract_action_items',
      'thread_timeline',
    ],
  },
  mail_admin: {
    label:
      'Label creation, thread mute, unsubscribe and block sender, memory list and delete, alias expansion',
    tools: [
      'create_label',
      'mute_thread',
      'get_unsubscribe_options',
      'unsubscribe_sender',
      'block_sender',
      'list_memories',
      'forget',
      'expand_alias',
    ],
  },
  cloud_files: {
    label: 'Google Drive and OneDrive file search, Google document reads and edits, and file import',
    tools: ['cloud_file_search', 'google_document_get', 'google_document_edit', 'google_file_import'],
  },
  slack: {
    label: 'Slack live search and thread reads across every connected Slack workspace',
    tools: ['slack_search', 'slack_read_thread'],
  },
  atlassian: {
    label: 'Jira and Confluence live search and Jira issue reads across every connected Atlassian site',
    tools: ['atlassian_search', 'jira_read_issue'],
  },
  ui_extras: {
    label: 'Web app toast notices, mailbox account switch, and closing the assistant bar',
    tools: ['ui_toast', 'ui_switch_account', 'ui_close_bar'],
  },
  display_code: {
    label: 'Code cards: a code block, a code diff, and terminal output',
    tools: ['show_code', 'show_code_diff', 'show_terminal'],
  },
  display_media: {
    label: 'Media and place cards: weather, images, video, audio, map, carousel, order summary, social post',
    tools: [
      'show_weather',
      'show_image',
      'show_image_gallery',
      'show_video',
      'show_audio',
      'show_map',
      'show_carousel',
      'show_order_summary',
      'show_social_post',
    ],
  },
  ask_forms: {
    label: 'Structured asks: sliders, preference panels, and multi-step question flows',
    tools: ['ask_parameters', 'ask_preferences', 'ask_question_flow'],
  },
  secure_details: {
    label: 'Passwords and IDs: what is saved (never a value), and a card that asks the user to add one',
    tools: ['secure_details_list', 'ask_secure_detail'],
  },
  pdf_forms: {
    label:
      'PDF forms in Files: save a mail attachment in Files, read the fillable fields, and fill them into a new PDF (a W-9, an application)',
    tools: ['mail_attachment_save', 'pdf_form_fields', 'pdf_form_fill'],
  },
  needs_you: {
    label: 'Needs you: read what the user owes, and mark an item done, later, or not mine',
    tools: ['needs_you_list', 'needs_you_done', 'needs_you_later', 'needs_you_not_mine'],
  },
} as const satisfies Record<string, { label: string; tools: readonly string[] }>;

export type ToolGroupName = keyof typeof TOOL_GROUPS;
export const TOOL_GROUP_NAMES = Object.keys(TOOL_GROUPS) as ToolGroupName[];

const GROUPED_TOOL_NAMES = new Set<string>(TOOL_GROUP_NAMES.flatMap((name) => [...TOOL_GROUPS[name].tools]));
const GROUP_OF_TOOL = new Map<string, ToolGroupName>(
  TOOL_GROUP_NAMES.flatMap((name) => TOOL_GROUPS[name].tools.map((tool) => [tool as string, name] as const)),
);

export function isToolGroupName(value: unknown): value is ToolGroupName {
  return typeof value === 'string' && value in TOOL_GROUPS;
}

/** Every defined tool name that is not in a group is core and always active. */
export function coreToolNames(allToolNames: Iterable<string>): string[] {
  return [...allToolNames].filter((name) => !GROUPED_TOOL_NAMES.has(name));
}

/** Which groups are active for one step, and which requested groups were dropped. */
export interface ToolGroupPlan {
  active: string[];
  groups: ToolGroupName[];
  evicted: ToolGroupName[];
}

/**
 * The active tool names for one step: core, then the scope groups, then the
 * requested groups. Scope groups are never dropped. When the total would pass
 * MAX_ACTIVE_TOOLS, the newest requests that fit stay and older ones drop.
 */
export function planToolGroups(
  allToolNames: Iterable<string>,
  requestedGroups: readonly string[],
  scopeGroups: readonly string[] = [],
  access: { needsYou?: boolean } = {},
): ToolGroupPlan {
  const defined = new Set(allToolNames);
  const core = coreToolNames(defined);
  // A user outside the flag never gets these tools, even when the model asks for the group.
  const allowed = (name: ToolGroupName) => name !== 'needs_you' || access.needsYou !== false;
  const scope = dedupe(scopeGroups.filter(isToolGroupName)).filter(allowed);
  const requested = dedupe(requestedGroups.filter(isToolGroupName))
    .filter((name) => !scope.includes(name))
    .filter(allowed);
  const sizeOf = (name: ToolGroupName) => TOOL_GROUPS[name].tools.filter((tool) => defined.has(tool)).length;
  let budget = MAX_ACTIVE_TOOLS - core.length - scope.reduce((sum, name) => sum + sizeOf(name), 0);
  // Keep the newest requests that fit, walking back from the most recent one.
  const kept: ToolGroupName[] = [];
  const evicted: ToolGroupName[] = [];
  for (let index = requested.length - 1; index >= 0; index -= 1) {
    const name = requested[index];
    const size = sizeOf(name);
    if (size <= budget) {
      kept.unshift(name);
      budget -= size;
    } else evicted.unshift(name);
  }
  const groups = [...scope, ...kept];
  const active = new Set(core);
  for (const name of groups)
    for (const tool of TOOL_GROUPS[name].tools) if (defined.has(tool)) active.add(tool);
  return { active: [...active], groups, evicted };
}

/** The active tool names for one step (see planToolGroups). */
export function activeToolNames(
  allToolNames: Iterable<string>,
  requestedGroups: readonly string[],
  scopeGroups: readonly string[] = [],
  access: { needsYou?: boolean } = {},
): string[] {
  return planToolGroups(allToolNames, requestedGroups, scopeGroups, access).active;
}

function dedupe(names: ToolGroupName[]): ToolGroupName[] {
  const out: ToolGroupName[] = [];
  for (const name of names) {
    const index = out.indexOf(name);
    if (index !== -1) out.splice(index, 1);
    out.push(name);
  }
  return out;
}

/** Groups the chat scope turns on before the first step. They are never unloaded. */
export function initialToolGroups(scope: {
  hasWorkContext?: boolean;
  hasAreaContext?: boolean;
  narrativeEnabled?: boolean;
}): ToolGroupName[] {
  const groups: ToolGroupName[] = [];
  if (scope.narrativeEnabled) groups.push('narrative');
  if (scope.hasAreaContext) groups.push('areas');
  if (scope.hasWorkContext) groups.push('projects_routines', 'work_progress');
  return groups;
}

/** A request for a Word file that a house template makes (lib/documents/templates). */
const TEMPLATE_DOCUMENT_REQUEST =
  /\b(?:invoice|letter|memo)s?\b|\b(?:write|draft|make|create|prepare)\b[^.?!\n]{0,40}\breports?\b/i;
/** A tax form by name. */
const TAX_FORM = /\b(?:w-?9|w-?4|1099)s?\b/i;
/** An action on a form, a PDF, or a mail attachment: fill one in, sign one, or save one. */
const FORM_ACTION =
  /\b(?:fill|fills|filled|complete|sign|save|pull|get)\b[^.?!\n]{0,40}\b(?:forms?|pdfs?|applications?|attachments?)\b/i;

/** A request for an Albatross document or a spreadsheet. */
const DOCUMENT_REQUEST =
  /\b(?:documents?|docs?|reports?|proposals?|one-pagers?|write-?ups?|spreadsheets?|workbooks?|trackers?|xlsx|csv|excel)\b/i;
/** A request for a deck. */
const PRESENTATION_REQUEST = /\b(?:decks?|slides?|slideshows?|presentations?|powerpoint|pptx|pitch)\b/i;
/** The user says that an existing outcome moved. */
const WORK_PROGRESS_REQUEST =
  /\b(?:finished|completed|i(?:'m| am)? done|waiting (?:for|on)|off track|behind schedule|replan)\b/i;
/** A personal detail by name. */
const PERSONAL_DETAIL_REQUEST =
  /\bmy (?:home )?(?:address|phone|phone number|emergency contact|details|info|information)\b/i;
/** A connected source by name. */
const CONNECTOR_REQUEST =
  /\b(?:github|bitbucket|granola|meeting notes?|pull requests?|prs?|repos?|repository)\b/i;
/** A card of numbers or sources. */
const DATA_CARD_REQUEST = /\b(?:charts?|graphs?|plots?|stats|statistics|citations?|cite)\b/i;
/** A question on what the user owes: "What needs my attention?", "What do I owe?". */
const NEEDS_YOU_REQUEST =
  /\b(?:needs?|requires?)\s+my\s+attention\b|\bwhat\s+(?:needs|requires)\s+me\b|\bneeds\s+you\b|\bwhat\s+do\s+i\s+owe\b|\bwaiting\s+on\s+me\b|\bon\s+my\s+plate\b|\bmy\s+obligations\b|\bwhat\s+(?:do|must|should)\s+i\s+(?:need\s+to|have\s+to)\s+(?:do|answer|reply|respond)\b|\bwhat\s+must\s+i\s+do\b/i;

/**
 * Groups that the request text asks for, before the first step: an invoice, a
 * letter, a memo, or a report to write loads documents_more; a tax form, or a form, a PDF, or an
 * attachment to fill, sign, or save loads pdf_forms and personal_forms; a
 * question on what the user owes loads needs_you for a user in its flag; the
 * other patterns above load the group of their name. So these tools are there
 * even when the model does not call enable_tools, and a request for them costs
 * no extra step. The loop treats them as the oldest enable_tools request, so
 * the tool cap drops them first.
 */
export function requestToolGroups(
  text: string | null | undefined,
  scope: { needsYou?: boolean } = {},
): ToolGroupName[] {
  const value = text || '';
  const groups: ToolGroupName[] = [];
  if (TEMPLATE_DOCUMENT_REQUEST.test(value)) groups.push('documents_more');
  if (TAX_FORM.test(value) || FORM_ACTION.test(value)) groups.push('pdf_forms', 'personal_forms');
  if (scope.needsYou && NEEDS_YOU_REQUEST.test(value)) groups.push('needs_you');
  if (DOCUMENT_REQUEST.test(value)) groups.push('documents');
  if (PRESENTATION_REQUEST.test(value)) groups.push('documents', 'presentations');
  if (
    /\b(?:watch|monitor|track|follow[ -]?ups?|notify me|let me know|when .{0,50}repl(?:y|ies)|area inbox|replies am i waiting for|waiting for (?:a )?repl(?:y|ies))\b/i.test(
      value,
    )
  )
    groups.push('mail_follow_up');
  if (WORK_PROGRESS_REQUEST.test(value)) groups.push('work_progress');
  if (PERSONAL_DETAIL_REQUEST.test(value)) groups.push('personal_forms');
  if (CONNECTOR_REQUEST.test(value)) groups.push('connectors');
  if (DATA_CARD_REQUEST.test(value)) groups.push('display_data');
  return dedupe(groups);
}

/** The page context says that the user has a document open, so its tools are one step closer. */
export function pageContextToolGroups(extraSystem: string | null | undefined): ToolGroupName[] {
  return extraSystem?.includes(OPEN_DOCUMENT_CONTEXT) ? ['documents'] : [];
}

/** The groups that a live presentation needs, on every turn until the deck exists. */
export function presentationToolGroups(session: { presentationId?: unknown } | null | undefined) {
  return session?.presentationId ? (['documents', 'presentations'] as ToolGroupName[]) : [];
}

/** Groups the model enabled through `enable_tools` calls in earlier steps, in call order. */
export function enabledGroupsFromSteps(steps: ReadonlyArray<{ content?: unknown }>): ToolGroupName[] {
  const groups: ToolGroupName[] = [];
  for (const step of steps) {
    const content = Array.isArray(step.content) ? step.content : [];
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      const record = part as { type?: string; toolName?: string; input?: { groups?: unknown } };
      if (record.type !== 'tool-call' || record.toolName !== ENABLE_TOOLS_NAME) continue;
      const requested = Array.isArray(record.input?.groups) ? record.input.groups : [];
      for (const name of requested) if (isToolGroupName(name)) groups.push(name);
    }
  }
  return groups;
}

/**
 * Groups in use in recent turns, oldest first: the groups the model loaded, and
 * the groups of the tools it called. A resume is a new request with no steps,
 * so without this each resume starts with a bare core set and pays for one more
 * step to load the same group. Older turns fall out of the window, so a long
 * chat does not keep every group it ever used.
 */
export function enabledGroupsFromMessages(
  messages: ReadonlyArray<{ role?: string; content?: unknown }>,
  turns = 3,
): ToolGroupName[] {
  let first = 0;
  let seen = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role !== 'user') continue;
    seen += 1;
    first = index;
    if (seen === turns) break;
  }
  const groups: ToolGroupName[] = [];
  for (const message of messages.slice(first)) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content as Array<{ type?: string; toolName?: string }>) {
      const group = part?.type === 'tool-call' ? GROUP_OF_TOOL.get(String(part.toolName)) : undefined;
      if (group) groups.push(group);
    }
    groups.push(...enabledGroupsFromSteps([{ content: message.content }]));
  }
  return groups;
}

export const enableToolsInputSchema = z.object({
  groups: z
    .array(z.enum(TOOL_GROUP_NAMES as [ToolGroupName, ...ToolGroupName[]]))
    .min(1)
    .max(4)
    .describe('Tool groups to load for the next steps.'),
});

export function enableToolsDescription(groups: readonly ToolGroupName[] = TOOL_GROUP_NAMES): string {
  const lines = groups.map((name) => `${name}: ${TOOL_GROUPS[name].label}`);
  return `Load an on-demand tool group for the rest of this turn. The core tools are always available; call this first when the task needs one of these groups, then call the loaded tools in your next step. Groups — ${lines.join('; ')}.`;
}

/**
 * The result the model sees after enabling groups. With the full picture
 * (every tool name, the chat's scope groups, and the groups requested before
 * this call), it also reports the groups that no longer fit.
 */
export function enableToolsResult(
  groups: readonly string[],
  context?: {
    allToolNames: Iterable<string>;
    scopeGroups: readonly string[];
    earlier: readonly string[];
    needsYou?: boolean;
  },
) {
  const requested = dedupe(groups.filter(isToolGroupName));
  const plan = context
    ? planToolGroups(context.allToolNames, [...context.earlier, ...requested], context.scopeGroups, {
        needsYou: context.needsYou,
      })
    : null;
  const enabled = plan ? requested.filter((name) => plan.groups.includes(name)) : requested;
  const evicted = plan ? plan.evicted : [];
  const notLoaded = requested.filter((name) => evicted.includes(name));
  const denied = context?.needsYou === false ? requested.filter((name) => name === 'needs_you') : [];
  // Groups this call pushed out: loaded before it, not loaded after it.
  const before = context
    ? planToolGroups(context.allToolNames, context.earlier, context.scopeGroups, {
        needsYou: context.needsYou,
      }).groups
    : [];
  const dropped = evicted.filter((name) => before.includes(name) && !requested.includes(name));
  const parts = [
    enabled.length
      ? `Loaded ${enabled.join(', ')}. Those tools are available from the next step.`
      : requested.length
        ? ''
        : 'No known groups were requested.',
    notLoaded.length ? `Could not load ${notLoaded.join(', ')}: the tool limit is full.` : '',
    denied.length ? `Could not load ${denied.join(', ')}: not available for this user.` : '',
    dropped.length
      ? `Unloaded ${dropped.join(', ')} to make room; enable ${dropped.length > 1 ? 'them' : 'it'} again if you still need it.`
      : '',
  ];
  return {
    ok: true,
    enabled,
    tools: enabled.flatMap((name) => [...TOOL_GROUPS[name].tools]),
    evicted,
    summary: parts.filter(Boolean).join(' '),
  };
}

/** The prompt paragraph that tells the model which groups exist. */
export function toolGroupsPromptLine(groups: readonly ToolGroupName[] = TOOL_GROUP_NAMES): string {
  return `- A core tool set is always loaded. These groups load on demand through enable_tools: ${groups.join(', ')}. When a request needs one (an Albatross document, a spreadsheet, or a deck, progress on an existing Work, personal details or a typed form, GitHub or Granola, a chart or citations, smart labels, board or column admin, project routines, Area facts, a Word invoice, letter, memo, or report from a template, a PDF form to fill or a mail attachment to save in Files, document publishing or export, Drive or Google document files, code or media cards, structured asks, a toast or closing the bar), call enable_tools with the group first, in the same step as any independent lookups, then use the loaded tools. When this prompt names a tool that you do not have yet, its group holds it.`;
}
