# Playroom UI transcript

The transcript: following and reading position, entering content, and message presentation and provenance.
[`LAYOUT-INPUT-AND-THEMES.md`](LAYOUT-INPUT-AND-THEMES.md) and the authority and evidence rules of the
[overview](../PLAYROOM-UI.md) apply to it.

## Transcript

The Standard Playroom has one visible conversation transcript surface even when it is empty, and it remains visible during
foreground interactions. The visible transcript is a presentation over conversation/history data; a future author action
may start a new visible segment without implying that retained canonical history needed for runtime/history/LLM policy
has been destroyed. Exact retention and LLM context policy remain upstream work.

The transcript:

- uses the canvas surface, continuous with the stage background above it;
- owns a stable horizontal center shared by the stage media and composer: all remain centered in the Playroom viewport until the docked tools framework consumes the reading column's free margin, then move together to stay visible; changing media or resizing the stage vertically does not move or narrow the reading column, while media fits within the remaining space around that center;
- keeps the maintained ultrawide readability cap pending visual retuning;
- places one viewport of empty scroll space before the messages, so even a single message can be scrolled; at the latest
  position, messages and active controls sit above the composer and new messages grow the conversation upward;
- owns vertical scrolling and contains overscroll, except while a pinch magnifies the page, when a scroll past its end
  moves the page; a hosted room hears from its parent page that a pinch magnifies it;
- uses the maintained soft top fade beneath the stage instead of a hard cut only while the transcript is actually
  scrolled away from its top; at the top of history, the first visible content remains fully opaque;
- may hide the visible scrollbar on narrow layouts while retaining scroll behavior;
- must remain performant for histories that can reach extremely large sizes. Do not retain millions of words as active
  DOM nodes. The conversation owns its window and scroll anchoring on the browser's native scroller
  ([ADR 0020](../../decisions/0020-vue-3-production-browser-ui.md), decision 6); it must preserve stable scroll position
  and the illusion that the complete retained history is continuously present. Loading/rendering older content must not make a user who appeared near the top suddenly jump to a different
  relative location. The presentation mechanism must use stable entry identities, support variable message heights,
  bound rendered DOM, and preserve the visible anchor across prepend, append, measurement, and resize; it does not own
  or truncate canonical history. A message the user holds something in (keyboard focus, a press, part of a text
  selection) stays rendered wherever the view goes, as do the two rows of a point Debug's rewind shows, up to as many
  rows in all as it renders around the view: a longer selection keeps its first and last messages, the remaining
  capacity keeps those between from the start, and the window renders those near the view. Each placement adds up the
  heights of the messages between a held one and the view: work in proportion to that distance, not to the history.

How far one scroll by wheel or key goes is no requirement: mice and systems already differ, and nobody scrolls for 200
pixels, but to find a message. Scrolling must work well and feel smooth; ending some pixels off, as when two keys are
pressed in quick succession, is no defect (owner, 2026-11-21, 2026-11-28, 2026-12-16). Within the conversation region
one wheel notch does move the same wherever the pointer is
([Scrolling ownership](LAYOUT-INPUT-AND-THEMES.md#global-geometry-and-overflow)).

### Smart follow and return to latest

Smart follow is active while the user is following the newest content. New transcript entries and composer growth keep
the newest content readable in that state. When the user intentionally scrolls upward, smart follow suspends and new
content/composer growth must not drag the reading position back to the bottom. Within 24 px of the end the user is still
at the end: only a scroll back beyond that suspends it, and one within it stays where it is until it has ended and
something new comes in (owner, 2026-12-24, #8120).

While the user follows, the transcript keeps its end after every update, whatever its height or number of entries, also
for what development time jumps add; only the user's own scroll suspends smart follow, and a user who wants to read back
scrolls back (owner, 2026-12-16, #6920: too much text at once is the script's pacing to fix). A change of the
transcript's room, such as the keyboard rising or falling, a window resized or the composer growing as the user types,
is no update: while the user follows, the transcript keeps its end. The scrollbar shows for the user's scroll alone,
not for the transcript's own moves (owner, 2026-12-16, #6920).
What decides is how far the transcript actually travelled, whatever the input: a wheel, key, touch or drag that moves it
nothing, such as a trackpad brushed sideways, leaves the user following. Since a wheel's travel, or the browser's scroll
to what keyboard focus reaches, shows a frame or more after it, the transcript's own move waits up to two frames for it,
up to six for a wheel turned towards where it can still go, by half a pixel or more or by any line or page (#7698), and
while a finger, the thumb or a press on its track is held, until its release, cancel or the page is left: what arrived
meanwhile shows then. A finger on an answer button holds nothing while the user follows, so that the button keeps its
place, until that finger scrolls. While the thumb is held still, automatic scrolling waits until release; dragging can
reveal new messages sooner. Return to latest hides meanwhile. Focus left out of view by that move comes back into view
for a user who navigates by keys; focus a form's field gives back to one who taps or clicks scrolls nothing (#8617).
Start, Continue, and the states Debug's rewind shows open at the end of their history, as does a session's first content
when the script shows it only once the host answered, such as after a media request.

Smart follow reactivates when either:

- the user manually scrolls back to the latest/bottom region; or
- the user activates a contextual return-to-latest control.

The return-to-latest control appears only when the user is sufficiently away from current content and is not in the
middle of an active touch/scroll gesture. On touch, wait until the finger is released and scrolling has settled rather
than placing a button under the user's moving finger. Hide the control once latest content is reached/follow resumes.
It is a compact, translucent down-arrow control at the lower right of the transcript, using the conversation's unused
side margin instead of claiming a new vertical row. It may overlap an avatar margin before it obscures message text and
uses restrained backdrop blur where supported. Its exact threshold remains a tuning detail.

### Entering content

The conversation moves smoothly, without a jump, so that a player can keep following the same message with their eyes to
its new place (owner, 2026-12-16, 2026-12-19). A Tease is an interactive story, so a pressed answer or a sent message
appearing in the conversation is one of the motions a player sees most, and it must not become disturbing: crossing the
whole screen is too much, on a phone as on a desktop. It need not come out of the pressed button; a plain bubble that
rises from below, as in an ordinary chat, may prove best (owner, 2026-12-20, #7425).

During live play, what newly appears in the transcript enters from below: a script message, a player-authored message,
and the choice, button, or form controls of a new interaction fade in while rising slightly. While smart follow is
active, the transcript glides up to make room for them instead of jumping; controls that stand there already stay in
their place meanwhile, so that no button slides away from a press. Only the drawing moves: the scroll position
reaches its new place at once, so smart follow, the anchoring of the reading position, and its measurements behave as
they would without the motion. Updates in quick succession continue one movement instead of queueing animations. A
message changed in place does not enter again, nor does a timed button that stays
([Input growth, focus, and keyboard behavior](ANSWER-AND-USE-DIALOGS.md#input-growth-focus-and-keyboard-behavior));
while smart follow is active, the transcript glides when its height changes.

Content shows directly, without entering: the transcript at Start and Continue and the states Debug's rewind shows,
also when input adopts one; a session's first content, also when it follows Start in a later update; what development
time jumps add; what the page renders only after its motion would have ended; and an update with many entries. End and
error notices and Debug's own status lines do not enter. With a reduced-motion preference nothing enters or glides. The
duration, the rise, and what counts as many are tuning of the
Playroom, not behavior a script can observe.

### Message presentation and provenance

Received bubbles align left and player-authored bubbles align right. The Playroom owns bubble placement and text
alignment; authors can set `position` and `align` only for prose, as defined by the language contract below. Messages
occupy at most `75%` of the conversation width and `65ch`. Consecutive messages group only while both the speaker and
presentation kind remain the same. The first received bubble in a group shows its avatar and name. Player-authored
messages do not: answers, and messages of the built-in speaker `player`
([V30 §37](../../specifications/accepted-syntaxes-v30.md#speaker-declaration-and-say-as)), which take the player's
presentation like an authored message. Speaker identity colour/font and per-message rich-text styling are content presentation, not
application palette roles. Adjacent bubbles in one speaker/presentation group have a 3px gap. Separate bubble groups
start 12px apart. Prose keeps its own spacing.

The runtime adapter supplies resolved message presentation according to the
[language contract](../../specifications/accepted-syntaxes-v30.md#message-presentation-defaults-and-overrides). Where
that contract reports no authored choice, the Playroom supplies one. Prose has no avatar, defaults its block and text
alignment to centre, uses the same width limits as bubbles, and has no panel unless the author supplies a background.
A list in centred text is centred as one block, its items aligned on their markers.

When an authored foreground sits on a Playroom-generated bubble or prose surface, the Playroom measures it against that
surface unless an inline authored background encloses it; prose on a Stage photo's background is measured against both
the background and its vignette at full strength, and inline code with the fill it lays under its text. It leaves
readable pairs alone using APCA or a WCAG ratio backed by a minimum APCA score; neither is a universal readability
guarantee. For other pairs it compares a subtle local backing with an ink lightness change by colour difference, and can
combine both when gamut mapping would wash out the authored colour. It retains the ink's original light/dark direction.
Inline coloured text on a Playroom-generated surface follows the same rule, and so do the player's answers and form
summaries, which take the player's colour. When an author supplies the bubble or prose
background, authored text remains unchanged, including inline colours and high-contrast mode. Without an authored
foreground, the Playroom chooses default black or white ink for that background. Authored text inside an inline
background (including inherited message colour) also remains unchanged. Compile-time feedback for a poorly contrasting
authored pair is tracked in #434. The High contrast setting in
[Playroom Settings](OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings) gives one-sided colours stronger treatment.

An authored typeface uses the theme font stack as its fallback. Font bundling is tracked in
[`RELEASE-ROADMAP.md`](../../planning/RELEASE-ROADMAP.md).

Authored Standard-chat `say` messages carry the typed structure defined by the
[message-markup specification](../../specifications/message-markup.md). The Playroom renders only those controlled
blocks, spans, values, and validated HTTP(S) links; it does not interpret authored HTML or use a raw-HTML rendering
path. Links open a new browsing context with opener isolation. Spoiler markup and reveal controls are removed. Answers
remain plain text and do not enter the markup parser; a message of `player` is an authored message.

**A link's whole address** shows in the shared tooltip before the player follows it (owner, 2026-12-24, #8610), while
the conversation shows the link. One address shows at a time. Hovering a link shows its address after the usual delay.
Moving keyboard focus to a link shows its address immediately and cancels any earlier hover, even one still waiting.
Scrolling without changing the link under the pointer preserves that choice. When hover ends, the focused link's address
returns if that link is still in view. Escape hides the address until a new hover or focus.

An address is never cut short: it wraps, and where the window is too low for it, it scrolls, by the wheel over it and by
Arrow Up and Arrow Down on its focused link, which scroll the conversation again from its start and end. A link whose
text is its own address shows none, since the text is there whole and a screen reader would read it twice. A touch shows
none; what a phone shows is not decided.

A script message can change in place through its handle
([`runtime/INTERACTIONS.md`](../../runtime/INTERACTIONS.md#message-handles)). Its entry keeps its identity, place,
grouping, speaker, and presentation and shows the new text; history shows the current text, with no edit marker, new
entry, or unread indication. A change does not scroll to the message or resume smart follow: while following, the newest
content stays readable when an earlier entry changes height, and while reading history the text in view stays in place,
also when an entry that changed out of view is measured again as it scrolls back. When a change removes the element
inside the message that had focus, such as a link, focus moves to the message itself without scrolling, which is a tab
stop only until focus leaves it.

For a screen reader, the Playroom speaks what live play brings from a polite status region outside the transcript list,
at most one announcement each second (#7896). Messages queue in the order they first came or changed; the first that may
be spoken goes first, and a new one takes every other new one with it. The transcript itself is no live region: it draws
only the rows near the view, so scrolling back would be spoken as news.

- **New messages** that wait are spoken together, as `speaker: text`, a message of `player` as `You: text`. The name
  comes where a group of the transcript begins, and again where the group goes on after a changed message was spoken. A
  message or line without a closing mark gets a full stop where another follows, since a voice would run on. The
  player's own answer is not repeated. A message that changes before its turn is spoken once, as it is then, and one
  removed before its turn not at all.
- **A changed message**, which may be out of view or already read, is spoken as `speaker: text`, or `message cleared` for
  empty text: coalesced to its latest text, one at a time, the same message at most once every five seconds, and not
  when the visible text is what was last shown or spoken.
- **While the player presses keys or edits a field**, nothing is spoken until 1.5 seconds after the last one: each key
  silences a screen reader, which drops what waits. Enter and Space end that wait, unless they write in a field, so that
  a reply comes at once.
- **While the page is hidden**, as behind another tab, nothing is spoken: a screen reader passes over a hidden page. What
  waits or comes meanwhile is spoken 1.5 seconds after the return, as it is then: at the return the reader first says
  where the player is.
- **Every message is handed over** also where they come faster than a voice reads them; the voice then falls behind. A
  screen reader can still cut short what it was given, as at the player's next key.

A popup or another dialog of the same page does not hide the region from a screen reader. Start speaks its first
messages; Continue and states that Debug's rewind shows speak nothing of their history, and the live session shown again
only what came meanwhile. What still waits when a normal session goes on in the debug room is not spoken there. The
region's text is left out of a selection, so that Select All copies each message once. The intervals are accessibility
tuning of the Playroom, not limits a script can observe.

A script message can also leave the conversation through its handle's `remove()` (#836). From then on the transcript
leaves it out, also in history, after Continue, and in the states Debug's rewind shows: it takes no row and no list
position, and the messages around it group as if it had never shown. It leaves at once, without an exit motion; while
following, the transcript glides as for a change of height. When it held focus, focus moves to the conversation
without scrolling. The status region speaks the removal of a message that live play produces as
`speaker: message removed`, by the same rules as a change.

ADR 0018 owns canonical transcript effects of foreground completion: valid text/number answers and choice/button
activations become player-authored transcript messages according to its normalization and visible-text rules. Every
accepted user activation/change on the long-lived control family also carries machine-readable canonical provenance. A
momentary action is shown as a player-authored transcript action; toggle/select visibility is author-controlled and,
when shown, uses a neutral session-event presentation rather than implying spoken prose. Programmatic control updates
are not user activations and use the same neutral event family with their script origin identified. Visual markers must
not become canonical punctuation; their exact appearance remains tuning work.
Long-lived control activation/update history is not yet implemented in the Playroom.

The POC's letter-glyph avatars use twelve fixed colour families, with a light fill and dark letter in light mode and the
inverse in dark mode. On a speaker's first bubble, the Playroom assigns the colour used by the fewest messages so far;
ties follow a fixed, perceptually spaced palette order. Later messages increase that colour's count, and the speaker
keeps the assignment. Authored text and bubble colours do not choose avatar colours. An authored V30 speaker `avatar`
image replaces the glyph and is decorative beside the visible speaker name. Like Stage media, the reference is
package-relative and resolved by the trusted host. An avatar that does not resolve or does not load keeps the glyph and,
like a Stage image, is a warning [Playroom notice](START-RESUME-AND-END-A-SESSION.md#playroom-notices).
