import { heldList, type Held } from "./core-refusals.js";

/*
 * long-comment -- invariant: which held tests this list holds, and why apart from core-refusals.ts
 * The held tests of #5692 whose file is the Playroom's, or reads it, as CI's `player` path runs it: the list of
 * `core-refusals.ts` in its format, bound to its one mechanism (`heldList`), its rule and its counts one with it
 * (`tools/test-runner/test-shards.mjs`'s `HELD_LISTS`). Apart, so that the compiler tests that import that list read no
 * Playroom file (#7354); `tools/check/player-readers.mjs` refuses an entry in the other list. One literal array, read
 * as text; a test file whose entries are here imports `skipping` from here, and the mechanism's own functions
 * (`heldIssue`, `skippedListed`, `recordListedCompiles`) from `core-refusals.ts`.
 */
// prettier-ignore
const LISTED: readonly Held[] = [
  { file: "tests/language-tooling/export-text.test.ts", test: "the compiler checks exportText's arguments, it gives no value, and its name is reserved", issue: 2720 },
  { file: "tests/player/button-backgrounds.test.ts", test: "computed choice objects preserve source evaluation order, typed matching and captured colours", issue: 6582 },
  { file: "tests/player/button-backgrounds.test.ts", test: "invalid and transparent authored backgrounds fail statically or before publishing a computed interaction", issue: 2720 },
  { file: "tests/player/open-url.test.ts", test: "openUrl is a reserved statement whose web address the compiler checks", issue: 2720 },
  { file: "tests/player/permanent-buttons.test.ts", test: "a block a parameter default shows may change variables when the script waits", issue: 3965 },
  { file: "tests/player/permanent-buttons.test.ts", test: "a choice that mixes a permanent button with another value suggests no unwritable type", issue: 4552 },
  { file: "tests/player/permanent-buttons.test.ts", test: "deeply nested button text is checked without exhausting the native stack", issue: 2720 },
  { file: "tests/player/permanent-buttons.test.ts", test: "permanent buttons need a block, shown text, and their own identifier", issue: 2720 },
  { file: "tests/player/player-generated-media-blocks.test.ts", test: "*", issue: 7362, kind: "differs" },
  { file: "tests/player/player-random-draws.test.ts", test: "the picker's code is the whole file, its draw marked, with the range Show whole fits around the default lines", issue: 5702, kind: "differs" },
  { file: "tests/player/player-runtime-adapter-presentation.test.ts", test: "a message of player is the player's own, as an answer is, with the player's presentation", issue: 2819 },
  { file: "tests/player/player-speaker.test.ts", test: "a speaker's alias is always text: another value is a compile error whose fix is text, and no alias reads as empty text", issue: 2720 },
  { file: "tests/player/player-speaker.test.ts", test: "player is a speaker without a declaration, whose own messages show no name", issue: 2819 },
  { file: "tests/player/player-speaker.test.ts", test: "player.copyFrom(playerProfile) replaces the player's person fields and keeps the rest", issue: 2819 },
  { file: "tests/player/player-speaker.test.ts", test: "the player and the player profile have compile errors that name the form that exists", issue: 2720 },
  { file: "tests/player/preselected-buttons.test.ts", test: "askChoice takes prefill: once, after its options, and askBoolean's prefill is true or false", issue: 2720 },
  { file: "tests/player/show-button-timeout.test.ts", test: "a timeout the compiler cannot know fails at runtime before the button appears", issue: 5733, kind: "differs" },
  { file: "tests/player/show-button-timeout.test.ts", test: "the compiler rejects a timeout it can see is invalid and names the fix", issue: 2720 },
  { file: "tests/player/show-popup.test.ts", test: "the compiler checks showPopup's arguments and its value, and its name is reserved", issue: 2720 },
  { file: "tests/player/stored-files.test.ts", test: "a block may run while a file store waits, before its default, so the check forgets what it may change", issue: 5702, kind: "differs" },
  { file: "tests/player/stored-files.test.ts", test: "a file store's default runs only when it is used, after the Playroom's answer, and resumes when it waits", issue: 5702, kind: "differs" },
  { file: "tests/player/stored-files.test.ts", test: "text that is not Base64, and a value that is not text, give the default at once", issue: 2720, kind: "differs" },
  { file: "tests/player/stored-files.test.ts", test: "the file functions are checked where the types show their arguments", issue: 2720 },
  { file: "tests/player/temporal-asks.test.ts", test: "a default of another kind fails at compile time or before the field opens", issue: 2720 },
  { file: "tests/runtime/time/timer-catch-up-plays.test.ts", test: "settled timers stay readable through every handle and expiry block that still reaches them", issue: 3706 },
  { file: "tests/semantic/reachability-differential.test.ts", test: "a loop keeps a narrowing that only a store of null in a branch its types rule out would end", issue: 6427, kind: "differs" },
  { file: "tests/semantic/reachability-differential.test.ts", test: "a loop keeps a narrowing that only a store of null in a switch default its cases leave out would end", issue: 6427, kind: "differs" },
  { file: "tests/semantic/reachability-differential.test.ts", test: "a statement reported as never running never runs, and one not reported runs on some way", issue: 5716, kind: "differs" },
  { file: "tests/semantic/reachability-differential.test.ts", test: "a store through a place that only a dead store makes a speaker keeps the speaker's property type", issue: 3965 },
  { file: "tests/semantic/reachability-differential.test.ts", test: "a type that a loop copies from a written union, which only code that never runs would widen, is decided afresh", issue: 6102 },
  { file: "tests/semantic/speaker-flow-differential.test.ts", test: "the flow check of speaker properties agrees with the runtime on every way through each construct", issue: 2819 },
];

/** `test` for the module at `url`, which runs a test this list names there as a listed one (see the list). */
export const skipping = heldList("tests/helpers/player-refusals.ts", LISTED).skipping;
