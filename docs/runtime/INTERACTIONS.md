# Runtime interactions

The first Standard Library interaction contract, the resumable pending-action model, image input, forms, and message
handles. The [overview](README.md) says which runtime document decides each question.

## Accepted first Standard Library runtime contract

ADR 0018 selects one generic foreground interaction family for `showButton`, `askText`, `askNumber`, and `askChoice`,
followed by a separate `say` smart-autoplay slice. The engine/compiler slices and Vue reference adapter are implemented.
The production cross-origin Playroom/host integration remains separate work.

A built-in runs as native JavaScript inside one instruction wherever the result is the same in every browser and
version and the call ends in bounded time: no locale-dependent function, no engine-varying floating-point math
(`src/deterministic-math.ts`), no `Math.random` or `Date.now`; a regex runs on RE2 ([Regexes](VALUES-AND-STORAGE.md#regexes)) (owner
decision, 2026-10-13; confirmed as accepted, 2026-11-15).

### Generic foreground interactions

One discriminated pending-action family must carry JSON-safe data equivalent to:

```text
kind: button | text | number | temporal | password | image | choice | form | popup | url | export | import
action identity
owning and continuation instruction positions
scene time when it appeared, and a button's timeout when set
result destination when applicable
expected result type
validated Standard UI payload
choice values and visible texts when applicable
target
optional requesting speaker identity
accessible-name data or localized default key
```

The engine owns action identity, active state, completion validation, transcript-result derivation, result writes, events, settlement replay, checkpoint/restore, and structured rejection. Compiler/Standard Library lowering owns compact syntax and default UI payload.

Apart from a form with a cancel button ([Forms](#forms)) and `importText`'s Cancel, the selected interactions expose no
player cancellation result. Timer interrupts may suspend them, and handler `exit` discards the interrupted instruction without producing a
result; see [Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time).
Wrong-kind, whitespace-only required text, non-finite-number, unknown-option, unknown-visible-choice, ambiguous-choice,
and over-limit completions leave the same action active without mutating its result, transcript, event sequence, RNG, or
continuation.

The compact compiler fully lowers these forms into the versioned plan. Static control text is embedded directly in the interaction instruction. Dynamic control text first captures the requesting speaker, evaluates payload expressions in source order, and stores one prepared UI value; dynamic `askChoice` batches all option values into one prepared list, next to the value written before each option's `:` (or `null`) in the plan, rather than emitting one interaction-preparation instruction per option. The runtime materializes and validates that prepared UI atomically before publishing the pending action: it expands each list or set option into one button per element, in order, gives every button its value (the written value, a choice object's `value`, or else the option itself), and rejects a choice without buttons or with more buttons than the option-count limit. Buttons may share a value. No Standard Library lookup or suspended JavaScript/TypeScript call survives the compile boundary.

A basic ask's question is an ordinary prepared `say` that the compiler places before its interaction: after the
requesting speaker, `prepareSaySpeaker` and `prepareSayContextualSpeaker` capture the same speaker, the options of a
mode written for the question (`bubble(...)` or `prose(...)`, #832) are stored in a temporary that the `say` reads as
its `presentation`, `prepareSayText` with `field: true` captures the question, then the `prefill:` and `hint:` operands
are evaluated in written order, the `say` runs, and the interaction opens. The question's `say` is `instant`, so its
field or buttons appear with it, and it follows ordinary staging and checkpoint rules. A pending field, a refused
answer, an interrupt, or a restore never says the question again; a question known as static text, without a mode, with
a static field becomes a literal `say` before a static interaction.

An `askChoice` with `prefill:` is always prepared: its prefill is evaluated after the options, into a temporary of its
own. When the choice opens, the first button whose value equals it is the UI's `preselected` position; `null` preselects
none, and a value that no button has preselects none and reports developer warning `TSW017`. The temporary keeps the
value, so a restored pending choice finds the same button again.

`askBoolean` lowers to a `choice` of two buttons, `{ text: yesText, value: true }` and `{ text: noText, value: false }`,
with `"Yes"` and `"No"` as the default texts, and its `prefill:` as the choice's, marked `booleanPrefill`: `null` or
blank text preselects none, and any other value that is not `true` or `false` fails with `TSR052` as the choice would
open, instead of warning. A literal `true` or `false` is a static `preselected` of 0 or 1. With static texts and a static positional question, or none, it is a static choice, after a
literal `say` of the question when there is one. Otherwise, also with a question named `message:`, like a
[form](#forms) it evaluates its question and named arguments once, in written order, into one request temporary, says
the question from it, and prepares the two choice objects from it.

Result-bearing text, number, choice, and valued button instructions require the destination temporary to be absent
when the interaction is requested. Successful completion atomically writes the typed result into that prepared ordinary runtime temporary,
records one nullable single-use `interactionResultHandoff` authority, and advances to the next instruction without
executing it. In a save the handoff holds the completed action's kind and identity, its place and the canonical result
(`HANDOFF_KEYS`). A canonical plan then either discards the
temporary directly, returns or exits the owning runtime region, or performs one ordinary local consume/transfer
instruction followed immediately by `clearTemporary`. The handoff record is removed after that first instruction
succeeds; after a value is copied into an
ordinary binding, prepared argument, assignment, or other runtime destination, no interaction-specific provenance
remains during cleanup or later execution. A second blocking action, a second producer of the destination, a missing or
different cleanup, and an independent control-flow entry into the handoff are invalid inside that short boundary,
because each would let a validated plan reach a state the runtime does not hold. The current validator enforces
this through a fixed local shape rather than whole-plan result-liveness analysis; its conservative analysis of which
expression positions count as reading the destination, and its exclusion of branches, loop edges, user-function calls,
and control-flow targets onto the cleanup, are provisional POC policy, not language semantics.

Completion semantics are:

- `askText` normalizes `CRLF` and standalone `CR` to `LF`, otherwise preserves submitted text, rejects whitespace-only input, returns `string`, and uses the same normalized text in the player transcript;
- `askNumber` accepts one line of text, trims surrounding whitespace, parses accepted TeaseScript decimal/scientific forms, requires a finite result, rejects anything else with "That is wrong. I asked for a number.", canonicalizes negative zero to numeric `0`, returns `number`, and preserves the trimmed submitted text in the transcript;
- `askInteger` is a `number` interaction whose UI carries `integer: true`: it accepts one line with only an optional sign and digits within the safe integer range, rejects anything else with "That is wrong. I asked for a whole number.", and requires a whole-number prefill;
- `askDate`, `askTime`, and `askDateTime` are a `temporal` interaction whose UI carries `temporalKind` (`date`, `time`, or `datetime`): the answer is trimmed strict ISO text ([V30 §35](../specifications/accepted-syntaxes-v30.md#35-date-time-and-durations)), a local time that the player's zone skips is valid, and anything else is rejected with "That is wrong. I asked for a date." (a time, a date and time). The result is the `date`, `time`, or `datetime` value; the transcript shows it in the presentation in force at completion, as `say` would, and a prefill fills in its ISO text;
- a wrong answer to one of these asks or to a typed form field, and typed text that matches no `askChoice` button or
  more than one, is `invalidPayload` with a message the Playroom shows the player, such as those above
  ([V30 §20](../specifications/accepted-syntaxes-v30.md#invalid-input-handling)); a payload of the wrong shape or over the
  byte limit gets a message for the host instead;
- `askPassword` is a `password` interaction, without a prefill: the host answers `{ kind: "submittedPassword", hash }`
  with the SHA-256 of the typed text as 64 lowercase hexadecimal digits, which it returns as `string`, never the text,
  and the completion adds nothing to the transcript. Each return after an interrupting block adds one to the action's
  `resumes`, present once positive, so the Playroom shows the field anew, also after a block that returned at once;
- `askImage(...)` is an `image` interaction whose answer is an image the trusted host stored; see
  [Image input](#image-input);
- a form is a `form` interaction whose fields the player edits before submitting; see [Forms](#forms);
- `askChoice` returns the value of the selected button: a value written before `:` (an identifier is a `string`, a
  numeric literal a number), a choice object's `value` (or its `text` when it has none), or otherwise the option
  itself with its own type, which may be text, a number, a boolean, `null`, or a duration;
- `showButton` used as a value returns the scene time since the button appeared as a `duration`; used as a statement
  it has no result. Its optional timeout, converted to milliseconds when the button appears, must be finite and
  positive with a representable deadline at `appeared + timeout`; otherwise the instruction fails with `TSR050` before
  the button appears. Reaching the deadline is a time settlement, below: the settlement kind is `timedOut`, it
  publishes `actionCompleted` without a `playerTranscript` event, and its result is exactly the timeout. A click that
  arrives later returns `alreadySettled` with that settlement;
- `showPopup` ([V30 §31](../specifications/accepted-syntaxes-v30.md#31-popups-and-system-notifications)) is a `popup`
  interaction whose UI holds its message and button text, `OK` without `buttonText:`, both shown text that a computed
  form evaluates once, in written order, before the popup opens. The call form also takes the message first, without
  `message:`. Used as a value it returns its elapsed waiting time as `showButton` does; used as a statement it has no
  result. Only `{ kind: "activate" }`, the player closing it, completes it: the settlement has no transcript text, and
  only `actionCompleted` is published;
- `openUrl` ([V30 §33](../specifications/accepted-syntaxes-v30.md#33-browser-api-file-folder-camera-and-url-references))
  is a `url` interaction whose UI holds the canonical web address, the text of its button (`buttonText:`, "Open link"
  by default), and `alwaysButton` (`false` by default). The address must be text that parses as an absolute `http:` or
  `https:` URL with a host (the rule of message links); a written one is checked by the compiler, and any other fails
  with `TSR050` as the request opens, as does an `alwaysButton:` that is not `true` or `false`. A computed request
  evaluates its arguments once, in written order. The canonical form, in the URL standard's serialization, is what the
  Playroom opens. It has no result, and only `{ kind: "opened" }`, the Playroom's report that it opened the address in a new
  tab, completes it, as for a popup without a transcript. The Playroom opens the address at once only for a request
  that its own run of the session requested while the player's activation lasts, without `alwaysButton: true`, and
  settles it; otherwise, and for a request that a restore, a rewind, or a reload brought back, it shows the button,
  whose click opens the address
  ([Playroom UI](../ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation));
- `exportText` ([V30 §31](../specifications/accepted-syntaxes-v30.md#export-text)) is an `export` interaction, always
  prepared, whose UI holds the text, the title (shown text, "Copy or download" without `title:`), and the file name
  (text, "text.txt" without `fileName:`), which it evaluates once, in written order, before the dialog opens. A text or
  file name that is not text fails with `TSR050` as the dialog opens. The text counts toward no interaction byte limit,
  so it may be as long as any text; the title and file name do. It has no result, and only `{ kind: "close" }`, the
  player closing the dialog, completes it, as for a popup without a transcript. Copying and downloading are the
  Playroom's alone and leave the dialog open.
- `importText` ([V30 §31](../specifications/accepted-syntaxes-v30.md#31-popups-and-system-notifications)) is an `import`
  interaction, always prepared, whose UI holds the title (shown text, "Paste or load" without `title:`) and the prefill,
  as `askText`'s, which it evaluates once, in written order, before the dialog opens; the prefill counts toward no
  interaction byte limit. The action holds `importDraft`: `null`, or the field's text as the Playroom last stored it
  with `updateInteraction` ([Forms](#forms)), `{ kind: "draft", text }`, its line breaks made `\n`, blank allowed and of
  any length, so that a checkpoint keeps what the player has not imported. Its
  result is a `string?`: `{ kind: "import", text }` gives the text, its `\r\n` and `\r` made `\n`, which must not be
  blank and may be as long as any text (no interaction byte limit applies);
  `{ kind: "cancel" }` gives `null`. Neither adds a transcript line. One rule decides the text, `isImportedText`
  (`src/interaction-answers.ts`), for the completion, the retained settlement, and the result handoff, whose shape check
  lets an import's text past the interaction byte limit. Pasting and loading a file are the Playroom's alone.

A rendered choice control supplies the position of its button (`{ kind: "selectedOption", optionIndex }`), because several buttons may return the same value. The engine derives the returned value and the canonical transcript text from the active action. A rendered control never supplies a replacement canonical transcript string.

The current runtime keeps three independent interaction resource axes: completion/result/transcript string bytes,
aggregate UTF-8 bytes for one retained interaction definition, and option count. Authored/materialized UI fields have no
independent per-field byte ceiling; each preflights against the remaining definition aggregate, except the text of
`exportText`, which only the text limit bounds. Exact numeric values and
their provisional Owner POC reassessment route live in [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md); they are not accepted
capacity or source targets. Bounded validation rejects impossible UTF-16 lengths before encoding and encodes no further
field once the applicable byte budget fails, so encoding work stays bounded by the byte budget rather than by the total
string size. A choice value that is text other than its button text counts toward the definition aggregate as well.
`askText`'s text-completion limit applies to the raw host string before CRLF/CR-to-LF normalization, which cannot
increase its UTF-8 size; an `importText`'s text has none of its own. Over-limit data is rejected without truncation,
clamping, or partial state mutation.

Whitespace-only text rejection uses `ecmascript-whitespace-v1`: the ECMAScript `WhiteSpace` and `LineTerminator` classification represented by the engine's Unicode-aware regular expression. The grammar of an identifier choice value is the current ASCII TeaseScript identifier form. Choice completion matching uses one linear option pass.

Successful completion emits a `TSW021` for each colour of the player's that its transcript line falls back from, or
one `TSW022` where the player's style would fail the line ([the player](VALUES-AND-STORAGE.md#the-player-and-the-player-profile)), then
the canonical `playerTranscript` event and `actionCompleted` right after it, except for a popup, an `openUrl`, an
`exportText`, an `importText`, and an `askPassword`, which, like a timeout, publish only `actionCompleted`. Each
published event receives a monotonic sequence. For duplicate replay, the bounded settlement retains the completion
sequence, the transcript sequence and text, both `null` without a transcript, the canonical result, the destination
temporary, the owning call-frame identity, and the UI the player answered. The separate single-use handoff, not that
settlement, is the persisted authority for the still-unconsumed destination. Delay creation preflights its request plus future completion
sequence; interaction creation preflights its request plus two future sequences, room for a transcript and a
completion, also when its completion will publish no transcript; a form that says prose preflights, beside every
completion owed, its prose say, that say's warnings, its request and those two (`TSR051`), though a speaker's
`TSW001` before that say can already have taken one number (#5357). Interaction completion
checks room for the events it publishes (its warnings, its transcript where it has one, its completion) beside the
completions the other actions reserve, before it takes any sequence; an answer without that room ends the session with
`TSR101` ([counters](EXECUTION.md#runtime-defaults-and-limits)). It validates the complete destination mutation before
publishing any write, handoff, settlement, event, or continuation change.
Continuation execution remains eligible only through a later normal runtime entry.

### Standard composer and dynamic choice presentation

The Standard Playroom application uses one fixed composer. During a foreground interaction it remains enabled, becomes the answer field, and receives focus by default. Choice and button controls appear immediately above it. Only a completion valid for the active deterministic interaction advances that interaction; non-matching composer text leaves the same mandatory action active. Future LLM clarification or interpretation is outside this first POC.

Choice buttons may occupy one or two rows. The Playroom application may render the same choice group as a dropdown when
viewport, text, font, zoom, accessibility, or other layout constraints make buttons impractical. Button-versus-dropdown
presentation is not canonical runtime/checkpoint state and does not change values, visible text, completion validation,
transcript output, or return values. Exact unambiguous visible option text may activate `askChoice`. The one-option
`showButton` completes through its rendered control, composer submission of its exact, non-empty visible label, or
a fresh Space with the empty focused composer or on the conversation, since its button is always preselected; other
text does not activate it.

Field hints, control labels, requesting-speaker metadata, localized validation feedback, and accessibility labels are not duplicate speaker transcript messages.

### Minimal first-POC provenance

The first POC uses one Standard chat target but retains an explicit validated target identity in output and interaction data. `speakerId` is optional: a declared/current/default speaker uses its stable ID, while narrator/system output has no invented speaker.

A broader involved-speaker collection and separate conversation identity remain deferred.

### Smart-autoplay session settings

A fresh session captures:

```text
baseDelayMs
delayPerWordMs
delayPerCharacterMs
```

Each value is a non-negative JavaScript safe integer representing whole milliseconds. Missing values use platform defaults; a present invalid, fractional, negative, non-finite, or unsafe value causes a structured session-configuration error rather than silent clamping or fallback.

Platform defaults are:

```text
baseDelayMs = 1500
delayPerWordMs = 300
delayPerCharacterMs = 30
```

The smart delay is:

```text
delayMs =
    baseDelayMs +
    max(
        wordCount * delayPerWordMs,
        visibleCharacterCount * delayPerCharacterMs
    )
```

The measured value is the visible text from the final message-markup representation after expression evaluation,
interpolation, string escaping, deterministic list selection, list, set, and object notation, block-string newline
normalization/dedent, and one shared message-markup parse. Formatting delimiters and block markers do not count. Words are maximal non-whitespace sequences;
visible characters are Unicode code points. The authored markup grammar and flattening rules are defined in
[`specifications/message-markup.md`](../specifications/message-markup.md).

All counts, multiplication, addition, and deadline construction use checked arithmetic. A non-finite, unsafe, unsupported-magnitude, or overflowing result fails before an action ID or partial gate is created. There is no additional product reading-time cap, but ADR 0016 numeric-magnitude and deadline-overflow limits still apply.

The captured settings are deterministic session data. Account changes do not alter an active or restored session. A calculated delay of `0` creates no pacing action or action events.

### Message reading time

Owner decision on #829 (2026-10-11): a paced `say` lasts its reading time, and the next statement runs after it,
unless the player skips it. Nothing after the `say` runs during its reading time.

A positive reading time is one pending-action kind named `chatPacingGate`. It uses ADR 0016 action identity, absolute
deadline, typed completion, bounded `lastSettlement`, event sequencing, and checkpoint/restore. It is always the
foreground action; `backgroundActions` never holds one.

A `say` evaluates its parts once, in the order that
[V30](../specifications/accepted-syntaxes-v30.md#message-presentation-defaults-and-overrides) gives, and parses the final
authored string once into structured message content and its canonical visible text. Then one atomic instruction
boundary:

1. emits the text-output event, which carries both representations, and gives a result-bearing `say` its handle;
2. for a positive duration, stores a `chatPacingGate` as `foregroundAction` with a new action ID, absolute deadline,
   and skip policy, sets status `waiting`, and keeps `nextInstruction` at the `say`, as a `wait` does;
3. emits `actionRequested` for that gate.

The text-output event precedes `actionRequested`. No checkpoint may contain the emitted text without the gate the same
instruction established. `say ..., 0 s`, `say ..., instant`, and smart pacing that calculates `0` emit and continue
with no gate. An ask says its question `instant`, so the question and its field or buttons appear in one runtime entry.

While the gate is the foreground action, no later instruction runs: no other message, interaction, media or camera
change, message-text or permanent-button change, `wait`, timer, storage write, capture, transfer, `exit`, or plain
computation. An interaction is therefore created when it becomes visible, and a `showButton` timeout or form time limit
counts from then. A `wait` after a paced `say` starts when the reading time ends: `say "Hold.", instant` followed by
`wait 30 s` takes exactly 30 seconds, and without `instant` the same lines take the reading time plus 30 seconds.

Work started before the `say` keeps running: asynchronous timers count, media play, and shown permanent buttons accept
clicks. A timer expiry, media cue, or button block interrupts a reading time at once, as it interrupts a `wait`, and the
reading time stands still until the block returns (owner decision on #829, 2026-10-11; see
[Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time)). Inside a block, a paced `say` holds the block in the same way, so an
interrupted interaction or wait returns only after its reading time.

#### Time and player completion

`observeTime(...)` settles a due gate at its deadline with settlement `completed`, using the persisted
`currentSessionTimeMs` and absolute-deadline semantics shared with `wait`. When one time observation settles multiple
timed actions, ordering is ascending `deadlineMs`, then ascending action ID; each settlement emits its own sequenced
`actionCompleted`, and continuations do not execute inside the observation mutation.

A primary click, touch activation, or eligible Space key submits a typed completion for the active gate's action ID:

- a skippable gate settles with `skipped`, and the next statement runs during a later runtime entry;
- an unskippable gate rejects the attempt without state mutation;
- active lookup occurs before settled, stale, or unknown classification;
- a duplicate matching current `lastSettlement` returns `alreadySettled` without another event, output, RNG change, or continuation.

Skip settles only the reading time. It does not skip arbitrary instructions, complete `wait`, cancel an interaction,
or create a player transcript message. Interactive controls consume their own activation first and therefore cannot
also trigger pacing skip; Space on a link in a message is the conversation's.

Player-authored messages do not create gates. No compiler lookahead across branches, calls, or loops is used.

Message presentation follows the accepted [speaker inheritance and override contract](../specifications/accepted-syntaxes-v30.md#message-presentation-defaults-and-overrides).
The runtime resolves mode/style into `MessagePresentation` while preparing output and emits it with the canonical `say`
event. The Playroom adapter forwards these values; the
Playroom renders them under the observable contract in
[Playroom UI](../ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md#message-presentation-and-provenance). A colour that exists only at run
time and that `normalizeColor` rejects falls back, and the script runs on: a message's `color` or `background` to the
next default, a speaker's name colour to the default, a markup colour tag to the colour around it. Developer warning
`TSW021`, with the compile check's sentence (`TSC008`) and what shows instead, reports each `color` or `background`
option or default that falls back in the body of a say, an ask question, a form's prose or the player's answer echo,
the speaker's `color` included (`runtimeColor`, `src/runtime/message-presentation.ts`), and each markup colour tag that
falls back in text a say, an ask question, a form's prose or a changed `message.text` shows
(`rejectedColorTagWarnings`): one per rejection, before the message it concerns, so a message can have several. A
speaker's name colour falls back without one (#5304); a host query of the answer presentation never warns.

### Skippable gate completion

Effective skip policy comes from explicit `skippable`/`unskippable`, then the effective speaker's `defaultSaySkippable`, then platform default `true`.

A skippable gate may complete through:

- a primary click or tap on a message, its speaker avatar, Playroom background, or other unused Playroom space;
- Space while the focused Standard composer is empty, or with focus on the conversation or a link in a message.

A real interactive control has priority and must not also trigger viewport-wide gate completion. Ordinary keys type into the focused composer. Space is normal input when text is already present and does not skip during text composition, a selection in the composer field, or focus on an interactive control other than a link in a message; a click or tap does not skip while text is selected. Unskippable gates reject click, tap, and Space completion.

### Player and developer controls

The normal Playroom application has no player-facing pause control and ADR 0018 adds no author-facing pause command. Developer mode may expose Pause alongside Run, Step, checkpoint, restore, and debugger controls. Developer pause is tooling and does not establish player-initiated pause semantics.

Visibility changes are not a Playroom pause, and a closed Playroom's absence does not consume scene time; see
[Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time).

### Checkpoint and event requirements

Implementation must preserve ADR 0015 and ADR 0016:

- plans, pending interaction data, captured pacing settings, deadlines, and skip policy are JSON-safe;
- source expressions and deterministic RNG choices are not reevaluated after waiting or restore;
- restore reads no clock and silently completes nothing;
- the Playroom application submits explicit time observations and typed completions;
- action/output events remain typed and sequenced;
- duplicate delivery is idempotent through bounded settlement replay;
- settlement and continuation remain separate inspectable runtime boundaries;
- every required plan, snapshot, and checkpoint schema change is explicitly versioned before implementation merge.

The selected behavior is fully lowered into the instruction plan. No package or library identity lookup is added to plan/checkpoint data, restore does not select an implicit latest implementation, and no migration is included.

## Owner-resolved future runtime semantics

These owner decisions are independent of final Playroom visual tuning but are not implemented capability or accepted
author-facing syntax. Exact schemas and APIs remain future work.

### Long-lived Standard controls

The later long-lived Standard control family uses these runtime semantics independently of final Playroom presentation:

- a stateful toggle/select owns one authoritative serializable control value; script polling and programmatic updates
  use that same value rather than an automatically synchronized second ordinary variable;
- an accepted user value change commits before an optional handler runs, and a handler failure is an ordinary runtime
  error rather than a rollback of the committed value;
- status/progress items are non-interactive output state that may be updated or removed;
- control handlers run one at a time at deterministic runtime boundaries and may use ordinary blocking TeaseScript
  behavior; the interrupted script path does not execute in parallel, while existing audio/video continues unless the
  handler explicitly changes it;
- queued control events are revalidated before execution; an event from a removed, disabled/inert, or otherwise
  invalidated originating control is stale and is discarded rather than executed; and
- canonical event/history provenance distinguishes user control actions from programmatic control updates. Visible
  transcript/history presentation is Playroom-owned.

Controls persist until explicit removal or owning-lifecycle cleanup. Exact action/schema representation, persistence
binding, Standard Library API names, author syntax, and Playroom busy/history presentation remain open or owned elsewhere.
This section does not supersede accepted V30 permanent-button syntax or presentation semantics; any conflict with that
accepted language baseline requires an accepted syntax/ADR update.

## Accepted resumable pending-action model

ADR 0016 accepts this conceptual snapshot state:

```text
status:
    ready | running | waiting | halted | failed

currentSessionTimeMs:
    finite non-negative number

foregroundAction:
    PendingAction | null

backgroundActions:
    PendingAction[]

nextActionId:
    positive safe integer

lastSettlement:
    ActionSettlement | null
```

A valid current `waiting` snapshot contains exactly one active foreground delay, interaction, `chatPacingGate`,
`mediaPlayback`, `storageWrite`, `capture`, `fileStore`, or `lock` wait. Non-waiting states contain no active foreground
action. `backgroundActions` may contain timer, media, and permanent button actions.

The shared timer and media interrupt state may retain one inert suspended foreground delay, interaction, reading time,
media wait, or lock `ask` step. Its ownership, settlement, and restore rules are defined under
[Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time) and [Stage image and media playback](TIME-AND-MEDIA.md#stage-image-and-media-playback).

Blocking `wait` and `timer` use the foreground-delay path. `wait` is hidden; `timer` carries `visible`, `mystery`, or
`hidden` display and an evaluated label. Durations follow specification
[§27](../specifications/accepted-syntaxes-v30.md#27-timers). A range is drawn once, in whole units of its unit, when the
delay starts, and restore preserves the draw.

Delay timing runs on the persisted scene coordinate. Due and suspended delays
follow the ordering and preempt-and-resume rules under [Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time).
Playrooms present visible and mystery delays.

An interaction retains its kind, ownership depths, call-frame identity,
destination/result domain, Standard chat target, optional requesting speaker ID, validated UI payload, and request
sequence. A waiting result destination must still be absent. Successful interaction completion commits the canonical
typed value directly into that destination and leaves the snapshot at the local compiler-defined continuation. Every persisted interaction instruction, UI/accessibility/option shape,
action, settlement, and snapshot field has an exact supported shape.

`currentSessionTimeMs` is canonical runtime state. It preserves the nondecreasing session coordinate across checkpoint and restore. A fresh snapshot receives a validated initial coordinate; deterministic tests may use `0`.

A blocking instruction evaluates its arguments, stores a complete JSON-safe action and continuation, advances to
`waiting`, emits `actionRequested`, and stops. A validated replayable completion stores its result and bounded
`lastSettlement`, removes the matching action, emits `actionCompleted`, and leaves continuation or handler execution to
the next runtime entry. Timer lifecycle transitions and a media wait that ends while a block suspends it emit completion
events without replacing `lastSettlement`; see [Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time).

`wait 0 s` is deliberately immediate: its duration expression is still evaluated, but it allocates no action ID, creates no pending action or settlement, and emits neither action event. The next source instruction runs normally. A positive wait settles with `actionCompleted`, and the following runtime entry continues at the next instruction. Re-entering an already halted snapshot emits no further event.

A duplicate delivery matching `lastSettlement` returns the same immutable canonical recorded settlement without another
write, event, RNG advance, handler, or continuation. `lastSettlement` is bounded replay/idempotency data only: it does
not own an expression temporary, prevent destination reuse, or block a later action. A newer replayable settlement may
replace it after the interaction result has already been atomically committed; the ordinary runtime value remains valid
independently. Each delay settlement retains owning and continuation instruction positions.

Completion lookup checks active foreground/background actions and suspended foreground identity before settlement
replay or stale/unknown classification. A completion targeting an interrupted action returns `suspendedAction`
without mutation. Otherwise, an inactive ID matching `lastSettlement` is `alreadySettled`, an issued inactive ID is
`staleAction`, and an unissued ID is `unknownAction`.

Running countdown actions store an absolute deadline on the scene-time coordinate; paused timers retain remaining
round time instead. Media playback uses progress observations instead; see
[Stage image and media playback](TIME-AND-MEDIA.md#stage-image-and-media-playback). The runtime does not read browser or operating-system clocks directly. The Playroom maps monotonic elapsed
deltas onto the session coordinate, schedules wake-ups, and submits validated observations; tests use a fake clock and
never sleep in real time.

A snapshot carries two coordinates: `observedSessionTimeMs`, the latest observed time, and `currentSessionTimeMs`, the
scene time at which execution stands. A time observation updates the snapshot atomically:

```text
snapshot.observedSessionTimeMs = max(snapshot.observedSessionTimeMs, suppliedNow)
unless the session has failed:
  settle due work in (scene time, phase, action ID) order, advancing currentSessionTimeMs toward observedSessionTimeMs
```

Scene time stands behind the observed time only while the script, a timer expiry block, or a media cue
block can execute; once execution
waits or ends, catch-up continues and both coordinates are equal again. A failed session is terminal: later
observations record the observed time but settle nothing and leave scene time unchanged. Catch-up is defined under
[Timers and scene time](TIME-AND-MEDIA.md#timers-and-scene-time). No checkpoint may contain due-action processing performed against a
newer time than its `currentSessionTimeMs`; a checkpoint taken while catch-up is held keeps both coordinates and the
pending work.

Blocking `wait` and `timer`, foreground interactions, pacing gates, and asynchronous timers share ADR 0016 action,
identity, observation, event, and checkpoint infrastructure. Their timer-specific composition is defined [below](TIME-AND-MEDIA.md#timers-and-scene-time).

## Image input

`askImage(...)` implements the image input of specification
[§20](../specifications/accepted-syntaxes-v30.md#image-input). It is a reserved call like `takePhoto()`: not a builtin
(`TSV028` as a value, `TSV032` in a parameter default). It takes its message, the question, first, positionally or as
`message:`, then `hint:`, `allowCamera:` and `allowFile:` (both `true` by default), `allowSkip:` (`false` by default),
and `types:` and `mime:`, non-empty lists of extensions
such as `".png"` and image MIME types such as `"image/png"`; `invalidMessage:` and `invalidLlmInstruction:` are not
supported yet (`TSV022`). The compiler checks written values (`TSV043`, also for both sources written `false`). The
call's type is `string`, or `string?` unless `allowSkip:` is left out or written as the literal `false`.
Computed arguments are evaluated once, in source order, into one prepared request that the runtime checks when the
request opens: a source or filter value it cannot use, or both sources off, fails with `TSR052`, and the question and
hint must be showable text like an input hint. Like a basic ask, it says its question, read from the prepared request
with `prepareSayText` and `field: true`, after the arguments and before the request opens. Plan validation rejects an
unlowered call.

It is a mandatory `image` interaction with result domain `string`. Its UI carries `question`, `hint`, `allowCamera`,
`allowFile`, `allowSkip`, `types`, and `mime` (`null` without a filter); the Playroom shows the hint as the composer's help
and its own controls under the question ([playroom-ui/ANSWER-AND-USE-DIALOGS.md](../ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation)); while it waits, its request temporary keeps that
request, so restore
checks the pending action against it. The host answers through `completeAction`:

```text
{ actionId, actionKind: "interaction", interactionKind: "image", payload: { kind: "image", reference } }
```

The reference is accepted only when `ActionCompletionOptions.capturedMedia.holds(reference, "image")` vouches for it.
A request whose UI has `allowSkip: true` also takes `payload: { kind: "skip" }`; any other answer leaves the request
waiting. The host applies `types` and `mime` before it stores an image; the engine sees only the reference. The result
is the reference, with the player transcript `Image`, or `null` for a skip, with the transcript `Skip`; the settlement
and a result handoff of `null` are valid only for a request that allowed skipping. Like other interactions the request
may be interrupted by a timer expiry block,
survives checkpoint and restore, and replays a repeated completion as `alreadySettled`. The Playroom stores a chosen
image or a photo taken for the request as session media with the lifecycle of a `takePhoto()` photo; see
[Playroom UI](../ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md#foreground-interaction-presentation) for its file and camera routes.

The Playroom requests the session camera as [the security model](../SECURITY.md#accepted-pending-action-boundary)
states; a camera failure does not stop the start. It answers each capture once from the open stream, and delivers the answer until the runtime settles it. Captured
photos are session media; a
save stores the photos its value references durably before the value is persisted
(`player/media/captured-media-persistence.ts`); when that fails, the host acknowledges the `storageWrite` as `failed`, so the
previous value is kept as for any failed persistent write. Media no saved value references, nor a session the Playroom
keeps for a reload ([Session start](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)), is reclaimed opportunistically
when a Playroom opens while no Playroom of the same scope is live in any tab (Web Locks) and the saved values can be read (a
value its store cannot read counts as gone, with its media); without Web Locks it is not reclaimed, and while a Playroom
lives nothing is deleted.

## Forms

A form is the `form` interaction of [V30 §20](../specifications/accepted-syntaxes-v30.md#forms): one pending action whose
fields the player edits until submitting. It is always prepared: after the requesting speaker, `askForm` evaluates its
question and named arguments once, in written order, into one request temporary (`message`, `fields`, an object or
dict, and optional `hint`, `submit`, and `outro`), says the question from it like a basic ask, and opens the form.
`askBooleans`, an ask in both forms like `askForm`, lowers the same way with its `message`, `texts`, `defaults` (its
`prefill:` list), and `cancel` as the request and the `booleanList` shape; plan validation rejects an unlowered
`askBooleans` call. The prepared UI carries the result `shape`: `object` with the `numericKinds` of named fields, `dict`
with one `numericKind` or `null`, `booleanList`, or `unknown` when the compiler cannot tell whether `fields` is an object
or a dict, as for an untyped parameter: such a form opens with the shape of the value, without number kinds or answer
types. A runtime number does not record whether it is an `integer` or a `number`, so the compiler supplies the
kind for a field whose number gives its kind; a field without one needs `type:`. The shape also carries the answer type
the compiler gave each named field (`answers`), or every dict field (`answer`, `null` for any), as a type plan; when the
form opens, each field's possible answers (a toggle's states, each cycle option, a value of a typed field's kind, and
`null` for an optional one) must fit it, or the form fails with `TSR058` naming the field. A computed descriptor may hold
properties its type does not show, so this check keeps every answer within the type the script relies on. When the form opens, the runtime builds and checks every
field in order (an invalid one fails, mostly with `TSR052`, and the message names it), and the request temporary then
holds the canonical definition. As it opens, the asking
speaker says the fields' descriptions and the outro in one `say` event with prose presentation, a line
`<label>: <description>` per described field and the outro as the last paragraph, before `actionRequested`; a
description is text shown as `say` shows it, and nothing is said without either. The compiler's type check gives the
result its type: a property per field, typed by the field's start or written descriptor, or for a dict of fields a dict
of the answer type its values give every field, or of the generic answer union when that kind is not known.

The action's UI is the definition: `shape`, `fields`, `hint`, `submit`, and `cancel` (a button, or `null` when the
form must be submitted). A field has a unique `id` (the property
name or dict key; `askBooleans` numbers its fields `0`, `1`, ...), a `text` label, a `kind` (`boolean`, `cycle`,
`integer`, `number`, `text`, `date`, `time`, or `datetime`), and an optional `background`. A toggle has `options`,
`null` or one `false` and one `true` choice option; a cycle has non-null `options` of one type; a typed field has
`optional`, `min`, `max` (numbers only), and `hint`. The action's `form` holds the answers: `values`, per field a
toggle's boolean, a cycle's option index, or a typed value or `null`, and `editor`, the field being edited with its raw
text, or `null`. Raw text such as `-` or `1e` is a valid draft, not an answer.

`updateInteraction` edits the foreground form, or an `importText`'s draft (`interactionKind: "import"`,
`update: { kind: "draft", text }`), without settling it:

```text
{ actionId, actionKind: "interaction", interactionKind: "form", update }
update: { kind: "select", fieldId, optionIndex }  // a toggle (false at 0, true at 1 without options) or cycle option
      | { kind: "edit", fieldId }                  // open a typed field with its value as text
      | { kind: "draft", fieldId, text }           // the text of the field being edited
      | { kind: "commit", fieldId }                // check the text; blank unsets an optional field
      | { kind: "clear", fieldId }                 // unset an optional field
      | { kind: "dismiss", fieldId }               // drop the text being edited
```

Every edit is absolute, so a repeat changes nothing and returns `unchanged`. Opening, selecting, or clearing another
field first commits the text being edited; invalid text, also blank text for a required field, refuses the edit. A
refused or malformed edit returns `invalidPayload` with a message and changes nothing. An edit keeps the
action, its continuation, and its destination; it publishes no event, records no settlement, uses no randomness, and
does not run the script. The Playroom sends the composer's text as `draft` shortly after typing pauses and before any
other edit of the form, so a checkpoint keeps the text being typed. A suspended form returns `suspendedAction`; otherwise the outcomes are those of
`completeAction`. Focus, caret, and other browser state stay outside canonical
state.

`completeAction` with `payload: { kind: "submit" }` commits the text being edited, requires a value for every required
field, and settles with the answers in field order: an object of properties, a dict of entries, or a list of booleans,
with `null` for an optional field without a value. The transcript is the plain text of the summary of every field
([V30](../specifications/accepted-syntaxes-v30.md#forms)), with a date or time answer in the player's presentation at
completion, as a date or time ask's line is; answers too long for one transcript line are refused. The text is built
from the form's state, which tells cycle options with the same value apart. The settlement records that too, as
`shownOptions`: for each field the position of the option a cycle showed, else `null`, and `null` as a whole for a form
that returned `null`; and, as `temporalPresentation`, the presentation the answers were shown in, `null` for a form that
sent none. The Playroom rebuilds the per-line summary from the settlement's definition, result, shown options, and
presentation, so a later capture does not change it. A refusal leaves the form open.
A form with `timeout` and `onTimeout` carries its limit in its UI as `timeout: { milliseconds, onTimeout }` and as the
action's `timeoutMs`; like a button's timeout, reaching `createdAtMs + pausedMs + timeoutMs` is a time settlement
(`timedOut`, no transcript) whose result is the answers as they stand, without the draft, or `null`.
`completeAction` with `payload: { kind: "cancel" }` cancels a form that has a cancel button, also while text that is
not an answer is being edited: it drops every edit and settles with `null` and the cancel button's text as the
transcript.

## Message handles

A `say` used as a value ([V30 §37](../specifications/accepted-syntaxes-v30.md#updatable-messages)) lowers to a `say`
instruction with a `destinationTemporary`: it puts a message handle there as its message is shown. While the `say`
then waits for its own reading time, that handle stays in place.
A handle is `{ kind: "messageHandle", messageId }`, the sequence of the message's `say` event. Every copy names the
same message, `==` compares that identity, and `say` shows the handle as `<message N>`; it has no scalar text.
N counts every event before the message, developer warnings among them, so its
value is no promise, and a message that shows a handle paces by that shown text. Like other runtime identities, host
values, built-in results, and stored values cannot hold one, and `save` refuses one with `TSV043`.

`RuntimeSnapshot.liveMessages` holds `{ messageId, sourceText }` in ascending ID order: the markup source of the current
text of each message that a handle in the state reaches through the roots of runtime identities (scopes, retained scopes, globals, speaker properties, `for` sources, temporaries, and each call frame's saved
temporaries and the supplied arguments it has not bound yet).
Before it returns, every public operation drops the records no handle reaches; a handle to such a message cannot
appear again, so where an operation boundary falls does not change the state. Restore emits, sweeps, and observes nothing.

Reading `.text` returns the source. Assigning it takes text (`TSV041` otherwise); another property fails with `TSV043`
or, read, `TSR017`, and a handle without a record with `TSR053`, all before anything changes. The same text again
changes nothing. Different text is parsed whole, emitted as a `messageUpdated` event (`messageId`, parsed `content`,
visible `text`, and the write's `span`), and becomes the record. A text write starts no reading time of its own.

`remove()` (#836) takes no arguments (`TSR028`), and another method fails with `TSR016`. It emits a `messageRemoved`
event (`messageId` and the call's `span`) and marks the record `removed: true`; it starts no reading time, and the
message's own reading time has always ended by then, since its handle exists only after it. A removed message keeps
its record while a handle reaches it: `.text` still reads its last source, a text write changes nothing and reports
developer warning `TSW010`, and `remove()` again does nothing, as a stopped timer or a removed permanent button does.

The debug trace keys a message's text by its ID and indexes each change, and a removal, as the output record of its
event; `recentMessages` lists the messages it has records of most recently, each once by its latest record. A reference
prepared through `.text` keeps the text read then, as for a text variable.
