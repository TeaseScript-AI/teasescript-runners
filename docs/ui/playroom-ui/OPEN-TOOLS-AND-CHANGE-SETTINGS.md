# Playroom UI tools and settings

The title and global panel controls, Playroom Settings with its data and session transfer, and the left tools
area. [`LAYOUT-INPUT-AND-THEMES.md`](LAYOUT-INPUT-AND-THEMES.md) and the authority and evidence rules of the
[overview](../PLAYROOM-UI.md) apply to it.

## Title and global panel controls

The Playroom's top controls overlay the stage without reserving a separate title row. The surrounding bar is transparent;
the title pill and individual control groups use shared translucent media-control material. The title truncates when
space is constrained; a bar narrower than `200px` hides the title visually while keeping it for assistive technology.
Display controls include the light/dark toggle and the rightmost fullscreen control. Tools access
appears in the top controls when the sidebar is hidden, with the display controls' raised material, and in the tools
framework while it is open, flat like the menu's tools.

The title pill shows the `title` and `author` of the package's `main.tease` header: "BuzzQuiz by NIFOC99", the title
only, or "by NIFOC99", with the author in quieter text; without either it is absent, with no fallback. A pill the bar
cuts off shows the full title and author in the bar's tooltip on hover, keyboard focus, or a tap; otherwise it is plain
text. In the [debug room](../../DEBUGGER.md#debug-room) an outlined bug before the title marks the pill, filled red
inside while Debug runs, named by the bar's tooltip "Debug session · Debug on" or "Debug session · Debug off". Which
identity a multi-script package or the active script should show remains open.

The same top-control overlay serves normal and fullscreen presentation. On short screens outside fullscreen, the
Title bar on short screens A/B test ([A/B tests](#playroom-settings)) chooses the presentation:

- **A · Always visible, controls left** (default): the bar stays visible and its controls move left of the timer rail;
- **B · Auto-hide, controls right**: the bar hides and reveals on mouse entry, a tap on unused bar space, or keyboard
  focus, then hides again 3 seconds after the pointer and focus leave. Hidden controls do not take pointer input;
  reduced motion removes the fade.

The owner chose neither: one bar, variant C, replaces A, B and their test once it is built (2026-12-02; not built:
#5285). Its controls (notifications, theme, fullscreen) always stay at the far right, and where a phone leaves too
little room the round timers become a pill to their left. Whether a row that does not fit on a wider screen scrolls
sideways or folds into the pill too is open.

Tools access, fullscreen exit, and other critical global controls must remain discoverable and reachable in both
variants. Timing and exact reveal zones remain tuning details.

## Playroom Settings

The gear at the bottom of the open sidebar opens Playroom Settings: user preferences for the Playroom interface,
available in every build to every user. It currently offers:

- **Contrast:** Standard or High, an accessibility preference that strengthens theme contrast and authored-colour
  treatment and is kept when switching light/dark;
- **Testing · Debug menu:** shown where the page offers Debug, adds the Debug panel to the tools menu
  ([`DEBUGGER.md`](../../DEBUGGER.md#playroom-debug) says where it is offered and how each room starts). **Download
  debug export…** beside it, on a page that offers the debug export, opens the
  [debug export dialog](START-RESUME-AND-END-A-SESSION.md#session-end-and-failure) once a session has started, also with the Debug menu off;
- **Testing · A/B tests** (on by default): adds the **A/B tests** panel to the tools menu, after Debug. It holds only
  the A/B tests the owner approved, each with its options, and an option he has not yet approved where one says so, so
  a variant can be flipped while the panel stays open beside the playing Playroom. A test shown as radio buttons takes
  any option in one click; a test shown as a dropdown, today the photo colour family, also has a **Next option**
  button that steps to the following option and wraps around without opening the dropdown:
  - **Title bar on short screens:** A or B above (default A);
  - **Photo accent:** A, the accent follows the photo, in one step as the photo shows, or B, the theme's accent
    (default);
  - **Photo colour family:** A, Vibrant; B, Muted; or C, Vibrant if large enough, else Muted (default), with the
    share of the photo from which a swatch counts as large enough (default 3 %);
  - **Photo colour fade time:** A, 0.6 s; B, 0.3 s (default); or C, Off, for the photo colour fade
    ([Stage and media presentation](STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)). C is the coordinator's
    option, which the owner has not yet approved (#6884);
  - **Controls tint:** A, off: the controls (buttons, selects, the top bar, the composer) in the theme's own colours
    (default); B, a fixed subtle tint from the theme's accent on them, which no photo changes; or C and D,
    fainter, to compare (#6860;
    [Default themes](LAYOUT-INPUT-AND-THEMES.md#default-themes)).

Apart from the Debug menu, these settings, the A/B test choices and the light/dark choice are presentation preferences,
not canonical runtime state. The Playroom keeps them in this browser's local storage
across reloads, treats stored text as external input that falls back to the default when unknown, and works without
storage when the host frame denies it. Account settings may later take over or synchronize them. The Debug menu is not
stored: every load in the normal room starts with it off, so a tester who opens another script never debugs it by
accident, and every load in the debug room with it on.

Playroom Settings also contains a **Saved data** section, on every Playroom page whatever script it shows. In a
Playroom framed by its host's parent page (a hosted Playroom), **Export…**, **Import…** and Clear's question open the
same dialogs on the parent's page, above the frame
([the parent's port](../../DATA-AND-API.md#the-parents-port)). The paragraphs below say where a hosted Playroom differs.
Saved data
belongs to the player, like an account's: **Export…** and **Import…** take the saved data of every script this browser
has played at once, or of the scripts the player keeps ticked ([format](../../DATA-AND-API.md#saved-data-transfer)),
which is not a session checkpoint, or the session the player plays, to continue it in another browser
([format](../../DATA-AND-API.md#session-transfer)).

**Export…** offers **Saved data**, chosen when it opens, or **This session**, which says why it is unavailable in the
debug room. It opens without the choice while no session runs or waits for Continue (a hosted Playroom's, while no
session it kept can continue), and Export takes saved data; the choice comes once a session can be exported, and once
This session is chosen, it stays and says so if the session ends.
Saved data is read freshly for every script, also during a
session, so saves already stored count. It lists each script that has saved values, by its title when a Playroom has
shown it (a hosted Playroom's, the shown script's alone), otherwise by its storage scope, with its values, photos, and
size; all are ticked when it opens, and one a refresh adds comes unticked, with **Select all** and
**Select none**, and a long list scrolls; and it warns that the export can contain private photos. This session takes
the session as it is when it is chosen, the one that runs or waits or the one Continue goes on with (a hosted
Playroom's, the last point it kept, which can trail the step it shows): it names the
script, counts the saved values, photos, and any recordings and files the export takes along, and warns that the export
contains the session's messages and answers and can contain private photos. When the session's checkpoint cannot be
taken, whatever the cause, such as a state holding a list too long to save, it shows "Could not prepare the export of
this session." Two tabs follow for the choice: **File** prepares one file and then downloads it from the player's own
press of **Download file**; **Text** shows the data in a read-only field with **Copy** and **Select text**. After **Copy**,
its status below it, "Copied." or the refusal, comes into view, and when
copying is refused or unavailable it selects the text for copying with the browser. In a hosted Playroom, the browser's
own copy of the field (keys or menu) copies the selection of that moment as **Copy** does, and where copying fails the
dialog says so and points to the file. Every change of the choice or the
ticks prepares the export again. The dialog keeps one layout: the list takes the room left and scrolls on its own, and
both tabs and their actions stay in place, the actions held until what they hand out is ready or read again, so that a refresh, a new row or a
status moves no control. The session, the notes and a reason take their own height, and the room left is below the
actions, so that no empty area lies between the choice and the actions (owner, 88496 on #5800): the instruction to tick
a Tease and a failure move the tabs as they show, as #5949 leaves the arrival of the first listed Tease with a photo
reference that has no stored photo and the alert of a failed read of the list. Nothing leaves the browser except
through these player actions, and closing the dialog releases the prepared file and text. An export whose document
would be longer than the import's reader takes is not prepared: "This saved data is too large for one export. Untick
some Teases and export them separately.", for one Tease "This Tease's saved data is too large to export.", for a
session "This session is too large to export." (`playroom.transfer-document-length`).

**Import…** reads one exported file, of saved data or a session, chosen with **Choose file…** or dropped on its drop
area in the **File** tab, or pasted text after **Review import** in the **Text** tab; a file dropped elsewhere on the
dialog is ignored. Everything, every script's values and every photo, is checked before saved data or a session
changes, and a problem, such as damaged data, is shown with both as they were.
For saved data, the review asks "Replace the saved data of the ticked Teases? This can't be undone.", or "Import
saved data for the ticked Teases?" where no ticked script has saved data, lists the
file's scripts, all ticked, each marked **New** or **Replaces saved data** with its counts and the shown script marked
**This Tease**, and suggests exporting first where a ticked script has saved data; unticked scripts keep their saved data. Each script's data goes into its
own saved data and never another's. When the shown script is ticked while its session runs, waits for Continue, or is
starting, the confirmation is **End and replace**, with "This ends your current session. You'll start again with the
imported data." (owner, 94397 on #5853); with a file of one Tease, the review asks "Replace the saved data for this
Tease? This can't be undone." without the count of ticked Teases or of the values it replaces; Cancel
leaves the session running. Confirming replaces each ticked script's saved data at once; it ends that session first (a
hosted Playroom's once the import committed, by opening the Playroom anew; in its debug room no session ends, as the
debug copy plays on) and then offers Start, which begins a new session with the imported data, and leaves a session of
another script running.
A script that cannot be imported keeps its saved data, and the dialog names it. A hosted Playroom's also names the
scripts that were imported: where none is left to confirm again, the import ends with that sentence and **Close**, and a
script it did not take is imported by starting Import again (owner, 88496 on #5800); where a script's saved data changed
since the review, the review stays, with those imported unticked and kept so. Import is unavailable while saved data
is imported or cleared.

An exported session is taken only by the Playroom of its script outside the debug room. A refused import shows the
text of its refusal or "This file or text could not be read."
([refusals](../../DATA-AND-API.md#refusals-of-an-import-or-a-kept-session)). Its review asks "Import this session?
This can't be undone.", names the script with what the
session brings, says "It replaces this Tease's saved data and any session kept for it in this browser." where it has
saved values, and
suggests exporting first where the script has saved values or a session in progress. While a session of the script
runs, waits for Continue, or is starting, the confirmation is
**End and import**, with "This ends your current session. You'll continue with the imported one." (94471 on #6099);
otherwise it is **Import session**. Confirming,
unless a refusal stops it, ends that session and imports the reviewed one (a hosted Playroom imports it first and then
opens the Playroom anew on it) as
[session transfer](../../DATA-AND-API.md#session-transfer) says; once this browser keeps it, Continue goes on where the
session was exported.

When the host persists the shown script's storage, the section also offers **Clear**, which does what the hallway's
Clear does and asks the same question (`ClearConfirm.vue`; 156207 on #8059): it removes the values this script saved in
the room shown and the session kept there, also while that session runs, waits for Continue, or cannot continue now.
Where a session that has not ended goes with them, one that runs or one still kept, also after an end the browser could
not store, the question says so: "Your session and saved data will be deleted, and you'll start from zero. This can't be
undone." It says so too where the kept session cannot be read. Then no Continue is left and Start remains, on the start
page or, in a hosted Playroom, in the hallway; a session that had ended stays on the screen. Playroom Settings, account
data and other scripts are unaffected. Clear is unavailable while this browser's storage could not be read, which
Settings then says ("We couldn't load your saved data, so you can't clear it right now."), and while a session starts,
an import runs or Debug's rewind holds the session. The dialogs fit narrow screens, and their own controls and rows are
at least 44px tall.

## Left tools area

The Standard Playroom owns the tools menu, sidebar visibility, temporary/pinned panels, shared headers, panel order and
width, horizontal dock overflow, and responsive drawer composition. A tool owns its body content.

The sidebar is open, each item with its icon and its name, or closed whole, leaving no strip (owner, 2026-12-15). At
its bottom one row holds Settings as the gear alone, its name the button's accessible name and its tooltip, and, where
the room has the parent page's [hallway](START-RESUME-AND-END-A-SESSION.md#the-hallway) to return to, **Exit**, a door
with its name (owner, 2026-12-15); Exit returns there at once, as the browser's Back does (owner, 92775 on #5853), and
without the parent page it is not shown. In the dock a truncated name has a tooltip; in the drawer a long name wraps.

The open sidebar's width handle resizes it between `13rem` and the widest menu that still leaves the dock its player
reserve and a Small panel, at most `24rem`. A drag past either end stops there and leaves the sidebar open.
A chosen width above the default `16rem` is kept for the session and shows narrower while the window has no room for
it.

### Panel state

The tools sidebar starts visible on comfortable layouts and closed when constrained. The toggle and `Ctrl/Meta+B` change
its visibility; the shortcut is ignored while focus is in the composer or another text-editing control.
Resizing does not spontaneously reopen a closed sidebar. An open dock becoming a drawer stays open only when tools own
the active focus, drag, or resize context; otherwise it closes to avoid covering the Playroom unexpectedly.

Closing keeps the sidebar contents visible until its slide-out motion ends; reduced motion removes the slide and
reopening cancels the pending cleanup. A closed sidebar is inert, open Playroom Settings or panel-settings popups close
with it, and focus that was inside it returns to the visible sidebar toggle. Sidebar, splitter and reorder-grip hints
use the shared tooltip after a `700ms` hover delay; keyboard focus shows the tooltip immediately, a mouse click does
not leave a focus tooltip behind, and `Escape` still closes a narrow drawer while a tooltip is open.

An open dock reserves horizontal space. A constrained layout presents an opaque tools drawer over the Playroom without
shrinking the stage or conversation.

### Narrow drawer behavior

The narrow drawer:

- shows the tools menu or one active tool, using the constrained-width baseline in the geometry table;
- remains opaque so stage/transcript content does not bleed through;
- leaves a visible outside area covered by a scrim;
- intercepts outside pointer input so activation does not pass through to underlying Playroom controls;
- closes when the scrim is activated;
- closes on `Escape` and returns keyboard focus to the tools toggle;
- remains below critical/global chrome in z-order.

### Tool panels and lifecycle

Tools open from the Playroom-owned menu. The dock can contain pinned panels and one temporary panel. Opening another
temporary tool replaces the previous temporary panel in its visual position. Pinning retains a panel when other tools
are selected; unpinning makes it the temporary panel. Pin state and visual order are independent.

Each tool has at most one panel instance. No tool is selected automatically merely because the menu exists, and closing
all panels leaves the menu available. Selecting an open tool can close its panel; double-clicking its menu entry toggles
pinning. The menu's tools are flat, with a fill on hover; an open tool keeps the selected fill. The header provides the
title, Panel settings, pin control, and reordering grip. Panel settings offers width presets and Move left/right;
pointer/touch dragging provides another way to reorder panels.

A tool mounts when first visited and retains its body state and scroll position until the Playroom unmounts. Closing,
replacing, hiding, reordering, or moving it between dock and drawer does not reset that retained body. This does not
define reload persistence or alter canonical runtime/tool data.

The menu may expose platform and custom tools. Display names identify tools; icons may accompany them. A tool cannot
replace or restyle the shared menu/header controls. Global theme APIs remain separate from tool-body ownership.

### Standard tool controls

The Standard Playroom's built-in structured tool vocabulary deliberately avoids drag-based sliders/range controls. Use the
simplest fitting control from:

- momentary button;
- on/off switch/toggle;
- dropdown/select for one mutually exclusive choice;
- text input;
- numeric input;
- static text/content.

A future stepper may be added for small fixed-step ranges when it is clearer than a select or numeric field. Multiple
independent booleans can use multiple switches. Fully custom tool HTML/CSS/TypeScript may use any otherwise permitted
control, including sliders; the restriction applies only to the Standard structured control set.

The exact developer-facing declaration that combines a tool title, ordered static content, and these typed controls
into a Playroom-generated Standard tool remains open. This specification fixes the presentation vocabulary and shared
tool ownership only; it does not invent author syntax, value binding, submission, or persistence semantics. That contract
is tracked in [OPEN-DECISIONS.md](../../OPEN-DECISIONS.md).

### Tool body isolation and scrolling

The active tool body occupies the remaining panel height and owns vertical overflow. Its title is not repeated as a body
heading merely because it already appears in the shared header. A fully custom tool body is confined to its assigned
surface; Shadow DOM remains the preferred isolation candidate when custom CSS/DOM is allowed. Custom-body isolation
is not yet implemented in the Playroom.

Open docked panels share one horizontal scroll surface when they exceed the dock allocation; each body keeps its own
vertical scrolling. Native pointer/trackpad/touch and keyboard scrolling remain available. Proximity snapping helps
settle panel boundaries without creating a second carousel state model. Snapping is suspended while reordering or
resizing. In the constrained drawer, the menu and active-tool views replace multi-panel horizontal browsing.

A gesture that becomes a pan/scroll must not also activate a child control. Panel movement has a keyboard/non-drag
alternative through Panel settings.

Compact explanatory copy for Visual Lab-style options may be plain visible text or a disclosure. A disclosure reveals
its text on pointer hover and keyboard focus, toggles it on tap/click, keeps a visible information button as the touch
and keyboard affordance, latches at most one disclosure open, and closes it on outside activation or `Escape`. Neither
pattern is required for the POC or for custom tools.

### Wide sizing direction

The dock protects useful primary content before allocating additional panel space. The menu width and minimum complete
dock composition determine whether the tools framework uses a dock or drawer. Extra open panels scroll inside the dock;
individual panels are capped by available allocation while retaining their chosen width preset. Conversation bounds and
the stage-shape goal remain provisional visual inputs, not additional device modes.

`Visual Lab` and `Layout Debug` are development-preview tools, not Standard Playroom product tools. The Debug panel is
the Standard Playroom's platform Debugger tool ([DEBUGGER.md](../../DEBUGGER.md#playroom-debug)); it appears first in
the tools menu while Playroom Settings' Debug menu is on, and turning that menu off removes it from every panel state.
Its time controls, Steps, and in the debug room [Random draws](../../DEBUGGER.md#random-draws) stand above its tabs
(shadcn-vue Tabs): Now, Variables, Log, and Storage, with its saved-value editor in a Dialog, when the host persists script storage. The tabs wrap to a second row in the narrowest panel, each still a
44 px target; Now, Variables, and Storage wrap long paths, keys, names, and values so they fit the Small dock and the
narrow drawer, also at the deepest indentation, where tags and text actions wrap instead of keeping one line. Variables
rows open with full-height (44 px) toggles that name what they open; a long value shows three lines until **Show all**.
Where the value trace runs, each script message, bubble or prose, has a 44 px **Explain values** icon button at its end, beside a
bubble and below prose text, outside the message's own links; it opens the Debug panel, also in the narrow drawer, on
the Variables tab and moves focus to the selected message there. Turning Debug off removes the buttons without
re-creating the transcript's rows.
