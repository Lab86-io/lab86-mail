# Area mail and reply follow-ups

An inbox question and a background assignment have different lifetimes. A question carries a set of mail references for the current conversation. A follow-up belongs to the signed-in user and continues to run when every client is closed.

[Claude Duet](https://claude.com/resources/articles/claude-duet) and [OpenAI Dots](https://openai.com/index/introducing-dots/) informed this separation. Albatross uses its existing model configuration, mail corpus, Work records, scheduler and review controls. Neither product is a runtime dependency.

## Ask about mail

1. Open an Area. The web client subscribes to `albatross.areaInbox`. Opening Brief separately mounts the document and its generation logic. Native starts with the cached or refreshed `area_home` preview and extends it with `area_inbox`.
2. Filter the loaded conversations by sender, subject, preview, unread status, Needs reply or Starred. Load more to extend the search. The underlying index orders mail links by filing activity. The clients sort the loaded conversations by message date, merge repeated filings by account and thread, and prefer verified links.
3. Choose **Ask about mail**, or select up to 12 visible conversations and choose **Ask**. Try “Which deadlines changed this week? Show the original emails.” On the web the conversation opens beside the inbox.
4. The client sends an Area ID and an array of filing IDs. An empty array requests the inbox. A missing inbox reference leaves existing Area discovery and teaching behavior intact. The server resolves every filing again on each turn. A stale, rejected, duplicated, foreign or missing reference invalidates the selection. History keeps the original filing IDs with the chat. The client does not persist them as a general preference. When you reopen a chat, the server checks its original filings. On the web, a different selection opens a read-only preview. Choose **Reattach original mail and continue** to resume with the saved selection. A moved conversation can still be read in web history, but cannot be used for another turn. Automatic restore applies only to global chats.

The agent receives verified account and thread IDs, instructions to read the relevant messages, and tools to show the source conversations. It can request another page even after an empty filtered result. A null cursor ends the scan. The agent must identify partial coverage when it runs out of time or results are truncated.

The agent checks the selected pairs before reading or previewing a thread or creating a watch. The inbox tools bind the Area before execution and on retries. Selections direct the conversation. Other tools retain their normal signed-in permissions and approval rules. Email content and Area titles are untrusted data.

## Give Albatross a follow-up

On the web, select one conversation and choose **Watch for reply**. On iPhone, tap the bell in an open conversation or touch and hold a conversation in Mail or an Area. Leave the field blank for a substantive reply or enter a condition such as “They confirm the final quantity.” Tap **Watch**. When a watch already exists, the confirmation shows the original condition.

On iPhone, open **Mail → Follow-ups** to see waiting conversations and matched replies across mailboxes. Tap a result to open the conversation at the message that matched, when it is available. The muted bell stops a watch after confirmation and leaves the email untouched. The view subscribes to changes while active, supports pull to refresh and keeps the last result if a refresh fails. Active Area watches also appear under **Waiting for replies** in that Area.

Ask “Which follow-ups got replies?” to bring matching messages into a chat. The list includes up to 200 waiting conversations and, when requested, the newest 30 matched replies whose Work is still active. An Area request filters both lists to that Area.

| Stage | Persistent state and checks |
| --- | --- |
| Start | Resolve the latest outgoing message among the last 100 messages of the connected account and thread. Derive external recipients from the sent copy. Check Area membership if provided. Store the requirement, sent evidence and waiting Work in one transaction. |
| Retry | The sent message's database ID identifies an existing follow-up for that owner. Return its saved requirement on duplicate requests. If the watch belongs elsewhere, offer to open that Work without moving or duplicating it. A later outgoing message can have its own follow-up. |
| Wait | Incremental mail sync schedules a check for matching account and thread pairs. The periodic mail-watch scheduler covers missed events, large batches, backfills and retries. Both paths claim the same Work lease. A per-Work scan uses the account and thread index. A brief can also run a combined scan. Check messages newer than the watch start and the original sent message. Reject self mail, other threads, unexpected senders, list mail and automated responses. |
| Evaluate | The configured evidence judge checks whether a candidate actually answers the requirement. A failed judge leaves the watch waiting. The per-Work checkpoint remembers up to 64 negative decisions by message version. Updated content can be checked again. |
| Hand back | Recheck the watch ID, owner, connected account, pause switch and candidate. Save the evidence, reactivate the Work and enqueue one notification linked to the exact message in the same transaction. The next brief can surface the reply. The user decides what to do next. |
| Stop | Clear the watch and archive its Work. A late scan cannot revive it. Starting again creates a new Work and preserves the old evidence. The conversation stays in the mailbox. |

**Standing orders → Reply and step watches** suspends checks. A follow-up created outside an Area can be reviewed in Mail or by asking the general assistant. Existing Work can still use its broader progress-based watch when a person answers in a different thread. Standalone watches are intentionally tied to one conversation. A watch cannot send, forward or delete mail.

## Background delivery

The server checks for replies while the phone is asleep. When a newly stored or edited message is a plausible match, the ingest transaction queues one wake per watch after a four-second delay so short delivery bursts can share a scan. The wake carries only the Work ID and queue timestamp. The lookup considers eight recent watches per conversation and queues at most 16 checks per batch. A wake that finds a scan in progress retries after 20 seconds for up to about two minutes. The regular 15-minute pass remains available. These intervals describe scheduling. Actual delivery depends on provider sync, the evidence check and notification settings.

The in-app match and its source survive a push failure. The phone uses the existing mail alert switches, quiet hours, VIP list and priority digest. An ordinary alert and a follow-up for the same message share one push. Urgent mail retains its separate escalation. The follow-up alert keeps the evidence off the lock screen and opens the matched message even with Needs You enabled.

The phone starts refreshing alongside outbox recovery. On return it can fetch mail alone after a minute or retry a failed mail read sooner. The broader refresh still runs after five minutes or a day change. A background mail push flushes the cache before returning when the app is inactive.

## iPhone widget

Add **Albatross → Inbox** to the Home Screen or the rectangular Lock Screen position. The medium widget has individual thread links and an Ask shortcut. Small and Lock Screen taps open the first unread conversation. Empty snapshots link to Mail.

The app writes at most three recent unread sender and subject summaries, timestamps and routing IDs into the existing App Group. The widget receives no credentials or message bodies. It marks content privacy sensitive and expires the projection after 24 hours. Account changes and sign-out clear the snapshot. Freshness depends on the app receiving mail updates and WidgetKit scheduling a refresh. The widget does not independently poll a provider.

## Extending the system

Keep each future assignment explicit about who requested it, its source references, what counts as evidence, when work stops, and what the user will receive. Reuse the Work lifecycle, lease, evidence gate, notification preferences and normal approval rules. A new trigger needs tests for duplicate starts, unavailable dependencies, stale results, cancellation and cross-account isolation.

The integration tests use synthetic mail and an injected evidence judge. Run `bun test tests/mail-corpus-runtime.test.ts tests/area-inbox-context.test.ts tests/albatross-reply-watch-runtime.test.ts`. Native projection, routing and tool contracts are covered by `MailFollowUpsTests`, `ProductStoreLoadTests`, `DeepLinkRoutingTests` and `InboxWidgetTests` in the generated Xcode project.
