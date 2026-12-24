# Debugger

The Debugger owns runtime inspection and diagnostic execution independently of editor or Playroom presentation. The code
editor may embed it, and the Standard Playroom may expose it as a platform tool. It is hidden by default in ordinary play
but may be deliberately enabled by players or developers; package content cannot disable platform debugging solely to
preserve surprises. The Playroom, its development preview included, plays generated code
([ADR 0028](decisions/0028-generated-javascript-execution.md) point 10). [Playroom Debug](#playroom-debug) says what it
offers of Debug today; what follows of a tool it lacks describes that tool's design, which it keeps when it runs on
generated code (#3027).

## Inspection

The Debugger should expose the current source file and execution position, variables and values, foreground/background
actions, visible and hidden timers, current media/audio/video state, and provenance that explains selected media or
branches. Exact UI and source mapping remain presentation/tooling work. Value provenance comes from the runtime's opt-in
[debug trace](runtime/DEBUGGING.md#debug-trace), which owns its recording, identity, history bounds, and restore
behavior.

### Source debug sidecar

Compilation creates the sidecar so playback can show source without loading the parser or compiler. Its JSON is
`{format, version, planSha256, files}`; `planSha256` is the SHA-256 of the plan's serialized JSON. Files follow plan
order, each `{path, source, tokens, enclosing}`. `tokens` packs `[class, start, end]` triples: an index into
`LANGUAGE_TOKEN_CLASSES` and source offsets, for tokens and comments. `enclosing` holds `functions` and `blocks`, each
packed as `[startLine, startColumn, endLine, endColumn]` quadruples in the parser's zero-based coordinates. The loader
validates the layout, file list and plan digest before accepting it.

## Execution modes

- **Read-only inspection** observes the canonical session without changing execution.
- **Active debug** runs a disposable fork of a selected session/checkpoint. It may Run, Step, Pause, change variables,
  control deterministic RNG outcomes, exercise branches, and use manual checkpoint/restore. Debug mutations never merge
  back into the canonical session.
- **Storage edits and adopted rewinds** of a local Playroom session are the exception: an edit through
  `applyExternalStorageEdit` ([`runtime/VALUES-AND-STORAGE.md`](runtime/VALUES-AND-STORAGE.md#script-storage)), or new
  input to a state Debug's [rewind](#rewind) restored, turns the active session into a diagnostic fork in place, without
  a separate fork object. The Playroom marks the session edited or rewound while debugging, in its own session data
  rather than the checkpoint, keeps the mark with its debug export and restore, and never treats it as normal play.
- **Step and Run** of a session of generated code act on the shown session, not on a fork: a statement stop holds its
  execution, an observation there is recorded without advancing scene time or running the script, and Run lets it go
  on. A stop holds the script, not the host: the media samples an observation there brings are recorded when it
  arrives, and a media report there is applied when it is accepted, before the next statement runs, which the release
  form, without the stop, may run first. This is the runtime and Playroom coordinator's choice under the owner's
  delegation of the Debug room's steps (#3027), reported to the owner and open to being overturned in the redesign.
- **Step to event** (#3027 step 4, being built) runs a command until its first event: after it, the session stops at
  the next place of the generated code's list that the run reaches (#4382): a boundary where a timer's or a media's
  block may start, a `wait`, a blocking `timer` or a `say` of a positive constant duration, a button with a written
  timeout, a function's or a file's entry and a caller's completed call after a call, a computed file transfer or a
  return whose own expression can commit an event, and the destination of a file `goto`, a label `goto` or a file's
  `end` (#4387). The places without a stop of their own, where the command runs on
  to the next place a session can be saved, with every event in between:
  - an instant `say`'s handle, a prepared speaker's warning, a file store, a lock, the startup declarations, and an
    instruction with no boundary after it, such as `timer async 100 s` without a block: no saveable place of their own
    yet;
  - an `if`'s or `else if`'s test and a loop's head: a block they make due starts at a place a session can be saved
    at (#3718), which holds no stop yet;
  - an ask without a time limit and a capture: only the host settles them, so the session already stops there;
  - a smart or computed duration might open a wait, and a zero duration opens none; a form has no stop of its own
    even with a timeout, and a range falls outside the positive-constant rule;
  - a `playAudio` or `playVideo` wait: it can end in the catch-up on playback the host reported before the command;
  - a `remove`, or any method but a handle's `pause`, `resume` and `stop`, in a call's argument or a returned value:
    the method itself gives no stop, while another part of the same call that can commit an event, such as a `load`,
    still gives its entry or completed call one.
- **Step to event on the chain** (`GeneratedRuntimeSession.stepToEvent`, #4388) ends the command at an event hold, the
  next statement's stop, a wait, an await its last settlement settled, or the
  session's end, and leaves Step armed. A hold saves, restores and forks. Step, Step to event and Run release a hold,
  a block due there starting first; turning Debug off (`setDebugMode`) alone leaves it, so Debug off releases a hold
  only where its host follows the mode change with Run. An observation there is recorded without advancing scene time
  or running the script, and a stored-value edit or a media report applies without releasing it. At a statement stop,
  a media report whose acceptance would let a block start is answered `executionPending` and changes nothing (#4396);
  the page's media device keeps it and offers it again once the session changed. One press brings more than one batch
  of events where a block's last statement commits an event with no stop before the block returns: that
  event comes with its return's (`TSW018`), which no saveable place inside the block separates, and with the next
  catch-up's, which only a save behind its observed time could separate. When a file `goto`, a label `goto` or an
  `end` stops a timer or removes a permanent button as part of its cleanup, Step to event holds at the installed
  destination after the transfer's complete cleanup, before a block due there runs (#4476); a quiet cleanup adds no
  stop. A hold after a file call shows the call's line.
- **Step to event through the engine's host** (`debugStepToEvent`, #4407; the page does not offer it yet) runs the
  chain's command and then the session's run under the Step it leaves armed. So a press ends at an event hold, a
  statement stop, a wait, the end or a fault, never running with nothing held. Where the command ends at an await its
  last settlement settled, or waiting with a block queued, the press goes on, with every event in between, to the next
  statement stop, a wait the run opens, the end or a fault: the rest of the await's statement and, through a return, of
  its callers' statements; a transfer's cleanup; a block's return; and the catch-up's settlements. That is a third way
  one press brings more than one batch of events. A session held at an event hold publishes the line the
  hold shows (after a file call, the call's), Now's instruction where the held frame resumes, and whether a block due
  there runs first; also when it was kept, restored or imported.

## Playroom Debug

**Offered today.** The default build's package address offers Debug; the development preview offers none
(`debug: false`), and a hosted Playroom offers it only where its parent's launch does (the welcome's `debug`,
[the parent's port](DATA-AND-API.md#the-parents-port)). Where Debug is offered, Playroom Settings' **Debug menu** switch adds the Debug panel to the tools
menu; it is not stored, so every load starts with it off in the normal room and on in the debug room. Only a script with
storage on such a page has a [debug room](#debug-room): `room=debug` opens it, and turning the menu on in the normal
room goes on in it; otherwise both stay in the normal room. On generated code, which every page plays, Debug inspects
and steps. The **Log** runs while the menu is on; the time controls, countdowns, **Now**, **Variables** with the
live variables only (**Live variables**, open), and **Storage**, where the host persists script storage, run while the
panel's own **Debug** switch is on too, and so does a script error's **Open in Debug**, which opens Now on the failed
session. [Rewind](#rewind) runs without adoption where the page records on disk. The debug export is absent, as the
engine's host refuses its requests (`player/engine-bridge/ops/`), and so are the value trace with Explain values,
Recent chat and Selected message, and Next event, whose requests the host answers but which the panel does not offer
yet. In the
debug room, [Random draws](#random-draws) offers Choose outcomes, the picker, Next time, the sites' list and Earlier
outcomes as designed. The Playroom admits a save paused at a draw, which Continue
goes on from naturally; one paused in Step or Step to event, or at an author's draw, where the Tease has no debug form
now or its load fails, is refused as "Debug isn't available for this Tease right now", and its import as "This session needs Debug, which isn't available right now." ([refusals](DATA-AND-API.md#refusals-of-an-import-or-a-kept-session)). **Steps**, below the time controls, offers **Step** and **Run**
([execution modes](#execution-modes)) once the server gives the script's debug form, else says why it cannot: Step on
the prepared Start makes it stop before its first statement, and on a session stops it at the next statement it reaches;
Run lets it go on. At a stop one line names the statement, condition, loop or next round and its place, Now's Next is
that statement, the panel opens on Now if it was closed (an open panel keeps its tab), and the scene clock, the media,
the time controls and the permanent buttons are held until Step or Run; at a random draw's stop, until its outcome,
while Step and Run wait for it. Turning the Debug features off
takes effect after the work already queued for the session, which may still run with Debug on; while a random draw
waits, once its outcome is in ([Random draws](#random-draws)). From then on nothing runs
with `debugMode` on until Debug is turned on again, and a session the Playroom still runs is not left at a stop or with
a Step armed. A session a new preparation replaces goes on until the replacement starts (#4325). A step of
#3027 that brings a tool updates this paragraph; the rest of this guide describes each tool, and its description of an
absent one is that tool's design.

The owner has not reviewed this design, except the dialog for choosing a random value by hand, and rejected three parts
of it on 2026-11-18. Debug is redesigned with the owner after the Playroom's design, one design track at a time (owner,
2026-12-04); until then these parts stay as built, nothing is added to them
and nothing is modelled on them:

- the countdown line ("Debug · Continues in 4 s") appears and disappears, so the whole conversation jumps up and down,
  which is worst when stepping quickly;
- the **Debug fork** bar above the composer is impractical;
- the crosses beside chat messages (**Back to here**) look like delete buttons but rewind to that message, and
  everything jumps.

The line and the bar also sit between the conversation and the composer, where nothing belongs.

The redesign (#2063) starts with a clickable concept that the owner tries; the final version is built once, after his
feedback. Until then what was under way is finished, with rewind and the 500 MB limit, but today's screen gets no more
heavy production features, and what is added is kept neat, so that the redesign has the least work (owner, 2026-12-07
and 2026-12-08, 87372 and 84717 on #2063).

The Standard Playroom's Debug panel is the first Debugger slice. Its own **Debug** switch, on whenever the menu is
turned on, pauses the Debug features without leaving the panel. The Debug log lives while the menu is on; the other
features run only while both are on, and turning either off stops auto-skip, ends a jump at its next yield, and, where
they run, drops the value trace and its history. The time controls, and in the debug room [Random draws](#random-draws)
where they run, stand above the tabs **Now** (first), **Variables**, **Log**, and **Storage**, which appears when the
host persists script storage. Where a page offers the debug export, **Download debug export…** in the panel opens its
[dialog](#debug-export) from any tab, also with Debug off. Where it runs, [Rewind](#rewind) runs while both switches are
on.

- **Time controls** (Skip event, +10 s, +1 min, Auto-skip) advance the canonical session's own scene time through
  ordinary observations ([`runtime/TIME-AND-MEDIA.md`](runtime/TIME-AND-MEDIA.md#timers-and-scene-time)). They are
  read-only inspection with accelerated time, not an active-debug fork, and change no script semantics.
  A jump advances by its whole amount across saves, deletes, photos, and draws, real host time counting toward it, and
  keeps what the script shows in the order it has without the jump; it ends early at the creator's own input and at a
  link the Playroom opens by itself (#6600). A jump through the script's exit is #6589.
- **Countdowns** show the deadline of the current foreground wait from canonical state: an authored `wait` (a blocking
  `timer` stays a timer), a presented `showButton` with a timeout, or a message's reading time. An action suspended behind a running timer, media, or permanent-button block does not count; that
  block's own foreground work does. Seconds round up against the Playroom's display estimate of scene time. An elapsed
  deadline whose action has not settled reads **Wait elapsed · waiting for script**; the line ends when its action
  settles or loses the foreground, and does not show before Start or Continue or after the session ends.
- **Now** shows where the session is, derived on demand from canonical state and the Stage's own load reports. Paths
  are package paths relative to the entry script's folder, with every subfolder, and lines are one-based:
  - **Next** is the execution cursor, or after a script error the error and its statement, where the stop dialog's
    **Open in Debug** shows it; **Waiting at** is the statement whose foreground action the script waits for,
    named by kind (wait, timer, button, pacing, and so on). A collapsed **Call chain** lists the active functions,
    called files, and timer, media cue, or permanent-button blocks, innermost first, each with its call site or the
    position it interrupted.
  - The **Stage image** shows its authored path and state: Hidden, Unresolved path (the host has no file for it), Loading,
    Displayed, Load failed (the browser cannot load or decode it), or Covered by camera or video. Only the Stage's
    reports for the image element and source it shows now count. A captured or chosen image has no path. Where the value
    trace runs, **Set by** names the statement that set the image; when the trace has no record of it, the line says
    why, as for a message: the image was set before the current recording
    began, or its record was dropped.
  - **Audio and video** list every active instance with its authored path, Loading, Playing, or Paused, its reported
    playhead, and the statement that started it.
  - A collapsed **Timers** list shows every timer, hidden ones included: blocking or async, display, running, paused, or
    suspended behind a block, remaining time, and the statement that started it.
- **Variables** explains values from the session's [value trace](runtime/DEBUGGING.md#debug-trace); without one, the
  host's view of a session of generated code gives its live variables only, under **Live variables**. The rest of this
  item is the trace's design.
  The trace runs while Debug is on, also with the panel closed; Start and Continue begin its history, and Debug turned on mid-session records
  from then on. On generated code it records in the plan's debug form only, and one session at a time: a Start or a
  command of another session takes it when the runtime anchors it, and the session it left is viewed with its live variables, never with another
  session's rows. A session whose Tease has no debug form (a development scenario, a written bundle, a failed load)
  plays untraced and is viewed so too, and a session started before the trace records once its form is loaded
  (`loadDebugForm`), which the page asks for before the first operation it wants recorded. **Explain values**, a button beside each script message in the chat while Debug runs, opens the tab on
  that message as **Selected message**, which stays above the recent chat until another is chosen or **Back to recent
  chat**; the message is found by its event, never by its text, and one shown before the current recording began, or
  whose record was dropped, says so. A message whose text changed in place is explained by its latest change, the
  `.text` write with its causes, also when it changes while selected, and a removed message by its `remove()`, a
  **Removed message** row with the text it had. **Recent chat** lists the messages whose `say` or latest change the
  trace recorded most recently, 20 at a time, newest message first, each once by the text it shows now or its removal;
  the newest is open until the player opens or closes one. A variable that holds a message handle shows the message's
  current text beside its identity, as `<message 4 "Ready">`, or `<message 4 removed "Ready">` once removed. An open
  message shows each value it displays (a placeholder that shows one value gives way to it, and a variable, argument, or parameter that only passes the message on opens too), and each row
  opens to its own causes, one level at a time, by click, keyboard, or tap. A row names what happened, with
  its value then, its statement, and, for an earlier version of a variable, its value now; a record that appears again
  in the same tree links to its first row. Unknown origins say why (supplied by the host, Not recorded before Debug,
  Restored value, or no longer retained), a dropped cause reads **Expired**, and causes beyond the trace's limit are
  counted. The tab keeps its opened rows, filter, and pages while another tab shows, and computes nothing meanwhile. The collapsed **Background / all live variables** section filters by name and groups live variables by
  globals, file, function or block call, and variables kept for blocks, 20 at a time, each opening to its origin. A
  value set, or a message shown, inside an `if`, `switch`, `while`, or similar branch lists the **Branch condition**
  that took that branch after its other causes, with the condition's value and statement; it opens to the condition's
  own causes.
- **Storage** lists what the script saved in this browser: every key in UTF-16 order, its value's type, and the
  value in the notation Variables shows, which keys and dict keys use too, and, once expanded, a list, set, object, or
  dict's members, 20 at a time, as one flat outline. Text stays text: when it has the exact shape of a photo
  reference, a thumbnail beside it shows the photo this browser saved under it, read only once it is in view, or says
  No saved photo. Each such reference also appears once under Photo references with the keys whose values contain it.
  The tab reads the saved values freshly when it opens, after this Playroom saved, cleared, or imported them, and on
  Refresh; opening and Refresh first keep a running session, so that they show the values it holds, or those stored
  before where the browser refuses:
  - **Edit**, **Delete**, and **Add a value** open an editor with the value's type (Text, Number, Integer, Yes/no, or
    Advanced: the stored JSON form), checked before it is stored. An Advanced value whose stored form would be longer
    than a text can be opens with an empty field and says so; it can still be replaced or deleted. A draft that long
    keeps its type when Advanced is chosen and says so too. A value changed meanwhile is reported, not overwritten: in a
    running session as `==` compares it, without one by its stored text. A running session takes the edit through
    `applyExternalStorageEdit`, so its next `load` reads it like any saved value, which ignores a value of another type
    than the load's (V30 §25), while values it already loaded stay; a keep of the session then stores it with the
    session's place
    ([script storage](DATA-AND-API.md#script-storage-in-the-browser)), and only then does the editor say it was saved.
    Refused by the browser, the session uses the edit and the editor says that it could not be saved. **Save** or
    **Delete** is disabled meanwhile, with no text for that passing step. Without a running session, the edit is stored
    at once, for the next Start, and when that fails nothing changes. It is refused, with what to do, while an
    unfinished session is kept, also one that Start is offered beside (its build changed, or its Debug form is not
    there now), and while the end of the one shown could not be saved, since that session's own values would come back
    over it. The editor says which before the change is made, and the tab says only that it was saved or deleted.
    Editing waits while the session waits for Continue, which the tab names ("Continue the debug session to edit saved
    values."), and, without a text, while a start, a camera request, or an import or clear passes.
  - The first applied edit marks the session **Edited while debugging** (with the scene time of the first edit and
    the number of edits) in the Playroom's own session data, which a debug export carries.

### Debug room

The Debug room is the Playroom plus extra debug options, on the same code. Where both do the same thing, they have the
same buttons, words and messages; a difference needs a good reason (owner, 2026-12-07 and 2026-12-11, 97671 on #6097).
The start page's own names below are older than that (#6338). The data is kept apart: each script with storage has a
normal room, its own saved data and the session the Playroom keeps for it
([Session start](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)), and a debug room
with a session, saved values, and photos of its own, kept in the IndexedDB database `teasescript-debug-rooms`
(`player/persistence/kept-sessions.ts`). A plain URL opens the normal room; `room=debug`, on a page that offers Debug,
opens the debug room, made from a copy of the script's own saved values and photos as they are now when there is none
yet. A hosted Playroom's parent keeps both rooms instead, beside each other in its own database under the Tease's one
epoch ([the parent's port](DATA-AND-API.md#the-parents-port), #6097), and offers each from the hallway:

- **The hallway's Debug room group**, beside the Playroom's where the host offers Debug, offers what the Playroom's
  does, by the same rule and with the same names (owner, 97671 on #6097): **Continue** with **Restart session**, or
  **Start**, under "Your session can't continue" where a kept session cannot. Its **Saved data** holds **Clear** wherever
  the debug room keeps a session, saved values or photos. Clear asks "Clear the Debug room?" and "Your session and saved
  data will be deleted, and you'll start from zero. This can't be undone." (a proposal, 97821 on #6097), then deletes
  the debug session, its saved data and its photos at once, Continue offered or not, and the hallway shows Start; it
  marks no recording for deletion, as the hallway cannot tell the debug room's from one the Playroom still uses.
  Settings' **Clear** in the room asks and does the same, and marks the script's recordings. A
  Clear pressed on a debug room that changed since the hallway read it deletes nothing, and the hallway reads again. The
  first Start of a debug room never made opens on a copy of the script's own saved data and photos; one cleared starts
  from zero. Exit returns to the hallway with the focus on the group of the room left.
- **Debug on in a hosted Playroom** whose session runs or waits asks the warning below on the parent page where the
  debug room keeps a session; then the Playroom leaves as Back does, and the debug room continues from a copy of what
  the Playroom last kept, without the hallway between: the moments since that keep are not carried. Where the Playroom
  keeps no session that continues, that cut or the debug room's moved, or another tab took the Tease, nothing is copied
  and the hallway shows (95473 on #6097).
  Without such a session Debug on only shows the Debug menu there. Accepted and not yet built, in place of the above
  (owner, 2026-12-11, 97699 on #6268): a session that reached `exit` can be copied too, and is kept and cleaned up by
  the same rules as other sessions; a copy or save that fails shows an error with **Cancel** and **Try again**, never
  silently the old debug session; and where there is nothing to copy, the Overwrite question is not asked.

In an unhosted Playroom:

- **Debug on in the normal room** goes on in the debug room at once. A normal session that runs or waits goes on there
  as a copy, with a copy of the script's own saved data and photos as they are now; the normal session stays where it
  is and keeps counting, and its saves until then stay the script's own. When that copy would overwrite a debug
  session, a warning asks first: "Overwrite the debug session?", "A copy of your normal session replaces the debug
  session and what it saved. Your normal session stays as it is.", with **Cancel** and **Overwrite**. Without a
  running normal session, Debug on opens the debug room's start page. The address then gets `room=debug`, so a reload
  stays in the debug room. **Debug off** in the debug room only makes the script read `debugMode` as `false`.
- **Its start page** names its session: **Continue debug session** or **Start debug session**, which a Playroom update
  that changed the session's format explains as the normal room's does
  ([`playroom-ui/START-RESUME-AND-END-A-SESSION.md`](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)). Once the debug room
  has something to delete, a session or saved values, it also offers **Reload session**, a new debug session from the
  debug room's saved data as they are, and **Reset session**, one with its saved data and photos deleted, under "Reload
  replaces the debug session and keeps what it saved. Reset deletes both." Reload's new session replaces the old one at
  its first stored keep. Every new session there, also one that Reload or
  Reset starts, begins from a seed of its own ([host values](runtime/HOST-INTEGRATION.md#host-values-and-capabilities));
  seeing a draw again is the work of [Random draws](#random-draws) and of [Rewind](#rewind), which a session of
  generated code does not offer today ([Offered today](#playroom-debug)).
- **The title bar** marks the debug room with an outlined bug before the title in its pill, filled red inside while
  Debug runs, which the bar's tooltip names "Debug session · Debug on" or "Debug session · Debug off"; the normal room
  has no mark.
- The Debug panel's Storage tab, an export of saved data, and an import treat the rooms apart: the tab shows the debug
  room's values, an export takes the script's own, and an import in the debug room replaces the script's own without
  ending the debug session. A session is exported and imported only in the normal room.

### Random draws

This section is the design of random draws; on generated code all of it runs except what it says of Rewind, which
generated code does not offer ([what runs today](#playroom-debug)).

In the debug room, the Debug panel's **Random draws** section, above the tabs, lets a developer choose the outcomes of
the script's [random draws](runtime/DEBUGGING.md#controlled-randomness) while the Debug features run
(`player/vue/src/debug/random/useDebugRandom.ts`). Normal play never pauses at a draw.

- **Choose outcomes**, off on every load, pauses the session at every random draw and asks for its outcome, unless that
  draw's site is set to go on by itself; its explanation, which opens from the switch's row, reads "The script pauses at
  every random draw so you can choose its outcome, unless that draw's Next time is set to Random or Prefer untried."
  While a draw waits, the
  session's clock stands, media keep their position without playing, load reports and auto-skip wait, and a time skip
  waits for the outcome; time spent at a draw is no scene time. The switch, Debug, and the Debug menu wait for the
  outcome too (**Not modal**, below); a draw that reaches the session once one of them is off, as a reply on its way
  then brings it, goes on with its natural outcome. **Continue** of a kept session that stood at a draw goes on from it with its
  natural outcome, and with Choose outcomes on, as after a lost Worker, the draws after it ask. Debug turned on or off,
  or a Continue's date and time, that reach a session while a draw waits take effect once its outcome is in, after the
  script that outcome runs (#4678). A draw that a deadline brings while the page hides and shows can wait without its
  picker; turning Choose outcomes off lets it go on (#4690). A reload while a draw waits continues from the session's last kept point: the
  Playroom keeps a session at the moments [Session start](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)
  names, so the waiting draw is kept where it was pending at the last of them. A state [Rewind](#rewind) restores at a
  draw shows no picker while it is inspected; once input adopts it, the picker asks, or without Choose outcomes it goes
  on naturally.
- **The picker**, "Random draw", shows the draw's code first, then the outcomes, the earlier outcomes, Next time, and
  its actions at the bottom right, all in one scrolling window; the code itself never scrolls. It names the draw's
  file in the code's header row, or under the title where it shows no code: the file's name first, and where the name
  and its folders, from the package's name (or the script's title when the host names no package), do not fit on one
  line, the name with a chevron is a button. A press, Enter or Space unfolds that same row downward over the code,
  the name continuing on the next line and the folders after it, stopping between two code lines above the draw's
  line where there is room; another press, a press outside or Escape folds it. The dialog is described by that path.
  It opens once what the draw's site took before is in, so that its counts and earlier outcomes move nothing.
  It answers the draw with one click:
  - a button for each outcome of a `chance`, of a whole-number range of at most 17 values, of a pick from a list or
    set, and of a weighted pick whose weight is above 0, each with a muted `×N` when the site took it before;
  - an **Outcome** field for any other number, with its range ("From 0 through 1.", "Any finite number. Suggested: 15
    to 45." for a normal draw's ±3 spreads), and **Use this value**; a value the draw does not take shows the engine's
    reason instead of the range and cannot be used;
  - for a shuffle, the items in their order before it, to drag or move with **Move up** and **Move down**, and **Use
    this order**;
  - **Least tried**, the outcome Prefer untried would take, and **Random**, the natural outcome, which has the focus.
- **Next time**, Ask, Random, or Prefer untried, is set per draw site. **Random** goes on with the natural outcome
  without asking. **Prefer untried** takes the outcome the site took least often while Debug chose its outcomes: of all
  its outcomes when the draw has few, the natural one first on a tie, and otherwise of
  [representative alternatives](runtime/DEBUGGING.md#controlled-randomness) only, as a natural continuous value hardly
  ever repeats. The section lists the sites set to Random or Prefer untried, `path:line:column · Prefer untried`, each
  with **Reset** to Ask.
- **Earlier outcomes**, below the outcomes, lists the outcomes the site took while Debug chose them, oldest first and
  numbered from the site's first draw, opening at the newest at the bottom; it keeps the last 1,000 per site,
  diagnostic tuning rather than a script limit, while the `×N` counts count all.
- **Code** shows the draw's whole file, coloured by the compiler's token classes with the theme's `syntax-*` roles: 7
  lines by default, with the draw's line highlighted in the middle and the draw itself underlined, long lines wrapped,
  on the dialog's own surfaces whatever a Stage photo does to the page; a file of fewer lines keeps the room of 7, so a
  draw in a shorter file does not move the dialog, though lines that wrap take more. Each block has a header row inside
  its frame, with the file, or **Earlier outcomes**, at its left and **Copy visible lines**, **Wrap long lines**, and
  **Expand** at its right, and its code starts below the row, so no button covers a line. A corner grip, also by arrow
  keys, resizes a block by whole lines, keeping the draw's line in the middle, up to its lines or the room it keeps,
  whichever is more, and at most 40.
  Expand shows the block large over the dimmed page, at most 80% of the view's height, titled as its row is: the
  draw's code by its file, unfolding as in the picker where it does not fit, and the earlier outcomes by **Earlier
  outcomes**; its X, Escape, or a click beside it closes it.
  The engine's Worker answers for this code, not the page, from the [source debug sidecar](#source-debug-sidecar) the
  server sends with the plan's debug form; where that sidecar is missing or not the plan's, the picker shows no code.
  At a file's first draw the picker opens once the Worker has said whether the file has its source, so its choices
  stand where they stay, with the code's room kept or none.
- **Not modal**: while the picker asks, the page stays visible, and only an explicit allowlist takes input
  (`player/vue/src/debug/random/useRandomDrawGuard.ts`): the picker and its large view, the dialog of a request the
  engine does not answer (Stop this Tease and Keep waiting), the title bar's theme, fullscreen, and notification
  controls without a notice's action, with a tap on the bar's own space that reveals a bar that hides itself, the narrow
  tools drawer's scrim, whose press closes the drawer and frees the title bar beneath it (#7384), panel resizing, and
  the Debug panel's tabs with Now, Variables, and Log. These take pointer and touch; the keyboard's Tab stays inside the
  picker (#7405). The tools menu, the
  sidebar's `Ctrl/Meta+B`, Settings, the panel's switches and buttons, the Storage tab's controls, and the chat wait for
  the outcome.
- The switch, the Next time settings, and the sites' outcomes last as long as the Debug features run, and nothing
  stores them. A chosen outcome is a host input that the [debug export](#debug-export)'s replay data records.
- **The engine's host** (`player/engine-bridge/ops/random.ts`, `player/debug/random-decisions.ts`) holds the switch,
  the settings and each site's outcomes for the Playroom that sent them, and gives a session of generated code that
  control with `mayPause` ([controlled randomness](runtime/DEBUGGING.md#controlled-randomness)): it pauses at a ranged
  timer's next round reached in catch-up and at an author's draw, at the statement stop right before its instruction or,
  where no mark stands there, at its unit row, which is no stop (`statementStop()` is `null`). Such a draw pauses only
  in the debug form, so a session under the control runs it: a Start with Choose outcomes on starts in it, and a release
  session under the control forks into it at its first operation once the plan's debug form is loaded, as Step forks it,
  whether the control reached it mid-session, at Continue, after an import or again after a reconnect. Before that load,
  or where the Tease has no debug form or its load fails, the session runs the release form: a round in catch-up still
  pauses, and its first author's draw on Ask ends it by the named fault (`RandomSuspendUnsupported`). The page meets no
  such interval: it gives a session the control only once the host answered that the session's plan's debug form is
  loaded (`loadDebugForm`). The section is offered only then, a Start with Choose outcomes on awaits that answer, and a
  Continue asks for the restored plan's form and awaits it before it adopts the control; where the form cannot be had,
  no session gets the control and the section is not offered. The control selects every site, so with Choose outcomes on
  every drawing instruction pays an author's draw's unit and copy ([controlled
  randomness](runtime/DEBUGGING.md#controlled-randomness), "An author's draw"), and a round in catch-up costs 2.1 µs
  more than with Choose outcomes off (2026-11-28, queue job `1128054156b897`); off, and in normal play, nothing
  measurable (#3027).

### Recording

The Playroom records every session from its Start or Continue, with Debug on or off (owner, #3040 comment 68089), for
Debug's rewind and for recovery after a crash (Debug's view of the stopped session: the session itself recovers from
its ordinary save, not from a recording, [ADR 0027](decisions/0027-generated-javascript-runtime-choices.md#1-a-failed-session) decision 1). Apart from a Continue's two
reads of its keep's recording, its row at the cut and then its rows through the cut (Continue, below), only recovery
after a lost engine Worker reads a recording, in a Worker of its own (Recovery, below; this recovers Debug's view, and
only where the stop dialog stands: a session the Playroom restarts by itself shows it once its restart fails). A Continue goes on in its
keep's recording where it can.

Its storage is temporary: where a recording is kept and what it does when the browser refuses a write wait for the
Playroom's storage design (#5456; owner, #3040 comment 69977). The tests of that storage describe this temporary state
and bind nothing there.

- **What:** the page's journal of the engine Worker's wire (`player/persistence/debug-recording/`, through `WireJournal`
  in `player/engine-bridge/client.ts`). Each request as it is admitted to the wire, with its connection's identity, its
  request ID, its encoded message and whether it was posted (one that was not keeps no message); and each reply that
  settles one, decoded, with only whether it published a view and that view's events cursor (`from`), in the recording
  its request went to. A recorded request's reply carries the host's evidence (`BridgeEvidence`): the connection's
  serials at its dispatch and settlement (a halt's at receipt and acknowledgement), each debug form load its op made
  with its outcome, and where a catch-up's step returned. Each row is kept as read back from its JSON; one JSON does
  not carry exactly (NaN, -0, `undefined`, a `Map`, a typed array, a `Date`) is kept so and marked `inexact`, and no
  replay uses it: a span that needs it is refused. Each row takes the next ordinal at once, and play never waits for
  its write. One writer writes them in order, one transaction at a time, those that arrive meanwhile together; a
  transaction the browser refuses, in any way, rolls back whole and stops the recording (design round 7, #3040
  comments 68451 and 68453).
- **What holds:** the rows that survive are a dense prefix of those admitted; the rows the page has confirmed, its
  frontier, never pass what is durable; a stop is final; and at most one written transaction is unconfirmed. A tab
  that dies may lose the rows it had not confirmed, or keep that one transaction; a reader that opens the recording
  later verifies what survived. The page attempts to delete a recording stopped for quota (below); one whose deletion
  fails keeps its committed prefix until a later sweep. Not
  claimed: a transaction whose end the browser never reports, which no supported browser is shown to do; the frontier
  then stays, that transaction may still commit, and the recording takes rows until its budget. The browser, or a
  player clearing site data, can delete a recording, confirmed rows included.
- **Witnesses:** each engine publication (an introduction or a view the host published) has a witness row when the
  Playroom first shows it, at its ownership check or at a stop, in the recording its reply went to: its lineage, the
  reply's connection, request ID and row, its revision, the lineage's events it accounts for, the journal's rolling
  SHA-256 of every row before it, and SHA-256 of what the player sees of it (`publication-witness.ts`: the state, facts,
  call view, marks and incident, without connection-local IDs). A session derived from it, a call view merged into it
  (Debug's Now tab) or a stop's diagnostic, shows the same publication and adds none. An introduction is witnessed for a
  session that runs (a Start's, a Continue's, or one Debug's rewind reinstates), not for a state shown for inspection. A
  lineage's events are recorded once, in an events row before the witness that first accounts for them. A lineage's
  first and terminal witness keep that publication whole, for display only.
- **Saves:** the engine Worker takes a session's save of generated code after a success reply was posted and its
  delivery committed, where that request asked for it (`saves`), as the page asks while its recording is on disk and
  takes rows (`save-spacing.ts`): at Start, then once the work of the session's requests since its last save reaches
  four times that save's time, at least 16 ms, or 128 requests. It takes none while a catch-up is in flight or once the
  script ended, and none for a session a halt stopped on receipt meanwhile; one due stays due. It sends the
  save right after that reply, with the session's revision, how many events the host had handed out, its context and the
  SHA-256 of that reply's request ID, the session, those and the save (`save-digest.ts`). The context, data only and
  versioned: the session's holder, plan token, marks and call view, whether Choose outcomes is on and the session's
  runner runs under it, the connection's random settings and history (of a site with more distinct outcomes than the
  1,000 it keeps, the counts of the kept ones only), Debug's trace and whether it armed the session's restart, the
  runner's form and where its debug form's load stands (none is taken while that load is in flight), the load of its
  plan's build by content reference (`artifact-reference.ts`, hashed at the first save, not on the load's path),
  whether Step is armed, and the earliest basis revision the session accepts. After
  that reply's row the page writes the save's descriptor, which names that reply and the rolling
  digest before it, the session, the row of that session's latest witness on that connection before it, the revision,
  event count and digest, the work of the session's requests since its save before (`work`, in ms, as the spacing
  measures it) and of the last of them, whose reply it follows (`closing`, at most `work`), then its payload, the
  context and the save, on disk only. The payload is outside the rolling digest: its descriptor's digest binds it, and
  a cut's walk refuses a payload or stub that does not follow its descriptor. Its text counts toward the budget below.
  A catch-up's step records on its reply how
  many steps it took. A player's answer that arrives while a save is
  taken waits for it: about 3 ms at p95 on a desktop and 7 ms on a Pixel 4a over a 150-turn session (#3040 comment
  70891).
- **Where:** an IndexedDB database per recording, `teasescript-recording-<script key>-<UUID>`, its key a SHA-256 prefix
  of the script's storage scope; its head, written with its stores when it is created, names the scope and the
  Playroom build in its format, and the rolling digest starts from its JSON's SHA-256. Beside the head, the journal's
  end: its last ordinal, the rolling digest and units through it, and whether it stopped, which each transaction
  writes after its rows, and a stop on its own, best effort. Rows are only added, never removed, and none is changed
  but a thinned save's payload row, which its stub replaces (Thinning, below). The page
  that uses a recording holds a Web Lock of its name, and a lock of the script orders its recordings' opening against
  its Clear until they opened. A new recording opens only a database it creates, never one there is; a Continue's
  keep's, only one there is. One that has not opened within 10 s stops; the 10 s are elapsed time,
  which every step of the opening checks, so that a page the browser froze finds them passed at its next event. They
  start when the page's previous recording has ended, which after a quota stop is when its removal has ended; a removal
  another connection blocks holds the next recording back until it ends (not claimed; #5440). Expiry
  cancels a queued request for the script's lock, or lets that lock go if it was granted. An upgrade that starts after
  expiry aborts before writing the head. If an earlier upgrade created the database, the page tries to delete it under
  the recording's lock and lets that lock go when the deletion succeeds or fails; a Continue's keep's it closes and
  leaves as it is. The deadline holds for a page that
  runs: a page the browser froze keeps its request for the script's lock, or its hold of it, until it runs again, and
  Clear and a later Start's sweep in another page of the script wait for it (not claimed; #5423). Another connection
  that asks to delete or upgrade an open recording stops it and closes it.
- **Which are kept:** only the recording of the session started last, of any Tease (owner, #3040 comments 68089 and
  81737): once a Start's or Continue's recording committed its first rows, the page deletes every recording
  no page holds, of any script, but one a Continue copied, which goes at a later sweep: from the copy's start until then,
  both recordings are on disk, the cut's rows in each. A new recording whose first write the browser refuses deletes
  none. Debug on carries the session into the debug room with its recording. A session that ended, or a page that
  closed, leaves its recording until then, or until its script's saved data is cleared, which deletes that script's
  recordings no other page holds, the clearing page's own included. One another page holds is its live session and
  goes at a sweep after that page let it go (#3040 comments 68209 and 93776), so two tabs that play hold two
  recordings, each up to the budget, meanwhile; one another connection keeps open is deleted once it closes. Every
  Tease's recordings are in the Playroom's one origin, the direct page's or the hosted frame's; with an origin per
  Tease, the parent page's part is #5480's. The clearing page lets each recording it prepared for a Continue go first, waiting at most that
  open's deadline; one whose open the browser has not answered by then goes at the next sweep. A deletion the browser
  refuses is reported in the console and left for a later sweep. Recordings a browser without `indexedDB.databases()`
  cannot list stay. Without IndexedDB, Web Locks or the browser's crypto, as on
  plain HTTP, a session is recorded in the page's memory only, until the page closes (#3040 comment 68192). Safari keeps
  a cross-site frame's IndexedDB only until it quits (WebKit's documentation, #3040 comment 68184), so there a recording
  does not outlive the browser.
- **Continue:** a keep names its cut in the recording its capture's reply went to: the recording's UUID and that
  reply's row, with the rolling digest and units through it, written with the kept session (design round 6, #3040
  comments 68207 and 68209); the cut names a new recording's UUID from its first row, before that recording opened.
  While Continue is offered, the page opens and holds that recording, which changes nothing in it, and reads its row at
  the cut and its rows through it; one another page holds, one gone, or one of another script or build is not used, and
  a Continue no longer offered (a Start in its place, the session's end, a Clear) lets it go. At the click, where the
  row at the cut is the reply that captured the kept save and the rows through it give the cut's ordinal, digest and
  units, and the kept events as the lineage its session's latest witness names recorded them, through the count its
  capture gives: the Continue goes on in it where the cut is its whole end and it did not stop, else in a new
  recording, into which those rows are copied before the new journal's rows; play goes on beside the copy, and a copy
  that fails stops that recording and deletes it, leaving its source to a later sweep or quota refusal. Otherwise it begins a
  new one, also where that check has not ended by the click (the same after a lost Worker): a case for the storage
  design (#5456). Its rows begin with a `continue` row naming the cut, or, in a new recording with none, holding the
  kept save; then the requests and replies exchanged from the keep's restore, or a new connection's first request,
  until the click. A recording this page holds goes on the same way where its committed rows reach the cut and give
  its digest and units, as at the Continue after a lost Worker, and in a new one otherwise; its capture and events are
  not read again (#5456). A connection made after the page's last Start or Continue records nothing until its next.
  Not claimed: what a copy near the stop costs, and the room both recordings take meanwhile (#3040 comment 68209).
- **Thinning:** a recording holds at most 250 Mi UTF-16 units of text, 500 MB (owner, #3040 comment 81737). Before a
  row would take it past that, the page thins its saves (`thinned`, `thinning.ts`; `HeldText`, `held-text.ts`): each
  session's first save stays, a session being one Worker session of one connection; in rounds, of the older half
  (rounded up) of the other saves held, the one whose going leaves a seek the least work to replay goes, the older on
  a tie (#3040 comment 94112). That work is estimated from the session's work position, its descriptors' `work`
  summed in order, thinned saves' too: the positions of the saves held around it, less the `closing` of the one after
  it, whose reply no seek to a point before that save replays. The estimate does not know which points have witnesses
  or how fast the host that replays them is. It frees text to an eighth below the budget with the row admitted, where
  the saves that may go free that much; else only what the row needs; else none, and the recording stops before the
  row. A thinned save's payload row is replaced by a stub, `{ ordinal, kind: "thinned", descriptor }`, in the
  transaction of the next rows. The log and every witness stay, so a point stays reachable, from the nearest whole save
  before it, replaying more. A Continue that goes on in its keep's recording counts the text, positions and saves of
  the rows it read through the cut before its own rows; one that copies holds its own rows unwritten until the copy
  read them, then admits them in order as any row, writing none after the first that does not fit. While the saves
  that may go free that eighth, a pass serves at least an eighth of the budget of new text, its work growing as
  n log n in the saves held. Past that, each row that needs room runs one, a declared bound (#3040 comments 94234,
  94422; `playroom.debug-recording-budget` in RESOURCE-LIMITS.md): it visits every whole save held, each session's first
  included, and chooses among the saves that may go, which before it free less than the row's excess over the budget
  plus an eighth of the budget. At 500 MB one
  pass took 2 ms on a desktop and 12 ms on a Pixel 4a; a seek's read took 0.35 and 5.8 s, the Worker's heap peaked at
  446 and 457 MB over the read and three seeks, and 693 and 846 MB in another run over the read, those seeks and 139
  more; the first seek, at the largest estimate,
  took 0.54 and 2.3 s, the slowest of the warm seeks after it 0.25 and 1.1 s, and the estimate correlated with their
  times (Spearman 0.85 and 0.90). Past the eighth, with 12,406 saves of 2,641 units, those of a script of a `wait` then
  `exit` (no floor of a save is proved), a pass took at most 12.5 and 9 ms in one session, and 185.5 and 79 ms with
  75,000 sessions' first saves filling the budget (#6191, Verification).
- **Where it stops:** at a write the browser refuses or a database it cannot open, before a row thinning cannot make
  room for, which first saves and the log alone leave, or before one too deep for JSON, which a deep enough
  publication or its events give. Nothing after it is written, what was
  committed before stays, and play goes on; a later quota refusal, the recording's own or the player's, may still delete
  it (below). Where it kept rows, "Debug recording stopped." shows only in the debug room ([notices](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#playroom-notices)), until the player
  dismisses it or the next recording begins; a recording that never opened or committed a row shows none (#5924).
- **The player's data first:** the player's stored data outranks a recording (#3040 comments 69145, 69479 and 69571).
  Where the browser refuses for quota the recording's own write, a write of the kept session, or one the page makes
  through its persistence ownership (`admit` in `player/persistence/persistence-ownership.ts`: the writes its handles
  admit; a script's ordinary save and Debug's direct edits of saved values do not pass through them), the page's
  recording stops and the page attempts to delete its database. For a write of the player's it also attempts to delete
  every recording no page holds, of any script, such as the source of a Continue's copy that failed (#3040 comments
  69749 point 1 and 69764), whose space only a later write uses (#5447). The refused
  write of the player's is tried again at most once, while the operation still owns the write, where its own
  recording's deletion removed that database, and never before the deletions have reported their outcomes; a deletion that fails is reported as failed in the console, gives no
  second try, and leaves the committed prefix for a later sweep. A stop at the budget deletes nothing. Not claimed:
  whether a later refusal is tried again without a further deletion; the raw session-import writes of another
  script's saved data, whose refusal reports "Not imported" and leaves the recording (#5434); the space of a recording
  another page holds; space the browser still reports as used for a while after the deletion; and a full device
  (#5456, #5458).
- **Reading:** `RecordingFacts` (`recording-facts.ts`) reads one snapshot of a recording once, in order, each row's
  JSON exact and chained into the prefix but a payload's or its stub's, up to the first row it cannot read (out of order, of no kind it reads, JSON
  that does not carry it, or a posted request without its envelope), which no proof or recovery reads past (design
  round 11, #3040 comment 74569), and gives the facts of its wires, lineages and saves, a thinned one not among them. `RecordingRead`
  (`recording-reader.ts`) proves, selects and shows from those facts: its `prove` (`proveSpan` for one snapshot) takes
  one save descriptor and one target
  witness, and checks the design report's closed table (#3040 comment 72593) on the rows through the later of the
  witness and the save's payload, the row after its descriptor:
  the recording's format and one clean build, the rows and the prefix both name, the save with its request, context
  and digest (each receipt naming an earlier reply of its own connection and request), the lineage, the events in
  order, every request the host's serials place between the save's reply and the target's, run one at a time, with no
  fence inside an awaited request up to the target's reply, and no Continue's row between them; the span it gives
  copies each step and event when a replay reads it. `replaySpan`
  (`player/debug/replay-host.ts`) installs the save in a host of
  its own, outside any request, with its recorded revision, basis, form, Step, trace and random state, loads only the
  artifacts the recording names by digest, dispatches each recorded envelope with its own ID through that host's
  admission (`replay-census.ts`), compares each reply whole with the recorded one (a `debugView` group's scope or
  call, a variable's scope and a trace's ID as what they name, one to one over the span; `debugView` without the
  fields that show the trace: `replay-frames.ts`), and gives the session only at the witnessed publication, every
  event through it historical, as after a Continue (a pending link asks for a click), and none where its random
  history holds a site only in part (#3040 comment 73832). Either refuses with the binding that failed, and gives no
  session.
- **After a lost Worker** (`useLossRecovery`, `player/debug/recovery-worker/`; #3040 design round 11), in a page that
  records on disk: the loss reserves the page's recording for the Start or Continue its journal took last, once the
  loss has witnessed the publication it shows; the cut is the rows confirmed once the writes admitted until then
  settled. Debug's first view of the stopped session that it does not already hold for that publication starts a
  recovery Worker, which the page, still holding the recording, lends that cut (a view held is the one recovery would
  find, so none starts): the Worker opens the database where it exists, reads the cut in batches and closes it
  before it proves or replays anything (Recovery, below). Where the point it recovers is the witness of the publication
  the page shows, in the same activation and room, Debug's Variables read that point's live variables from the Worker,
  untraced; while it searches, their empty list shows "Loading", and a search that ends without the point shows
  "Unavailable" there, as does a Worker that reports a failure or ends before Variables show its point. The Worker
  answers nothing else. The page learns of a Worker that ends without a word from a Web Lock the Worker holds for its
  life, not from a time limit; until the lock is granted and `alive` is posted, such an end is not seen, and "Loading"
  stays until the next action (#5895 comment 82994). The stopped session shows only while
  the loss's modal dialog is open, which closed gives way to the start page: the recovered point can be seen there, not
  explored (#5897). Older points, the attempts and a presentation for
  display have no surface. A Start, a Continue, a preparation, an error stop, quota relief, another room, the stopped
  session leaving the page and the Playroom's unmount revoke the reservation at once,
  and Clear once its saved data was cleared (on a hosted Playroom's parent page, once the player accepted it; a declined
  or failed Clear revokes nothing): a read under way closes, or its Worker is gone, before the page writes to, releases,
  deletes, copies or sweeps that recording, and the Worker ends. The stopped view and its Start and Continue are as without it meanwhile. A
  recording kept in memory is not recovered.
- **Recovery** (`player/debug/recovery.ts`): for the Start or Continue the page names by its
  first request, the lineage its session's first witness begins, of the witnesses and saves whose receipt is on its
  connection after that request and before the connection's next Start or Continue. Each save of the session there, the
  nearest first, is installed at most once and replayed forward through the furthest of that lineage's witnesses it may
  still improve on, each witness it passes checked at its own cut with the events it handed out (design round 12, #3040
  comment 74742): the newest witness reached is the point, from the nearest save that reached it, its runner the
  pass's where that stands there, else its span's replayed once more. A step's refusal ends its save's pass, a cut's
  refusal only that cut. It also gives the lineage's first or terminal presentation newer than that point, for display
  only, also from a recording kept in memory, whose replies record no settlement and so give no point, and every
  request the rows read hold no reply to, whatever the point. The presentation is the one this
  recording's writer published for that lineage: its receipt, the activation, its eligibility, the event order and the
  digest are checked, and its outer form (`isPresentation`); what a state, fact or call holds is the writer's type and
  not checked again (#5660 comment 75295). A recording of another revision of the page's code is not read at all
  (`RecordingRead` refuses a head of another build). The claim, in three parts (#5660 comment 75529):
  - on any recording, altered or not, a point only where it is proved, never a wrong runner, and only its own
    activation's presentation;
  - on a recording a play wrote, interrupted at any row, the newest proved point, in the work design round 12 derives
    (no time bound: the steps replayed can grow as the saves times their spans, #3040 comment 74755), without a thrown
    error;
  - on an altered recording beyond that, which older point it returns, the refusals' bindings, the lists and the cost
    are best effort; what a presentation's state, facts and calls hold, altered with its digests recomputed, is outside
    the claim (the first part's activation still holds).

### Rewind

This section is rewind's design; what runs today is its read-only round trip (#3040 row 6a), without adoption. One
deciding function decides each of its steps (`player/debug/rewind-lifecycle.ts`), which the Playroom's rewind owner
applies (`player/vue/src/session/rewindOwner.ts`).

While the Debug features run and the page records the session on disk ([Recording](#recording)), each earlier answer
offers **Back to here**. A **point** is an interaction the live session newly presented (`askChoice`, a button, an
ask, or `askImage`), by the row of the witness of the publication that first showed it; that publication is kept only
until its witness is written (#5947). A recording kept in memory offers none,
and the Debug panel says "Rewind unavailable: this browser keeps no history of this session."

- **Admission.** Back holds only a quiet live session, decided at the click from one closed list (#3040 decision
  84435), and again, for the first Back on a running session, once the observation that Back makes first has
  published (#6744): the session waits for the creator or for time, and for nothing else (at an ask, a lock's dialog, a wait, a
  reading time or a media wait, with every media it plays loaded and no draw waiting, or at its end); nothing is
  posted or queued on its connection; and none of the page's own work is under way: a Storage edit before its answer, a
  keep, a catch-up or observation of the clock, a queued media report, a statement stop, a Start, Continue, import,
  Clear or room change. An armed timer before its deadline is quiet. Elsewhere Back is refused, "Can't go back while
  the session is busy. Try again in a moment.": such work ends by itself, mostly within a tenth of a second. That first
  Back also keeps the session once after its observation, since nothing is kept while held: a creator who leaves during
  the rewind has the values and the place of that keep (156362 on #8059). It then observes once more, so that the time
  the keep took stays the game's; what a timer that came due in that time saved is not in the keep (167866 on #8059). A keep that has not ended after ten seconds refuses the Back as busy. One the browser refuses does not stop
  the Back, except for lack of space: Debug's recording is then deleted to make room ([Recording](#recording)), and the
  point is no longer available.
- **Hold.** An admitted Back parks the connection (`BridgeClient.park`, which still posts only the closed list of
  `player/engine-bridge/parked-ops.ts`) and pins the publication shown. While held, the clock, media reports, keeps,
  services and input, a chosen image file included, are refused before they act, and set going again from the released
  state; media reports received then are delivered after the release. The Tease's own controls (its asks' answers, the
  composer, permanent buttons, a dialog's buttons) stay
  readable but unavailable, out of the tab order; Choose outcomes and a site's Reset are hidden, and Skip, Advance,
  Auto-skip and Storage edits unavailable. A lock's dialog closes while held and opens again at the release with what
  was typed in it, which the page keeps in its memory only, until that dialog is answered, cancelled or another takes
  its place (#5997). Clear is refused while held. A saved-data import in the debug room, where
  rewind runs, replaces the script's own saved data, which the debug room's session does not use, so the hold stands;
  one that replaces the shown session's data ends that session and the hold. A hold is over the session, not over what
  belongs to the person at this device: Settings, which camera the page uses and its stream, and an export dialog's
  Copy and Download, to the clipboard and to downloads, stay theirs through it.
  During a hold no write or removal of the page's Stage photo cache is begun: a point reads it, and where it misses
  shows the photo from its source without keeping it. What the live session began before Back (a download, a write,
  a removal, the first emptying) settles as it would have.
- **Seek.** The first seek reserves the recording as a lost Worker's recovery does and lends its cut to a recovery
  Worker of its own, which reads it once for the hold. Each point is replayed to its exact witness from the nearest
  save that proves it, in a host of its own there, which the page shows paused over a connection of its own. The bar
  says "Loading · Point N of M", with **Back to live** to cancel, and then "Reviewing · Point N of M". A point no save
  proves is refused, "That point is no longer available.", and so is a replay that fails, "Couldn't show this
  point.": a failed first seek gives the live session back, a failed later one keeps the point shown; a point shown
  later withdraws the first one's notice.
- **Inspected.** The point's state shows paused, its interaction's controls directly before the live session's later
  messages, on the screen and as an item of their own before them in the reading order; the later messages are grey
  under "Later", each prefixed "Later:" for a screen reader; the conversation shows only above the bar and the
  composer. Each point shown opens on the prompt it reached and those
  controls, whole where both fit (else the controls), with the caption and the first later message where they fit,
  all where no overlay's box (the bar, the composer, Return to latest) covers them, else below in the same scroll;
  the caption hides only where such a box would cross it, and Return to latest where it would stand over a control,
  as where none fits clear of it. A refused Forward keeps the creator's scroll. **Forward** seeks the next point.
  Input to it is refused. Focus goes to the bar's commands as Back to here goes, and to Back to live at the last
  point; Back to live gives it to the live interaction's first control, else the conversation.
- **Return.** **Back to live**, Debug off, the move into the debug room and a failed first seek
  end the hold in one sequence, in this order: the seek is cancelled, the seek Worker asked for its lease back, and
  the connection's reads refused from then on; once that lease returned and what the connection posted has its reply,
  ownership is checked again, the latest live publication is taken into the points and shown once, the clock rebases
  from it, so time spent inspecting is no scene time, and input reopens. The bar stays until then, without a cancelled
  point's "Loading", Back to live showing the release's progress, busy for a screen reader. A wait there is a
  Worker's: the Playroom's wait dialog follows it, as for any request the host leaves unanswered. Debug off and the
  move into the debug room then act on the live session. The live session takes Debug's random
  control and setting, and a screen reader hears "Back to live.", except after a failed first seek that none of the
  others joined while its release waited. After a script error it shows the ended session
  again; the Playroom's end ends the hold and says nothing.
- **Revocation.** A moved activation token (a Start, Continue, preparation or stop) ends the hold without showing
  anything of it, and a seek's late state is let go. A lost engine Worker, or a Playroom error, shows the live session's
  last publication again, as the one it stops. Each returns the lease before the page writes, releases or deletes the
  recording.

## Debug export

A debug export (`<script>-debug.teasedebug.json.gz`, or `.teasedebug.json` where the browser cannot compress) lets a
developer find why a Playroom session failed. Owner decision: noise, such as whole histories, unrelated media, browser
storage, credentials, or host objects, is never included; useful but personal content (saved values, submitted
answers, session text, photos, and Playroom/browser details) is a separate choice for each export, off by default and
previewed before download; a selected photo carries its original bytes and links to the call or action that used it.
The technical report, always included, locates the failure without runtime values. Replay data discloses state that
copies saved values, answers, and session text, so it requires all three.

`player/debug/debug-export-file.ts` owns the format and writes the file; no reader is kept (this section's last paragraph). The format is a versioned JSON document (`format: "teasescript-debug-export"`,
`version: 7`) with the build and its checkpoint, plan, and snapshot revisions; what the host knows of the package
(unknown fields are `null`); the incident (code and one-based source location, or a Playroom exception's error name);
`editedWhileDebugging`, the Debug storage editor's mark (`firstEditSceneTimeMs` and `editCount`, or `null`), which also
covers edits before the replay anchor, and `rewoundWhileDebugging`, the [rewind](#rewind)'s mark (`restoredSceneTimeMs`
and `rewindCount`, or `null`); the selection and omissions; the canonical checkpoint
and its role, `current` or `lastGood`; the replay data; photos; and readable sections. Replay data is the anchor snapshot from an earlier boundary, or the last good checkpoint itself, and
every elementary engine call the Playroom made since, in order: `run` with its options, `observeTime`, `completeAction`
with the media store's recorded answers and how the player gave the answer (`input`: Enter in the composer, its Send
button, a button of the request, or the key that activates the preselected button, else `null`), `reportMediaLoad`, `pressPermanentButton`, `recordContinueCapture`, and
`applyExternalStorageEdit` with the edit, `updateInteraction` with the form edit or import draft, and `setDebugMode` with whether Debug
is on, each with its plain arguments, outcome, emitted event range, resulting
status, or thrown error name and the status the call started from, the random outcomes chosen during it, and the
[random draw](runtime/DEBUGGING.md#controlled-randomness) it stands paused at, or `null`. Recorded argument lists omit the plan and snapshot. `observeTime` carries the time and media reports; `completeAction`
its request; `reportMediaLoad` the medium and report; `pressPermanentButton` the button; `recordContinueCapture` the
capture, or `{ sleptMs }` after the device slept; and a standalone `resumeRandomDraw` the draw resolution. A call that paused stays one
record while the Playroom resolves its draws: each resolution adds its events to it, and a chosen one also its outcome;
calls the engine refuses meanwhile are not recorded; only a resolution of a draw that paused before the
anchor is a `resumeRandomDraw` call of its own. Replay decides each recorded draw as recorded, every other one
naturally, and pauses where the call stood paused. It adds no plan, snapshot, or checkpoint revision.

A session of generated code is recorded from its Start, before its
first command, and from Continue (`player/debug/generated-recording.ts`; its design, #3040 comment 54365). Its anchor
is a save (a Start's, of a session that has not started), the build form that wrote it, and whether Step was armed,
which no save holds. Each runner command is an invocation, also Step, Step to event and Run of a debug build and the
switch into the debug form: a call that pauses at a draw owns it, and each resolution the engine accepts is a further
invocation of that call. An answer keeps whether it came with a media store and the questions the engine asked it; a
command that can draw keeps the control's filter, copied before the call runs as the engine reads it, and each
decision the engine took. These are copied at the runner: for input that is data (what the Worker's messages carry and
what the host builds from it), a recorded session runs as an unrecorded one and replays; input only an accessor, a
proxy or a hidden field shows is outside that (#4916). A command refused before it ran, or by the engine while a draw
is pending, is no invocation. At a pending draw nothing of it is copied: a resolution is copied, its control's filter
too, and a save staged for it, only once the engine has checked it and its options (the session's `admitted` hook). A
failure freezes the recording at the failed save; a throw at the throwing invocation, its end rebuilt by replaying
those before it; a form the runtime does not admit, incomplete with no end, keeping what the command returned.
Arguments it cannot copy exactly, or a save it needs and cannot write, freeze it incomplete with the reason. A replay
records itself as the session was recorded and compares the two whole, each invocation, how they end and an end the
recording gives; one that cannot restore its anchor or save its end says it is incomplete.

The recording keeps at most 4,096 calls and 2 Mi code units of what its invocations keep for their replay, as JSON:
arguments, media questions, control and decisions, result and receipts (#3040 comment 55774). An invocation that fits
is appended. One that would pass a limit but fits an empty recording starts it again at the state before its call,
saved before the call only where its arguments or the call count foretold that. Otherwise, the call is not kept, and
its ending decides: the recording starts again, empty, at a save of the state after the call (at a pause there no
call owns the draw, so its next accepted resolution is a call of its own); a language failure is that save's anchor
and end, incomplete; a throw or a form not admitted, after which nothing can be saved, ends it incomplete after the
calls before; a save refused after the call, or an input it could not copy, freezes it incomplete. What a call keeps is
measured before its JSON is written, and nothing more of it is recorded once it passes the limit; JSON longer than a
text can be (`TSK004`) passes it too. A complete recording covers execution from its anchor: what was played and shown
before it is outside its replay.

`readRecording` reads the connection's recording, which follows the latest Start or Continue (a Start whose first
command threw keeps it once its own error reply crossed; a recording begun drops a catch-up copy); `captureRecording`
keeps it under a ticket while it follows the named session (`stale` otherwise); `releaseRecording` lets a ticket go; a
replay plays a recording again (`generated-replay.ts`). The host still refuses `captureExport` and `exportPrepare` by
name. The rest is #3040's.

The rest of this section is the design of the export presentation the Playroom keeps
([what runs today](#playroom-debug)). The Playroom assembles an export when its dialog opens ([Playroom UI](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-end-and-failure)), from the
session, the record, and the photos frozen then (`player/debug/debug-export-assembly.ts`), so play may continue meanwhile. The
technical report carries the build and its revisions, the package's storage scope and a SHA-256 of its compiled plan
where the browser can hash, the incident as the session's actual state shows it, also a state it cannot export, the
storage editor's and the rewind's marks, the sequence and kind of the last 256 events, and what the Playroom itself observed, as Debug's Now view and the notices show it: the
Stage image's status (such as an unresolved path or a failed load), each playing medium's kind, load, and state, and
each notice's kind and level, such as blocked audio. These describe this browser; a replay of the engine calls does not
reproduce them. Saved values add the session's storage view; answers add the recorded interaction completions with their `input`; session
text adds the last 50 transcript messages the chat shows, so not a removed one, the Stage image's authored path, media
sources, notice messages, and the Debug log while the Debug menu is on, and the events with their content: messages and
their changes and removals, the player's own
transcript text, and button labels always, but the details of requests, settlements, warnings, failures, and storage edits, which can hold
saved values, answers, or storage keys, only when saved values and answers are chosen too, and never a lock step's text,
file, or password ([`ENCRYPTION.md`](ENCRYPTION.md#what-is-stored-and-recorded)); replay data adds the
checkpoint of the state a complete record reaches (of the actual state when the record is incomplete), or of its anchor
as the last good state when that state cannot be exported or checkpointed; photos add the chosen originals of the
photos the export refers to and their uses (a recorded image answer or capture, or a saved value; none for one it holds only otherwise,
such as in a variable of the replay's state), where a state's `storedFiles`, which names every stored file the session
knew, does not count as referring to one; Playroom and browser details add the presentation settings, screen
geometry, pointer, language, and user agent. Text that looks like a credential, or a rooted, drive, or network file path
or a file URL outside another URL, is replaced in every readable section, and replay data containing it is left out
entirely, since changing it would change the replay; such detection in free text is best effort and cannot prove text
safe, so the export is never called anonymous: the protection is that each category is the player's choice, and the
dialog asks the player to check its preview before sharing.

An export file is read only with the tagged old version: in a checkout of `v1-engine-reference-at-switch`, after
`pnpm run build:typescript`, `node tools/debug-export.mjs inspect <file>` summarizes it and `replay <file>` runs its
calls again on the engine that version holds (`docs/DEBUGGER.md` there). The current code keeps no reader.

Debugger history may snapshot selected boundaries; this does not imply that production execution persists every internal
instruction. Simulation is debugger tooling when execution uses disposable or test state, not an editor semantic.

## External effects

Active-debug server/account effects use a simulation/test context by default so diagnostic progress cannot become normal
account progress or restrictions. A later explicit integration-test context may exercise real persistence semantics.
Exact enablement and server test-context mechanics remain in [`OPEN-DECISIONS.md`](OPEN-DECISIONS.md).
