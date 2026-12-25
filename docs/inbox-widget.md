# The Inbox widget

The Inbox widget answers one question on the Home Screen and the Lock Screen: what in my inbox needs me?
It shows real conversations. A person can close one of them without the app.

## What each size shows

| Size | Content | Buttons |
| --- | --- | --- |
| Small | The first conversation: why it is first, the person, and what they asked | Done or Archive. A tap opens the conversation. |
| Medium | The first conversation, and the next one in one line | Reply, Done, Ask Albatross |
| Large | The first conversation with its reason, and the next ones | Reply, Done on each row, Ask Albatross |
| Lock Screen, rectangle | The first conversation and when it is due | A tap opens the conversation |
| Lock Screen, circle and line | How many conversations need a reply | A tap opens the inbox |

The order comes from the server: replies with a due date first, then the newest replies, then new unread mail.
New mail is never noise and never older than two days.
When a person has two or more accounts, each conversation shows its account.

"Due today" is true only on the day when the server decided it, in the time zone of the phone. At midnight, the words go away.

The person chooses the content in Edit Widget: Needs reply (the default), Main, one account, or one Area.

## Actions

- **Done** closes a reply item in Needs you. **Archive** archives a conversation that has no such item.
- The row changes at once. Undo stays for 10 seconds. Then the next conversation takes the place.
- The button waits two seconds at most for the server. A late answer draws the widget again.
- When the Undo ends and the server did not answer, the row comes back with "Not sent yet". The next read sends the change again. After 24 hours without a connection, the change is dropped.
- Each press has its own id, and the server keeps it with the archive. When the answer is lost, Undo can still find the change.
- Undo reverses a Done and nothing else. When the person chose Later, Not mine, or a reply in the app, the widget cannot change that.
- When the server refuses the change, the row comes back with "Not closed" or "Not archived".
- **Reply** opens the conversation in the app, and then the reply to the message that the widget shows. The widget cannot send mail.
- **Ask Albatross** opens Ask. There is no link that starts a voice conversation yet.

## How it stays fresh

The widget extension reads the server itself, so the app can stay closed.

1. The timeline reads `GET /api/mobile/widget/inbox` each 25 minutes, and each 75 minutes between midnight and 06:00. This is about 45 reads each day. iOS allows about 40 to 70.
2. A mail push that wakes the app also asks for a new timeline, at most once in 4 minutes. A push for a sign-in code or for the calendar does not.
3. One timeline has an entry for each time that the words change: the end of an Undo, a due time, and midnight.
4. After a failed read, the last rows stay and the next try is in 12 minutes. When the last good read is more than an hour old, the next try is in 40 minutes, so a long fault does not use the reloads of the day.
5. Rows older than two hours say "as of" and the time or the day. The Lock Screen circle then shows the bird and no number. After three days, the widget says "No connection" and shows no rows.

The other two ways were not good enough alone:

- **Background refresh in the app.** iOS decides when it runs, and it stops when the person closes the app by force. The app also registered its work only after its first screen appeared, so a launch in the background refreshed nothing.
- **WidgetKit push.** It is the fastest way. The widget App ID needs the Push Notifications capability first, and a build without it in the profile does not sign. See "Next steps".

## Sign-in and privacy

- The app asks `POST /api/mobile/widget/session` for a widget token with the person's normal session. The token is random, and the server keeps only its SHA-256 hash (`widgetSessions` in Convex).
- The token can do four things: read the rows, close one reply item, archive one conversation, and undo one of the two. It cannot read a message body, send, or delete.
- The token is in the shared Keychain (`AfterFirstUnlockThisDeviceOnly`). It is never in the App Group files, a URL, or a log. The Keychain group is the App Group, so no new entitlement is necessary.
- The token ends after 30 days. The app renews it after 3 days of use. A phone has one token.
- When the server refuses a token, the widget removes only that token, and the rows on the phone. A token that the app renewed during the read stays.
- Sign-out removes the token and each file with mail, and ends the token on the server. This is also true when the session ends outside Settings, and when the sign-in service refuses the session. A phone with no network keeps its widget. A different person on the same phone starts with an empty widget, and a late read for the first person does not change it.
- The widget hides one-time codes. The server leaves out code mail, and then each row whose sender, title, or detail looks like a code: digits, digits after "#", letter codes such as "G7K2Q9", and a word in capitals after "code is". The phone has the same guard for old files. The guard is wide on purpose, so it can hide an ordinary row. It can miss a code in an unusual sentence, such as "Is this you? 482910", when the server did not mark the mail as a code.
- When iOS hides widget content on the Lock Screen, each size says "Unlock to see what needs you." and the Lock Screen line shows no count.
- Rows on the phone are encrypted until the first unlock after a restart.

No production setting is necessary. The widget uses the Needs you items when `LAB86_NEEDS_YOU` includes the person, and the "needs reply" mail view in the other case.

## Why the first widget was not enough

The first widget (pull request 359) reached TestFlight. These facts in the code made it easy to miss and not useful:

- It had no way to read the server. It drew a file that the app wrote. When the app stayed closed, the rows became old, and after 24 hours the widget said "Open Albatross to refresh mail."
- It showed the newest unread mail of each category, with noise and codes. It did not know what needed a reply.
- It had small, medium, and rectangle sizes only, with no choice of content, no buttons, and no account name.
- Nothing in the app said that the widget exists, and the widget gallery listed it below "Albatross Today".

## Files

- `apps/ios/Lab86Mail/Core/Widget/Inbox/`: the model, the files, the Keychain item, the network client, the timeline rules, the service, and the view. The app and the extension both compile these files, so they use system frameworks only.
- `apps/ios/Lab86Mail/Core/Widget/`: the app side. `WidgetSignIn` gets the token, `InboxWidgetBridge` writes the first rows and the palette, and `AddInboxWidgetView` shows how to add the widget. The same steps are in Settings, below Mail.
- `apps/ios/Lab86MailWidget/AlbatrossInboxWidget.swift`: the WidgetKit configuration.
- `lib/mobile/widget/`, `app/api/mobile/widget/`, `convex/widgetSessions.ts`: the server.

The routes are outside mobile v1, so the OpenAPI documents do not change. An older app keeps its own rows.

## Mac

There is no separate Mac widget. A Mac shows iPhone widgets on its desktop when "Use iPhone widgets" is on, and the Inbox widget works there.
A Mac widget needs a new App ID, a new profile, and a new target in the release. The views and the service already compile without the app, so this step can come later.

## Next steps

1. Add the Push Notifications capability to the App ID `io.lab86.mail.widget`. Then a WidgetKit push can update the widget at the moment that mail arrives.
2. Add a link that starts a voice conversation. Then Ask Albatross can offer it.
