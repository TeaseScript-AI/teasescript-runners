import { AsyncLocalStorage } from "node:async_hooks";
import assert from "node:assert/strict";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type nodeTest from "node:test";
import type { TestContext, TestOptions } from "node:test";
import { fileURLToPath } from "node:url";
import type { TypeAnalysisRequest } from "../../src/type-inference/backend.js";

/*
 * long-comment -- invariant: what the list holds, how a listed test runs, and how to count the list
 * The tests that do not pass since the type core became the compiler's checker (#5692): each by the file its `test`
 * call stands in, its name, the issue whose landing lets it pass, and what holds it (#7288): a refusal of the candidate
 * route that it meets, the default, or `kind: "differs"`, where the route plans or errs and the test waits on a missing
 * or different error or warning; `refusals` (`MODES`) fails a default entry that meets no refusal. A listed test still
 * runs: reported skipped where it fails, failed where it passes; in a record run
 * (`RECORD_FROZEN`) only, skipped either way, its frozen rows kept, as a pass there checks no frozen answer (#5978).
 * `test: "*"` lists a file that fails at load or in a hook: the suite leaves it out but under `MODES`
 * (`suiteTestFiles`), and `node tools/test-output-filter.mjs dist/<file>.js` must fail for each. One literal array,
 * read as text (ruling 76302 on #5692); by issue:
 * `rg -o 'issue: [0-9]+' tests/helpers/core-refusals.ts | sort | uniq -c | sort -rn`. The issue of a refusal's
 * sentence or a differing answer: `core-refusal-issues.tsv` beside it. Which entries pass on a tree, and which
 * refusals each meets: `MODES`. The entries whose file is the Playroom's or reads it are `player-refusals.ts`', the
 * same format bound to this mechanism (`heldList`), so that the tests importing this list read no Playroom file
 * (#7354); `tools/check/player-readers.mjs` refuses an entry in the other list.
 */
// prettier-ignore
const LISTED: readonly Held[] = [
  { file: "tests/compiler-javascript/expressions.test.ts", test: "each compiled program of the generated family gives on generated code what its row states", issue: 2720 },
  { file: "tests/compiler-javascript/growth.test.ts", test: "a changing method's receiver of 20 steps generates one call per step, in order", issue: 3706 },
  { file: "tests/compiler-javascript/growth.test.ts", test: "a store through 20 mixed steps, or 20 property steps, generates and makes one call per step", issue: 4156 },
  { file: "tests/compiler-javascript/held-append-family.test.ts", test: "a += through a waiting author call gives the list read before its right side, for every target, kind and runner (#4589)", issue: 6421 },
  { file: "tests/compiler-javascript/held-append.test.ts", test: "a += through an author call keeps a copy of its left only where a call or a block may change it, giving the values it states (#3669)", issue: 5805 },
  { file: "tests/compiler-javascript/held-append.test.ts", test: "a join into a variable keeps its read-when-evaluated result, whichever list its right side changes (#3595)", issue: 6048 },
  { file: "tests/compiler-javascript/loops.test.ts", test: "a for loop over a list and over a dict's keys and values gives what V30 gives it through branches, waits, a waiting callee, continue, break and joins into its variable between waits, plain, restored, forked after a restore and forked", issue: 3706 },
  { file: "tests/compiler-javascript/methods.test.ts", test: "each program of the methods family gives on generated code what its row states, and its names are the plan's", issue: 5691 },
  { file: "tests/compiler-javascript/names-emission.test.ts", test: "each compiled program of the names family gives on generated code what its row states", issue: 2720 },
  { file: "tests/compiler-javascript/operand-captures.test.ts", test: "each operand witness says on generated code what V30 gives it, and ends at its exit or its stated fault", issue: 5767 },
  { file: "tests/compiler-javascript/speakers.test.ts", test: "each program with speakers gives the says, speakers, warnings and faults V30 §37 gives, and its names are the plan's", issue: 2819 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a += across a call adds to the value read before it, stored where the path leads after it, also saved at the call's stop", issue: 2819 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a detached path through two speakers goes on from the last one, also restored after its argument emptied the first", issue: 2819 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a handle read after an author call that changes its path in place is used where the path leads, also saved at each stop", issue: 5805 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a list joined with += into a variable, a property or an element calls the entry the generator routes it to, or none, and gives the join of the value read before its right side, restored or forked at each stop or not", issue: 5691 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a path rooted at a top-level variable is used where it leads after a call that changed it, also saved at the call's stop", issue: 3706 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a saved step meets the value it finds where the path is used, failing there as resolving fails on that value", issue: 3706 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a selector on a path is used at the position it was resolved to, and keys and values are read where the path is used", issue: 5805 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "a store, a -= and a method through a path are applied where the path leads after the right side and the arguments ran", issue: 3706 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "each program of stores through a prepared reference says what V30 §5 gives it, or fails at its step before its value", issue: 5691 },
  { file: "tests/compiler-javascript/stores.test.ts", test: "stores and joins through a prepared reference in a function's region say and fail as at the top level", issue: 5691 },
  { file: "tests/compiler-javascript/trace-declarations.test.ts", test: "the debug form builds every hook its declarations name, over the family", issue: 5691 },
  { file: "tests/compiler-javascript/trace-declarations.test.ts", test: "the release form builds no hook and names no trace", issue: 5691 },
  { file: "tests/compiler-javascript/waiting/blocks.test.ts", test: "a block a default's last bind or an if's or while's test makes due starts where the bind or the chosen way leads, plainly, restored and forked, in both forms", issue: 5691 },
  { file: "tests/compiler-javascript/waiting/blocks.test.ts", test: "a block a repeat's or a for's head makes due starts in the round it takes or past the loop, plainly, restored and forked, in both forms", issue: 5691 },
  { file: "tests/compiler-javascript/waiting/blocks.test.ts", test: "a default supplied and omitted, a record past its scope at a stop, successive rounds, a pair and mixed captures play as their lines say", issue: 3706 },
  { file: "tests/compiler-javascript/waiting/blocks.test.ts", test: "every opener of a shared record by every use a block makes of it, in a timer's or a nested block, plays as its lines say", issue: 6660 },
  { file: "tests/compiler-javascript/waiting/buttons.test.ts", test: "every opener of a shared record by every use a pressed button's block makes of it plays as its lines say", issue: 6660 },
  { file: "tests/compiler-javascript/waiting/files.test.ts", test: "each file conversion and lock plays as V30 says in each position an ask is admitted in, restored and forked at the top level, and one of each kind in every position", issue: 2768 },
  { file: "tests/compiler-javascript/waiting/functions.test.ts", test: "a callee's entry, its parameters supplied or left out, binds and fails as V30 says", issue: 5691 },
  { file: "tests/compiler-javascript/waiting/key-change-paths.test.ts", test: "a path whose later key or argument changes an earlier step is used where it leads, as V30 §5 says, also restored", issue: 4553 },
  { file: "tests/compiler-javascript/waiting/key-change-paths.test.ts", test: "a prepared part is consumed after the work its step or call still owes, and no later, for every lifted part", issue: 3706 },
  { file: "tests/compiler-javascript/waiting/key-change-paths.test.ts", test: "such a path across a stop is used where it leads, plainly, restored and forked", issue: 3706 },
  { file: "tests/compiler-javascript/waiting/labels.test.ts", test: "a goto of a label runs as V30 §26 says, wherever it and its label stand, also restored at each stop", issue: 6048 },
  { file: "tests/compiler-javascript/waiting/media-blocks.test.ts", test: "media cue and finish blocks run as V30 §22 says, wherever the play stands, also restored at each stop", issue: 6421 },
  { file: "tests/compiler-javascript/waiting/media.test.ts", test: "plays and stopAudio in a top sequence play as their lines say on the chain, restored at each stop or not", issue: 6584 },
  { file: "tests/compiler-javascript/waiting/speaker-paths.test.ts", test: "a random selector on a speaker path draws once, as one written draw does", issue: 3706 },
  { file: "tests/compiler-javascript/waiting/speaker-paths.test.ts", test: "a speaker a path crosses while it is resolved stays its start, as V30 §5 says, also restored and forked", issue: 4553 },
  { file: "tests/compiler-javascript/waiting/speaker-paths.test.ts", test: "paths on from the contextual speaker are used where they lead, as V30 §37 and V30 §5 say, also restored at each stop", issue: 4553 },
  { file: "tests/compiler-javascript/waiting/speaker-paths.test.ts", test: "paths on through a speaker's name are used where they lead, as V30 §5 says, also restored at each stop", issue: 2819 },
  { file: "tests/generated-play/due-family.test.ts", test: "the family's cells restored at every stop give their oracle's samples, says and ending", issue: 5783, kind: "differs" },
  { file: "tests/generated-play/due-family.test.ts", test: "the sample rule's numeric rows sample where the plan's expected results say, and the sample reaches its block", issue: 5783, kind: "differs" },
  { file: "tests/generated-play/due-family.test.ts", test: "under the due clock each cell of the \"media cursor\" table samples, says and ends as its oracle gives", issue: 5783, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a button reached through an untyped value faults: remove() with an argument, read or prepared before a call; a property read; a store, past a property step, past an index step and a join; and remove() removes it", issue: 6399, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a change's own arguments read the receiver before it changes, direct and through a prepared receiver, as today's", issue: 3706, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a compound assignment's read of its target through the prepared reference names the receiver by it: a property and a key", issue: 5691 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a for loop goes through its source as it was when it started, each round's value its own", issue: 5822 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a global's start value is checked, copied and set as today's, and a draw inside it fails as today's", issue: 4156 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a global's start value reads a speaker declared before it, and toJson reads a speaker's properties", issue: 4553 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a list's changes give today's results, list, failures and warning", issue: 3706, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a list's get of an index that is no whole number gives its default, as today's", issue: 6400, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a prepared path's property store into an element that has no such property adds it, as today's", issue: 6401, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a prepared receiver is checked before the arguments run, read at the call, and named by its handle", issue: 3706, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a prepared step through a property of a list's speaker or handle plays as its row, restored at each stop and continued on a fork of it", issue: 6669, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a profile's fields read and copied into the player match today's engine, also saved and restored at each stop", issue: 2819 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a property store into a global's value that has no such property adds it, as today's", issue: 6401, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a property store through a prepared reference that does not fit fails, as today's", issue: 6402, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a read gives the profile's field as a speaker reads its own; the copy replaces only the player's person fields", issue: 2819 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a receiver takes a copy of what it adopts, and a read of it in the call's own arguments is today's", issue: 3706, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a say shows a button, an object and a list holding it, the button once removed, a timer running and stopped, and a template part holding the button faults, also restored and forked at every stop", issue: 5691 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a say that fails leaves a global its pacing changed as today's", issue: 5691 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a set's and a dict's changes give today's results, receiver and failures", issue: 3706, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a speaker's properties are read and stored one property deep, through its name and a variable, as today's", issue: 5805 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a stopped play plays as its row states, plainly and saved, restored and forked at every stop, and a negative start fails at its operand", issue: 6584 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "a variable alone passed as it is equals preparing it with no step, for a global, a top-level variable and a slot", issue: 3706, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "at every stop of each listed waiting fixture's frozen play, the host's reads and a Continue capture are the verified record's, plainly and restored", issue: 6855 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "each waiting fixture selected for wall-clock replay, observed as a wall clock does, plays as its row states to its end, also saved and continued at each stop", issue: 6855 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "media-cue-failure: a source that fails to load warns, stops with no cue or finish, and its wait ends failed, blocking or async, plainly and saved, restored and forked at every stop", issue: 5783, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "no resume row stands inside the startup in the single-file fixtures or three startup examples: each row's instruction is at or after its file's entry", issue: 5775, kind: "differs" },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "the contextual speaker is the say's, the declaration's, or a prepared say's, as today's", issue: 2819 },
  { file: "tests/helpers/expected-play/expected-play.ts", test: "the library's entries are all classified, and each guarded entry refuses the wrong inputs made of the plays' calls or injected, what the matrix compares unchanged", issue: 6855 },
  { file: "tests/language-tooling/downstream-expression-stack.test.ts", test: "downstream expression frames traverse each public stage and resume on a constrained stack", issue: 5716, kind: "differs" },
  { file: "tests/language-tooling/downstream-expression-stack.test.ts", test: "expression continuations preserve short circuit, references, RNG, and user-call order", issue: 2768, kind: "differs" },
  { file: "tests/language-tooling/language-facts.test.ts", test: "a play command's file may follow its words, also inside an interpolation", issue: 2720 },
  { file: "tests/parser/angles.test.ts", test: "a plain number where an angle is needed, and other combinations, are errors that name what works", issue: 5811, kind: "differs" },
  { file: "tests/parser/angles.test.ts", test: "sum adds angles, while the other statistics and the numeric functions do not take them", issue: 6431, kind: "differs" },
  { file: "tests/parser/angles.test.ts", test: "the angles of a choice's buttons decide comparisons, cases, and type tests, as durations do", issue: 5711, kind: "differs" },
  { file: "tests/parser/media-syntax.test.ts", test: "invalid media forms are rejected with focused diagnostics", issue: 2720 },
  { file: "tests/parser/media-syntax.test.ts", test: "statically evident invalid media values are compile errors", issue: 2720 },
  { file: "tests/parser/parser-expression-stack.test.ts", test: "nested expression parsing preserves runtime order, grouping, and interpolation", issue: 2768, kind: "differs" },
  { file: "tests/plan/continuation-analysis.test.ts", test: "a wide list in a prepared reference is analysed without exhausting the native stack", issue: 5805 },
  { file: "tests/plan/instruction-plan.test.ts", test: "a declared place's plan names its written type, the type its store check uses", issue: 4156 },
  { file: "tests/runtime/chain/chosen-outcomes.test.ts", test: "collectionRandom at start value (main.tease:1:15): every answer, both forms", issue: 4156 },
  { file: "tests/runtime/chain/fixture-plays.test.ts", test: "each listed fixture's default play gives its frozen row, also restored and forked at every stop", issue: 6855 },
  { file: "tests/runtime/chain/paused-rows.test.ts", test: "a start value's draw has no position: it faults before the control is asked", issue: 4156 },
  { file: "tests/runtime/chain/saves.test.ts", test: "a handle whose path goes through a speaker's properties is saved by its root and the speaker it reached", issue: 2819 },
  { file: "tests/runtime/chain/saves.test.ts", test: "doubling the frames a save holds at a call from 128 to 256 multiplies the restore's counted array visits by at most 2.5", issue: 2768 },
  { file: "tests/runtime/chain/session-api.test.ts", test: "a kept settled media or timer handle does not make a session step walk unrelated values", issue: 3706 },
  { file: "tests/runtime/chain/speaker-mutations.test.ts", test: "a change through a variable that holds a speaker is the speaker's, and a copy of its property is not, before and after a restore", issue: 2819 },
  { file: "tests/runtime/chain/speaker-mutations.test.ts", test: "a fork's speakers are its own: two answers to one ask change only their own session", issue: 2819 },
  { file: "tests/runtime/chain/speaker-mutations.test.ts", test: "two sessions of one loaded build share no speaker", issue: 2819 },
  { file: "tests/runtime/chain/timer-saves.test.ts", test: "a save holds the stopped timer's record while its handle lives, and the next operation drops it after release", issue: 3965 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "a change inside a speaker's property through an element names the versions it read, in the order it read them (#4738)", issue: 2819 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "a change inside a speaker's property through an element reads the versions a call before it left (#4738): today's trace in every mode", issue: 2819 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "a change inside a speaker's property through an element, a key, a field, an alias, a parameter and its own name (#4738): today's trace in every mode", issue: 3706 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "a load by a computed key, found and missed with a default, beside a sibling: today's trace in every mode", issue: 5691 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "a parse's lifted default's final store: today's trace in every mode", issue: 6048 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "a speaker's properties under two names: today's trace in every mode", issue: 5805 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "kept to one dependency, a change after a walk again keeps its first cause and counts each other once (#4738, #4836)", issue: 4553 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "kept to one dependency, a walk again after an inline key, from a variable or a speaker's property, and a declined join count the causes they leave out once (#4738): today's trace in every mode", issue: 4553 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "today 11: speaker and handle properties are state that every name for them reads: today's trace in every mode", issue: 5805 },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "today 24: a rejected say inside a branch leaves no decision behind: today's trace in every mode", issue: 5730, kind: "differs" },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "today 25: a rejected say leaves no output, draw, or link behind: today's trace in every mode", issue: 5730, kind: "differs" },
  { file: "tests/runtime/chain/value-trace.test.ts", test: "today 6: a receiver kept for the rest of its statement is explained by the value it selects: today's trace in every mode", issue: 3965, kind: "differs" },
  { file: "tests/runtime/collections/collection-size.test.ts", test: "a host's list longer than the limit keeps working until something would make it longer", issue: 5691 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "a dict literal's remove of a key it does not have is a compile error with the runtime's text", issue: 6652, kind: "differs" },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "a dict runs each method of its contract, and fails without one with the compiler's text", issue: 3706 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "a key that is not text has one text when compiled and when run, which names the key", issue: 6653, kind: "differs" },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "a property gives its contract's value, and a name without one has one text when compiled and when run", issue: 6653, kind: "differs" },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "chance checks a known default for a missing dict entry", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "chance checks a known dict entry", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "contains on a dict or list checks the first union member's arguments", issue: 3965 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "dict clear rejects an extra argument", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "dict contains rejects an extra argument", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "dict contains requires a key", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "dict get rejects an extra argument", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "dict get rejects fallback instead of default", issue: 2720 },
  { file: "tests/runtime/collections/dict-operations.test.ts", test: "dict remove rejects an extra argument", issue: 2720 },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a dict cannot supply choices", issue: 5691 },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a dict literal's read and remove of a key it does not have are compile errors with the runtime's text", issue: 6652, kind: "differs" },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a get default of another type than its dict's values is the error, also one a function without types gives", issue: 2720 },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a key the compiler sees is not text, and ${dict}, are compile errors with the fix", issue: 2720 },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a list default with text is the error at the default also after a copy of the undecided dict", issue: 6467, kind: "differs" },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a list default with text on a dict a later store makes integer[] is the error at the default", issue: 6467, kind: "differs" },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a number default read before a dict's first store of text is the error at the default", issue: 6493, kind: "differs" },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "a widened dict value cannot initialize an integer", issue: 6552, kind: "differs" },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "adding to a copy of an empty dict default takes the copy's own type", issue: 3706 },
  { file: "tests/runtime/collections/dict-values.test.ts", test: "dict get, contains and clear report invalid arguments", issue: 2720 },
  { file: "tests/runtime/collections/list-functions.test.ts", test: "a number, text, or boolean equals only the same value of its kind, also among lists, and 0 equals -0", issue: 3965 },
  { file: "tests/runtime/collections/list-methods.test.ts", test: "a change through a set's first member is a compile error", issue: 6567 },
  { file: "tests/runtime/collections/list-methods.test.ts", test: "a change through a set's last member is a compile error", issue: 6567 },
  { file: "tests/runtime/collections/list-methods.test.ts", test: "a change through a set's random member is a compile error", issue: 6567 },
  { file: "tests/runtime/collections/list-methods.test.ts", test: "a count, list, or collection argument the compiler can see fails as it fails at runtime, whatever the receiver", issue: 3706 },
  { file: "tests/runtime/collections/list-methods.test.ts", test: "a list or set runs the methods of its kind, and fails without one with the compiler's text", issue: 3706 },
  { file: "tests/runtime/collections/list-methods.test.ts", test: "a property of lists and sets reads an element of a list in place and a copy of a set's member", issue: 6653, kind: "differs" },
  { file: "tests/runtime/collections/list-object-removal.test.ts", test: "a negative index fails on a list read", issue: 3746, kind: "differs" },
  { file: "tests/runtime/collections/list-object-removal.test.ts", test: "a negative index fails on a list store", issue: 3746, kind: "differs" },
  { file: "tests/runtime/collections/list-sort-set-operations.test.ts", test: "a host list given an element of another kind fails to sort when the script runs", issue: 3706 },
  { file: "tests/runtime/collections/list-sort-set-operations.test.ts", test: "the compiler marks 'by' in a misused collection method", issue: 2720 },
  { file: "tests/runtime/collections/list-sort-set-operations.test.ts", test: "the compiler marks 'items.reverse(1)' in a misused collection method", issue: 2720 },
  { file: "tests/runtime/collections/list-sort-set-operations.test.ts", test: "the compiler marks 'items.sort(1)' in a misused collection method", issue: 2720 },
  { file: "tests/runtime/collections/list-sort-set-operations.test.ts", test: "the compiler marks 'items.union()' in a misused collection method", issue: 2720 },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "a range from the host given to sum fails when the script runs, naming toList", issue: 6431, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "a range given to addAll is a compile error that names toList", issue: 3706 },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "a range given to sum is a compile error that names toList", issue: 6431, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList on a stored range takes no arguments", issue: 2720 },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList rejects a fractional end", issue: 6774, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList rejects a fractional start", issue: 6774, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList rejects the oversized range 0..1000 * 1001 at compile time", issue: 6652, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList rejects the oversized range 1..=1000001 at compile time", issue: 6652, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList rejects the oversized range 1..=2000000000 at compile time", issue: 6652, kind: "differs" },
  { file: "tests/runtime/collections/range-to-list.test.ts", test: "toList with an argument reports arity alone on an empty range", issue: 2720 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "a change through a set member does not widen its integer list", issue: 6567 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "a change through a set member property is lost with its copy", issue: 6567 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "a member is copied on insert, and first, last, random, and iteration give copies", issue: 3706 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "a member of a set of number lists cannot initialize an integer list", issue: 6552, kind: "differs" },
  { file: "tests/runtime/collections/set-members.test.ts", test: "a set of speakers cannot be saved", issue: 6669, kind: "differs" },
  { file: "tests/runtime/collections/set-members.test.ts", test: "adding through a set's first copy does not decide the member type", issue: 6567 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "adding through a set's last copy does not decide the member type", issue: 6567 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "adding through a set's random copy does not decide the member type", issue: 6567 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "an add of a list of text to a set of integer lists is a compile error", issue: 5822 },
  { file: "tests/runtime/collections/set-members.test.ts", test: "collections nest in every direction", issue: 5822 },
  { file: "tests/runtime/engine/runtime-equivalence.test.ts", test: "a prepared receiver that leads nowhere fails", issue: 3706 },
  { file: "tests/runtime/engine/runtime-equivalence.test.ts", test: "a prepared receiver whose index adds the value it names takes the change where the path leads after the index", issue: 5822 },
  { file: "tests/runtime/interaction/ask-boolean.test.ts", test: "compact and parenthesized askBoolean and askBooleans compile to the same plan", issue: 2720 },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "a choice object whose value is a list is checked before the choice opens", issue: 4552 },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "a choice of durations is a duration where the compiler checks numbers and durations", issue: 4657, kind: "differs" },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "a choice that returns text and numbers needs a place declared with a union type", issue: 3965 },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "a set option gives one button per member, in insertion order, like a list", issue: 2720 },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "an empty option list contributes no buttons, and a choice without buttons is an error", issue: 2720 },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "choice options the compiler can see are checked when compiling", issue: 4552 },
  { file: "tests/runtime/interaction/ask-choice-options.test.ts", test: "comparing a choice result with a value no button returns is a warning", issue: 5711, kind: "differs" },
  { file: "tests/runtime/interaction/ask-form.test.ts", test: "a form checks when it opens that each field answers within the type the compiler gave it", issue: 6855 },
  { file: "tests/runtime/interaction/ask-form.test.ts", test: "askBooleans asks with one toggle per text and returns their states in order, or null when cancelled", issue: 3770 },
  { file: "tests/runtime/interaction/ask-form.test.ts", test: "askForm reports what the compiler can see is wrong", issue: 2720 },
  { file: "tests/runtime/interaction/ask-form.test.ts", test: "fields the compiler cannot know open the form with the shape of their value", issue: 6855 },
  { file: "tests/runtime/interaction/ask-image.test.ts", test: "askImage is a reserved call whose arguments the compiler checks", issue: 2720 },
  { file: "tests/runtime/interaction/ask-integer.test.ts", test: "an askInteger prefill the compiler sees is no valid whole number is a compile error that names the fix", issue: 2720 },
  { file: "tests/runtime/interaction/ask-password.test.ts", test: "askPassword takes no prefill:, as a password is never suggested", issue: 2720 },
  { file: "tests/runtime/interaction/ask-questions.test.ts", test: "a question is text: a list is rejected, and a scalar is shown as text", issue: 2720 },
  { file: "tests/runtime/interaction/compact-plays.test.ts", test: "blocking interactions resume through ordinary expression contexts and parameter defaults never fail internally", issue: 6140 },
  { file: "tests/runtime/interaction/form-runtime.test.ts", test: "a form that cannot be built fails when it opens, with a message that names the field", issue: 3965 },
  { file: "tests/runtime/interaction/interaction-prefills.test.ts", test: "a prefill that is null or blank when the field opens starts the field empty", issue: 5691 },
  { file: "tests/runtime/interaction/interaction-prefills.test.ts", test: "a prefill the compiler knows is wrong is a compile error that names the fix", issue: 2720 },
  { file: "tests/runtime/interaction/interaction-rerun-settlement.test.ts", test: "an interaction reached a second time completes, also restored from its save while it waits", issue: 6583 },
  { file: "tests/runtime/language/control-flow-runtime.test.ts", test: "a draw from a range given by name, range: 3..=1, warns and stops when it runs", issue: 6566 },
  { file: "tests/runtime/language/control-flow-runtime.test.ts", test: "chance(-1) is a compile error that names the percentage", issue: 2720 },
  { file: "tests/runtime/language/control-flow-runtime.test.ts", test: "chance(100 + 1) is a compile error that names the percentage it computes", issue: 2720 },
  { file: "tests/runtime/language/control-flow-runtime.test.ts", test: "chance(101) is a compile error that names the percentage", issue: 2720 },
  { file: "tests/runtime/language/function-plays.test.ts", test: "a receiver path that reached a speaker goes on from it after a call replaces its holder", issue: 3706 },
  { file: "tests/runtime/language/function-plays.test.ts", test: "a store through a speaker path is used where the path leads after a call replaced or shifted what it goes through", issue: 5805 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "a prepared path is applied where it leads after the right side and the arguments ran", issue: 6669, kind: "differs" },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "a prepared receiver in a speaker's state keeps that speaker when a call replaces or removes its holder", issue: 4553 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "a speaker's property replaced or shifted through another name is used where the path leads", issue: 5805 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "fails an invalid prepared receiver before evaluating a user-call argument", issue: 3706 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "keeps a prepared speaker receiver when a call gives its variable another speaker", issue: 5805 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "parameters copy mixed nested and empty containers but keep the speakers and handles they hold", issue: 5805 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "preserves ordinary built-in order before later user calls in composite expressions", issue: 5691 },
  { file: "tests/runtime/language/functions-runtime.test.ts", test: "speaker parameters preserve speaker identity", issue: 5805 },
  { file: "tests/runtime/language/handle-members.test.ts", test: "a member that a handle does not have or cannot assign fails with one text when compiled and when run", issue: 6466, kind: "differs" },
  { file: "tests/runtime/language/handle-members.test.ts", test: "a value outside a property's domain fails with the domain's text when compiled and when run", issue: 6466, kind: "differs" },
  { file: "tests/runtime/language/handle-members.test.ts", test: "every method of a handle takes no arguments and gives null", issue: 3965 },
  { file: "tests/runtime/language/handle-members.test.ts", test: "every property of a handle reads a value of its type and takes one where it can be assigned", issue: 6466, kind: "differs" },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "a copy of a value of unknown type from a list or dict is of unknown type wherever it goes (#859)", issue: 2768, kind: "differs" },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "a loop variable over loaded values is of unknown type, so a null check of it is no constant test", issue: 5691 },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "a null check of a loaded duration at a wait names its fallback", issue: 2720 },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "a null check of a loaded list names its fallback at count() and only the check at an add into its object's list", issue: 2720 },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "a read of a place that held only loaded values is of unknown type after an assignment", issue: 3706 },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "a variable of unknown type holds null after a copy of a place that held only null", issue: 6411, kind: "differs" },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "after a value of unknown type, otherwise and every null check compile as the if form does (#859)", issue: 6833, kind: "differs" },
  { file: "tests/runtime/language/otherwise-fallback.test.ts", test: "x = x otherwise d keeps what x held where it was not null, also in parentheses (#859)", issue: 3965 },
  { file: "tests/runtime/language/project-plays.test.ts", test: "a global or property that starts as null takes its type from a store in another file, also where read before it", issue: 6410, kind: "differs" },
  { file: "tests/runtime/language/project-plays.test.ts", test: "a global with default: starts with that value and assigns its value where it stands", issue: 4156 },
  { file: "tests/runtime/language/project-plays.test.ts", test: "a start value uses only literals, earlier globals, operators, and load", issue: 2819 },
  { file: "tests/runtime/language/project-plays.test.ts", test: "globals follow the let type rules with one type environment for all files", issue: 3965 },
  { file: "tests/runtime/language/retained-regressions.test.ts", test: "a compound store adds to the list it read before its right side, so an add there is replaced", issue: 5822 },
  { file: "tests/runtime/language/retained-regressions.test.ts", test: "a row added inside an index is there when the path is used", issue: 3706 },
  { file: "tests/runtime/language/runtime-semantics.test.ts", test: "a collection method changes its receiver in place and no copy of it", issue: 5822 },
  { file: "tests/runtime/language/runtime-semantics.test.ts", test: "a failing collection method leaves its receiver and every copy unchanged", issue: 3965 },
  { file: "tests/runtime/language/runtime-semantics.test.ts", test: "an inserted value is the collection's own, from add, addAll, a set's add, and a set literal", issue: 5822 },
  { file: "tests/runtime/language/runtime-semantics.test.ts", test: "uses scalar equality for set uniqueness and retains insertion order", issue: 6140 },
  { file: "tests/runtime/language/switch-statements.test.ts", test: "a case that can never match is a warning that does not block the script", issue: 5711, kind: "differs" },
  { file: "tests/runtime/language/switch-statements.test.ts", test: "a literal case that an earlier type case already takes warns, whatever the switched value's type", issue: 5711, kind: "differs" },
  { file: "tests/runtime/language/switch-statements.test.ts", test: "a range case that no choice value falls in is a never-matching warning", issue: 5711, kind: "differs" },
  { file: "tests/runtime/language/switch-statements.test.ts", test: "a type case that takes every value ends the function with its value, and a case after it never matches", issue: 5711, kind: "differs" },
  { file: "tests/runtime/language/switch-statements.test.ts", test: "rejects case values whose type can never match the switched value's known type", issue: 5691, kind: "differs" },
  { file: "tests/runtime/language/switch-statements.test.ts", test: "type cases test the switched value's type and narrow the switched variable", issue: 3965 },
  { file: "tests/runtime/media/camera-view.test.ts", test: "the compiler and runtime reject what a camera view cannot do", issue: 6536, kind: "differs" },
  { file: "tests/runtime/media/image-tags.test.ts", test: "tag lists and bounds are checked for their types, and runtime values are validated", issue: 2720 },
  { file: "tests/runtime/media/media-cue-arrivals.test.ts", test: "held projections and reads at an arrival use the position the timeline commits there", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cue-arrivals.test.ts", test: "position reads and the terminal playhead use the arrival the timeline commits", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cues.test.ts", test: "a settled record keeps only what its handle reads, in every save", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cues.test.ts", test: "media blocks resume equivalently restored and forked after every operation", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cues.test.ts", test: "paused", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cues.test.ts", test: "running", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cues.test.ts", test: "seeks clamp, skip jumped cues, fire a landing cue once playback proceeds, and end a pass at once", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-cues.test.ts", test: "settled media stay readable through every handle and cue block that still reaches them", issue: 3706 },
  { file: "tests/runtime/media/media-plays.test.ts", test: "a save holds a record for every media handle, and the next operation drops it after release", issue: 3965 },
  { file: "tests/runtime/media/media-ranges.test.ts", test: "a cue position the compiler can compute is checked like the literal it equals", issue: 6848, kind: "differs" },
  { file: "tests/runtime/media/media-ranges.test.ts", test: "a late observation across silent repeat passes equals observing every pass end on time", issue: 5783, kind: "differs" },
  { file: "tests/runtime/media/media-ranges.test.ts", test: "a null media option the script's own function gives is a compile error at the option", issue: 2720 },
  { file: "tests/runtime/persistence/encryption.test.ts", test: "an encrypt call fails at runtime without a way to open, with an argument of the wrong kind, or without a clock", issue: 2720, kind: "differs" },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "a key the script's own function gives as a number or true is a compile error at each storage command", issue: 2768, kind: "differs" },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "a load the compiler cannot type is checked where its value is stored", issue: 6398, kind: "differs" },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "an acknowledged save stores its own copy, which later changes to the variable or a loaded value never reach", issue: 3706 },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "host-acknowledged saves seed a new session without losing stored value types", issue: 3965 },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "same-session loads see saves and copy nested collections in both directions", issue: 3706 },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "save of a message handle an outside value falls back to fails when the script runs and stores nothing", issue: 4603, kind: "differs" },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "save of a speaker an outside value falls back to fails when the script runs and stores nothing", issue: 5805 },
  { file: "tests/runtime/persistence/script-storage.test.ts", test: "save rejects a speaker reference at the top level with the compiler's TSV043", issue: 5805 },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "a default the compiler cannot know takes the key's declared type and is checked", issue: 5863 },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "a load reads the declared type of its variable, or else its default's type", issue: 3965 },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "a message handle as a load's default is a compile error that names its text", issue: 6410, kind: "differs" },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "a store of a load checks the type that another load of its key declares", issue: 3965 },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "every load needs a default, and null says the value may be missing", issue: 5759, kind: "differs" },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "every pair of loads without a declared type agrees, not only each with the narrowest", issue: 3965 },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "loaded parts that no type decided stay checked where they are used", issue: 5691 },
  { file: "tests/runtime/persistence/storage-key-types.test.ts", test: "nothing that a check decides from another declared type of a key than the first one stays", issue: 6640, kind: "differs" },
  { file: "tests/runtime/presentation/authored-presentation.test.ts", test: "computed bubble defaults cannot bypass placement validation after input restore", issue: 2819 },
  { file: "tests/runtime/presentation/authored-presentation.test.ts", test: "inherits speaker presentation, overrides one message and keeps prose backgrounds separate", issue: 2819 },
  { file: "tests/runtime/presentation/authored-presentation.test.ts", test: "invalid computed colours use inherited or theme defaults without failing the story", issue: 2819 },
  { file: "tests/runtime/presentation/colour-warnings.test.ts", test: "a form's prose and the player's answer echo warn before their message, the same when restored (#5294)", issue: 2819 },
  { file: "tests/runtime/presentation/colour-warnings.test.ts", test: "a run-time message colour that is no CSS colour falls back with a TSW021 for each rejection", issue: 2819 },
  { file: "tests/runtime/presentation/message-handles.test.ts", test: "a public operation drops the messages no handle reaches, and keeps those a value still holds", issue: 3706 },
  { file: "tests/runtime/presentation/message-handles.test.ts", test: "a write the compiler cannot check fails at runtime before it changes the message", issue: 6655, kind: "differs" },
  { file: "tests/runtime/presentation/message-handles.test.ts", test: "each run of a say value shows its own message, and a handle shows as its identity", issue: 3706 },
  { file: "tests/runtime/presentation/message-handles.test.ts", test: "handles go with globals and callers across files, and a file's own handles end with it", issue: 3706 },
  { file: "tests/runtime/presentation/message-markup-integration.test.ts", test: "runs escapeMarkup through the protected Platform Standard Library prelude", issue: 2720 },
  { file: "tests/runtime/save/call-saves.test.ts", test: "a call stack as deep as the default call depth saves, restores, and resumes", issue: 3706 },
  { file: "tests/runtime/save/reading-time-saves.test.ts", test: "a say's prepared speaker and text in a caller waiting in its pacing call are saved as captured", issue: 6576 },
  { file: "tests/runtime/scripts/script-references.test.ts", test: "a script(...) with literal text is checked like a file target, and a computed target needs a reference", issue: 2720 },
  { file: "tests/runtime/scripts/script-tags.test.ts", test: "a file of declarations only is never picked or listed, as for globs", issue: 2720, kind: "differs" },
  { file: "tests/runtime/scripts/script-tags.test.ts", test: "a pick whose literal tags match no file is a compile error; one that only may match fails at runtime", issue: 2720, kind: "differs" },
  { file: "tests/runtime/scripts/script-tags.test.ts", test: "a script query yields script references, which only transfers and script values accept", issue: 2720 },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV034: let t = timer async 5 s (t).bogus()", issue: 2720 },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV034: let t = timer async 5 s say t.nope", issue: 6466, kind: "differs" },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV034: let t = timer async 5 s t.elapsed = 1 s", issue: 6466, kind: "differs" },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV034: let t = timer async 5 s t.pause(1)", issue: 2720 },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV034: let t = timer async 5 s t.restart()", issue: 2720 },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV041: let t = timer async 5 s t.display = 1", issue: 6466, kind: "differs" },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV041: let t = timer async 5 s t.remaining = 1", issue: 6466, kind: "differs" },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV068: timer(duration: 1 s, display: \"loud\")", issue: 2720 },
  { file: "tests/runtime/time/blocking-timer-runtime.test.ts", test: "timer diagnostic TSV068: timer(duration: 1 s, display: 5)", issue: 2720 },
  { file: "tests/runtime/time/calendar-durations.test.ts", test: "a zero minimum does not hide incompatible calendar families at compile time", issue: 6431, kind: "differs" },
  { file: "tests/runtime/time/calendar-durations.test.ts", test: "an audio repeat budget given a calendar duration through the script's own function is a compile error", issue: 2720 },
  { file: "tests/runtime/time/calendar-durations.test.ts", test: "an audio repeat budget rejects a known calendar duration at compile time", issue: 2720 },
  { file: "tests/runtime/time/calendar-durations.test.ts", test: "assigning a calendar day to timer remaining is a compile error", issue: 6466, kind: "differs" },
  { file: "tests/runtime/time/calendar-durations.test.ts", test: "calendar months that exceed the whole number limit fail where computed", issue: 6885, kind: "differs" },
  { file: "tests/runtime/time/calendar-durations.test.ts", test: "comparing a calendar day for equality with a duration warns that it is always false", issue: 5711, kind: "differs" },
  { file: "tests/runtime/time/duration-values.test.ts", test: "compound assignment rejects a boolean from storage at runtime", issue: 5691 },
  { file: "tests/runtime/time/duration-values.test.ts", test: "wait rejects a known duration with a trailing unit", issue: 2720 },
  { file: "tests/runtime/time/reading-times.test.ts", test: "a say whose text call waits shows its speaker's values after a restore at that wait", issue: 6576 },
  { file: "tests/runtime/time/reading-times.test.ts", test: "speaker reads across calls: say \"hello\", speaker.delay + pace()", issue: 6576 },
  { file: "tests/runtime/time/reading-times.test.ts", test: "speaker reads across calls: say as vera \"hello\", speaker.delay + pace()", issue: 6576 },
  { file: "tests/runtime/time/temporal-builtins.test.ts", test: "a clock read and a part of a calendar duration have their contract's type when compiled and when it runs", issue: 6653, kind: "differs" },
  { file: "tests/runtime/time/temporal-builtins.test.ts", test: "a member of a date or time value has its contract's receivers and type when compiled and when it runs", issue: 6653, kind: "differs" },
  { file: "tests/runtime/time/temporal-values.test.ts", test: "min rejects a date and a time together at compile time", issue: 2720, kind: "differs" },
  { file: "tests/runtime/time/timer-plays.test.ts", test: "async timers and interrupts resume identically from every save: recorded elapsed times", issue: 5783, kind: "differs" },
  { file: "tests/runtime/v1/functions-checkpoint.test.ts", test: "calls that wait among a statement's operands keep their order and the values before them across a restore or fork", issue: 3706 },
  { file: "tests/runtime/values/conversions.test.ts", test: "conversions the compiler can prove invalid and misused arguments are compile errors", issue: 2720 },
  { file: "tests/runtime/values/json-base64.test.ts", test: "a script compares an answer with a hash it holds, and hashText checks its argument", issue: 2720 },
  { file: "tests/runtime/values/json-base64.test.ts", test: "fromJson gives its default for every text that is not JSON, and for a value that is not text", issue: 5691, kind: "differs" },
  { file: "tests/runtime/values/json-base64.test.ts", test: "the four functions check their arguments, need a default: to read, and their names are reserved", issue: 6562 },
  { file: "tests/runtime/values/json-base64.test.ts", test: "toJson cannot write a value without a JSON form: a compile error where the type shows it, a runtime error otherwise", issue: 3965 },
  { file: "tests/runtime/values/json-base64.test.ts", test: "toJson writes each kind of value as compact JSON, in key and set order", issue: 4553 },
  { file: "tests/runtime/values/min-max.test.ts", test: "misuse the compiler can see is a compile error", issue: 6431, kind: "differs" },
  { file: "tests/runtime/values/numeric-functions.test.ts", test: "a call without a finite result is a compile error when the arguments are known, and a runtime error otherwise", issue: 2720 },
  { file: "tests/runtime/values/numeric-functions.test.ts", test: "a domain of a numeric function's numbers fails alike when the compiler can see them, whatever the others are", issue: 5691 },
  { file: "tests/runtime/values/numeric-functions.test.ts", test: "numeric functions check their arguments", issue: 6652, kind: "differs" },
  { file: "tests/runtime/values/numeric-functions.test.ts", test: "round's decimals that is no whole number and floor's named decimals fail with the fix, compiled and when run", issue: 2720 },
  { file: "tests/runtime/values/plus-join.test.ts", test: "+= on a list in a variable, property, element, dict or speaker field, and items = items + more and a call or an ask on the right on a variable's list, copy no whole list", issue: 2819 },
  { file: "tests/runtime/values/plus-join.test.ts", test: "+= on a list variable changes no copy or added list, and a join that does not fit changes nothing", issue: 6102 },
  { file: "tests/runtime/values/plus-join.test.ts", test: "addAll checks a variable with a written union before appending", issue: 3965 },
  { file: "tests/runtime/values/plus-join.test.ts", test: "addAll of a number or a set into a list is a compile error that names the fix", issue: 3706 },
  { file: "tests/runtime/values/plus-join.test.ts", test: "items = items + more, and += on a speaker's list through any name, join with the value read before a call", issue: 2819 },
  { file: "tests/runtime/values/random-functions.test.ts", test: "a domain of a random function's numbers fails alike when the compiler can see them, whatever the others are", issue: 2720 },
  { file: "tests/runtime/values/random-functions.test.ts", test: "randomWeighted's weights fail alike when the compiler can see them", issue: 6431, kind: "differs" },
  { file: "tests/runtime/values/regex.test.ts", test: "a regex shows as its literal and compares by pattern and flags", issue: 3965 },
  { file: "tests/runtime/values/runtime-type-checks.test.ts", test: "a return of a host value leaves an inferred result unknown, so the receiving place checks it", issue: 2768 },
  { file: "tests/runtime/values/runtime-type-checks.test.ts", test: "a speaker's custom property is checked where a value the compiler cannot know is stored in it", issue: 2819 },
  { file: "tests/runtime/values/runtime-type-checks.test.ts", test: "a speaker's custom property that a store may reach unchecked is checked where a known place reads it", issue: 5805 },
  { file: "tests/runtime/values/runtime-type-checks.test.ts", test: "deep values and types are checked without exhausting the native stack", issue: 5791 },
  { file: "tests/runtime/values/runtime-type-checks.test.ts", test: "values that fit their place pass the runtime check unchanged", issue: 6398, kind: "differs" },
  { file: "tests/runtime/values/speaker-field-kinds.test.ts", test: "a change of a name list prepared before a wait that replaces the list changes the replacement, which takes only text, plainly and restored at the wait", issue: 5805 },
  { file: "tests/runtime/values/speaker-field-kinds.test.ts", test: "a change that adds nothing to a speaker's name list, a change of another list, and a batch with a value that is not text leave the list as the text gives it", issue: 4553 },
  { file: "tests/runtime/values/speaker-field-kinds.test.ts", test: "a change that adds to a speaker's name list in place takes only text, through any receiver, and the list saves and resumes", issue: 4553 },
  { file: "tests/runtime/values/speaker-field-kinds.test.ts", test: "a save restores a speaker's field holding each value it takes, which plays on as given", issue: 4553 },
  { file: "tests/runtime/values/speaker-field-kinds.test.ts", test: "a speaker's field given a value it does not take fails where it is set, from host data or storage", issue: 4553 },
  { file: "tests/runtime/values/speaker-field-kinds.test.ts", test: "every term and name list refuses a value that is not text where it is set", issue: 4553 },
  { file: "tests/runtime/values/string-operations.test.ts", test: "a property assigned on null is a compile error", issue: 2720 },
  { file: "tests/runtime/values/string-operations.test.ts", test: "a text method's call of a shape it does not take is a compile error that names the fix", issue: 2720 },
  { file: "tests/runtime/values/string-operations.test.ts", test: "a visibly negative count on a value of unknown type is a compile error", issue: 6652, kind: "differs" },
  { file: "tests/runtime/values/string-operations.test.ts", test: "count gives how often a part occurs, counted from the start without overlap", issue: 2720 },
  { file: "tests/runtime/values/transcendental-functions.test.ts", test: "a call without a finite result is a compile error when the arguments are known, and a runtime error otherwise", issue: 5811, kind: "differs" },
  { file: "tests/runtime/values/transcendental-functions.test.ts", test: "random distributions draw from the session generator", issue: 2720 },
  { file: "tests/runtime/values/union-types.test.ts", test: "a union receiver checks element stores, property writes, compound assignments, and results per member", issue: 3965 },
  { file: "tests/runtime/values/union-types.test.ts", test: "an empty default, list, or result joins a union as a value of the member it fits (backlog 6)", issue: 3965 },
  { file: "tests/runtime/values/union-types.test.ts", test: "an operation on a union needs every member to support it, and the message names the test", issue: 3965 },
  { file: "tests/runtime/values/union-types.test.ts", test: "display, choice, and speaker text checks look at every member of a union", issue: 3965, kind: "differs" },
  { file: "tests/runtime/values/union-types.test.ts", test: "mixed list literals need a declared union, and every other mix points to it", issue: 6704, kind: "differs" },
  { file: "tests/runtime/values/union-types.test.ts", test: "type names cover null, any list, set, or object, and program-control values", issue: 3965 },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a camera view's property it does not have is a compile error", issue: 6536, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a camera view's property it does not have is a compile error through a copy of the view", issue: 6536, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a duration with a number has its own code in every form", issue: 6850, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a duration with a number has its own code where a written union may hold the number", issue: 6140 },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a list index the compiler can prove negative has the one code and text of its rule", issue: 3746, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a media handle's property it does not have is a compile error", issue: 6536, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a media handle's property it does not have is a compile error through a copy of the handle", issue: 6536, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a media volume above 1 is a compile error", issue: 6536, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a media volume above 1 that the compiler computes is a compile error through a copy of the handle", issue: 6536, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a repeating timer's round or an askForm timeout the compiler can compute has the one code and text of its rule", issue: 6848, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a storage key that a sign makes a number has the one code and text of its rule", issue: 6847, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a store to a timer's elapsed is a compile error through a copy of the handle", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a store to a timer's elapsed, which can only be read, is a compile error", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's display given a word it does not take is a compile error", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's display given a word it does not take is a compile error through a copy of the handle", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's pause with an argument is a compile error", issue: 2720 },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's pause with an argument is a compile error through a copy of the handle", issue: 2720 },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's property it does not have is a compile error", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's property it does not have is a compile error in parentheses", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's property it does not have is a compile error through a copy of the handle", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's property it does not have is a compile error through a list of the handle", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a timer's repeatDuration the compiler can compute has the one code and text of its rule", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a value V30 calls wrong where the route refuses its operand has the one code and text of its rule", issue: 2720 },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a value problem does not hide a type error elsewhere in the script", issue: 6466, kind: "differs" },
  { file: "tests/runtime/values/value-check-forms.test.ts", test: "a value problem inside a start value, or in a load without default:, is reported beside that error", issue: 2720, kind: "differs" },
  { file: "tests/runtime/values/value-kinds.test.ts", test: "a value of each kind is shown, written as JSON, returned by a button, ordered, a dict key, and saved as V30 says", issue: 4553 },
  { file: "tests/runtime/values/value-kinds.test.ts", test: "the compiler and the runtime name a value of each kind with one text", issue: 4553 },
  { file: "tests/semantic/closed-loops.test.ts", test: "a way out behind a null check that the declaration settles is no way out", issue: 6426, kind: "differs" },
  { file: "tests/semantic/control-flow-semantic.test.ts", test: "rejects a range-valued bound through semantic validation", issue: 4657, kind: "differs" },
  { file: "tests/semantic/control-flow-semantic.test.ts", test: "rejects statically invalid range operands and repeat counts", issue: 4657, kind: "differs" },
  { file: "tests/semantic/diagnostic-codes.test.ts", test: "each code is reported by every owner the registry names and by no other", issue: 6416, kind: "differs" },
  { file: "tests/semantic/encryption-checks.test.ts", test: "public keys and keys are checked when they compile and when they run", issue: 6562 },
  { file: "tests/semantic/encryption-checks.test.ts", test: "the encrypt and decrypt calls check their arguments when they compile", issue: 6562 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a calendar or angle unit with capitals is read as the unit, and its error names the unit in lowercase", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a calendar unit follows a name, a call, or parentheses like an exact unit", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a known zero round of a repeating timer is a compile error", issue: 6848, kind: "differs" },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a number or range the script's own function gives where a time is required is a compile error, as written there", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a time without a unit is a compile error at every consumer, and the error names the fix", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a unit follows a number, a name, a member, a call, or parentheses, and binds before + and *", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a number added to a duration in a wait has its own code", issue: 6850, kind: "differs" },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a unit after a name that holds a duration has the unit's code and text", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a unit after a name that holds a duration in a let has one code and text, at compile time and at runtime", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a unit after a name that holds text in a let has one code and text, at compile time and at runtime", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a unit after a parenthesized range literal has the unit's code and text", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a wait or timer range takes any exact unit and draws whole units of it", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "a wait takes a range with a unit like a hidden timer, drawn once in whole seconds", issue: 2720 },
  { file: "tests/semantic/explicit-time-units.test.ts", test: "setting a timer's remaining time to zero or less settles its round at once", issue: 6466, kind: "differs" },
  { file: "tests/semantic/file-transfer-checks.test.ts", test: "a computed target that may name main.tease enters it again after its start values", issue: 3965 },
  { file: "tests/semantic/file-transfer-checks.test.ts", test: "a glob that may pick main.tease enters it again after its start values", issue: 3965 },
  { file: "tests/semantic/file-transfer-checks.test.ts", test: "the files that references may name are found without a native argument or stack limit", issue: 5791 },
  { file: "tests/semantic/file-transfer-checks.test.ts", test: "what a file call or a new entry into main.tease may change about a global is not known", issue: 3965 },
  { file: "tests/semantic/interaction-checks.test.ts", test: "a list in a text field is a compile error when the compiler can see it", issue: 2720 },
  { file: "tests/semantic/interaction-checks.test.ts", test: "a text field rejects other values it cannot show when the compiler can see them", issue: 2720 },
  { file: "tests/semantic/interaction-checks.test.ts", test: "interaction result domains participate in existing numeric semantic checks", issue: 4657, kind: "differs" },
  { file: "tests/semantic/interaction-checks.test.ts", test: "oversized static compact interactions return no plan and a diagnostic at the interaction span", issue: 2720 },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a get on a written union of a list and a dict needs a test of which it is", issue: 3965 },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a get whose default is of another type than its written place is one compile error at the get", issue: 6644, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a get without a default on a value from the host is a compile error, as a dict's get also needs one", issue: 2720 },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a list's get of a shape it does not take is a compile error that names the fix", issue: 2720 },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a property's values that code writes later reach by:, y:, x:, and weight:", issue: 6431, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a domain of a list function's numbers fails alike when the compiler can see them, whatever the list is", issue: 5691 },
  { file: "tests/semantic/list-function-checks.test.ts", test: "a set's get has the runtime's text when compiled", issue: 6653, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "get decides the element type of an empty list from its default, as a first value does, but not from null", issue: 6467, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "indexOf, lastIndexOf, and count find a value by ==, and a missing value has no position", issue: 3965, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "linearRegression and predict report too few points, one x, and values of the wrong kind", issue: 6431, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "possibly null lists and values of list functions need a check first", issue: 2720 },
  { file: "tests/semantic/list-function-checks.test.ts", test: "randomWeighted chooses with one draw of the session generator, in proportion to the weights", issue: 6431, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "statistics report empty lists, values they cannot read, and percentages outside 0 through 100", issue: 6431, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "take and takeLast return a new list of the first or last elements", issue: 6224, kind: "differs" },
  { file: "tests/semantic/list-function-checks.test.ts", test: "values of another kind, or of several kinds, fail alike when the compiler can see them and at runtime", issue: 3965 },
  { file: "tests/semantic/method-arguments.test.ts", test: "a call that no receiver with the method takes is a compile error on a value of unknown type", issue: 2720 },
  { file: "tests/semantic/method-arguments.test.ts", test: "a call that some receiver with the method takes compiles, and its receiver checks it when it runs", issue: 3965, kind: "differs" },
  { file: "tests/semantic/method-arguments.test.ts", test: "a list or set method call with arguments it never takes is a compile error", issue: 2720 },
  { file: "tests/semantic/method-names.test.ts", test: "a method call on a speaker is a compile error", issue: 6677 },
  { file: "tests/semantic/method-names.test.ts", test: "a method that no value has is a compile error on a value of unknown type", issue: 2720 },
  { file: "tests/semantic/method-names.test.ts", test: "a method that some value has compiles on a value of unknown type", issue: 3706 },
  { file: "tests/semantic/one-problem-one-code.test.ts", test: "a problem that the compiler and the runtime both find has the compiler's code and text in both", issue: 5691 },
  { file: "tests/semantic/one-problem-one-code.test.ts", test: "a speaker property that only a later assignment gives has the speaker flow's text", issue: 2819 },
  { file: "tests/semantic/one-problem-one-code.test.ts", test: "a start value problem has one text in both passes", issue: 4156 },
  { file: "tests/semantic/one-problem-one-code.test.ts", test: "a value of a type the compiler does not know fails with the compiler's text for its type", issue: 6431, kind: "differs" },
  { file: "tests/semantic/one-problem-one-code.test.ts", test: "each argument rule has one text in both passes", issue: 2720 },
  { file: "tests/semantic/one-problem-one-code.test.ts", test: "min or max of one value that is not a list fails at run time with the compiler's rule and text", issue: 6431, kind: "differs" },
  { file: "tests/semantic/operand-consumers.test.ts", test: "a computed choice object's text that cannot be shown is an error", issue: 2720 },
  { file: "tests/semantic/operand-consumers.test.ts", test: "a speaker's defaultSaySkippable is true or false where it is declared or set", issue: 2720 },
  { file: "tests/semantic/operand-consumers.test.ts", test: "built-ins with fixed arguments check their number and names", issue: 6566 },
  { file: "tests/semantic/operand-consumers.test.ts", test: "on a union with a dict, contains and remove take a text key", issue: 3965 },
  { file: "tests/semantic/regex-checks.test.ts", test: "a pattern cannot hold half of a character, and text with lone surrogates is searched by code point", issue: 6669, kind: "differs" },
  { file: "tests/semantic/regex-checks.test.ts", test: "a replacement that refers to a group that a regex made from a call's text does not have fails when it runs", issue: 6669, kind: "differs" },
  { file: "tests/semantic/regex-checks.test.ts", test: "toRegex needs a default:, which is a regex or null, and decides the result type", issue: 2720 },
  { file: "tests/semantic/script-storage-checks.test.ts", test: "a bounded or grouped load compares the loaded value; a compact comparison gets TSV038 and its hint", issue: 6847, kind: "differs" },
  { file: "tests/semantic/script-storage-checks.test.ts", test: "a non-string key that save or delete takes, or a played media that load takes, gets TSV038", issue: 2720 },
  { file: "tests/semantic/script-storage-checks.test.ts", test: "a number answer as a storage key is V30's TSV038 error in each compact form", issue: 6847, kind: "differs" },
  { file: "tests/semantic/script-storage-checks.test.ts", test: "statically non-string storage keys get TSV038 after unwrapping parentheses", issue: 6847, kind: "differs" },
  { file: "tests/semantic/semantic-validation.test.ts", test: "accepts explicitly declared injected built-ins and globals", issue: 5805 },
  { file: "tests/semantic/semantic-validation.test.ts", test: "static handle hints do not leak from untaken paths, and a variable keeps its handle type", issue: 6466, kind: "differs" },
  { file: "tests/semantic/speaker-flow.test.ts", test: "a custom property that only some ways assign is a compile error that names a way without it", issue: 2819 },
  { file: "tests/semantic/speaker-flow.test.ts", test: "reading a built-in field, term, or name list where no way gave it one is a compile error", issue: 2819, kind: "differs" },
  { file: "tests/semantic/speaker-flow.test.ts", test: "reading a custom property before anything assigns it is a compile error", issue: 2819 },
  { file: "tests/semantic/speaker-flow.test.ts", test: "reads that every followed way prepares compile and run", issue: 2819 },
  { file: "tests/semantic/speaker-flow.test.ts", test: "the check follows deep and wide sources without native recursion", issue: 2819 },
  { file: "tests/semantic/speaker-flow.test.ts", test: "what the compiler cannot follow stays a runtime error", issue: 2819 },
  { file: "tests/semantic/speaker-terms.test.ts", test: "a field that some declaration or store may give a speaker compiles, also through its sources", issue: 5805 },
  { file: "tests/semantic/speaker-terms.test.ts", test: "a receiver on a speaker's displayName reads the name its fields give after its argument changed one", issue: 5805 },
  { file: "tests/semantic/speaker-terms.test.ts", test: "a receiver on a speaker's property is read where its path leads after its argument changed the speaker", issue: 5805 },
  { file: "tests/semantic/speaker-terms.test.ts", test: "reading a field, term, or name list that no declaration or assignment gives a speaker is a compile error", issue: 2819 },
  { file: "tests/semantic/speaker-variables.test.ts", test: "a global that holds a speaker takes another speaker", issue: 6669, kind: "differs" },
  { file: "tests/semantic/speaker-variables.test.ts", test: "a store through a variable changes the speaker it holds at that moment", issue: 5805 },
  { file: "tests/semantic/store-into-copy.test.ts", test: "a change through a property that computes a new value, such as a dict's values, is a compile error", issue: 3706 },
  { file: "tests/semantic/store-into-copy.test.ts", test: "a speaker between a computed property and the change takes the change", issue: 5805 },
  { file: "tests/semantic/store-into-copy.test.ts", test: "a speaker or a handle on the way from the change to the call takes the change", issue: 2819 },
  { file: "tests/semantic/visible-list-text-runtime.test.ts", test: "interpolated values the compiler can see are checked when compiling", issue: 2720 },
  { file: "tests/semantic/visible-overflow.test.ts", test: "a division by a zero the compiler can see fails at compile time whatever the dividend", issue: 5796, kind: "differs" },
  { file: "tests/semantic/visible-overflow.test.ts", test: "a timer's later rounds that scene time cannot reach are a compile error that names the fix (#4274)", issue: 6466, kind: "differs" },
  { file: "tests/semantic/visible-overflow.test.ts", test: "values the compiler cannot know fail at runtime with the cause, the values, and the fix", issue: 6885, kind: "differs" },
  { file: "tests/type-core/adapters/type-inference-interaction-runtime.test.ts", test: "a form whose fields are a computed object settles to an object", issue: 6855 },
  { file: "tests/type-core/candidate/type-core-candidate-ask-booleans.test.ts", test: "a list of whole numbers stored into a list place an earlier store decided is V30's error", issue: 6640, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-ask-booleans.test.ts", test: "an askBooleans operand none of whose values it takes is today's error (V30 §20); any other it does not take is refused at the operand, where today errs and where nothing proves V30's text", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-ask-booleans.test.ts", test: "an askBooleans prefill of whole numbers read through a function's result is V30's error", issue: 5882, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-ask-booleans.test.ts", test: "askBooleans' answer is a list of booleans, never empty, and with cancel: also null (V30 §20)", issue: 6640, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-ask-form.test.ts", test: "F1, askForm's operands: each written type, start and other operand, as V30 §20 gives them (built whole)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-ask-form.test.ts", test: "an askForm start or operand V30 or the route's rules do not take is refused where today plans (V30 §20)", issue: 6581 },
  { file: "tests/type-core/candidate/type-core-candidate-ask-form.test.ts", test: "askForm's answer below a test of it: a store or read of a property no field gives is V30's TSV043 error", issue: 6656, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-ask-form.test.ts", test: "askForm's answer: a text field read into an integer place below a test of it, or two forms whose shared field differs in kind, is V30's TSV041 error", issue: 6640, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-ask-form.test.ts", test: "askForm's descriptor errors today's checker gives are refused, at the ask or at the operand (V30 §20)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-ask-form.test.ts", test: "askForm's time limit without its partner, with another onTimeout: or without a start in every field is V30's error", issue: 6657, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "a choice's buttons, counted as today's checker counts them, for an option of seven origins: more than a request shows, or none, is today's TSV029 and the route's refusal", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "a computed prefill today's checker refuses: today's error where every value misfits, else refused at the prefill: a misfit, a known one, by its place or form, or only `null`", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "a labelled option's list elements and choice objects, and a computed choice object's text: today's compile error, the route's refusal at the operand", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "a prefill the decision of an untyped parameter takes answers as the same source without the ask, at every other construct", issue: 6641, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "an askInteger prefill of a number, or of a value known to be null, is V30's TSV039 error", issue: 6518, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "askBoolean warns on a null prefill", issue: 5696 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "askDate warns on a null prefill", issue: 5696 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "askText warns on a blank prefill", issue: 5696 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "askText warns on a null prefill", issue: 5696 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "the prefill list, decided on syntax alone: each token on its side", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-asks.test.ts", test: "the prefills, choices and asks today's checker refuses: the route's error where it is today's, else its refusal", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-assignment-places.test.ts", test: "a store's declaration resolves on the research route: a top-level `let`'s compound assignment in a function", issue: 5691 },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a built-in argument V30 calls wrong or checks when the script runs is V30's answer, where the route refuses the argument", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a built-in call of a shape V30 calls wrong is V30's error, where the route refuses the call", issue: 6566 },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a built-in call's result that is never null, compared with null, is V30's TSV046 warning", issue: 5711, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a fallback over a number that may be null, at a drawn range's or a loop's bound, is V30's TSV010 error", issue: 6654, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a fromBase64 result with a default from outside, read as a condition, is V30's TSV043 error", issue: 6640, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a fromBase64 result with a default from outside, stored where text does not fit, is V30's TSV041 error", issue: 6640, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a number at round's decimals: is V30's TSV043 error, also where it may hold a whole number", issue: 6654, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "a number element of a list at a drawn range's or a loop's bound is V30's TSV010 error", issue: 6552, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-builtins.test.ts", test: "an operation on a written number that holds a whole value, at a drawn range's or a loop's bound, is V30's TSV010 error", issue: 6775, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-checked-operands.test.ts", test: "a key the route still refuses is V30's answer, its plan or its error", issue: 5691 },
  { file: "tests/type-core/candidate/type-core-candidate-checked-operands.test.ts", test: "a value a number's or a conversion's operand does not take, reached through a parameter or a result without a written type, is V30's TSV043 error at the operand", issue: 4367, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-checked-operands.test.ts", test: "a value a position cannot show, reached through a parameter or a result without a written type, is V30's TSV042 error at the operand", issue: 2720, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-checked-operands.test.ts", test: "each clause's control outside the product has its stated answer", issue: 5691 },
  { file: "tests/type-core/candidate/type-core-candidate-checked-operands.test.ts", test: "each producer's item combination outside the inventory's axes has its stated answer, a later gate's refusal its planning control", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: a default written number that holds a whole number", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: a fallback after a list on every way", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: a list on every way over an initializer's null", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: a written copy of a default written number tested whole", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: an unwritten copy of a sum of a written number", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: an unwritten copy of a written number list's element", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversion-outcomes.test.ts", test: "a conversion's input is classed by the kinds that reach it: null on every way over an initializer's text", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-conversions.test.ts", test: "a conversion's pair rejects each planted wrong row", issue: 5882, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-conversions.test.ts", test: "each conversion's answers without a default are its row's pair, stated before either compiler runs, alike in the four modes", issue: 5691 },
  { file: "tests/type-core/candidate/type-core-candidate-dicts.test.ts", test: "each dict literal's and written dict type's answers are its row's pair, alike in the four modes", issue: 3965 },
  { file: "tests/type-core/candidate/type-core-candidate-element-reads.test.ts", test: "a list literal's selection as a store's target is refused, or stops at the missing property before the right side runs", issue: 4514, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-image-requests.test.ts", test: "a tags: list read from a place is judged by the place's element kinds, empty or not, read directly or carried", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-image-requests.test.ts", test: "a takePhoto tags: operand none of whose values it takes is today's error (V30 §41); one it does not take otherwise is refused at the operand", issue: 6625, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-image-requests.test.ts", test: "an askImage argument none of whose values it takes is today's error (V30 §20); a filter list read from a place or a filter value it cannot take is refused at the argument, and both sources written false at the call", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-image-requests.test.ts", test: "askImage's answer is text, or also null unless allowSkip: is left out or written false", issue: 6640, kind: "differs" },
  { file: "tests/type-core/candidate/type-core-candidate-operators.test.ts", test: "a store of outside data the analysis cannot show fits its place is refused by name, R (#2977)", issue: 5691 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an inline optional first: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an inline optional in parentheses: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an inline optional last: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an inline optional: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an optional element in parentheses: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an optional element: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an optional inner: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an optional list: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-shown-lists.test.ts", test: "a list at `${…}` with an optional parameter: today's error and #5107's refusal for each kind it cannot show, a plan for the rest (#5107)", issue: 2720 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-fields.test.ts", test: "a row's answers take their real ones and reject each change of one part of any side, and a side left out or added", issue: 3965 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-fields.test.ts", test: "a store into a speaker's built-in field on the research route and the candidate route: every kind inside firstName's domain through branches", issue: 3965 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-fields.test.ts", test: "a store into a speaker's built-in field on the research route and the candidate route: every kind outside firstName's domain through a narrowing", issue: 3965 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-fields.test.ts", test: "a store into a speaker's built-in field on the research route and the candidate route: every kind outside firstName's domain through a written parameter", issue: 3965 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-fields.test.ts", test: "a store into a speaker's built-in field on the research route and the candidate route: every kind outside firstName's domain through branches", issue: 3965 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-rows.test.ts", test: "a speaker's value is refused where the route does not take it, a member read at the read, a store into its own property at the store, or at an enclosing row that refuses first, for a declared speaker and the player", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a store through a speaker's name into alias gives its row's pair, stated before either compiler runs", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a store through a speaker's name into bubble gives its row's pair, stated before either compiler runs", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a store through a speaker's name into color gives its row's pair, stated before either compiler runs", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a store through a speaker's name into gender gives its row's pair, stated before either compiler runs", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a store through a speaker's name into heShe gives its row's pair, stated before either compiler runs", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a store through a speaker's name into petNames gives its row's pair, stated before either compiler runs", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a bare store before a grouped one: the refusal at the grouped store", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a compound skip default through a grouped name with no store before", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a compound store through a grouped name with no store before", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a host value named player leaves a store into the speaker's own property refused", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a misfit through a grouped name", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a store into its own property, the speaker declared in a function of another file", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a store into its own property, the speaker declared in a switch arm", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: a store into its own property, the speaker declared in an if", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-speaker-stores.test.ts", test: "a written row gives its pair: past the screen, the gate refuses a compound store's field diagnostic", issue: 2819 },
  { file: "tests/type-core/candidate/type-core-candidate-storage-saves.test.ts", test: "#4266: a list save uses the result of its own call (ADR 0021 rule 1.5)", issue: 2768 },
  { file: "tests/type-core/candidate/type-core-candidate-transfers.test.ts", test: "a path of a written type holding text and null is TSV043 (V30 §29, #2488's step 1½)", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a first null in [] survives a join on the left", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a first null in [] survives a join on the right", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a first null in a literal survives a join", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a first null in set[] survives a join on the left", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a first null in set[] survives a join on the right", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a first null survives a join of function returns", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a global function can set a speaker property before another file reads it", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a misspelled property names the property stored through a speaker alias", issue: 5805 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a misspelled speaker property in another file names the reading file", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a place that holds itself is never decided further, also through another place, so the check ends", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a reference to speaker in a block or say uses that speaker’s properties", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a speaker without custom properties cannot supply mood", issue: 6669, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a speaker's custom property keeps the type of its first value (V30 §37)", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a speaker's custom property that some store may give it is read when the script runs", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "a store through a speaker parameter leaves unrelated properties typed", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "an add of a nested list checks its element type", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "an empty list contributes no null to a join", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "an unknown value joined with a known one is checked at the store", issue: 2768 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "an unknown value that replaces the whole object is checked at the store", issue: 6646, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "nested and compound speaker stores keep the declared types", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "no speaker supplies mood through a parameter, alias, list or default speaker", issue: 6669, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "reading a custom property that no declaration or assignment gives a speaker is a compile error (V30 §37)", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "speaker properties widen independently and accept presentation defaults", issue: 2819 },
  { file: "tests/type-core/enforcement/type-enforcement-first-value.test.ts", test: "stores of a missing property on an object and its copy are each a compile error (V30 §15)", issue: 6656, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a bare return supplies no integer result", issue: 6641, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a call made inside the body is checked once the body is complete", issue: 2768, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a call made inside the body through another function is checked once the body is complete", issue: 2768, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a checked nullable result still has the element type of the returned list", issue: 5691 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a conditional property store checks the argument", issue: 2768, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a copy cycle of empty lists rejects only the add its own type does not take", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a copy of an empty list by let b = a[0] takes its own type", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a copy of an empty list by let b = first() takes its own type", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a copy of an empty list by let b = { n: a[0] }.n takes its own type", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a copy of [] that has seen null can take null", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a copy of set[] that has seen null can take null", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a function returning text and a whole number needs a union result", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a list return conflicts beside an assigned null variable", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a mixed return conflicts with one assigned variable on both paths", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a mixed return names the first non-null result", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a property the argument already has when it is evaluated must fit the body's store", issue: 2768, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a repeat with an unknown count can reach the end of a typed function", issue: 6641, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a returned union must also fit a list of unknown elements", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a scalar return conflicts beside an assigned null variable", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a store of a property no element of a stored list has is the error, whatever a function returns", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a store of a property the literal of (given) lacks is the error, also beside a return of it", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a store of a property the literal of given lacks is the error, also beside a return of it", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a store of a property the literal of given.nest lacks is the error, also beside a return of it", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a store of a property the literal of given[0] lacks is the error, also beside a return of it", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a store of a property the literal of local lacks is the error, also beside a return of it", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a timer can fill a list before its conversion to a set", issue: 5822 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "a value stored through a parameter decides the nullable result, so a return of another type is the error", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "an integer function with a conditional return can reach its end", issue: 6641, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "an object added by literal to a copy of an empty list takes the copy's own type", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "an object added by variable to a copy of an empty list takes the copy's own type", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "an object return conflicts beside an assigned null variable", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "identical calls see the same parameter property type", issue: 2768, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "toList's copy of an empty collection takes its own type when the copy gets an element first", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "toList's copy of an empty collection takes its own type when the source gets an element first", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "toList preserves a first null", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "toSet's copy of an empty collection takes its own type when the copy gets an element first", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "toSet's copy of an empty collection takes its own type when the source gets an element first", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-functions.test.ts", test: "toSet preserves a first null", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a chain of properties widens in one more check", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a chain of whole collections copied into each other widens in one more check", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a duration rejects numeric initializers, assignments and sums", issue: 6644, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a fractional argument supplies both a loop bound and a wait bound", issue: 6774, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a later multiplication widens a variable read into an integer", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a number test on elements that may be null keeps a whole copy widening", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a property read into an integer before the store that widens it is an error", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a property that storing a whole object adds is a number before the store that widens it", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a store in a function widens an earlier read", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a wait range needs a whole-number end", issue: 6774, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a wait range rejects a number even when the value is whole", issue: 6774, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a widened copy never changes a function result's original", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a widened copy never changes an optional parameter's original", issue: 6833, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "a write that widens a narrowed list ends what the test knew about its elements", issue: 6654, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "an index through arithmetic names the later widening store", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "an unannotated integer variable is a number when one of its assignments can store a non-whole number", issue: 6639, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "timer ranges need whole-number bounds", issue: 6774, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "wait rejects text in place of a duration", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-integers.test.ts", test: "wait, timer and media bounds need duration units", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a list length assignment names the list", issue: 6410, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a member check identifies the assignment on a null result", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a member check identifies the assignment on an add result", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a message handle cannot be interpolated", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a message handle checks line.color", issue: 6655, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a message handle checks speaker", issue: 6655, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a set compares its members with ==", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "a timer returned by a function checks its methods and properties", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "an optional text operand cannot be added to an integer", issue: 6645, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "equality between different kinds warns", issue: 5711, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-operands.test.ts", test: "operators, properties, methods and indexes reject unsupported values", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a division result fits number[] | string[]", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a division result fits one member of a dict union", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a division result fits one member of a set union", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a division result fits string[] | number[]", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a nested list union accepts a row of division results", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a nested union names the leaf no member holds", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a parameter accepts rows fitting number[][] | string[][]", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a parameter accepts rows fitting string[][] | number[][]", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a quotient cannot initialize null[] | string[]", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a quotient cannot initialize string[] | null[]", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a quotient fits neither text nor boolean lists", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a quotient in a boolean or date list suggests changing its element type", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a quotient that comes first decides the place in an indexed store", issue: 3706 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a quotient that comes first decides the place in an unreachable add", issue: 6643, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a union rejects a quotient in a nested dict", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a union rejects a quotient in a nested list", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "a union rejects a quotient in a nested set", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "adding a quotient to declared text identifies the quotient", issue: 6410, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "adding a quotient to inferred text identifies the quotient", issue: 6410, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "an invalid product inside a nested list is reported once", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "an invalid product inside a text assignment is reported once", issue: 6048 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "nested union members check the inner quotient", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-unknown-results.test.ts", test: "operation results used in compound assignments and union literals", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "a list mixing text and numbers names the literal", issue: 6704, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "a media cue keeps the type of its own handle", issue: 6421 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "a null check suggests a fallback for a timer range", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "a property with a typed first value takes both element types", issue: 3965 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "adding text to a number identifies the text", issue: 6410, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "addition of an optional boolean names the unsupported type", issue: 6645, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "an error inside a typed load default is reported once", issue: 6644, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "an optional list keeps its element type through a loop", issue: 6642, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "compound assignments check computed loads at runtime", issue: 5691 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "properties, loop variables, computed lists and media handles get fixes without a declaration", issue: 6421 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "round needs a checked optional number", issue: 2720 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "subtracting a number from a duration identifies the number", issue: 6410, kind: "differs" },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "suggestions for typed parameters and globals name the declaration", issue: 2768 },
  { file: "tests/type-core/enforcement/type-enforcement-variables.test.ts", test: "the suggested parameter and global declarations compile", issue: 3965 },
  { file: "tests/type-core/known-values.test.ts", test: "a value check sees a known divisor of zero and fails where the run would", issue: 6652, kind: "differs" },
  { file: "tests/type-core/known-values.test.ts", test: "a value check sees a known list too short for a statistic and fails where the run would", issue: 6431, kind: "differs" },
  { file: "tests/type-core/known-values.test.ts", test: "a value check sees a regression over too few points and fails where the run would", issue: 6431, kind: "differs" },
  { file: "tests/type-core/known-values.test.ts", test: "a value check sees a variable or global that keeps its first value and fails where the run would", issue: 2720 },
  { file: "tests/type-core/known-values.test.ts", test: "a value check sees the sum of a list with a value from the host and fails where the run would", issue: 2720 },
  { file: "tests/type-core/known-values.test.ts", test: "a value that needs more work than the compiler gives is not known, which is no error", issue: 2720 },
  { file: "tests/type-core/known-values.test.ts", test: "an arithmetic step whose operands are known has no result", issue: 5796, kind: "differs" },
  { file: "tests/type-core/messages/type-core-messages-kept-value.test.ts", test: "an askChoice of more than one type errs where its type would be inferred, and its fixes keep both (V30 §19, #1352)", issue: 3965 },
  { file: "tests/type-core/messages/type-core-messages-null-fixes.test.ts", test: "a check's example holds the use's statement, compiles in its place, and runs (#1268)", issue: 3965 },
  { file: "tests/type-core/messages/type-core-messages-parity.test.ts", test: "each member, conversion and list fix of the current checker is kept on the classified pairs (#1241)", issue: 2720 },
  { file: "tests/type-core/messages/type-core-messages-parity.test.ts", test: "the comparison rejects a fix changed in a kept or an intended pair (negative control)", issue: 5759, kind: "differs" },
  { file: "tests/type-core/messages/type-core-messages-parity.test.ts", test: "the new checker keeps every fix the current checker gives, in the new form (#1195)", issue: 2819 },
  { file: "tests/type-core/messages/type-core-messages-paste.test.ts", test: "a join's pasted declaration is checked under the core alone at the joins its type receives, and the current checker's other join errors stand (#1412, #1310)", issue: 6048 },
  { file: "tests/type-core/messages/type-core-messages-paste.test.ts", test: "every code form a fix offers compiles and runs where pasted, on the paste family's sample", issue: 6140 },
  { file: "tests/type-core/messages/type-core-messages-paste.test.ts", test: "the code each fix suggests compiles where it stands and runs, saying what it should (#1195)", issue: 3706 },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a break keeps what is known where it happens, and exhaustive tests end a function", issue: 6642, kind: "differs" },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a change in place keeps a null check, but not a test the change may undo", issue: 6833, kind: "differs" },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a comparison with a value the other side can never hold is a warning, like a constant test", issue: 5711, kind: "differs" },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a loop keeps a narrowing that only code a literal rules out would end", issue: 6642, kind: "differs" },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a type test continues after 'is', and a type inside parentheses continues before '|' or '[]'", issue: 3965 },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a type test is true exactly when the value may be stored in a place of that type", issue: 3965 },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a write that may break a narrowed collection, and an impossible test outcome, are followed exactly", issue: 3706 },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "an assignment narrows the variable to the assigned value's type", issue: 3965 },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "if, else, and, or, while, and early exits narrow a plain variable", issue: 3965 },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "is checks a type, and a provably constant test is a warning", issue: 5711, kind: "differs" },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "a call, wait, or shared assignment cancels narrowing", issue: 6642, kind: "differs" },
  { file: "tests/type-core/narrowing/type-tests.test.ts", test: "media pacing and loading, and handle writes, cancel narrowing where a handler may run: a warning and a check (V30 §13)", issue: 3965 },
  { file: "tests/type-core/requirements/type-core-function-requirements.test.ts", test: "an element written through it, through a written result's element: its record is where the script enforces it", issue: 3706 },
  { file: "tests/type-core/temporal-types.test.ts", test: "a comparison of weekday fields with values they never have gives a warning", issue: 5711, kind: "differs" },
  { file: "tests/type-core/temporal-types.test.ts", test: "conversions report wrong arguments, argument counts, and named arguments", issue: 2720 },
  { file: "tests/type-core/temporal-types.test.ts", test: "date and time values have read-only fields and methods by kind", issue: 3706, kind: "differs" },
  { file: "tests/type-core/temporal-types.test.ts", test: "date and time values order within one kind; local values move by calendar units, absolute values by durations", issue: 5711, kind: "differs" },
  { file: "tests/type-core/type-core-mixed-family.test.ts", test: "a later element without a definite kind is compared by its decider's written type (#1906)", issue: 3965 },
  { file: "tests/type-core/work/type-core-work-lists.test.ts", test: "a run of joins read beside a variable of objects grows with the program in the four modes (#1384)", issue: 6048 },
];

/**
 * A held list's entry: the file its `test` call stands in, the test's name (`*`: the whole file), its issue, and
 * `differs` where no refusal holds it (the list's header).
 */
export interface Held {
  readonly file: string;
  readonly test: string;
  readonly issue: number;
  readonly kind?: "differs";
}
/** A held list as the mechanism reads it: its module, as a message names it, and its issue per `FILE\tNAME`. */
interface List {
  readonly module: string;
  readonly issues: ReadonlyMap<string, number>;
}
/**
 * Whether this is a record run: `frozen-files.ts`' flag, read here and not imported, as that module's reads would join
 * this one's (`tools/test-runner/frozen-subset-tests.mjs`).
 */
const RECORD_FROZEN = process.env["TEASESCRIPT_RECORD_FROZEN"] === "1";
/** A listed test of a test file, for the list's own tests. */
export const A_LISTED_TEST = LISTED.find(
  ({ file, test }) => test !== "*" && file.endsWith(".test.ts"),
);

/**
 * `TEASESCRIPT_LISTED=plain`, outside CI, runs each listed test as a plain test (#5802), and the runner prints each one's
 * outcome from Node's result (`tools/test-runner/listed-outcomes.mjs`), the full suite with the whole-file entries; only
 * with each test file in its own process, the default: a run configured otherwise is refused. The list's rule stays.
 * `refusals` runs them so too, and the runner also prints the candidate route's refusals each failing one met (#6550).
 */
const MODES = ["plain", "refusals"] as const;
type Mode = (typeof MODES)[number] | undefined;
const MODE = listedMode(process.env);

type Body = (context: TestContext) => void | Promise<void>;
type Register = (name: string, options: TestOptions, body?: Body) => Promise<void>;
type Listing = (name: string, second?: TestOptions | Body, third?: Body) => Promise<void>;

/** A refusal the candidate route gave the listed tests `ids`, as `listed-outcomes.mjs` reads it (`write`). */
interface Refusal {
  readonly ids: readonly number[];
  readonly stage: "screen" | "answers";
  readonly what: string;
  readonly path: string;
  readonly start: number;
  readonly end: number;
  /** The refused construct's text, its spacing collapsed, cut at `TEXT_LIMIT` characters. */
  readonly text: string;
  /** What `refusalPlaces` in `tools/refusal-count.mjs` gives: `in` at the screen, `form` and `because` past it. */
  readonly in?: string;
  readonly form?: string;
  readonly because?: string;
}

const TEXT_LIMIT = 80;

/** The ids of the listed tests whose bodies the running code is in, outermost first (`listing`). */
const met = new AsyncLocalStorage<readonly number[]>();
/**
 * Under `refusals`, the file a listed body's child processes append their refusals to, which the body's test process
 * prints when the body ends (`watched`): in a child, the inherited one; in a test process, its own; elsewhere none.
 */
const SINK =
  MODE !== "refusals"
    ? undefined
    : (process.env["TEASESCRIPT_LISTED_SINK"] ??
      (process.env["NODE_TEST_CONTEXT"] === undefined
        ? undefined
        : join(tmpdir(), `teasescript-listed-${process.pid}.txt`)));
/** In a child process of a listed body, the ids of the listed tests it runs for (`watched`). */
// EVIDENCE: invariant: `watched` writes the ids of `met`, numbers, as JSON.
const INHERITED: readonly number[] | undefined =
  SINK !== undefined && process.env["TEASESCRIPT_LISTED_SINK"] !== undefined
    ? (JSON.parse(process.env["TEASESCRIPT_LISTED_IDS"] ?? "[]") as number[])
    : undefined;
/** How a child process loads this module, as `tools/test-output-filter.mjs` has a test process load it by its path. */
const PRELOAD = `--import=${import.meta.url}`;
if (SINK !== undefined && INHERITED === undefined) {
  // (only a listed body's child processes load it, `watched`)
  process.env["NODE_OPTIONS"] = (process.env["NODE_OPTIONS"] ?? "")
    .split(" ")
    .filter((option) => !/^--import=\S*\/dist\/tests\/helpers\/core-refusals\.js$/u.test(option))
    .join(" ");
  process.on("exit", () => rmSync(SINK, { force: true }));
}
if (MODE === "refusals") await recordRefusals();
/**
 * With `TEASESCRIPT_LISTED_CASES` (#6730), a listed body runs past a failed assertion of `node:assert/strict`, and its
 * compiles and assertions are recorded, so that the runner can write its rows as probe cases (`recordCases`).
 */
const CASES = MODE !== undefined && process.env["TEASESCRIPT_LISTED_CASES"] !== undefined;
/** Per listed test id, the assertions that failed in its body under `CASES`, the first one thrown at its end. */
const failed = new Map<number, AssertionError[]>();
/** Under `CASES`, the ids of the listed bodies running now: a hook or callback that runs after its body is not one. */
const live = new Set<number>();
/** Under `CASES`, the id of the listed body the running code is in, none in an unlisted subtest's (`met` keeps both). */
const keeping = new AsyncLocalStorage<number | undefined>();
/** Under `CASES`, writes compiles made outside this process as the running listed body's (`recordListedCompiles`). */
let compiledElsewhere: ((make: () => readonly Compile[]) => void) | undefined;
if (CASES) await recordCases();
/** Without a `MODE`, the issue of the listed body the running code is in (`heldIssue`). */
const holding = new AsyncLocalStorage<number>();
/** Without a `MODE`, each listed test this process skipped (in a record run, each it ran), as `FILE\tNAME`. */
const skipped = new Set<string>();

type AssertionError = InstanceType<typeof assert.AssertionError>;
type Method = (this: unknown, ...args: unknown[]) => void | Promise<void>;

/** A compile a listed body made under `CASES`, as `listed-outcomes.mjs` reads it (`write`). */
interface Compiled {
  readonly id: number;
  readonly files: readonly { readonly path: string; readonly source: string | null }[];
  readonly globals: readonly string[];
  /** The host values its runs take, as a probe case's `inputs`, where it is known (a child process's compile). */
  readonly inputs?: readonly { readonly globals: Readonly<Record<string, unknown>> }[];
}
/** A compile as `recordListedCompiles` takes it. */
type Compile = Omit<Compiled, "id">;

/** An assertion that ended a compile's row, or failed, in a listed body under `CASES`. */
interface Asserted {
  readonly id: number;
  readonly failed: boolean;
  readonly message?: string;
  readonly stack?: string;
}

/**
 * Under `CASES`, in a listed body still running (`live`): each compile through the candidate route is written as its
 * `compile` record before the route runs; each failing assertion as an `assertion` record, kept instead of thrown, as
 * is the first passing one after a compile, which closes its row. Named imports are wrapped too; `assert(value)` called
 * as a function is not, and still throws.
 */
async function recordCases(): Promise<void> {
  const { CORE_BACKEND } = await import("../../src/type-inference/core/backend.js");
  const lastWasCompile = new Set<number>();
  const compiled = (id: number, compile: Compile) => {
    write("compile", { id, ...compile });
    lastWasCompile.add(id);
  };
  const analyze = CORE_BACKEND.analyze.bind(CORE_BACKEND);
  CORE_BACKEND.analyze = (request: TypeAnalysisRequest) => {
    const id = keeping.getStore();
    if (id !== undefined && live.has(id))
      compiled(id, {
        files: request.files.map(({ path, source }) => ({ path, source: source ?? null })),
        globals: [...(request.options.globals ?? [])],
      });
    return analyze(request);
  };
  compiledElsewhere = (make) => {
    const id = keeping.getStore();
    if (id !== undefined && live.has(id)) for (const compile of make()) compiled(id, compile);
  };
  const checked = (id: number, error?: AssertionError) => {
    if (error === undefined && !lastWasCompile.has(id)) return;
    lastWasCompile.delete(id);
    write("assertion", {
      id,
      failed: error !== undefined,
      ...(error === undefined ? {} : { message: error.message, stack: error.stack ?? "" }),
    });
    if (error !== undefined) failed.set(id, [...(failed.get(id) ?? []), error]);
  };
  const kept = (id: number, error: unknown) => {
    if (!(error instanceof assert.AssertionError) || !live.has(id)) throw error;
    // (without this wrapper's frames, so that its first frame in a test file is the assertion's call)
    if (error.stack !== undefined)
      error.stack = error.stack
        .split("\n")
        .filter((line) => !line.includes(import.meta.url))
        .join("\n");
    checked(id, error);
  };
  for (const [name, value] of Object.entries(assert)) {
    const original: unknown = value;
    // (classes by their capital, and `strict`, the module's own function)
    if (typeof original !== "function" || /^[A-Z]/u.test(name) || name === "strict") continue;
    // EVIDENCE: invariant: each of `node:assert`'s methods returns nothing, or a promise of nothing (`rejects`).
    const method = original as Method;
    const wrapped = function (this: unknown, ...args: unknown[]): void | Promise<void> {
      const id = keeping.getStore();
      if (id === undefined || !live.has(id)) return method.apply(this, args);
      let result: void | Promise<void>;
      try {
        result = method.apply(this, args);
      } catch (error) {
        return kept(id, error);
      }
      if (!(result instanceof Promise)) {
        checked(id);
        return result;
      }
      return result.then(
        () => checked(id),
        (error: unknown) => kept(id, error),
      );
    };
    Object.assign(assert, { [name]: wrapped });
  }
  syncBuiltinESMExports();
}

/**
 * Wraps the candidate route (`CORE_BACKEND.analyze`) to record each refusal it throws with its stage: the screen's
 * exactly where the screen refuses the request (`backend.ts`). A listed body's are recorded, each of its child
 * processes' first (`watched`), and a test process's first outside one, with no ids. Not seen: another thread's, or a
 * process's without the environment.
 */
async function recordRefusals(): Promise<void> {
  const [{ CORE_BACKEND, CandidateOutsideSlice }, { hostFunctions, outsideSyntax }] =
    await Promise.all([
      import("../../src/type-inference/core/backend.js"),
      import("../../src/type-inference/core/slice-syntax.js"),
    ]);
  // (the checkout's root from `dist/tests/helpers/`)
  const root = new URL("../../../", import.meta.url);
  // EVIDENCE: tools/refusal-count.mjs exports `refusalPlaces`, which gives a refusal's place over the built tree.
  const { refusalPlaces } = (await import(new URL("tools/refusal-count.mjs", root).href)) as {
    refusalPlaces: (
      root: string,
    ) => Promise<
      (
        request: TypeAnalysisRequest,
        error: InstanceType<typeof CandidateOutsideSlice>,
        stage: Refusal["stage"],
      ) => Pick<Refusal, "in" | "form" | "because">
    >;
  };
  const refusalPlace = await refusalPlaces(fileURLToPath(root));
  const analyze = CORE_BACKEND.analyze.bind(CORE_BACKEND);
  let first = false;
  CORE_BACKEND.analyze = (request: TypeAnalysisRequest) => {
    try {
      return analyze(request);
    } catch (error) {
      const ids = met.getStore() ?? INHERITED ?? [];
      // (a child process's own compiles may be many, as a differential's batch: its first shows that it met one)
      const once = ids.length === 0 || met.getStore() === undefined;
      if (!(error instanceof CandidateOutsideSlice) || (once && first)) throw error;
      first ||= once;
      // (the route refuses only a request whose files all carry their source and picks)
      const files = request.files.map((file) => ({
        ...file,
        source: file.source!,
        picks: file.picks!,
      }));
      const screened = outsideSyntax(
        files,
        new Set(request.options.globals ?? []),
        hostFunctions(request.options.builtins ?? []),
      );
      const { start, end } = error.site;
      const stage = screened === null ? "answers" : "screen";
      const refusal: Refusal = {
        ids,
        stage,
        what: error.what,
        path: error.path,
        start,
        end,
        text: files[error.site.file]!.source.slice(start, end)
          .replaceAll(/\s+/gu, " ")
          .slice(0, TEXT_LIMIT),
        ...refusalPlace(request, error, stage),
      };
      if (INHERITED === undefined) write("refusal", refusal);
      else appendFileSync(SINK!, line("refusal", refusal));
      throw error;
    }
  };
}

/**
 * Writes a record for `listed-outcomes.mjs` on the test process's standard output, which the runner reads in order
 * with the results (`test:stdout`): a listed test's `entry` at its registration, each `refusal` as it is thrown, and
 * under `CASES` each `compile` and `assertion` (`recordCases`).
 */
function write(kind: "entry", record: Entry): void;
function write(kind: "refusal", record: Refusal): void;
function write(kind: "compile", record: Compiled): void;
function write(kind: "assertion", record: Asserted): void;
function write(
  kind: "entry" | "refusal" | "compile" | "assertion",
  record: Entry | Refusal | Compiled | Asserted,
): void {
  process.stdout.write(line(kind, record));
}

/** A record's line, as `write` writes it. */
function line(
  kind: "entry" | "refusal" | "compile" | "assertion",
  record: Entry | Refusal | Compiled | Asserted,
): string {
  // (in ASCII, each other UTF-16 unit as `\uXXXX`: the runner gets the output in chunks it decodes one by one, so a
  // character split between two would not survive)
  const json = JSON.stringify(record).replaceAll(/[^ -~]/gu, (character) =>
    Array.from(
      { length: character.length },
      (_, at) => `\\u${character.charCodeAt(at).toString(16).padStart(4, "0")}`,
    ).join(""),
  );
  return `listed ${kind} ${json}\n`;
}

/** A listed test as `listed-outcomes.mjs` matches it to its result: by its test file, nesting and name. */
interface Entry {
  readonly id: number;
  readonly issue: number;
  readonly file: string;
  readonly name: string;
  readonly nesting: number;
}

let lastId = 0;

/** The list's file of the module at `url`. */
function listFile(url: string): string | undefined {
  const file = /\/dist\/(tests\/.*)\.js$/u.exec(url)?.[1];
  return file === undefined ? undefined : `${file}.ts`;
}

/** The issue the test `name` of the module at `url` is listed under in `list`, if it is. */
function issueIn(list: List, url: string, name: string): number | undefined {
  const file = listFile(url);
  return file === undefined ? undefined : list.issues.get(`${file}\t${name}`);
}

/**
 * The held list module `module`'s `LISTED`, bound to this one mechanism: its `issueOf` and its `skipping` (#7354). A
 * list module exports these; `heldIssue`, `skippedListed` and `recordListedCompiles` are the mechanism's own.
 */
export function heldList(module: string, listed: readonly Held[]) {
  const list: List = {
    module,
    issues: new Map(listed.map(({ file, test, issue }) => [`${file}\t${test}`, issue])),
  };
  return {
    /** The issue the test `name` of the module at `url` is listed under, if it is. */
    issueOf: (url: string, name: string): number | undefined => issueIn(list, url, name),
    /** `test` for the module at `url`, which runs a test the list names there as a listed one (see the list). */
    skipping: (test: typeof nodeTest, url: string): typeof nodeTest =>
      Object.assign(listing(list, test, url, MODE), test),
  };
}

/** The issue of the listed test whose body the running code is in, run as the list says; none outside one. */
export function heldIssue(): number | undefined {
  return holding.getStore();
}

/** Whether this process skipped the listed test `name` of the module at `url` (the list's header, #5978). */
export function skippedListed(url: string, name: string): boolean {
  return skipped.has(`${listFile(url)}\t${name}`);
}

/**
 * How listed tests run (`MODES`), refusing another value and the switch in CI as `listedSwitch` does, and in a record
 * run, which holds every listed test (the list's header): a mode runs its bodies as they are, so its rows were recorded.
 */
function listedMode(environment: NodeJS.ProcessEnv): Mode {
  const value = environment["TEASESCRIPT_LISTED"];
  if (value === undefined) return undefined;
  const mode = MODES.find((known) => known === value);
  if (mode === undefined)
    throw new Error(
      `TEASESCRIPT_LISTED is "plain", "refusals" or unset, not ${JSON.stringify(value)}`,
    );
  if (environment["TEASESCRIPT_RECORD_FROZEN"] === "1")
    throw new Error(
      "TEASESCRIPT_LISTED does not run in a record run, which holds every listed test (#5978)",
    );
  if (environment["CI"] !== undefined)
    throw new Error(
      "TEASESCRIPT_LISTED does not run in CI, where the list's own rule is the check",
    );
  return mode;
}

/**
 * `register` for the module at `url`, at `nesting`, which runs each listed test as `listed` does, its subtests included.
 * With a `MODE`, a listed test gets an id and its `entry` record: under `refusals` or `CASES` always, under `plain` where
 * it is registered outside a test file, whose results the runner cannot match to the list by their file.
 */
function listing(list: List, register: Register, url: string, mode: Mode, nesting = 0): Listing {
  return (name, second, third) => {
    const options = typeof second === "object" ? second : {};
    const body = typeof second === "function" ? second : third;
    const issue = issueIn(list, url, name);
    const file = listFile(url);
    const entry =
      mode !== undefined && issue !== undefined && file !== undefined
        ? { id: ++lastId, issue, file, name, nesting }
        : undefined;
    if (entry !== undefined && (mode === "refusals" || CASES || !entry.file.endsWith(".test.ts")))
      write("entry", entry);
    return register(
      name,
      options,
      body === undefined
        ? undefined
        : listed(list, body, url, name, issue, mode, entry?.id, nesting),
    );
  };
}

/**
 * A listed test's body: skipped where it fails, failed where it passes (skipped in a record run); an unlisted one's
 * subtests are listed too. With a `MODE`, every body runs as it is, a listed one's with its id added to `met`.
 */
function listed(
  list: List,
  body: Body,
  url: string,
  name: string,
  issue: number | undefined,
  mode: Mode,
  id: number | undefined,
  nesting: number,
): Body {
  return async (context) => {
    // EVIDENCE: invariant: `listing` takes the forms of `test` the listed files call: a name, options, a body.
    context.test = listing(
      list,
      context.test.bind(context),
      url,
      mode,
      nesting + 1,
    ) as TestContext["test"];
    if (id !== undefined && !CASES)
      return met.run([...(met.getStore() ?? []), id], () => watched(body, context));
    if (id !== undefined)
      return met.run([...(met.getStore() ?? []), id], () =>
        keeping.run(id, async () => {
          live.add(id);
          try {
            await body(context);
          } finally {
            live.delete(id);
          }
          // (under `CASES` the body ran past its failed assertions: the first fails the test)
          const [first] = failed.get(id) ?? [];
          if (first !== undefined) throw first;
        }),
      );
    if (CASES) return keeping.run(undefined, () => body(context));
    if (issue === undefined || mode !== undefined) return body(context);
    let passed = true;
    try {
      await holding.run(issue, () => body(context));
    } catch {
      passed = false;
    }
    if (!passed || RECORD_FROZEN) {
      skipped.add(`${listFile(url)}\t${name}`);
      context.skip(`skipped until #${issue} lands (#5692)`);
      return;
    }
    throw new Error(`listed under #${issue} in ${list.module} but passes: remove its entry`);
  };
}

/**
 * Runs a listed body under `met`; under `refusals` in a test process, each child process it starts with this process's
 * environment loads this module and appends its first refusal to `SINK` as the body's (`recordRefusals`), printed here
 * when the body ends. The environment is the process's own, so it holds as the suite runs a file's tests, one at a time.
 */
async function watched(body: Body, context: TestContext): Promise<void> {
  if (SINK === undefined || INHERITED !== undefined) return body(context);
  const names = ["TEASESCRIPT_LISTED_SINK", "TEASESCRIPT_LISTED_IDS", "NODE_OPTIONS"] as const;
  const before = names.map((name) => process.env[name]);
  process.env["TEASESCRIPT_LISTED_SINK"] = SINK;
  process.env["TEASESCRIPT_LISTED_IDS"] = JSON.stringify(met.getStore());
  process.env["NODE_OPTIONS"] = [before[2], PRELOAD].filter(Boolean).join(" ");
  try {
    await body(context);
  } finally {
    names.forEach((name, at) => {
      if (before[at] === undefined) delete process.env[name];
      else process.env[name] = before[at];
    });
    let found = "";
    try {
      found = readFileSync(SINK, "utf8");
    } catch {
      // (no child process met a refusal)
    }
    rmSync(SINK, { force: true });
    process.stdout.write(found);
  }
}

const OWN = heldList("tests/helpers/core-refusals.ts", LISTED);

/** The issue the test `name` of the module at `url` is listed under, if it is. */
export const issueOf = OWN.issueOf;
/** `test` for the module at `url`, which runs a test this list names there as a listed one (see the list). */
export const skipping = OWN.skipping;

/**
 * Under `TEASESCRIPT_LISTED_CASES` in a listed body, the compiles `make` gives, which another process makes for it, as
 * its `compile` records (#6752); elsewhere nothing, and `make` is not called.
 */
export function recordListedCompiles(make: () => readonly Compile[]): void {
  compiledElsewhere?.(make);
}
