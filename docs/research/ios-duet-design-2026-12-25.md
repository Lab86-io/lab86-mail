# The iPhone app: Home, Inbox, and Ask (2026-12-25)

This note says what was wrong with the phone app, what the new design is, and
why. The screens in the critique are the screenshot tour of `v0.16.64` (iPhone,
light, dark, and the largest text). All names in the tour are invented.

## The five faults

1. **The main places are hidden.** Home, Inbox, and Ask are two taps away,
   behind the navigation button. The bar repeats a bell and a chat bubble on
   each page, so the bar is full and the three places are still not in it.
2. **The controls do not belong together.** Buttons have a radius of 8, sheets
   26, chips 5 and 12, and the composer 22. A rounded control sits in a corner
   that does not follow it. Some actions are boxes, some are capsules, and some
   are bare text, with no rule.
3. **The lists are loose.** A mail row takes about 121 points; the same row in
   Apple Mail takes about 80. A Home row takes 111 to 135 points, because two
   boxed buttons have their own line. Read and unread mail look almost the same.
4. **Ask has no character.** The empty page reports a status and then lists
   questions. It shows the words of the route control before anyone writes. Two
   controls start the voice. The keyboard opens at once and hides the page.
5. **Dead ends and faint text.** An empty view has no next step. Status words
   are in the third grey, below the contrast that small text needs. The floating
   plus button covers the last row.

## References

Mobbin, iOS: Apple Mail (row density, one mark for unread, the swipe order),
Notion Mail (status as a word in the line), Claude (one line composer, offers
over it), Headspace Ebb and Bevel (a character that has states, not a badge),
Craft (a switch in the top bar in place of a tab bar).

## The design

**One idea carries the round: each screen ends in something to do.**

### Ask

- The companion is a small albatross. It has four poses: it rests on the water,
  it bends to the words while the person types, it glides while the work runs,
  and it lands when the work is done. It never blocks a word or a control. With
  Reduce Motion, each pose is a still picture.
- The page has a dateline, one question, and three offers. An offer is a task
  from the person's own day: the mail that waits the longest, the next event,
  and the work that needs an answer. The row says why now ("Waits since
  Tuesday"). A tap starts it. A day with few items gets general tasks that
  still read the person's own mail and calendar.
- The composer is one line at rest. It opens to two lines, with the route
  words, when a person writes. One control at its end talks, sends, or stops.

### Home

- The painting, its frame, and the note stay. Under them: what needs you, the
  day, and at most two facts.
- A row on a narrow screen shows its best action and Done as words. The other
  actions are in one menu, in one order. Only the first row has a filled button.
- The day shows "Prepare" on the next event, and "Join" when the call is near.
  An empty day shows no empty schedule.
- A bar at the bottom writes to Albatross or makes something new.

### Inbox and reader

- A row has the sender, the subject, one line of text, and the time. Only an
  unread sender is bold, with one dot. A status is a word in the line.
- A swipe to the right archives. A swipe to the left puts the mail off until
  tomorrow, or deletes it. No swipe sends.
- An empty view names its next step ("Show Main", "Clear the search").
- The reader has Reply and Ask as words, then Archive and one menu. A closed
  message is one short row.

### The shell

- One switch with the three places stands at the top of each place. It is not a
  tab bar: the composer and the search field already own the bottom edge.
- The sidebar keeps every page, with normal scroll. A held touch glides over
  the rows with haptics.

### Fewer words

A fact stays only if it helps a person decide or read. A mailbox or a source
that works has no status line; one that fails says what to do. These left the
screens: the percent of a category, the priority code, sync times, item counts,
file sizes, version numbers, the name of a model, and the notes that explained a
control. The words about an outside service and about approval stay.

One fact is new. If a sender name shows one address and the mail comes from
another, the reader shows the real address without a tap (`SenderCheck`).

### Corners

An outer corner is the inner corner plus the gap. The composer has controls of
36 points and a gap of 8, so its corner is 26. An action button is a capsule,
so it sits right in any corner.

## Decisions and their cost

- **Top switch, not a tab bar.** It is farther from the thumb. In return the
  composer and search keep the bottom, and a pushed page has its own title.
- **Done stays visible beside the best action.** The shared table asks for one
  visible action. Home on the phone is not a list with swipes, so Done needs one
  tap of its own.
- **"Remind me" is flat.** Three whole labels replace a second menu level.
- **Wide lists keep the bordered buttons** at the trailing edge, on iPad and Mac.

## After the first review

Two reviewers read the code. No after image existed at that time. These rules
came from the faults that they found:

- **A question before an answer goes out says all of it.** An answer to an
  invitation is for every date of a series, so the question says so. The answer
  goes only to the invitation that the person read.
- **The words that wait in the bar belong to the conversation.** A look at Home
  or the Inbox does not lose them. An empty chat about one mail does not keep
  the Ask place.
- **An offer holds its item, not only its words.** Two mails can have one sender
  and one subject. An offer about work opens the question of that work.
- **Done answers the finger.** The row says "Done" at once, and it comes back if
  the server refuses. "Accepted" waits for the server, because it must be true.
- **A reminder after the due time is no offer.** Nine in the morning is nine on
  the clock, also on a day with a clock change.
- **The mark on Home counts only what Home shows.**

The Mac shares the mail rows, so it has the same row: one dot, one line of text,
and the smaller avatar. This is on purpose: one item has one mark on each
platform.

## What a test covers

`ChatRefreshTests` (offers), `CompanionTests` and
`tests/companion-native-parity.test.ts` (the drawing and the web file agree),
`PlaceSwitchTests` (switch, composer, empty views, spoken rows, the
scoped chat), `ItemWordsTests`
(words, times, requests), `TodayPageTests` (rows, schedule, invitation answer),
`MailPresentationTests` (the sender check).
