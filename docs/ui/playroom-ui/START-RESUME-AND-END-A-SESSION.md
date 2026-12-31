# Playroom UI session

Session start and user activation, the hallway, session end and failure, and Playroom notices.
[`LAYOUT-INPUT-AND-THEMES.md`](LAYOUT-INPUT-AND-THEMES.md) and the authority and evidence rules of the
[overview](../PLAYROOM-UI.md) apply to it.

## Session start and user activation

The Playroom does not run a script on page load. It opens on the start page: the menu and the title bar, and in the
middle the `title` and "by" `author` of the script's `main.tease` header, either alone when only it is given and
neither without them, above an explicit **Start** control, which takes focus. The transcript, composer, and Stage stay
hidden until a session is shown. A script that does not compile cannot start: instead of Start, the Playroom shows "This
Tease can't start" and "A file of this Tease can't be read, so the Tease can't start. The creator of this Tease needs
to fix the file." when an error is a package file the host could not load (`TSC011`), else "This Tease contains an
error, so the Tease can't start. The creator of this Tease needs to fix the error." (owner decision, 2026-10-27).
Below, **Technical details**, collapsed as in the error dialog, lists each error with its file, line, and message.
A press of its toggle in view moves nothing at or above it: the details open and close below it, and the player can
scroll to the last problem; a close by key from out of view centres the card again, as a resize does (#6992).
A Tease that cannot be loaded shows instead "This Tease can't be opened" and, for an address that names no Tease or one
the server does not have, "This Tease could not be found. It doesn't exist or has been removed.", else "Something went
wrong while loading this Tease. Please reload the page to try again."; where the engine's Worker does not start or a
part of it does not load, or the Playroom itself fails while it loads, the card says "The Playroom ran into an error"
and "This Tease did not cause this. You can reload the page to try again." (owner, 2026-11-25, #4301). Its Technical
details give the reason, such as "The server's published Tease is malformed.", where there is one.
Warnings are for the creator's tools, not the start page. The player's activation of Start is the user activation that
later audible media playback relies on, so scripts may play audio from their first statement without a separate unlock
step.

The Playroom keeps the session in this browser: at each interaction it newly presents, a lock's dialog or password field
too, also one that asks again after a block, after each answer of the player's the engine admits, when a wait of 5
seconds or more or a loaded sound begins, every 5 seconds while a deadline runs or a sound plays, shown or
hidden while the browser lets the page run, at each draft of an `importText` dialog's field it stores, when it ends,
and when the page is hidden
([ADR 0027](../../decisions/0027-generated-javascript-runtime-choices.md#1-a-failed-session) decision 1; the owner's
5 seconds, #5955), it stores the session's state,
the events that led to it, and the photos only the session uses, which no save stored, in the IndexedDB database
`teasescript-kept-sessions` (`player/persistence/kept-sessions.ts`), in the normal room with its plan the release of its Tease it plays where
the host keeps releases ([host integration](../../runtime/HOST-INTEGRATION.md#releases)). Opening the script again, after a reload or with
the browser closed in between, shows **Continue** on the start page instead of Start; it goes on from the last kept
point, with those photos as session media again; a stored photo the kept session uses stays stored while it is kept,
also once no saved value references it. What is read back is checked as external data: a kept session whose events the
engine's `interpreterEventProblem` refuses, such as a message without its markup or an answer without its form, is not
continued, and Start shows instead; so does a kept session the browser refuses to read, which the start page takes as
none (a hosted Tease's hallway offers no choice then, [the hallway](#the-hallway)). Nor is a kept session whose plan or state is of another revision than this
Playroom's, as after a Playroom update ([format evolution](../../runtime/FORMATS.md#format-evolution)); where
`restoreKept` selects it ([refusals](../../DATA-AND-API.md#refusals-of-an-import-or-a-kept-session)), the start page
then shows "This session can't continue" and "The Playroom has been updated and can no longer resume this session. Choose
Start to begin this Tease again." before Start, the debug room's with "Choose Start debug session to begin this Tease
again.", in the card of a Tease that cannot start, whose **Technical details** give the runtime's error code and path
when it refused the state, its message, and the saved and supported revisions, such as "Unsupported instruction-plan
revision. Saved revision: 103. Supported revision: 104." (owner decision, 2026-10-28). A session kept before the switch
to generated code that a package's generated build meets gets that notice; its Technical details wait for the owner's
words (#3041;
ADR 0027 decision 5). A session kept at a Debug statement stop ([`DEBUGGER.md`](../../DEBUGGER.md#execution-modes))
continues at that stop with Debug on, and with the Debug features off goes on past it. While its Tease has no debug
form or the form's load fails ([refusals](../../DATA-AND-API.md#refusals-of-an-import-or-a-kept-session)), it and a
session kept at an author's draw show, in the same card and also after a lost engine connection, "Debug isn't available
for this Tease right now, so this session can't continue yet. Try again later, or choose Start to start over (this
replaces the kept session)." (in the debug room, "Start debug session") with the reason as its Technical details (owner,
comment 51757 on #4740); the keep stays, and
Continue returns once the page loads with the debug form available, unless a Start replaced the keep. A changed
script, an ended session, or one that cannot be read shows Start alone. In the normal room, Continue plays the kept
session's release, its code and its files, whatever the host published since; Start plays the release that is latest at
its press. A kept release the host answers as gone shows Start alone, the keep and saved data unchanged; one this
Playroom refuses, as an older one after an update, shows Start with the outdated notice; one whose request fails
without an answer, or whose answer has not begun within 10 seconds, is not gone: Continue goes on from the publication
and the build the browser holds, and where it lacks either, the page shows the card of a load that failed (#6334,
#6504). When the page opens, a read of the latest release's name, or of a publication the browser does not hold, gets
the same 10 seconds, then that card; meanwhile the choices' place stays empty. A session has
ended once its events hold an `exit` or a
`runtimeFailure` (`endsSession` in `player/persistence/kept-sessions.ts`); there is no restart. Keeping is
asynchronous browser storage, so a step after the last kept point, such as a reload in the moment after an answer or a
lost engine connection ([session end](#session-end-and-failure)), can be lost. In the normal room a new session
replaces the session kept before only once its first save is stored, but for a Start over an import whose result is
unknown: where the browser refuses that save, as a full
storage does, a reload finds the session kept before as it was (#4506); the debug room's new session discards it first
(#4565). A state this browser cannot write, such
as one holding a list too long to save, is not kept, and the session kept before is discarded, in the debug room without
its saved data and photos, so a reload never goes on from an earlier point as if it were the current one; while the
session runs or waits, a warning [notice](#playroom-notices) says that a reload would lose it, until a later state is
kept. A saved-data import of the script discards its kept session
([transfer](../../DATA-AND-API.md#saved-data-transfer)); a session import replaces it
([Playroom Settings](OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings)). Until the imported values commit, Continue may offer the
earlier kept session; after the commit and before the finish, the staged import is the candidate for Continue
([session transfer](../../DATA-AND-API.md#session-transfer)). A script a host prepares without its plan, such as a
development scenario, keeps none. The debug room has a start page of its own, with its restarts
([`DEBUGGER.md`](../../DEBUGGER.md#debug-room)). Start and Continue also record the wall clock and the player's time
zone and numeric date and time presentation, resolved again at each: the account setting when the host supplies one,
else the browser's. They are session data
([Date and time context](../../runtime/HOST-INTEGRATION.md#date-and-time-context)).

If the browser still refuses required audible playback, the Playroom surfaces a deliberate activation/retry control. It
does not silently substitute muted playback or report the audio as played: refused audio reports no progress, so its
cues and settlement wait, and an **Enable audio** [Playroom notice](#playroom-notices) retries playback from the user's
click. In the Playroom the session is created only when Start is activated; Continue resumes a kept session. A player
moves a session to another browser or device by hand with its export
([Playroom Settings](OPEN-TOOLS-AND-CHANGE-SETTINGS.md#playroom-settings)); keeping sessions in step across browsers or devices, and
reconciling a continued session's view of saved data with saves made meanwhile, such as in another tab, are not
implemented.

While a session plays, the Playroom keeps the screen on with the browser's screen wake lock, so a long wait without input
does not let the screen dim, turn off, or lock. It asks for the lock at the Start or Continue click, also when a camera
opens first, and holds it while the session runs or waits, also, where rewind and random draws run, while Debug holds the
session at an inspected state or a random draw. The browser releases the lock while the page is hidden; the Playroom asks again when the page is shown while
the session still plays. The Playroom releases it once the session ends with `exit`, so the end dialog has none, once an
error stops the session, and once the start page shows or the page is left. Where the browser has no wake lock, such as
on plain HTTP, or refuses one, such as on low battery, the session plays as before and the Playroom says nothing.

## The hallway

A hosted Tease opens on its hallway, the parent page ([the parent's port](../../DATA-AND-API.md#the-parents-port)),
which takes the start page's place: the Playroom itself, the room, loads only once the player chose (#5853). Its choices
are the Playroom's and, where the host offers Debug, the Debug room's beside them, as two groups headed "Playroom" and
"Debug room", side by side where both fit, with the same buttons and names by the same rule ([`DEBUGGER.md`](../../DEBUGGER.md#debug-room),
#6097; owner, 97671 on #6097). Which link opens a Tease makes no difference to the Playroom: a direct link leads here too,
and Exit is there (owner, 2026-12-23, #8243). The hallway
shows the Tease's title (its heading and the page's title, which names the room while one plays) and "by" its author
once, from the host, then for the Playroom one choice:
**Continue** where a session is kept and not ended, with **Restart session** below it, else **Start**. The primary choice takes
focus, after a room's Exit the one of that room's group. While the host's answer about the Tease takes longer than a
moment, as while the playground server compiles a large one, the hallway shows its waiting state, and a screen reader
hears "Opening this Tease…" (#9606). During the initial read of the kept session, the choices' place stays empty; a choice comes only from a read that
succeeded. A read that fails or does not answer within 10 seconds, on load, when the page is shown again or on the
return from the room, shows the card "Browser
storage didn't respond" and "We couldn't load your session or saved data. Try again." with **Try again**, focused, which
reads again: the button stays, focused and unavailable, and after a moment the card says "Checking again…" (owner, 92775
and 94397 on #5853; "Checking again…" a proposal). A card's one action stands centred under it, as Start does (94397).
In its place, a Tease that cannot start shows "This Tease can't start" and "The
creator needs to fix an error in this Tease.", one that cannot be found "This Tease can't be opened" and "This Tease
couldn't be found.", and a kept session that cannot continue, as one kept with another build than the one served or
whose save the build refuses, or whose stored events its room refuses once Continue is pressed, "Your session can't continue" and "You'll need to start again. Your saved data won't be
lost." above Start (owner, 92775 and 94397 on #5853; 97671 on #6097), with **Technical details** saying why; a file it cannot
read, or a load that failed, keeps the start page's words. A session kept with a build other than the page's is judged by the build the host
serves now, which the page then plays (92047 on #6099). The unhosted Playroom and its debug room keep their start pages, which read a kept
session the browser refuses to read as none: Start, outside the hallway's binding.

One press enters the room: the parent takes the Tease ([one tab per Tease](#one-tab-per-tease)), frames the Playroom
with the host's grant of autoplay, fullscreen, the screen wake lock and the devices the Tease needs, and the room
begins the chosen session once it is ready. That press is the activation the room's sound and wake lock rely on, as
Start's was, with no press inside the room (measured in Chromium, desktop and Android; Safari and Firefox are not).
Fullscreen stays the room's own control. Until the room is ready, the hallway shows its waiting state without words;
a screen reader hears "Opening this Tease…". A choice the room can no longer offer, as after another tab ended the kept
session, shows the hallway again with what is kept now.

**Restart session** asks once: "Restart this Tease?", or where the hallway shows both rooms "Restart the Playroom's
session?" or "Restart the Debug room's session?" by the room pressed, and "This ends your current session. Your saved
data won't be lost.", with **Cancel**, which takes focus and stays on the room's group, and **Restart session**, which
enters the room (owner, 89087 on #5853; the button's name a proposal, 97821 on #6097, and the room's titles one, 114401
on #6151). The new session replaces the kept one at its first keep, as a Start does; saved data stays.

Under the Playroom's choices, **Saved data**, collapsed, opens **Export** and **Import**, and **Clear** where no session
can continue, in the parent page's own dialogs (owner, 92775 on #5853); the hallway reads again after an import or a
Clear. The Debug room's Saved data has its own rule ([`DEBUGGER.md`](../../DEBUGGER.md#debug-room)).
Where the hallway offers Continue, Import says that replacing the Tease's saved data ends that session, as in the room.
A Clear that finds the Tease playing in another tab clears nothing, and the hallway shows the card for it.
A dialog over the hallway follows the hallway's theme, one over the Playroom the Playroom's.

In the room, the page's title reads "Title · Playroom", or "Title · Debug room" in the Debug room. The browser's Back,
the sidebar's [Exit](OPEN-TOOLS-AND-CHANGE-SETTINGS.md#left-tools-area) and the Exit of the
[end and stop dialogs](#session-end-and-failure) return to the hallway at once, with no question and no save, as
closing the browser would (owner, 92775 on #5853): the session is kept as it goes, and the hallway offers Continue
from the latest committed keep, which can include one already in its transaction at the leave, and Start where no
session can continue; its choice is focused, and an Enter held through the leave does not press it. Forward does not
reopen the room. Back before the room is ready cancels the press, and nothing of the session changes.

## Session end and failure

An ordinary end opens the end dialog by itself: **The end**, a review placeholder, and **Close**, which takes focus. The
review is a placeholder that sends and stores nothing: a 1 to 5 star rating, a radio group of 44px stars chosen by click
or arrow keys, an empty "Write a review (optional)", and **Send review**, unavailable, with the note "Sending reviews
will be possible once TeaseScript has its website.". The last message gets a frame before the dialog opens (#7822). An
end Debug's [rewind](../../DEBUGGER.md#rewind) restores, where rewind runs, does not open it again. While the dialog is
open the session stays behind it, so its last messages remain visible; closing it,
with Close or Escape, returns to the [start page](#session-start-and-user-activation), whose Start begins a new session
and takes focus. In a hosted room its button is **Exit**, and closing it returns to the [hallway](#the-hallway) (owner,
89198 on #5853).

A session that stops says so in a dialog over the page, which opens by itself: a script error, an error of the Playroom
itself, and a lost connection to the engine alike, with plain text for the player, **Close**, and a collapsed
**Technical details** ([Follow the approved Playroom screens](../PLAYROOM-UI.md#follow-the-approved-playroom-screens);
owner decision, 2026-11-18). Nothing is placed between the conversation and the composer. An exception of the
Playroom stops the session until the next Start: it no longer runs, observes time, or takes input; its captures, cameras, and media end; and late answers and reports, including save acknowledgements, are
dropped. However a session ends or stops, work a service already began for it, such as a photo, a lock's key derivation
or a stored file's read, can settle after it ends, and its answer is not sent; the next session can begin its own photo,
lock or file step meanwhile (#4377). The next Start's or Continue's own camera request still waits for one the browser
has not answered yet, such as an open permission prompt. When such an exception stopped a session and its engine is then
lost, also while the stop still waits for the engine's answer, the exception's dialog stays, without the loss's facts.
Its **Close** gives the loss its turn as below: the Playroom restarts the session, or the loss's dialog opens (#3143).
The dialog opens when a session fails as it plays, not for a failure Debug's [rewind](../../DEBUGGER.md#rewind)
restores where rewind runs, and at the Playroom's error stop. After a script error it says "This Tease stopped" and "The
creator needs to fix an error in this Tease.", without advice to reload a Tease that holds the same error (#5823);
after a fault of the engine or the compiler ([a defect](../../runtime/ERRORS.md#runtime-errors)) it differs as
[A stop by a fault of ours](#a-stop-by-a-fault-of-ours) says; after a Playroom exception, "The Playroom ran into an
error" and "The session stopped. This Tease did not cause
this. You can reload the page to try again.", without its first sentence when no session shows. Its **Technical
details**, collapsed, give the script error's file and line ("rules.tease, line 3"), the error code with the runtime's
message ("TSR036: Division by zero: '1 / zero' has no result because 'zero' is 0. Check that 'zero' is not 0 first."),
the failing line in the colours Debug gives code, with the failing expression marked, and, for an error
inside a function, called file, or timer, media, or button block, the call path, such as "in punish(), called from
main.tease:6"; after a Playroom exception, the error's name. The dialog asks the server for the line as it opens:
without an answer it says nothing about it, and a line that comes while Technical details is open shows the next time
they are opened, so that nothing moves under a press. For a script error while Debug runs, **Open in Debug**
closes it and opens the Debug panel's Now tab, which names the error and its statement. **Close**, which takes focus when the dialog opens, and Escape close it, not a click beside
it; focus then goes to the start page's control where the start page shows, else to the notification bell. An error
notice with **Details**, which opens the dialog again, stays until a new session starts. In a hosted room its **Close** is
**Exit**, as Escape is, after a lost engine connection too: back to the hallway, which offers what was last kept. The
dialog tells one stop, in the same words until it is gone; one that comes meanwhile, such as a connection lost while the
player reads an earlier report from **Details**, then opens a dialog of its own. Media warnings are notices,
never failures. The transcript and Stage stay for inspection. The dialogs fit narrow screens, and their buttons are at
least 44px tall.

A lost connection to the engine also stops a session that runs or waits, as a Playroom exception does. Where this
browser keeps the lost run's own unended save, the one this page last stored or the one the run went on from, the
Playroom restarts it by itself from that save on a fresh connection, without a dialog; another save, such as an earlier
run's under a Start, stays for a reload ([ADR 0027](../../decisions/0027-generated-javascript-runtime-choices.md#1-a-failed-session)
decision 1; owner, #5955): the stopped conversation and Stage stay, taking no input, until the restored session
replaces them in the same chat. A wait or a sound plays again from the save: what passed since the last save that
committed, which the 5-second cadence and a save's write bound while the page runs, and which grows while the browser
holds a hidden page or refuses a save; a line a timer said since the save can show again. Each restart that shows its
session tells the bell, as an info row without a toast, which nothing
speaks until the panel opens: "The Playroom restarted after an error.", from the second restart "The Playroom
restarted 3 times after an error."; one whose save lacks an answer of the player's that the engine admitted, or that it
never answered before the loss, has its own row, "The Playroom
restarted after an error. The last thing you did wasn't saved.", which stays after later restarts, and the counting row
does not show while it would count only that restart. A new Start, **Exit**, the end and anything else that ends the
session, as a session import or **Stop this Tease**, withdraw both, and so does **Debug on**, whose copy in the debug
room is a session of its own; the next session counts its own restarts. Their **Details** open "Error details", "Copy
these details if you report this problem.", and one read-only field with all that **Copy** copies: the number of
restarts, the Playroom's build and each loss's time, outcome, error code or name, whole message and place in the Tease
(owner, 92576 on #6078); it lists every loss and failed restart while the page is open. The player's answers are a
choice, a button, a form's or an import's submission or cancellation, an image, a tab the player opened, a lock
dialog's submission or cancellation and a permanent button's press (`player/runtime/answers.ts`); a form field's step,
the pacing skip and what the Playroom or the script does by itself are none. A lock's password still being worked on
once its submission's save has been taken is asked again, with the ordinary row, without "The last thing you did
wasn't saved." A second loss before the session published more than the lost run had, also minutes later or after a
timer only said its line again, and a restart that fails, open the dialog instead: "The session stopped unexpectedly"
with "The Playroom restarted after an error and stopped again." or "The Playroom couldn't restart this session.",
**Continue**, which takes focus and restarts it as the Playroom does, and **Exit**; without a save to continue from, as
where another session's save replaced it, "You can start this Tease again." with **Start again** and **Exit**. A
restart whose save was not restored says why in Technical details: the start page's explanation and its reason where
it has one, as when Debug isn't available, which the start page shows again with Start once a Continue meets it;
else "The Playroom couldn't continue this session from where it was saved.", or "The session saved for this Tease
isn't the one that was playing." where another session's save replaced it. Its Technical details give the error
the loss reported and what the Playroom still knew, each left out where it does not know it: where the session last
waited, with how long before the loss when that was the engine's last word ("main.tease, line 12 (8 seconds before
the loss)"); the call path when Debug's Now tab showed one; the request the engine had not answered and how long it had
waited; and how long before the loss the engine last answered, only where the place gives no such time. The development preview's error stop after a loss gives them too. Times in
these Technical details read "less than a second", whole seconds up to 119, then whole minutes. With no session shown, as when a Start or Continue was lost before it showed, it opens over the
start page, with "Choose Continue to pick up from the last time the Playroom saved your session. You may lose anything you did after that." where a save is kept,
and **Close**; the start page offers **Continue** or **Start again** in Start's place, as **Exit** over a shown session
shows it. The
loss has no error notice. Where the Playroom cannot tell whether a session import committed, it offers **Start again**
with the owner's warning, and the click reads again first, as Start's does ([session
transfer](../../DATA-AND-API.md#session-transfer)). The control's click is the activation, as Start's and Continue's
are: it replaces the connection, checks the kept session as Continue does, and goes on from it or starts anew; nothing
else restarts without a click, and a failed attempt opens the dialog again. Debug's view of the stopped session from
its recording ([Recovery](../../DEBUGGER.md#recording)) shows only while the dialog does. A kept session the check
refuses, such as one of
another version, shows the start page with its explanation where one applies; a generated build fetched again whose plan
differs from the offered one in whether it contains a photo-capture or camera-view instruction
([security model](../../SECURITY.md#accepted-pending-action-boundary)) shows the start page with Start. Activity after the kept point can happen again, such as a
question asked again, and saved values written since then stay. A start page lost before its click looks unchanged,
and its Start or Continue recovers. A session that already ended keeps its end as shown: after `exit`, the start page's
Start recovers; after a script error, as before, nothing does, and after a fault of ours Start recovers once **Exit**
left the session. A loss before the start page is ready stays a failure to
open the script. A session import's reading and review close; a confirmed import under way still settles, its result
staying in the dialog while the dialog is open, and one that committed is the session Continue goes on with where
Continue can be offered ([session transfer](../../DATA-AND-API.md#session-transfer)).

When the engine has not answered a Start or a request of a session for 5 seconds, a dialog over the page says "This
Tease is taking a long time" and "It may still be working. Stopping ends this session and you can't continue it." ([ADR
0027](../../decisions/0027-generated-javascript-runtime-choices.md#2-a-long-running-script) decision 2). Only time the
page is shown counts, not time it is hidden or does not run, as on a phone asleep, and an answer to an earlier request
starts the count again. **Keep waiting** takes focus; it and Escape close the dialog, not a click beside it, and it
opens again once the same wait lasts 15 seconds more. Its **Technical details**, collapsed, give the operation's name,
how long the page waited while shown, where the session last waited, such as "main.tease, line 12", and the call path
when Debug's Now tab asked for the calls. The answer
closes it by itself and play goes on; a stop, the end, or a lost connection takes its place. **Stop this Tease** ends
the engine's Worker and discards the session this browser keeps for the room, a staged session import included, as for
a state it cannot keep, so that
no Continue runs the same computation again (a reload before the discard has finished can still offer Continue, whose
wait then shows the dialog again); saved values, and photos a saved value uses, stay. The start page then
offers Start, whose click opens a fresh connection, as a recovery does. The development preview, which cannot open a
fresh connection, has no such dialog.

### A stop by a fault of ours

When the engine or the compiler is at fault, the player reads so in plain words, can keep a report, and leaves without
playing into the same fault (owner, 2026-12-28, 2026-12-29,
[191239](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/8962#issuecomment-191239),
[192312](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/8962#issuecomment-192312) and
[193311](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/8962#issuecomment-193311) on #8962).
The stop dialog says "The Playroom ran into an error" and "The session stopped and can't continue.", without advice to
reload. Its heading takes focus, so that another Enter does not close it. All its buttons stand in the bottom row:
**Send report**, unavailable, with "You can't send reports from the Playroom yet."; **Download**, which saves
`playroom-report.txt`; **Copy report**; with Debug on **Open in Debug**; and last **Exit**, the main action.

The report holds the heading, the Tease's title or its package's name, the file and line, the error code with the whole
message, the call path, and the Playroom's build or "unknown"; not the script's text, the conversation, photos or saved
values, though a message can quote a value. Copy says "Copied." to a screen reader and shows a check mark; where the
browser refuses, the report shows above the row, in view and selected, with "Could not copy. The text is selected, so
copy it by hand or use Download.", and stays; another try moves nothing. Technical details reads "Stopped at main.tease,
line 12" and marks nothing in the line, as the script is not to blame. The dialog is wider than the other stops', so that
its buttons stand in one row on a desktop.

**Exit** or Escape returns to the start page as closing the end dialog does. If the final save fails, Continue may still
offer the last saved point. The error notice, "The Playroom ran into an error.", stays until a new session starts; its
**Details** opens the dialog with the same report and **Close**. In a hosted room **Exit** goes back to the hallway,
which keeps nothing of the fault.

No screen offers a debug export; it is rebuilt under #3040 ([`DEBUGGER.md`](../../DEBUGGER.md#debug-export)).

## One tab per Tease

More than one tab of the same Tease is not supported; different Teases may be open at the same time (owner,
2026-12-21): "We ondersteunen niet meerdere tabbladen … we hebben gewoon een simpele check die kijkt van, is er al een
tab open? En dan meldt hij dat … dat is niet iets waar tijd aan besteed moet worden." ("We do not support multiple tabs
… we just have a simple check that looks: is a tab already open? And then it says so … that is not something to spend
time on.") That check works reliably: "his simple one-tab model must work reliably" (owner, 2026-12-08,
[87535 on #5653](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/5653#issuecomment-87535)).
For a second tab of the same Tease, only the check and its message are supported, and no time goes to more.

A hosted Playroom plays a Tease in one tab of the player's browser ([the parent's
port](../../DATA-AND-API.md#the-parents-port)). Another tab of the same Tease shows no Playroom, and never takes the
Tease from a tab that plays it: while that tab answers, it stays in charge, and the player finds it (the owner, 87360 on
#5456). A card of the parent page shows only where the player has something to know or do (the owner, 79150 on #5456),
with one text and at most one button:

- **This Tease is open in another tab:** "Go on in that tab. If it closes, the Tease opens here.", no button. Once that
  tab lets the Tease go (it closes, leaves its room, or its Playroom went), this tab shows the [hallway](#the-hallway).
  Where the browser refused the wait for that, the card reads "Go on in that tab, or try again to check if the Tease can
  open here." with **Try again**, which only checks again (the owner, 92498 on #6083).
- **The other tab doesn't answer:** **Try again**, or close that tab to go on here: "You may lose the last moments of
  your session." (80359 on #5772; 94536 on #6099).
- **This Tease couldn't open here**, where it did not open, or **The Tease closed in this tab**, where its Playroom went
  while it played (it navigated away or was taken out): **Try again** (the owner, 80359 on #5772), which enters again
  with the same choice after a room that did not open, unless the kept session changed since that choice was offered
  or the host serves a newer build of the Tease, and shows the hallway after one that closed, a changed session or a
  newer build, which the next room plays; where the Tease no longer compiles or is gone, the hallway shows what it
  shows on load, the kept session untouched. That Try again reads the Tease's facts again, and a save's Debug form a read
  asked for is not asked again while it waits; either read whose answer has not begun within 10 seconds ends as a failed
  one (#6547), and a reload shows the page's current state with the kept session unchanged (91870, 92533 on #6099). A Tease published with a compile error while its room runs leaves Continue on
  the hallway at the return: its press opens no room, and Try again shows the compiler's notice with the kept session
  unchanged (92047 on #6099). Not shown: where the Playroom alone is reloaded
  before it finished loading and that reload fails, the tab shows the browser's error page until it is reloaded (#5866).

A state that passes by itself has no words: while a tab asks, the Playroom opens, or a Playroom that went has its
submitted writes settle, the tab shows the page's waiting state. A screen reader hears a passing state's words as a
status, except while a tab asks, and a card's words once: from its focused button, which they describe and which shows
that it was pressed, or from the status where the card has no button. Only what a tab is doing now changes what it
shows: an earlier check that answers late changes nothing.

What this promises, in any order of events: at most one tab plays a Tease and shows its Playroom. A tab whose Playroom
is lost lets the Tease go only once the writes it submitted settled, and the next Continue goes on from the last
committed save. A tab that shows another tab's card never stays on a card without an action longer than the browser
takes to settle once the playing tab closes; a step the browser refuses (a Web Locks request or query, a message on the
tabs' channel, a storage transaction) ends on a card with an action, unless the tab still waits for a playing tab that
answers. The wait for an answer (2 s) is provisional (#5456).

## Playroom notices

Playroom notices tell the player that something about the session's environment matters, such as blocked audio,
unavailable storage, or a camera problem. They never stop the session and are separate from runtime developer warnings,
which are creator diagnostics about a script location. Host features publish them through one Playroom-owned channel
(`player/presentation/notices.ts`) with fixed Playroom wording per condition; a condition has one notice, which it replaces or
withdraws, so repeated causes do not stack.

A notice also says where it shows: everywhere, or only in the debug room, for a condition that matters to a creator
debugging and would only pull a player out of the story (owner, #3040 comment 68089). Outside the debug room, such a
notice is in neither the toasts, the panel nor the bell's dot; once the debug room shows, it counts as new.

Notices belong to the Playroom, not the story, so they never appear in the conversation. A new or replaced notice, but a
stop's (below), shows as a temporary toast (shadcn-vue Sonner) at the top centre of the window, below the Playroom's top controls, whether or
not a side panel is open; on a narrow screen the toast spans the window and lies over whatever is there, a button or the
timer included, as a phone's own notification does; a player who needs what is under it swipes it away or waits (owner,
2026-12-23). Each toast shows a level icon (info, warning, or error), its text, and at
most one action control that runs from the player's click (such as **Enable audio**). Up to three toasts show as a
stack with the newest in front; the pointer expands the stack and pauses expiry. Info toasts expire after 5 seconds,
warnings after 8, and errors after 10; swiping a toast away hides it sooner. Hiding or expiry removes only the toast.
The toasts are announced politely, errors included.

The notification bell in the top controls opens the notification panel, which lists every current notice, newest
first, with its age, its action, a collapsed **Technical details** where the notice has a detail the player need not
read, such as a file and its line, and a dismiss control; **Clear all** dismisses every dismissible notice. A dot on the
bell marks notices published since the panel was last opened and any notice the player must act on. Opening the panel
marks the notices seen and replaces the toasts. When dismissal, **Clear all**, or a resolved condition removes the
focused control, focus moves to the nearest remaining control. Once the last notice goes, also as a new session takes
an error's notice away, the panel closes, so that nothing empty covers the Tease; focus goes to the bell only where the
panel had it. Opened with none, it says "No notifications." and stays. A notice whose action is the only way to
continue, such as **Enable audio** while the script waits for that audio, is labelled **Needs action**, offers no
dismiss control, and disappears once its condition resolves.

The current conditions are blocked audio (warning, with **Enable audio**), browser storage unavailable at session start
(info: saved data could not be loaded), a failed script-storage write (warning, for the run it happened in; a new Start
withdraws it), a session this browser cannot keep for a reload (warning, withdrawn once a later state is kept), an image
request that allows only the camera where no camera can be used (warning, withdrawn when the request ends),
an `importText` dialog's refused Paste or file (warning, withdrawn at the next choice or when the dialog closes; see
[Foreground interaction presentation](ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation)), a media file
the script refers to that the Playroom cannot use (warning, see
[Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)), and a session stopped by an error
(error, with **Details**, in the panel and the bell's dot without a toast, since the stop dialog opens with it; see
[Session end and failure](#session-end-and-failure)), and a restart after a lost engine (info, with **Details**, in the
panel and the bell's dot without a toast; the same section); and, only in the debug room,
a recording that stopped after it kept rows (warning, withdrawn when the next recording begins; see
[Recording](../../DEBUGGER.md#recording)). Each level also has a theme status
colour, following the usual convention: info blue, warning orange, error red. A toast uses the level's soft tint as its
surface and its solid tone for the border and icon; a panel entry uses the same tint with a solid mark along its start
edge and a solid icon; and the bell's dot takes the most severe level that needs attention. The development preview's
Visual Lab shows every level.
