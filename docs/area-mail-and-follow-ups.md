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

On the web, select one conversation and choose **Watch for reply**. On iPhone, touch and hold a conversation for the same action. For a more specific decision, ask “Let me know when they confirm the final quantity.” The agent can list watches and stop a named one. The inbox also lists active Area watches under **Waiting for replies**.

| Stage | Persistent state and checks |
| --- | --- |
| Start | Resolve the latest outgoing message among the last 100 messages of the connected account and thread. Derive external recipients from the sent copy. Check Area membership if provided. Store the requirement, sent evidence and waiting Work in one transaction. |
| Retry | The sent message's database ID identifies an existing follow-up for that owner. Return its saved requirement on duplicate requests. If the watch belongs elsewhere, offer to open that Work without moving or duplicating it. A later outgoing message can have its own follow-up. |
| Wait | The existing mail-watch scheduler claims the Work. A per-Work scan uses the account and thread index. A brief can also run a combined scan. Check messages newer than the watch start and the original sent message. Reject self mail, other threads, unexpected senders, list mail and automated responses. |
| Evaluate | The configured evidence judge checks whether a candidate actually answers the requirement. A failed judge leaves the watch waiting. The per-Work checkpoint remembers up to 64 negative decisions by message version. Updated content can be checked again. |
| Hand back | Recheck the watch ID, owner, connected account, pause switch and candidate. Save the evidence, reactivate the Work and enqueue one notification linked to the exact message in the same transaction. The next brief can surface the reply. The user decides what to do next. |
| Stop | Clear the watch and archive its Work. A late scan cannot revive it. Starting again creates a new Work and preserves the old evidence. The conversation stays in the mailbox. |

**Standing orders → Reply and step watches** suspends checks. The list shows the latest 200 standalone follow-ups matching the requested Area. A follow-up created outside an Area can be reviewed by asking the general assistant. Existing Work can still use its broader progress-based watch when a person answers in a different thread. Standalone watches are intentionally tied to one conversation. A watch cannot send, forward or delete mail.

## iPhone widget

Add **Albatross → Inbox** to the Home Screen or the rectangular Lock Screen position. The medium widget has individual thread links and an Ask shortcut. Small and Lock Screen taps open the first unread conversation. Empty snapshots link to Mail.

The app writes at most three recent unread sender and subject summaries, timestamps and routing IDs into the existing App Group. The widget receives no credentials or message bodies. It marks content privacy sensitive and expires the projection after 24 hours. Account changes and sign-out clear the snapshot. Freshness depends on the app receiving mail updates and WidgetKit scheduling a refresh. The widget does not independently poll a provider.

## Extending the system

Keep each future assignment explicit about who requested it, its source references, what counts as evidence, when work stops, and what the user will receive. Reuse the Work lifecycle, lease, evidence gate, notification preferences and normal approval rules. A new trigger needs tests for duplicate starts, unavailable dependencies, stale results, cancellation and cross-account isolation.

The integration tests use synthetic mail and an injected evidence judge. Run `bun test tests/mail-corpus-runtime.test.ts tests/area-inbox-context.test.ts tests/albatross-reply-watch-runtime.test.ts`. Native projection, routing and tool contracts are covered by `InboxWidgetTests` in the generated Xcode project.
