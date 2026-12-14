import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  jsonSchema,
  type ModelMessage,
  streamText,
  type UIMessage,
} from 'ai';
import { z } from 'zod';
import { deliverableReview } from '../albatross/deliverable-review';
import { bindInboxTool, type InboxFocus } from '../albatross/inbox-context';
import { formQuestionSchema } from '../albatross/thread-contract';
import { isDeckV2AuthoringEnabled } from '../documents/editor-flags';
import { pausedAssistantRisks } from '../hosted/standing-orders';
import { narrativePrompt } from '../narrative/service';
import { needsYouFlagFor } from '../obligations/contract';
import { aboutUserBlock, listPersonalDetails } from '../personal-details/store';
import { SECURE_ITEM_KINDS } from '../secure/contract';
import { secureStoreEnabledFor } from '../secure/flag';
import { withDeadline } from '../shared/deadline';
import { listMemories } from '../store/memories';
import { TOOLS } from '../tools';
import { documentCreateModelInput } from '../tools/documents';
import { invokeTool, repairToolArgs, toolRisk } from '../tools/registry';
import { agentTool as aiTool } from './agent-tool';
import { APPROVAL_RISKS, approvalConditionMet, approvalSummary, type ToolRisk } from './approval';
import { getAiRequestContext, runWithAiRequestContext } from './context';
import { executeCheckpointedTool, readRecoveryContext, toolExecutionKey } from './execution';
import {
  agentProviderOptions,
  canFailOverAgentRuntime,
  hasPlatformAi,
  maxOutputTokensForFeature,
  recordAgentUsage,
  resolveAgentRuntimes,
} from './gateway';
import { newGenerationCapture, recordFailedModelCall, runWithGenerationCapture } from './generation-cost';
import { describeModelError, redactModelErrorMessage } from './log-error';
import { sanitizeToolPairs } from './message-sanitize';
import { newOperationBatchId } from './operations';
import {
  buildSystemPrompt,
  type ClientPlatform,
  isWebOnlyTool,
  toolGroupsForPlatform,
} from './system-prompt';
import { classifyToolError, stopIfAborted } from './tool-errors';
import {
  activeToolNames,
  ENABLE_TOOLS_NAME,
  enabledGroupsFromMessages,
  enabledGroupsFromSteps,
  enableToolsDescription,
  enableToolsInputSchema,
  enableToolsResult,
  presentationToolGroups,
} from './tool-groups';
import { boundToolResults, toolModelOutput } from './tool-result-cap';
import { resolveToolShape, type ToolShape } from './tool-shapes';
import { agentToolTimeoutMs, withToolTimeout } from './tool-timeout';

/** Search text only, never attachment bytes or opaque tool/image payloads. */
export function narrativeQueryFromContent(content: ModelMessage['content'] | undefined): string {
  return truncateText(
    typeof content === 'string'
      ? content
      : (content || [])
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join(' '),
    240,
  );
}

export async function boundedAgentNarrativeContext(
  userId: string | null | undefined,
  query: string,
  read = narrativePrompt,
  topics?: string[],
  signal?: AbortSignal,
) {
  const contextSignal = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(8000)]);
  return withDeadline(read(userId, query, topics, contextSignal), 8000, 'Agent narrative context').catch(
    () => '',
  );
}

/** Short follow-ups retain their recent subject without admitting attachment bytes. */
export function narrativeQueryFromMessages(messages: ModelMessage[]): string {
  return truncateText(
    messages
      .filter((message) => message.role === 'user')
      .slice(-3)
      .reverse()
      .map((message) => narrativeQueryFromContent(message.content))
      .filter(Boolean)
      .join(' '),
    240,
  );
}

export const AGENT_TOOL_NAMES = new Set([
  'word_document_create',
  'word_document_get',
  'word_document_edit',
  'narrative_search',
  'narrative_task_context',
  'narrative_read',
  'narrative_sources',
  'narrative_changes_since',
  'narrative_record_change',
  'list_accounts',
  'search_threads',
  'corpus_search',
  'content_search',
  'sender_profile',
  'corpus_count',
  'thread_timeline',
  'list_smart_category',
  'get_thread',
  'read_thread',
  'get_message',
  'list_labels',
  'list_attachments',
  'mail_attachment_save',
  'archive_thread',
  'trash_thread',
  'bulk_move_threads',
  'get_unsubscribe_options',
  'unsubscribe_sender',
  'block_sender',
  'mark_read',
  'mark_unread',
  'star',
  'unstar',
  'add_label',
  'remove_label',
  'create_label',
  'mute_thread',
  'snooze_thread',
  'unsnooze_thread',
  'list_snoozed',
  'save_draft',
  'update_draft',
  'delete_draft',
  'list_drafts',
  'schedule_send',
  'cancel_scheduled',
  'list_scheduled',
  'undo_send',
  'list_saved_replies',
  'summarize_thread',
  'triage_thread',
  'draft_reply',
  'bulk_triage',
  'extract_action_items',
  'translate_thread',
  'pre_send_critique',
  'nl_search',
  'remember',
  'recall',
  'personal_details_get',
  'personal_details_save',
  'secure_details_list',
  'needs_you_list',
  'needs_you_done',
  'needs_you_later',
  'needs_you_not_mine',
  'pdf_form_fields',
  'pdf_form_fill',
  'forget',
  'list_memories',
  'calendar_free_busy',
  'calendar_suggest_times',
  'calendar_create_event',
  'calendar_list_calendars',
  'calendar_list_events',
  'calendar_search_events',
  'calendar_count_events',
  'calendar_event_detail',
  'calendar_sync_now',
  'calendar_update_event',
  'calendar_delete_event',
  'calendar_delete_recurring_series',
  'calendar_rsvp_event',
  'calendar_get_primary',
  'calendar_unsubscribe_calendar',
  'list_recent_operations',
  'undo_operation',
  'tasks_list_boards',
  'tasks_get_board',
  'tasks_create_board',
  'tasks_create_card',
  'tasks_update_card',
  'tasks_move_card',
  'tasks_delete_card',
  'tasks_create_column',
  'tasks_rename_column',
  'tasks_delete_column',
  'tasks_rename_board',
  'tasks_delete_board',
  'albatross_apply_intent_plan',
  'albatross_list_approval_queue',
  'albatross_create_project',
  'albatross_list_projects',
  'albatross_create_routine',
  'albatross_list_routines',
  'albatross_set_routine_consent',
  'albatross_run_routine_now',
  'albatross_get_project_pane',
  'albatross_create_sprint',
  'albatross_list_sprints',
  'albatross_get_work_context',
  'albatross_handle_step',
  'albatross_complete_work',
  'albatross_record_progress',
  'albatross_replan_work',
  'albatross_split_work',
  'work_list',
  'albatross_list_add',
  'albatross_metric_log',
  'albatross_capture_work',
  'albatross_start_work',
  'area_list',
  'area_home',
  'area_inbox',
  'watch_mail_reply',
  'propose_mail_agent',
  'mail_agent_desk',
  'mail_follow_ups',
  'stop_mail_follow_up',
  'area_create',
  'area_update_identity',
  'area_archive',
  'area_artifact_set_status',
  'area_add_fact',
  'area_fact_set_status',
  'area_domain_activity',
  'area_discover_context',
  'salvage_context',
  'tasks_add_comment',
  'tasks_attach_link',
  'tasks_attach_file',
  'tasks_attach_calendar_event_link',
  'presentation_plan',
  'document_create',
  'document_list',
  'document_get',
  'document_edit',
  'spreadsheet_capabilities',
  'document_suggest_changes',
  'document_apply_instruction',
  'document_review_slides',
  'document_publish_google',
  'document_export',
  'cloud_file_search',
  'google_file_import',
  'google_document_get',
  'google_document_edit',
  'mcp_search',
  'mcp_connection_status',
  'github_search',
  'slack_search',
  'slack_read_thread',
  'atlassian_search',
  'jira_read_issue',
  'mcp_list_items',
  'mcp_create_task',
  'contact_lookup',
  'expand_alias',
  'browserbase_search',
  'browserbase_fetch',
  'web_research',
  'web_file_save',
  'list_smart_labels',
  'create_smart_label',
  'preview_smart_label',
  'update_smart_label',
  'delete_smart_label',
  'list_smart_rules',
  'create_smart_rule',
  'set_smart_rule_enabled',
  'apply_smart_correction',
  'ui_focus_thread',
  'ui_set_query',
  'ui_open_compose',
  'ui_open_reply',
  'ui_toast',
  'ui_close_bar',
  'ui_switch_account',
  // Display tools (lib/tools/display.ts) — rich tool-ui renderings in chat.
  'show_weather',
  'show_chart',
  'show_stats',
  'show_table',
  'show_code',
  'show_code_diff',
  'show_terminal',
  'show_plan',
  'show_progress',
  'show_citations',
  'show_link_preview',
  'show_image',
  'show_image_gallery',
  'show_video',
  'show_audio',
  'show_map',
  'show_carousel',
  'show_order_summary',
  'show_social_post',
  'show_message_draft',
  'show_email_preview',
]);

type UiStreamWriter = Parameters<Parameters<typeof createUIMessageStream>[0]['execute']>[0]['writer'];

/**
 * The JSON schema the model sees for a registry tool. Regex patterns are
 * dropped: the OpenAI Responses API rejects lookarounds (zod's email pattern
 * has one), and the registry re-validates every call with the real zod schema
 * in invokeTool, so the model-facing schema only needs shape and descriptions.
 */
export function modelInputSchema(input: unknown, validate = false) {
  const schema = (input as z.ZodTypeAny | undefined) ?? z.object({});
  let json: Record<string, unknown>;
  try {
    json = z.toJSONSchema(schema, { unrepresentable: 'any', io: 'input' }) as Record<string, unknown>;
  } catch {
    return schema as any;
  }
  return jsonSchema(stripPatterns(json) as any, {
    validate: validate
      ? (value) => {
          const result = schema.safeParse(value);
          return result.success
            ? { success: true, value: result.data }
            : { success: false, error: result.error };
        }
      : // Without strict checks, the call still reaches the gate, the card, and
        // execute with the args that would run.
        (value) => ({ success: true, value: repairToolArgs(schema, value) as any }),
  });
}

export function stripPatterns<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripPatterns) as T;
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'pattern' && typeof entry === 'string') continue;
    out[key] = stripPatterns(entry);
  }
  return out as T;
}

export interface AgentToolOptions {
  fileReview?: ReturnType<typeof deliverableReview>;
  inboxFocus?: InboxFocus;
  /** Tool groups the chat scope turns on. They are never unloaded. */
  scopeGroups?: readonly string[];
  /** Groups the request text asks for (requestToolGroups). The cap may drop them first. */
  preloadGroups?: readonly string[];
  /** The client that renders this chat. Native clients get no web-only UI tools. */
  clientPlatform?: ClientPlatform;
  /** The user of this run: the deck brief that the agent gets depends on it. */
  userId?: string | null;
  /** Risk classes the user paused in Settings, Standing orders. Those calls change nothing. */
  pausedRisks?: ReadonlySet<ToolRisk>;
  /**
   * The client renders `ask_form` (it sent the `ask_form` capability). An older
   * client would wait forever on a form it cannot show, so it never gets the tool.
   */
  askForm?: boolean;
  /**
   * The client renders `ask_secure_detail` and Passwords and IDs is on for the
   * user. The same reason as askForm: an older client would wait forever.
   */
  askSecureDetail?: boolean;
  /** The user is in LAB86_NEEDS_YOU: enable_tools names the needs_you group. */
  needsYou?: boolean;
}

/** Client capabilities the agent route accepts (AgentRequestBody.clientCapabilities). */
export const CLIENT_CAPABILITIES = ['ask_form', 'ask_secure_detail'] as const;
export type ClientCapability = (typeof CLIENT_CAPABILITIES)[number];

export function normalizeClientCapabilities(value: unknown): Set<ClientCapability> {
  const known = new Set<string>(CLIENT_CAPABILITIES);
  return new Set(
    (Array.isArray(value) ? value : []).filter(
      (entry): entry is ClientCapability => typeof entry === 'string' && known.has(entry),
    ),
  );
}

/** What a call in a paused risk class returns. The model reads it; nothing ran. */
export function pausedToolResult(name: string, risk: ToolRisk) {
  return {
    ok: false,
    status: 'paused_by_user',
    risk,
    message: `The user paused this kind of action in Settings, Standing orders, so ${name} did not run and nothing changed. Tell the user what you would have done, and do not try another tool to do the same thing.`,
  };
}

export function liftToolsForAgent(
  operationBatchId?: string,
  userTimezone?: string,
  presentationSession?: PresentationSession,
  options: AgentToolOptions = {},
): Record<string, any> {
  const fileReview = options.fileReview ?? deliverableReview();
  const inboxFocus = options.inboxFocus;
  const lifted: Record<string, any> = {};
  const rejectedInputs = new Set<string>();
  const clientPlatform = options.clientPlatform ?? 'web';
  const deckV2 = isDeckV2AuthoringEnabled(options.userId);
  for (const [name, t] of Object.entries(TOOLS)) {
    if (!AGENT_TOOL_NAMES.has(name)) continue;
    if (clientPlatform !== 'web' && isWebOnlyTool(name)) continue;
    const risk = toolRisk(t);
    const paused =
      options.pausedRisks?.has(risk) || (risk === 'delegate' && options.pausedRisks?.has('write_self'));
    lifted[name] = aiTool({
      description: t.description,
      // Calls that reach another person or cannot be undone wait for the
      // user's approval. The SDK runs execute only after an approved response
      // for this exact call. Malformed input skips the gate so the model gets
      // the field errors first. A paused class never asks: it runs nothing.
      // The gate reads repaired args: a list sent as JSON text runs as a list.
      ...(APPROVAL_RISKS.has(risk) && !paused
        ? {
            needsApproval: (input: unknown) => {
              const repaired = repairToolArgs(t.input, input ?? {});
              return t.input.safeParse(repaired).success && approvalConditionMet(name, repaired);
            },
          }
        : {}),
      // The agent writes the content, so its schema has no instructions field.
      // It offers the one deck brief that this user's renderer takes.
      inputSchema: modelInputSchema(name === 'document_create' ? documentCreateModelInput(deckV2) : t.input),
      toModelOutput: ({ output }: { output: unknown }) => toolModelOutput(name, output),
      execute: async (args: unknown, options?: { abortSignal?: AbortSignal; toolCallId?: string }) => {
        if (paused) return pausedToolResult(name, risk);
        // A stored call skips the SDK parse on resume. Repair here too, so the
        // checkpoint and the timeout below cover it.
        args = repairToolArgs(t.input, args ?? {});
        if (inboxFocus) {
          const bound = bindInboxTool(inboxFocus, name, args);
          if (!bound.ok) return bound;
          args = bound.args;
        }
        const context = getAiRequestContext();
        if (presentationSession && name === 'document_create' && (args as any)?.kind === 'deck') {
          const stage = nextPresentationCheckpoint(presentationSession);
          if (stage)
            return {
              ok: false,
              status: 'needs_presentation_choices',
              stage,
              message:
                stage === 'cancelled'
                  ? 'The user cancelled this presentation. Do not create it.'
                  : `Call ask_presentation_choices for the ${stage} checkpoint and wait for the user. No file was created.`,
            };
          if (
            deckV2 &&
            (presentationSession.brief || presentationSession.design) &&
            typeof (args as any)?.presentation?.audience !== 'string'
          )
            return {
              ok: false,
              status: 'needs_presentation_brief',
              message:
                'Submit a complete version 2 presentation brief using the confirmed choices and researched storyboard.',
            };
          const checked = t.input.safeParse(args);
          if (typeof (args as any)?.presentation?.audience === 'string' && checked.success) {
            let presentation: ReturnType<typeof applyPresentationChoices>;
            try {
              presentation = applyPresentationChoices(
                (checked.data as any).presentation,
                presentationSession,
              );
            } catch (error) {
              return {
                ok: false,
                status: 'presentation_content_needs_repair',
                message: errorText(error),
                confirmedStoryboard: presentationSession.storyboard,
                confirmedVisuals: presentationSession.visuals,
                nextStep:
                  'Repair the submitted presentation content to match these already-confirmed slides, then retry document_create in this turn. Preserve evidence in notes. The user confirmation is retained; do not ask for the same storyboard again.',
              };
            }
            args = {
              ...(args as object),
              presentation,
              ...(presentationSession.design?.imagery
                ? { artwork: presentationSession.design.imagery === 'paintings' ? 'auto' : 'none' }
                : {}),
            };
          }
        }
        if (presentationSession?.brief && name === 'presentation_plan') {
          args = {
            ...(args as object),
            audience: presentationSession.brief.audience,
            slideCount: presentationSession.brief.contentSlides + presentationSession.brief.sectionBreaks + 2,
            instruction: `${(args as any)?.instruction ?? ''}\nConfirmed presentation choices (honor these): ${JSON.stringify({ brief: presentationSession.brief, design: presentationSession.design })}`,
          };
        }
        const invoke = async (key?: string, abortSignal?: AbortSignal) => {
          stopIfAborted(abortSignal);
          return invokeTool(t, args ?? {}, {
            agent: 'ai',
            userId: context.userId,
            userEmail: context.userEmail,
            userName: context.userName,
            operationBatchId,
            userTimezone,
            presentationChoicesDelegated: presentationSession?.delegate,
            runId: context.runId,
            toolExecutionKey: key,
            inboxSelection: inboxFocus?.selection,
            toolCallId: options?.toolCallId,
            abortSignal,
          });
        };
        // Parse before claiming: malformed arguments must never create an uncertain write.
        const parsed = t.input.safeParse(args ?? {});
        if (!parsed.success) {
          const key = toolExecutionKey(name, args);
          if (rejectedInputs.has(key))
            throw new Error(
              `The same ${name} arguments were already rejected. Correct the reported fields before retrying; no operation ran.`,
            );
          rejectedInputs.add(key);
          return invoke(); // registry emits repairable, audited field feedback
        }
        try {
          const result = await withToolTimeout(
            (signal) =>
              context.runId && context.userId && t.mutating
                ? executeCheckpointedTool(
                    {
                      userId: context.userId,
                      runId: context.runId,
                      name,
                      args: parsed.data,
                      mutating: t.mutating,
                      chatId: context.chatId,
                      signal,
                    },
                    (key) => invoke(key, signal),
                  )
                : invoke(undefined, signal),
            name,
            {
              timeoutMs: agentToolTimeoutMs(name, parsed.data),
              signal: options?.abortSignal,
              mutating: t.mutating,
            },
          );
          const warning = await fileReview.check(name, result as any, (tool, documentId) =>
            lifted[tool].execute({ documentId }, { abortSignal: options?.abortSignal }),
          );
          return warning ? { ...(result as object), reviewWarning: warning } : result;
        } catch (error) {
          console.warn('[agent-tool-error]', {
            runId: context.runId,
            tool: name,
            ...classifyToolError(error, options?.abortSignal),
            error: safeAuthErrorText(error),
          });
          throw error;
        }
      },
    });
  }
  // Human-in-the-loop tools. Deliberately have NO execute: the stream pauses
  // on the tool call until the client renders the form and supplies the
  // answer via addToolResult, after which the agent continues with it.
  lifted.ask_user = aiTool({
    description:
      "Ask the user up to 4 questions at once and WAIT for their answers before continuing. Each question MAY offer 2–6 quick options, but the user can ALWAYS also type a free-text answer — so include options only when there is a clear, finite set of choices, and OMIT options for open-ended questions (times, names, amounts). Set multiSelect: true when several options can apply at once ('which of these?'); the user can then pick multiple (including shift-click ranges). Never pack several distinct questions into one question's options — give each its own entry in `questions`. Reach for this whenever you are unsure, must choose between approaches, or want to offer to dive deeper.",
    inputSchema: z.object({
      questions: z
        .array(
          z.object({
            question: z.string().describe('The question to ask.'),
            options: z
              .array(z.object({ label: z.string(), description: z.string().optional() }))
              .min(2)
              .max(6)
              .optional()
              .describe('Optional 2–6 quick choices. Omit entirely for a free-text question.'),
            multiSelect: z
              .boolean()
              .optional()
              .describe('Allow choosing more than one option (answers arrive comma-separated).'),
            minSelections: z.number().int().min(0).optional().describe('Multi-select only.'),
            maxSelections: z.number().int().min(1).optional().describe('Multi-select only.'),
          }),
        )
        .min(1)
        .max(4)
        .describe('1–4 distinct questions, asked together. Each can be choice-based or free-text.'),
    }),
  });
  // One form with typed fields (docs/albatross-thread.md). Output:
  // FormAnswer { values, save, skipped? }. The agent route saves the bound
  // personal details before the model continues, and adds savedToDetails.
  if (options.askForm)
    lifted.ask_form = aiTool({
      description:
        "Ask the user ONE form and WAIT for the answer. Use it (instead of ask_user) when you need typed fields or several facts at once: a choice that belongs to the user (a date, a time slot, a plan, one of several matches) and any missing personal details, together. For a choice of dates or times, read the calendar first and give each option a calendar note (fit free or conflict). Put the option that matches what the user already said first. For a personal detail, set detailKey (name, email, phone, home_address, emergency_contact, or custom:<slug>) so the form fills it from saved details and offers 'Save to my details'. Call personal_details_get first and ask only for what is missing or unconfirmed. If you found a value (for example in an email signature), put it in value with valueSource. Never ask for passwords, codes, card numbers, or ID numbers.",
      inputSchema: formQuestionSchema,
    });
  // Ask the user to add a sign-in, an ID, a date of birth, or a key to
  // Passwords and IDs (docs/albatross-secure-store.md). The card opens a
  // private sheet; the value goes from the sheet to the store and never
  // through the chat. Output: { saved: true, itemId } | { skipped: true }.
  if (options.askSecureDetail)
    lifted.ask_secure_detail = aiTool({
      description:
        'Ask the user to add a sign-in, an ID number, their date of birth, or an API key to Passwords and IDs, and WAIT. The card opens a private sheet that you never see. Use it when a task needs an item that is not saved (check secure_details_list first). Give the site for a sign-in or a key, and one plain sentence of reason. The answer is { saved: true, itemId } or { skipped: true }; it never holds the value.',
      inputSchema: z.object({
        kind: z.enum(SECURE_ITEM_KINDS),
        label: z
          .string()
          .max(80)
          .optional()
          .describe('A short name, for example "Chase" or "Driver\'s license".'),
        site: z.string().max(300).optional().describe('The site or API host, for example chase.com.'),
        reason: z.string().min(1).max(300).describe('Why the task needs it, in one plain sentence.'),
      }),
    });
  // A yes/no gate for one consequential action. Renders an approval card and
  // waits. Output: { decision: 'approved' | 'denied' }.
  lifted.ask_approval = aiTool({
    description:
      "Ask the user to approve or deny ONE consequential action before you take it (send on their behalf, delete something, notify attendees). Renders an approval card and WAITS. Use ask_user for open questions; use this only for a binary go/no-go. State exactly what will happen in `description`; add metadata rows for the key facts (recipient, when, how many). Set intent: 'destructive' for irreversible actions.",
    inputSchema: z.object({
      title: z.string().describe("What you want to do, e.g. 'Send the reply to Sam'."),
      description: z.string().optional().describe('One or two sentences on exactly what will happen.'),
      metadata: z
        .array(z.object({ label: z.string(), value: z.string() }))
        .max(6)
        .optional()
        .describe('Key facts as label/value rows.'),
      confirmLabel: z.string().optional().describe("Verb-first, e.g. 'Send it'. Defaults to 'Approve'."),
      denyLabel: z.string().optional().describe("Defaults to 'Cancel'."),
      intent: z.enum(['default', 'destructive']).optional(),
    }),
  });
  // Numeric parameters via sliders. Output: { values: { [sliderId]: number } }.
  lifted.ask_parameters = aiTool({
    description:
      'Ask the user to tune 1–4 NUMERIC parameters with sliders (budget, radius, count, duration) and WAIT for the confirmed values. Give each slider a sensible min/max/step and a starting value. Output arrives as { values: { [id]: number } }.',
    inputSchema: z.object({
      title: z.string().optional(),
      sliders: z
        .array(
          z.object({
            id: z.string().describe('Stable key for the value, e.g. "budget".'),
            label: z.string(),
            min: z.number(),
            max: z.number(),
            step: z.number().positive().optional(),
            value: z.number().describe('Starting value, within min..max.'),
            unit: z.string().optional().describe("e.g. '$', 'mi', 'min'."),
          }),
        )
        .min(1)
        .max(4),
    }),
  });
  // A compact settings form (switches, toggles, selects). Output:
  // { values: { [itemId]: string | boolean } }.
  lifted.ask_preferences = aiTool({
    description:
      'Ask the user to set several related preferences at once in a compact settings panel and WAIT. Items are switches (boolean), toggles (2–4 exclusive options), or selects (5+ options). Use for "how do you want this to behave" batches — notification choices, defaults, filters. Output arrives as { values: { [itemId]: string | boolean } }.',
    inputSchema: z.object({
      title: z.string().optional(),
      items: z
        .array(
          z.discriminatedUnion('type', [
            z.object({
              type: z.literal('switch'),
              id: z.string(),
              label: z.string(),
              description: z.string().optional(),
              defaultChecked: z.boolean().optional(),
            }),
            z.object({
              type: z.literal('toggle'),
              id: z.string(),
              label: z.string(),
              description: z.string().optional(),
              options: z
                .array(z.object({ value: z.string(), label: z.string() }))
                .min(2)
                .max(4),
              defaultValue: z.string().optional(),
            }),
            z.object({
              type: z.literal('select'),
              id: z.string(),
              label: z.string(),
              description: z.string().optional(),
              selectOptions: z.array(z.object({ value: z.string(), label: z.string() })).min(5),
              defaultSelected: z.string().optional(),
            }),
          ]),
        )
        .min(1)
        .max(8),
    }),
  });
  // A guided multi-step choice flow (one question per screen, no free text).
  // Output: { answers: [{ question, response }] } — same shape as ask_user.
  lifted.ask_question_flow = aiTool({
    description:
      'Walk the user through 2–5 guided choice questions ONE STEP AT A TIME (a stepper with progress) and WAIT for all answers. Every step must have 2–6 options — there is NO free-text escape here, so use ask_user instead when an open answer is plausible. Best for setup/configuration sequences where each step is a clean pick.',
    inputSchema: z.object({
      steps: z
        .array(
          z.object({
            title: z.string().describe('The question for this step.'),
            description: z.string().optional(),
            options: z
              .array(z.object({ label: z.string(), description: z.string().optional() }))
              .min(2)
              .max(6),
            multiSelect: z.boolean().optional(),
          }),
        )
        .min(2)
        .max(5),
    }),
  });
  let presentationQuestionPending = false;
  const presentationChoiceSchema = presentationChoiceSchemaForSession(presentationSession).superRefine(
    (_input, ctx) => {
      if (presentationQuestionPending)
        ctx.addIssue({
          code: 'custom',
          message:
            'A presentation question is already awaiting the user. Wait for that answer; do not open another picker.',
        });
    },
  );
  lifted[PRESENTATION_CHOICE_TOOL] = aiTool({
    description:
      'Guide presentation creation with CUSTOM VISUAL PICKERS and WAIT. Use the same presentationId across brief (audience, purpose, sources, content-slide count, section breaks and detail), design (8 theme previews, 6 font previews and optional design notes), and storyboard (every proposed slide with grounded chart/table data and meaningful alternative visual choices). Mix relevant artwork, user-provided images, and data visuals as needed; never ask the user to choose a single imagery category for the deck. Prefill only what the user already specified. Gather evidence between brief and design; call presentation_plan and execute its research/calculations before storyboard. Storyboard must include the complete cover/content/divider/close sequence matching their counts. Supply real chart/table data and source references; never fabricate preview data. Continue only after the user submits. A revise result means adjust and ask again; cancel means stop. Explicit delegation may skip later questions.',
    // Client tools have no invokeTool validation. Validate here so SDK tool-error
    // results reach the model for repair instead of stranding an unusable card.
    inputSchema: modelInputSchema(presentationChoiceSchema, true),
    onInputAvailable: () => {
      // Serial SDK validation rejects a second card in the same response.
      // Only submitted user results can change confirmed choices/delegation.
      presentationQuestionPending = true;
    },
  });
  // On-demand tool groups (lib/ai/tool-groups.ts). The call itself is the
  // signal: prepareStep reads enable_tools calls from earlier steps and widens
  // the active set for the next one.
  const requestedGroups: string[] = [];
  lifted[ENABLE_TOOLS_NAME] = aiTool({
    description: enableToolsDescription(
      toolGroupsForPlatform(clientPlatform, { needsYou: options.needsYou }),
    ),
    inputSchema: enableToolsInputSchema,
    execute: async ({ groups }: { groups: string[] }) => {
      const result = enableToolsResult(groups, {
        allToolNames: Object.keys(lifted),
        scopeGroups: options.scopeGroups ?? [],
        earlier: [...(options.preloadGroups ?? []), ...requestedGroups],
        needsYou: options.needsYou,
      });
      requestedGroups.push(...groups);
      return result;
    },
  });
  return lifted;
}

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'Tool call failed';
  }
}

// Auth-failure diagnostics can carry bearer tokens or submitted key material —
// non-Error objects stringify request metadata. Redact before logging.
export function safeAuthErrorText(error: unknown): string {
  return errorText(error)
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[REDACTED]')
    .replace(/\bsk-(?:or-v1-|ant-)?[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_API_KEY]');
}

export function isRecoverableAgentProviderError(error: any): boolean {
  const message = String(error?.message || error || '');
  const statusCode = Number(error?.statusCode ?? error?.status ?? error?.response?.status);
  const responseBody = String(error?.responseBody || '');
  const looksLikeProviderError =
    error?.provider ||
    error?.statusCode !== undefined ||
    error?.responseBody ||
    error?.isRetryable !== undefined;
  return (
    (/invalid json response|could not parse response/i.test(message) && looksLikeProviderError) ||
    (/unexpected end of json|unexpected token/i.test(message) && responseBody) ||
    statusCode === 429 ||
    statusCode >= 500 ||
    /provider returned error|temporarily unavailable|rate.?limit/i.test(responseBody)
  );
}

// A rejected/missing API key is NOT a transient provider hiccup — retrying or
// falling back can't fix it, and routing it through providerFailureResult hides
// the real problem behind "malformed response". Detect it so we can tell the
// user exactly what to do.
export function isAuthError(error: any): boolean {
  const statusCode = Number(error?.statusCode ?? error?.status ?? error?.response?.status);
  const haystack = `${error?.message || ''} ${error?.responseBody || ''}`.toLowerCase();
  const hasAuthSignal =
    /invalid api key|incorrect api key|invalid_api_key|no auth credentials|unauthorized|authentication (failed|error)|missing.*api key|api key.*(missing|invalid|expired)/.test(
      haystack,
    );
  // 401 is unambiguously auth. A bare 403 is NOT — it can mean model access,
  // billing/project limits, policy, or region — so only treat 403 as an auth
  // failure when the message also looks like a key problem.
  return statusCode === 401 || hasAuthSignal;
}

function authFailureResult(error: any) {
  const text =
    'Your model provider rejected the API key. Open Settings, then Intelligence, and enter a valid OpenRouter, OpenAI, or Anthropic key. Then continue.';
  console.error('[ai] auth failure:', describeModelError(error));
  return {
    text,
    finishReason: 'stop',
    steps: [{ stepNumber: 0, content: [{ type: 'text', text }] }],
  };
}

function providerFailureResult(error: any) {
  const text = /invalid json response/i.test(String(error?.message || ''))
    ? 'The model provider sent a malformed response after the request started, so I could not give a reliable final answer. Check whether the requested change is already in place, and retry only if it is missing.'
    : 'The model provider failed before it finished that request. Retry the last step if the requested change is not visible.';
  // Keep raw provider diagnostics out of the user-facing text; log for triage.
  console.error('[ai] provider failure while finishing request:', describeModelError(error));
  return {
    text,
    finishReason: 'stop',
    steps: [
      {
        stepNumber: 0,
        content: [{ type: 'text', text }],
      },
    ],
  };
}

type UiChunk = { type: string; [key: string]: any };

const TRUNCATED_REPLY_TEXT = 'The reply reached its length limit before it finished. Continue picks it up.';

/** Chunk types that mean the model produced something the user can see. */
const CONTENT_CHUNK_TYPES = new Set([
  'text-delta',
  'reasoning-delta',
  'tool-input-start',
  'tool-input-delta',
  'tool-input-available',
  'tool-input-error',
  'tool-output-available',
  'tool-output-error',
  'tool-output-denied',
  'tool-approval-request',
  'source-url',
  'source-document',
  'file',
]);

export interface ForwardAgentStreamResult {
  /** True once at least one content chunk reached the client. */
  forwarded: boolean;
  /** The provider error captured by the stream, if any. */
  error: unknown;
  /** True when the stream itself threw. Then the promises of the result never settle. */
  thrown?: boolean;
  /** True when text or a tool reached the client. Reasoning alone does not count. */
  replied?: boolean;
  /** True when a tool call got its full input, so its tool may have run. */
  toolStarted?: boolean;
  /** The error chunk, when `holdError` kept it back. The caller writes it unless it hands off. */
  heldError?: UiChunk;
  /** Chunks that close the parts the failed step left open, for a hand-off to the next runtime. */
  closing?: UiChunk[];
}

const REPLY_CHUNK_TYPES = new Set(
  [...CONTENT_CHUNK_TYPES].filter((type) => type !== 'reasoning-delta' && type !== 'tool-input-delta'),
);

function streamErrorChunk(error: unknown): UiChunk {
  return { type: 'error', errorText: redactModelErrorMessage(errorText(error)) };
}

/**
 * Forward one runtime's UI message stream to the client writer.
 *
 * Chunks are held back until the first content chunk, so a runtime that fails
 * before it says anything leaves no trace and the caller can try the next
 * runtime. Once content has been forwarded the stream is committed: a later
 * error waits for the end of the stream, because the SDK starts the next step
 * by itself when the failed step ran all its tools. An error that the SDK did
 * not move past goes to the client, unless `holdError` asks the caller to choose.
 */
export async function forwardAgentStream(
  writer: UiStreamWriter,
  chunks: AsyncIterable<UiChunk>,
  readError: () => unknown = () => undefined,
  resolveShape: ShapeResolver = resolveToolShape,
  timeZone?: string,
  options: { holdError?: boolean; signal?: AbortSignal } = {},
): Promise<ForwardAgentStreamResult> {
  const pending: UiChunk[] = [];
  const calls = new Map<string, { toolName: string; input?: unknown }>();
  let forwarded = false;
  let replied = false;
  let toolStarted = false;
  let stepOpen = false;
  const openParts = new Map<string, UiChunk>();
  let failure: { chunk: UiChunk; error: unknown } | undefined;
  const emit = (chunk: UiChunk) => {
    if (!forwarded && CONTENT_CHUNK_TYPES.has(chunk.type)) {
      forwarded = true;
      for (const held of pending) writer.write(held as any);
      pending.length = 0;
    }
    if (REPLY_CHUNK_TYPES.has(chunk.type)) replied = true;
    if (forwarded) writer.write(chunk as any);
    else pending.push(chunk);
  };
  const noteOpenParts = (chunk: UiChunk) => {
    if (chunk.type === 'start-step') stepOpen = true;
    if (chunk.type === 'finish-step') stepOpen = false;
    if (chunk.type === 'text-start' || chunk.type === 'reasoning-start')
      openParts.set(`${chunk.type}:${chunk.id}`, {
        type: chunk.type === 'text-start' ? 'text-end' : 'reasoning-end',
        id: chunk.id,
      });
    if (chunk.type === 'text-end') openParts.delete(`text-start:${chunk.id}`);
    if (chunk.type === 'reasoning-end') openParts.delete(`reasoning-start:${chunk.id}`);
  };
  try {
    for await (const chunk of chunks) {
      if (chunk.type === 'error') {
        const error = readError() ?? new Error(chunk.errorText);
        if (!forwarded) return { forwarded: false, error };
        failure = { chunk, error };
        continue;
      }
      // The SDK moved past the failure to its next step, so the turn goes on.
      if (chunk.type === 'start-step') failure = undefined;
      noteOpenParts(chunk);
      if (chunk.type === 'tool-input-start' && chunk.toolCallId && chunk.toolName) {
        calls.set(chunk.toolCallId, { toolName: chunk.toolName });
      } else if (chunk.type === 'tool-input-available' && chunk.toolCallId && chunk.toolName) {
        calls.set(chunk.toolCallId, { toolName: chunk.toolName, input: chunk.input });
        toolStarted = true;
      }
      emit(chunk);
      // An approval stop carries the card text beside it, so native clients can
      // say what the call will do. The web chat derives the same summary.
      if (chunk.type === 'tool-approval-request' && chunk.toolCallId) {
        const call = calls.get(chunk.toolCallId);
        if (call)
          emit({
            type: 'data-tool-approval',
            id: chunk.toolCallId,
            data: {
              approvalId: chunk.approvalId,
              toolName: call.toolName,
              ...approvalSummary(call.toolName, call.input, timeZone),
            },
          });
      }
      // Every tool result carries a display shape beside it, so web and native
      // render the same card from the same data without re-deriving it.
      if (chunk.type === 'tool-output-available' && chunk.toolCallId) {
        const call = calls.get(chunk.toolCallId);
        if (!call) continue;
        let shape: ToolShape | null = null;
        try {
          shape = resolveShape(call.toolName, call.input, chunk.output);
        } catch (error) {
          console.warn('[agent] shape resolution failed', { tool: call.toolName, error: errorText(error) });
        }
        if (shape) {
          emit({ type: 'data-tool-shape', id: chunk.toolCallId, data: shape });
        }
      }
    }
  } catch (error) {
    // A broken response body throws here: a lost connection or a stalled provider.
    if (!forwarded) return { forwarded: false, error, thrown: true };
    if (options.signal?.aborted) return { forwarded, error, thrown: true, replied, toolStarted };
    failure = { chunk: streamErrorChunk(error), error };
    if (!options.holdError) writer.write(failure.chunk as any);
    return {
      forwarded,
      error,
      thrown: true,
      replied,
      toolStarted,
      ...(options.holdError ? { heldError: failure.chunk } : {}),
      closing: closingChunks(openParts, stepOpen),
    };
  }
  if (failure && !options.holdError) writer.write(failure.chunk as any);
  return {
    forwarded,
    error: failure?.error,
    replied,
    toolStarted,
    ...(failure && options.holdError ? { heldError: failure.chunk } : {}),
    closing: closingChunks(openParts, stepOpen),
  };
}

function closingChunks(openParts: ReadonlyMap<string, UiChunk>, stepOpen: boolean): UiChunk[] {
  return [...openParts.values(), ...(stepOpen ? [{ type: 'finish-step' }] : [])];
}

export type ShapeResolver = (toolName: string, input: unknown, output: unknown) => ToolShape | null;

function writeTextOnly(writer: UiStreamWriter, id: string, text: string) {
  writer.write({ type: 'start-step' });
  writer.write({ type: 'text-start', id });
  writer.write({ type: 'text-delta', id, delta: text });
  writer.write({ type: 'text-end', id });
  writer.write({ type: 'finish-step' });
}

interface AgentStreamOptions {
  runId?: string;
  userId?: string | null;
  system: string;
  messages: ModelMessage[];
  tools: Record<string, any>;
  /** Tool groups active from the first step (from the chat scope). */
  toolGroups?: string[];
  /** Groups the request text asks for. They count as the oldest enable_tools request. */
  preloadGroups?: string[];
  presentationSession?: PresentationSession;
  timezone?: string;
  signal?: AbortSignal;
}

/**
 * The active tool names for a step: core tools plus the scope groups plus any
 * group the model enabled in an earlier step of this turn. Preloaded groups
 * count as the oldest request, so the cap drops them before a group that the
 * model asked for.
 */
export function activeToolsForStep(
  toolNames: Iterable<string>,
  initialGroups: readonly string[],
  steps: ReadonlyArray<{ content?: unknown }>,
  presentationSession?: PresentationSession,
  preloadGroups: readonly string[] = [],
  needsYou?: boolean,
): string[] {
  const next = presentationSession ? nextPresentationCheckpoint(presentationSession) : 'brief';
  const requested = [...preloadGroups, ...enabledGroupsFromSteps(steps)];
  return activeToolNames(toolNames, requested, initialGroups, { needsYou }).filter(
    (name) =>
      name !== PRESENTATION_CHOICE_TOOL ||
      (!!next && next !== 'cancelled' && !hasPendingPresentationQuestion(steps)),
  );
}

function hasPendingPresentationQuestion(steps: ReadonlyArray<{ content?: unknown }>) {
  return steps.some(
    (step) =>
      Array.isArray(step.content) &&
      step.content.some(
        (part) => part?.type === 'tool-call' && part.toolName === PRESENTATION_CHOICE_TOOL && !part.invalid,
      ),
  );
}

/** A planned deck needs room for research, workbook calculations, composition and verification. */
export function agentStepLimit(steps: ReadonlyArray<{ content?: unknown }>) {
  const presentation = steps.some(
    (step) =>
      Array.isArray(step.content) &&
      step.content.some((part) => part?.type === 'tool-call' && part.toolName === 'presentation_plan'),
  );
  return presentation ? 40 : 20;
}

/** The token usage of the steps that finished before a stream broke. Its totals never settle then. */
function usageOfSteps(steps: readonly any[]) {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const step of steps) {
    inputTokens += Number(step?.usage?.inputTokens) || 0;
    outputTokens += Number(step?.usage?.outputTokens) || 0;
  }
  return inputTokens || outputTokens ? { inputTokens, outputTokens } : undefined;
}

/**
 * The finished steps as history for the next runtime, so it reads their tool
 * results and does not run those tools again. Each step already holds the
 * messages of the steps before it. Reasoning stays behind, because a provider
 * can reject the signed reasoning of another provider.
 */
function handOffMessages(steps: readonly any[]): ModelMessage[] {
  const messages: ModelMessage[] = steps.at(-1)?.response?.messages ?? [];
  const history = messages.map((message) => {
    if (!Array.isArray(message.content)) return message;
    const content = (message.content as any[])
      .filter((part) => part?.type !== 'reasoning')
      .map(({ providerOptions: _providerOptions, ...part }) => part);
    return { ...message, content } as ModelMessage;
  });
  // The partial text of the failed step is already on the screen, and a provider
  // can reject a prompt that ends with an assistant turn.
  while (history.at(-1)?.role === 'assistant') history.pop();
  return history;
}

const HANDOFF_NOTE =
  'The previous model failed during this turn. The tool results above are real, and those calls already ran. Do not run them again. Continue from where they stop.';

/**
 * Run the agent turn as a live stream. Walks the runtime chain: a runtime that
 * fails (or finishes empty) before any content was forwarded is dropped and
 * the next one starts. A runtime that fails after reasoning alone, or after a
 * tool started, also hands off: the next one reads the finished steps, and the
 * checkpoint of each write stops a second run. A failure after text with no
 * tool stays as the error with Continue, because a second answer would follow
 * the visible partial one. Resolves with the completed steps for post-turn work.
 */
async function streamAgentTurn(
  writer: UiStreamWriter,
  options: AgentStreamOptions,
): Promise<{ steps: any[]; failed: boolean; aborted: boolean; finishReason?: string }> {
  const feature = 'agent';
  const runtimes = await resolveAgentRuntimes({ userId: options.userId, speed: 'primary', feature });
  const promptCacheKey = options.userId ? `agent:${options.userId}` : undefined;
  const needsYou = options.userId ? needsYouFlagFor(options.userId) : false;
  let lastError: unknown;
  let messages = options.messages;
  let system = options.system;
  // Steps of runtimes that failed. They count for the step limit and for the loaded tool groups.
  const earlierSteps: any[] = [];
  let handedOff = false;

  for (let index = 0; index < runtimes.length; index += 1) {
    const runtime = runtimes[index];
    const hasNext = index < runtimes.length - 1;
    let streamError: unknown;
    const toolNames = Object.keys(options.tools);
    const initialGroups = options.toolGroups ?? [];
    const finishedSteps: any[] = [];
    const withEarlier = (steps: readonly any[]) => [...earlierSteps, ...steps];
    // Each step of the turn is one OpenRouter request. The capture keeps their
    // generation ids for the cost of a failed or stopped turn. Later steps
    // start where the stream is read, so the read runs inside the capture too.
    const capture = newGenerationCapture();
    const { outcome, steps, usage, finishReason } = await runWithGenerationCapture(capture, async () => {
      const result = streamText({
        model: runtime.model,
        system,
        messages,
        tools: options.tools,
        activeTools: activeToolsForStep(
          toolNames,
          initialGroups,
          earlierSteps,
          options.presentationSession,
          options.preloadGroups,
          needsYou,
        ),
        prepareStep: ({ steps, messages: stepMessages }) => {
          const bounded = boundToolResults(stepMessages);
          return {
            activeTools: activeToolsForStep(
              toolNames,
              initialGroups,
              withEarlier(steps),
              options.presentationSession,
              options.preloadGroups,
              needsYou,
            ),
            ...(bounded === stepMessages ? {} : { messages: bounded }),
          };
        },
        abortSignal: options.signal,
        // Multi-step flows (fetch a file → store → attach → send) need headroom
        // beyond the old 6-step cap.
        stopWhen: ({ steps }) => {
          const all = withEarlier(steps);
          return all.length >= agentStepLimit(all) || hasPendingPresentationQuestion(all);
        },
        // Tiered per-step ceiling (never unbounded → avoids the 65536 reservation
        // that OpenRouter 402s on); leaves room for reasoning + a reply.
        maxOutputTokens: maxOutputTokensForFeature(feature),
        providerOptions: agentProviderOptions(runtime, promptCacheKey),
        onStepFinish: (step) => {
          finishedSteps.push(step);
        },
        onError: ({ error }) => {
          streamError = error;
          console.error('[agent-stream]', {
            runId: options.runId,
            provider: runtime.provider,
            model: runtime.modelName,
            error: describeModelError(error),
          });
        },
      });
      const uiStream = result.toUIMessageStream({
        sendStart: false,
        sendFinish: false,
        sendReasoning: true,
        sendSources: true,
        // This formatter also runs for recoverable tool errors. Only streamText.onError owns fatal state.
        // The text goes to the client: bounded, without model output or keys (CASA S7, S8).
        onError: (error) => redactModelErrorMessage(errorText(error)),
      });
      const outcome = await forwardAgentStream(
        writer,
        uiStream as AsyncIterable<UiChunk>,
        () => streamError,
        resolveToolShape,
        options.timezone,
        { holdError: hasNext, signal: options.signal },
      );
      // A stream that threw leaves the promises below open for good.
      if (outcome.thrown)
        return { outcome, steps: finishedSteps, usage: usageOfSteps(finishedSteps), finishReason: 'error' };
      const steps = await Promise.resolve(result.steps).catch(() => finishedSteps);
      const usage = await Promise.resolve(result.totalUsage).catch(() => undefined);
      const finishReason = await Promise.resolve(result.finishReason).catch(() => 'error');
      return { outcome, steps, usage, finishReason };
    });

    if (outcome.forwarded) {
      const aborted = !!options.signal?.aborted;
      const handOff =
        !aborted &&
        hasNext &&
        !!outcome.error &&
        !isAuthError(outcome.error) &&
        (outcome.toolStarted || !outcome.replied) &&
        canFailOverAgentRuntime(outcome.error, feature, runtime);
      if (handOff) {
        lastError = outcome.error;
        await recordFailedAgentTurn(
          runtime,
          feature,
          usage,
          outcome.error,
          capture.ids,
          errorText(outcome.error),
        );
        console.warn('[agent] runtime failed after content; handing off', {
          runId: options.runId,
          provider: runtime.provider,
          model: runtime.modelName,
          fallback: runtimes[index + 1]?.modelName,
          steps: steps.length,
          error: describeModelError(outcome.error),
        });
        for (const chunk of outcome.closing ?? []) writer.write(chunk as any);
        handedOff = true;
        earlierSteps.push(...steps);
        messages = sanitizeToolPairs([...messages, ...handOffMessages(steps)]);
        if (outcome.toolStarted) {
          // A call in the failed step can still run. Its checkpoint says so.
          const recovery =
            options.runId && options.userId
              ? await readRecoveryContext(options.userId, options.runId).catch(() => '')
              : '';
          system = [options.system, recovery, HANDOFF_NOTE].filter(Boolean).join('\n\n');
        }
        continue;
      }
      if (outcome.heldError) writer.write(outcome.heldError as any);
      if (outcome.error || aborted)
        // A failed or stopped turn records the real cost of its requests.
        await recordFailedAgentTurn(
          runtime,
          feature,
          usage,
          outcome.error ?? options.signal?.reason,
          capture.ids,
          outcome.error ? errorText(outcome.error) : 'The turn was stopped before it finished.',
        );
      else await recordAgentUsage(runtime, feature, usage, true);
      console.info('[agent-run-finish]', {
        runId: options.runId,
        provider: runtime.provider,
        model: runtime.modelName,
        finishReason,
        aborted,
        error: outcome.error ? describeModelError(outcome.error) : undefined,
      });
      return { steps: withEarlier(steps), failed: !!outcome.error, aborted, finishReason };
    }

    lastError = outcome.error ?? new Error(`empty completion (${finishReason})`);
    await recordFailedAgentTurn(
      runtime,
      feature,
      usage,
      lastError,
      capture.ids,
      redactModelErrorMessage(errorText(lastError)),
    );
    if (options.signal?.aborted || isAuthError(lastError)) throw lastError;
    const eligible = outcome.error ? canFailOverAgentRuntime(outcome.error, feature, runtime) : true;
    if (hasNext && eligible) {
      console.warn('[agent] runtime produced nothing; trying fallback', {
        provider: runtime.provider,
        model: runtime.modelName,
        fallback: runtimes[index + 1]?.modelName,
        error: describeModelError(lastError),
      });
      continue;
    }
    // Content of an earlier runtime already reached the client. The turn failed
    // after it, so the client offers Continue, as for a failure after content.
    if (handedOff) {
      writer.write(streamErrorChunk(lastError) as any);
      return { steps: earlierSteps, failed: true, aborted: false, finishReason: 'error' };
    }
    throw lastError;
  }
  throw lastError ?? new Error('No agent runtime available');
}

/** One failed or stopped agent turn, with the real cost of its requests (lib/ai/generation-cost.ts). */
function recordFailedAgentTurn(
  runtime: Awaited<ReturnType<typeof resolveAgentRuntimes>>[number],
  feature: string,
  usage: any,
  error: unknown,
  generationIds: readonly string[],
  message: string,
) {
  const hasTokens = Number(usage?.inputTokens) > 0 || Number(usage?.outputTokens) > 0;
  return recordFailedModelCall({
    runtime,
    feature,
    error,
    generationIds,
    message,
    ...(hasTokens ? { usage } : {}),
    record: recordAgentUsage,
  }).catch(() => undefined);
}

export interface AgentRunOpts {
  inboxFocus?: InboxFocus;
  runId?: string;
  /** The chat of this run. Each write checkpoint keeps it, so the next turn can read what ran. */
  chatId?: string;
  messages: ModelMessage[];
  presentationSession?: PresentationSession;
  /** Bias the system prompt with extra context (selected thread, focused account). */
  extraSystem?: string;
  userId?: string | null;
  userEmail?: string | null;
  userName?: string | null;
  /** IANA timezone reported by the client (e.g. America/New_York). */
  userTimezone?: string;
  narrativeTopics?: string[];
  /** Tool groups active from the first step (lib/ai/tool-groups.ts). */
  toolGroups?: string[];
  /** Groups the request text asks for (requestToolGroups). Unlike toolGroups, the cap can drop them. */
  preloadGroups?: string[];
  /** The client that renders this chat (default web). */
  clientPlatform?: ClientPlatform;
  /** What the client can render beyond the base set (normalizeClientCapabilities). */
  clientCapabilities?: ReadonlySet<ClientCapability>;
  signal?: AbortSignal;
}

/**
 * A reply that the server keeps and saves itself (docs/albatross-threads.md,
 * T5): `originalMessages` turns on persistence mode (the reply gets a stable
 * message id, and `onFinish` receives the whole message list), and `keepAlive`
 * reads a copy of the stream on the server, so the reply runs to its end when
 * the browser leaves.
 */
export interface AgentReplyOptions {
  originalMessages?: UIMessage[];
  onFinish?: (event: {
    messages: UIMessage[];
    responseMessage: UIMessage;
    isAborted: boolean;
  }) => Promise<void> | void;
  keepAlive?: boolean;
}

export interface AgentRun {
  /** Completed generation steps, resolved when the stream finishes (empty on failure). */
  steps: Promise<any[]>;
  toUIMessageStreamResponse(options?: AgentReplyOptions): Response;
}

/** Read a stream to its end and drop the data. Errors are ignored: this copy only keeps the reply alive. */
async function drain(stream: ReadableStream<unknown>) {
  const reader = stream.getReader();
  try {
    // Read and drop each chunk: this copy only keeps the reply alive.
    while (!(await reader.read()).done);
  } catch {
    // The reply's own error handling reports failures.
  } finally {
    reader.releaseLock();
  }
}

/** Wall-clock grounding, rounded to the minute so the prompt prefix stays cacheable across steps. */
export function agentTimeContext(timezone: string, now = new Date()): string {
  const rounded = new Date(Math.floor(now.getTime() / 60_000) * 60_000);
  const localNow = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(rounded);
  return `The user's timezone is ${timezone}. The current time there is ${localNow}. When passing ISO timestamps to tools, either include the correct UTC offset for that timezone or pass a naive timestamp (no Z, no offset) — naive timestamps are interpreted in the user's timezone. Never append Z to a local wall-clock time.`;
}

export async function runAgent({
  runId = newOperationBatchId(),
  chatId,
  messages,
  presentationSession,
  extraSystem,
  userId,
  userEmail,
  userName,
  userTimezone,
  narrativeTopics,
  inboxFocus,
  toolGroups,
  preloadGroups,
  clientPlatform = 'web',
  clientCapabilities,
  signal,
}: AgentRunOpts): Promise<AgentRun> {
  const askForm = clientCapabilities?.has('ask_form') ?? false;
  const secureStore = userId ? secureStoreEnabledFor(userId) : false;
  const askSecureDetail = secureStore && (clientCapabilities?.has('ask_secure_detail') ?? false);
  const needsYou = userId ? needsYouFlagFor(userId) : false;
  if (!hasPlatformAi() && !userId) {
    throw new Error(
      'Models are not configured: set OPENROUTER_API_KEY, OPENAI_API_KEY, ANTHROPIC_API_KEY, or sign in and add an API key.',
    );
  }
  const requestContext = { userId, userEmail, userName, runId, chatId, agent: 'ai' as const };
  // A resume is a new request with no steps yet. The groups the model loaded
  // stay loaded, as requests older than this one.
  const preload = [
    ...(preloadGroups ?? []),
    ...presentationToolGroups(presentationSession),
    ...enabledGroupsFromMessages(messages),
  ];
  // Memories are injected at conversation start so remembered facts and
  // preferences are ALWAYS in play — the recall tool remains for ad-hoc
  // lookups, but the agent never starts blind. Memories and narrative context
  // are independent reads, so they run together.
  // One batch id per agent turn: every mutating tool call inside this run
  // records its operation under it, forming a single undoable change-set.
  const operationBatchId = runId;
  const timezone = userTimezone || 'UTC';
  // The user's standing orders decide which risk classes the assistant may use.
  const pausedRisks = userId ? await pausedAssistantRisks(userId) : undefined;
  const tools = liftToolsForAgent(operationBatchId, timezone, presentationSession, {
    userId,
    scopeGroups: toolGroups,
    inboxFocus,
    preloadGroups: preload,
    clientPlatform,
    pausedRisks,
    askForm,
    askSecureDetail,
    needsYou,
  });

  let resolveSteps: (steps: any[]) => void = () => undefined;
  const steps = new Promise<any[]>((resolve) => {
    resolveSteps = resolve;
  });

  return {
    steps,
    toUIMessageStreamResponse(options: AgentReplyOptions = {}) {
      return createUIMessageStreamResponse({
        headers: {
          'x-agent-run-id': runId,
          'x-accel-buffering': 'no',
          'cache-control': 'no-cache, no-transform',
        },
        ...(options.keepAlive
          ? {
              consumeSseStream: ({ stream }: { stream: ReadableStream<string> }) => {
                void drain(stream);
              },
            }
          : {}),
        stream: createUIMessageStream({
          ...(options.originalMessages ? { originalMessages: options.originalMessages } : {}),
          ...(options.onFinish
            ? {
                onFinish: async ({ messages: finished, responseMessage, isAborted }) => {
                  try {
                    await options.onFinish?.({ messages: finished, responseMessage, isAborted });
                  } catch (error) {
                    console.error('[agent] reply save failed', { runId, error: describeModelError(error) });
                  }
                },
              }
            : {}),
          execute: async ({ writer }) => {
            // A new reply gets its time (the Work thread sorts by it). A reply that
            // continues after a form answer keeps the time it started with.
            writer.write(
              messages.at(-1)?.role === 'user'
                ? { type: 'start', messageMetadata: { createdAt: Date.now() } }
                : { type: 'start' },
            );
            let completed: any[] = [];
            const heartbeat = setInterval(
              () => writer.write({ type: 'data-agent-heartbeat', data: { runId }, transient: true }),
              15_000,
            );
            console.info('[agent-run-start]', { runId });
            try {
              const memoryQuery = narrativeQueryFromMessages(messages);
              const [memories, narrative, aboutUser] = await Promise.all([
                userId
                  ? runWithAiRequestContext(requestContext, () => listMemories().catch(() => [])).then(
                      (rows) => rows.slice(0, 30).map((row) => ({ email: row.email, notes: row.notes })),
                    )
                  : Promise.resolve([]),
                boundedAgentNarrativeContext(userId, memoryQuery, narrativePrompt, narrativeTopics, signal),
                // The names of the saved personal details, never their values.
                userId
                  ? listPersonalDetails({ userId, name: userName, email: userEmail })
                      .then(aboutUserBlock)
                      .catch(() => '')
                  : Promise.resolve(''),
              ]);
              signal?.throwIfAborted();
              const base = buildSystemPrompt(
                { name: userName, email: userEmail },
                {
                  memories,
                  clientPlatform,
                  askForm,
                  secureStore,
                  askSecureDetail,
                  needsYou,
                  deckV2: isDeckV2AuthoringEnabled(userId),
                },
              );
              // Static instructions first, per-turn context last: providers cache the
              // shared prefix, so the parts that change every turn sit at the end.
              const choiceContext = presentationSession
                ? `Presentation checkpoint state (authoritative confirmed user choices): ${JSON.stringify({ next: nextPresentationCheckpoint(presentationSession), presentationId: presentationSession.presentationId, brief: presentationSession.brief, design: presentationSession.design, storyboard: presentationSession.storyboard, visuals: presentationSession.visuals, guidance: presentationSession.guidance, delegated: presentationSession.delegate })}\nAsk only the next unanswered checkpoint shown here, once. Never restart the brief or change the presentationId. If next is null, no questions remain: gather any missing evidence, plan, create and visually verify the deck using the saved choices. Delegation remains in force; do not replace a disabled picker with ask_user or prose questions. If next is cancelled, stop presentation creation.`
                : '';
              const system = [
                base,
                extraSystem,
                aboutUser,
                narrative,
                choiceContext,
                agentTimeContext(timezone),
              ]
                .filter(Boolean)
                .join('\n\n');

              const outcome = await runWithAiRequestContext(requestContext, () =>
                streamAgentTurn(writer, {
                  runId,
                  userId,
                  system,
                  messages,
                  tools,
                  toolGroups,
                  preloadGroups: preload,
                  presentationSession,
                  timezone,
                  signal,
                }),
              );
              completed = outcome.steps;
              // A reply cut at the token cap is a failure that Continue can pick up.
              // The web chat offers Continue on the error, and native clients on the reason.
              const truncated = !outcome.aborted && !outcome.failed && outcome.finishReason === 'length';
              if (truncated) writer.write({ type: 'error', errorText: TRUNCATED_REPLY_TEXT });
              writer.write(
                outcome.aborted
                  ? { type: 'abort' }
                  : {
                      type: 'finish',
                      finishReason: truncated ? 'length' : outcome.failed ? 'error' : 'stop',
                    },
              );
            } catch (err: any) {
              if (signal?.aborted) {
                writer.write({ type: 'abort' });
                return;
              }
              // Auth errors get a clear "fix your key" message instead of being
              // masked as a transient failure or thrown as an opaque provider string.
              if (isAuthError(err)) {
                console.warn('[agent] auth error; returning key-fix guidance', describeModelError(err));
                writeTextOnly(writer, 'text-auth', authFailureResult(err).text);
                writer.write({ type: 'finish', finishReason: 'stop' });
              } else if (isRecoverableAgentProviderError(err)) {
                console.warn(
                  '[agent] provider failed after retries; returning text fallback',
                  describeModelError(err),
                );
                writeTextOnly(writer, 'text-provider', providerFailureResult(err).text);
                writer.write({ type: 'finish', finishReason: 'stop' });
              } else {
                throw err;
              }
            } finally {
              clearInterval(heartbeat);
              console.info('[agent-run-end]', {
                runId,
                aborted: !!signal?.aborted,
                completedSteps: completed.length,
              });
              resolveSteps(completed);
            }
          },
          onError: (error) => {
            console.error('[agent]', { runId, error: describeModelError(error) });
            return redactModelErrorMessage(errorText(error));
          },
        }),
      });
    },
  };
}

import {
  applyPresentationChoices,
  nextPresentationCheckpoint,
  PRESENTATION_CHOICE_TOOL,
  type PresentationSession,
  presentationChoiceSchemaForSession,
} from '@/lib/documents/presentation-choices';
import { truncateText } from '../shared/text';
