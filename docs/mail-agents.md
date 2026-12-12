# Inbox agents

Open **Agents** from the sidebar on the web, iPhone or Mac. You can also ask in chat, “Watch for quotes from example.com. Track the vendor, price and lead time. Prepare a reply asking about any missing terms.” Chat saves a proposal. Review its mailbox, filters, instructions and action in Agents, then choose **Start agent**.

Each agent watches one connected mailbox. Use an exact email address or domain, a phrase in the subject, or both. Subject matching ignores case. When both filters are set, both must match. You can name up to four tracker columns and keep up to twelve agents, including paused agents and proposals.

- **Prepare a reply** puts an editable response in Review. Check the original message, sender, sending mailbox and text before choosing **Approve & send**. This sends immediately to that one sender without adding a signature.
- **Propose a task** prepares a title. **Approve & create task** adds a card to the default board with a link to the source email.
- **Track only** records matching rows automatically. It never creates a task or sends mail.

Review focuses on decisions, failed checks and actions with an unknown result. Table shows the extracted columns for a selected agent. Board groups the same rows by status. On a phone, Table stacks the fields under each conversation and Board groups them in sections. The workspace shows up to 100 recent items requiring attention and 100 other recent updates. Filter by agent to see its own recent rows. A blank extracted value means the model didn't find a value in the available text. Confirm important terms in the original mail.

## What runs in the background

Checks use newly imported mail from the time you start or resume. A historical import doesn't start the agent. **Check last 20** separately checks the latest message per conversation among the mailbox's 20 most recent messages. It skips messages already registered for that agent. Use **Pause** to stop an agent. The watch pause in Standing orders also stops processing. Remove a paused agent or proposal to delete its tracker history. That leaves mail and created tasks in place.

The server filters mail before calling the configured model provider. A matching message can share the rule, requested column names, sender, subject, date and a body excerpt with that provider. Normal model usage limits apply. The model processes text only, without attachments, browsing or action tools. It may miss details outside the excerpt. The tracker retains the message reference, a short excerpt, extracted values, proposed text and decision state. Its records follow mailbox and account deletion and are included in account exports.

## Delivery and recovery

A minute job finds due work and forwards only item IDs to the authenticated worker. The worker claims an expiring lease and verifies that the mailbox is connected and the source is current. A paused check waits. Analysis failures retry up to three attempts before appearing in Review. A completed proposal can trigger an in-app notification and a phone alert subject to mail notification settings and quiet hours.

Only the signed-in action endpoint can approve an item. It verifies the recorded version and checks the latest synced conversation again before locking the item for execution. The stored source fixes the mailbox, recipient and thread. A changed source retires the action. An expired execution lock or an unconfirmed provider result moves to **Check result**. Inspect Sent or the board before closing that item. The worker never replays the action.
