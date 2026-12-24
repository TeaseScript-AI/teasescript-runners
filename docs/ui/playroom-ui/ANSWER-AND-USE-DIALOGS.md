# Playroom UI foreground

The composer and every foreground interaction, its dialogs and the Playroom action button.
[`LAYOUT-INPUT-AND-THEMES.md`](LAYOUT-INPUT-AND-THEMES.md) and the authority and evidence rules of the
[overview](../PLAYROOM-UI.md) apply to it.

## Composer and foreground interactions

The Standard Playroom uses one persistent composer at the bottom of the conversation area. It is the normal chat input and
the answer field for `askText` and `askNumber`; `askChoice` and `showButton` controls appear after the latest message
inside the same vertically scrolling transcript. The composer stays at the bottom. Its shell has a 12px gap above and
below in the normal viewport; a larger bottom safe-area inset takes precedence where needed.
Invalid submissions show a short red notice floating directly above the composer input, like a tooltip; it takes no
room, so nothing on the screen moves when it shows or goes. It never covers the input, and may cover what lies above it,
such as a question's controls, for as long as it shows. A press passes through it to what it covers. It clears when
typing resumes, the interaction changes, or at the player's next press anywhere, and not after a delay (owner,
2026-12-04). A finger's press is its tap: one that scrolls or pinches the page leaves the notice (#7930).

While Debug runs ([`DEBUGGER.md`](../../DEBUGGER.md#playroom-debug)), one small muted status line below the foreground
controls counts down the current foreground wait, also while the Debug panel is closed: **Debug · Continues in 4 s**,
**Debug · Press within 4 s**, or **Debug · Pacing: 4 s remaining**. It is not a timer: it has no card, ring, or
right-rail entry, takes no input, is not announced each second, and never enters the transcript.

Debug's [rewind](../../DEBUGGER.md#rewind) works in the chat. While Debug runs, each of the player's answers to an
interaction before the state shown has a 44 px **Back to here** button beside its bubble. While a restored state is
inspected, the transcript shows that state with its interaction's controls, then the live session's later messages,
grey, under **Later**, without Back to here or Explain values; it opens on the reached prompt and its controls. Those
controls, the composer and the Tease's other controls are readable but unavailable. A bar above the composer shows the
status and **Forward** and **Back to live**, each a 44 px button; the status takes a row of its own where it cannot
share theirs, and a refused seek's line a row above them while it shows. The conversation shows only above the bar and
the composer. Back to live removes the bar and the grey messages.

These two paragraphs describe Debug as built, not a pattern: the owner rejected the countdown line, the bar above the
composer (then the **Debug fork** bar) and the **Back to here** buttons on 2026-11-18, and they stay as they are until
Debug's redesign ([Playroom Debug](../../DEBUGGER.md#playroom-debug)).

### Wide presentation

At normal wide presentation the composer is one integrated component shell containing the expanding input and primary
`Send` control. The shell owns its border, hover/pressed feedback, focus outline, disabled treatment, and moderate
rounding; the input does not draw a second bordered box inside it. The shell spans the transcript's reading width, so
received-message avatars and player bubbles align with its outer edges. The current reading gutter is `8px` on both
sides; the narrow composer can retain larger side clearance near rounded screen corners.

### Narrow presentation

The composer remains one integrated shell in narrow layouts. Its extra side clearance follows the
[edge condition above](LAYOUT-INPUT-AND-THEMES.md#playroom-conditions), independently of the tool drawer and the transcript reading
width.

### Input growth, focus, and keyboard behavior

The input grows upward only within the conversation area. Its maximum height is constraint-based: a large desktop may
show more lines than a phone with its software keyboard open. After the limit, only the input scrolls internally. Composer
growth may reduce the visible transcript viewport but must never push or resize the stage out of its allocated position,
and the composer may never grow larger than the conversation area available beneath the stage. The composer row must
contain the complete measured input and Send control; a growing textarea may not paint beyond that row or beneath the
visual-viewport/keyboard boundary.

The Playroom re-evaluates during and after keyboard/orientation transitions. The top page requests
`interactive-widget=resizes-content`, so a supporting browser shrinks the layout viewport to the space above the software
keyboard, in and out of fullscreen, and the Playroom sizes against the visual viewport within it. The Playroom's own page
requests it; a page that frames the Playroom must request it too, because a frame's own setting has no effect and its
visual viewport does not shrink for the keyboard. A browser without that setting keeps its own resizing. The Playroom adds
no keyboard offset of its own: where a browser reports more height than the keyboard leaves, as Firefox for Android does
in fullscreen, the composer's lower edge stays partly behind the keyboard.

The following keyboard allocation behavior is intended but not yet fully implemented in the Playroom.

An open measured keyboard does not select a separate Playroom composition. The normal stage, transcript, foreground, and
composer ownership remains intact. The stage may shrink below its preferred height so the complete measured composer,
any foreground controls, and a `5rem` transcript target reserve fit in the actually available height. That reserve is
bounded by the real remainder rather than enforced as a hard minimum; the transcript may receive more when the stage is
already at its preferred height, or less when less space exists. The Playroom itself never grows or becomes a vertical
scroll owner. A fullscreen browser that reports neither keyboard nor viewport geometry keeps the stable normal
composition rather than guessing an occlusion or replacing the Playroom with a full-area editor. Browser-reported safe
areas remain in force, but a measured open keyboard already owns the usable bottom edge and is not combined with a
second bottom-safe-area reservation. While that keyboard is open, the measured usable height also owns the outer Playroom
height instead of being capped again by a potentially stale dynamic-viewport unit. For a shifted visual viewport, that
usable bottom edge includes its reported top offset rather than treating its height alone as a document coordinate.

The composer receives focus by default, except where automatic focus would raise the software keyboard; there the user
taps the input to start typing. The last input the Playroom's own document saw decides where it can: a touch withholds
default focus, and a key that switches to keyboard navigation gives it; editing keys in a field change nothing. After a
mouse or a pen, which raise the keyboard on a phone too, and before the document's first input (a hosted room's Start is
pressed in its parent page), the pointers decide: a hovering pointer, and a primary pointer that is not touch.
When the control that has the focus goes, such as a button whose time runs out, a form or the last permanent button, and
a question stands, the composer takes the focus where it has default focus, unless a keyboard player goes on to the next
question's buttons. While the same question stays, a button that goes leaves a focus on nothing or on selected text
alone. Clicks on non-interactive parts of the Playroom should not
arbitrarily steal typing focus. A click on a permanent button, the theme or fullscreen control, or a camera view button
gives typing focus back to the composer where it has default focus, unless text is selected; while the composer has
nothing to answer, such as while a permanent button's block runs, it takes focus once it can. An explicitly focused
tool/input/control, such as one of these controls focused from the keyboard, naturally owns keyboard input while it is
active. Submitting with `Send` keeps editing focus and preserves the software keyboard's current state: a visible
keyboard stays open, while a dismissed keyboard is not reopened. A hardware keyboard can continue typing after Send;
tapping the input explicitly opens the software keyboard again. Submitting with `Enter` from the input keeps editing
focus for a retry or the next interaction. After Return to latest, by click or key, focus goes to the composer where it
has default focus, and otherwise to the conversation.

Focus indication distinguishes navigation from text editing. Clicking or touching the composer and then typing does
not add a focus outline. Keyboard navigation into its input marks the integrated composer shell; Tab to Send removes
that shell outline and marks only Send. Shift+Tab back marks the shell again. Send remains a separate keyboard focus
target and invokes the same submission as Enter in the input. Ordinary editing keys do not switch pointer-origin focus
to keyboard navigation. Playroom controls and body-portaled tool controls share this input-modality policy.

Standard keyboard behavior is:

- `Enter` submits; while an answer is on its way, Enter and Send do nothing and the composer keeps its text;
- `Shift+Enter` inserts a newline;
- Space in the empty composer activates the preselected button: a `showButton`, or the button that `prefill:` of
  `askChoice` or `askBoolean` preselects; without one, and while an answer is on its way, it does nothing, and while a
  text, number, or date field waits it types. In a composer with text, Space types, also while nothing is asked. A
  focused button keeps its own Space: it activates that button, and a focused form toggle flips without submitting the
  form. With focus on the conversation, a message or a link in it, Space does what it does in the empty composer, short
  of typing, and Shift+Space does nothing: there Space never scrolls;
- Enter, in the input or on Send, the Space that activates a preselected button, and every Space on the conversation,
  a message or a link in it, act only on a fresh press, one that began after the interaction or the message appeared
  and is not a held key's repeat, so the Space that skips a message never also answers the button that appears after
  it, and a held Enter never submits the next field. A Space held in the empty composer skips one message after
  another. A button ignores Enter and Space held down since before focus reached it;
- a button that stands there takes a tap or a click at any moment, also while it comes in (owner, 2026-12-23, #8027).
  The press is for the button it began on and for no other, wherever the buttons have moved when it ends. One that began
  beside them answers nothing, unless the browser gives the tap to a button nearby, as Safari does, and that button has
  not moved meanwhile. Neither does one that began before the interaction's controls showed, since nobody means a button
  they cannot see yet (#7702).
  A `showButton` whose own time ran out and that the script shows again at once, as at each beat of a metronome, is for
  the player one button that stays: it does not come in again, and a press on it counts also where its time runs out
  meanwhile. That holds while it reads the same, or while nothing was said in between, when only a number in its text
  changes; one without a letter, such as a bare number, is another button at each change. So where a loop shows "Done"
  for one task after another, a press at the last moment of one counts for the next.
  Between two beats it also stands while the script waits for something the player does not see
  ([Composer and foreground interactions](#composer-and-foreground-interactions)); a video that starts ends it. Every
  other question waits for its own press, also the button of the script's next line and one that a jump (`goto`) leads
  to, and so does the button itself once another question interrupted it. A press between two beats that such a question
  follows answers nothing. A press that the engine takes before that counts for the button it began on;
- Page Up and Page Down scroll the conversation wherever focus is in the session, also in a composer with text, but not
  in the composer's date and time fields, which use them. Home, End, Arrow Up and Arrow Down scroll it where there is
  nothing to edit: with focus on nothing, a button, a link, the conversation or a message, or in the composer's empty
  text field; in a text field with text and in a date or time field they stay the field's. Dialogs, menus, tool panels
  and other controls that use a key themselves, such as the splitter, keep their keys, and while a modal dialog is open
  no key scrolls the conversation. On a link whose shown address is too long for the window, Arrow Up and Arrow Down
  first scroll [that address](READ-AND-SCROLL-THE-CONVERSATION.md#message-presentation-and-provenance). Home and End go
  to the first and the latest message, also with Shift or Ctrl. With
  Alt or Meta, as with every other of these keys and a modifier, the conversation leaves the key to its target or the
  browser, Shift+Space on the conversation excepted. The other keys scroll by the browser's smooth scrolling, which finishes at once when the conversation or
  the layout changes during it; with a reduced-motion preference they move the conversation at once. Taps and touch
  scrolling behave as before;
- a future user preference may invert or otherwise refine that choice;
- whitespace-only ordinary submissions are rejected;
- the maintained default hint is `Type your response…` when an interaction does not provide its own hint. An explicit
  interaction hint replaces that visible text; an explicit empty hint remains possible where the upstream contract
  permits it.

### Foreground interaction presentation

`askText`, `askNumber`, and `askInteger` use the composer as their active answer field; `askInteger` asks for a numeric
keyboard. `askDate`, `askTime`, and `askDateTime` replace the composer's text field with the browser's date, time, or
date-and-time control, which submits ISO text, and show the hint beside it. These native controls cover the years 0001
through 9999; a prefill in year 0000, which they cannot show, is offered as editable ISO text in the text field. When
Send moves to an interaction whose field is of the other kind, the editing focus and the keyboard's state move to the
new field. `askPassword` masks the composer's field, which keeps its one line, with an eye button at its end, "Show
password" or "Hide password", that shows the text while the person typing chooses to, and "Caps Lock is on" under it
while a key event reports Caps Lock; masked, it gives nothing to copy, cut or drag, as a browser's own password field
does; an empty field answers nothing, and the answer adds no line to the chat; after a
block interrupted it, the field is empty again; keys typed in the instant after a password is sent are ignored. The
password field of `password: askPassword(...)` in an encrypt or decrypt call is the same masked field. A decrypt call's
asks once. An encrypt call's asks twice on its one line: "Password" first; Enter or Send empties it, names it "Repeat
password" with the hint "Repeat it", sends nothing, and adds nothing to the chat. The eye button, "Show repeated
password" or "Hide repeated password" there, shows only the entry being typed. Enter or Send in the repeat locks when
both entries match; else the composer notice says "The passwords do not match", both entries go, and the field asks for
"Password" again. **Back** or Escape in the repeat asks for "Password" again and does not cancel the lock; an
interruption, a stop, or a reload drops both entries. A call with openers written `true` shows its lock dialog once the
passwords match, and locks with both answers. While the Playroom locks or opens, the field is read-only. The field starts
empty each time it shows, also after a block interrupted it, and takes the focus back when the player was typing in the
composer before it; nothing typed in it is kept.

The composer keeps its text until the player sends or deletes it. Nothing that arrives changes it; a new session starts
with an empty composer. While a question uses another field (a date, a time, a password), the text waits and is back
with the text field. A password is the one exception: its field is masked, starts empty each time it shows, and nothing
typed in it is kept or stored. A prefill is the question's suggestion: it fills only an empty composer, and until the
player changes it, it leaves with its question; what the player deleted stays deleted. A key pressed while nothing on
screen takes typing is ignored.

An answer shows at once: a clicked choice or button, and Enter or Send with typed text, put it in the chat straight
away, and the question's controls go; a form's answer shows at once unless one of its edits is still on its way, and
then with the runtime's reply. Nothing is greyed because an answer was sent. Except while a form edit is still on its
way, the Playroom first checks an answer by the runtime's own rules; one they refuse never leaves the composer, and the
notice shows at once. The runtime stays the authority: when it refuses the answer, as when a block's question overtakes it, the answer leaves the chat, its
typed text is back before what was typed since, and its controls show again once its question does; a refusal because
its question was gone shows no notice (the owner's decision of 2026-11-14).
A popup, an `exportText` or an `importText` dialog closes at once in the same way; when its answer is refused, it shows
again once it is the question, an `importText` field with its text.

A question stays in view, as it is, while a block that interrupted it only waits for something the player does not see: a
sound or video that loads for `async`, a photo, a file that is stored or read, a save, or a lock at work without its
dialog (#8513). Its controls or dialog, its text, notice and focus stay. An answer given meanwhile shows at once and
reaches the script when the block is done. It ends, and the question is unanswered again, once a message comes, changes
or goes or the Stage shows another picture first, since the player had not seen that, or once the question leaves the
view, as at a message's reading time or a jump. A `showButton`'s press goes on past something new, as it offers no other
answer. Where an answer ends, focus that went with it returns: to the button it was given with by key while the question
stays in view, and otherwise to the composer where it has default focus. A form's buttons, a link's button and **Use
image** answer nothing meanwhile. A password and a lock's dialog leave at every block and ask again empty.

`askImage(...)` that allows files shows a paperclip before the composer's input, named "Attach an image", with the
request's `hint:` as the input's hint, or "Add an image…" without one. The paperclip opens the browser's native file
picker for one image, with the request's `types` and `mime` as its `accept` hint. A file dragged over the composer
marks it as a drop target ("Drop the image here") and is taken when dropped; dragged text or links are not taken.
Outside such a request there is no paperclip and no drop target. The Playroom identifies a file's image type from its first bytes (PNG, JPEG, GIF, WebP,
AVIF, or BMP), requires the extension and the type to match `types` and `mime` when given, and has the browser decode
it; a file that fails, more than one file, or typed text shows the composer notice and the request keeps waiting, as
does a cancelled picker. A file chosen in a picker opened for a request that is no longer presented, for example
because a timer's request replaced it meanwhile, is taken by neither request, without a notice. An accepted
image is stored as session media and becomes the request's preview.

An `askImage(...)` shows its controls under its question, where `showButton` shows its button, in two steps. None of
them enters the transcript, and none is preselected, so Space in the empty composer neither answers nor skips. The
first step offers **Open camera** where the request allows the camera and a camera can be used, **Upload file** where
it allows files, which opens the paperclip's picker, **Skip** for a request written with `allowSkip: true`, and **Use
image**. Until there is an image, Use image is greyed but stays focusable: pointing at it, focusing it from the
keyboard, or pressing it shows the tooltip "Take or choose an image first", which is also its accessible description.
A photo taken or a file chosen or dropped then stands still on the Stage as the preview, at its own aspect and
unmirrored as it will be used, over the Stage image and any camera view the script shows there, and Use image wears the
theme's accent in the action-button material. Only Use image answers, recorded in the transcript as the player message
`Image`. A new photo or file replaces the preview, and the replaced one is dropped.

Open camera starts the camera step: the viewfinder opens over the Stage, or in the camera window when the script shows
one, with no question and no control on the picture besides the camera view's controls, and the chat offers **Take
photo**, **Self-timer (5 s)**, and **Back**. Take photo takes the photo at once. Self-timer first counts down five
seconds: a number from 5 to 1 as large as the viewfinder allows, white with a dark edge in both modes so that it reads
over any picture, each appearing large and settling over the live picture, without the motion when the player prefers
reduced motion. While the camera opens and during the countdown,
Take photo and Self-timer are greyed. The photo taken returns to the first step as the preview; Back returns without a
new photo, also during the countdown, which then takes none, and a file given during the camera step returns with that
file. Once the player works in these controls, each step moves keyboard focus to its main control, such as Take photo
in the camera step and Use image once there is a preview. The camera step uses the session camera when it is open and
leaves it on; otherwise it opens a camera of its own, only for itself, and turns it off on the return to the first step
and when the request ends. A camera that ends or stops opens again by itself, as for the camera view; one that is
denied, missing, or broken, or cannot be opened again, shows why in an alert on the viewfinder, and the chat offers
**Try again**, which asks for it again, and Back. The steps belong to their request: they close, dropping the preview,
when the request ends or is interrupted, or its session is replaced or stopped by a Playroom error; a restored or resumed
request starts at the first step without a preview and never takes a photo by itself. Where no camera can be used, such
as on a page that is not a secure context, the first step offers no Open camera, and a request that allows only the
camera cannot be answered with an image; a [Playroom notice](START-RESUME-AND-END-A-SESSION.md#playroom-notices) says so.

Skip, or its exact text submitted from the composer, answers the request with `null`, which the transcript records as
the player message `Skip`; a camera the request opened turns off, as after any answer. Skip waits while a chosen image
is being checked. Other typed text shows the composer notice, which names the routes the request offers and then also
Skip, such as "Take a photo with the camera, attach or drop an image, or choose Skip.", and the Playroom notice of a
request that allows only the camera, where none can be used, says "The camera can't be used here. Choose Skip to
answer without an image." A request without `allowSkip: true` shows no Skip.

`askChoice` and `showButton` keep the composer enabled rather than visually disabling it:

- `askChoice`: selecting a rendered control or typing one exact unambiguous visible option completes the same choice;
- `showButton`: clicking the rendered button or submitting its exact non-empty visible label in the composer activates
  the same action, and so does a fresh Space in the empty composer or on the conversation, since its button is always
  preselected; other text does not;
- a primary click on unrelated/blank Playroom space does **not** activate `showButton`;
- a `showButton` timeout adds no transcript message; the Playroom observes time at the timeout, so the button leaves on
  schedule, unless it stays as
  [Input growth, focus, and keyboard behavior](#input-growth-focus-and-keyboard-behavior) says;
- while any mandatory foreground interaction is active, other composer text does not advance ordinary canonical script
  execution. In the deterministic first POC it is an invalid attempt and the same interaction remains active with the
  accepted validation/retry behavior. A future LLM clarification/interpretation layer may consume non-matching text
  without silently changing the deterministic choice, but that is outside the current POC contract.

`showPopup` adds no controls to the chat. A dialog over the session, in the look of the other Playroom dialogs, shows
the popup's message, which names the dialog, and one button with its `buttonText`, `OK` by default, which takes focus.
The button, by click, Enter, or Space, and Escape close it, not a click beside it; closing it continues the script and
adds nothing to the transcript. Meanwhile the composer takes no answer. A block that interrupts the popup closes it
until the block returns, but one that only waits unseen leaves it open, and a restored session opens it again. While
Debug runs, the dialog is not modal, so the Debug panel and its rewind stay usable beside it: it stands in the middle of
the session's area instead of the window, below the tools drawer of a narrow layout, and Escape closes it only while
focus is inside it. While a popup, an `exportText` or `importText` dialog, an `openUrl` button, or a lock waits, the
composer shows no hint.
While a popup, an `exportText` or `importText` dialog, or a lock's dialog is modal, it leaves the top bar's band free
(the top safe-area inset or fullscreen clearance included). Its overlay covers the session but the top bar, and the
bar's theme and fullscreen buttons stay usable by pointer
(owner, 2026-12-01, #1129); the dialog keeps the focus, and the bar's other controls are dimmed and wait. Notices' toasts
stand above it.

`exportText` opens a dialog like a popup's, named by its title, with the text in a read-only monospace field that wraps
long lines and scrolls, and the buttons **Close**, **Download**, and **Copy**, which takes focus. Copy writes the whole
text to the clipboard and confirms it; when the browser refuses or cannot, as Android's clipboard does above about 1 MB,
Copy tries the browser's older copy of the selected text, and otherwise leaves the text selected with a short hint to
copy it by hand or use Download. Download saves the text as a UTF-8 file with the script's file name, made only then.
Neither closes the dialog, and the Playroom never copies or downloads by itself. Close, or Escape, closes it and lets the
script go on; a click beside it does not, and nothing enters the transcript. Its keys, modality, and placement while
Debug runs, and its return after a block or a reload, are a popup's.

`importText` is its mirror: a dialog named by its title, with an editable monospace field, which takes focus, and the
buttons **Paste**, **Load file**, **Cancel**, and **Import**, in one row, or on a phone two rows of two equal buttons.
The field starts with the prefill. Paste puts the clipboard's text where the field's
selection is, with the caret after it; when the browser refuses, the field takes focus and a warning
[notice](START-RESUME-AND-END-A-SESSION.md#playroom-notices) says "Could not paste. Paste directly into the text box, or use Load file." Load
file opens the browser's file picker and replaces the field's text with the chosen file read as UTF-8, a leading U+FEFF
kept as the text's; a file that is not UTF-8 text leaves the field as it was, with the notice "Wrong file type. Choose a
text file." Pressing Paste or choosing a file withdraws the previous notice, and so does the dialog's closing; nothing
inside the dialog moves. The modal dialog leaves room for a two-line notice below the band, centred when it fits lower
and reaching down to the bottom inset, its field giving up height to 5rem, so the notice covers neither title nor field.
In the current presentation, only the latest of those choices can change the field or its message when the read
finishes, or return focus to the field. Opening or dismissing the file picker by itself leaves the current choice in
place. A block that returns at once and leaves the same import displayed leaves a pending read in place.
Import, disabled while the field is blank, gives the script the field's text;
Cancel, or Escape, gives it `null`. Neither paste nor a file is ever read by itself, and nothing enters the
transcript. Its keys, modality, and placement while Debug runs, and its return after a block, are `exportText`'s; the
field keeps its text while the session can still answer it, also under a block's question. Once typing pauses, the
Playroom stores the field's text as the import's draft, as a form field's draft, and keeps the session, so a reload
shows the text the last finished keep holds; text stored in the moment before a reload, while that keep is under way,
can be lost, as a step after the last kept point can ([Session](START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation), #5074).

A lock ([V30 §13](../../specifications/accepted-syntaxes-v30.md#encryption)) that must ask the player opens a dialog
like a popup's, with nothing in the transcript. **Lock**, for an encrypt call with openers that the player sets, shows
only those openers, under "Choose one or more ways this can be opened again." where it shows more than one, each with a
line that says what it does: the checked box **Time lock**, "Opens by itself after the time you set.", with a
date-and-time field prefilled 7 days ahead; **Password (optional)**, "Opens with a password you choose.", which takes
focus, or else the date-and-time field does, and, once a password is typed, **Repeat password**, which says "The
passwords do not match" under it as soon as it differs from the password; and **Public key (optional)**, "Only the
person with the matching private key can open it.", which takes `age1…` or `ssh-ed25519 …` keys, one per line, and once
left, or when Lock is pressed, says "That is not a public key." under it for a line that is none, and for more than 594
lines "A lock holds at most 594 public keys.", and has a collapsed **What is a public key?**: "A public key is a code
you get from someone else, for example the person who decides when this opens. Paste it here. Only that person can open
it again, with their own private key.", and where the dialog offers other openers, "No public key? Use a time or a
password instead.", naming only those it offers. No dialog shows a command or a key tool's name; those are in
[ENCRYPTION.md](../../ENCRYPTION.md#for-the-owner-of-the-private-key) for the owner of the private key. Where an opener
is the only one there can be, its label has no "(optional)". Unchecking the box hides the field, which keeps its moment
for when the box is checked again. A line above **Lock** says what still opens the lock while no time lock would, such
as "Without a time, this only opens with the password or the private key. If both are lost, it never opens.", or what
can be set, such as "Set a time, a password, or a public key.", while nothing would. Its **Lock** button, the only way
out, works once the two passwords match, each line is a public key, and the lock has an opener, also one the call gives,
and refuses a moment that is not in the future with "Choose a moment in the future." under the field. **Unlock**, for a
decrypt call, shows "Opens by itself at …" for each time lock in the player's locale, a **Password** field where a
password opens it, which takes focus, **Unlock**, which tries the password as typed, also an empty one, and **Cancel**,
which takes focus without a password field; Cancel, or Escape, gives the call's default. Where a public key opens it, it
shows **Send this to the person who gave you the public key.**, "They send back an unlock key: paste it below.", the
unlock request's armor in a read-only field, **Copy**, which says "Copied." or, where the browser refuses, selects the
text and says "Could not copy. The text is selected, so copy it by hand or use Download.", and **Download**, which saves
it as `unlock-request.age`; and **Unlock key**, which takes focus where no password opens it. Unlock tries the key when
one is given, otherwise the password, and without a password opener it waits for a key; a wrong key keeps it open with
"That key does not open it." under the field, which takes focus. A wrong password keeps it open with "That password does
not open it." under the field; a passed time lock whose relays the Playroom cannot reach shows "Its time has passed, but
the time service could not be reached." and **Try again** instead of its moment; and a time lock whose moment comes
while it shows opens it without the player. A password field masks its text, which then cannot be copied, cut or
dragged, has an eye button, **Show password** or **Hide password**, says "Caps Lock is on" under it while it is, and
offers no saved or suggested password. While the
Playroom locks or opens with what the player gave, or a time lock opens it by itself, the dialog stays and takes no
input but keeps focus, with no text for that passing step (owner, 2026-12-06, #5823). As for a popup, a key held down
since before it opened does nothing. A block that interrupts the dialog closes it, and it asks again
afterwards with empty fields; its modality and placement while Debug runs are a popup's.

`openUrl` opens its web address in a new tab. Right after the player's click, such as on a `showButton`, a choice, or a
form, while the browser still counts it as the player's activation, the Playroom opens the tab at once and the script goes
on, with nothing in the chat. Otherwise, when the browser does not open the tab, and always for an `openUrl` written
with `alwaysButton: true`, it shows a button where `showButton` shows its button: its `buttonText`, **Open link** by
default, never the address, which may be meant as a surprise; the composer takes no answer; default focus goes to the
button instead of the composer, and the player's click opens the tab and lets the script go on. A request that a reload,
a restore, Debug's rewind, or its Return brought back always shows the button, also when turning Debug off reinstates
its session: the Playroom never opens an address by itself. The tab starts blank and loses its opener before it loads the
address, so the page there cannot reach the Playroom, and the browser sends it no referrer, as for a link in the
conversation. Neither the address nor the button enters the transcript.

`askForm` presents one group of controls after the latest message that stays in place while the player edits it, named
by the form's accessible name. Its field buttons wrap in authored order, and the submit button and the cancel button of
a form written with `cancel:` follow them, without a count of the answers: each field shows its own. The form has no
scroll region of its own: the conversation scrolls it, however long (#6991). A toggle is a Playroom action button with
toggle semantics (`aria-pressed`), its label behind a check or cross mark that alone shows whether it is on; like any
action button, it looks pressed in only while held (Owner decision on #512, 2026-10-09). With authored options it shows
`label: option` instead of the mark. A cycle shows `label: option` with a cycle mark, and a press shows the next option.
A toggle or cycle keeps the width of the widest it can show, so a press moves no button (Owner decision, 2026-10-07;
#6991). The shown option's authored colour wins over the field's; the submit button takes its own. A typed field shows
`label: value`, or `Set…` (`Not set` when optional) without one; activating it opens it in the composer, which takes the
field's name, its `hint:` as the input hint (`label…` by default), and the numeric keyboard or the date or time control
of its kind, with the field's text selected so typing replaces it and Enter keeps it. The edited field stays pressed in
and is marked current. Enter commits it, the field read-only but not greyed until the form took it, and returns focus to
the field's button; a refused answer keeps the text with the composer notice. While a field is edited, **Back** (and
Escape in the input) closes it and drops the text, and **Clear** leaves an optional field without a value; selecting
another field or submitting first commits the text. A press made before the form answered the one before it still means
the field the composer shows: its text never reaches another field, and Enter, Back or Clear then does nothing where that
field is no longer open (#8157). Every control keeps the action button geometry above, also among 43
toggles on a phone. An edit is never greyed, goes in the order made, keeps focus on its control, and adds nothing to the
transcript; submitting adds the player's answer listing every field
([V30](../../specifications/accepted-syntaxes-v30.md#forms)) one per line, a toggle behind a check or an empty box
instead of the `›` response marker; screen readers read its plain text. Each cycle line names the option the cycle
showed, also where several of its options share a value, and a date or time keeps the presentation it was sent in, also
after a Continue in another language. Exact unambiguous text of one field label or of the submit or cancel button
activates it from the composer, as for `askChoice`. A form with a time limit closes at it without a transcript line, as
a `showButton` timeout does.

This is distinct from a skippable `say` pacing gate: when no foreground interactive control owns the input, a primary
click/tap on a message, its speaker avatar, or Playroom background/unused space, or Space with the empty focused composer
or on the conversation, may settle that gate under ADR 0018. A click/tap settles only the gate presented when the press began; if that gate
ended while the press was held, the release settles nothing. While the Playroom still tracks that press, a click
identifying its pointer cannot activate a control that came under it later (#3089).
Actual interactive controls and the composer always take
precedence and must not also fire the viewport-wide pacing shortcut, and a press that selects text settles nothing; Space
on a link in a message is the conversation's (above), while a click on it stays the link's.

Constraint-driven dropdown presentation under ADR 0018 is not yet implemented in the Playroom; it currently uses wrapping
buttons.

A `showButton` is the one-option presentation of the same Standard foreground-control vocabulary. Controls share
the transcript's reading width, grow with their labels, and allow long labels to wrap. The group centers its
buttons and wraps onto additional rows rather than scrolling horizontally. It adds no inline padding beyond the
transcript reading gutter; each button retains its own label padding. The gap from the preceding message to the
group follows the separate-bubble gap (12px). The Playroom action button is the shared style
for script-driven foreground and right-rail actions, including `askChoice` and `showButton`: minimum height `44px`,
`8px` vertical and `12px` horizontal padding, `8px` gaps in both directions, `0.875rem` label text, and unitless `1.3`
line-height. Short buttons take their content width; long labels wrap and grow the button vertically. These dimensions
apply on desktop and touch alike. Playroom action buttons use the shared shadcn Button with a soft-bevel
presentation: modest rounding, a lighter top, darker lower edge, and a small depth shadow. Hover changes the lighting
without moving the label; pressing reduces the depth. Neither changes the rim colour or the button's size; only keyboard
focus (`:focus-visible`) draws an outline. A preselected button, a `showButton` or the one `prefill:` names, wears a
1px ring in the theme's solid accent tone drawn around its rim, so its size does not change; its focus outline keeps
its gap outside the ring. Controls scroll away with the transcript; there is no separate
button scroller. The transcript’s leading scroll space keeps messages and controls together above the composer when
following the latest content. After completion, the active controls disappear and the existing runtime transcript
records the response. Completed choices and buttons carry a visible `›` marker in the transcript, distinct from typed
text/number answers. Activating a choice does not itself focus the composer or summon a software keyboard; the next
interaction follows the default-focus rule above, and keyboard activation can move focus to the next choice.
Foreground and right-rail action buttons retain their opaque authored
colour as the material base. Without an authored fill, the light or dark theme's neutral control surface supplies that
base. Black or white labels and contrast-limited lighting keep the material readable across normal, hover, and pressed
states. Unavailable action buttons use the shared disabled surface, text and border roles, without relief or
hover/pressed feedback, and cannot run their action. They retain native disabled semantics, except a button that stays
focusable while unavailable, such as an inactive right-rail control or Use image before there is an image, which is
exposed as disabled with `aria-disabled`. Right-rail action buttons use the same opaque material as foreground buttons.

Validation content and retry semantics come from the controlling interaction/runtime contract. The Playroom must not
invent a competing inline-error semantic merely because the current POC lacks the richer accepted V30 `invalidMessage`
/`invalidLlmInstruction` compatibility path.

### Action button design rationale

The accepted direction is **soft bevel**: a filled, modestly raised surface for scripted Playroom actions. It is a
deliberate exception to flat ordinary controls ([Defaults and the control
baseline](../DESIGN-AND-REVIEW-UI.md#defaults-and-the-control-baseline)), not a new default for settings, toolbars, or
every button in the product.

**Author colour is content; material and shape are Playroom identity.** Equal narrative alternatives have equal visual
weight. A supplied colour does not automatically make an answer recommended, dangerous, or secondary. When no colour
is supplied, the Playroom theme provides the base. Do not silently replace an awkward authored colour with a curated one.

| Ingredient | Purpose |
| --- | --- |
| Slightly lighter top and darker bottom | Suggest one restrained light source and surface volume. |
| Fine top highlight and darker edge | Define the shape without a glossy stripe or heavy outline. |
| Small lower shadow | Separate the button from its background without making it a floating panel. |
| Moderate rounding, stronger label weight, balanced padding | Make a short or wrapped answer feel like a deliberate, usable control. |
| Paint-only hover; reduced depth when pressed | Make the surface respond without moving labels or neighbouring choices. |

Derive lighting from the base colour while keeping its hue recognizable. Near a text-contrast boundary, reduce the
lighting variation instead of sacrificing legibility for relief. Choose readable black or white text against the
rendered fill states, accounting for gamut mapping. Playroom action buttons use APCA to choose black or white ink;
their existing lighting is bounded with WCAG contrast. Authored transcript backgrounds use WCAG to choose
default ink. Both call `blackOrWhiteInk` in `player/theme/color.ts`; explicit authored text colours remain separate.
A gradient and its hover/pressed variants need checking, not just one nominal base colour. Focus remains a separate
visible keyboard indication. Very dark fills can show less relief; neon or clashing colours can remain aesthetically
loud even when the controls are readable and coherent.

For another Playroom button family, reuse this material only if the interaction calls for the same tactile character.
Evaluate it in the surrounding Playroom, with short and wrapped labels, few and many choices, light/dark backgrounds,
extreme and uncurated colours, and actual hover/press/focus. A curated palette or isolated screenshot alone does not
establish that the design works. This is a critique method, not a numeric or geometry requirement.

Keep accepted appearance in a shared component over shadcn Button; keep colour derivation in the colour layer. The
implementation lives in `player/vue/src/components/PlayerActionButton.vue` and `player/theme/story-choice.ts`;
keep executable values there rather than duplicating the CSS recipe here. Spacing may still be refined independently
of the accepted material.
