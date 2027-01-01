# ADR 0018: First Standard Library POC contract

**Status:** Accepted  
**Issue:** #75

## Context

ADR 0017 accepts the boundary between deterministic engine primitives, the public Platform Standard Library, package libraries, and privileged platform adapters. ADR 0016 accepts one shared resumable pending-action model. Issue #66 implemented its first vertical slice as compiler-owned blocking `wait`. Issue #74 implemented exact opaque library identities and deterministic TypeScript metadata tooling, but deliberately did not add `.tease` linkage, runtime library execution, Standard Library APIs, or checkpoint library data.

The next POC needs one implementation contract for ordinary chat output and basic foreground interactions. It must not introduce separate state machines, suspended TypeScript calls, an implicit latest library, a final package format, or a second runtime model.

The owner explicitly extended the issue discussion to decide that the normal Playroom application has no player-facing pause control. This does not decide browser-unavailability, reload, reconnect, device-sleep, or server-authoritative time policy.

This ADR was accepted as documentation and design. Its generic foreground-interaction runtime is now partially implemented. The implementation uses an owner-approved short canonical result handoff: completion atomically commits a typed result into prepared ordinary runtime state and records one nullable single-use authority until the first canonical consume, transfer, return, discard, or exit instruction succeeds. The record is then removed immediately, while bounded `lastSettlement` remains replay data only. This implementation choice preserves the ADR's typed completion, event ordering, checkpoint, restore, and later-normal-entry requirements without restoring a long-lived lifecycle or whole-plan liveness analysis.

## Decision summary

1. The first blocking Standard Library implementation slice is `showButton`, `askText`, `askNumber`, and `askChoice`.
2. All four helpers use one generic typed foreground-interaction primitive.
3. `say` plus deterministic smart autoplay is the next implementation slice after those interactions.
4. Compiler-owned `wait` remains a core path and is not wrapped by the Standard Library in this POC.
5. Camera, files, media, background timers, persistence, custom UI, and LLM interpretation are excluded.
6. The Platform Standard Library is an automatic default prelude. Its selected names are directly callable, protected from ordinary script shadowing, and cannot be disabled or replaced in the first POC.
7. The selected resumable Standard Library behavior is fully lowered into versioned JSON-safe plan instructions. Restore never resolves against an implicit latest library.
8. The first POC uses one Standard chat target with stable optional speaker provenance. Broader involved-speaker and conversation identity remain deferred.
9. `askText`, `askNumber`, `askChoice`, and `showButton` are mandatory foreground interactions with no cancellation
   result. Timer interrupts may suspend them; handler `exit` discards the interrupted instruction without a value.
10. Interaction definitions and completions are bounded, typed, JSON-safe data. Over-limit data is rejected deterministically without truncation or partial state mutation.
11. The Standard Playroom application uses one focused chat composer for typed answers. Choice controls may render as
    buttons or a dropdown without changing semantics; `showButton` completes through its rendered button or exact
    visible-text composer submission.
12. Valid answers and choice/button activations become player-authored transcript messages. Exact unambiguous visible
    choice text may activate `askChoice`; exact visible button text may activate `showButton`, and so may Space in the
    empty composer, since its button is always preselected (owner decision on #512, 2026-10-08).
13. `say` uses account-configured smart autoplay by default, supports exact durations, `0 s`, and `instant`, and supports speaker defaults plus per-message `skippable` or `unskippable` overrides.
14. Every positive reading time is one ADR 0016 pending action, the foreground action: a paced `say` lasts its reading time, and the next statement runs after it, unless the player skips it (owner decision on #829, 2026-10-11).
15. A skippable pacing gate may be completed by a primary click or tap on a message, its speaker avatar, Playroom background, or other unused Playroom space (owner decision, 2026-10-14), or by Space while the focused composer is empty. Skip completes only the pacing gate.
16. The normal Playroom application has no player-facing pause control. Developer mode may provide Run, Step, Pause, checkpoint, and debugger controls.
17. A later deterministic speaker-aware typing indicator is desired but excluded from this POC.

## Scope and sequencing

Implementation is split into two ordered slices.

### Slice A: basic foreground interactions

```text
showButton
askText
askNumber
askChoice
```

This slice establishes the generic interaction action, typed completion validation, checkpoint/restore behavior,
Standard UI reconstruction, transcript integration, and compact source forms.

### Slice B: `say` and smart autoplay

This slice composes author-facing pacing policy above minimal typed text output while preserving current visible output, speaker behavior, source evaluation order, deterministic RNG use, and checkpoint behavior.

The two slices share this contract but should remain separate implementation issues and pull requests when they can be reviewed independently.

## Standard Library availability and name ownership

The first POC Platform Standard Library is available without an explicit import. Ordinary `.tease` scripts call the selected names directly.

The selected Standard Library names are protected from ordinary declarations and accidental shadowing. Importing an unrelated package library may not silently replace them.

The first POC does not support:

- disabling the default Standard Library prelude;
- replacing Standard Library exports;
- package-local or published community-library import syntax;
- namespaces for the selected Standard Library names;
- how one community library names, versions, and resolves another (that it may use one is accepted, ADR 0017);
- a final manifest, lockfile, semver, or package identity format.

Those remain explicit later decisions. Alternatives must eventually be configured visibly rather than obtained through name collisions.

## Deterministic lowering and binding

All selected first-POC behavior is fully lowered during compilation into versioned JSON-safe engine instructions and data. No ordinary TypeScript call remains suspended while waiting for time or player input.

Consequences:

- a fresh session compiles against the then-current compatible compiler and Standard Library behavior;
- an existing session continues with its original immutable module and required runtime and library versions;
- a running or restored session does not update when the compiler or Standard Library later changes;
- account pacing settings captured for the session do not change during that session;
- a checkpoint holds state and those identities; restore gives a structured refusal for unavailable, incompatible or
  mismatched code or malformed state;
- no checkpoint migration is supported by this POC;
- issue #74's opaque library token and metadata shapes are not placed in plan/checkpoint data and do not become a permanent package format through this decision.

Later synchronous utility libraries may use exact runtime library binding where appropriate. That does not change the full-lowering choice for these resumable first-POC helpers.

## Source forms

### Speaker modifier

The selected interaction forms support an optional requesting speaker:

```tease
let answer = askText as mistress "What is your name?"
let amount = askNumber as mistress "How many?"
let choice = askChoice as mistress yes: "Yes", no: "No"
showButton as mistress "Ready"
```

Without `as`, the form uses the current contextual or default speaker. When no speaker is available, narrator/system provenance is represented without inventing a speaker.
[ADR 0032](0032-speakers-as-objects.md) decisions 4 and 5 replace this when #7203 builds them: a `speak as` block goes
before the default speaker, and a built-in speaker stands for "nobody chosen".

The speaker identifies who requested the answer or acknowledgement, and says the question of a basic ask
([questions and hints](#ask-questions-and-hints)). Other control text is not automatically emitted as a speaker chat
message.

### `askText`

```tease
let answer = askText
let answer = askText "What is your name?"
let answer = askText as mistress
let answer = askText as mistress "What is your name?", hint: "Type your name"
```

The optional text is the question, which the requesting speaker says in the chat; `hint:` is the field's help text
([questions and hints](#ask-questions-and-hints)).

Completion rules:

- normalize `CRLF` and standalone `CR` line endings to `LF`;
- otherwise preserve the submitted text exactly;
- do not automatically trim leading or trailing whitespace;
- do not change case or apply Unicode normalization;
- reject input consisting only of whitespace according to the engine's versioned whitespace classification;
- return the normalized `string` and use that same normalized text for the player-authored transcript message.

### `askNumber`

```tease
let amount = askNumber
let amount = askNumber "Enter a number"
let amount = askNumber as mistress
let amount = askNumber as mistress "Enter a number"
```

Completion rules:

- input is submitted as text and must contain no line break;
- leading and trailing whitespace is removed before parsing;
- the remaining text uses the accepted TeaseScript decimal and scientific-number forms, including an optional unary `+` or `-`;
- locale decimal commas, thousands separators, units, and natural-language number phrases are not accepted by the deterministic first POC;
- the parsed result must be finite;
- negative zero is returned as canonical numeric `0`;
- the function returns `number`;
- the player-authored transcript preserves the trimmed submitted number text rather than reformatting it with JavaScript number-to-string conversion.

The first POC adds no minimum, maximum, or other domain-range parameters. Authors perform domain validation explicitly
after completion; `askInteger` below is the whole-number counterpart.

### `askInteger`

Owner-approved extension (2026-10-04, #539): `askInteger` copies the compact `askNumber` forms, including `as speaker`,
the question, `prefill:`, and `hint:`, and returns `integer`.

```tease
let count = askInteger "How many repetitions?"
let count = askInteger as mistress "How many?", prefill: 10
```

An answer is whole-number notation only: an optional sign, then digits, with surrounding whitespace removed and within
the safe integer range. `2.5`, `2.0`, and `1e3` are rejected like any other invalid answer, with the
[V30 message](../specifications/accepted-syntaxes-v30.md#20-input-functions) "That is wrong. I asked for a whole number.".
Negative zero returns `0`, and the transcript keeps the trimmed submitted text. The engine runs it as a `number`
interaction whose UI only accepts whole numbers, so completion, prefill, checkpoint, and settlement rules are those of
`askNumber`. The Playroom offers a numeric keyboard.

### `askDate`, `askTime`, and `askDateTime`

Owner-approved extension (2026-10-04, #532): `askDate`, `askTime`, and `askDateTime` copy the compact `askNumber`
forms, including `as speaker`, the question, `prefill:`, and `hint:`, and return `date`, `time`, and `datetime`.

```tease
let day = askDate "Which day?"
let start = askTime as mistress "What time?", prefill: toTime("20:00")
```

The Playroom shows the browser's date, time, or date-and-time control, which submits strict ISO text
([V30 §35](../specifications/accepted-syntaxes-v30.md#35-date-time-and-durations)); surrounding whitespace is
removed. A local time that the player's zone skips is a valid answer, because local values have no zone. Any other
text is rejected with "That is wrong. I asked for a date." (a time, a date and time). The transcript shows the answer
in the player's presentation, as `say` shows the value. A prefill of the asked kind fills the control with its ISO
text; text must be converted first, as in `prefill: toDate("2026-10-04")`.

### Prefilled answers

Owner-approved extension (2026-10-04, #510): `askText` and `askNumber` accept a named `prefill:` answer after the
question or without one; it was named `default:` until the owner decision of 2026-10-08 (#512), and that earlier name
is a compile error that names the fix. It follows the general
[prefill rules](../specifications/accepted-syntaxes-v30.md#prefilled-answers): an editable prefill that the player
still submits, never a fallback for a cleared field.

```tease
let name = askText "Your name?", prefill: "Ada"
let minutes = askNumber as mistress "Corner time?", prefill: cornerBase + playerLevel
let name = askText prefill: player.name
```

The prefill is evaluated once, after the question and in written order with `hint:`. Its prefill text is captured with
the active interaction and survives checkpoint save/restore without re-evaluating author expressions. An `askNumber`
prefill fills in the shortest number text that reads back as the same number, such as `2.5e-7`, with `-0` shown as `0`,
so submitting it unchanged returns that number.

Inside an object literal or call arguments, `prefill:` and `hint:` bind to the nearest compact ask:
`{ answer: askText "Name?", prefill: "Ada" }` prefills the field. Write `{ answer: askText("Name?"), prefill: "Ada" }`
or `{ answer: (askText "Name?"), prefill: "Ada" }` for an object property named `prefill`.

### Parenthesized basic asks

Owner decision (2026-10-05, #627): `askText`, `askNumber`, `askInteger`, `askDate`, `askTime`, and `askDateTime` also
take their compact arguments inside parentheses, as V30 §20 writes them. Both forms give the same interaction:
`askText()` is `askText`, and `askText as mistress ("Type here", prefill: "Ada")` is
`askText as mistress "Type here", prefill: "Ada"`. The speaker clause stays before the parentheses, and the `)` ends the
ask inside a larger expression. The parentheses accept only the optional question, `prefill:`, and `hint:`.

### Ask questions and hints

Owner decision (2026-10-05, #627), superseding the earlier rule that the optional text of a basic ask is only field
text and not a transcript question: one ask is one complete author action. Its text is the question, which the
requesting speaker says in the chat before the field opens; `hint:` is help shown in the field only.

```tease
let name = askText as mistress "What is your name?", prefill: "Ada", hint: "Type your name"
let count = askInteger("How many?", prefill: 3)
let day = askDate hint: "Pick a day"
```

- The requesting speaker is captured first, then the question, `prefill:`, and `hint:` are evaluated once, the options
  in the order they are written. A prefill that asks itself therefore asks first. Then the question is said and the
  field opens. The question and the field have the same speaker; a nested ask without `as` uses the default speaker,
  as before.
  [ADR 0032](0032-speakers-as-objects.md) decision 5 replaces this last rule when #7203 builds it: a `speak as` block
  goes before the default speaker.
- The question is said as by `say`, with its markup and interpolation but with no reading time of its own (owner
  decision on #829, 2026-10-11): like any statement it waits for the reading time of earlier paced output, and the
  field opens together with it. It accepts the values a field text accepts, so a list is an error
  (`TSV040`, or `TSR021` at runtime) rather than shown notation.
- Without a question nothing is said; an explicit empty question is said like `say ""`.
- The question is said once. A refused answer, a timer or button block that interrupts the field, and a restored
  checkpoint show the open field again without saying the question again. Running the ask again, as in a loop, asks
  again.
- `askImage(...)` follows the same rule (Owner decision, 2026-10-05): its message, positional or `message:`, is the
  question, and `hint:` is the composer's help text.
- The question may be shown as `say` shows a message (owner decision on #832, 2026-10-11): `bubble(options)` or
  `prose(options)` after `as speaker` and before the question, as in `askText prose "Your name?"`, with the options of
  `say`, evaluated once before the question. Without one, the speaker's mode applies, a bubble by default. A mode needs
  a question ([V30 §20](../specifications/accepted-syntaxes-v30.md#20-input-functions)).
- `hint:` keeps the field-text rules above: without it the field uses its localized default, and an explicit empty
  hint shows none while the control keeps its accessible name. In a text or number field the hint shows only while the
  field is empty, so a prefill usually hides it; a date or time control shows it beside the control, also with a
  prefill. Examples write `prefill:` first. Neither the question nor the hint becomes the
  accessible name.

### `askChoice`

`askChoice` is the author-facing TeaseScript construct. `choice` is the noun used for the internal interaction/action kind and for an individual choice group.
It was named `choose` until the owner decision of 2026-10-11 (#830), so that every request that waits for the player's
answer starts with `ask`; that earlier name is a compile error that names the fix.

Each option shows one button, or one per element when the option is a list or a set and one per entry when it is a dict,
and `askChoice` returns the selected button's value, for a dict's button its key. A value may be written before the `:`
of any other option; an option without one returns itself, with its own type:

```tease
let result = askChoice "Bratty", "Very submissive"
let result = askChoice as mistress "Bratty", "Very submissive"
let result = askChoice bratty: "Bratty", submissive: "Very submissive"
let result = askChoice as mistress first: "Mystery", second: "Mystery"
let result = askChoice 1: "Open the door", 2: "Walk away"
let result = askChoice true: "Sure!", false: "No, thanks"
let result = askChoice back: "Back", offenses, "Corner"
```

[V30 §19](../specifications/accepted-syntaxes-v30.md#19-choices) defines options, values, list options, and choice
objects (owner decisions on #511). Interaction rules:

- all compact options belong to one statement;
- options are comma-separated;
- identifiers, finite numeric literals, `true` and `false` are supported as values before `:`;
- they may be mixed; values of different types are kept only by a place declared with a union type ([V30
  §19](../specifications/accepted-syntaxes-v30.md#19-choices));
- buttons may repeat values and visible text because selecting a rendered control identifies one button;
- manually submitted text uses exact visible-text matching without trimming, case folding, locale matching, or Unicode normalization;
- when repeated visible text makes manual submission ambiguous, the typed attempt is invalid and the player must select a rendered control;
- fuzzy or natural-language matching is not part of deterministic completion;
- a `prefill:` after the options preselects the first button with that value (owner decision on #512, 2026-10-08;
  [V30 §19](../specifications/accepted-syntaxes-v30.md#preselected-button)): it is marked and Space activates it, but
  it is never chosen by itself.

A button or dropdown selection submits the selected button's position to the engine. The engine validates it against the active action, derives the canonical visible text from the stored choice option, writes that visible text as the player-authored transcript message, and returns that button's value to the script. The Playroom application does not supply an independent canonical transcript string.

This compact syntax supersedes the V30 split between `{...}` choice bodies with values and `[...]` choice bodies without. The question itself is `message:`, the one text by itself, as in `askChoice "Ready?"`, or a preceding `say` (see the amendment below).

**Amendment (#1111; Owner decisions, 2026-10-13 and 2026-11-29):** `askChoice` gains a question, default yes/no buttons
and greyed-out buttons, and replaces the earlier `askBoolean`; `askChoices` replaces the earlier `askBooleans` ([V30
§20](../specifications/accepted-syntaxes-v30.md#askchoice-questions-askchoices-and-greyed-out-buttons)). All but the
greyed-out buttons is implemented.

**Amendment (owner, 30 December 2026), accepted and not yet implemented.** Dutch in quotation marks is the owner's own
wording (speech to text); *(Told)* marks what their assistant told them.

- **`askChoices` is to be built now** (#1111): "Ik wil dat ask choices ook gebouwd gaat worden. Dat staat al maanden
  stil." ("I want ask choices to be built too. It has stood still for months.")
- **All buttons keep the same features** (#1111). They see the advantage of one place that has every feature, "dus dat
  de features niet uit elkaar gaan lopen" ("so that the features do not drift apart"), and *(Told)* it was passed on as
  their wish. They did drift apart before, as with a background colour that some had and others had not; `showButton`
  and `showPermanentButton` are easily forgotten there, and count too. Whether one ask should carry the others
  underneath they left as a question. *(Told)* How it is made inside is for the agents to decide, and a creator keeps
  three names, `askChoice`, `askChoices` and `askForm`, since they work differently.
- **What a creator puts in a choice comes back,** at `askChoice`, `askChoices` and `askForm`, also an entry of an enum
  ([ADR 0041](0041-enums.md)) or a thing of a class ([ADR 0038](0038-how-a-class-is-written-and-extended.md)): "Ja, bij
  die alle drie wil ik dat wel kunnen doen, ja." ("Yes, I do want to be able to do that at all three, yes.") Not built:
  #1111, with #9514 and #9459.
- **A field of `askForm` with options may give values of different kinds, and `null`,** as `askChoice` does (#1111): "In
  ieder geval ook verschillende waarden." ("In any case different values too.") On `null` they thought aloud first, and
  agreed on a condition: an ordinary choice forces the player to choose, "want anders moet je weer voor 0 gaan checken"
  ("for otherwise you have to check for `null` again"; "0" is how speech to text writes `null`). *(Told)* So `null`
  comes only where the creator put it in an option, such as "You decide". It replaces "whose values are not `null` and
  share one type" in V30 §20.
- **A form's field with more than two options opens a list that is attached to the field** (#9554, built). They chose it
  from three that they could try, the form as it is, this list, and a row above the form: "Ik vind list attached to the
  field ook het mooist." ("I too find list attached to the field the nicest.") With ten options, pressing on to the
  right one is tiresome.
  - Pressing an option sets it and closes the list. The list does not cover the field's own button, and another press on
    that button takes the next option, so that a shortcut pressed a few times gets there too. That is how they described
    it themselves. *(Told)* That a second press does not close the list, and that a long one covers part of the form,
    were put to them with the prototype; they said nothing on either.
  - With two options one press stays enough: a list is pointless there.
  - A number, a name or a day stays as it is: press the field, and type in the composer. That may still change later.
  - A key for each option, where there are fewer than ten, was a thought of theirs.
- **`message:` keeps its name:** a creator can also tell the player to choose, and does not always ask.

### Authored button backgrounds

Owner-approved extension (2026-09-21): each choice may use `{ text: expression, background: colour }` instead of
its ordinary text expression. `text` is required; `background` is optional. Options with and without a value before `:`
retain their existing selection, typed-match, return-value and transcript semantics. Object properties and options
evaluate in source order. A computed object follows the same shape; unknown properties are rejected. Since #511 the
object may also carry `value` ([V30 §19](../specifications/accepted-syntaxes-v30.md#19-choices)).

```tease
let result = askChoice coast: { text: "Stay by the water", background: "seagreen" },
  lights: { text: "Follow the lights", background: "gold" }, sunset: "Wait for sunset"
showButton "Continue", background: "hsl(155 55% 35%)"
```

`background` accepts the shared [opaque authored CSS colours](../specifications/accepted-syntaxes-v30.md#authored-colours).
Invalid statically known colours fail compilation; invalid computed colours fail the interaction before it is published. Omission uses the
Playroom theme. The Playroom derives readable text and the approved button material from this base colour; this extension
adds no authored text-colour or disabled syntax (`disabled:` comes with the amendment above). The normalized background
is captured with the active interaction and survives checkpoint save/restore without re-evaluating author expressions.

**Amendment (#1111; Owner decision, 2026-12-30):** every button a script shows has the same features. So
`showPermanentButton` takes `background:` too, and `showButton` and `showPermanentButton` take a button object
`{ text, background? }` in place of their text
([V30 §28](../specifications/accepted-syntaxes-v30.md#28-permanent-buttons)).

### `showButton`

```tease
showButton "Continue"
showButton as mistress "Ready"
let elapsed = showButton "Continue", timeout: 30 s
```

The form displays one blocking button and has no cancellation path. It is the one-option form of the same Standard
foreground-control vocabulary as `askChoice`. The player activates it by clicking/tapping the rendered button,
submitting its exact non-empty stored visible text in the composer, or Space in the empty focused composer, since its
button is always preselected. Other text and a click/tap on unrelated blank Playroom space do not activate `showButton`.
Typed matching does not trim, fold case, or normalize Unicode.

The engine derives the canonical player-authored transcript text from the stored button label; the Playroom application
does not provide replacement transcript text.

Owner-approved extension (2026-10-04, #531): a named `timeout:` sets the
[V30 timeout](../specifications/accepted-syntaxes-v30.md#21-blocking-button), and `showButton` used as a value returns
the elapsed waiting time as a `duration`; as a statement its result is ignored. `background:` and `timeout:` follow
the button text in either order, at most once each, and evaluate in source order. As for `prefill:`, they bind to the
nearest `showButton` inside an object literal or call arguments. The timeout is evaluated once, before the button
appears; the button captures its start and timeout in scene time, and checkpoint save/restore re-evaluates nothing.

Reaching the timeout is normal completion, not cancellation: the button disappears without a player transcript
message, and the result equals the timeout. A timer, media, or button block that suspends the button keeps it inert,
and its timeout stands still: after a normal return the button has the time it had left, and its elapsed result leaves
out the time the block ran (owner decision on #829, 2026-10-11).

### `say`

The compact grammar is:

```text
say [as speaker] [skippable | unskippable] text [, pacing]
```

Examples:

```tease
say "Normal smart autoplay"
say as mistress "Normal smart autoplay"
say unskippable "Read every word."
say as mistress skippable "You have seen this before."
say "Exactly five seconds", 5 s
say as mistress unskippable "Wait five seconds before the next message.", 5 s
say "Immediate", 0 s
say "Immediate", instant
```

Pacing values mean:

- omitted: account-configured smart autoplay;
- positive exact duration: exact pacing gate; fractional seconds such as `1.5 s` are permitted;
- `0 s`: immediate output with no resulting gate;
- `instant`: readable alias for `0 s`;
- a number without a unit: compile error that names the fix ([ADR 0026](0026-unified-time-semantics.md#8-explicit-units-for-time-quantities));
- negative, non-finite, calendar, unsupported-magnitude, or deadline-overflow values: structured error before partial
  gate creation.

`0 s` and `instant` show the message with no reading time of its own; like every statement, they run only after the reading time of an earlier paced message (owner decision on #829, 2026-10-11).

## Interaction data boundaries

Interaction definitions, Standard UI payloads, choice collections, text completions, and host messages must satisfy
their versioned shape and representation contracts plus any interaction-specific platform bounds justified under
ADR 0019. They do not inherit generic plan/snapshot/checkpoint capture depth or validation-work limits merely because
the same capture or validation helpers observe those dimensions.

ADR 0018 defines no separate product-facing character counts for `askText`, hints, buttons, or choices. Any retained
hard limit must satisfy ADR 0019; tests verify, not justify, its boundary.

Required behavior is fixed:

- no silent truncation, clamping, or partial collection acceptance;
- author data that violates an applicable interaction or representation limit fails compilation or plan validation as
  appropriate;
- completion data that violates an applicable interaction or representation limit receives a structured rejection;
- an invalid or applicable-over-limit completion does not mutate the action, result, transcript, RNG, event sequence, or
  continuation;
- the same mandatory interaction remains active after a rejected player attempt.

Any retained interaction-specific technical limit protects a concrete rendering, storage, transport, representation, or
other boundary justified under ADR 0019. It is not a generic defense against local validation work and is not a
recommendation that ordinary UI labels should approach the technical maximum.

## Generic typed foreground interaction

The engine uses one discriminated foreground interaction family rather than independent pending-action machinery for each helper.

Conceptually each active interaction contains enough JSON-safe data for:

```text
kind: button | text | number | temporal | image | choice | form
stable action identity
owning and continuation instruction positions
scene time when it appeared, and a button's timeout when set
result destination when applicable
expected result type
validated Standard UI payload
allowed choice values and visible text when applicable
output target
optional requesting speaker identity
accessible-name data or localized default key
```

The engine owns action identity, active state, expected type, completion validation, result storage, transcript-result derivation, events, checkpoint/restore, idempotency, and structured rejection. The Standard Library and compiler own compact author syntax, defaults, presentation-oriented payload construction, and friendly diagnostics.

Completion messages conceptually contain only the data needed for the active kind:

```text
askText or askNumber:
    actionId
    submittedText

askChoice through typed input:
    actionId
    submittedText

askChoice control:
    actionId
    selected option position

showButton:
    actionId

form submission:
    actionId
```

A form ([V30 §20](../specifications/accepted-syntaxes-v30.md#forms); Owner decisions on #512, 2026-10-06) is the one
interaction whose state changes before it completes: its answers and the one draft being edited are part of the pending
action, and the host changes them only through validated, absolute, non-settling edits that name a field by its ID. An
edit publishes no event or transcript and does not resume the script; submission settles the form once with all its
answers ([`runtime/INTERACTIONS.md`](../runtime/INTERACTIONS.md#forms)).

Exact cross-origin property names remain a host-protocol decision. The semantic payload above is fixed.

A completion with a wrong action ID, wrong kind, invalid type, non-finite number, whitespace-only required text, unknown option position, unknown visible value, ambiguous typed choice, or over-limit payload does not mutate the action or continuation. The same interaction remains active and Standard UI provides localized validation feedback.

Retries are built into the interaction contract. An ordinary author does not need to write a retry loop merely because the player submitted invalid input.

## Mandatory completion and pause policy

`askText`, `askNumber`, `askChoice`, and `showButton` expose no public cancellation result (a form written with
`cancel:` is the exception: cancelling it returns `null`; see [V30 §20](../specifications/accepted-syntaxes-v30.md#forms)):

- they never complete with `null` as a cancellation result (`askChoice` returns `null` only as the value of a selected
  option);
- closing or hiding a control does not complete it;
- invalid input does not complete it;
- package exit or fatal runtime/Playroom failure is cleanup or failure, not an author-visible cancelled value;
- a `showButton` timeout is normal timeout completion, not cancellation.

Timer interrupts may suspend an interaction. Normal handler return restores it; handler `exit` discards the
interrupted action and source instruction without synthesizing a result or binding. See specification
[§27](../specifications/accepted-syntaxes-v30.md#27-timers) and
[`runtime/TIME-AND-MEDIA.md`](../runtime/TIME-AND-MEDIA.md#timers-and-scene-time).

The normal Playroom application has no player-facing pause control and TeaseScript gains no author-facing pause command through this decision. Developer mode may expose Pause alongside Run, Step, checkpoint, restore, and debugger controls. Developer pause is tooling and does not establish player-initiated pause semantics.

Reload or reconnect resumes validated saved state. Timer scene-time observation and restore rebasing are defined in
[`runtime/TIME-AND-MEDIA.md`](../runtime/TIME-AND-MEDIA.md#timers-and-scene-time); production host lifecycle and server
time integrity remain separate.

## Standard chat composer and choice presentation

The Standard Playroom application uses one fixed composer area at the bottom of the chat.

During a foreground interaction:

- the transcript remains visible;
- the existing composer remains enabled and becomes the answer field;
- choice and button controls appear immediately above the composer;
- the answer field receives focus by default so the player can type without first clicking it;
- only a valid completion advances the deterministic foreground interaction. Non-matching composer text does not become ordinary script progress; in this first POC it is a rejected attempt and the same mandatory interaction remains active. Future LLM clarification or interpretation may handle such text only through a separately accepted constrained contract.

The Playroom application dynamically chooses how an `askChoice` interaction is presented. Buttons may occupy one or two rows. When the available viewport, text lengths, font metrics, zoom, accessibility settings, or other layout constraints make that presentation impractical, the same choices may render as a dropdown. Exact breakpoints and measurement rules remain a Playroom UI decision.

Button-versus-dropdown presentation is not canonical runtime or checkpoint state. Restoring the same action on another viewport may select another presentation while preserving the same values, visible texts, completion validation, transcript output, and return value.

Valid `askText` and `askNumber` submissions are represented as player-authored transcript messages using their normalization rules while the engine stores the typed return value.

For `askChoice`, selecting a button or dropdown entry:

1. supplies the position of the selected button;
2. lets the engine derive and append the exact visible option text as the player's transcript message;
3. completes the pending action for that option;
4. returns its value to the script.

Typing an exact unambiguous visible choice has the same completion effect.

For `showButton`, clicking/tapping the rendered control, submitting its exact non-empty visible text in the composer,
or Space with the empty focused composer makes the stored visible text the player's transcript message and completes
the same pending action. Other composer submissions and clicking unrelated blank Playroom space do not activate the
button. For example:

```tease
say as mistress "Tell me when you are ready."
showButton as mistress "Ready"
```

produces a player message equivalent to `Ready` when the control is activated.

Control labels and field hints are UI payload. They do not become duplicate speaker messages merely because they are associated with a requesting speaker.

## Text-output provenance

The first POC uses one Standard chat target. The engine event and interaction payload still carry an explicit validated target identity supplied by the compiler/Standard Library.

`speakerId` is optional:

- a declared/current/default speaker uses its stable runtime speaker ID;
- narrator or system output uses no invented speaker ID.

Output and foreground interactions use the same target-and-speaker provenance concept. A broader involved-speaker collection and a separate `conversationId` are not required for this POC and remain deferred until LLM context partitioning is designed.

Terminology:

- **player**: the human;
- **Playroom application** or **Playroom iframe**: the software interface;
- **engine**: the deterministic runtime.

## Smart-autoplay duration

A fresh session captures these account settings into deterministic session configuration:

```text
baseDelayMs
delayPerWordMs
delayPerCharacterMs
```

Each setting is a non-negative JavaScript safe integer representing whole milliseconds. Missing settings use the platform defaults. A present invalid, fractional, negative, non-finite, or unsafe value causes a structured session-configuration error; it is not silently clamped or replaced.

Platform defaults are:

```text
baseDelayMs = 1500
delayPerWordMs = 300
delayPerCharacterMs = 30
```

Smart-autoplay duration is:

```text
delayMs =
    baseDelayMs +
    max(
        wordCount * delayPerWordMs,
        visibleCharacterCount * delayPerCharacterMs
    )
```

`wordCount` counts maximal non-whitespace sequences. `visibleCharacterCount` counts Unicode code points in the final
visible string after expression evaluation, interpolation, escape processing, deterministic list selection, and
block-string newline normalization and dedent.

All counts, multiplication, addition, and deadline construction use checked arithmetic. A non-finite, unsafe, unsupported-magnitude, or overflowing result fails structurally before an action ID, partial gate, or settlement is created. Integer smart-autoplay settings require no rounding.

There is no additional product reading-time cap or automatic clamp. “No maximum duration” remains subject to ADR 0016's technical numeric-magnitude and deadline-overflow boundaries.

Changing account settings does not alter an active or restored session. The exact captured values are retained with the session/checkpoint state required to reproduce its gates.

When the calculated duration is `0`, the message creates no pacing action, action ID, settlement, `actionRequested`, or `actionCompleted` event.

## Pacing gate as an ADR 0016 action

Owner decision on #829 (2026-10-11), replacing the background gate, its promotion for a prepared later `say`, its
consumption by an interaction, its supersession by `instant` output, and its overlap with `wait`: a paced `say` lasts
its reading time, and the next statement runs after it, unless the player skips it. Nothing after the `say` runs during
its reading time: no other message, interaction, media, camera, message or permanent-button change, `wait`, timer, or
code the player cannot see. Work started earlier keeps running, and permanent buttons already shown stay usable. A
timer, cue, or permanent-button block interrupts a reading time as it interrupts a `wait`, and the reading time stands
still until the block returns (decision 4 on #829, 2026-10-11). Exact timing is written with `instant`: `say "Hold.",
instant` followed by `wait 30 s` takes exactly 30 seconds. Rejected: a `wait` that replaces the reading time, and
invisible work that runs on during it.

A positive reading time is one pending-action kind conceptually named `chatPacingGate`. It uses ADR 0016 action identity, absolute deadline, active-first lookup, typed completion, bounded `lastSettlement`, event sequencing, checkpoint/restore, and continuation rules. It is not a second hidden pacing state machine. It is always the foreground action.

### Message and reading time

A normal or positive-duration `say` evaluates its speaker, text, pacing, and skip policy once in normal source order. Then, at one atomic instruction boundary:

1. emit the text-output event;
2. when the resulting duration is positive, allocate one `chatPacingGate` with its absolute deadline and skip policy as the foreground action, and set runtime status to `waiting`;
3. emit `actionRequested` for that gate.

The text-output event precedes `actionRequested`. No checkpoint may contain the emitted text without the positive gate that the same instruction established. The accepted invariant remains:

```text
status == waiting
if and only if
foregroundAction != null
```

When the gate settles, `actionCompleted` is emitted before continuation, and the next statement runs during a later normal runtime entry.

### Time completion

`observeTime(...)` settles a due gate with the same persisted `currentSessionTimeMs` and absolute-deadline semantics as `wait`.

When one time observation settles multiple timed actions, deterministic ordering is:

1. ascending `deadlineMs`;
2. ascending action ID for equal deadlines.

Each settlement emits its own sequenced `actionCompleted`. Continuations do not execute inside the observation mutation.

### Player skip completion

A primary click/tap on a message, its speaker avatar, or otherwise unused Playroom space, or an eligible Space key while the focused composer is empty, submits a typed completion for the active `chatPacingGate` action ID. Interactive controls, the composer, and focused inputs take precedence: activating them must not also trigger the viewport-wide pacing shortcut. [playroom-ui/ANSWER-AND-USE-DIALOGS.md](../ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md#composer-and-foreground-interactions) owns the exact click and key rules.

- a skippable active gate settles normally with a skip settlement;
- an unskippable gate rejects the attempt without state mutation;
- active lookup occurs before settled, stale, or unknown classification;
- a duplicate matching current `lastSettlement` returns `alreadySettled` without another event, output, RNG change, or continuation;
- the next statement runs only during a later runtime entry.

Skip settles only the reading time. It does not skip arbitrary instructions, cancel input, complete `wait`, or create a player transcript message.

### Interactions, `instant`, and `wait`

An interaction after a paced `say` is created when the reading time ends, so it appears then and its timeout counts from then. An ask says its own question without a reading time, so the question and its field or buttons appear together. `say ..., 0 s` and `say ..., instant` create no reading time. A `wait` after a paced `say` starts when the reading time ends; for:

```tease
say as mistress "One"
wait 1 s
say as mistress "Two"
```

the separation is the reading time of "One" plus one second.

Player-authored messages do not create `say` pacing gates. No compiler lookahead across branches, calls, or loops is used; only the path actually executed matters.

## Skippable and unskippable gates

A speaker may define:

```text
defaultSaySkippable: boolean
```

This presentation default belongs with other speaker presentation settings such as display styling, color, avatar, and font selection. It does not change the player's reading-speed settings.

Effective skip policy is:

- explicit `skippable`: allow player completion of this gate;
- explicit `unskippable`: forbid player completion of this gate;
- no modifier: use the effective speaker's `defaultSaySkippable`;
- no applicable speaker setting: use platform default `true`.

A skippable gate may be completed by:

- a primary click or tap on a message, its speaker avatar, Playroom background, or other unused Playroom space;
- Space when the focused Standard chat composer is empty.

An actual interactive control has priority. Activating a control must not also be interpreted as a viewport-wide pacing skip.

The composer is focused by default. Keyboard behavior is:

- ordinary character and number keys enter text;
- Space completes a skippable gate only when the composer is empty;
- when the composer already contains text, Space is ordinary input;
- Space does not skip during text composition, while a relevant text selection is active, or while focus is on another interactive control;
- no click, tap, or Space completion is accepted for an unskippable gate.

## Event, checkpoint, and restore requirements

The implementation must preserve ADR 0015 and ADR 0016:

- action, captured-setting, and pacing state is JSON-safe and fully reconstructable;
- output and action events remain typed and sequenced;
- a pending interaction or pacing gate survives a JSON checkpoint round trip;
- restore does not read a browser clock, silently settle time, or re-evaluate source expressions;
- the Playroom application submits explicit time observations and typed action/gate completions;
- duplicate completion delivery follows the bounded settlement model;
- invalid completion attempts do not mutate canonical state;
- continuation execution occurs through a later normal runtime entry after settlement;
- implementation must explicitly version every plan, snapshot, and checkpoint schema change needed to permit populated background actions and the new action kinds.

Exact internal TypeScript property names and plan instruction layout remain implementation decisions, provided they satisfy this contract and the existing versioned validation boundaries.

## Accessibility

Every Standard UI text field, number field, choice group, and button must have a programmatic accessible name.

The Standard Library/Playroom application derives it from sufficient visible control text or from a localized default such as:

```text
Answer
Number
Choose an option
Continue
```

An explicit empty visual hint does not remove the required accessible name. Accessibility labels are not automatically emitted as transcript messages.

The exact advanced author-override field is deferred. A later custom UI library that replaces Standard UI remains responsible for an equivalent accessible name; missing accessibility data must produce a development diagnostic or validation failure rather than an unnamed control.

## Deferred LLM interpretation

The deterministic first POC does not depend on an LLM. A later optional adapter may receive bounded structured context and propose:

- one currently allowed choice value or visible option;
- one finite number;
- or `needsClarification`.

The engine remains authoritative and validates the proposal against the active action. The LLM cannot mutate canonical state, select an unavailable choice, cancel a mandatory interaction, or bypass an unskippable gate. Exact prompt assembly, privacy, provider, retry, and author-option policy remain deferred.

## Relationship to accepted V30 syntax

This ADR accepts these scoped post-V30 changes:

- add compact `as speaker` forms for `askText`, `askNumber`, `askChoice`, and `showButton`;
- add compact command-expression forms for `askText` and `askNumber`;
- replace the V30 split between `askChoice` bodies with values and lists without them by one comma-separated compact
  form;
- retain identifier and numeric values before `:` from accepted V30 capability;
- extend `say` with `skippable`, `unskippable`, exact durations, `0 s`, and `instant`;
- define field text as Standard UI hint/label data rather than automatic transcript output (for basic asks superseded by
  [questions and hints](#ask-questions-and-hints));
- express the V30 `showButton` timeout and elapsed-time return through the compact `timeout:` option and value form.

The broader parenthesized V30 input APIs are not rejected merely because the first POC implements compact forms first.
Apart from the [parenthesized basic asks](#parenthesized-basic-asks) and the parenthesized `showButton`
([V30 §21](../specifications/accepted-syntaxes-v30.md#21-blocking-button)), their advanced options and compatibility
mapping remain later work.

## Follow-up implementation boundaries

Implementation should be split into small issues, at minimum:

1. **Default prelude and lowering boundary**: reserve selected names, add parser/semantic support for compact forms, and lower them without final package import syntax.
2. **Generic foreground interaction runtime**: add the typed action union, any platform guards justified under ADR 0019, completion validation, transcript derivation, checkpoint/restore, events, and deterministic resume tests.
3. **Basic Standard Library interactions and Standard UI**: implement `showButton`, `askText`, `askNumber`, and `askChoice`, dynamic button/dropdown presentation, composer integration, transcript behavior, accessibility defaults, and playground acceptance examples.
4. **Smart-autoplay runtime and `say` composition**: implement validated captured account settings, `chatPacingGate`, exact/instant modes, speaker skip defaults, click/tap/Space completion, event ordering, and resume-equivalence tests.
5. **Editor metadata and diagnostics**: add completion, signature/hover guidance, compact-syntax formatting,
   duplicate/mixed-choice diagnostics, pacing diagnostics, bounded-data diagnostics, and protected-name diagnostics.
6. **Vertical POC acceptance coverage**: demonstrate compile, run, invalid retry, over-limit rejection, checkpoint, JSON round trip, restore, transcript rendering, dynamic choice presentation, and deterministic completion across the selected APIs.

The implementation issues must inspect the then-current plan/snapshot versions and explicitly version every schema change. They must not reuse issue #74's internal token as an accidental permanent package identity.

## Deferred work

This ADR intentionally defers:

- detailed result objects containing elapsed time or metadata, and the option name that selects such a return type;
- parenthesized call forms other than the basic asks, and richer input/choice options;
- custom input hints for compact `askChoice`;
- any concrete platform guard that a real boundary requires; its mechanism and selected boundary must be justified under ADR 0019 before tests verify it;
- the exact advanced accessibility-override field;
- LLM implementation and author-facing interpretation options;
- invalid-attempt transcript-retention policy beyond the rule that rejected attempts do not mutate canonical transcript state;
- a deterministic speaker-aware typing indicator before message emission, including its duration formula, syntax, speaker settings, checkpoint state, and interaction with smart autoplay;
- exact button-row/dropdown layout breakpoints and measurement algorithms;
- multiple chat targets and independent pacing gates;
- involved-speaker collections, conversation identity, LLM context assembly, memory, summaries, and model selection;
- camera, files, image input, media, custom views, background timers, and permanent buttons;
- final package manifests, imports, lockfiles, community dependency resolution, Standard Library replacement, and migration policy;
- production host lifecycle and time-integrity policy beyond the current scene-time observation/restore contract;
- author recovery-point rollback.

A player-facing pause command is not deferred; it is excluded by this accepted contract. Developer pause remains tooling.

## Consequences

### Benefits

- one action model supports the first four interactions;
- common scripts use compact syntax without imports or repeated retry loops;
- completion normalization and transcript derivation are deterministic;
- the chat composer remains visually stable while choice presentation adapts to the viewport;
- pacing uses the accepted pending-action model instead of hidden state;
- pacing is deterministic, account-adjustable, speaker-aware, checkpoint-safe, and optionally skippable;
- mandatory author interactions cannot silently return cancellation values;
- plans remain self-contained and do not depend on an implicit latest library;
- future LLM interpretation can be added as a constrained adapter without becoming canonical state authority.

### Costs and risks

- several post-V30 compact forms require parser/compiler work rather than metadata-only library exports;
- unused-space click/tap skipping and Space-to-advance require careful event precedence, input-method, and accessibility testing;
- bounded-data guards add maintenance and test cost; under ADR 0019 each retained guard needs a justified local boundary, and semantically distinct boundaries are not coupled merely for consistency;
- account pacing values become deterministic session inputs that must be persisted correctly;
- the pacing action requires explicit schema versioning and negative schema-validation tests;
- the first POC deliberately does not solve final library packaging, advanced input options, or multi-conversation provenance.
