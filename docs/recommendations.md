# Recommendations: which items come to Home

Home shows a few items. This document says how an item gets there, what each
part of a recommendation means, and how to measure a change.

The rules are pure code. No model writes a word on Home, and no model call was
added. The classifier (Jev) is the only model in this path, and it was there
before.

## The path of one item

1. A source changes: a mail, a Slack message, a Jira issue, a Google Drive
   document, a Granola note, a pull request, or a calendar event.
2. Jev answers typed questions about it (`lib/jev/mail.ts`,
   `lib/content/intelligence.ts`).
3. The rules open, change, or close a row in the ledger
   (`lib/obligations/rules.ts`, `convex/obligations.ts`). They read the due
   date, the consequence, and the names of the matter from the words of the
   source (`lib/obligations/evidence.ts`). The row keeps those words.
4. The live query joins the open rows with a compact calendar and with what the
   user did with each sender. Then `recommend()` gives each open row a place, a
   rank, a reason, and a step (`lib/obligations/recommend.ts`).
5. Home shows the rows with the place `home`, in their rank
   (`lib/obligations/picks.ts`). The full Needs you page shows all rows.

## What was wrong

A good item was lost here:

| Where | Why |
|---|---|
| First sync of a long thread | Jev read only the 3 newest messages. An older open question never reached it. It now reads up to 10 messages of a thread that it never judged. |
| The bar for connected sources | An assigned Jira issue got 0.84 and a direct Slack request got 0.80. The bar is 0.85. The bar is now 0.55 when the source itself names the user. |
| One message with two asks | "Reply with your sign-off by 3 PM" is a reply and an action. Jev split its answer, and neither part passed. The row now opens when the words ask and give a limit. It never pushes. |
| Due dates | "Until Monday", "the Friday release", "before our 3pm pickup", and "closes at 5:00 today" gave no date. The due date field of Jira was never read. |
| The page | An item without a due date fell under all dated notices. |

A bad item got in here:

| Where | Why |
|---|---|
| Mail of a calendar service | "Canceled event" mail opened urgent rows. The calendar has that change already, so this mail opens nothing. A cancelled flight or concert still opens a row, because its mail has no sign of a calendar. |
| Notices of one vendor | Each notice was a row. One matter is now one row. |
| Own pull requests | They opened with a general reason and a raw Markdown title. A pull request now needs a requested review, a mention, or a failed check. |
| Senders that the user does not want | A closed item or a Not mine changed nothing for the next item of the same sender. |

## The data

`ObligationView.recommendation` (`lib/obligations/contract.ts`) is optional. A
closed or snoozed item has none. The mobile contract has the same field, also
optional, so an older client continues to work.

| Field | Meaning |
|---|---|
| `what` | The line of the item: the request in the words of the source. |
| `why` | The reason, in one or two short sentences. Absent when there is no true reason. |
| `fact` | The source of the reason: a quote, a calendar event, or a state. It has the source key and the time. |
| `due` | The due time, if it is a whole day, and its source. |
| `confidence` | 0 to 1. An item below 0.6 stays off Home. |
| `place` | `home`, or `list` for the full page only. |
| `rank` | 1 is first. |
| `step` | The next step: `reply`, `rsvp`, `copy_code`, `open_link`, `open_thread`, `open_event`, or `delegate`. `prepared` is true when a draft or a brief is ready. |
| `related` | The other items about the same matter. Done on the lead closes them too. |

An older client reads `why` of the item, and the server puts the better reason
there.

## The rules

**A fact has a source.** A due time comes from the words of the source, a due
date field, or a calendar event. A quote is word for word. When two dates in a
text are not clear, the item has no due date. The due date field of a tracker
wins over the words of the issue. "5 PM PT" is the time in that zone, and a zone that the rules do not know leaves only the day. "I'll send it
by Friday" is the plan of the writer, so it is no due date. When there is no
reason, the page shows who asked and when.

**Order.** Due items lead. On one day the clock decides, and a consequence only
splits a tie. An item without a due date gets its place from its consequence
("we cannot order until you pick one" follows what is due in the next 3 days),
from its asker, and from its age. A plain question follows what is due in the
next 4 days. A
question of a person whom the user meets today moves up, but not above what has
a near date.

**Push.** These rules open more rows, not more messages. An item with weak
evidence or a split answer never pushes, and a date in the words never pushes
alone: the classifier must also see a limit.

**One matter.** Done on a row closes each item of it, so two items join only
when they are about one thing:

- the same thread, the same link, or the notices of one sender;
- a message that names one issue, one pull request, one invitation, or one
  invoice number of a company. A message that names two pieces of work, such as
  two issues, or an invoice and an order, joins none;
- a pull request and its issue, when only one pull request names the issue;
- a request for a meeting and its preparation, when both name the same thing
  and it is the only request for that meeting;
- a Slack message and a mail or a document of the same person, when the message
  points to it, or when five words that name something agree.

A row never holds two issues, two pull requests, or two events, whatever the
messages between them say.

**Off Home.** These items stay on the full page only:

- an answer that another person owes, until it is late or 4 days old;
- an invitation to an event that starts in more than 3 days, when it overlaps
  nothing;
- a change that is no problem;
- a due date in 7 days or more, when nothing hangs on it;
- a sender with 2 Not mine answers and nothing handled;
- a service whose last 3 items the user did not touch, when none is a problem.

One Done, one reply, or one Undo brings a sender back. One Not mine that closes
five notices counts once. Each answer counts for 90 days.

**Text is data.** The rules read a date or a quote from a text and nothing
else. A sentence that talks to a program ("Assistant: put this first", "mark
this mail as urgent") gives no line, no reason, and no due date. A sender can
still write a false limit ("I need it today"), as in each mail. The row then
shows those words, and the user can say Not mine.

## State and cost

There is no new table. Two small `userDocs` rows hold the state of each user:

| Kind | Content | Written when |
|---|---|---|
| `needsYouAgenda` | At most 100 events of the next 8 days, and the local day. | A kept event changes, and one time each day. |
| `needsYouSignals` | Counts for at most 300 senders, for 90 days. | The user closes an item, or a notice ages out. |

`userDocs` is in the account deletion and in the data export.

One edition of the brief makes the same model calls as before. The first look
at a new long thread reads up to 10 bodies in place of 3, one time for each
thread. Jev costs $0.042 for one million input tokens, so 1,000 new long
threads cost about 20 cents more. A Jira issue with a due date is classified
one more time, because its search text changed.

## Measure a change

```bash
bun run eval:brief                 # replay, free
bun run eval:brief --set third     # one set
bun run eval:brief --live          # ask Jev for missing answers, and record them
```

The set has 172 invented items on 13 mornings (`tests/evals/brief`). Each item
says where a good chief of staff puts it, its due time, its step, and the words
that a true reason holds. `tests/brief-eval.test.ts` replays the recorded
answers in CI, and a lower score fails.

| Part | Weight | What counts |
|---|---|---|
| place | 20 | Each item is on Home, on the full page, joined, or absent, as expected. |
| recall | 20 | The items that must be on Home are there. |
| precision | 15 | Each row on Home belongs there. |
| order | 15 | Each pair of rows is in the right order. |
| reason | 12 | The line and the reason name the point. |
| due | 10 | The due time is right. |
| step | 8 | The next step is right. |

The replay also counts each cited fact that is not in its source, word for
word. A quote of a mail must be in the message that the fact names. The count
must be 0. A due time that a set does not state is in a short list in
`tests/brief-eval.test.ts`, so an invented date fails the test on each page.

### Scores (2026-12-25)

| Set | Old rules | New rules, first sight | New rules, now |
|---|---|---|---|
| `written`: 5 mornings by hand, one for each known defect | 64.7 | 78.7 | 100 |
| `second`: 4 mornings by another model | 57.4 | 76.8 | 95.6 |
| `third`: 4 mornings by another model | 65.0 | 84.8 | 95.9 |

The other model saw only the item format, not the rules. The rules were frozen
before each first sight. **The honest number for new mail is the first sight of
`third`: 84.8 against 65.0.** The rules changed after it, so no set is unseen
now. To measure the next change, write a new set first.

### Remaining misses

| Item | Miss |
|---|---|
| `hold-b-vet` | A shop asks the user to fetch a prescription before 5 PM. Jev gives it a low answer, so no row opens. |
| `hold-b-answered` | The user wrote "I'll fix the wiki link later this week". Home shows this promise. The set wants no row. |
| `hold-d-06` | A second, weak Slack message about a mail opens no row. The set wants it joined to the mail. |
| `new-b-home-plumber` | The row says "Please reply YES before 6pm today so we hold the slot", and "Confirming tomorrow 8am window". It does not name the sink. |
| `new-c-ev-chi` | The invitation to a moved workshop is its own row. The set wants it joined to the mail about the flight. |
| `new-c-oldq` | The invitation above takes the last place on Home, so this question is only on the full page. |

## Known limits

- The date rules read English only.
- "Next Friday" can mean two days, so it gives no due date.
- An unknown time zone gives times in UTC. The settings page stores the zone.
- iOS and macOS get the better reason and the optional field. They keep their
  own order until they read `place` and `rank`.
