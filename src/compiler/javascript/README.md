# JavaScript generation

The compiler stage that turns the instruction plan a compilation returned into an ES module and its table, from that
plan alone. Its input is that plan object itself, marked by its compilation ("The contract"), trusted at this input for
that reason, and its claim is for such plans: for each one the stage admits, generated code plays the script as the
accepted language rules say.
The interpreter was what the generated comparison ran it against until #1695 removed it: a way to find differences,
not the requirement; tests now state what each play gives. A difference found was repaired on whichever side was wrong,
or is a recorded decision with a check of its own (ADR 0027's
on a failed session, a long-running script and a Debug step are such; #1695). Any other plan, a copy of a compiled one
included, is refused as `UncompiledPlan`. Plan validation treats a plan as outside data and is unchanged by this.

- `generate.ts`: the entry, `generateJavaScript(plan)`, which puts the program together from its regions, in each form.
- `generation-state.ts`: what generating reads and adds to (`Generation`), which every writer of code takes.
- `region-walk.ts`: a region's code around its instructions: its conditions, loops, marks and resume places.
- `instructions/`: the code of each instruction.
  - `instructions/dispatch.ts`: the closed set of instructions the stage admits (`instructionCode`), with those of a
    few lines.
  - `instructions/stores.ts`: declarations, assignments, temporaries' stores, prepared references and the check of an
    assignment's target.
  - `instructions/messages.ts`: `say` and a speaker's declaration, with the callbacks they pass.
  - `instructions/host-requests.ts`: what waits for the host's answer: asks, captures, file stores, locks and storage
    writes.
  - `instructions/calls.ts`: author and file calls, parameters, their defaults and `return`.
  - `instructions/timers-and-media.ts`: waits, timers, permanent buttons and media, and the records their blocks share.
  - `instructions/resume-cases.ts`: the resume cases, awaits and event holds, and the release of a handed-off result.
  - `instructions/instruction-parts.ts`: what these files write an instruction's code from: a variable's or temporary's
    slot, an expression's code, a trace site, a result's write record and a type check.
- `program-module.ts`: the module's frame around the regions' code (`programModule`).
- `control.ts`: a region's constructs (`src/plan/structure.ts`, `planStructure`) as JavaScript's own `if`, labelled
  `while` (also for `repeat` and `for`), blocks, `break` and `continue`; plan validation refuses a `break` or `continue`
  of a loop other than the innermost one it is in. For a plan a compilation produces, no control the engine runs is
  refused: the lowering puts only a condition's preparation in a `while` head
  (`src/compiler/lowering/control-flow.ts`).
- `expressions.ts`: the walk of an expression, its slots and its operands' labels; `expression-steps.ts`: what each
  kind writes, as code in source evaluation order, and the forms of a kind that are refused.
- `selected-paths.ts`: a prepared path written in an expression's stages (`selectReceiver`).
- `entries.ts`: the entries generated code can call (`ENTRIES`), and the one writer of their calls.
- `model.ts`: the program and its table.
- `places.ts`: the table: its places, and the facts of the plan a play reads (`src/plan/program-facts.ts`).
- `held-table.ts`: what holds a generation's table against the plan and the module's numbers before it is given out.
- `json.ts`: plan data written as JSON without recursion.
- `structure-depth.ts`: the nesting bound, `STRUCTURE_DEPTH`, and the depth of each construct and expression block,
  which the emitter writes by and the compile measures by (`depthRefusal`); it imports nothing of the emitter.
- `refusal.ts`: `GenerationRefused`, a plan form not admitted yet, which `bytes.mjs` and the tests read too.
- `statement-marks.ts`: the debug form's marks, from the statements the plan's compilation recorded, and its unit rows.
- `debug-stops.ts`: where those marks and unit rows stand on the debug form's scale, and which of them a range holds
  (`debugStops`).
- `event-edges.ts`: the debug form's event rows, where Debug's "Step to event" can hold.
- `trace-hooks.ts`: the debug form's value-trace hooks, and which operands it hands an entry raw (`HANDED`);
  `trace-declarations.ts`: the hooks each kind of instruction, expression and construct emits, by variant.
- `meter.ts`: what the counted form tells its host, and the one writer of those calls.
- `visits.ts`: what each form writes where an instruction runs or a condition takes its way; every such place asks it.

To find a form's code, follow one chain. An instruction kind is an arm of `instructionCode`
(`instructions/dispatch.ts`), which names the function that writes it; a construct is `constructCode`'s (`control.ts`).
The entry the form calls is `rt.<entry>`, listed in `ENTRIES` (`entries.ts`) and defined under `src/runtime/entries/`,
whose README states its contract. A waiting form's fixture sources are in
`tests/helpers/generated-waiting/modules/`, and the form's stated plays are in
`tests/compiler-javascript/waiting/`.

`generateJavaScript(plan, { unadmitted: "stop" })` is a test instrument outside the stage's claim. Without it the
output is the same, byte for byte, and a refusal is thrown as above. Under it, a form not built yet is emitted as
`rt.unadmitted(K, P)`, `K = { form, instruction }` as `GenerationRefused` names them and `P` the place of the
instruction that holds the form, and generation goes on. The call stands for an instruction, a form one of its
expressions refuses included. Any other refusal in a head's own code still refuses the plan. Every statement written
still comes from the plan alone, never from a form that became the call. The table then carries `unadmitted: "stop"`, a
fact about how the module was
generated and no part of the save's identity; the runtime's load refuses such a table unless a test asks for it
(`loadBuild`'s `unadmitted: "stop"`), and only such a build's sessions provide `rt.unadmitted`, whose call ends the
session with the outcome `unadmitted`.

`generateJavaScript(plan, { form: "debug" })` is the debug form (#4082). It is `program(rt, d)`, `d` the session's
statement stops or `undefined` (`StatementStops`, `src/runtime/debug/statement-stops.ts`), and its table is the
release table with `debug` added, whose `marks` have a row per mark (a `repeat`'s or `for`'s two share one, but `ask`
counts each), and the places only its code names after the release form's, whose lines `spanLines` then has too.
The marks come from the statements the plan's compilation
recorded beside its mark (`compiledStatements`, `src/compiler.ts`; ADR 0028 point 1), indices only: whether each row
is a statement's, a test's or a loop's (its `entry` and its `round`), the instructions it is anchored to, its span, read from the plan's own
instruction spans (`statementMarks`), and what the unit it starts may draw (`statementUnits`). The address a stop there
saves follows from the instruction and from whether the mark stands before it or inside its loop (`markPosition`,
`insidePosition`, `src/plan/instruction-places.ts`). That two compilations with one plan text record the same statements, and so give one
debug form, is checked over the compiled corpus, not proved (#4082).

The debug form also writes the value trace's hooks (#3027 step 7; the wire is `src/runtime/chain/README.md`, "The value
trace"): each region reads `const t = d === undefined ? null : (d.trace ?? null);` once, every hook stands behind
`t !== null`. A hook is built only in `trace-hooks.ts`, for the site that
emits it, which its row in `trace-declarations.ts` must declare, or generation throws;
`tests/compiler-javascript/trace-declarations.test.ts` requires every declared hook built over a source family. A
place, constant or slot only a hook uses is computed behind the debug test, so the release form stays byte for byte,
and numbered after the release form's (`ReleaseNumbering`), so a save of either form names the same places.

**The order of the places** in the table is a promise to `src/runtime/debug/step-places.ts`, which finds from it the
source of a step in a path that is walked again (#9438). The table begins with one place for each instruction where a
file starts or is entered, but for a `prepareReference` (`openingInstructions`). After those, the expression places of
an instruction stand together. They are its first group, with the place it has at the table's beginning, if any, which
can be a whole path's. In it, the variable a path starts from has a place with none inside it, each property or
subscript has one more, and the span of an access encloses the span of its receiver. What the debug form adds later may
be a place for the parentheses around an expression, but nothing that crosses the spans before it. The tests of a step
taken away (`tests/runtime/debug/missing-names.test.ts`) fail where the lookup no longer finds it.

At a mark, a region has an enter path, `if (d !== undefined && d.ask(M)) return d.stop(fr, M, V());`, and the mark's
continue case, which goes on without asking: right after the enter path (`ControlHooks.mark`), but for a round, below.
Its cases and dispatch take positions, not places (`POSITIONS`, `resume-dispatch.ts`): place `2i` is position `4i`,
`2i + 1` is `4i + 3`, the mark before instruction `i` is `4i + 1`, and the mark inside a loop that starts at `i`, a
`while`'s test or a round's, is `4i + 2`, which also bounds a `while`'s head. Every region dispatches, and maps its
entry address once: a place `q` to `2q + (q & 1)`, a mark's saved address `-1 - position` to its position. Every
argument to the runtime keeps the ordinary place. A mark before instruction `i` stands after the cases at `4i` (a
label's, a due boundary's, a call completion's) and before the forwarding labels of a construct that starts at `i`,
which stand at one indentation, so that they grow with statements × depth; a chain's later link has a `switch (p)` of its own before its `if`, which a resume deeper in
the chain skips. Each mark is an entered position, so a construct that holds one takes the held shape a resume place
gives it: a resumed body opens no scope again.

A `while`'s test mark opens its head's switch, so it asks at the start of every round, the last, false test included.
A `repeat` or `for` loop has an `entry` mark before it and a `round` mark (`ControlHooks.inside`). The round mark's
enter path stands at each `continue` of the loop, after the slots it ends are unset. Its continue case opens the
round's top, `switch (p) { case -1: case C: p = -1; <round> }`, so a resume there skips the entry and admits one round,
binding the round's variable only there.

The debug table also has `debug.events`, one row per place where "Step to event" can hold
(`eventEdges`, `DebugEventRow` and `EventHolds` in `src/runtime/debug/event-holds.ts`, #4382): `role` and
`resume`, the ordinary place the session goes on at; the address of row `k` stands below every mark's
(`eventAddress`). A `boundary` row stands at every boundary of an instruction `blockStartAfter` gives `"boundary"` (a
default's last bind among them; an `if`'s and a `while`'s ways have none), an `await` row at a `wait` or `say` of a
positive constant and a timed prepared button, an `entry` or `completedCall` row at the destination of a call, a
computed file transfer or a return whose own expression can commit an event (a `load`, a `fromJson`, a `pause`,
`resume` or `stop` call, by name). A region asks only at its own rows: `if (d !== undefined && d.event(K)) return
d.hold(fr, K, V());` (`holdCode`) right before a boundary's `rt.due(Q)` and right after an await's `rt.await(A)` block,
before its consumer's `rt.take(A)` and the next mark; the driver holds at a destination row. Such a row is where a
hold can stand, not which arrival holds: any arrival there after an earlier event of the command holds. After these
rows, every destination of a file `goto` (its literal or picked targets' entries, each runnable file's for a computed
one), of a label `goto` (its label) and of a file `end` (each file call's continuation) whose role and resume have no
row yet gets a row with `trigger: "transferCleanup"` (#4387), the
roles `entry`, `label` and `completedCall`, which only the driver holds at, and only when the arriving transfer's own
cleanup committed an event. The places with
no row are listed in [`docs/DEBUGGER.md`](../../../docs/DEBUGGER.md#execution-modes).

The debug table's `units` (#3027) have one row per instruction that can draw and that no mark but a round's stands before (`drawUnits`), outside `main.tease`'s startup.
It can draw when one of its own sites draws (`instructionDraws`, `src/plan/instruction-draws.ts`, from which the table's
`draws` come too; a repeating timer's later rounds aside) or when its work's effects say so
(`drawsByEffect`: a write `writeDraws` names, a timer's `pause()`, a call whose effects are not known). The row stands
where a mark before the instruction would, at that mark's address; its
enter path is `if (d !== undefined && d.unit(U)) return d.keep(fr, U, V());` (`unitEntryCode`), then its continue
case, as a mark's; a `while`'s `loopStart` after lowered head work has its case at the end of the head's switch.

The release form's refusals come first: the plan is walked as the release form before the debug form. A statement
form the marks do not place, an instruction no statement or statementless part owns, or statements that do not nest in
their region refuse the debug form by name (`debug:`, `refusal.ts`). The release form is unchanged, byte for byte. One
`GENERATOR_VERSION` covers both forms: a change to either form's output for a plan that form generated before the change
moves it (ADR 0028 points 5 and 7); a form that starts to generate a plan it refused moves nothing (#4485).

Which variable or global each name a plan reads refers to is `src/plan/names.ts` (`planNames`), in
`src/plan/` so that the runtime's slot order names the same variables. A file's top-level variable is a field
of its activation record, `a` (the frame's `fr.activation`), by name. Frame slots are numbered by `regionSlots`
(`src/plan/slot-order.ts`) alone: slot `j` is the local `r<j>` of the region's function below `FRAME_LOCALS`, and
`f[j]`, an element of its array `f`, from there on. A local, loop or parameter variable a block shares has no frame slot:
it is a field of its scope's record (`regionSlots`), read as `r<j>.bindings.get("x")` and written with `.set`; a scope
block's or a round's record is opened with `rt.scope()` where fresh flow enters it and unset on each edge that ends it,
a function's is the driver's. Expression slots (`e<n>`, `s`) are the region function's, or a `say`
callback's, declared once at its top and shared by its instructions; each expression writes a slot before it reads it,
so a value that outlives an instruction is in a frame slot.

The generator relies on lowering and name resolution, not a refusal of its own, for shapes no compilation writes
(#3429), so a lowering change that writes one changes generated modules:

- a `group` expression: lowering unwraps parentheses (`unwrap`, and `compileExpression` for a
  `parenthesizedExpression`); the `group` step throws;
- a reference prepared from a prepared one: `prepareReferenceExpression` returns it as it is;
- a loop body that a way leaves for its end, or that does not end in its closing `continue`: the loop's lowering
  (`src/compiler/lowering/control-flow.ts`) ends it so, and the body's ways join inside it;
- an author call last in its construct: the instruction that takes its value follows it (a file call: "The contract",
  a call's place);
- a use of a variable where its `let` may not have run: name resolution refuses it (`TSV001`, `TSV002`, `TSV003`,
  `TSV054`, and `TSV055` for a start value); a function's or a block's read or write of its file's top-level variable
  is checked when it runs (`rt.unset`, `rt.unsetStore`);
- a JSON conversion's call without a literal `files: false`: lowering makes it a file store (`isFileStoreCall`).

An ask is `rt.interaction(K, P)` with a static UI, `K = { interactionKind, expectedResult, target, speaker, ui,
resume }`, or with a prepared one `rt.interaction(K, P, s, o0, o1, …)`, `K = { interactionKind,
expectedResult, target, prepared, resume }`: `s` the slot of the speaker `rt.prepareInteractionSpeaker({ speaker }, P)`
wrote, `o…` the slots of the UI's operands in `preparedInteractionOperands`' order, and `prepared` the plan's prepared UI
with each operand's position in that order in place of its temporary; `resume` is the await `R = 2i + 1` that follows
(`awaitCode`). A value ask's destination has no slot (`regionSlots`): the session holds the answer, and its consumer,
instruction `i + 1`, which must be a plain `storeTemporary` of it (no check, default or repair; else
`instruction:interaction:consumer`), reads it as `rt.take(R)`; after the consumer, at `Q = 2(i + 2)`,
`if (rt.releaseHandoff(Q)) { rt.save(fr, Q, V()); return rt.YIELD; }` (`releaseHandoffCode`), then its case `Q`
(`resumeCase`). Any other read of a handed-off destination is refused as `expression:temporary:handoff`. An ask is
admitted where a `wait` is (the waiting paragraph), and resumes as it does. Its consumer is the store lowering writes
right after it, which plan validation lets no jump enter (`validateCanonicalInteractionResultHandoffs`) and at which
no construct starts or ends, so `case Q` is in `case R`'s switch; in a `while`'s head the lowering clears the
consumer's temporary after it, so `Q` stands below the head's end. A parameter's default holds no ask (`TSV032`).

A `takePhoto()` is `rt.capture({ capture: "photo", tags, resume }, P)`, or after its tags' operand
`rt.capture(K, P, tags)` with `K.tags` the place of their span, then its await at `R = 2i + 1`; its result is handed
off as a value ask's (`handOff`, `instruction:capture:consumer`), and it is admitted and resumes as an ask does. Its
destination has a frame slot (`regionSlots` leaves out an ask's alone), which `frameSlotNames` names
for no read, so it stays unset. `showCamera` is `rt.showCamera({ placement }, P)`, its handle written into the
destination's slot when it is a value; a handle the statement form does not keep asks nothing of generated code (no
release, no count), so `rt.showCamera({ placement }, P);` stays the whole emission of the statement. `hideCamera` is
`rt.hideCamera(null, P)`. Neither waits.

A file conversion (`toJson` and `fromJson` with files, `fileFromBase64`, `fileToBase64`, `hashFile`) is
`rt.fileStore({ resume: R }, P, value)`, or with its `files:` written `rt.fileStore({ resume: R }, P, value, files)`;
a lock's step (`encryptText`, `decryptText`, `encryptFile`, `decryptFile`) is
`rt.lock({ resume: R }, P, value, password, publicKey, key, timeLock, hint)`, `undefined` for an operand the source
leaves out and `hint` its password field's `hint:` (`reentryCode`). Each stands after `case R:` at `R = 2i + 1` and
has no `rt.await`. A run that requests host work yields
(`if (e === rt.YIELD) { rt.save(fr, R, V()); return rt.YIELD; }`), and the driver runs it again at `R` with the
answer, which it applies; a lock's next step is requested and answered at the same `R` again. A call that needs no
host work returns on its first run (`toJson([1, 2])`). The last run gives the result, the destination's, or with a
`default:` the pair `[value, owed]`; then the release at `Q = 2(i + 1)`, with `case Q:` only where no later instruction
takes the result (below), and only after it the plan's own instructions run an owed default, which `rt.acceptDefault`
accepts. The lowering keeps every operand as a temporary
or a literal, so its expressions ran once, before the re-entry, and a password field's question
(`askPassword(q, hint:)`) is the plan's own instructions before the lock, said once, never at the re-entry. Both are
admitted where an ask is, beside a block too: generated code asks no due question at `R`, where the driver starts a
block over a lock's ask (`../../runtime/chain/README.md`, "A lock").

A `wait`, a blocking `timer` and a paced `say` (smart, or paced by a value, its second callback) are admitted in a
region's top sequence, its `if` ways and scope blocks and its loops' heads and bodies, within `STRUCTURE_DEPTH`: the
entry (`rt.wait`; `rt.timer`, after a display that is an expression, checked by `rt.timerDisplay` and its value held in
an expression slot, and a label that is present, checked by `rt.timerLabel` as the request's argument; the duration's
value is held in a slot above every later operand's walk, since each expression of an instruction starts at slot 0; or
`rt.say` with the pacing and `resume`), then the await of instruction `i` at `R = 2i + 1`, `case R:` (`resumeCase`) and
`if (rt.await(R)) { rt.save(fr, R, V()); return rt.YIELD; }` (`awaitCode`).
A static display is passed as the plan's string and an absent label as `null`, as in
`rt.timer(K[1], 0, e0, "hidden", null);`. A display literal written in the named form is an expression and is checked.

A `timer async` is `rt.startTimer(K, P, d, display, label, [c0, …])`, its operands as a blocking timer's, `ck` the
record of the `k`-th name its block shares where the instruction stands (`capturesCode`), its handle into the
destination's slot when it is a value. Its block is a region `b<id>` of the module's `blocks`, written as a function's;
a name it shares with its creator is `fr.captures[k]`'s field, bound before the block was created. After an instruction
that may make a block due at its boundary (`blockStartAfter` gives `"boundary"`, `src/plan/resume-rows.ts`), the
boundary `Q = 2(i + 1)` is `if (rt.due(Q)) { SAVE(Q); return rt.YIELD; }` and `case Q:`, in a default's body or a
`while`'s head too, which then dispatch. Where the statement binds or assigns the handle of the timer it starts, the
boundary stands after that store instead, past the clears of the timer's operands, so the timer's block reads the new
timer by its name, field or element (#7873). The store of a play with blocks has a boundary too (#8388); a play of
video keeps its own before it, for the video it replaced. A photo's, a file conversion's or a lock's result is handed
to the instruction that takes it before a block that became due meanwhile starts (`takersOfHeldResults`,
`src/plan/held-results.ts`, #8580): the step's own boundary is then `rt.releaseHandoff(Q);` alone, without a case, and
the taker has the boundary. After an author call, a value return or a computed file `call` or `goto` there
is no boundary, only the instruction's own code: where the driver runs the queue after the transition, the block starts
above the destination it installs, before the next instruction there (the callee's entry, the caller's completed call,
the file's root); a running block delays it, and a `goto` that leaves the file entry drops
a non-persistent one (V30 §27). After an `if`'s or `else if`'s test or a `while`'s, `repeat`'s or `for`'s head
(`blockStartAfter` gives `"way"`), the block starts at the place the chosen way leads to (`wayPlaces`: the true way's
`2(i + 1)`, the false way's `2 · target`), with a loop's round taken or the loop left:
`if (rt.due(v ? T : F))` after an `if`'s condition; `DUE(F)` before a loop's `break`, after a `repeat`'s or `for`'s
state ends; `DUE(T)` after a `while`'s round's record opens, and last in a `repeat`'s or `for`'s round, after its count
or position moves and its variables are bound, in every round; and
each place's `case` where the walk reaches it, so a restore runs no head again. A default's last bind has its due code
after the bind and its `case` past the default, or, where clears follow the bind, before the first clear, the guard
then `p >= 0 || <slot> === undefined`. Such a place may share its address with another role (a `call`, a `fileCall`, an `exit`, a label), whose
case is the same one. A boundary that ends a construct holding no other entered place (the store that
ends a right side of `and`, `or` or `otherwise` after a call) has no switch around it: its due code stands there, and its
`case` where the walk goes on past the construct, at the end of a `while`'s head too (#7984).
Such a boundary also counts for a join's kept copy (`changesBeforeJoin`). A `showPermanentButton` is
`rt.showPermanentButton({ persist, block }, P, text, background, [c0, …])`, `background` being `undefined` for a button
without one, its records as a timer's, its handle into the
destination's slot; a press is the session's, and the block it queues runs as a timer's.

A `save` or `delete` is its value (`null` for `delete`), copied by `rt.copy` when its key may change a value in place,
unless nothing else holds it; then its key, walked in the expression
slots after the value's, which stays in its own; then `rt.storageWrite({ key, value, resume }, P, value, key)` at the
instruction's place, and its await at `R = 2i + 1`, where a write to persistent storage waits for the host. It is
admitted where a `wait` is (the waiting paragraph), and resumes as it does. A value or key of the plan kind `literal`
(a string, a number, a boolean or `null`) is written inline, in no slot.

A play of audio or video is each operand the plan writes (file, a `times` or `value` repeat's operand, `startAt`,
`endAt`, `volume`, then each cue's position in cue order), each held in its slot while the next is walked after it;
then `rt.playMedia(K, P, file, repeat, startAt, endAt, volume, [o0, …], [c0, …])` at the instruction's place, `null`
for an omitted operand, `ok` the `k`-th cue's position, `K.cues` each cue's `{ kind, functionId, offset }` and
`K.finish` the `finish` block's ID or `null`, the records as a timer's, one row for all the play's blocks; its handle is
written into the destination's slot when the play is a value; then its await at `R = 2i + 1`, on the wait the play made
(none for a `null` file), which the host's load report and observed progress settle. It is admitted where a `wait` is
(the waiting paragraph), and resumes as it does. Each cue and `finish` block is a region `b<id>` as a timer's; its own
handle (variable kind `self`) is a slot of that region, or the region record's field when an inner block shares it,
which the runtime writes at the block's start. A play of video may make a block due (a `null` video replacing one).
An operand of the plan kind `literal` (a string, a number, a boolean or `null`) is written inline, in no slot.
`stopAudio` is `rt.stopAudio(null, P)`, anywhere.

An author function's region (`f<id>`) is entered at its entry place `2e`; a parameter's slot is one of its
`regionSlots`, which a store to the parameter writes as a local's. A call, where a `wait` is admitted, holds each
argument as evaluated, in written order, in its slot (a literal stays inline), the next walked in the slots after it,
then each argument's check where the plan gives one; then `rt.save(fr, 2i, V()); return rt.call(P, args);`, `args`
the supplied ones in parameter order, and `case 2(i + 1):`. At a callee's entry a supplied parameter's
`rt.declareParameter` call is emitted at its own place, as in `if (r0 !== undefined) rt.declareParameter(K[0], 1);`,
and a default's after its value and any check the plan gives; a default runs inside `if (<slot> === undefined)` (the
`default` construct), around `switch (p) { case -1: … }` when it holds a place: its `bindDefaultParameter` writes
the slot after its last place but the one past it, only its temporaries' clears following, so a resume there passes the
guard to its case; past it the guard reads `p >= 0 ||` first.
`callCode` emits `rt.copy` on an argument's value, and `defaultCode` on a default's, unless `owned`
(`expression-steps.ts`) holds for it. `beginFunctionDefaults` and `enterFunctionBody` emit no code.
A `return` is its value, its check and
`return v;`, or `return rt.VOID;`; an `exit` in a function's region has no save. A file's function reads its file's
top-level variable, or after the value and its checks writes it, where the activation holds it; until its `let` ran
(tested as `a.bindings.has("n")` for a variable `n`), the read is `rt.unset` and the write `rt.unsetStore`. Plan validation refuses a file function's parameter named like its
file's top-level variable and a call whose destination some path leaves set, so the generator reads neither. A
function's `return` writes only the return: the driver releases the handles its frame still holds.

A `repeat` or `for` loop evaluates its expression once, in a block before its labelled `while (true)`; later rounds
read only the loop's state, frame slots in
`regionSlots`' order. The expression's entry checks it at the expression's place before the state is installed, so a
header that fails leaves the state as it was. A `repeat`'s count, a whole number of at least 0 (`repeatCount`, else
`TSR043`), is the rounds left: a round leaves when none is left, else counts itself off before its body. A
`for` loop's source goes through `forSource` (`TSR044`, `TSR045`), which gives the items the loop goes through,
copies only it holds, or a range's start, and their count; the position starts at 0, and a round leaves when the
position reaches that count. Otherwise each round binds its variables to the items at the position, as they are, sets
the cells it bound to `null`, and advances the position, all before the body: a key and value pair's two cells always,
a single variable's cell unless it holds a number, which references nothing (one `null` in a list of non-integer
numbers makes V8 box the whole array); a range has no cells. Items below the position are not the loop's state (the
runtime coordinator's fault-frame ruling of 2026-11-15, §11) and no reader reads them, so the source references no
value a round took.

A global's declaration is two calls in its block, which place its faults: `beginGlobal` at the
declaration's place (`TSR001`, a name the globals hold already, which a compiled plan's session never has), then the
start value, then `declareGlobal` at the start value's place (`TSR058`, its check). An assignment of a whole value to a
declared global is the value, its type check, then `assignGlobal` at the target's place. Both entries store a copy, so
generated code copies nothing before them. A `+=` whose left is the target variable's name, read directly or live
through its reference (`readsOwnLive`), whose right side cannot change that variable's list (`mayChangeHeld`), with no
part checks and either no type check or a list type check goes by its target, its left never a copy: a file's top-level
variable, or one a block shares, to `rt.appendField`; any other local, a loop variable or a parameter to
`rt.appendSlot`, with the slot's own value as `left`; a declared global to `rt.appendGlobal`. Any other is the whole
join. A `+=` into a property or an element whose left reads the same
property, or the element at the same index temporary, of the same prepared reference goes under the same conditions to
`rt.appendProperty` or `rt.appendIndex` (`joinsInPlace`, `mayChangeValue`). Through a handle that is or leads to a
speaker, `rt.appendProperty` decides at run time, as `rt.storeProperty` does. Where the entry returns `false`, the join,
its check and the store run as any value's. The entries: `src/runtime/entries/stores.ts`, `AppendFacts`;
`src/runtime/entries/support.ts`, `append`, and the entries that call it. An `otherwise`'s fallback check, which the
type core's candidate route gives, runs on the fallback's way only, after it, as `rt.fallbackCheck` at the fallback: in
an expression, and before the store of a lowered `otherwise`'s `storeTemporary`; a lowered call's `default:` with a
fallback check uses `rt.acceptDefault` at the default value's span, below. The part checks of a `let` or an assignment,
which only the candidate route gives, run after its type check, at the stored value's place, as `rt.partChecks` with the
plan's checks in their order, before the store; such an assignment is stored whole, never offered to an append entry.
Refused by name: a fallback check beside a type check, a logical check or a probe on a `storeTemporary`
(`instruction:storeTemporary:fallback-check`), which no compilation gives.

Speakers: a declaration is `rt.declareSpeaker` with one callback per property, in the plan's order, each evaluating its
start value with slots of its own at the property's place, as a `say`'s text callback does; a declaration of another
file runs at the startup, in `main.tease`'s root region, at its own file's place. The default speaker is
`rt.setDefaultSpeaker`, emitted with no test of its own: the name pass has refused an unknown speaker (`TSV005`);
a say's prepared speaker and its contextual speaker go into their temporaries' slots
(`rt.prepareSaySpeaker`, `rt.prepareSayContextualSpeaker`). `rt.say` takes the speaker the instruction names, the
prepared one, and a presentation the plan stores in a temporary; whether it stages the whole state is decided by
`sayStagesSelectively`. A read of the name `speaker`, which a plan holds only in a say's text, its pacing or a
speaker's start value (lowering makes one in a presentation a read of the temporary that holds the prepared message's
speaker), and that
temporary's read give the contextual speaker (`rt.contextualSpeaker`), from which a prepared path, such as a changing
method's receiver, goes on as from a value (`rt.prepareValue`); a speaker's name is a global, its property read by
`rt.property`. An instant `say` used as a value writes its message's handle (`K.handle`) into its destination's
slot, which `rt.property` and `rt.method` take. A paced `say` used as a value writes its handle
there too, before its await. A `say` whose text the plan prepared (its
`textTemporary`, as a prepared ask's question) passes that temporary's slot in place of its callback (`K.preparedText`),
which `rt.prepareSayText({ field }, P, value)` wrote, after its value, at the value's span. Refused by name: a
presentation that is no temporary read (`instruction:say:presentation`), which no compilation gives.

A store into a property or an element goes through a reference prepared into its temporary's slot. Its root is
`rt.prepareField` for a top-level variable of the region's file (its activation's field) or a variable a block shares
(its scope record's field), `rt.prepareSlot` for any other local, loop or parameter variable (`K.slot` its
`regionSlots` index), `rt.prepareGlobal` for a global or a speaker's name, `rt.prepareFrom` for a path on from another
prepared reference, whose first step names it as it stands (`"reference"`), and `rt.prepareValue` for any other
expression; its steps follow in path order (`rt.prepareProperty`; `rt.prepareReceiver`, the index's code,
`rt.prepareIndex`, both at the access's place, the index's own in `K.index.place`), `last` on the final call.
`rt.validateTarget` checks the target; the value, its type check and part checks at the value's place, then
`rt.storeProperty` or `rt.storeIndex` store it, copied. A join reads the current value through the handle
(`rt.referenceValue`); a property or index read on from it passes the handle with `K.object` `"reference"`, which names
the receiver as it stands; the join goes to an append entry (the join sentence above), else is stored as any other
value. `rt.release` ends the handle where the plan clears its temporary, whose slot is then unset. A region that writes
a root by a binding or an assignment by name while a reference prepared from it there, or one extended from such a
reference, is still to be read is refused at the write (`instruction:<kind>:held-root`, `src/plan/held-roots.ts`). A
call is left out of that analysis: a reference to a record's field or a global walks the binding by name where it is
used, goes on from a speaker it reached, or reads its copy, and a call cannot rebind a variable in a slot of the frame
that holds the reference. Where an author call, a wait, an instruction that may start a block or a change in place
stands between a join's current value and the join (`changesBeforeJoin`), the value is read where the path ends, and the
handle is swapped for `rt.prepareValue`'s on a copy of it, which the join reads. A wait counts in a plan without a block
too: time moves a timer's `remaining` and a medium's `position`. An author call, a stop or a change of another variable's
list (`mayChangeHeld`) is not counted for a join into a name alone whose variable no call and no block changes
(`callFixedReferences`, `src/plan/held-roots.ts`): a local,
a parameter or a loop variable no block shares, or a top-level variable that no block, no function a block
calls and no function the join's author calls reach writes, prepares a reference reading, or may change in place. Such a
join whose right side cannot change that variable's list either reads its current value live and goes to the append
entry, so a loop `xs += [f(i)]` grows linearly (#3669, #4589);
every other such join, a path's (#5144) and a global's among them, copies its list, work linear in the list's current
length, so repeated appends grow with the square of the length. A handle held across an author call or a stop stays in
its frame's slot, saved
with it. On `rt.YIELD` and `rt.CALL` the frame holds its own in the slots it saved; at a function's or a block's return
and at a transfer that leaves the frame (`rt.GOTO`) the driver releases the handles the departing frame still holds;
generated code releases nothing at a return or at such a transfer. A step after a key that may change a value is walked
again from the path's start before it (`rt.prepareAgain`), and a path the plan extends from an earlier
reference walks it again once its first key is complete (`referencePath`), as V30 §5 resolves each step when
its key has been evaluated; a speaker that walk crosses stays the path's start (#3620, #3643). An assignment's terminal
index is lowered apart and generated.

A read of the player's profile is `rt.playerProfileField` at the read's place, its value a copy of its own, stored as
it is; `player.copyFrom(playerProfile)` is `rt.copyPlayerProfile` at its instruction's place. A read of `debugMode` is
`rt.debugMode()`, without a constant and a place, written into its slot where it is evaluated, as a name's read is: the
host may change the flag at any later wait (V30 §38).

A call whose callee is a name is `rt.builtin` for a function the library serves (the conversions, `toJson` and
`fromJson` only with a literal `files: false`; `hashText`; the random, numeric and list functions; `script`; the clock
functions; `escapeMarkup`) and `rt.host` for any other name, at the call's place, a host call's `TSR011` at its
callee's. Its arguments are evaluated in written order into one array, the `default:` left out, and passed as they are:
both entries read copies. `rt.builtin` gives a new value; `rt.host` gives a copy of what the host returned. Generated
code copies either where it keeps it, as it copies every call's result (`owned()`). `fromJson`'s expected type, where the plan
gives one, goes in its constant (`expected`). The one exception is the holder rule: an argument goes
through `rt.copy` when an argument after it may change a value in place (`mayChangeValue`) and it is not a literal: a
host call, or a method that changes its receiver. A conversion's `default:` makes the call give `[value, owed]`; only
when owed is the default evaluated, in a block counted toward `STRUCTURE_DEPTH`, and checked by `rt.acceptDefault` at
its place, its constant naming the call's place, where a repair warns. Refused by what each lacks: a core built-in that
runs as an instruction (`expression:call:<name>`) and
another callee (`expression:call:callee`).

A `load` is its key, then `rt.storageLoad` at the load's place, its constant the key's place, the load's type and
whether it repairs by it; its value is the stored value's copy or `null`, a value of its own, stored as it is. With
an expression default it gives `[value, owed]` into the slot after the held key; only when owed is the default
evaluated, in a block counted toward `STRUCTURE_DEPTH`, then checked and repaired by `rt.storageDefault` at its place,
its constant the load's with the load's place, where a repair warns.

A default that runs instructions is lowered in three steps: a probe (`storeTemporary`, or a file conversion's
`fileStore`, with `defaultTemporary`), a `jumpIfFalse` on whether the default runs, and the default's instructions with
a last `storeTemporary` into the probe's temporary. The probe is its `load` or call without the default, its `rt.storageLoad`, `rt.builtin`,
`rt.fileStore` or `rt.method` with `defaulted`, whose `[value, owed]` its two frame slots take; a `get`'s found entry, the receiver's
own, through `rt.copy`. They stand through a stop in the default, which resumes through the waits' dispatch, so the
probe runs once. The jump and the default are an `if`'s. A `load`'s last store is an ordinary one: its type check
where the compiler knows the load's type, then a copy unless nothing else holds the value (V30 §18); where it repairs
by its type, as every typed load does, it is
`rt.storageLoadedDefault` with its type check, the type it repairs by, and the key and place of the probe's load,
given the probe's slot, which holds the load's value or `null`, and the default. A call's or a file conversion's
(`defaultOf`) is `rt.acceptDefault` with its operation, the place of the probe's call or `fileStore`, its type check
or, on the candidate route, its fallback check, where it has one, and `fromJson`'s repair, given the probe's slot and
the default. Either entry gives a new value. A repair on another store, or on a load whose key is not one text
(`instruction:storeTemporary:repair`), is refused by name: no compilation gives one.

A method call is `rt.method` at the call's place: its receiver first, then its arguments as a call's, with the holder
rule and a `get`'s `default:`; the entry reads the receiver as it is when called, so a change an argument makes to it in
place is seen. Its result may hold parts of the receiver and the arguments, which generated code copies where it keeps
it, as every call's result. A method that only reads takes its receiver as the expression gives it, except that a path
whose root is no variable copies that root where it is written (`rt.copy`), before the path's
keys and the arguments, unless nothing else holds it; one that may change its receiver (`receiverChangingMethodNames`)
takes a variable alone as its read, the stored value itself, and any other receiver as generated code selects it, as a
store selects its target (`referencePath`): the root's call and one per step into the call's slot, then
`rt.referenceValue` at the receiver's place, the call, and `rt.release` of the handle.
**The holder rule** (an operand is read when it is evaluated, V30 §5) says where this change adds a copy, not every copy
generated code takes: a value is copied with `rt.copy` by the holder that keeps it across a later operand of the same
expression that may change a value in place (`mayChangeValue`), unless nothing else holds it (`owned`); an `otherwise`
copies nothing where it chooses: the holder that keeps its result across such an operand copies it. A default that a
call or a `get` accepts is a copy already (`rt.acceptDefault`), as a `load`'s is (`rt.storageDefault`). The holders: an
operator's left operand (that of `and`, `or` and `otherwise` only where it is read through a prepared reference, as
their right one runs only when the left does not decide; not that of a join offered to an append, which is offered only
where nothing changes the left before the join); a call's argument, which is copied
unless it is a literal, also when nothing else holds it; a tag query's operand; and an index read whose key may change a value, whose receiver's
calculated root (`calculatedRoot`) is copied where it is written, as a method receiver's is, while the steps after it
are read as on any receiver, so that a speaker the copy holds is gone on from live ([V30
§5](../../../docs/specifications/accepted-syntaxes-v30.md#a-path-is-resolved-once-and-used-where-it-leads)). A receiver
read from a variable is a path, read after its key, and every other operand is held as the value itself. An index read
after a step whose key may change a value (`keyChangeAfterStep`), or of a prepared reference whose key is more than a
value already evaluated (`settled`), is read as a prepared path (`index`, `selectReceiver`); so is a changing method's
receiver that is no variable alone, and a receiver path an argument or a key on it may change, its value read after the
arguments where one may. A receiver the plan prepares, where an argument runs instructions, is checked where the plan
checks it (`rt.validateReceiver` at that instruction's place), before the argument's instructions run; at the call's
instruction generated code reads it through its handle at its own place (`rt.referenceValue`), after the remaining
arguments where one is more than a value already evaluated, else before them, and gives value and handle to
`rt.method` (`K.receiver` `"reference"`); the plan's clear releases it. A handle method (`remove`, with or without an argument, `pause`, `resume`,
`stop`) goes to `rt.method` as any method.

`showImage` is its image, then `rt.showImage(null, P, image)` at its instruction's place; `hideImage` is
`rt.hideImage(null, P)`. A tag query (`showImage tagged`, `findImages`, `findScripts`) is its operands, in written order
into one array under the holder rule, then `rt.tagQuery` at the query's place, its constant the plan's query with each
operand's place; its value is its own, stored as it is, also as `goto tagged`'s and `call tagged`'s destination.

Nesting deeper than `STRUCTURE_DEPTH`, 64 levels, is refused by the compile: `TSC013` at the first instruction past it,
in that instruction's file, and no plan (`depthRefusal`, `src/compiler.ts`); the emitter only checks that it writes
nothing deeper, so a level it writes that the measure missed is a defect `Error`. Each region counts from 0. A level is
a construct (an `if`, a
loop, a scope block, a parameter default; a source `if` is two, the `if` and its body's scope block; a chain, plan `if`s each the whole
false way of the one before, is one `if` however many links it has, every link's condition at the chain's level and
every way one deeper: a source `else if` chain or a `switch`'s arms, split where a condition's preparation, such as a
call, or the cleanup of the condition before it puts more than the next `if` in a false way) or an expression's block
(an `and`, `or` or `otherwise`, also at an expression's root, except an operand of the same operator, which shares its
block unless it is a checked `otherwise` or a logical fallback of one; a lazy `default:` of a function's or method's
call; or a `load`'s default). The registry row says where each part of a
statement counts. A construct
is emitted as at most two nested blocks, the shape the parse-depth probe nests per level
(`{ let e0; e0 = rt.x(); if (e0) { … } }`), but a `while` with a place in its head, whose head's constructs stand
three deep (the `while`, `if (p <= 2·at)` and its `switch`). A chain's two are its label's block and a
link's `if`; a held way's `switch` stands where an unheld way's scope block would. A tested path's block and the `if` past
the rest of one are no level: they are counted apart, at most `TEST_DEPTH` (64) inside each other, so that a test takes
no level from its author. Nothing else nests with the source.
It is a limit of generated code while the stage emits no outlined function (`docs/RESOURCE-LIMITS.md`,
`compiler.generator-structure-depth`): without outlining, deeper code cannot be generated
at all. For the probe's two-block shape it is about a third of the smallest depth measured, leaving room for a deeper
call stack at parse time, and three times the deepest admitted plan of the measured corpus (22, of its 161 packages
that build on 2026-11-21). No probe measured the three-block shape: 64 of its levels nest at most 192 blocks, where
the smallest figure below nests 368 (184 levels of two). Probe levels parsed, and the first refused
(`RangeError: Maximum call stack size exceeded`), on 2026-11-15:

| Where                                      | Thread, loading                                          | Deepest parsed | First refused |
| ------------------------------------------ | -------------------------------------------------------- | -------------: | ------------: |
| Pixel 4a, Android 13, Chrome 157.0.8103.38 | module Worker, `new Function` and Blob module `import()` |            184 |           185 |
|                                            | main thread, `new Function`                              |            364 |           365 |
|                                            | main thread, Blob module `import()`                      |            366 |           367 |
| Desktop, headless Chromium 155.0.8059.12   | module Worker, `new Function`                            |            433 |           434 |
|                                            | module Worker, Blob module `import()`                    |            432 |           433 |
|                                            | main thread, `new Function`                              |            856 |           857 |
|                                            | main thread, Blob module `import()`                      |            870 |           871 |
| Node v26.13.0                              | `import()` of a data URL                                 |          1,479 |         1,480 |
| Desktop, headless Firefox 157.0            | main thread, Blob module `import()`                      |          1,575 |         1,576 |
| Desktop, headless WebKit (Safari 27.2)     | main thread, Blob module `import()`                      |          2,854 |         2,855 |

The phone's and the desktop's figures were measured with the same probe on 2026-11-15; the smallest, 184 levels in the
Pixel 4a's module Worker, is the one the bound of 64 rests on. Node's is queue job `1115155346632d`, Firefox's and
WebKit's job `11151612019de1` (Firefox says `InternalError: too much recursion`). A
deeper call stack at the moment a module is parsed lowers them; generated modules load in a Worker. Three plans of the
corpus nest deeper than 64, all of `tests/families/copies/choice-values/bound-choice-option-forms.mjs` (129, 257 and
513 levels), which the compile refuses.

A frame slot is unset (`= undefined`) where its lifetime ends and nowhere else, on each way the plan's
`slotLifetimes` gives (`endedOnWay`) but a `goto` of a label's, whose slots the driver clears (`TransferEntries`): a
scope block's locals before its end, a round's variables and its body's locals
before a `continue` (also a round's own end) and a `break`, a loop's state on its exits, and a temporary's where the plan
clears it, as the runtime's contract says (`src/runtime/chain/README.md`), since a message handle left in a slot keeps
its record. For frame-slot temporaries, plan materialization instructions (`storeTemporary`) and temporary cleanup
(`clearTemporary`, `clearTemporaries`) retain their original order and lifetimes.

`FRAME_LOCALS`, 1,024, is how many of a region's frame slots are native locals; slot `j` at or above it is `f[j]`, at
its own index, where the runtime coordinator's fault-frame ruling (2026-11-15) keeps a promoted slot. It is the
compiler coordinator's development bound of 2026-11-16, not a language limit: no plan is refused by it and no run
differs. It rests on two facts. A native local is part of the function's frame on every call. And one function of
140,000 locals overflows Node 26's stack when it is entered, whatever its body, while 70,000 run (queue job
`1116060523f11f`): sibling loops and blocks reach that from source. 1,024 locals are about 8 KB of frame.

**Native bindings.** No function the stage emits declares more than `NATIVE_BINDINGS` (`FRAME_LOCALS` +
`LOCAL_SLOTS` + 7, 1,095) bindings, whatever the plan. These are every `let`, `const`, parameter, function and `catch`
declaration the generator writes; it writes no `var`, and labels (`L<id>`, `B<n>`) are no bindings:

- the module: `K`, the constant pool, and `program`;
- `program(rt)`: `rt`, since it returns each region as a function expression, however many the plan has, and `X` where
  the plan has fixed values;
- the function that `rt.fixedValues` is given: an `rt` of its own, the library of the fixed values;
- a fixed value's function: its own expression slots, at most `LOCAL_SLOTS` and `s`;
- a region's function, `file<k>(fr)` or `f<id>(fr)`: `fr`, `a`, `f` and `V`, its catch's `e`, and `p` where it dispatches
  (`region.ts`); the frame slots, at most `FRAME_LOCALS` locals
  `r<j>`; the expression slots, as many locals
  `e<n>` as the instruction needing the most uses, at most `LOCAL_SLOTS`, then `s` if one needs more. An instruction's
  block declares none: every expression writes each slot it reads before it reads it, which `checkSlotWrites` checks
  as each expression is generated and refuses, as a fault of the generator, if not;
- a `say`'s callback, `() => { … }`: a function of its own with its own expression slots, at most `LOCAL_SLOTS` and `s`.
  A `say` has one for its text and one more for a pacing value, each an argument of `rt.say` and no binding of its
  region's function, so their number does not widen any frame; each call of one has its own.

Imports: `src/plan/` and named exceptions, each for one fact the stage must not copy:
`src/operand-labels.ts`, the labels by which runtime messages name an operand, which `expressions.ts` and
`expression-steps.ts` put in each entry's constant; the built-in functions' name lists (`src/conversions.ts`,
`src/list-function-rules.ts`, `src/numeric-functions.ts`, `src/random-functions.ts`, `src/temporal-builtins.ts`, and
`src/language-facts.ts`'s `CORE_RUNTIME_BUILTINS`), by which `expression-steps.ts` sends a call to `rt.builtin` exactly
where the runtime's `builtinValue` serves it; the names of the methods that change their receiver (`src/list-methods.ts`'s
`receiverChangingMethodNames`); and, because
the stage's output is calls to the entries, the type `GeneratedLibrary` (`src/runtime/entries/library.ts`, which reaches
the families' interfaces and constant types in the entries' files) and the value `RUNTIME_ABI`
(`src/runtime/entries/abi.ts`, a file of its own, so the generator loads none of the entries), that interface's level,
which the table names. No runtime file imports the generator. A broken rule is named in `K` by its key (`notBoolean`'s
`"condition"`, `"and"`, `"or"`, `"logical"`), which the runtime resolves, never by its text. A condition is tested
before its use, as in `if (typeof e0 !== "boolean") rt.notBoolean(K[1], 4, e0);`.

Every call of an entry is written by `entryCode`, `copyCode` or `frameCode` (`entries.ts`), typed by the entry's own
parameters.
Three checks hold the generated calls to the library:

- **The type check.** A call through `entryCode` whose type arguments are inferred fails the type check when its name
  is not one entry's, its values are not that entry's, or a member of its constant's static type, as `keyof` shows it,
  is not a member of the entry's constant type with no other field; unions of names and of constants included. Outside
  the claim: a field the static type does not show, a cast (`as`, `any`), a suppressed diagnostic, and type arguments
  written by the caller, on `entryCode` or on a generic wrapper of it.
- **The source test** (`entries.test.ts`). In this folder's sources, it refuses any reach of `entries.ts` named by a
  string literal but a plain named import (a namespace, default, renamed or string-named import, a re-export, a dynamic
  import), and any identifier `entryCode` or `copyCode` but its declaration, such an import, or the callee of a call
  without written type arguments; and no string or template fragment outside `entries.ts` may contain `rt` as a word
  (`entries.ts` also writes the module's head that declares it). It is a check against the forms a builder writes by
  habit, not a proof that no emitter is reached another way.
- **The emitted text.** Before a module's text a test loads through `loadPlay` is imported, its syntax tree is read
  (`emittedEntries`, `tests/helpers/generated-play/emitted-calls.ts`): `rt` may appear only as the parameter of
  `program(rt)` and of the function in `rt.fixedValues((rt) => …)`, and as `rt.<name>`, called, compared with `===` or
  `!==`, or returned; when the session calls `program(rt)`, each such name must be its library's, each one called a
  function.

Not claimed, each a deliberate construction, with what still catches a wrong call through it:

- an emitter reached through a module specifier that is not a string literal (a dynamic `import()` of a template
  literal, or of a parenthesized string) and then held or renamed: for a name the library lacks, the emitted-text check
  refuses the module's text loaded through `loadPlay`; nothing catches a wrong constant;
- a name assembled from fragments none of which spells `rt`: for a name the library lacks, the emitted-text check
  refuses the module's text loaded through `loadPlay`; nothing catches a wrong constant;
- type arguments written by the caller, or a cast: the emitted-text check likewise; nothing catches a wrong constant;
- a field whose type stays while its meaning changes: only a test that states what the play gives.

A constant value that holds a field its static type does not show (a wider value held under a narrower type, or a
class's `private` or `protected` field) passes the type check, and nothing catches the extra field.

So a form's code compiles only on a tree whose library has its entry. A slice that emits a call to an entry is built
on such a tree and merges only when its stated plays pass there; none is skipped because an entry is
missing. A slice ahead of its entry refuses the form by name, and emits it once the entry exists.

`generateJavaScript(plan, { form: "counted" })` is the counted form (#7745), for a host that plays a script to test it
and wants to know which code ran and with which values. It is `program(rt, m)`: the release form's code and table, and
beside them calls of `m` (`Meter`, `meter.ts`): `m.at(index)` where each instruction of the plan runs, by its index
there; `m.way(index, holds)` where a condition or a loop's round takes its way; `m.write(...)` where a variable gets a
value; and `m.value(look, value)` where an expression has left its value, `look` its index in the program's `looks`. Not
told are a literal, a `+` whose value a store's entry makes, and a default's probe. Where a chain of `and`, `or` or
`otherwise` is left early, the operation that was decided is told and the whole, not those between them, which have the
same value. The host makes `m` and keeps the counts, so the module still holds no state. No player's session runs this
form: the host gives `loadBuild` a program that passes `m`.

## The contract

- **Input.** The stage reads the plan a compilation returned and marked, that object itself (`isCompiledPlan`,
  `src/compiler.ts`), and, for the debug form only, the statements that compilation recorded beside the mark
  (`compiledStatements`), and nothing else. Any other plan, however exact a copy (its JSON text parsed or loaded, a
  `structuredClone`, a spread), throws `UncompiledPlan` first, under `unadmitted: "stop"` too. For one form and one
  generator version, two compilations whose plans have the same JSON text (`writeJson(plan)`, the bytes `planSha256`
  is taken over) give byte-equal modules and tables; the debug form's, when they also recorded equal statements (ADR
  0028 point 1). The owner's decision (2026-11-20): generating happens where compiling happens, on the same object; at
  the cutover a package that carries only a plan is rebuilt from its source, never regenerated from its plan.
- **Admitted forms.** The instructions are the closed set of `instructionCode` (`instructions/dispatch.ts`) and the
  constructs of `constructCode` (`control.ts`); the expressions are those `STEPS` (`expression-steps.ts`) gives a
  step. Every file's root region, every author function's and every timer's, media and button block is generated.
  `instructionCode` names every kind, so a new one fails the type check there; a construct's outside its construct is
  refused as `instruction:<kind>`, which no compiled plan holds. Every other form
  throws `GenerationRefused`, naming the form; `form: "debug"` with `unadmitted` throws a `TypeError`; any other
  exception is a defect.
- **The module.** An ordinary ES module: a header line naming the generator version and the plan's digest, the
  constant pool `K` as JSON text, and `export default function program(rt)` (the debug form's `program(rt, d)`, the counted form's `program(rt, m)`), which
  returns the program's files, functions and blocks as function expressions. `programModule` takes the indentation out
  last; "unindented" below is said of a region's lines before that. `rt` is one session's library; generated code changes no constant, and nothing outside
  `program(rt)` holds state, so two sessions share none. Each region is a function `f(fr)` in the waiting form
  (`src/runtime/chain/README.md`, "A region in the waiting form"; `region.ts`): `a = fr.activation`, the activation
  record whose bindings are the file's top-level variables by name; its slots from `rt.load(fr)`; one `switch` over
  the resume places it is entered at; and one `try`/`catch` whose catch is `rt.fault(e, fr, V()); throw e;`, by which
  `loadPlay` knows this form: a text that reads no `rt.fault` is refused. Its cases are the places a session
  enters it at: `main.tease`'s start place and, after the startup, its entry; another file's entry; a function's entry;
  each await, completed-call continuation and handoff boundary, inside the code where it stands; and each label's place
  `2L`, at the top level of its file's root region before the instruction or construct that starts at `L`, since a
  label stands only between top-level statements (V30 §26), unless a range starts at `L` or the instruction before `L`
  wrote that case. A call's place
  `2(i + 1)` is inside its construct as an await's `2i + 1` is: the lowering writes after each author call the
  instruction that takes its value (`evaluate`, a `let`, a store, a temporary's store, a `return`), and a source block's way or
  scope ends in its scope's close, a lowered `and`, `or` or `otherwise` way in its temporary's store and a loop's body
  in its jump back, so no compiled plan has a call, an author's or a file's, as a construct's last instruction. Where an `if`, a scope block, a loop's head or body or a parameter's
  default holds such a place (`resumeDispatch`), the region, a file's root or a function's, is entered in the middle
  and its outer switch is on `let p = fr.place`, the place being resumed until the code reaches it, then `-1`. Before
  an `if`, a loop or a default, a label for each case written inside it forwards there; the `if` picks the way by `p`
  without evaluating its condition, and a way, a body or a default holding a case is `switch (p) { case -1: … }`. A
  chain of `if`s (the depth paragraph's) is one labelled block `C<i>: { … }` of its links' `if`s, a taken link's way ending in `break C<i>`,
  then the last `else`, which falls through the block's end; held, its labels stand once before the block, each link evaluates its condition only while `p < 0` and
  picks its way by `p`. A `while`'s head holds the places up to `2·at`, `at` its `loopStart` (the completion of a call that ends the head is
  `2·at`). A loop with places only in its body runs its expression and its round's head (a `while`'s head and
  condition) only while `p < 0`; a `while` with one in its head runs its head and condition while `p <= 2·at`, the
  head as `switch (p) { case -1: … }`, so a fresh round (`p` is `-1`) starts it, a head resume finishes it and a body
  resume skips it. A scope block holding one has no block of its own. A region without one
  keeps `switch (fr.place)`. Without the option, a place `enteredPlaces` (`src/plan/resume-rows.ts`) gives a region
  with no case is a defect, thrown as a plain `Error`. An instruction's or a label's resume case is written only through `resumeCase`
  (or `awaitOf`), whose lines a writer returns unwrapped at its own top level. In either mode, the walk checks that each
  unindented instruction resume `case` stands directly in a switch, is an entered place of its own instruction (`2i + 1`
  or `2i + 2`), and is written once; it writes a label's case itself (`ControlHooks.label`) and checks it alike at
  `2L`, and a destination's (`ControlHooks.destination`) at `2k` where it reaches instruction `k`. That a writer has not wrapped those lines in a block of its own is the writer's
  obligation, which the walk does not check. An unindented declaration in an instruction's, a condition's or a loop's
  entry or round code, which a switch's cases or a flattened scope block would share, is a defect too.
- **The table** (`places.ts`; its description and check, `src/plan/generated-table.ts`): JSON-safe and bound to the plan by `validatedPlanSha256`. It names the
  generator version and the interface level of the entries the module calls (`runtimeAbi`, today's `RUNTIME_ABI`),
  which `loadBuild` requires the runtime to run. A place is one instruction and one span, registered once, the
  start and the entry of each file first, but for a path's preparation (`openingInstructions`); its row is the instruction
  alone where the span is that one's own. A span is its
  start and length alone, and `spanLines` gives the lines and columns (`src/plan/table-spans.ts`). A fact names
  an operand by its place, so those the code does not name are registered after the code's. `facts` is everything else a play reads of the plan
  (`src/plan/program-facts.ts`), written once from the plan's analyses, so the build load runs none of them;
  `debug.receivers` are the reads a method is called on.
- **Fixed values** (`fixed-values.ts`): each of the plan's `fixed` is a function of `X`, which works the value out where
  a use calls it, `rt.fixed(null, P, X[n], isPart)`: anew, but once a session for the uses that only read a part of it
  by a property or an index (`isPart` `true`), so that a read in a loop does not grow with the value. `rt.fixedValues`
  gives these functions a library of their own, whose `P` is one of the table's `fixed`: a list of the values' places,
  since a value belongs to no instruction. Both forms have the same code for them, so Debug's trace shows a use as one
  value.
- **The table is read back** (`held-table.ts`, `holdTable`). The module names a place, a slot, a function or a Debug stop
  by its number, and a play finds what it is in the table. So before a generation gives a program out, in any form, it
  reads the table as a play does (`readGeneratedTable`) and compares all it finds, the whole of `ProgramFacts`, with a
  second answer: from the plan's own analyses, which it trusts, and from the numbers it gave while it wrote the module
  (`GivenNumbers`): the places, the slots of a function's parameters, the orders of a call's arguments, and in the debug
  form the marks, unit rows and event holds. `generate` takes the registry of the places (`PlaceRegistry`) before it
  calls the table's writer, and gives the writer lists of its own of the places and of the marks, which are frozen; so
  the writer cannot change what its table is held against. Each instruction has its complete second answer
  (`planSites`), written apart from the writer's (`siteFacts`), so that a mistake in either shows; a field added to
  `SITES` does not compile until it has one there. A table that `readGeneratedTable` refuses, or a difference, stops the
  compile with a plain `Error` that names the row. The check compares what `readGeneratedTable` reads with the trusted
  plan analyses and the values recorded when the generator assigned numbers. It checks the returned form. It cannot
  establish that the generator chose the right values in the first place or emitted the intended code. Tests hold that,
  and what both answers take from one rule of the plan, such as `instructionDraws`, `sayStagesSelectively` or
  `transferDestination`; of Debug's rows also the draws of a unit, the receivers and the holds only its driver takes.
  Nor does it hold `planSha256` and `planVersion`, which say what plan the table is of: no analysis has them again.
- **Entry calls.** Every call of an entry with a constant is `rt.<entry>(K, P, values…)` (not `rt.copy(value)`,
  `rt.release(h)`, `rt.debugMode()`, nor the frame's `rt.load`, `rt.save`, `rt.fault` and `rt.await(R)`): `K` the entry's constant, pooled
  and read as `K[n]`, or written `null` where it is `null`; `P` the place it fails at; the values native ones in source
  evaluation order, but a `say`'s text, a callback (a pacing value is a second callback). Another place an entry may
  fail at is a place ID in its `K`, never a span. A source-sized part goes as one array (a collection's items, a dict's
  keys and values), never as spread arguments. Each call's types are the entry's own (`entries.ts`); what each entry
  does is the runtime's contract, in the family file that declares it, called as `src/runtime/entries/README.md` says.
  An `exit` of instruction `i` is `rt.save(fr, 2i, V()); return rt.exit(null, P);`: `rt.exit` gives `rt.EXIT`, which is
  not thrown and is never an author value. A `goto` of a file is `return rt.gotoFile(null, P);`, with no save or clear
  before it, its destination plain or picked (the entry draws a pick); a computed one, also `goto tagged`'s tag query,
  is evaluated first as any operand and passed, `return rt.gotoFile(null, P, v);`. A file `call` of instruction `i` is
  `rt.save(fr, 2i, V()); return rt.callFile(null, P);`; for a computed destination `rt.beginCallFile(null, P);` (the
  depth check), then the destination's expression as the transfer holds it, `SAVE(2i)` and `return rt.callFile(null, P,
  v);` (what the lowering puts before the transfer runs before all of it). Nothing is unset before it, and the frame
  resumes at its case `2(i + 1)` when an `end` returns to it; a block its destination makes due starts above the
  called root, as above.
  A `goto` of a label is `return rt.gotoLabel(null, P);`, with nothing saved, unset or
  ended before it: the driver clears the frame on `rt.GOTO`. Generated code returns the result of an `end`'s call (`return rt.end(null, P);`),
  which fails at `P` as `TransferEntries` says; else the caller's frame resumes at its call's `2(i + 1)`.
- **Operand facts.** Where an entry's constant takes `OperandFacts` (`src/runtime/entries/values.ts`), generated code
  gives the operand's place, its label by the rule of the message that reads it (`src/operand-labels.ts`), its source
  name and whether it is a literal; other constants are as their family declares them.
- **Evaluation order**, decided here: a dict key is checked before its value is evaluated, a range's start before its
  end, an index read's index before its receiver is checked (V30 §5); each template part is converted and appended,
  with the literal text after it, before the next part; `and`, `or` and `otherwise` evaluate their right operand only
  when the left does not decide, and `and` and `or` check each operand is true or false; a `let` checks its name before
  its value; a store's value is type checked and its parts checked where the plan checks them, then written, as a copy
  unless nothing else holds it; an instant `say` evaluates its text in the callback `rt.say` stages.
- **A tested path** (`testedPath`, `src/plan/tested-paths.ts`), what `is`, `==`, `!=` or a `switch` tests where it may
  lead to nothing, writes `null` first, then its steps in a labelled block, `B<n>: { … }`, which a step that finds
  nothing leaves (`if (e === undefined) break B<n>;`), releasing the reference the path holds; the value found ends the
  block. Where a key runs instructions, the lowering prepares the steps before it with `reached`, the temporary of the
  path's value, and jumps past the key and the rest of the path where they found nothing
  (`src/compiler/lowering/tested-paths.ts`).
- **Failure.** A fault is the runtime's, as its contract states (`src/runtime/entries/README.md`, "A fault"). The region
  records the fault through `rt.fault(e, fr, V())` and rethrows it.
- **Code shape.** Constructs, expressions and plan data are walked with explicit stacks, not recursion, so the
  generator's stack does not grow with the source, and the parser's grows only with `STRUCTURE_DEPTH`'s levels.
  Expression code is flat statements over slots: at most `LOCAL_SLOTS` (64) JavaScript locals, the rest elements of one
  local array; a region's frame slots likewise, at most `FRAME_LOCALS` (1,024) locals, the rest elements of `f`
  ("Native bindings"). No per-operation object with closures or accessors is emitted; a `say`'s callback is the staging entry's
  argument.
- **Version.** `GENERATOR_VERSION` (`model.ts`) is the published output's version: its declaration says it moves
  when a form's output changes for a plan that form generated before, and
  `generateJavaScript`'s comment that it covers `regionSlots`' and `planNames`' order. CI fails a change of output for
  an unchanged plan of a stored set of the stage's test programs that leaves it
  (`tools/generated-comparison/version.mjs`). It does not see a change no program of the set shows. A change that admits
  a form moves no version and adds a program of that form to the set, so that a later change of its output is seen.
- **Verification.** Tests check that a copy of a compilation's plan is refused, byte-equal output for two compilations
  of one source, the admitted forms and the refusals by name, growth with depth and width, and the admitted forms'
  plays, stated or frozen (`playGenerated`, `frozenPlays`), each from a source that compiles. Generated code runs in tests and
  plays a package's ordinary Playroom address (`?package=<id>`).
- `src/plan/names.ts` follows the language's scope rules: V30 §14 (block scope, no redeclaration of a visible name, the
  variables timer, media and button blocks share with their creator), V30 §12 (globals, whose names no variable shares)
  and ADR 0022 §3 and §5 (what a file's functions and global functions see, a top-level variable read before its `let`).
- Loading: the owner decided on 2026-11-14 that a Tease has no closed realm of its own; the Playroom's iframe is the
  sandbox and generated code is an ordinary module of the Playroom. How the module is loaded:
  [ADR 0028](../../../docs/decisions/0028-generated-javascript-execution.md), point 1.
