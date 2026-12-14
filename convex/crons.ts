import { cronJobs } from 'convex/server';
import { internal } from './_generated/api';

const crons = cronJobs();
crons.interval('check selected mail', { minutes: 1 }, internal.mailAgents.checkSelections, {});
crons.interval('process mail agents', { minutes: 1 }, internal.mailAgents.tick, {});
crons.interval('recover brief jobs', { minutes: 1 }, internal.briefJobs.recover, {});
// Step runs: requeue lost leases and deliver due runs (convex/albatrossStepRuns.ts).
crons.interval('recover step runs', { minutes: 1 }, internal.albatrossStepRuns.recover, {});
// Saved sign-ins that still wait for their Browserbase delete.
crons.interval('saved sign-in deletions', { hours: 1 }, internal.albatrossStepRuns.contextDeletionTick, {});
// Secure details: use history older than 90 days and ended "Allow once" grants go.
crons.interval('secure details prune', { hours: 6 }, internal.secureDetails.prune, {});
// Durable cursors/leases make interrupted narrative runs resumable. No opted-in users = no work.
crons.interval('shared narrative memory', { hours: 1 }, internal.narrative.tick, {});

export const CONTINUOUS_EXECUTION_CRON_NAMES = {
  scheduling: 'Work scheduling conductor',
  reflection: 'check-in reflection reconciliation',
  tomorrow: 'tomorrow planning conductor',
  evidence: 'evidence reconciliation conductor',
  mailWatch: 'step mail watch conductor',
  recovery: 'passed block recovery',
  review: 'shape-aware Work review',
  wake: 'horizon wake',
} as const;

// Classify corpus threads that predate write-time classification (and any row
// a writer ever missed). The mutation chains itself while full batches keep
// coming back, so this cron is just the ignition; once the backlog is empty it
// is a single cheap indexed read per run.
crons.interval('classify unclassified corpus threads', { minutes: 10 }, internal.smart.classifyBacklog, {});
crons.interval('queue Jev corpus assessments', { minutes: 10 }, internal.jev.queueUnassessed, {});
crons.interval('Jev mail classification', { minutes: 5 }, internal.jev.tick, {});

// File the morning Daily Brief. Runs at the top of every hour and fires
// per-user when their local clock hits 07:00 — the action reads each user's
// calendar timezone and calls back into the app to generate. (Mornings only;
// manual generation covers the rest.)
crons.hourly('daily report editions', { minuteUTC: 0 }, internal.dailyReports.tick, {});
// Area living briefs refresh every 3 hours without force; unchanged areas are
// skipped by the source-revision check.
crons.interval('area brief refresh', { hours: 3 }, internal.dailyReports.areaRefreshTick, {});

// Poll each connected user's calendars for changes every 15 minutes — a
// safety net over the webhook-driven event deltas.
crons.interval('calendar resync', { minutes: 15 }, internal.calendarSync.tick, {});

// Contacts: one full pass for each mailbox a day. The hourly check calls the
// app only for users with a due mailbox; webhooks carry the changes between.
crons.interval('contacts sync', { hours: 1 }, internal.contacts.tick, {});

// File new mail threads into the user's areas every 30 minutes: deterministic
// fact matches first, then one nano-LLM verdict for the rest (candidate-only).
crons.interval('area classify', { minutes: 30 }, internal.albatross.classifyTick, {});
// Shapes for Work captured before shapes existed. Each pass reads only
// unshaped Work, so the job does less every hour and then does nothing.
crons.interval('shape backfill', { hours: 1 }, internal.albatross.shapeBackfillTick, {});

// Unstick intent plans whose generation was killed mid-flight (deploys
// replace the Next container; SIGTERM skips the planError catch). Re-kicks
// stale 'planning' intents through the app, then fails them gracefully.
crons.interval('plan reconcile', { minutes: 5 }, internal.albatrossIntents.planReconcileTick, {});

// Keep concrete Work scheduled. Existing or passed blocks are authoritative;
// only never-scheduled plans enter this loop, with a six-hour retry lease.
crons.interval(
  CONTINUOUS_EXECUTION_CRON_NAMES.scheduling,
  { minutes: 15 },
  internal.albatrossIntents.conductorTick,
  {},
);

// Local-time Albatross check-ins and their multi-channel delivery outbox.
// Each target is deduped by user + local date, so a 15-minute cadence remains
// safe across deploys, retries, and daylight-saving transitions.
// The step-run conductor: starts a run on the current step of Work the user
// touched, when an agent can carry that step. The app checks flags and orders.
crons.interval('albatross step runs', { minutes: 15 }, internal.albatrossStepRuns.autoTick, {});
crons.interval('albatross notifications', { minutes: 15 }, internal.albatrossNotifications.tick, {});

// Check-in writes return as soon as Convex owns the user's words. These two
// conductors perform the slower interpretation and tomorrow planning without
// making mobile keep a sheet open for an AI round-trip.
crons.interval(
  CONTINUOUS_EXECUTION_CRON_NAMES.reflection,
  { minutes: 2 },
  internal.albatrossNotifications.reflectionReconcileTick,
  {},
);
crons.interval(
  CONTINUOUS_EXECUTION_CRON_NAMES.tomorrow,
  { minutes: 2 },
  internal.albatrossNotifications.tomorrowPlanTick,
  {},
);

// Proof can arrive from Mail or chat while no Work surface is open. Advance
// that Work asynchronously, after the evidence itself is safely stored.
crons.interval(
  CONTINUOUS_EXECUTION_CRON_NAMES.evidence,
  { minutes: 5 },
  internal.albatrossWorkV2.evidenceReconcileTick,
  {},
);

// A step that expects a mail confirmation watches the inbox through a poll:
// recent confirmable threads meet the evidence gate, and a receipt checks the
// step off with the thread bound as step evidence.
crons.interval(
  CONTINUOUS_EXECUTION_CRON_NAMES.mailWatch,
  { minutes: 15 },
  internal.albatrossWorkV2.mailWatchTick,
  {},
);

// Passed calendar blocks and shape-aware quiet Work are separate signals: one
// needs a recovery choice now; the other deserves an occasional review.
crons.interval(
  CONTINUOUS_EXECUTION_CRON_NAMES.recovery,
  { minutes: 5 },
  internal.albatrossNotifications.missedMoveTick,
  {},
);
crons.hourly(
  CONTINUOUS_EXECUTION_CRON_NAMES.review,
  { minuteUTC: 23 },
  internal.albatrossNotifications.stalenessReviewTick,
  {},
);

// Dormant Work wakes once, on its own date, with one calm line. The daily
// pass runs at 12:00 UTC so a "November 1" sleep ends in the US morning.
crons.daily(
  CONTINUOUS_EXECUTION_CRON_NAMES.wake,
  { hourUTC: 12, minuteUTC: 0 },
  internal.albatrossWorkV2.horizonWakeTick,
  {},
);

// Project-scoped routines materialize durable tasks, questions, and in-app
// notifications. Stable local-date run keys make this safe across retries,
// deploys, and DST transitions.
crons.interval('albatross routines', { minutes: 5 }, internal.albatrossRoutines.tick, {});

// Poll each user's connected tool servers/APIs every 20 minutes
// so brief/search items stay current.
crons.interval('mcp sync', { minutes: 20 }, internal.mcpSync.tick, {});
// Atlassian personal data reporting for the Atlassian sign-in. Atlassian's
// default reporting cycle is 7 days, and an app must not report an account
// more often than its cycle.
crons.weekly(
  'atlassian personal data report',
  { dayOfWeek: 'monday', hourUTC: 9, minuteUTC: 0 },
  internal.mcpSync.atlassianPrivacyTick,
  {},
);
crons.interval('connected content and Brief preparation', { minutes: 2 }, internal.content.tick, {});

// Disconnect normally schedules its own bounded cleanup chain. This sweep is
// the recovery path if a deploy interrupts that chain between batches.
crons.interval('mcp disconnect cleanup', { minutes: 30 }, internal.mcp.sweepDisconnectedConnections, {});
// Connector items that no sync returned for 14 days, and that no task links,
// go with their evidence and content rows. Bounded pages, once a day.
crons.daily('mcp stale item prune', { hourUTC: 9, minuteUTC: 7 }, internal.mcp.pruneStaleItemsTick, {});

// Mail repair (SYNC-3): retry failed Nylas webhook events with backoff, and
// sweep each connected mailbox's recent mail for changes a lost event missed.
crons.interval('mail corpus repair', { minutes: 30 }, internal.mailCorpus.repairTick, {});
// Direct Google accounts (grant id google:<UUID>) have no Nylas
// webhooks. The app reads the Gmail History of each one every 2 minutes.
crons.interval('google mail history sync', { minutes: 2 }, internal.googleDirect.historyTick, {});
// Direct Google push (LAB86_GOOGLE_*_PUSH flags, all off by default): make,
// renew, and stop Gmail watches and Calendar and Drive channels. With all
// flags off and no rows, the app answers at once and does nothing.
crons.interval('google push renewal', { hours: 1 }, internal.googlePush.renewalTick, {});
// Attachment files in our own encrypted storage: move each unfinished backfill
// one page, then ask the app to store a few queued files for each user.
crons.interval('mail attachment files', { minutes: 5 }, internal.mailAttachments.tick, {});
// Snoozed threads come back to the inbox when due (MUT-1).
crons.interval('mail snooze wake', { minutes: 5 }, internal.mailCorpus.snoozeTick, {});

// Held mail pushes (quiet hours, priority-only mode) go out as one digest
// when their hold ends. It posts to the app only when a hold is due.
crons.interval('mail push digest', { minutes: 15 }, internal.albatrossNotifications.mailDigestTick, {});

crons.interval('mcp oauth state cleanup', { minutes: 30 }, internal.mcp.sweepExpiredOAuthStates, {});

// The loop alarm: one email to the owner when a user's background model cost
// passes the threshold in 24 hours. It only tells; it never stops a user.
crons.hourly('model cost alarm', { minuteUTC: 17 }, internal.aiCostAlarm.tick, {});

// The failure alarm: one email to the owner when model calls, tools, runs, or
// brief editions fail, and one when they recover (docs/ops-signals.md).
crons.interval('ops health alarm', { minutes: 15 }, internal.opsHealth.tick, {});

// Retention for tables that otherwise grow with no limit: expired one-time
// codes, processed webhook payloads older than 14 days, lapsed rate-limit
// windows, and expired OAuth states. The sweep reschedules itself while a
// batch comes back full.
crons.hourly('retention sweep', { minuteUTC: 41 }, internal.retention.sweep, {});

// A mailbox that stays in `error` (reconnect needed) for 30 days loses its
// stored corpus in bounded batches. The account row stays for Reconnect.
crons.daily(
  'dead account purge',
  { hourUTC: 10, minuteUTC: 13 },
  internal.deadAccounts.purgeDeadAccountsTick,
  {},
);

// Shared browser sessions use keepAlive. End the stale ones at Browserbase and
// in the ledger, so no pane shows a dead live view.
crons.interval(
  'albatross browser session sweep',
  { minutes: 30 },
  internal.albatrossBrowserSessions.sweepStaleSessionsTick,
  {},
);

// Google Cross-Account Protection rows (googleSecurityEvents and
// googleSecurityAudit) expire after 30 days.
crons.daily(
  'google security event sweep',
  { hourUTC: 10, minuteUTC: 37 },
  internal.googleSecurity.sweepExpired,
  {},
);

export default crons;
