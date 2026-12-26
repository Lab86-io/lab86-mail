import { defineSchema, defineTable } from 'convex/server';
import { v } from 'convex/values';
import { contentTables } from './contentSchema';
import { goalRunFields, runArtifactKindValidator, runFileReviewsValidator } from './goalRunSchema';
import { googlePushTables } from './googlePushSchema';
import { narrativeTables } from './narrativeSchema';

export const albatrossSourceRef = v.object({
  kind: v.string(),
  id: v.string(),
  label: v.optional(v.string()),
  accountId: v.optional(v.string()),
  url: v.optional(v.string()),
});

// The horizon of one Work. Dormant Work stays out of Today and out of every
// conductor pass until `notBefore` passes or the user moves it to "now".
export const albatrossHorizonValidator = v.object({
  kind: v.union(v.literal('now'), v.literal('later'), v.literal('someday')),
  // Epoch ms. The Work is dormant while now < notBefore.
  notBefore: v.optional(v.number()),
  // Epoch ms. A soft target date. Shown, never enforced.
  by: v.optional(v.number()),
  // The user's own words, for example "after the wedding".
  label: v.optional(v.string()),
  // Set once when the wake nudge fired.
  wokeAt: v.optional(v.number()),
});

// The shape of one Work. Mirrors `WORK_SHAPES` in `lib/albatross/work-shape.ts`.
export const albatrossWorkShapeValidator = v.union(
  v.literal('quick'),
  v.literal('list'),
  v.literal('project'),
  v.literal('practice'),
  v.literal('decision'),
  v.literal('monitor'),
  v.literal('recurring'),
);

// One item on a list-shaped Work. Items have no steps and no proof.
export const albatrossListItemValidator = v.object({
  id: v.string(),
  text: v.string(),
  done: v.boolean(),
  addedAt: v.number(),
  doneAt: v.optional(v.number()),
});

// The number a practice tracks. The entries live in `albatrossMetricEntries`.
export const albatrossMetricValidator = v.object({
  name: v.string(),
  unit: v.string(),
  target: v.optional(v.number()),
  direction: v.optional(v.union(v.literal('down'), v.literal('up'))),
});

// One milestone on a project-shaped Work. `order` is the rail position.
export const albatrossMilestoneValidator = v.object({
  id: v.string(),
  title: v.string(),
  done: v.boolean(),
  doneAt: v.optional(v.number()),
  order: v.number(),
});

// Nylas contact sources. Mirrors CONTACT_SOURCES in lib/contacts/model.ts.
export const contactSourceValidator = v.union(
  v.literal('address_book'),
  v.literal('inbox'),
  v.literal('domain'),
);

const albatrossConfirmationRef = v.object({
  kind: v.string(),
  id: v.string(),
  confirmedAt: v.number(),
  confirmedBy: v.optional(v.string()),
  prompt: v.optional(v.string()),
  sourceRefId: v.optional(v.string()),
});

export default defineSchema({
  ...narrativeTables,
  ...contentTables,
  ...googlePushTables,
  mailOutbox: defineTable({
    userId: v.string(),
    key: v.string(),
    status: v.union(
      v.literal('pending'),
      v.literal('sending'),
      v.literal('sent'),
      v.literal('failed'),
      v.literal('cancelled'),
      v.literal('unknown'),
    ),
    fireAt: v.number(),
    undoSeconds: v.number(),
    payloadId: v.optional(v.id('_storage')),
    messageId: v.optional(v.string()),
    // A scheduled send of a direct Google account (Gmail has no scheduled
    // send). The row holds the message until `fireAt` (convex/googleDirect.ts).
    accountId: v.optional(v.string()),
    scheduled: v.optional(v.boolean()),
    updatedAt: v.number(),
  })
    .index('by_user_key', ['userId', 'key'])
    .index('by_user', ['userId'])
    // The held sends of one mailbox: a disconnect cancels them in bounded
    // passes (convex/mailOutbox.ts cancelHeldSends).
    .index('by_user_account_scheduled_status', ['userId', 'accountId', 'scheduled', 'status']),
  agentToolExecutions: defineTable({
    userId: v.string(),
    runId: v.string(),
    key: v.string(),
    toolName: v.string(),
    mutating: v.boolean(),
    // `rejected`: the call said that it did not do the work (`ok: false`), or a
    // typed error proved that a retry is safe. The same args can claim it again.
    status: v.union(
      v.literal('running'),
      v.literal('succeeded'),
      v.literal('rejected'),
      v.literal('failed'),
      v.literal('unknown'),
    ),
    output: v.optional(v.any()),
    error: v.optional(v.string()),
    // Why the call failed, with no personal data (lib/ai/tool-errors.ts).
    errorClass: v.optional(
      v.union(
        v.literal('timeout'),
        v.literal('provider'),
        v.literal('schema'),
        v.literal('aborted'),
        v.literal('other'),
      ),
    ),
    errorCode: v.optional(v.string()),
    // The chat of this run, so the next turn of the chat can read what ran.
    chatId: v.optional(v.string()),
    effect: v.optional(
      v.object({
        documentId: v.string(),
        revision: v.optional(v.number()),
        suggestionId: v.optional(v.string()),
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_run_key', ['userId', 'runId', 'key'])
    .index('by_user_run_created', ['userId', 'runId', 'createdAt'])
    .index('by_user_chat_created', ['userId', 'chatId', 'createdAt'])
    .index('by_user', ['userId']),
  // Deployment-wide operator settings (not per user), e.g. the selected mail classifier.
  deploymentSettings: defineTable({
    key: v.string(),
    value: v.any(),
    updatedAt: v.number(),
    updatedBy: v.optional(v.string()),
  }).index('by_key', ['key']),

  users: defineTable({
    clerkUserId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_clerk_user_id', ['clerkUserId'])
    .index('by_email', ['email']),

  connectedAccounts: defineTable({
    userId: v.string(),
    accountId: v.string(),
    email: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    status: v.union(v.literal('connected'), v.literal('disconnected'), v.literal('error')),
    displayName: v.optional(v.string()),
    scopes: v.array(v.string()),
    grantId: v.string(),
    lastSyncedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    // When the account last went from `connected` to `error`. The daily
    // dead-account purge deletes the corpus of an account that stays in
    // `error` for 30 days (convex/deadAccounts.ts). A reconnect clears both.
    errorSince: v.optional(v.number()),
    // What set errorSince: the status change itself, or the one-time
    // backfill (deadAccounts:backfillErrorSince) from the last good mail
    // sync or from updatedAt. A reconnect clears it.
    errorSinceSource: v.optional(
      v.union(v.literal('status_change'), v.literal('last_mail_sync'), v.literal('updated_at')),
    ),
    corpusPurgedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_grant', ['grantId'])
    .index('by_status', ['status'])
    .index('by_status_user', ['status', 'userId'])
    .index('by_email', ['email']),

  providerGrants: defineTable({
    userId: v.string(),
    accountId: v.string(),
    provider: v.string(),
    grantId: v.string(),
    email: v.string(),
    accessTokenEncrypted: v.optional(v.string()),
    refreshTokenEncrypted: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    scopes: v.array(v.string()),
    // The Nylas grant of a Google account that now talks to Google directly
    // (grantId `google:<UUID>`). A rollback puts it back. It is destroyed
    // when the user removes the account, or by the owner-run cleanup
    // (scripts/nylas-grant-cleanup.ts), which clears it.
    previousNylasGrantId: v.optional(v.string()),
    // When the account switched from its Nylas grant to the direct grant.
    // The cleanup deletes only the Nylas grants of switches older than a set
    // age. Switches from before this field have no value.
    switchedToGoogleAt: v.optional(v.number()),
    // The Nylas grant that a cleanup run claimed and can delete now. While it
    // is set, previousNylasGrantId is empty, so a rollback cannot use the
    // grant. The run clears it: with nylasGrantRevokedAt after the delete, or
    // back to previousNylasGrantId when the delete fails.
    nylasGrantDeletePending: v.optional(v.string()),
    // When the cleanup deleted the Nylas grant. A rollback is not possible
    // after this time.
    nylasGrantRevokedAt: v.optional(v.number()),
    // Google Cross-Account Protection (convex/googleSecurity.ts). The Google
    // account id (`sub`) of a direct grant: stored at sign-in, and filled on
    // the next token refresh for a grant from before this field.
    googleSub: v.optional(v.string()),
    // The two forms in which a Google `token-revoked` event names a refresh
    // token: a SHA-256 of its first 16 characters, and its double SHA-512
    // hash. Neither form gives the token back.
    refreshTokenPrefixHash: v.optional(v.string()),
    refreshTokenDoubleHash: v.optional(v.string()),
    // Set when Google disabled the account (an `account-disabled` event);
    // cleared by `account-enabled` or a new sign-in.
    securityHoldAt: v.optional(v.number()),
    // The last Google security event that put the connection in "Reconnect
    // needed". A new sign-in clears it.
    securityEvent: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_grant', ['grantId'])
    .index('by_previous_nylas_grant', ['previousNylasGrantId'])
    .index('by_google_sub', ['googleSub'])
    .index('by_refresh_prefix_hash', ['refreshTokenPrefixHash'])
    .index('by_refresh_double_hash', ['refreshTokenDoubleHash']),

  nylasOAuthStates: defineTable({
    state: v.string(),
    userId: v.string(),
    provider: v.string(),
    redirectTo: v.optional(v.string()),
    nativeCallback: v.optional(v.boolean()),
    createdAt: v.number(),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
  })
    .index('by_state', ['state'])
    .index('by_user', ['userId']),

  aiSettings: defineTable({
    userId: v.string(),
    mode: v.union(v.literal('lab86'), v.literal('byok')),
    provider: v.optional(v.union(v.literal('openrouter'), v.literal('openai'), v.literal('anthropic'))),
    model: v.optional(v.string()),
    fastModel: v.optional(v.string()),
    enabled: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_user', ['userId']),

  aiProviderKeys: defineTable({
    userId: v.string(),
    provider: v.union(v.literal('openrouter'), v.literal('openai'), v.literal('anthropic')),
    encryptedKey: v.string(),
    fingerprint: v.string(),
    masked: v.string(),
    validatedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_provider', ['userId', 'provider']),

  aiEntitlements: defineTable({
    userId: v.string(),
    plan: v.union(v.literal('free'), v.literal('byok'), v.literal('pro'), v.literal('admin')),
    status: v.union(
      v.literal('inactive'),
      v.literal('active'),
      v.literal('trialing'),
      v.literal('past_due'),
      v.literal('canceled'),
    ),
    source: v.union(v.literal('manual'), v.literal('clerk')),
    monthlyCredits: v.number(),
    currentPeriodEnd: v.optional(v.number()),
    // The one app-level Pro trial (no card). Set once by ai.grantTrial.
    trialStartedAt: v.optional(v.number()),
    trialEndsAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_user', ['userId']),

  aiUsagePeriods: defineTable({
    userId: v.string(),
    period: v.string(),
    source: v.union(v.literal('lab86'), v.literal('byok')),
    creditsUsed: v.number(),
    calls: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_period_source', ['userId', 'period', 'source'])
    .index('by_user', ['userId'])
    // The loop alarm finds the users with hosted use in the last day.
    .index('by_source_updated', ['source', 'updatedAt']),

  // The loop alarm (lib/ai/cost-alarm.ts): hourly samples of each user's
  // hosted credits for the month, and the UTC day of the last alarm email.
  aiCostWatch: defineTable({
    userId: v.string(),
    samples: v.array(v.object({ at: v.number(), period: v.string(), credits: v.number() })),
    alertDay: v.optional(v.string()),
    alertCredits: v.optional(v.number()),
    alertedAt: v.optional(v.number()),
    updatedAt: v.number(),
  }).index('by_user', ['userId']),

  // The failure alarm (docs/ops-signals.md). One small row for each hour, kind,
  // and shard: counts and a fixed error class, with no user or mail text.
  opsHealthBuckets: defineTable({
    hourStart: v.number(),
    kind: v.string(),
    shard: v.number(),
    ok: v.number(),
    failed: v.number(),
    lastErrorClass: v.optional(v.string()),
    lastFailedAt: v.optional(v.number()),
    lastOkAt: v.optional(v.number()),
  }).index('by_hour_kind_shard', ['hourStart', 'kind', 'shard']),

  // One row for each alarm kind: its recent hours and its open incident. The
  // saved incident is why a restart does not send a mail again.
  opsHealthWatch: defineTable({
    kind: v.string(),
    hours: v.array(v.object({ hour: v.number(), ok: v.number(), failed: v.number() })),
    lastOkAt: v.optional(v.number()),
    incident: v.optional(
      v.object({
        reason: v.union(v.literal('failure_rate'), v.literal('silence')),
        openedAt: v.number(),
        ok: v.number(),
        failed: v.number(),
        errorClass: v.optional(v.string()),
        openedSentAt: v.optional(v.number()),
        recoveredAt: v.optional(v.number()),
        claimedAt: v.optional(v.number()),
      }),
    ),
    updatedAt: v.number(),
  }).index('by_kind', ['kind']),

  // Agent tool calls for each UTC day, tool name, and error class (`none` is a
  // success). A tool name holds no personal data; its args never come here.
  opsToolRollups: defineTable({
    day: v.string(),
    toolName: v.string(),
    errorClass: v.string(),
    count: v.number(),
  }).index('by_day_tool_class', ['day', 'toolName', 'errorClass']),

  // Daily speed histograms for each metric, surface, and form factor
  // (lib/ops/speed.ts). The retention sweep removes rows after 90 days.
  speedRollups: defineTable({
    day: v.string(),
    metric: v.string(),
    surface: v.string(),
    formFactor: v.string(),
    count: v.number(),
    sum: v.number(),
    buckets: v.array(v.number()),
    updatedAt: v.number(),
  }).index('by_key', ['day', 'metric', 'surface', 'formFactor']),

  aiUsageEvents: defineTable({
    userId: v.string(),
    feature: v.string(),
    source: v.union(v.literal('lab86'), v.literal('byok')),
    provider: v.string(),
    model: v.string(),
    promptTokens: v.optional(v.number()),
    completionTokens: v.optional(v.number()),
    totalTokens: v.optional(v.number()),
    estimatedCredits: v.number(),
    ok: v.boolean(),
    error: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_created', ['userId', 'createdAt']),

  mailCorpusThreads: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    providerThreadId: v.string(),
    subject: v.string(),
    fromAddress: v.string(),
    lastDate: v.number(),
    snippet: v.string(),
    labels: v.array(v.string()),
    unread: v.boolean(),
    starred: v.optional(v.boolean()),
    messageCount: v.optional(v.number()),
    // Smart classification is computed at write time (see convex/smart.ts):
    // the full verdict for the UI, plus flattened fields the indexes can key.
    smartCategory: v.optional(v.any()),
    smartPrimary: v.optional(v.string()),
    smartCustomKeys: v.optional(v.array(v.string())),
    // SMART_CLASSIFIER_VERSION of the code that wrote the verdict. The backlog
    // cron sorts rows with an older number again.
    smartClassifierVersion: v.optional(v.number()),
    classifiedAt: v.optional(v.number()),
    // Every latest message gets one lightweight Smart Category model verdict.
    // A changed latestMessageId clears the old verdict and reopens llmPending;
    // user rules still win when the stored verdict is merged.
    latestMessageId: v.optional(v.string()),
    llmCategory: v.optional(v.any()),
    llmClassifiedAt: v.optional(v.number()),
    llmClassifiedMessageId: v.optional(v.string()),
    llmPending: v.optional(v.boolean()),
    jev: v.optional(v.any()),
    jevEvidenceMessageIds: v.optional(v.array(v.string())),
    // The latest message of the last stored verdict. A new message does not
    // clear it. Jev reads the newest three messages (IO-1); when this message
    // is among them, the window holds the whole open state of the thread.
    jevAssessedMessageId: v.optional(v.string()),
    jevVersion: v.optional(v.number()),
    jevStatus: v.optional(v.string()),
    jevAttempts: v.optional(v.number()),
    jevRetryAt: v.optional(v.number()),
    jevError: v.optional(v.string()),
    jevLeaseId: v.optional(v.string()),
    jevLeaseUntil: v.optional(v.number()),
    jevNeedsReply: v.optional(v.boolean()),
    jevNeedsAction: v.optional(v.boolean()),
    jevWaiting: v.optional(v.boolean()),
    jevChange: v.optional(v.boolean()),
    jevLastBriefRevision: v.optional(v.string()),
    jevLastBriefChangeId: v.optional(v.string()),
    jevLastBriefAt: v.optional(v.number()),
    // Area routing watermark. Areas are a SPARSE overlay: most threads belong to
    // zero areas, so "has no areaArtifactLinks row" cannot mean "not yet
    // classified" — a zero-area verdict is a real, successful answer. This
    // records which classifier version last ruled on the thread, which is what
    // makes routing both idempotent (don't re-ask) and reclassifiable (a bumped
    // AREA_CLASSIFIER_VERSION makes every thread eligible again).
    areaClassifierVersion: v.optional(v.number()),
    areaClassifiedAt: v.optional(v.number()),
    areaClassifiedMessageId: v.optional(v.string()),
    areaRoutingPending: v.optional(v.boolean()),
    // Failed routing calls for the current message. The sweep waits until
    // areaRetryAt; after 3 failures it records areaError and stops asking.
    areaAttempts: v.optional(v.number()),
    areaRetryAt: v.optional(v.number()),
    areaError: v.optional(v.string()),
    yearMonth: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_lastDate', ['userId', 'lastDate'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_grant', ['grantId'])
    .index('by_account_thread', ['accountId', 'providerThreadId'])
    .index('by_user_account_thread', ['userId', 'accountId', 'providerThreadId'])
    .index('by_user_account_updated', ['userId', 'accountId', 'lastDate'])
    .index('by_user_primary_lastDate', ['userId', 'smartPrimary', 'lastDate'])
    .index('by_user_account_primary_lastDate', ['userId', 'accountId', 'smartPrimary', 'lastDate'])
    // Rail badges: unread-per-category is an indexed range read, never a scan.
    .index('by_user_primary_unread', ['userId', 'smartPrimary', 'unread', 'lastDate'])
    .index('by_user_account_primary_unread', ['userId', 'accountId', 'smartPrimary', 'unread', 'lastDate'])
    .index('by_user_llm_pending', ['userId', 'llmPending', 'lastDate'])
    .index('by_jev_version', ['jevVersion'])
    .index('by_user_jev_reply', ['userId', 'jevNeedsReply', 'lastDate'])
    .index('by_user_jev_action', ['userId', 'jevNeedsAction', 'lastDate'])
    .index('by_user_jev_waiting', ['userId', 'jevWaiting', 'lastDate'])
    .index('by_user_jev_change', ['userId', 'jevChange', 'lastDate'])
    .index('by_user_area_version', ['userId', 'areaClassifierVersion', 'lastDate'])
    .index('by_user_area_pending', ['userId', 'areaRoutingPending', 'lastDate'])
    // Backlog sweep: rows without smartPrimary sort first under undefined.
    .index('by_smart_classifier_version', ['smartClassifierVersion']),

  // Custom smart-label membership (CLS-13). A thread row keeps its label hits
  // in the smartCustomKeys array, and an index cannot key on array members.
  // This table holds one row for each thread and label hit, so a label view
  // and its unread badge are indexed reads over the whole mailbox. Every write
  // of smartCustomKeys calls syncLabelMembership (convex/smart.ts).
  mailLabelMembership: defineTable({
    userId: v.string(),
    accountId: v.string(),
    providerThreadId: v.string(),
    labelKey: v.string(),
    lastDate: v.number(),
    unread: v.boolean(),
    needsAttention: v.optional(v.boolean()),
  })
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_account_thread', ['userId', 'accountId', 'providerThreadId'])
    .index('by_user_label_lastDate', ['userId', 'labelKey', 'lastDate'])
    .index('by_user_label_unread', ['userId', 'labelKey', 'unread', 'lastDate'])
    .index('by_user_account_label_lastDate', ['userId', 'accountId', 'labelKey', 'lastDate'])
    .index('by_user_account_label_unread', ['userId', 'accountId', 'labelKey', 'unread', 'lastDate']),

  mailAgents: defineTable({
    userId: v.string(),
    accountId: v.string(),
    name: v.string(),
    sender: v.string(),
    subject: v.string(),
    instruction: v.string(),
    fields: v.array(v.string()),
    action: v.union(v.literal('reply'), v.literal('task'), v.literal('track'), v.literal('research')),
    status: v.union(v.literal('proposed'), v.literal('active'), v.literal('paused')),
    enabledAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId']),
  mailAgentItems: defineTable({
    userId: v.string(),
    accountId: v.string(),
    agentId: v.id('mailAgents'),
    threadId: v.string(),
    messageId: v.string(),
    sender: v.string(),
    subject: v.string(),
    receivedAt: v.number(),
    updatedAt: v.number(),
    attempts: v.number(),
    runAt: v.optional(v.number()),
    status: v.union(
      v.literal('queued'),
      v.literal('reading'),
      v.literal('ready'),
      v.literal('tracked'),
      v.literal('executing'),
      v.literal('done'),
      v.literal('dismissed'),
      v.literal('failed'),
      v.literal('uncertain'),
      v.literal('outdated'),
      v.literal('skipped'),
    ),
    attention: v.boolean(),
    excerpt: v.optional(v.string()),
    sourceHash: v.optional(v.string()),
    facts: v.optional(
      v.array(
        v.object({
          kind: v.union(
            v.literal('commitment'),
            v.literal('deadline'),
            v.literal('role'),
            v.literal('preference'),
            v.literal('change'),
            v.literal('meeting'),
          ),
          quote: v.string(),
        }),
      ),
    ),
    previous: v.optional(v.object({ messageId: v.string(), values: v.array(v.string()) })),
    resultId: v.optional(v.string()),
    summary: v.optional(v.string()),
    text: v.optional(v.string()),
    values: v.optional(v.array(v.string())),
    receipt: v.optional(v.string()),
    workId: v.optional(v.id('albatrossIntents')),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_agent_sender', ['agentId', 'sender', 'receivedAt'])
    .index('by_agent_thread', ['agentId', 'threadId', 'receivedAt'])
    .index('by_agent_message', ['agentId', 'messageId'])
    .index('by_run', ['runAt'])
    .index('by_user_attention', ['userId', 'attention', 'updatedAt'])
    .index('by_agent_attention', ['agentId', 'attention', 'updatedAt']),
  mailCorpusMessages: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    providerMessageId: v.string(),
    providerThreadId: v.string(),
    subject: v.string(),
    from: v.string(),
    to: v.string(),
    cc: v.optional(v.string()),
    bcc: v.optional(v.string()),
    receivedAt: v.number(),
    snippet: v.string(),
    // Legacy inline bodies. The body split (IO-1) moves them to
    // mailCorpusBodies. The writer and the migration
    // (mailBodies:migrateMessageBodies) clear them. Remove these two fields
    // when the migration is complete in every deployment.
    textBody: v.optional(v.string()),
    htmlBody: v.optional(v.string()),
    // The header line, then a body excerpt (lib/mail/corpus-body.ts). The
    // excerpt starts at excerptAt. Documents from before the split have no
    // excerptAt and a search text of up to 32,000 characters.
    searchText: v.string(),
    excerptAt: v.optional(v.number()),
    // "<text hash>.<html hash>" of the body in mailCorpusBodies; "-" is an
    // absent part. Set on every split document. The writer compares it and
    // writes the body document only when a part changes.
    bodyHash: v.optional(v.string()),
    labels: v.array(v.string()),
    unread: v.optional(v.boolean()),
    starred: v.optional(v.boolean()),
    attachments: v.optional(v.array(v.any())),
    headers: v.optional(v.any()),
    yearMonth: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_received', ['userId', 'receivedAt'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_account_thread', ['accountId', 'providerThreadId'])
    .index('by_user_account_thread_received', ['userId', 'accountId', 'providerThreadId', 'receivedAt'])
    .index('by_account_message', ['accountId', 'providerMessageId'])
    .index('by_user_account_message', ['userId', 'accountId', 'providerMessageId'])
    .index('by_user_account_received', ['userId', 'accountId', 'receivedAt'])
    .searchIndex('by_search_text', {
      searchField: 'searchText',
      filterFields: ['userId', 'accountId', 'grantId', 'provider', 'yearMonth'],
    }),

  // The bodies of mailCorpusMessages (IO-1). One document for each message
  // that has a body. Only the thread reader and the full-message tools read
  // it. See lib/mail/corpus-body.ts.
  mailCorpusBodies: defineTable({
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
    providerThreadId: v.string(),
    // Plain text, at most 32,000 characters.
    textBody: v.optional(v.string()),
    // Full HTML, at most 200,000 characters, so opening a thread never goes
    // to the provider. Absent = not hydrated yet; '' = the message has no HTML.
    htmlBody: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_account_message', ['userId', 'accountId', 'providerMessageId'])
    .index('by_user_account_thread', ['userId', 'accountId', 'providerThreadId']),

  // Mail attachment files in Convex file storage, which encrypts them at rest
  // (convex/mailAttachments.ts, policy in lib/attachments/store-policy.ts).
  // One row for each message attachment. Rows of one user with the same
  // sha256 share one stored file. The file is deleted with its last row.
  mailAttachmentFiles: defineTable({
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
    attachmentId: v.string(),
    filename: v.string(),
    mimeType: v.string(),
    size: v.number(),
    sha256: v.string(),
    storageId: v.id('_storage'),
    createdAt: v.number(),
  })
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_account_message', ['userId', 'accountId', 'providerMessageId', 'attachmentId'])
    .index('by_user_sha256', ['userId', 'sha256'])
    .index('by_storage', ['storageId']),

  // The work queue of mailAttachmentFiles. A `queued` row waits for `dueAt`;
  // a claim leases it and counts the attempt. A `failed` row records a
  // permanent error (or too many attempts), so the queue does not try again.
  mailAttachmentQueue: defineTable({
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
    attachmentId: v.string(),
    filename: v.string(),
    mimeType: v.string(),
    size: v.number(),
    receivedAt: v.number(),
    state: v.union(v.literal('queued'), v.literal('failed')),
    attempts: v.number(),
    dueAt: v.number(),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_account_message', ['userId', 'accountId', 'providerMessageId', 'attachmentId'])
    .index('by_user_state_due', ['userId', 'state', 'dueAt'])
    // The tick scan: one read for each user with queued rows gives the
    // earliest dueAt of that user (convex/mailAttachments.ts usersWithDueWork).
    .index('by_state_user_due', ['state', 'userId', 'dueAt']),

  // One row for each mailbox: how far the queue read the stored mail of the
  // time window. New mail enters the queue when the corpus stores it; this
  // cursor adds the mail that the corpus held before the queue existed.
  mailAttachmentBackfills: defineTable({
    userId: v.string(),
    accountId: v.string(),
    // The Convex page cursor over mailCorpusMessages.by_user_account_received.
    cursor: v.optional(v.string()),
    doneAt: v.optional(v.number()),
    queued: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_user_account', ['userId', 'accountId']),

  // Generic per-user document store backing all server-side app state that
  // previously lived in the single-tenant NeDB files (memories, smart labels,
  // tracked threads, drafts, chat, prefs, caches, ...). `kind` namespaces the
  // record type, `key` is the stable identity within a kind, and `ref` is an
  // optional secondary lookup (e.g. account or threadId).
  userDocs: defineTable({
    userId: v.string(),
    kind: v.string(),
    key: v.string(),
    ref: v.optional(v.string()),
    doc: v.any(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_kind', ['userId', 'kind'])
    .index('by_user_kind_updatedAt', ['userId', 'kind', 'updatedAt'])
    .index('by_user_kind_report_generated', ['userId', 'kind', 'doc.generatedAt'])
    .index('by_user_kind_report_edition_generated', ['userId', 'kind', 'doc.kind', 'doc.generatedAt'])
    .index('by_user_kind_key', ['userId', 'kind', 'key'])
    .index('by_user_kind_ref', ['userId', 'kind', 'ref'])
    .index('by_user_kind_ref_updatedAt', ['userId', 'kind', 'ref', 'updatedAt']),

  // Development-only Albatross fixture records. This intentionally stores the
  // current 0.9 test corpus as typed-by-kind documents so issue #70 can be
  // exercised without locking in issue #71's final area/intent schema.
  albatrossDevRecords: defineTable({
    userId: v.string(),
    kind: v.string(),
    key: v.string(),
    ref: v.optional(v.string()),
    source: v.string(),
    doc: v.any(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_kind', ['userId', 'kind'])
    .index('by_user_kind_key', ['userId', 'kind', 'key'])
    .index('by_user_source', ['userId', 'source']),

  areas: defineTable({
    userId: v.string(),
    externalId: v.optional(v.string()),
    name: v.string(),
    kind: v.string(),
    status: v.union(v.literal('active'), v.literal('archived')),
    description: v.optional(v.string()),
    priority: v.optional(v.number()),
    primaryDomain: v.optional(v.string()),
    faviconUrl: v.optional(v.string()),
    imageUrl: v.optional(v.string()),
    // Preserve the source storage reference used by existing generated area
    // images even when callers consume the resolved imageUrl.
    imageStorageId: v.optional(v.id('_storage')),
    // Every area gets its own task board at creation; archiving the area never
    // deletes the board, and unarchiving reuses it (no duplicates).
    boardId: v.optional(v.id('boards')),
    createdAt: v.number(),
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_kind', ['userId', 'kind'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_user_external', ['userId', 'externalId']),

  areaFacts: defineTable({
    userId: v.string(),
    areaId: v.id('areas'),
    externalId: v.optional(v.string()),
    kind: v.string(),
    value: v.string(),
    status: v.union(
      v.literal('candidate'),
      v.literal('verified'),
      v.literal('rejected'),
      v.literal('superseded'),
    ),
    sourceRefs: v.array(albatrossSourceRef),
    confirmationRefs: v.array(albatrossConfirmationRef),
    supersedesFactId: v.optional(v.id('areaFacts')),
    supersededByFactId: v.optional(v.id('areaFacts')),
    rejectedReason: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    verifiedAt: v.optional(v.number()),
    rejectedAt: v.optional(v.number()),
    supersededAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_area', ['areaId'])
    .index('by_user_area_status', ['userId', 'areaId', 'status'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_kind', ['userId', 'kind'])
    .index('by_user_external', ['userId', 'externalId']),

  areaArtifactLinks: defineTable({
    userId: v.string(),
    areaId: v.id('areas'),
    externalId: v.optional(v.string()),
    artifactKind: v.union(
      v.literal('mailThread'),
      v.literal('calendarEvent'),
      v.literal('task'),
      v.literal('mcpItem'),
      v.literal('intent'),
      v.literal('manual'),
    ),
    artifactId: v.string(),
    accountId: v.optional(v.string()),
    role: v.union(v.literal('primary'), v.literal('secondary'), v.literal('supporting')),
    status: v.union(v.literal('candidate'), v.literal('verified'), v.literal('rejected')),
    confidence: v.optional(v.number()),
    reason: v.optional(v.string()),
    sourceRefs: v.array(albatrossSourceRef),
    confirmationRefs: v.array(albatrossConfirmationRef),
    // Which automatic classifier version produced this link. Absent on links the
    // user authored by hand. Only ever set on automatic decisions, and only
    // those are eligible to be superseded by a newer version — verified /
    // user-confirmed links are authoritative and are never rewritten.
    classifierVersion: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_area', ['areaId'])
    .index('by_user_area', ['userId', 'areaId'])
    .index('by_user_area_status', ['userId', 'areaId', 'status'])
    .index('by_user_area_kind_updatedAt', ['userId', 'areaId', 'artifactKind', 'updatedAt'])
    .index('by_user_area_kind_status_updatedAt', ['userId', 'areaId', 'artifactKind', 'status', 'updatedAt'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_artifact', ['userId', 'artifactKind', 'artifactId'])
    .index('by_user_account_artifact', ['userId', 'accountId', 'artifactKind', 'artifactId'])
    .index('by_user_external', ['userId', 'externalId']),

  areaReindexRuns: defineTable({
    userId: v.string(),
    areaId: v.optional(v.string()),
    status: v.union(v.literal('queued'), v.literal('running'), v.literal('done'), v.literal('error')),
    reason: v.optional(v.string()),
    cursor: v.optional(v.string()),
    scanned: v.number(),
    inserted: v.number(),
    matched: v.number(),
    // Legacy: the count of threads swept into the system Personal area by the
    // old catch-all backfill. Retired with that fallback (#100) and optional so
    // historical run rows still validate; nothing writes it any more.
    personal: v.optional(v.number()),
    // Links retired by the cleanup pass: system Personal fallbacks and weak
    // areaContext-sourced candidates, minus anything the user confirmed.
    retired: v.optional(v.number()),
    skipped: v.number(),
    // Full-corpus work is intentionally coalesced. `pages` gives every run a
    // hard safety budget; changes that arrive while it is running request one
    // follow-up instead of spawning overlapping scans.
    pages: v.optional(v.number()),
    rerunRequestedAt: v.optional(v.number()),
    coalescedInto: v.optional(v.string()),
    error: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_updatedAt', ['userId', 'updatedAt']),

  albatrossProjects: defineTable({
    userId: v.string(),
    externalId: v.optional(v.string()),
    title: v.string(),
    outcome: v.optional(v.string()),
    areaId: v.optional(v.string()),
    status: v.union(v.literal('active'), v.literal('paused'), v.literal('done'), v.literal('archived')),
    sourceIntentId: v.optional(v.string()),
    sourceBatchId: v.optional(v.string()),
    activeSprintId: v.optional(v.id('albatrossSprints')),
    sourceRefs: v.optional(v.array(albatrossSourceRef)),
    createdAt: v.number(),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    completedByWorkId: v.optional(v.string()),
    archivedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_area', ['userId', 'areaId'])
    .index('by_user_external', ['userId', 'externalId'])
    .index('by_user_source_intent', ['userId', 'sourceIntentId'])
    .index('by_user_updatedAt', ['userId', 'updatedAt']),

  // The untouched brain dump that precedes one or more Work items. A capture
  // is preserved even when the splitter produces several albatrossIntents so
  // the user can always recover exactly what they originally unloaded.
  albatrossCaptures: defineTable({
    userId: v.string(),
    rawText: v.string(),
    transcript: v.optional(v.string()),
    source: v.union(v.literal('text'), v.literal('voice'), v.literal('chat'), v.literal('import')),
    status: v.union(v.literal('processing'), v.literal('split'), v.literal('error')),
    workIds: v.array(v.id('albatrossIntents')),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_user_status', ['userId', 'status']),

  // One durable, material question for a Work item. Questions are separate
  // from plan versions so the same active ask can render in Daily Brief, Area,
  // Work detail, notification center, and optional browser PiP.
  albatrossWorkQuestions: defineTable({
    userId: v.string(),
    // Work remains optional for project/routine questions. This table predates
    // generic questions, but is intentionally evolved in place so one ask can
    // render in chat, a living brief, Work, and notifications without copies.
    workId: v.optional(v.id('albatrossIntents')),
    projectId: v.optional(v.id('albatrossProjects')),
    routineId: v.optional(v.id('albatrossRoutines')),
    dedupeKey: v.optional(v.string()),
    legacyQuestionId: v.optional(v.string()),
    kind: v.union(
      v.literal('clarification'),
      v.literal('completion'),
      v.literal('correction'),
      v.literal('checkin'),
      v.literal('consent'),
      v.literal('reflection'),
    ),
    responseKind: v.optional(
      v.union(
        v.literal('text'),
        v.literal('single_select'),
        v.literal('multi_select'),
        v.literal('number'),
        v.literal('boolean'),
      ),
    ),
    prompt: v.string(),
    reason: v.optional(v.string()),
    options: v.optional(
      v.array(
        v.object({
          id: v.string(),
          label: v.string(),
          description: v.optional(v.string()),
        }),
      ),
    ),
    status: v.union(
      v.literal('pending'),
      v.literal('answered'),
      v.literal('dismissed'),
      v.literal('superseded'),
    ),
    answer: v.optional(v.string()),
    answeredOptionId: v.optional(v.string()),
    // A typed form (lib/albatross/thread-contract.ts FormQuestion), checked
    // with zod before it is written. A question without one renders as a
    // one-field form built from prompt and options.
    form: v.optional(v.any()),
    sourceRefs: v.array(albatrossSourceRef),
    metadata: v.optional(v.any()),
    createdAt: v.number(),
    answeredAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_work', ['workId'])
    .index('by_project', ['projectId'])
    .index('by_routine', ['routineId'])
    .index('by_user_dedupe', ['userId', 'dedupeKey'])
    .index('by_user_status_created', ['userId', 'status', 'createdAt'])
    .index('by_user_work_status', ['userId', 'workId', 'status']),

  // A Routine is an explicitly consented recurring behavior attached to a
  // durable Project/Epic. The scheduler materializes durable runs; a retry can
  // never duplicate a task, question, or notification because runKey is stable
  // in the user's local timezone.
  albatrossRoutines: defineTable({
    userId: v.string(),
    projectId: v.id('albatrossProjects'),
    areaId: v.optional(v.id('areas')),
    title: v.string(),
    purpose: v.optional(v.string()),
    kind: v.union(
      v.literal('task'),
      v.literal('checkin'),
      v.literal('task_and_checkin'),
      v.literal('review'),
    ),
    status: v.union(v.literal('proposed'), v.literal('active'), v.literal('paused'), v.literal('archived')),
    consent: v.union(v.literal('proposed'), v.literal('enabled'), v.literal('declined')),
    cadence: v.union(v.literal('daily'), v.literal('weekly'), v.literal('weekdays'), v.literal('custom')),
    daysOfWeek: v.optional(v.array(v.number())),
    localTime: v.string(),
    timezone: v.string(),
    quietHoursStart: v.optional(v.string()),
    quietHoursEnd: v.optional(v.string()),
    taskTemplate: v.optional(
      v.object({
        title: v.string(),
        description: v.optional(v.string()),
        priority: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
      }),
    ),
    questionTemplate: v.optional(
      v.object({
        prompt: v.string(),
        reason: v.optional(v.string()),
        responseKind: v.optional(
          v.union(
            v.literal('text'),
            v.literal('single_select'),
            v.literal('multi_select'),
            v.literal('number'),
            v.literal('boolean'),
          ),
        ),
        options: v.optional(
          v.array(v.object({ id: v.string(), label: v.string(), description: v.optional(v.string()) })),
        ),
      }),
    ),
    notification: v.object({
      enabled: v.boolean(),
      channel: v.union(
        v.literal('in_app'),
        v.literal('web_push'),
        v.literal('email'),
        v.literal('preferred'),
      ),
    }),
    nextRunAt: v.number(),
    lastRunAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_project', ['projectId'])
    .index('by_area', ['areaId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_status_nextRunAt', ['status', 'nextRunAt']),

  albatrossRoutineRuns: defineTable({
    userId: v.string(),
    routineId: v.id('albatrossRoutines'),
    projectId: v.id('albatrossProjects'),
    areaId: v.optional(v.id('areas')),
    runKey: v.string(),
    localDate: v.string(),
    scheduledFor: v.number(),
    status: v.union(
      v.literal('queued'),
      v.literal('running'),
      v.literal('completed'),
      v.literal('skipped'),
      v.literal('error'),
    ),
    taskCardId: v.optional(v.id('cards')),
    questionId: v.optional(v.id('albatrossWorkQuestions')),
    notificationId: v.optional(v.id('albatrossNotifications')),
    error: v.optional(v.string()),
    startedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_routine', ['routineId'])
    .index('by_project', ['projectId'])
    .index('by_routine_runKey', ['routineId', 'runKey']),

  // Source-normalized evidence is the substrate for the personal index. The
  // target is optional: unassigned evidence remains searchable until the user
  // or classifier links it to an Area, Project, Work item, or Routine.
  // One row per shared browser session opened from guided work. The live-view
  // URL is interactive; the replay URL becomes the evidence url when a step
  // verifies inside the session.
  albatrossBrowserSessions: defineTable({
    userId: v.string(),
    workId: v.string(),
    stepKey: v.optional(v.string()),
    stepIdentity: v.optional(v.string()),
    sessionId: v.string(),
    liveViewUrl: v.string(),
    replayUrl: v.string(),
    status: v.union(
      v.literal('starting'),
      v.literal('agent'),
      v.literal('user'),
      v.literal('verifying'),
      v.literal('ended'),
      v.literal('failed'),
    ),
    statusDetail: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    endedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId', 'workId'])
    .index('by_user_session', ['userId', 'sessionId'])
    .index('by_status_created', ['status', 'createdAt']),

  // Step runs: the agent works one plan step, or the whole goal (stepKey
  // 'goal', docs/albatross-goal-runs.md), as far as it can, then hands the
  // user the next action (convex/albatrossStepRuns.ts). The row is both the
  // job (lease, attempts) and the handoff record every client reads.
  albatrossStepRuns: defineTable({
    userId: v.string(),
    workId: v.string(),
    stepKey: v.string(),
    stepIdentity: v.string(),
    stepTitle: v.string(),
    trigger: v.union(v.literal('user'), v.literal('brief'), v.literal('conductor'), v.literal('resume')),
    state: v.union(
      v.literal('queued'),
      v.literal('running'),
      v.literal('handed_off'),
      v.literal('done'),
      v.literal('failed'),
      v.literal('cancelled'),
      // The handoff ended without the runner: the user finished the step or dismissed it.
      v.literal('closed'),
    ),
    active: v.boolean(),
    token: v.optional(v.string()),
    availableAt: v.number(),
    attempts: v.number(),
    parentRunId: v.optional(v.id('albatrossStepRuns')),
    approvalSettledAt: v.optional(v.number()),
    resumeNote: v.optional(v.string()),
    outcome: v.optional(
      v.union(
        v.literal('done'),
        v.literal('ready_for_you'),
        v.literal('your_turn'),
        v.literal('needs_answer'),
        v.literal('stopped'),
      ),
    ),
    summary: v.optional(v.string()),
    // `key` marks an open row: a tool at work (lib/albatross/run-live.ts).
    log: v.array(v.object({ at: v.number(), text: v.string(), key: v.optional(v.string()) })),
    next: v.optional(
      v.object({
        kind: v.union(
          v.literal('review_draft'),
          v.literal('review_document'),
          v.literal('approve'),
          v.literal('sign_in'),
          v.literal('finish_on_page'),
          v.literal('answer'),
          v.literal('do_offline'),
          v.literal('review'),
          v.literal('continue'),
          // A saved ID or date asks before its first use on a new site
          // (docs/albatross-secure-store.md).
          v.literal('allow_secure'),
        ),
        label: v.string(),
        detail: v.string(),
        // The empty fields the user fills in, by short name: the page draws them as blanks.
        blanks: v.optional(v.array(v.string())),
        // The button the user presses after doing it on the page ("I paid").
        doneLabel: v.optional(v.string()),
        // allow_secure: what the run asks to use, and where. No value.
        allow: v.optional(
          v.object({
            itemId: v.string(),
            kind: v.union(
              v.literal('sign_in'),
              v.literal('id_number'),
              v.literal('date_of_birth'),
              v.literal('api_key'),
            ),
            itemLabel: v.string(),
            fieldLabels: v.array(v.string()),
            site: v.string(),
            host: v.string(),
          }),
        ),
        // sign_in: no sign-in is saved for this site, so the block offers to save one.
        saveSignIn: v.optional(v.object({ site: v.string() })),
        // allow_secure: the user's answer, so every device shows it.
        allowAnswer: v.optional(
          v.object({
            scope: v.union(v.literal('once'), v.literal('always'), v.literal('deny')),
            at: v.number(),
          }),
        ),
        target: v.optional(
          v.object({
            kind: v.union(
              v.literal('draft'),
              v.literal('document'),
              v.literal('approval'),
              v.literal('session'),
              v.literal('question'),
              v.literal('url'),
              v.literal('card'),
              v.literal('event'),
              v.literal('secure'),
            ),
            id: v.optional(v.string()),
            url: v.optional(v.string()),
            accountId: v.optional(v.string()),
          }),
        ),
      }),
    ),
    fileReviews: runFileReviewsValidator,
    artifacts: v.array(
      v.object({
        kind: runArtifactKindValidator,
        id: v.optional(v.string()),
        title: v.string(),
        url: v.optional(v.string()),
        accountId: v.optional(v.string()),
      }),
    ),
    // Goal runs (docs/albatross-goal-runs.md): messages, checklist, package.
    ...goalRunFields,
    browserSessionId: v.optional(v.string()),
    // Notes from the user while the run works (docs/albatross-thread.md). The
    // runner reads each note once between model steps and sets readAt.
    // Notes the user sends to the run (docs/albatross-threads.md, T7). `id` is
    // the thread message id, so a client shows one receipt for a note that
    // carries to the next run (T9).
    steer: v.optional(
      v.array(
        v.object({
          at: v.number(),
          text: v.string(),
          readAt: v.optional(v.number()),
          id: v.optional(v.string()),
        }),
      ),
    ),
    budget: v.optional(
      v.object({
        timeMs: v.number(),
        costUsd: v.number(),
        inputTokens: v.number(),
        outputTokens: v.number(),
        calls: v.number(),
        exhausted: v.optional(v.union(v.literal('time'), v.literal('cost'))),
      }),
    ),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
    startedAt: v.optional(v.number()),
    // When the user could first read something from this run. Set once.
    firstVisibleAt: v.optional(v.number()),
    finishedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId', 'workId', 'createdAt'])
    .index('by_user_step', ['userId', 'workId', 'stepIdentity'])
    .index('by_user_active', ['userId', 'active'])
    .index('by_active_available', ['active', 'availableAt']),

  // The small live row of a run at work: its lease and the text the model
  // writes now. A write to the run row re-runs each live query that reads the
  // run (the list, the thread, the Brief). A write here re-runs only `liveText`.
  albatrossStepRunLive: defineTable({
    userId: v.string(),
    runId: v.id('albatrossStepRuns'),
    token: v.string(),
    leaseUntil: v.number(),
    text: v.optional(v.string()),
    textAt: v.optional(v.number()),
  })
    .index('by_run', ['runId'])
    .index('by_lease', ['leaseUntil'])
    .index('by_user', ['userId']),

  // Saved sign-ins: one Browserbase context per user. The context keeps the
  // cookies of sites the user signed in to inside the shared browser. No
  // password passes through Albatross; the row holds only the context id.
  albatrossBrowserContexts: defineTable({
    userId: v.string(),
    contextId: v.string(),
    createdAt: v.number(),
    lastUsedAt: v.number(),
    // The one session that may save cookies back to the context. Browserbase
    // keeps the last writer, so a second live session only reads. The lease
    // ends when that session ends, or at the session lifetime.
    writerToken: v.optional(v.string()),
    writerSessionId: v.optional(v.string()),
    writerUntil: v.optional(v.number()),
  }).index('by_user', ['userId']),

  // Personal details that forms ask for (name, phone, home address, ...), one
  // row for each key (docs/albatross-thread.md). valueEncrypted is the
  // encryptSecret output of { u: userId, k: key, v: value }, so a value only
  // opens for its own row. Only the Next server decrypts; every function in
  // convex/personalDetails.ts needs the server secret.
  // One small row for each Albatross thread (docs/albatross-threads.md): the
  // chat reply that runs on the server (T5), when it last finished, whether it
  // ended with a question, and when the user last looked (T2). The thread list
  // reads these rows and the runs, never the large chat session documents.
  albatrossThreadStates: defineTable({
    userId: v.string(),
    workId: v.string(),
    // Set while a chat reply runs on the server; cleared when it ends.
    answeringSince: v.optional(v.number()),
    answeringTurn: v.optional(v.string()),
    // The newest finished chat reply, and whether it waits for the user (a form, a choice).
    replyAt: v.optional(v.number()),
    replyWaits: v.optional(v.boolean()),
    replyPreview: v.optional(v.string()),
    seenAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_work', ['userId', 'workId']),

  personalDetails: defineTable({
    userId: v.string(),
    key: v.string(),
    valueEncrypted: v.string(),
    source: v.union(v.literal('settings'), v.literal('chat'), v.literal('form')),
    // One step of Undo for a save from the chat or a form: the value before
    // the save (absent when the save created the row), until undoUntil.
    previousEncrypted: v.optional(v.string()),
    previousSource: v.optional(v.union(v.literal('settings'), v.literal('chat'), v.literal('form'))),
    undoUntil: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_key', ['userId', 'key']),

  // Secure details: passwords, ID numbers, dates of birth, and API keys that
  // Albatross uses without a model ever reading them
  // (docs/albatross-secure-store.md). payloadSealed holds the values under a
  // per-item data key; dataKeyWrapped holds that data key under the secure
  // KEK (LAB86_SECURE_KEK, separate from the mail key). Both layers bind
  // userId, itemId, and kind. The field names do not match the mail key
  // rotation's encrypted-field pattern on purpose: scripts/rotate-secure-kek.ts
  // re-wraps these. Only the Next server opens them; every function in
  // convex/secureDetails.ts needs the server secret.
  secureItems: defineTable({
    userId: v.string(),
    // A public random id ("si_…"), bound into the encryption before the row exists.
    itemId: v.string(),
    kind: v.union(
      v.literal('sign_in'),
      v.literal('id_number'),
      v.literal('date_of_birth'),
      v.literal('api_key'),
    ),
    label: v.string(),
    // Registrable domains (sign-ins, IDs) or API hosts (keys).
    sites: v.array(v.string()),
    // "Always for mail to <domain>": registrable mail domains that a filled PDF
    // with this item may go to (docs/albatross-goal-runs.md G5). A separate
    // permission: a mail domain never lets a run type the value on a site,
    // and a site never lets a mail carry it.
    mailDomains: v.optional(v.array(v.string())),
    // Masked hints ("ends 4821") and plain facts (ID type, region). No value.
    hints: v.array(v.object({ field: v.string(), hint: v.string() })),
    facts: v.array(v.object({ name: v.string(), value: v.string() })),
    payloadSealed: v.string(),
    dataKeyWrapped: v.string(),
    kekId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastUsedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_item', ['userId', 'itemId']),

  // "Allow once" answers: one item on one site for one step, for two hours.
  // "Always on this site" adds the site to the item instead.
  secureGrants: defineTable({
    userId: v.string(),
    itemId: v.string(),
    site: v.string(),
    workId: v.string(),
    stepKey: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_item', ['userId', 'itemId'])
    .index('by_expires', ['expiresAt']),

  // "Allow for this send": one item to one mail domain for one send (the
  // outbox key), used one time, 30 minutes at most. The client holds the
  // token; the row keeps its SHA-256 only. "Always for mail to" adds the
  // domain to secureItems.mailDomains instead.
  secureSendGrants: defineTable({
    userId: v.string(),
    itemId: v.string(),
    domain: v.string(),
    sendKey: v.string(),
    tokenHash: v.string(),
    expiresAt: v.number(),
    usedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_item', ['userId', 'itemId'])
    .index('by_user_token', ['userId', 'tokenHash'])
    .index('by_user_send', ['userId', 'sendKey'])
    .index('by_expires', ['expiresAt']),

  // Use history: when an item was used or refused, where, and by which run.
  // Never a value. Kept 90 days (convex/secureDetails.ts pruneUses).
  secureUses: defineTable({
    userId: v.string(),
    itemId: v.string(),
    field: v.optional(v.string()),
    site: v.optional(v.string()),
    host: v.optional(v.string()),
    workId: v.optional(v.string()),
    runId: v.optional(v.string()),
    outcome: v.union(
      v.literal('typed'),
      v.literal('sent'),
      v.literal('downloaded'),
      v.literal('refused_site'),
      v.literal('asked'),
      v.literal('allowed_once'),
      v.literal('allowed_always'),
      v.literal('allowed_send_once'),
      v.literal('allowed_send_always'),
      v.literal('denied'),
    ),
    at: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_item_at', ['userId', 'itemId', 'at'])
    .index('by_at', ['at']),

  // Saved sign-ins that must still be deleted at Browserbase. The row has no
  // userId on purpose: it outlives the account cascade, and an hourly cron
  // retries the remote delete until Browserbase confirms it.
  albatrossContextDeletions: defineTable({
    contextId: v.string(),
    requestedAt: v.number(),
    attempts: v.number(),
    lastError: v.optional(v.string()),
  })
    .index('by_context', ['contextId'])
    .index('by_requested', ['requestedAt']),

  albatrossEvidence: defineTable({
    userId: v.string(),
    targetKind: v.optional(
      v.union(v.literal('area'), v.literal('project'), v.literal('work'), v.literal('routine')),
    ),
    targetId: v.optional(v.string()),
    sourceKind: v.union(
      v.literal('mail_thread'),
      v.literal('calendar_event'),
      v.literal('task'),
      v.literal('chat'),
      v.literal('question_answer'),
      v.literal('area_fact'),
      v.literal('github_issue'),
      v.literal('github_pull_request'),
      v.literal('github_project'),
      v.literal('github_project_item'),
      v.literal('github_commit'),
      v.literal('mcp_item'),
      v.literal('manual'),
      // Evidence an agent observed inside a shared browser session: the page
      // reached its confirmation state, with the session replay as the url.
      v.literal('browser_session'),
      // Proof a step run made: the document, draft, or result the agent
      // produced for the step. It reads as "Noted", never as confirmed.
      v.literal('step_run'),
    ),
    sourceId: v.string(),
    connectionId: v.optional(v.string()),
    accountId: v.optional(v.string()),
    // Evidence can bind to one plan step. The identity survives plan
    // regeneration (lib/albatross/step-progress.ts), so a step keeps its
    // receipts across revisions.
    stepIdentity: v.optional(v.string()),
    title: v.string(),
    summary: v.optional(v.string()),
    url: v.optional(v.string()),
    // What this artifact is claimed to prove, and what it cannot settle.
    // Storing only "email 123" makes an attachment list; storing the claim
    // makes an evidence graph, where one artifact can support several claims
    // and one claim can rest on several artifacts.
    claim: v.optional(v.string()),
    limits: v.optional(v.string()),
    occurredAt: v.number(),
    weight: v.number(),
    confidence: v.number(),
    trust: v.union(
      v.literal('observed'),
      v.literal('inferred'),
      v.literal('confirmed'),
      v.literal('rejected'),
    ),
    dedupeKey: v.string(),
    searchText: v.string(),
    metadata: v.optional(v.any()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_occurredAt', ['userId', 'occurredAt'])
    .index('by_user_target', ['userId', 'targetKind', 'targetId'])
    .index('by_user_source', ['userId', 'sourceKind', 'sourceId'])
    .index('by_user_dedupe', ['userId', 'dedupeKey'])
    .index('by_user_connection', ['userId', 'connectionId'])
    .searchIndex('by_search_text', {
      searchField: 'searchText',
      filterFields: ['userId', 'sourceKind', 'targetKind', 'targetId'],
    }),

  // Cached AI-composed Area document. The full selected-Area canvas is rendered
  // from artifactHtml in an opaque sandbox; the smaller prose fields remain as
  // an honest deterministic fallback while the first artifact is composing or
  // when generation is unavailable. Regeneration preserves the last good HTML.
  albatrossAreaBriefs: defineTable({
    userId: v.string(),
    areaId: v.id('areas'),
    status: v.union(v.literal('generating'), v.literal('ready'), v.literal('error')),
    lede: v.string(),
    summary: v.string(),
    // Older generated area briefs stored their complete artifact here. Keep
    // the field readable while the current brief pipeline moves forward with
    // structured prose; dropping it from the validator blocks every deploy
    // as long as a preserved brief still exists.
    artifactHtml: v.optional(v.string()),
    document: v.optional(v.any()),
    artifactSource: v.optional(v.string()),
    // The structured area pulse (2026-09-03). `prose` is at most 3 sentences.
    // The document and the HTML fallback are rendered from these fields.
    pulse: v.optional(
      v.object({
        lastChange: v.string(),
        nextMove: v.string(),
        openQuestion: v.string(),
        prose: v.string(),
        weekAhead: v.optional(v.string()),
        sinceLastBrief: v.optional(v.string()),
        model: v.optional(v.string()),
      }),
    ),
    pulseUpdatedAt: v.optional(v.number()),
    sourceRefs: v.array(albatrossSourceRef),
    basedOnRevision: v.string(),
    generatedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_area', ['areaId'])
    .index('by_user_area', ['userId', 'areaId'])
    .index('by_user_status', ['userId', 'status']),

  albatrossProjectLinks: defineTable({
    userId: v.string(),
    projectId: v.id('albatrossProjects'),
    artifactKind: v.union(
      v.literal('task'),
      v.literal('calendarEvent'),
      v.literal('mailThread'),
      v.literal('mcpItem'),
      v.literal('intent'),
      v.literal('emailDraft'),
      v.literal('areaFact'),
      v.literal('sprint'),
      v.literal('operationBatch'),
      v.literal('document'),
    ),
    artifactId: v.string(),
    accountId: v.optional(v.string()),
    areaId: v.optional(v.string()),
    role: v.union(v.literal('primary'), v.literal('supporting'), v.literal('evidence')),
    sourceIntentId: v.optional(v.string()),
    operationBatchId: v.optional(v.string()),
    title: v.optional(v.string()),
    url: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_project', ['projectId'])
    .index('by_user_project', ['userId', 'projectId'])
    .index('by_user_artifact', ['userId', 'artifactKind', 'artifactId'])
    .index('by_user_intent', ['userId', 'sourceIntentId'])
    .index('by_user_batch', ['userId', 'operationBatchId']),

  albatrossSprints: defineTable({
    userId: v.string(),
    projectId: v.optional(v.id('albatrossProjects')),
    externalId: v.optional(v.string()),
    title: v.string(),
    goal: v.optional(v.string()),
    cadence: v.union(v.literal('weekly'), v.literal('monthly'), v.literal('custom')),
    status: v.union(v.literal('planned'), v.literal('active'), v.literal('closed'), v.literal('archived')),
    startAt: v.optional(v.number()),
    endAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
    closedAt: v.optional(v.number()),
    archivedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_project', ['userId', 'projectId'])
    .index('by_user_external', ['userId', 'externalId'])
    .index('by_user_updatedAt', ['userId', 'updatedAt']),

  albatrossApprovals: defineTable({
    userId: v.string(),
    kind: v.union(
      v.literal('email_send'),
      v.literal('calendar_invite'),
      v.literal('calendar_rsvp'),
      v.literal('provider_write'),
      v.literal('external_action'),
    ),
    status: v.union(
      v.literal('pending'),
      v.literal('claiming'),
      v.literal('approved'),
      v.literal('rejected'),
      v.literal('undone'),
      v.literal('expired'),
    ),
    title: v.string(),
    detail: v.optional(v.string()),
    areaId: v.optional(v.string()),
    intentId: v.optional(v.string()),
    projectId: v.optional(v.id('albatrossProjects')),
    sprintId: v.optional(v.id('albatrossSprints')),
    operationBatchId: v.optional(v.string()),
    artifactKind: v.optional(v.string()),
    artifactId: v.optional(v.string()),
    toolName: v.string(),
    toolArgs: v.any(),
    result: v.optional(v.any()),
    risk: v.optional(v.string()),
    undoExpiresAt: v.optional(v.number()),
    decidedAt: v.optional(v.number()),
    decisionNote: v.optional(v.string()),
    createdAt: v.number(),
    staleClaimAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_status_created', ['userId', 'status', 'createdAt'])
    .index('by_user_intent', ['userId', 'intentId'])
    .index('by_user_project', ['userId', 'projectId'])
    .index('by_user_batch', ['userId', 'operationBatchId'])
    .index('by_user_updatedAt', ['userId', 'updatedAt']),

  albatrossPlanApplications: defineTable({
    userId: v.string(),
    intentId: v.string(),
    intentText: v.optional(v.string()),
    planId: v.optional(v.string()),
    areaId: v.optional(v.string()),
    projectId: v.optional(v.id('albatrossProjects')),
    operationBatchId: v.string(),
    status: v.union(
      v.literal('applied'),
      v.literal('partially_applied'),
      v.literal('queued'),
      v.literal('undone'),
    ),
    artifacts: v.array(v.any()),
    operationIds: v.array(v.string()),
    pendingApprovalIds: v.array(v.string()),
    unresolvedArtifacts: v.array(v.any()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_intent', ['userId', 'intentId'])
    .index('by_user_project', ['userId', 'projectId'])
    .index('by_user_batch', ['userId', 'operationBatchId'])
    .index('by_user_updatedAt', ['userId', 'updatedAt']),

  // Completion history (issue #87/#18). Current card/intent/project state
  // answers "what is open"; this table answers "what actually got done and
  // when", so progress reports can compare completion behavior over time
  // ("three months ago you completed 50%, on average 1.5 days early...").
  // Rows are append-only: reopening an artifact does not erase its history.
  completionEvents: defineTable({
    userId: v.string(),
    areaId: v.optional(v.string()),
    intentId: v.optional(v.string()),
    projectId: v.optional(v.id('albatrossProjects')),
    artifactKind: v.union(
      v.literal('task'),
      v.literal('intent'),
      v.literal('intent_plan'),
      v.literal('project'),
    ),
    artifactId: v.string(),
    completedAt: v.number(),
    dueAt: v.optional(v.number()),
    // Exactly one of these is set when dueAt exists (completionDelta in
    // albatrossWork.ts); both stay unset for artifacts without a due date.
    completedEarlyByMs: v.optional(v.number()),
    completedLateByMs: v.optional(v.number()),
    // Progress-page raw material, written on intent completion: what kind of
    // outcome it was, how many of its tasks were checked, and how long it
    // took from capture to done. Stored now, rendered later.
    shape: v.optional(v.string()),
    tasksTotal: v.optional(v.number()),
    tasksCompleted: v.optional(v.number()),
    msToComplete: v.optional(v.number()),
    sourceRefs: v.optional(v.array(albatrossSourceRef)),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_completedAt', ['userId', 'completedAt'])
    .index('by_user_project', ['userId', 'projectId'])
    .index('by_user_artifact', ['userId', 'artifactKind', 'artifactId']),

  // A raw user-declared intent (issue #76/#77 made durable). The raw dump is
  // preserved verbatim; parse/plan output layers on top without replacing it.
  albatrossIntents: defineTable({
    userId: v.string(),
    nextSelectionCheck: v.optional(v.number()),
    // The capability boundary belongs to the Work, including later runs.
    agentAssignment: v.optional(
      v.object({
        mode: v.union(v.literal('research'), v.literal('work')),
        startedAt: v.number(),
        selection: v.optional(
          v.object({
            areaId: v.string(),
            linkIds: v.array(v.string()),
            threads: v.array(
              v.object({
                account: v.string(),
                threadId: v.string(),
                grantId: v.string(),
                revision: v.string(),
              }),
            ),
            watchUntil: v.optional(v.number()),
            remaining: v.number(),
            limit: v.number(),
            related: v.optional(v.boolean()),
            prepare: v.optional(v.boolean()),
            budget: v.optional(v.number()),
          }),
        ),
        mail: v.optional(v.object({ account: v.string(), threadId: v.string(), messageId: v.string() })),
      }),
    ),
    externalId: v.optional(v.string()),
    rawText: v.string(),
    transcript: v.optional(v.string()),
    source: v.union(v.literal('text'), v.literal('voice'), v.literal('chat'), v.literal('import')),
    title: v.optional(v.string()),
    status: v.union(
      v.literal('captured'),
      v.literal('planning'),
      v.literal('needs_answers'),
      v.literal('ready'),
      v.literal('applied'),
      v.literal('done'),
      v.literal('archived'),
    ),
    kind: v.optional(v.string()),
    areaId: v.optional(v.string()),
    // True while the area was defaulted (Personal catch-all) rather than chosen
    // by the user or the capture splitter. The area-classify cron re-homes
    // flagged intents with one fast-model pass, then clears the flag.
    areaAutoAssigned: v.optional(v.boolean()),
    // Work-v2 additions. Legacy areaId/status remain readable during the
    // additive migration; these fields become the user-facing Work contract.
    captureId: v.optional(v.id('albatrossCaptures')),
    conversationId: v.optional(v.string()),
    primaryAreaId: v.optional(v.id('areas')),
    primaryProjectId: v.optional(v.id('albatrossProjects')),
    workState: v.optional(
      v.union(
        v.literal('active'),
        v.literal('paused'),
        v.literal('waiting'),
        v.literal('blocked'),
        v.literal('done'),
        // Put down on purpose. Distinct from 'archived', which only means
        // hidden: collapsing the two would make it impossible to ever report
        // "you consciously stopped carrying twelve things", which is the whole
        // point of offering release as an ending rather than a failure.
        v.literal('released'),
        v.literal('archived'),
      ),
    ),
    // Why it was put down, who suggested it, and when to look again. A release
    // the system proposed reads differently from one the user chose.
    releaseReason: v.optional(v.string()),
    releaseProposedBy: v.optional(v.union(v.literal('user'), v.literal('system'))),
    releasedAt: v.optional(v.number()),
    reviewAt: v.optional(v.number()),
    // What kind of outcome this is. A practice is not a project waiting to be
    // finished, and rendering it as one is why lifestyle changes read as
    // permanent failures. The policy in `lib/albatross/shape-policy.ts` decides
    // what each shape gets: a plan, a check, a review, or none of them.
    shape: v.optional(albatrossWorkShapeValidator),
    // Shape-owned data. A list keeps items. A practice tracks one metric. A
    // project holds milestones. Each is present only when the shape uses it.
    listItems: v.optional(v.array(albatrossListItemValidator)),
    metric: v.optional(albatrossMetricValidator),
    milestones: v.optional(v.array(albatrossMilestoneValidator)),
    agentState: v.optional(
      v.union(
        v.literal('idle'),
        v.literal('researching'),
        v.literal('needs_input'),
        v.literal('applying'),
        v.literal('error'),
      ),
    ),
    lastAgentRunAt: v.optional(v.number()),
    lastEvidenceAt: v.optional(v.number()),
    // Evidence can arrive from mail while nobody has the Work detail open.
    // The evidence conductor advances the plan after that durable write and
    // records which evidence timestamp it has reconciled. A short claim keeps
    // overlapping ticks from running the same Work twice.
    lastEvidenceReconcileAt: v.optional(v.number()),
    evidenceReconcileClaimedAt: v.optional(v.number()),
    // Final-step proof is an outbox entry, written atomically with completion.
    // The evidence conductor materializes it and clears it idempotently.
    pendingStepEvidenceAt: v.optional(v.number()),
    // Armed while the applied plan holds an unfinished step whose evidence is
    // an expected mail confirmation. The watcher conductor polls these.
    mailWatchAt: v.optional(v.number()),
    mailWatchClaimedAt: v.optional(v.number()),
    // One scheduled inbox check per follow-up, separate from the running lease.
    replyCheckQueuedAt: v.optional(v.number()),
    // A goal Work's mail watch (docs/albatross-goal-runs.md): the newest mail
    // date of the last pass. The next pass judges only newer threads.
    goalWatchAfter: v.optional(v.number()),
    replyWatch: v.optional(
      v.object({
        id: v.string(),
        accountId: v.string(),
        threadId: v.string(),
        threadOnly: v.optional(v.boolean()),
        senderEmails: v.array(v.string()),
        requirement: v.string(),
        after: v.number(),
        startedAt: v.number(),
      }),
    ),
    replyReceivedAt: v.optional(v.number()),
    replyArrived: v.optional(
      v.object({
        accountId: v.string(),
        threadId: v.string(),
        messageId: v.string(),
        from: v.string(),
        subject: v.string(),
        reason: v.string(),
      }),
    ),
    pendingStepEvidence: v.optional(
      v.object({
        planId: v.string(),
        stepIdentity: v.string(),
        stepTitle: v.string(),
        cardId: v.optional(v.string()),
        requestedAt: v.number(),
      }),
    ),
    priority: v.optional(v.number()),
    questions: v.optional(
      v.array(
        v.object({
          id: v.string(),
          prompt: v.string(),
          // Choosable answers (e.g. real nearby places found on the web).
          // Free-text answering stays available even when options exist.
          options: v.optional(
            v.array(
              v.object({
                id: v.string(),
                title: v.string(),
                detail: v.optional(v.string()),
                address: v.optional(v.string()),
                hoursText: v.optional(v.string()),
                website: v.optional(v.string()),
              }),
            ),
          ),
          answer: v.optional(v.string()),
          answeredOptionId: v.optional(v.string()),
          answeredAt: v.optional(v.number()),
        }),
      ),
    ),
    // The outcome contract. Before Albatross can say something is done it has
    // to know what done means and what would prove it — otherwise "closed" is
    // just a status somebody typed.
    contract: v.optional(
      v.object({
        // Not "work on renter's insurance" — "an active policy meeting the
        // lease requirement exists, and proof was delivered to the office".
        outcome: v.string(),
        // The things that would settle it, each in plain words.
        proofs: v.array(
          v.object({
            id: v.string(),
            what: v.string(),
            satisfiedBy: v.optional(v.string()),
            satisfiedAt: v.optional(v.number()),
          }),
        ),
        // How much proof is enough before Albatross may close it by itself.
        // Some outcomes must never close without a person saying so.
        closeWhen: v.union(
          v.literal('action_succeeded'),
          v.literal('outcome_likely'),
          v.literal('outcome_confirmed'),
          v.literal('never_automatically'),
        ),
        // What would reopen it: a bounce, a reversal, a cancellation.
        contradictions: v.optional(v.array(v.string())),
        updatedAt: v.number(),
      }),
    ),
    planError: v.optional(v.string()),
    // Auto-retry counter for the plan-reconcile cron: generations killed by a
    // deploy/restart leave the intent stuck in 'planning' with no planError.
    planAttempts: v.optional(v.number()),
    // Scheduling conductor lease. An unscheduled plan is retried at most once
    // per window, while passed blocks wait for an explicit recovery choice.
    lastConductorAt: v.optional(v.number()),
    // The last time the step-run conductor read this Work's current step.
    lastStepRunCheckAt: v.optional(v.number()),
    // The visible plan is the last plan that applied successfully. A newly
    // generated revision waits here until its artifacts are ready, so a failed
    // regeneration cannot replace a usable guide with a half-built one.
    pendingPlanId: v.optional(v.id('albatrossIntentPlans')),
    latestPlanId: v.optional(v.id('albatrossIntentPlans')),
    // Completion belongs to the Work, not to one generated plan. Entries use
    // conservative stable identities so exact steps remain done across plan
    // revisions without fuzzy-matching unrelated work.
    stepProgress: v.optional(
      v.array(
        v.object({
          identity: v.string(),
          actionKey: v.optional(v.string()),
          kind: v.string(),
          title: v.string(),
          cardId: v.optional(v.string()),
          completedAt: v.number(),
          source: v.union(v.literal('user'), v.literal('task'), v.literal('evidence')),
          // What came of an offline step, in the user's words. The note is
          // also written as step-bound evidence and feeds the next replan.
          note: v.optional(v.string()),
        }),
      ),
    ),
    stepProgressMigratedAt: v.optional(v.number()),
    appliedAt: v.optional(v.number()),
    // Now, later, or someday. Absent means "now".
    horizon: v.optional(albatrossHorizonValidator),
    // Mirror of `horizon.notBefore` while a wake is pending. The daily wake
    // reads this index and clears the field, like `mailWatchAt`.
    horizonWakeAt: v.optional(v.number()),
    // The last time the user acted on this Work (capture, answer, step,
    // state, horizon). The conductor stays quiet on Work the user has not
    // touched. `updatedAt` cannot carry this, because the conductor bumps it.
    lastUserTouchAt: v.optional(v.number()),
    // A timed-out plan generation is retried with a backoff. The plan
    // reconcile cron reads `by_plan_retry` and clears the field on each try.
    planRetryAt: v.optional(v.number()),
    planTimeoutRetries: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_external', ['userId', 'externalId'])
    .index('by_owner_selection_check', ['userId', 'nextSelectionCheck'])
    .index('by_selection_check', ['nextSelectionCheck'])
    .index('by_user_assignment', ['userId', 'agentAssignment.startedAt'])
    .index('by_updatedAt', ['updatedAt'])
    .index('by_user_updatedAt', ['userId', 'updatedAt'])
    .index('by_user_primary_area', ['userId', 'primaryAreaId'])
    .index('by_user_work_state', ['userId', 'workState'])
    .index('by_work_state_conductor', ['workState', 'lastConductorAt'])
    .index('by_work_state_step_check', ['workState', 'lastStepRunCheckAt'])
    .index('by_user_project', ['userId', 'primaryProjectId'])
    .index('by_pending_step_evidence', ['pendingStepEvidenceAt'])
    .index('by_mail_watch', ['mailWatchAt'])
    .index('by_user_reply_thread', ['userId', 'replyWatch.accountId', 'replyWatch.threadId'])
    .index('by_user_reply_received', ['userId', 'replyReceivedAt'])
    .index('by_horizon_wake', ['horizonWakeAt'])
    .index('by_plan_retry', ['planRetryAt']),

  // One logged value for a practice-shaped Work. The trend, the streak of
  // weeks with a log, and the weekly review line are all computed from these
  // rows on the client, with no model call.
  albatrossMetricEntries: defineTable({
    userId: v.string(),
    workId: v.id('albatrossIntents'),
    // When the value was true, epoch ms. The user may log for an earlier day.
    at: v.number(),
    value: v.number(),
    note: v.optional(v.string()),
  })
    .index('by_work_at', ['workId', 'at'])
    .index('by_user', ['userId']),

  // A generated plan for one intent. digitalActions match the work-model
  // contract so albatross_apply_intent_plan can execute the plan as stored.
  // artifactHtml is the self-contained HTML plan brief rendered in a sandbox.
  // A step that did not happen, and what came of that.
  //
  // This is the table that makes forgiveness a behaviour rather than a tone of
  // voice. Recording only that something was missed teaches nothing; recording
  // the reason, the recovery the user chose, and whether that recovery actually
  // held is what lets Albatross learn that morning blocks fail and evening ones
  // do not.
  albatrossLapses: defineTable({
    userId: v.string(),
    workId: v.id('albatrossIntents'),
    stepKey: v.optional(v.string()),
    stepTitle: v.optional(v.string()),
    plannedAt: v.optional(v.number()),
    // What the user said, in their own words or from the offered set.
    reason: v.optional(v.string()),
    reasonKind: v.optional(
      v.union(
        v.literal('no_energy'),
        v.literal('no_time'),
        v.literal('something_else_came_first'),
        v.literal('blocked'),
        v.literal('need_help'),
        v.literal('step_too_large'),
        v.literal('matters_less_now'),
        v.literal('forgot'),
        v.literal('other'),
      ),
    ),
    // Inferred reasons are guesses and must never be presented as the user's
    // own account of their day.
    reasonSource: v.union(v.literal('user'), v.literal('inferred')),
    recovery: v.optional(
      v.union(
        v.literal('done'),
        v.literal('move'),
        v.literal('shrink'),
        v.literal('wait'),
        v.literal('delegate'),
        v.literal('pause'),
        v.literal('release'),
        v.literal('rebuild'),
      ),
    ),
    // The smaller step the user accepted, when they shrank it.
    revisedStep: v.optional(v.string()),
    // Whether the revision actually happened. Null until it resolves — this is
    // the signal that says which recoveries work for this person.
    revisionHeld: v.optional(v.boolean()),
    resolvedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_work', ['workId']),

  albatrossIntentPlans: defineTable({
    userId: v.string(),
    intentId: v.id('albatrossIntents'),
    status: v.union(
      v.literal('draft'),
      v.literal('needs_answers'),
      v.literal('ready'),
      v.literal('applied'),
      v.literal('superseded'),
    ),
    outcome: v.optional(v.string()),
    summary: v.optional(v.string()),
    // When the generator judges the intent multi-step, this becomes the
    // albatross project created at apply time (projectMode 'auto').
    proposedProjectTitle: v.optional(v.string()),
    digitalActions: v.array(v.any()),
    physicalActions: v.array(
      v.object({
        title: v.string(),
        detail: v.optional(v.string()),
        url: v.optional(v.string()),
        // The honest taxonomy, written at plan time: who can carry the step,
        // what observable state means done, and what proof looks like.
        stepMode: v.optional(
          v.union(
            v.literal('agent_does'),
            v.literal('agent_drafts'),
            v.literal('you_do_observed'),
            v.literal('you_do_offline'),
          ),
        ),
        doneWhen: v.optional(v.string()),
        evidence: v.optional(
          v.object({
            kind: v.union(
              v.literal('mail_confirmation'),
              v.literal('artifact'),
              v.literal('observation'),
              v.literal('attestation'),
            ),
            hint: v.optional(v.string()),
          }),
        ),
      }),
    ),
    assumptions: v.array(v.string()),
    sourceRefs: v.array(
      v.object({
        kind: v.string(),
        id: v.string(),
        label: v.optional(v.string()),
        accountId: v.optional(v.string()),
        url: v.optional(v.string()),
      }),
    ),
    artifactHtml: v.optional(v.string()),
    document: v.optional(v.any()),
    // The page follows the plan (attachPlanDocument). The plan waits for it until this time.
    documentPendingUntil: v.optional(v.number()),
    documentFailedAt: v.optional(v.number()),
    artifactSource: v.optional(v.string()),
    artifactTitle: v.optional(v.string()),
    model: v.optional(v.string()),
    // Model-declared place for the plan's map column ("Penn Yan DMV, NY").
    mapQuery: v.optional(v.string()),
    // Every plan hunts for the real-world places it touches (grounded only).
    places: v.optional(
      v.array(
        v.object({
          name: v.string(),
          detail: v.optional(v.string()),
          address: v.optional(v.string()),
          hoursText: v.optional(v.string()),
          phone: v.optional(v.string()),
          website: v.optional(v.string()),
          mapsQuery: v.optional(v.string()),
        }),
      ),
    ),
    appliedApplicationId: v.optional(v.string()),
    // stepKey -> created artifact mapping recorded at apply time; card-backed
    // steps carry the board cardId for the dossier's interactive task cards.
    // Calendar/draft steps record their created eventId/draftId for provenance.
    appliedSteps: v.optional(
      v.array(
        v.object({
          stepKey: v.string(),
          kind: v.string(),
          cardId: v.optional(v.string()),
          eventId: v.optional(v.string()),
          draftId: v.optional(v.string()),
          documentId: v.optional(v.string()),
        }),
      ),
    ),
    // Legacy per-plan mirror retained during the additive migration. New reads
    // use the Work-level stepProgress ledger; dual-writing keeps older clients
    // and historical plan artifacts intelligible.
    completedSteps: v.optional(
      v.array(
        v.object({
          stepKey: v.string(),
          completedAt: v.number(),
          source: v.union(v.literal('user'), v.literal('task'), v.literal('evidence')),
        }),
      ),
    ),
    appliedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_intent', ['userId', 'intentId'])
    .index('by_user_updatedAt', ['userId', 'updatedAt']),

  mailSyncStates: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    status: v.union(
      v.literal('idle'),
      v.literal('backfilling'),
      v.literal('syncing'),
      v.literal('ready'),
      v.literal('error'),
    ),
    cursor: v.optional(v.string()),
    historyId: v.optional(v.string()),
    deltaLink: v.optional(v.string()),
    corpusReady: v.boolean(),
    progress: v.optional(v.any()),
    error: v.optional(v.string()),
    messagesSynced: v.optional(v.number()),
    oldestIndexedAt: v.optional(v.number()),
    lastBackfillAt: v.optional(v.number()),
    lastIncrementalSyncAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_grant', ['grantId'])
    .index('by_status', ['status']),

  // Snoozed mail threads (MUT-1). Snooze moves the thread out of the inbox
  // at the provider; the mail snooze cron moves it back when `untilTs` passes.
  mailSnoozes: defineTable({
    userId: v.string(),
    accountId: v.string(),
    threadId: v.string(),
    messageId: v.optional(v.string()),
    untilTs: v.number(),
    status: v.union(v.literal('active'), v.literal('restored'), v.literal('cancelled'), v.literal('failed')),
    attempts: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_status_until', ['status', 'untilTs'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_account_thread', ['userId', 'accountId', 'threadId'])
    // The Snoozed list: one user's active snoozes, newest first.
    .index('by_user_status_created', ['userId', 'status', 'createdAt']),

  mailWebhookEvents: defineTable({
    eventId: v.string(),
    type: v.string(),
    userId: v.optional(v.string()),
    accountId: v.optional(v.string()),
    grantId: v.optional(v.string()),
    provider: v.optional(
      v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    ),
    payload: v.any(),
    status: v.union(v.literal('received'), v.literal('processed'), v.literal('error')),
    error: v.optional(v.string()),
    receivedAt: v.number(),
    processedAt: v.optional(v.number()),
    // Durable retry (SYNC-3): failed events are retried with backoff until
    // `attempts` reaches the cap; then `retryAbandoned` parks them.
    attempts: v.optional(v.number()),
    nextAttemptAt: v.optional(v.number()),
    retryAbandoned: v.optional(v.boolean()),
  })
    .index('by_event', ['eventId'])
    .index('by_status_next_attempt', ['status', 'nextAttemptAt'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_grant', ['grantId'])
    .index('by_status', ['status']),

  // One-time codes lifted out of incoming mail so the phone can offer them to
  // AutoFill. These are live authentication secrets with a very short useful
  // life, so rows carry a hard expiry, are purged on use, and keep only the
  // code itself rather than the message that carried it.
  mailOneTimeCodes: defineTable({
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
    providerThreadId: v.string(),
    code: v.string(),
    label: v.string(),
    issuer: v.string(),
    // Domains the code may be offered for, most specific first.
    serviceIdentifiers: v.array(v.string()),
    confidence: v.number(),
    receivedAt: v.number(),
    expiresAt: v.number(),
    status: v.union(v.literal('active'), v.literal('used'), v.literal('expired')),
    usedAt: v.optional(v.number()),
    // Whether the mail that carried this code has been cleaned up, and how it
    // went. Recorded so a failed cleanup is visible rather than silent.
    cleanup: v.optional(
      v.union(v.literal('pending'), v.literal('archived'), v.literal('trashed'), v.literal('failed')),
    ),
    cleanupError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_status_expires', ['userId', 'status', 'expiresAt'])
    .index('by_user_message', ['userId', 'providerMessageId'])
    // Deletion cascades sweep by these two. Codes are live secrets, so they
    // must go with the account and the user, not linger until they expire.
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_expires', ['expiresAt']),

  briefJobs: defineTable({
    userId: v.string(),
    scope: v.string(),
    kind: v.union(v.literal('daily'), v.literal('area'), v.literal('narrative')),
    edition: v.optional(v.union(v.literal('morning'), v.literal('manual'), v.literal('weekly'))),
    areaId: v.optional(v.id('areas')),
    timezone: v.optional(v.string()),
    force: v.optional(v.boolean()),
    reportId: v.optional(v.string()),
    // A weekend edition without the know, waiting, task, and tool sections.
    light: v.optional(v.boolean()),
    // The first edition after the first mailbox connects: publish a
    // deterministic edition first, then let the writer upgrade it in place.
    first: v.optional(v.boolean()),
    state: v.union(v.literal('queued'), v.literal('running'), v.literal('completed'), v.literal('cancelled')),
    active: v.boolean(),
    availableAt: v.number(),
    createdAt: v.number(),
    attempts: v.number(),
    token: v.optional(v.string()),
    completedAt: v.optional(v.number()),
    error: v.optional(v.string()),
  })
    .index('by_user', ['userId'])
    .index('by_user_active', ['userId', 'active'])
    .index('by_user_scope_active', ['userId', 'scope', 'active'])
    .index('by_active_available', ['active', 'availableAt']),

  // Calendar corpus: two-way Nylas sync mirroring the mail-corpus pattern.
  // Calendars are listed per grant; events are synced inside a rolling window
  // with expand_recurring, so recurring instances arrive pre-expanded (each
  // carries masterEventId back to its series master for edit semantics).
  calendars: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    providerCalendarId: v.string(),
    name: v.string(),
    description: v.optional(v.string()),
    timezone: v.optional(v.string()),
    isPrimary: v.optional(v.boolean()),
    readOnly: v.optional(v.boolean()),
    // Provider-reported hex color; the UI maps it into the OKLCH family.
    hexColor: v.optional(v.string()),
    // User-chosen Tableau-10 palette slot (0-9); unset = assigned by order.
    colorIndex: v.optional(v.number()),
    // User pref: hide this calendar from the merged view (still synced).
    hidden: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_account_calendar', ['accountId', 'providerCalendarId'])
    .index('by_grant', ['grantId']),

  calendarEvents: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    providerEventId: v.string(),
    providerCalendarId: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    location: v.optional(v.string()),
    status: v.optional(v.string()),
    busy: v.optional(v.boolean()),
    readOnly: v.optional(v.boolean()),
    // Epoch ms. All-day events carry allDay=true with day-granularity bounds.
    startAt: v.number(),
    endAt: v.number(),
    allDay: v.optional(v.boolean()),
    startTimezone: v.optional(v.string()),
    endTimezone: v.optional(v.string()),
    // Series master id when this row is an expanded recurring instance.
    masterEventId: v.optional(v.string()),
    // RRULE lines when this row is itself a series master.
    recurrence: v.optional(v.array(v.string())),
    participants: v.optional(v.array(v.any())),
    organizer: v.optional(v.any()),
    conferencing: v.optional(v.any()),
    icalUid: v.optional(v.string()),
    htmlLink: v.optional(v.string()),
    // Corpus fields: new/updated rows get normalized text for local search.
    // Optional so existing mirrored rows remain valid until their next sync.
    searchText: v.optional(v.string()),
    yearMonth: v.optional(v.string()),
    providerUpdatedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_start', ['userId', 'startAt'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_account_event', ['accountId', 'providerEventId'])
    .index('by_account_calendar_event', ['accountId', 'providerCalendarId', 'providerEventId'])
    .index('by_account_master', ['accountId', 'masterEventId'])
    .index('by_user_account_calendar_start', ['userId', 'accountId', 'providerCalendarId', 'startAt'])
    .index('by_user_account_calendar_end', ['userId', 'accountId', 'providerCalendarId', 'endAt'])
    .index('by_grant', ['grantId'])
    .searchIndex('by_search_text', {
      searchField: 'searchText',
      filterFields: ['userId', 'accountId', 'providerCalendarId', 'provider', 'yearMonth'],
    }),

  dataMigrations: defineTable({
    name: v.string(),
    status: v.optional(v.union(v.literal('running'), v.literal('completed'))),
    phase: v.optional(v.union(v.literal('canonical'), v.literal('legacy'))),
    cursor: v.optional(v.string()),
    canonicalScanned: v.optional(v.number()),
    canonicalMigrated: v.optional(v.number()),
    legacyDeleted: v.optional(v.number()),
    legacyMigrated: v.optional(v.number()),
    legacySkipped: v.optional(v.number()),
    updatedAt: v.number(),
    completedAt: v.optional(v.number()),
    result: v.optional(v.any()),
  }).index('by_name', ['name']),

  calendarSyncStates: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    status: v.union(
      v.literal('idle'),
      v.literal('syncing'),
      v.literal('ready'),
      v.literal('error'),
      // The grant lacks calendar scope; clears on a successful sync after
      // the account is re-connected with calendar access.
      v.literal('unauthorized'),
    ),
    error: v.optional(v.string()),
    calendarsSynced: v.optional(v.number()),
    eventsSynced: v.optional(v.number()),
    // Bounds of the synced event window (epoch ms).
    windowStart: v.optional(v.number()),
    windowEnd: v.optional(v.number()),
    lastSyncedAt: v.optional(v.number()),
    // The last sync of the full window (−92 to +366 days). The 15-minute
    // poll syncs a short window, and the full window runs once a day.
    lastFullSyncAt: v.optional(v.number()),
    lastIncrementalSyncAt: v.optional(v.number()),
    lastWebhookAt: v.optional(v.number()),
    lastHistoryBackfillAt: v.optional(v.number()),
    historyCursorEnd: v.optional(v.number()),
    historyWindowStart: v.optional(v.number()),
    historyBackfillReady: v.optional(v.boolean()),
    progress: v.optional(v.any()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_grant', ['grantId']),

  // Contacts from the Nylas v3 Contacts API, one row for each provider contact
  // of each mailbox and source (lib/contacts/model.ts). Rows keep only the
  // fields that lookups, names, and sorting read. A full pass skips a row when
  // its contentHash is equal, so an unchanged address book writes nothing.
  // `by_user_account` ends with the source, so the pass prunes one source at a
  // time and account removal drains by the (userId, accountId) prefix.
  contacts: defineTable({
    userId: v.string(),
    accountId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    source: contactSourceValidator,
    providerContactId: v.string(),
    displayName: v.optional(v.string()),
    givenName: v.optional(v.string()),
    familyName: v.optional(v.string()),
    nickname: v.optional(v.string()),
    emails: v.array(v.object({ email: v.string(), type: v.optional(v.string()) })),
    phones: v.optional(v.array(v.object({ number: v.string(), type: v.optional(v.string()) }))),
    company: v.optional(v.string()),
    jobTitle: v.optional(v.string()),
    photoUrl: v.optional(v.string()),
    groups: v.optional(v.array(v.string())),
    searchText: v.string(),
    contentHash: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_account', ['userId', 'accountId', 'source'])
    .index('by_user_account_provider_id', ['userId', 'accountId', 'providerContactId'])
    .searchIndex('by_search_text', { searchField: 'searchText', filterFields: ['userId'] }),

  // One row for each address of each contact, lowercased. Name lookups,
  // the saved-contact sort signal, and address-prefix search read it by
  // (userId, email). `name` copies the contact name so a lookup is one read.
  // It drains with its contact (by_contact), never on its own.
  contactEmails: defineTable({
    userId: v.string(),
    accountId: v.string(),
    contactId: v.id('contacts'),
    email: v.string(),
    source: contactSourceValidator,
    weight: v.number(),
    name: v.optional(v.string()),
  })
    .index('by_user_email', ['userId', 'email'])
    .index('by_contact', ['contactId']),

  // The correspondent index: one row for each address the user wrote to or
  // heard from, built from the mail corpus (lib/contacts/recipients.ts). Mail
  // the user sent weighs most. `frecency` is a log-space sum of decaying
  // events, so the stored order stays right as time passes; `score` is
  // frecency with demoted bulk and no-reply senders moved to the end.
  // `accounts` keeps small per-mailbox counts for the From-mailbox boost and
  // for account removal.
  correspondents: defineTable({
    userId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    sentCount: v.number(),
    receivedCount: v.number(),
    bulkCount: v.number(),
    lastSentAt: v.optional(v.number()),
    lastReceivedAt: v.optional(v.number()),
    frecency: v.number(),
    score: v.number(),
    accounts: v.array(
      v.object({ accountId: v.string(), sent: v.number(), received: v.number(), lastAt: v.number() }),
    ),
    searchText: v.string(),
    updatedAt: v.number(),
  })
    .index('by_user_email', ['userId', 'email'])
    .index('by_user_score', ['userId', 'score'])
    .searchIndex('by_search_text', { searchField: 'searchText', filterFields: ['userId'] }),

  // Contact sync state for each mailbox: a lease so one worker syncs a grant,
  // the result of each source, and the Retry-After wait after a 429.
  // `needs_reconnect` means the grant lacks a contact scope; the mail grant
  // itself is fine, so this never marks the account as dead.
  contactSyncStates: defineTable({
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: v.union(v.literal('google'), v.literal('microsoft'), v.literal('icloud'), v.literal('imap')),
    status: v.union(
      v.literal('idle'),
      v.literal('syncing'),
      v.literal('ready'),
      v.literal('needs_reconnect'),
      v.literal('unsupported'),
      v.literal('error'),
    ),
    sources: v.optional(
      v.array(
        v.object({
          source: contactSourceValidator,
          state: v.union(
            v.literal('ok'),
            v.literal('missing_scope'),
            v.literal('unsupported'),
            v.literal('capped'),
            v.literal('error'),
          ),
          count: v.optional(v.number()),
          syncedAt: v.optional(v.number()),
          error: v.optional(v.string()),
        }),
      ),
    ),
    contactCount: v.optional(v.number()),
    lastFullSyncAt: v.optional(v.number()),
    lastAttemptAt: v.optional(v.number()),
    lastWebhookAt: v.optional(v.number()),
    retryAt: v.optional(v.number()),
    leaseId: v.optional(v.string()),
    leaseUntil: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_user_account', ['userId', 'accountId']),

  // Owned images a presentation may reference. The stored URL is stable for
  // the life of the file, so a deck can keep `src` beside `assetId`.
  documentAssets: defineTable({
    userId: v.string(),
    storageId: v.id('_storage'),
    mime: v.string(),
    size: v.number(),
    width: v.number(),
    height: v.number(),
    sha256: v.string(),
    createdAt: v.number(),
    attribution: v.optional(
      v.object({
        title: v.string(),
        artist: v.string(),
        date: v.string(),
        credit: v.string(),
        source: v.string(),
        sourceUrl: v.string(),
        license: v.string(),
        style: v.optional(v.string()),
      }),
    ),
  })
    .index('by_user', ['userId'])
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_user_hash', ['userId', 'sha256']),

  agentUploads: defineTable({
    userId: v.string(),
    storageId: v.id('_storage'),
    name: v.string(),
    contentType: v.optional(v.string()),
    size: v.number(),
    createdAt: v.number(),
    // Saved files (docs/albatross-goal-runs.md, lib/files/saved-files.ts).
    origin: v.optional(
      v.union(v.literal('web'), v.literal('filled'), v.literal('export'), v.literal('mail')),
    ),
    sourceUrl: v.optional(v.string()),
    sha256: v.optional(v.string()),
    // Fields that fill from the secure store at send or download time. The bytes never hold them.
    sealedFields: v.optional(v.array(v.object({ field: v.string(), ref: v.string() }))),
    workId: v.optional(v.string()),
  })
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_storage', ['storageId']),

  // Cloud file connections live apart from mail and MCP providers:
  // the display row can safely reach the client, while OAuth credentials stay
  // in a server-only table. iCloud Drive is intentionally absent — the web
  // surface accesses only a user-selected local iCloud folder on their device.
  cloudFileConnections: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    provider: v.union(v.literal('google_drive'), v.literal('onedrive')),
    accountKey: v.string(),
    accountEmail: v.optional(v.string()),
    displayName: v.optional(v.string()),
    status: v.union(v.literal('connected'), v.literal('disconnected'), v.literal('error')),
    scopes: v.array(v.string()),
    lastAccessedAt: v.optional(v.number()),
    error: v.optional(v.string()),
    // The last provider error that does not need a reconnect (a missing
    // folder, a rate limit). It never changes `status`.
    lastError: v.optional(v.string()),
    // Google Cross-Account Protection (convex/googleSecurity.ts): the Google
    // account id (`sub`), the security hold, and the last security event that
    // put the connection in "Reconnect needed". A new connection clears the
    // hold and the event.
    googleSub: v.optional(v.string()),
    securityHoldAt: v.optional(v.number()),
    securityEvent: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_connection', ['userId', 'connectionId'])
    .index('by_user_provider_account', ['userId', 'provider', 'accountKey'])
    .index('by_status', ['status'])
    // The Google revoke guard looks for other connections of one address.
    .index('by_account_email', ['accountEmail'])
    .index('by_google_sub', ['googleSub']),

  cloudFileCredentials: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    provider: v.union(v.literal('google_drive'), v.literal('onedrive')),
    accessTokenEncrypted: v.string(),
    refreshTokenEncrypted: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    // The identifiers of a Google `token-revoked` event, as on providerGrants.
    refreshTokenPrefixHash: v.optional(v.string()),
    refreshTokenDoubleHash: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_connection', ['userId', 'connectionId'])
    .index('by_refresh_prefix_hash', ['refreshTokenPrefixHash'])
    .index('by_refresh_double_hash', ['refreshTokenDoubleHash']),

  // Google Cross-Account Protection (convex/googleSecurity.ts). One row for
  // each Security Event Token, by its `jti`, so a second delivery does
  // nothing. No subject data: the event names and the number of matches.
  // Rows expire after 30 days.
  googleSecurityEvents: defineTable({
    jti: v.string(),
    eventNames: v.array(v.string()),
    issuedAt: v.optional(v.number()),
    receivedAt: v.number(),
    mode: v.union(v.literal('applied'), v.literal('logged')),
    matchedMail: v.number(),
    matchedDrive: v.number(),
    applied: v.number(),
    expiresAt: v.number(),
  })
    .index('by_jti', ['jti'])
    .index('by_expires', ['expiresAt']),

  // What a Google security event changed on one connection of one user.
  // Account deletion removes the rows of the user; rows expire after 30 days.
  googleSecurityAudit: defineTable({
    userId: v.string(),
    jti: v.string(),
    eventName: v.string(),
    target: v.union(v.literal('mail'), v.literal('drive')),
    accountId: v.optional(v.string()),
    connectionId: v.optional(v.string()),
    action: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_expires', ['expiresAt']),

  // Direct Google mail sign-in (convex/googleDirect.ts). The Google callback
  // shares the Files redirect URI, so this state is separate from the Files
  // state: the callback tries this store first. A native flow keeps its
  // result in oauthCompletions, as the Nylas flow does.
  googleMailOAuthStates: defineTable({
    userId: v.string(),
    state: v.string(),
    mode: v.union(v.literal('switch'), v.literal('new'), v.literal('reconnect')),
    accountId: v.optional(v.string()),
    redirectTo: v.optional(v.string()),
    nativeCallback: v.optional(v.boolean()),
    codeVerifierEncrypted: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_state', ['state'])
    .index('by_expires', ['expiresAt']),

  cloudFileOAuthStates: defineTable({
    userId: v.string(),
    state: v.string(),
    provider: v.union(v.literal('google_drive'), v.literal('onedrive')),
    redirectTo: v.optional(v.string()),
    nativeCallback: v.optional(v.boolean()),
    codeVerifierEncrypted: v.optional(v.string()),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_state', ['state'])
    .index('by_expires', ['expiresAt']),

  cloudFileOAuthCompletions: defineTable({
    userId: v.string(),
    completionToken: v.string(),
    provider: v.union(v.literal('google_drive'), v.literal('onedrive')),
    authorizationCodeEncrypted: v.string(),
    codeVerifierEncrypted: v.optional(v.string()),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_token', ['completionToken'])
    .index('by_expires', ['expiresAt']),

  // A native mailbox or tool connection that the provider approved but the
  // app did not redeem yet. The callback has no Clerk session, so it keeps
  // the provider result here under a single-use token. Only the user who
  // started the flow can redeem it, through an authenticated finalize route.
  oauthCompletions: defineTable({
    userId: v.string(),
    kind: v.union(v.literal('mail'), v.literal('mcp')),
    // SHA-256 of the completion token. The token itself is never stored.
    tokenHash: v.string(),
    payloadEncrypted: v.string(),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_token', ['tokenHash'])
    .index('by_expires', ['expiresAt']),

  // Provider-neutral, AI-editable office documents. The current snapshot is
  // optimized for open/list reads; immutable revisions preserve every user,
  // AI, restore, import, and provider-sync transition.
  officeDocuments: defineTable({
    sourceRefs: v.optional(v.array(albatrossSourceRef)),
    userId: v.string(),
    documentId: v.string(),
    title: v.string(),
    extension: v.union(v.literal('docx'), v.literal('xlsx'), v.literal('pptx')),
    currentRevision: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    google: v.optional(
      v.object({
        connectionId: v.string(),
        fileId: v.string(),
        session: v.string(),
        syncedRevision: v.number(),
        pendingSave: v.optional(
          v.object({ session: v.string(), revision: v.number(), providerVersion: v.string() }),
        ),
      }),
    ),
    lastWopiSave: v.optional(v.object({ id: v.string(), revision: v.number() })),
    aiEdit: v.optional(
      v.object({
        id: v.string(),
        targetSessionId: v.string(),
        expiresAt: v.number(),
        state: v.union(
          v.literal('requested'),
          v.literal('prepared'),
          v.literal('complete'),
          v.literal('failed'),
        ),
      }),
    ),
    wopiLock: v.optional(v.object({ value: v.string(), sessionId: v.string(), expiresAt: v.number() })),
    // The data of an invoice, so that fill_blank can render it again. It counts only while
    // renderedSha256 is the sha256 of the current version.
    template: v.optional(
      v.object({ kind: v.literal('invoice'), dataJson: v.string(), renderedSha256: v.string() }),
    ),
  })
    .index('by_user', ['userId'])
    .index('by_user_document', ['userId', 'documentId'])
    .index('by_user_updated', ['userId', 'updatedAt']),

  officeVersions: defineTable({
    userId: v.string(),
    documentId: v.string(),
    revision: v.number(),
    storageId: v.id('_storage'),
    sha256: v.string(),
    size: v.number(),
    createdAt: v.number(),
    sessionId: v.optional(v.string()),
    recovery: v.boolean(),
  })
    .index('by_user', ['userId'])
    .index('by_user_document_revision', ['userId', 'documentId', 'revision'])
    .index('by_session_hash', ['sessionId', 'sha256']),

  officeSessions: defineTable({
    userId: v.string(),
    documentId: v.string(),
    sessionId: v.string(),
    key: v.string(),
    baseRevision: v.number(),
    lastRevision: v.number(),
    expiresAt: v.number(),
  })
    .index('by_session', ['sessionId'])
    .index('by_user', ['userId']),

  documents: defineTable({
    userId: v.string(),
    documentId: v.string(),
    kind: v.union(v.literal('doc'), v.literal('sheet'), v.literal('deck')),
    title: v.string(),
    // Inline only on rows written before models moved to documentModels.
    model: v.optional(v.any()),
    modelId: v.optional(v.id('documentModels')),
    modelBytes: v.optional(v.number()),
    currentRevision: v.number(),
    sourceRefs: v.array(v.any()),
    google: v.optional(
      v.object({
        connectionId: v.string(),
        fileId: v.string(),
        mimeType: v.string(),
        webUrl: v.optional(v.string()),
        providerVersion: v.optional(v.string()),
        syncedRevision: v.number(),
        lastSyncedAt: v.number(),
      }),
    ),
    googleFileId: v.optional(v.string()),
    googleConnectionId: v.optional(v.string()),
    // Original bytes of an imported workbook. The engine's reading of them is
    // revision `revision`; the bytes themselves are never rewritten.
    importSource: v.optional(
      v.object({
        format: v.literal('xlsx'),
        filename: v.string(),
        mimeType: v.string(),
        size: v.number(),
        sha256: v.string(),
        storageId: v.id('_storage'),
        warnings: v.array(v.string()),
        importedAt: v.number(),
        revision: v.number(),
      }),
    ),
    archivedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_document', ['userId', 'documentId'])
    .index('by_user_updated', ['userId', 'updatedAt'])
    .index('by_import_storage', ['importSource.storageId'])
    .index('by_user_google_file', ['userId', 'googleConnectionId', 'googleFileId']),

  // Failure tombstones prevent a delayed import create from attaching bytes
  // already removed by the compensating cleanup transaction.
  documentImportCancellations: defineTable({
    userId: v.string(),
    documentId: v.string(),
    storageId: v.id('_storage'),
    cancelledAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_document', ['userId', 'documentId'])
    .index('by_storage', ['storageId']),

  documentRevisions: defineTable({
    userId: v.string(),
    documentId: v.string(),
    revision: v.number(),
    title: v.string(),
    // Inline only on rows written before models moved to documentModels.
    model: v.optional(v.any()),
    modelId: v.optional(v.id('documentModels')),
    reason: v.string(),
    actor: v.union(v.literal('user'), v.literal('ai'), v.literal('system')),
    createdAt: v.number(),
    // Autosave rows are merged per time window; this is the first save in it.
    windowStartedAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_document_revision', ['userId', 'documentId', 'revision']),

  // Document and revision models, apart from their rows so that lists and
  // history read metadata only. A document row shares the model row of its
  // current revision; every other revision has its own.
  documentModels: defineTable({
    userId: v.string(),
    documentId: v.string(),
    model: v.any(),
    bytes: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_document', ['userId', 'documentId']),

  documentSuggestions: defineTable({
    userId: v.string(),
    suggestionId: v.string(),
    documentId: v.string(),
    title: v.string(),
    description: v.string(),
    proposedModel: v.any(),
    baseRevision: v.optional(v.number()),
    sourceRefs: v.array(v.any()),
    status: v.union(v.literal('proposed'), v.literal('applied'), v.literal('dismissed')),
    resolvedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_document', ['userId', 'documentId'])
    .index('by_user_document_status', ['userId', 'documentId', 'status', 'createdAt'])
    .index('by_user_suggestion', ['userId', 'suggestionId']),

  // Kanban. Boards are shareable:
  // memberships carry roles, and a publicToken exposes a read-only view with
  // no account. Cards keep provenance back to the email/chat that spawned
  // them. Ordering is fractional (midpoint insertion, renumber on exhaustion)
  // so a drag writes one row, not a column's worth.
  boards: defineTable({
    ownerUserId: v.string(),
    title: v.string(),
    publicToken: v.optional(v.string()),
    isDefault: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_owner', ['ownerUserId'])
    .index('by_public_token', ['publicToken']),

  boardMembers: defineTable({
    boardId: v.id('boards'),
    // Invites are by email and may precede the invitee's first sign-in;
    // userId links on their first board list after signup.
    userId: v.optional(v.string()),
    email: v.string(),
    role: v.union(v.literal('member'), v.literal('viewer')),
    invitedBy: v.string(),
    status: v.union(v.literal('invited'), v.literal('active')),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_board', ['boardId'])
    .index('by_user', ['userId'])
    .index('by_email', ['email']),

  boardColumns: defineTable({
    boardId: v.id('boards'),
    name: v.string(),
    order: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_board', ['boardId']),

  cards: defineTable({
    boardId: v.id('boards'),
    columnId: v.id('boardColumns'),
    // Creator. Cards on shared boards survive their creator's account
    // deletion only if the board belongs to someone else (see cascade).
    userId: v.string(),
    title: v.string(),
    description: v.optional(v.string()),
    labels: v.optional(v.array(v.string())),
    priority: v.optional(v.union(v.literal('low'), v.literal('medium'), v.literal('high'))),
    weight: v.optional(v.number()),
    // Assigned board members (by email; resolved against boardMembers/owner).
    assignees: v.optional(v.array(v.string())),
    dueAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    retiredAt: v.optional(v.number()),
    retiredByWorkId: v.optional(v.string()),
    order: v.number(),
    // Attachments: pasted links carry url; uploaded files carry a Convex
    // storage id (URL resolved at read time).
    attachments: v.optional(
      v.array(
        v.object({
          name: v.string(),
          url: v.optional(v.string()),
          storageId: v.optional(v.id('_storage')),
          contentType: v.optional(v.string()),
          size: v.optional(v.number()),
        }),
      ),
    ),
    // Embedded comment thread; boards are small-team, so no separate table.
    comments: v.optional(
      v.array(
        v.object({
          id: v.string(),
          authorUserId: v.string(),
          authorEmail: v.optional(v.string()),
          body: v.string(),
          createdAt: v.number(),
        }),
      ),
    ),
    // Provenance chip: where this card came from.
    source: v.optional(v.any()),
    sourceThreadId: v.optional(v.string()),
    sourceCalendarEventId: v.optional(v.string()),
    sourceAccountId: v.optional(v.string()),
    // Per-card audit trail (sse-era parity): every mutation appends.
    activity: v.optional(
      v.array(
        v.object({
          id: v.string(),
          actorUserId: v.string(),
          actorEmail: v.optional(v.string()),
          action: v.string(),
          detail: v.optional(v.string()),
          createdAt: v.number(),
        }),
      ),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_source_intent', ['userId', 'source.intentId'])
    .index('by_board', ['boardId'])
    .index('by_board_updatedAt', ['boardId', 'updatedAt'])
    .index('by_board_due', ['boardId', 'dueAt'])
    .index('by_column_order', ['columnId', 'order'])
    .index('by_user', ['userId'])
    .index('by_user_updatedAt', ['userId', 'updatedAt'])
    .index('by_user_source_thread', ['userId', 'sourceThreadId'])
    .index('by_user_source_calendar_event', ['userId', 'sourceCalendarEventId'])
    .index('by_user_due', ['userId', 'dueAt']),

  // Versioned mobile mutations are durable before execution. The user/key
  // index makes retries atomic, while the payload hash prevents one key from
  // being reused for a different effect.
  mobileCommands: defineTable({
    userId: v.string(),
    idempotencyKey: v.string(),
    payloadHash: v.string(),
    domain: v.union(
      v.literal('accounts'),
      v.literal('mail'),
      v.literal('calendar'),
      v.literal('tasks'),
      v.literal('today'),
      v.literal('work'),
      v.literal('assistant'),
      v.literal('activity'),
    ),
    kind: v.string(),
    payload: v.any(),
    baseRevision: v.optional(v.number()),
    clientCreatedAt: v.string(),
    status: v.union(
      v.literal('queued'),
      v.literal('applied'),
      v.literal('needsApproval'),
      v.literal('conflicted'),
      v.literal('failed'),
    ),
    entityRevision: v.optional(v.number()),
    operationId: v.optional(v.string()),
    approvalId: v.optional(v.string()),
    undoExpiresAt: v.optional(v.number()),
    undoneAt: v.optional(v.number()),
    undoClaimToken: v.optional(v.string()),
    undoClaimedAt: v.optional(v.number()),
    undoClaimExpiresAt: v.optional(v.number()),
    claimToken: v.optional(v.string()),
    claimedAt: v.optional(v.number()),
    attemptCount: v.optional(v.number()),
    errorCode: v.optional(v.string()),
    errorMessage: v.optional(v.string()),
    errorRetryable: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_idempotency', ['userId', 'idempotencyKey'])
    .index('by_user_created', ['userId', 'createdAt']),

  mobileSyncHeads: defineTable({
    userId: v.string(),
    domain: v.union(
      v.literal('accounts'),
      v.literal('mail'),
      v.literal('calendar'),
      v.literal('tasks'),
      v.literal('today'),
      v.literal('work'),
      v.literal('assistant'),
      v.literal('activity'),
    ),
    revision: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_domain', ['userId', 'domain']),

  mobileSyncChanges: defineTable({
    userId: v.string(),
    domain: v.union(
      v.literal('accounts'),
      v.literal('mail'),
      v.literal('calendar'),
      v.literal('tasks'),
      v.literal('today'),
      v.literal('work'),
      v.literal('assistant'),
      v.literal('activity'),
    ),
    revision: v.number(),
    entityKind: v.string(),
    entityId: v.string(),
    payload: v.any(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_domain_revision', ['userId', 'domain', 'revision']),

  mobileSyncTombstones: defineTable({
    userId: v.string(),
    domain: v.union(
      v.literal('accounts'),
      v.literal('mail'),
      v.literal('calendar'),
      v.literal('tasks'),
      v.literal('today'),
      v.literal('work'),
      v.literal('assistant'),
      v.literal('activity'),
    ),
    revision: v.number(),
    entityKind: v.string(),
    entityId: v.string(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_domain_revision', ['userId', 'domain', 'revision']),

  // Every mutating action the AI (or a user clicking an AI suggestion) applies
  // to mail/calendar/tasks. `inverse` is a declarative undo descriptor executed
  // by lib/ai/operations.ts; rows without one are not undoable. `batchId`
  // groups the operations of a single agent turn into one reviewable
  // change-set ("created 4 events, 10 tasks").
  aiOperations: defineTable({
    userId: v.string(),
    agent: v.union(v.literal('user'), v.literal('ai')),
    tool: v.string(),
    surface: v.union(v.literal('mail'), v.literal('calendar'), v.literal('tasks'), v.literal('albatross')),
    summary: v.string(),
    // Why it happened, in one plain sentence ("Blocked sender", "Snoozed
    // until Fri 9:00"). Activity shows it under the summary.
    reason: v.optional(v.string()),
    batchId: v.optional(v.string()),
    chatId: v.optional(v.string()),
    // What was touched: { kind, id, accountId?, ... } — shape owned by the
    // surface that recorded it; the UI only needs kind/id for deep links.
    target: v.any(),
    inverse: v.optional(v.object({ kind: v.string(), payload: v.any() })),
    status: v.union(
      v.literal('applied'),
      v.literal('undoing'),
      v.literal('undone'),
      v.literal('undo_failed'),
    ),
    error: v.optional(v.string()),
    undoClaimToken: v.optional(v.string()),
    undoClaimExpiresAt: v.optional(v.number()),
    createdAt: v.number(),
    undoneAt: v.optional(v.number()),
    updatedAt: v.optional(v.number()),
  })
    .index('by_user_created', ['userId', 'createdAt'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_user_batch', ['userId', 'batchId'])
    .index('by_user_status_created', ['userId', 'status', 'createdAt']),

  // Proactive-agent proposals (task drafts, detected events, automations).
  // Nothing here touches real calendars or boards until accepted; accepting
  // runs the normal tool path and records an aiOperation. `dedupeKey` keeps
  // re-scans of the same email from piling up duplicate suggestions.
  suggestions: defineTable({
    userId: v.string(),
    kind: v.union(v.literal('task'), v.literal('event'), v.literal('automation')),
    status: v.union(
      v.literal('pending'),
      v.literal('accepted'),
      v.literal('dismissed'),
      v.literal('expired'),
    ),
    title: v.string(),
    payload: v.any(),
    // Where this came from: { source: 'email'|'sweep'|'chat', accountId?,
    // threadId?, messageId? } — rendered as a provenance chip in the tray.
    provenance: v.any(),
    dedupeKey: v.optional(v.string()),
    createdAt: v.number(),
    resolvedAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
  })
    .index('by_user_status_created', ['userId', 'status', 'createdAt'])
    .index('by_user_dedupe', ['userId', 'dedupeKey'])
    .index('by_user_created', ['userId', 'createdAt']),

  // Albatross notifications are delivery-independent. A failed web push or
  // email never hides the durable in-app record, and dedupe keys make cron
  // retries, deploys, and DST transitions safe.
  albatrossNotifications: defineTable({
    userId: v.string(),
    type: v.union(
      v.literal('daily_checkin'),
      v.literal('work_question'),
      // A dormant Work reached its wake date.
      v.literal('work_wake'),
      v.literal('approval'),
      v.literal('completion_suggestion'),
      // Retained for notifications written by the earlier mail/event notifier.
      // Current writers do not create these values, but deployed rows must
      // remain readable while they age out of the notification center.
      v.literal('event_suggestion'),
      v.literal('mail_message'),
      // Mail that justified breaking through Focus. Kept distinct from
      // 'mail_message' so the two can be muted independently and so the
      // time-sensitive interruption level is never applied to ordinary mail.
      v.literal('urgent_mail'),
      v.literal('brief_ready'),
      v.literal('agent_error'),
      // Needs you (docs/needs-you.md): the push of one obligation, or the
      // hourly summary push. The in-app list reads the obligations table.
      v.literal('obligation'),
    ),
    title: v.string(),
    body: v.string(),
    entityKind: v.optional(
      v.union(
        v.literal('checkin'),
        v.literal('work'),
        v.literal('project'),
        v.literal('area'),
        v.literal('approval'),
        v.literal('suggestion'),
        v.literal('thread'),
        v.literal('obligation'),
      ),
    ),
    entityId: v.optional(v.string()),
    deepLink: v.string(),
    dedupeKey: v.string(),
    status: v.union(
      v.literal('queued'),
      v.literal('delivered'),
      v.literal('read'),
      v.literal('acted'),
      v.literal('dismissed'),
      v.literal('expired'),
    ),
    scheduledFor: v.number(),
    createdAt: v.number(),
    updatedAt: v.number(),
    readAt: v.optional(v.number()),
    actedAt: v.optional(v.number()),
    // A mail push held by quiet hours or priority-only mode (FEATURES item
    // 12). The row is in the app already; only the push waits. The digest
    // cron clears pushHeldUntil when it sends the digest or the push.
    pushHeldUntil: v.optional(v.number()),
    pushHold: v.optional(
      v.object({
        reason: v.union(v.literal('quiet_hours'), v.literal('priority_only')),
        accountId: v.string(),
        threadId: v.string(),
        messageId: v.optional(v.string()),
        sender: v.optional(v.string()),
        heldAt: v.number(),
        releasedAt: v.optional(v.number()),
        digestId: v.optional(v.id('albatrossNotifications')),
      }),
    ),
  })
    .index('by_user', ['userId'])
    .index('by_user_status_created', ['userId', 'status', 'createdAt'])
    .index('by_user_type_created', ['userId', 'type', 'createdAt'])
    .index('by_user_dedupe', ['userId', 'dedupeKey'])
    .index('by_push_held', ['pushHeldUntil'])
    .index('by_user_push_held', ['userId', 'pushHeldUntil']),

  // Needs you (docs/needs-you.md): one row for each source item and kind.
  // When the source changes, the same row changes. Phase 1 holds mail
  // obligations from Jev and one-time codes. A code row keeps only the id of
  // its mailOneTimeCodes row; the code value stays in that table.
  obligations: defineTable({
    userId: v.string(),
    kind: v.union(
      v.literal('reply'),
      v.literal('action'),
      v.literal('waiting'),
      v.literal('change'),
      v.literal('code'),
      v.literal('rsvp'),
      v.literal('prepare'),
    ),
    state: v.union(
      v.literal('open'),
      v.literal('snoozed'),
      v.literal('done'),
      v.literal('resolved'),
      v.literal('dismissed'),
      v.literal('expired'),
    ),
    source: v.union(
      v.literal('mail'),
      v.literal('slack'),
      v.literal('atlassian'),
      v.literal('granola'),
      v.literal('drive'),
      v.literal('github'),
      v.literal('bitbucket'),
      v.literal('calendar'),
    ),
    // `mail:<accountId>:<threadId>` (lib/obligations/contract.ts mailSourceKey),
    // a content item key, or `calendar:<accountId>:<eventId>`.
    sourceKey: v.string(),
    // Phases 2 to 4: where in the source, and a link that opens it there.
    sourceLabel: v.optional(v.string()),
    url: v.optional(v.string()),
    workTitle: v.optional(v.string()),
    eventId: v.optional(v.string()),
    eventStart: v.optional(v.number()),
    // Calendar items: the calendar of the event, for the RSVP write.
    calendarId: v.optional(v.string()),
    // Phase 1.1: the time of the source message or item. The age rules of a
    // change read it.
    sourceAt: v.optional(v.number()),
    // The next time the sweep must look at this open row: a time-sensitive
    // change leaves Now, a change ages out, a calendar item's event starts.
    sweepAt: v.optional(v.number()),
    // The follow-up push of a `waiting` item after its due time went out.
    followUpAt: v.optional(v.number()),
    accountId: v.optional(v.string()),
    threadId: v.optional(v.string()),
    // The evidence message: the reply anchor and the deep link.
    messageId: v.optional(v.string()),
    // The latest message of the thread when Jev last opened or changed the row.
    sourceMessageId: v.optional(v.string()),
    title: v.string(),
    asker: v.string(),
    askerAddress: v.optional(v.string()),
    why: v.optional(v.string()),
    excerpt: v.optional(v.string()),
    due: v.union(v.literal('today'), v.literal('soon'), v.literal('later'), v.literal('none')),
    dueAt: v.optional(v.number()),
    // What the source says about time and consequence, word for word
    // (lib/obligations/rules.ts RowEvidence). The recommendation cites it.
    evidence: v.optional(
      v.object({
        dueText: v.optional(v.string()),
        dueWholeDay: v.optional(v.boolean()),
        dueField: v.optional(v.boolean()),
        dueSaidAt: v.optional(v.number()),
        dueMessageId: v.optional(v.string()),
        eventLimit: v.optional(v.string()),
        eventLimitAt: v.optional(v.number()),
        reason: v.optional(v.string()),
        reasonAt: v.optional(v.number()),
        reasonMessageId: v.optional(v.string()),
        asks: v.optional(v.number()),
        promise: v.optional(v.boolean()),
        named: v.optional(v.boolean()),
        problem: v.optional(v.string()),
        state: v.optional(v.union(v.literal('review_requested'), v.literal('checks_failed'))),
        refs: v.optional(v.array(v.string())),
        topic: v.optional(v.string()),
      }),
    ),
    workId: v.optional(v.string()),
    probability: v.number(),
    pushLevel: v.union(v.literal('none'), v.literal('normal'), v.literal('time_sensitive')),
    // The last push of this row. The hourly limit counts rows by this time.
    pushedAt: v.optional(v.number()),
    pushCount: v.optional(v.number()),
    notificationId: v.optional(v.id('albatrossNotifications')),
    // A push that waits: quiet hours, or the hourly limit (then a summary).
    // `follow_up`: the one push of a `waiting` item when its due time passes.
    pushHeldUntil: v.optional(v.number()),
    pushHoldReason: v.optional(v.union(v.literal('quiet_hours'), v.literal('limit'), v.literal('follow_up'))),
    // Set when the hourly summary push named this row.
    summarizedAt: v.optional(v.number()),
    codeId: v.optional(v.id('mailOneTimeCodes')),
    codeExpiresAt: v.optional(v.number()),
    // The prepared reply (POST /api/obligations/[id]/draft), for one source message.
    draft: v.optional(
      v.object({
        to: v.array(v.string()),
        cc: v.array(v.string()),
        subject: v.string(),
        body: v.string(),
        sourceMessageId: v.optional(v.string()),
        createdAt: v.number(),
      }),
    ),
    snoozedUntil: v.optional(v.number()),
    openedAt: v.number(),
    closedAt: v.optional(v.number()),
    closeReason: v.optional(
      v.union(
        v.literal('sent_reply'),
        v.literal('user_done'),
        v.literal('user_done_no_reply'),
        v.literal('evidence'),
        v.literal('not_mine'),
        v.literal('code_used'),
        v.literal('expired'),
        v.literal('event_passed'),
        v.literal('aged_out'),
      ),
    ),
    // A close by the user stays closed until the source has a new message.
    closedBy: v.optional(v.union(v.literal('user'), v.literal('source'))),
    // The latest message of the thread when the user closed the row.
    closedMessageId: v.optional(v.string()),
    // The state before the last user action, for Undo (UNDO_WINDOW_MS).
    undo: v.optional(
      v.object({
        until: v.number(),
        state: v.union(v.literal('open'), v.literal('snoozed')),
        snoozedUntil: v.optional(v.number()),
        // Not mine: the correction that the action replaced (null: none).
        correctionId: v.optional(v.string()),
        previousCorrection: v.optional(v.any()),
        // A reply that waits in the outbox: Undo cancels the send first.
        pendingId: v.optional(v.string()),
        // This answer changed the count of its sender, so Undo takes one back.
        counted: v.optional(v.boolean()),
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user_state', ['userId', 'state', 'updatedAt'])
    .index('by_user_source', ['userId', 'sourceKey', 'kind'])
    .index('by_user_work', ['userId', 'workId'])
    .index('by_user_account', ['userId', 'accountId'])
    .index('by_user_closed', ['userId', 'closedAt'])
    .index('by_user_pushed', ['userId', 'pushedAt'])
    .index('by_user_push_held', ['userId', 'pushHeldUntil'])
    .index('by_push_held', ['pushHeldUntil'])
    .index('by_sweep', ['sweepAt'])
    .index('by_closed', ['closedAt']),

  albatrossNotificationPreferences: defineTable({
    userId: v.string(),
    timezone: v.string(),
    eveningCheckinEnabled: v.boolean(),
    eveningCheckinLocalTime: v.string(),
    inAppEnabled: v.boolean(),
    webPushEnabled: v.boolean(),
    nativePushEnabled: v.optional(v.boolean()),
    newMailPushEnabled: v.optional(v.boolean()),
    urgentMailPushEnabled: v.optional(v.boolean()),
    eventSuggestionPushEnabled: v.optional(v.boolean()),
    morningBriefEnabled: v.optional(v.boolean()),
    // Brief delivery (FEATURES items 3, 6, 9): the local hour 5-11 (default 7),
    // the weekend edition (full, light, or off; default light), the Sunday
    // weekly review (default on), and the edition by email (default off).
    briefDeliveryHour: v.optional(v.number()),
    briefWeekendMode: v.optional(v.union(v.literal('full'), v.literal('light'), v.literal('off'))),
    weeklyReviewEnabled: v.optional(v.boolean()),
    briefEmailEnabled: v.optional(v.boolean()),
    // One-time code AutoFill. Offering codes above the keyboard and deleting
    // the mail that carried them are separate consents: the first is a
    // convenience, the second destroys mail, so it is opted into on its own.
    oneTimeCodeAutofillEnabled: v.optional(v.boolean()),
    oneTimeCodeCleanupEnabled: v.optional(v.boolean()),
    // Mail push (FEATURES item 12): priority-only mode, quiet hours in the
    // row's timezone (whole hours 0-23), and VIP senders that always push.
    mailPushMode: v.optional(v.union(v.literal('all'), v.literal('priority'))),
    quietHoursEnabled: v.optional(v.boolean()),
    quietHoursStart: v.optional(v.number()),
    quietHoursEnd: v.optional(v.number()),
    vipSenders: v.optional(v.array(v.string())),
    // Needs you: "Push me when something needs me" (default on). Codes read
    // oneTimeCodeAutofillEnabled, not this switch.
    obligationPushEnabled: v.optional(v.boolean()),
    emailFallbackEnabled: v.boolean(),
    emailFallbackDelayMinutes: v.number(),
    // Explicitly opted-in approximate iPhone location for morning weather.
    // Optional fields keep existing preference rows readable.
    briefLocationEnabled: v.optional(v.boolean()),
    briefLatitude: v.optional(v.number()),
    briefLongitude: v.optional(v.number()),
    briefLocationLabel: v.optional(v.string()),
    briefLocationAccuracy: v.optional(v.number()),
    briefLocationUpdatedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index('by_user', ['userId']),

  webPushSubscriptions: defineTable({
    userId: v.string(),
    endpoint: v.string(),
    p256dh: v.string(),
    auth: v.string(),
    userAgent: v.optional(v.string()),
    status: v.union(v.literal('active'), v.literal('revoked'), v.literal('expired')),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastDeliveredAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_endpoint', ['endpoint']),

  // Native push tokens are scoped to this app install, not to a mail account.
  // Keeping the stable device id alongside the rotating APNs token lets a new
  // token replace the old one atomically without leaving a live stale target.
  mobilePushDevices: defineTable({
    userId: v.string(),
    platform: v.union(v.literal('ios'), v.literal('macos')),
    token: v.string(),
    deviceId: v.string(),
    environment: v.union(v.literal('development'), v.literal('production')),
    appVersion: v.optional(v.string()),
    status: v.union(v.literal('active'), v.literal('revoked'), v.literal('expired')),
    createdAt: v.number(),
    updatedAt: v.number(),
    lastDeliveredAt: v.optional(v.number()),
  })
    .index('by_user', ['userId'])
    .index('by_user_status', ['userId', 'status'])
    .index('by_user_device', ['userId', 'platform', 'deviceId'])
    .index('by_token', ['token']),

  // One row for each device with the Inbox widget (convex/widgetSessions.ts).
  // The widget has no Clerk session. The token itself is never stored here.
  widgetSessions: defineTable({
    userId: v.string(),
    deviceId: v.string(),
    // SHA-256 (hex) of the token.
    tokenHash: v.string(),
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_token', ['tokenHash']),

  notificationDeliveries: defineTable({
    userId: v.string(),
    notificationId: v.id('albatrossNotifications'),
    channel: v.union(
      v.literal('in_app'),
      v.literal('web_push'),
      v.literal('native_push'),
      v.literal('email'),
    ),
    status: v.union(v.literal('queued'), v.literal('sent'), v.literal('failed'), v.literal('suppressed')),
    attemptCount: v.number(),
    providerId: v.optional(v.string()),
    error: v.optional(v.string()),
    scheduledFor: v.number(),
    sentAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_notification', ['notificationId'])
    .index('by_user', ['userId']),

  // One durable receipt per notification/device prevents a transient failure
  // on one install from causing an already-delivered install to receive a
  // duplicate when the aggregate native-push delivery is retried.
  nativePushDeliveries: defineTable({
    userId: v.string(),
    notificationId: v.id('albatrossNotifications'),
    token: v.string(),
    status: v.union(v.literal('delivered'), v.literal('expired'), v.literal('failed')),
    attemptCount: v.number(),
    providerId: v.optional(v.string()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_notification', ['notificationId'])
    .index('by_notification_token', ['notificationId', 'token'])
    .index('by_user', ['userId']),

  albatrossDailyCheckins: defineTable({
    userId: v.string(),
    localDate: v.string(),
    timezone: v.string(),
    status: v.union(v.literal('scheduled'), v.literal('open'), v.literal('answered'), v.literal('skipped')),
    candidateItems: v.array(
      v.object({
        kind: v.union(
          v.literal('work'),
          v.literal('project'),
          v.literal('task'),
          v.literal('event'),
          v.literal('artifact'),
        ),
        id: v.string(),
        title: v.string(),
        suggestedState: v.optional(v.string()),
        evidence: v.array(albatrossSourceRef),
      }),
    ),
    responseText: v.optional(v.string()),
    tomorrowIntentText: v.optional(v.string()),
    // Saving a prompt is deliberately separate from the slower interpretation
    // it triggers. These states let web and iOS confirm the durable write
    // immediately while bounded cron conductors finish the background work.
    reflectionReconcileStatus: v.optional(
      v.union(v.literal('pending'), v.literal('processing'), v.literal('ready'), v.literal('failed')),
    ),
    reflectionReconcileAttempts: v.optional(v.number()),
    reflectionReconcileClaimedAt: v.optional(v.number()),
    reflectionReconcileNextAt: v.optional(v.number()),
    reflectionReconcileError: v.optional(v.string()),
    tomorrowPlanStatus: v.optional(
      v.union(
        v.literal('pending'),
        v.literal('planning'),
        v.literal('ready'),
        v.literal('needs_input'),
        v.literal('failed'),
      ),
    ),
    tomorrowPlanAttempts: v.optional(v.number()),
    tomorrowPlanClaimedAt: v.optional(v.number()),
    tomorrowPlanNextAt: v.optional(v.number()),
    tomorrowPlanError: v.optional(v.string()),
    tomorrowWorkId: v.optional(v.id('albatrossIntents')),
    // The split writes one Work per independent outcome in the answer. The
    // first id mirrors tomorrowWorkId for older clients.
    tomorrowWorkIds: v.optional(v.array(v.string())),
    reconciledChanges: v.optional(
      v.array(
        v.object({
          kind: v.string(),
          id: v.string(),
          previousState: v.optional(v.string()),
          nextState: v.optional(v.string()),
        }),
      ),
    ),
    conversationId: v.string(),
    openedAt: v.optional(v.number()),
    reflectionAnsweredAt: v.optional(v.number()),
    tomorrowIntentAnsweredAt: v.optional(v.number()),
    answeredAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_date', ['userId', 'localDate'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_reflection_reconcile', ['reflectionReconcileStatus', 'reflectionReconcileNextAt'])
    .index('by_tomorrow_plan', ['tomorrowPlanStatus', 'tomorrowPlanNextAt']),

  rateLimits: defineTable({
    userId: v.string(),
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
    expiresAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_key_window', ['userId', 'key', 'windowStart'])
    .index('by_expires', ['expiresAt']),

  // --- MCP connectors: remote MCP servers/APIs a user opts
  // into so their items feed the Daily Brief, search, and tasks. Mirrors the
  // connectedAccounts/providerGrants split — display row here, secrets in
  // mcpCredentials, normalized items in mcpItems. ---
  mcpConnections: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    server: v.union(
      v.literal('github'),
      v.literal('bitbucket'),
      v.literal('jira'),
      v.literal('slack'),
      v.literal('granola'),
    ),
    serverUrl: v.string(),
    authKind: v.union(v.literal('token'), v.literal('oauth')),
    // The connection state only (AI-7). `error` means the user must
    // reconnect; a failed or partial sync never sets it.
    status: v.union(v.literal('connected'), v.literal('disconnected'), v.literal('error')),
    displayName: v.optional(v.string()),
    scopes: v.array(v.string()),
    // Per-connection toggles — opt-in by default with opt-out, per the design.
    includeInBrief: v.boolean(),
    includeInSearch: v.boolean(),
    lastSyncedAt: v.optional(v.number()),
    // The reconnect reason, when `status` is `error`.
    error: v.optional(v.string()),
    // The problem from the last sync, cleared by a clean sync. `lastSyncOkAt`
    // is when a sync last reached the source and saved items (a partial sync
    // counts), so `lastSyncOkAt >= lastSyncErrorAt` means a partial sync.
    lastSyncError: v.optional(v.string()),
    lastSyncErrorAt: v.optional(v.number()),
    lastSyncOkAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_connection', ['userId', 'connectionId'])
    .index('by_connection', ['connectionId'])
    .index('by_status', ['status'])
    .index('by_server_status', ['server', 'status']),

  mcpCredentials: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    server: v.string(),
    accessTokenEncrypted: v.optional(v.string()),
    refreshTokenEncrypted: v.optional(v.string()),
    // Dynamic OAuth MCP registrations persist the encrypted client metadata
    // beside their rotating access and refresh tokens.
    oauthClientInformationEncrypted: v.optional(v.string()),
    expiresAt: v.optional(v.number()),
    fingerprint: v.optional(v.string()),
    masked: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_connection', ['userId', 'connectionId']),

  mcpOAuthStates: defineTable({
    userId: v.string(),
    state: v.string(),
    server: v.string(),
    payloadEncrypted: v.string(),
    nativeCallback: v.optional(v.boolean()),
    expiresAt: v.number(),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_state', ['state'])
    .index('by_expires', ['expiresAt']),

  mcpItems: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    server: v.union(
      v.literal('github'),
      v.literal('bitbucket'),
      v.literal('jira'),
      v.literal('slack'),
      v.literal('granola'),
    ),
    externalId: v.string(),
    kind: v.string(),
    title: v.string(),
    summary: v.optional(v.string()),
    url: v.optional(v.string()),
    state: v.optional(v.string()),
    author: v.optional(v.string()),
    organization: v.optional(v.string()),
    repository: v.optional(v.string()),
    sha: v.optional(v.string()),
    assignedToUser: v.optional(v.boolean()),
    updatedAtSource: v.optional(v.number()),
    raw: v.optional(v.any()),
    searchText: v.string(),
    // Hash of the synced item and the area inputs that matched it. A sync
    // skips every write for the item when the hash is equal.
    syncHash: v.optional(v.string()),
    // The last sync that returned this item. It moves at most once a day, and
    // the daily prune deletes items that no sync returned for 14 days.
    lastSeenAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_connection_seen', ['connectionId', 'lastSeenAt'])
    .index('by_user_external', ['userId', 'externalId'])
    .index('by_user_connection', ['userId', 'connectionId'])
    .index('by_user_connection_updated', ['userId', 'connectionId', 'updatedAtSource'])
    .index('by_connection_external', ['connectionId', 'externalId'])
    .index('by_narrative_updated', ['userId', 'updatedAt'])
    .index('by_user_updated', ['userId', 'updatedAtSource'])
    .searchIndex('by_search_text', {
      searchField: 'searchText',
      filterFields: ['userId', 'server', 'connectionId', 'kind', 'state', 'repository', 'organization'],
    }),

  mcpSyncStates: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    server: v.string(),
    accountEmail: v.optional(v.string()),
    workspaceName: v.optional(v.string()),
    status: v.union(v.literal('idle'), v.literal('syncing'), v.literal('ready'), v.literal('error')),
    lastSyncedAt: v.optional(v.number()),
    lastCursor: v.optional(v.string()),
    itemCount: v.optional(v.number()),
    error: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_connection', ['userId', 'connectionId']),

  // Links a Lab86 task card to the external MCP item it was created from, so
  // closing the item (during sync) can auto-complete the task — "external wins
  // for status, user wins for intent".
  mcpTaskLinks: defineTable({
    userId: v.string(),
    connectionId: v.string(),
    server: v.string(),
    externalId: v.string(),
    cardId: v.string(),
    // Last state we reconciled to the card, so we only act on real transitions.
    lastSyncedState: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_connection', ['userId', 'connectionId'])
    .index('by_connection_external', ['connectionId', 'externalId']),

  // One row per Daily Brief edition (FEATURES item 5): writer time, model
  // cost, tokens, and whether the edition fell back or ran out of budget.
  // Updated on each attempt with the edition's running totals. An admin-only
  // summary reads it (dailyReports.editionTelemetrySummary).
  briefEditionTelemetry: defineTable({
    userId: v.string(),
    reportId: v.string(),
    kind: v.string(),
    timeMs: v.number(),
    costUsd: v.number(),
    inputTokens: v.number(),
    outputTokens: v.number(),
    calls: v.number(),
    fallback: v.boolean(),
    exhausted: v.optional(v.union(v.literal('time'), v.literal('cost'))),
    attempts: v.number(),
    // Milliseconds in each stage of the edition job, summed over its attempts.
    stages: v.optional(
      v.object({
        queued: v.optional(v.number()),
        sources: v.optional(v.number()),
        composition: v.optional(v.number()),
        prose: v.optional(v.number()),
        editorial: v.optional(v.number()),
        save: v.optional(v.number()),
      }),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_report', ['userId', 'reportId'])
    .index('by_updated', ['updatedAt']),

  // One row per user action on a brief item (brief round 2026-09-22). The
  // generator reads nothing from here yet; the rows measure which regions and
  // actions earn use, so scoring changes can be checked against real use.
  briefItemEvents: defineTable({
    userId: v.string(),
    reportId: v.optional(v.string()),
    surface: v.union(v.literal('daily'), v.literal('area')),
    regionId: v.string(),
    action: v.string(),
    refKind: v.string(),
    refId: v.string(),
    refAccount: v.optional(v.string()),
    outcome: v.union(v.literal('done'), v.literal('failed'), v.literal('undone'), v.literal('opened')),
    createdAt: v.number(),
  })
    .index('by_user', ['userId'])
    .index('by_user_created', ['userId', 'createdAt']),
});
