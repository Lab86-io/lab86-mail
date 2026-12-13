# Talk to Albatross and delegate work

On iPhone or Mac, open **Agents**. You can start talking before setting up any recurring checks.

- **Talk** opens a hands-free conversation. Choose **Start talking** to turn on the microphone. Albatross sends your words to chat after a short pause, reads its answer aloud and listens for your next question. Choose **Interrupt** to speak before the answer ends. **Pause** stops listening and playback. **Close** returns to the transcript. You can also start voice mode from the waveform in Chat.
- The microphone beside a text field lets you dictate and edit before sending. In Chat and Work, turn on **Speak replies** to hear answers. Hands-free mode pauses for approval cards and forms. Respond to those directly in chat.
- **Ask now** opens a new chat with the question you typed or dictated. Try “Check tomorrow’s meetings against my mail. What decisions do I owe?” Then ask a follow-up like “Which deadlines are firm?”
- **Work on it** starts a separate assignment after you confirm. Or say “Keep working on that in the background” in a general chat. Review the instruction on the approval card and choose **Start work**. To work within an existing thread, give the instruction there.

The server can continue an assignment after you leave the app. Voice input only runs while you’re using the app. Closing a conversation leaves submitted requests in place. **Recent work** in the unfiltered Agents view shows up to four recent assignments. Open a thread to see live progress, redirect the work, answer a question, review results or stop a run. The Work list keeps older threads.

An ordinary assignment can use connected tools and make private changes such as preparing a document. Invitations and replies to invitations require separate approval. The configured model provider, tool permissions and normal run limits apply. Avoid dictating credentials or confidential numbers.

## Inbox agents

Open **Agents** from the sidebar on the web, iPhone or Mac. You can also ask in chat, “Watch for quotes from example.com. Track the vendor, price and lead time. Prepare a reply asking about any missing terms.” Chat saves a proposal. Review its mailbox, filters, instructions and action in Agents, then choose **Start agent**.

Each agent watches one connected mailbox. Use an exact email address or domain, a phrase in the subject, or both. Subject matching ignores case. When both filters are set, both must match. You can name up to four tracker columns and keep up to twelve agents, including paused agents and proposals.

- **Prepare a reply** puts an editable response in Review. Check the original message, sender, sending mailbox and text before choosing **Approve & send**. This sends immediately to that one sender without adding a signature.
- **Propose a task** prepares a title. **Approve & create task** adds a card to the default board with a link to the source email.
- **Propose research** prepares a decision summary and an editable investigation. For example, use **Meeting prep** to compare an agenda with the calendar and earlier commitments. Check the scope and choose **Approve & investigate**. Follow the result in Work.
- **Track only** records matching rows automatically. It never creates a task or sends mail.

Review focuses on decisions, failed checks and actions with an unknown result. Table shows the extracted columns for a selected agent. Board groups the same rows by status. On a phone, Table stacks the fields under each conversation and Board groups them in sections. The workspace shows up to 100 recent items requiring attention and 100 other recent updates. Filter by agent to see its own recent rows. A blank extracted value means the model didn't find a value in the available text. Confirm important terms in the original mail.

On iPhone and Mac you can also **Investigate** a pending reply, proposed task or tracked message. Ask a question in the review sheet. This leaves the original decision open. Email investigations can read the linked thread, check connected sources and search the web. Their background runs cannot change those sources, send mail or operate an interactive browser. The thread retains the source reference when you return to discuss the findings.

## What runs in the background

Checks use newly imported mail from the time you start or resume. A historical import doesn't start the agent. **Check last 20** separately checks the latest message per conversation among the mailbox's 20 most recent messages. It skips messages already registered for that agent. Use **Pause** to stop an agent. The watch pause in Standing orders also stops processing. Remove a paused agent or proposal to delete its tracker history. Mail, created tasks and started Work threads remain available. Stop a running assignment from its thread.

The server filters mail before calling the configured model provider. A matching message can share the rule, requested column names, sender, subject, date and a body excerpt with that provider. Normal model usage limits apply. The initial matching pass processes text only, without attachments, browsing or action tools. It may miss details outside the excerpt. The tracker retains the message reference, a short excerpt, extracted values, proposed text and decision state. Its records follow mailbox and account deletion and are included in account exports.

## Delivery and recovery

A minute job finds due work and forwards only item IDs to the authenticated worker. The worker claims an expiring lease and verifies that the mailbox is connected and the source is current. A paused check waits. Analysis failures retry up to three attempts before appearing in Review. A completed proposal can trigger an in-app notification and a phone alert subject to mail notification settings and quiet hours.

Only the signed-in action endpoint can approve an item. It verifies the recorded version and checks the latest synced conversation again before locking the item for execution. The stored source fixes the mailbox, recipient and thread. A changed source retires the action. An expired execution lock or an unconfirmed provider result moves to **Check result**. Inspect Sent or the board before closing that item. The worker never replays the action.

Starting an investigation records the approval, creates the thread and queues its first run in one transaction. If the queue is full the decision stays open. Retrying the same approval after a network interruption opens the original thread. A receipt saying the investigation started confirms that it was queued. Check Work for the outcome.
