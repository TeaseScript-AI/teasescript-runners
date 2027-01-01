# Lint policy

The lint policy catches discarded type evidence and straightforward JavaScript mistakes while preserving runtime
validation. `.oxlintrc.json` is the executable rule/severity list; all selected rules are errors. `pnpm run lint` checks
TypeScript and JavaScript source, tests, playground code, and tooling, including the vendored rules themselves, and the
`<script>` blocks of `.vue` files.
Dependency, build, coverage, and Git directories are excluded. `pnpm run check` includes lint and rule fixtures.

`pnpm run lint` also runs the repository's own checks (`tools/oxlint/run.mjs`), each in a folder by what it reads. A
check of what comments say goes in `tools/oxlint/comments/`, beside the lists it reads. A check over the type analysis's
code (`src/type-inference/`), its test helpers (in `tests/helpers/`) or the families' sources (`tests/families/`) goes
in `tools/oxlint/type-core/`, and so does one over it and the generator (`src/compiler/javascript/`,
`src/compile-continuation.ts`); a check over the rest of the compiler starts a folder of its own. A check of the lint
configuration stays in `tools/oxlint/`. Any other check starts a subject folder beside these, not in `tools/oxlint/`
itself. Write each lint message for the agent that acts on it: name what is wrong and the change that fixes it, in one
or two sentences.

## Correctness category

Oxlint's `correctness` category is on. Two of its rules are off, because every site the code has is deliberate:
`unicorn/no-new-array` (`new Array(n)` preallocates on purpose, and some tests build holey arrays; `Array.from` would
change holes and cost) and `require-yield` (the type core's contract API requires a generator `*make()` that may return
without yielding). `no-unused-vars` ignores names that start with `_`, as `tsc`'s unused checks do. The files whose
findings of these rules wait for another open pull request or a cleanup are a [waiting list](#waiting-lists).

## Type-aware rules

`pnpm run lint` runs oxlint with `--type-aware`: four rules read TypeScript's types through `oxlint-tsgolint`.

- On every linted TypeScript and JavaScript file:
  - `typescript/no-floating-promises`: a promise is awaited, returned, ended with `.catch` or with a `.then` that has a
    rejection handler, or marked ignored with `void`. node:test's `test`, `describe`, `it` and `suite` are exempt, as
    the runner awaits them. The exemption matches by name, so it also covers a test's `t.test(…)` subtests, which
    node:test awaits before the test ends.
  - `typescript/no-misused-promises`: a promise is not passed where its result is ignored or a boolean is expected,
    such as an `async` event listener or an `if (promise)`; handle the promise inside the callback, ending it with
    `.catch`. TypeScript types `.finally`'s callback as returning `void`, so the rule refuses a callback that returns a
    promise even though `finally` awaits it; write `try … finally` with `await` there.
- On the TypeScript files (`.ts`, `.tsx`, `.mts`, `.cts`) in `src/`, `player/` and `tests/helpers/`, which are product
  code and the shared oracles:
  - `typescript/restrict-template-expressions`: a template literal may interpolate a string, number, bigint, boolean,
    `null`, `undefined`, `any`, `RegExp`, `Error` or `URL`, and may not interpolate an object, array, function,
    `unknown` or `never`. A `never` usually means that a type guard narrowed more than it proves.
  - `typescript/no-base-to-string`: `String(x)`, `x.toString()`, `` `${x}` ``, `"…" + x` and `join()` refuse a value
    whose type may print `[object Object]`.

  In test files and JavaScript, types are wider than values, and the fixes would be casts, so these two rules are off
  there.

- In `player/vue/src/session/activation/work/`, `no-floating-promises` also refuses `void` (`ignoreVoid: false`):
  activation work ends each chain it starts, or returns it to the page owner that called it.
- The `correctness` category's other type-aware rules are off: this policy has not chosen them, and `.oxlintrc.json`
  lists them.
- `.vue` files: these four rules do not reach them, because tsgolint reads only the TypeScript program. oxlint's other
  rules read their `<script>` blocks with its own loader. The [exception check](#evidence-and-exceptions) reads them
  as Vue's parser finds them, and refuses a lint directive in a file that Vue cannot parse.
  Vue handles a promise that a component's template handler, `watch` callback or lifecycle hook returns: a rejection in
  a component inside `PlayerApp.vue` reaches `PlayerApp.vue`'s `onErrorCaptured`, which reports it, and one in
  `PlayerApp.vue`'s own reaches Vue's default handler, as no `app.config.errorHandler` is set. #2023 lists the
  components' session and data functions as composable candidates; in a composable, these rules reach them.
- In agent sessions oxlint prints one line per finding, which leaves out the type a coercion rule refused; `-f default`
  shows it. If these two rules' findings need their type in the one-line form, it is added to those findings alone,
  never by switching every finding to `-f default`.

On the LXC (2026-11-08), `npm run lint` took 47–52 s with these rules and 40–43 s without them, run alone at a load
of 8 to 20, and 46 s with them and the waiting-list check below at a load of 6 to 11. The largest process peaked at
about 1.7 GB in each. Inside `tools/check-changed.mjs`, beside its other checks, the lint step took 113 s with these
rules, and 70 s without them in another run at a similar load. The pre-push check runs lint as CI does.

## Names in JavaScript files

No `tsconfig.json` includes a JavaScript file, so no compiler sees a name such a file reads and does not bind. On every
`.js`, `.jsx`, `.mjs` and `.cjs` file, `no-undef` refuses a name that is neither declared, imported, nor one of the
language's or Node's globals (`env.builtin`, `env.node`), as `FILE:LINE:COL: 'name' is not defined`. An ES module
(`.mjs`, and `.js` or `.jsx` under the root `package.json`'s `"type": "module"`) has none of the five names Node's
CommonJS wrapper defines, so there `no-restricted-globals` refuses `exports`, `require`, `module`, `__filename` and
`__dirname` unless the file binds them. `tools/player-firefox-camera.mjs` and `tools/player-preview-checks.mjs` may
also read the browser globals their override names, each such read sitting in a function the tool hands to the page,
which runs in the browser; the lint does not check where such a read sits. A later tool that hands functions to a page
joins that override by name, with the names its page functions read.

## Waiting lists

An `overrides` entry whose rules are all off (`"allow"`, `"off"` or `0`, oxlint's `AllowWarnDeny`) is a waiting list:
the findings of those rules in its files wait for another open pull request or a cleanup. It names files, never
patterns. `tools/oxlint/check-waiting-overrides.mjs`, in `pnpm run lint`, checks that each path a waiting entry lists has
a finding that oxlint reports without that entry and not with it, and refuses a path that is not a linted file. A
finding is oxlint's whole diagnostic, so one whose message or place changes when the entry goes keeps the entry too. A
severity oxlint's schema does not have is refused, in the root `rules` or an entry's. An entry is added only for a
finding that waits, so that with the check each list shrinks. A SIGINT, SIGTERM or SIGHUP removes the check's probe
configuration and stops oxlint and the check by that signal; the next run removes the probe a SIGKILL left.

## Comment forecasts

`tools/oxlint/comments/check-comment-forecasts.mjs` refuses a comment that forecasts later work, in the forms
[Code that does not mislead](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-that-does-not-mislead) lists (its
`FORECASTS` table); a citation of a repository record passes. The old design record (TABLE) is not in the repository,
so it cites nothing: in every file Git lists except the check's own test, a line that names it as a whole word and
holds the whole word `r4` or a section mark later on, or whose next line holds one anywhere, is refused. What stands
between does not count, markup or words, so such a line is refused in prose too: state the fact, or keep the revision
two lines away. A citation over three or more lines, in another letter case or inside a longer word is outside the check
and left to review. A revision number `r4.N` (a whole token) names the accepted record's entry `r4-N`, and so does a
range's short second end (`45` in `r4.44–45` or `r4.44-45`; a spaced dash makes no range): outside the record's own
pages and the check's test, one with no such heading is refused, in every file Git lists; the check proves the entry
exists, not that it carries the sentence's claim, and other spellings (`R4.1`, an anchor `#r4-N`) are not its. On the
record's pages, a second `r4-N` heading of one number, and an entry's second line that begins `**Rule.**`,
`**Reason.**`, `**Source.**` or `**Bounded by`, is refused where it stands (`check-changed --quick` runs this alone). A
comment's pointer at the record (`…/type-inference-accepted-record/<page>.md#<anchor>`, a nested page or `.markdown`
included) names an anchor of a record page Git lists, read and slugged as the doc-links check reads them
(`headingAnchors`); another mention of the record (its folder, a page without an anchor) is not its, and the check
proves the anchor exists, not that it carries the comment's claim. A section number (`§` or `§§`, then a digit) stands,
as a whole number, in a section list right after a repository document's name on its line (`V30 §13`, `ADR 0021 §6.2`,
`V30 §5, §35`); a section of the port plan's documents (`S3 §5`, `S6-CARRIERS §4.1`) cites what is outside the
repository. Any other section number is refused in every file
Git lists except `docs/`, whose documents number their own sections; `src/`, whose comments #2209 rewrites;
`tests/fixtures/type-core/cells.jsonl`, whose section numbers are cell ids in recorded data whose bytes `MANIFEST.md`
fixes; and the check's test. The check proves the form, not that the section exists or
carries the sentence's claim. A research label (a `LABEL` of the check: `C9`, `W34`, `S6-CARRIERS`) has a row in the
record's glossary (its `README.md`, "Labels") where it stands in a comment under `src/type-inference/core/` or in
printed test text: a test's title (the first argument of `test`, `it`, `describe` or `suite`, or of a property so
named, with or without `.skip`, `.only` or `.todo`) or the value of a `measures` or `authority` property (an object's
or a class's, its name bare, quoted or a string in brackets). Of a title or value the check reads a string, a
template's text (not its `${}` expressions), either side of a `+`, parentheses, what TypeScript erases (an `as` or
angle-bracket assertion, `satisfies`, a non-null assertion) and an arrow function's expression body, with escapes
resolved; a variable, a call or a helper's result is not read. The names `V30`, `V8` and `RE2` are no glossary labels.
An issue-rule citation such as `#2417 R26` is not a glossary label. Review references do not exempt adjacent labels.
Other comments, strings and code are not read for glossary labels, and a row proves the label is defined, not that
the text uses it in that sense.

A test title says what the test shows; a comment explains the code, not which review found it. Each literal title
part read as above and each comment the forecast check reads outside `docs/` refuses a reviewer name with a review
or round (`Astra's review`, `Sol final r1`) or a finding label (`Astra B2`), `round N` next to `review` in either order,
a bare lowercase `rN`, or a finding ID such as `R3-01`. It also refuses `the lead's ruling` and `ruled by the lead`,
with either `lead` or `coordinator`. Matched backtick code spans are skipped for review references in comments, not
in printed test titles.
The rule reads fixed template text but does not follow interpolations, object keys or map values that
supply titles. A bare `(R2)` or `(R2.1)` also looks like a requirement ID and is not a review reference by itself.
An ordinary `round 2`, an issue number, or an accepted-record citation such as `r4.38` or `r4-38` is not a review
reference. Use `revision 4` when describing the old bare revision marker.
The check knows Codex, Astra, Sol, Fable and Opus; add a new reviewer name to `REVIEWERS` in the checker.
A plan reference the repository does not hold is refused in the same places, wherever it stands: `session split
S2`, `HEAD 0`, an owner question's answer such as `Q1 B` (its letter alone; `Q1 Budget` passes), or a step named by a
letter and a number after an issue or after `slice`, `stage`, `step`, `decision` or `limit` (`#1963 L4`, `decision D7`;
an issue's rule such as `#2417 R26` passes). Say what the line relies on instead; a sentence that means something else
is reworded.
`comment-citations.json` holds each file's exact counts in comments of its other forms (a
bare `r4.N`, read as the revision rule reads it, and the record's name with another id), which may only fall.
`comment-forecasts-allowed.json` lists the forecasts the check accepts, and each entry must still be found.

## Comment limits

`tools/oxlint/comments/check-comment-limits.mjs` holds the four-line cap and the mechanical cases of
[Code that does not mislead](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-that-does-not-mislead) on the comments
a change adds or edits: `--base REV` reads those against the merge base of `HEAD` and `REV`, uncommitted and untracked
files included; `--all` reads every comment. It reads comments through `ts-morph`, so it needs an install: in a worktree
without `node_modules`, run `install-worktree` (on the LXC) or `pnpm install --frozen-lockfile`. It needs a base, so `pnpm run lint` does not run it: `check-changed` runs it
against its merge base, and CI's `check-2` against a pull request's base. Once the sweeps of the existing comments are
done and `--all` refuses nothing, it reads every comment.

With `--base` it also reads, by the same cases, the comments of each unit the change touches, the cleanup
[Code that does not mislead](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#code-that-does-not-mislead) asks of its
builder: the smallest function, method, type member, table entry or test that holds a line of code the change adds or
removes, with the comment alone on the line above it and each one inside. Each refusal of a comment read only for its
unit names that unit; an unchanged comment outside every touched unit is not read. `touched-units.mjs`'s header defines
the units and the lines that touch none (a move, a rename, a comment line, and a change Prettier alone makes, with the
repository's Prettier as the witness), and says what it cannot tell. `tools/review-list.mjs` lists these comments apart
from those on changed lines. Each long-comment marker on the first line of a comment the check reads is listed with its
reason, for READY to name.

One comment is a block comment, or a run of `//` comments each alone on its line, on consecutive lines at one column;
its lines of text leave out the markers, a leading `*` and empty lines. A comment with an added line is read whole, the
cap included, unless its words, in order, are those of a comment in the base of any file the change touches (Git's
diff read as text; a change of mode alone touches its file): a move, a re-indent, a rewrap or a renamed file is not
read for its added lines. So a copy of a comment that base already has is not read for them either (a miss, never a
refusal); inside a touched unit, either is read as the unit's comment. Nor is a comment whose only change retargets
citations of renamed Markdown files: Git's hunks pair it one to one with the base comment it replaces in the same file,
and its words differ from that comment's only where each holds a repository-root path with a folder, ending `.md` and
holding no whitespace, quote, bracket, parenthesis or `#`, with the same marks and fragment around it; the two paths are
a rename Git pairs between regular files, and the word, read by whole characters with or without its marks and
fragment, literally from the root and from the source file's folder, one name at a time without following a link,
names that path and no other regular file in its own tree. A relative or bare citation, another spelling, a reading
with an empty, `.` or `..` segment, and one that reaches a link, a submodule or an entry the working tree cannot tell
get the ordinary reading. This proves the path, not that the document or its heading continues across the pair: a
reviewer checking a citation's meaning reads its target and fragment in both versions. Renames are Git's rename
detection, so a move is staged first, and a rewrite Git reads as a deletion and an addition is none. In a `/** */` doc comment, each tag with a type
(`@param {…}`, `@typedef`, `@template`, `@extends`, …), from its line to the last of its parts but its description as
TypeScript's JSDoc parser reads them, is read by no case; elsewhere such text is prose. A comment is refused when it:

- is over four lines of text and does not begin with a long-comment marker (below). Cut it by removing text, not by
  rewording it, and list the long comments the change cut in its pull request's body, for its reviewer;
- holds a section divider: a line of `-`, `=`, `*`, `#`, `~` and `_` alone, or one that begins or ends with five of them
  beside text;
- is `//` lines each of a shape the check knows as code: a `const`, `let` or `var` with an untyped name and `=`, an
  `import … from`, a call (after `await` or `return` too) or an assignment, each ending in `;`; or `if`, `for`, `while`
  or `switch (…) {`, `}` or `} else {`. Other code, a typed declaration, a generic call or `import "mod";`, is left to
  review;
- holds history by `history-lines.mjs`'s rules `since-issue` (outside `tests/`, where a moved pin's ground names its
  change so), `change-words`, `lifted-hold` and `story-time`;
- only repeats the name of the declaration or member that TypeScript's parse begins on its next line (a statement or a
  call declares none): one to six words, filler words aside, each of them the name's.

A comment whose first line is `long-comment -- <reason>` may run past four lines; every other case still reads it. The
reason says why this knowledge belongs beside this code and cannot be cut. A long comment the change leaves as the base
has it, outside every unit it touches, is not read, so it needs no marker. A marker whose reason holds no word of two
letters or more, a marker on a comment of four lines or fewer after it, or one not on the first line is refused; whether
the reason explains is its reviewer's to judge. Every run prints how many markers the tree holds and, with `--base`, how
many more or fewer than its merge base.

Outside it: a line that begins with a directive's word (a lint or `@ts-` directive, `prettier-ignore`, a coverage or
bundler mark), with its `-- EVIDENCE:` reason: in a run of `//` lines such a line is left out and the cases read the
others, the first of them as the comment's first line (a `-next-line` directive is the run's last), and a block comment
whose first line is one is outside whole; a comment that begins with `EVIDENCE:`;
`/* global … */`, a file's pin mark, a moved pin's ground ("18 units more … since #1828"), a licence (`/*!`,
`@license`, `Copyright`, `SPDX-License-Identifier`), a command script's header (the first
comment, with no code before it but a shebang, of a file under `tools/` or of one whose first line runs the file
itself, `node <its path>`: [a repository tool states its contract
there](review-and-audit/IMPLEMENTATION-AND-REVIEW.md#report-what-cost-a-wrong-turn)), and every comment of a file whose
first comment, on line 1 or 2, begins `Generated by` or holds `@generated`. JSX text holds no comment. It does not read a
`.vue` file's template and style comments, which no comment check reads, and cannot run (exit 2) on a file name Git
quotes. `FIXME`, `XXX` and `HACK` are refused in every comment with `TODO`, by the forecast check.

## Comment declarations

`tools/oxlint/comments/check-comment-declarations.mjs` refuses a backticked name in a comment that names nothing the repository
declares or reads: it proves only that the name exists somewhere, not that it names what the comment's site means.
`comment-external-names.json` declares names no file can, each with its kind and source; that list may grow.
`check-changed --quick` judges the changed files' comments before its queue run (`run.mjs --files`), and in it every
file's, as a change can remove the name that a comment elsewhere cites.

## Em dashes

`pnpm run check:em-dashes` (`tools/repository-checks/em-dashes.mjs`, in `check:pretest`) refuses each line that holds an
em dash (U+2014) in every text file Git lists: product text, comments and documents. Its message: "No em dashes. Use a
period, comma, colon, or parentheses instead." A test that needs the character as data writes it as an escape (`\u2014`).
It also refuses a path in a person's home folder (`/home/…`, `C:\Users\…`), since the files are published and it
holds a name: write `~/`, or `homedir()` in code. The tool's `HOME` lists the made-up names a test or an example may
use. A pull request's body, which the tool is given by an absolute path, may hold such a path.

## Type evidence

Keep precise contracts through ordinary code. Do not erase a known value into `any`, `unknown`, broad `object`, or an
uninformative dictionary and recreate its type with assertions. Precise inline object contracts, typed dictionaries,
and calls to runtime validators remain valid. Mutable boundary accumulators may start with a nullish sentinel.

Explicit `unknown` inputs and dictionary values remain appropriate for capture, validation, error handling, and
external data. Do not disguise `unknown` with a type alias or claim an already parsed domain type before validation.
Functions returning still-unvalidated data need a local return-contract exception. Dictionaries of `any`, broad
`object`, or effectively empty objects need a concrete value contract or a justified exception. Explicit `any` is also
checked outside dictionary types, including test helpers and mutation callbacks.

Runtime `typeof`, descriptor/prototype inspection, property omission, and partial static analyses are legitimate
techniques. Lint does not require schema dependencies, forbid every reflective operation, or determine whether a
boundary validation is sufficient. `Reflect.get` and `Reflect.apply` require a specific justification because they
bypass ordinary typed property access or invocation. Type inference is the exception: see the next section.

## Retained state in type inference

`tools/oxlint/type-core/check-retained-state.mjs` holds the code side of the frozen retained-state regime (docs/TESTING.md,
"Frozen retained state"), which catches a write to retained state that the type core makes by ordinary code, across
runs, in test mode; it does not claim to resist code written to get around it (#2417 R33).

Its widest rule closes the meta-object layer: in every file of `src/type-inference/`, the core files its other lines
leave out included, a property changes only by assignment or by a kind's own method (#2417 R30, R34). Refused there:

- `Object`, but as `Object.freeze`, `hasOwn`, `keys`, `values`, `entries`, `fromEntries`, `assign` or `is`: another
  member, an alias (`const O = Object`) and a computed member (`Object[name]`) are refused;
- `Reflect`, `globalThis`, `Function` and `eval`;
- the `delete` operator;
- `.prototype`, `__proto__` and `.constructor`, as a member, a computed key or a destructured name;
- `defineProperty`, `defineProperties`, `__defineGetter__` and `__defineSetter__`, by name anywhere;
- a constructor's `return <value>`.

The retained API's own folder (`core/retained/`), which makes the makers' copy, is outside it.

The check reads the program `tsconfig.json` defines: each file of `src/type-inference/` and `tests/helpers/` it compiles,
a module reached only through another included. A `Retained` call is the one the checker resolves to the API's
declaration, however it is spelled (#2417 Amendment 4). Its other lines:

- a native `Map`, `Set`, `WeakMap` or `WeakSet`, found by the constructor the checker resolves, is not kept where the
  instrument cannot reach it (a class field, a module's mutable variable, a parameter property);
- a private field is `readonly` and either made by a maker or given by its class's `hidden` (`Retained.owner`, or
  `Retained.programPart` in the program's own files);
- a `Retained.closure` registration stands right below its comment naming what the function captures (#2417 R26);
- a `catch` handles only type inference's own errors, and a `finally` completes normally (#2417 R60). Each `instanceof`
  test of a `catch` binding names a class declared under `src/type-inference/` that extends `Error` directly. The block
  ends in `throw <binding>`, or returns, yields, breaks, continues or throws another error only inside such a test's
  consequent or after a top-level guard `if (!(<binding> instanceof C …)) throw <binding>;` (#2417 R67: a consumer that
  stops at a `yield` closes the generator before its rethrow). A `finally` holds no `yield`, `return`, `break`,
  `continue` or `throw`. The solver's step catch and the budget's forward their error, as `yield*` does, and are listed
  by name. So V8's error at a write to frozen data is never handled in type inference while it leaves as the pending
  error; a later error can replace it, which no line here sees (R68; docs/TESTING.md, "Frozen retained state", what is
  not covered). The instrument's own refusals are counted where they are raised;
- an `accessor` field is refused (#2417 R67): its value sits in a private slot that neither the private-field line nor
  the instrument's lock of an owner sees.

What these reach (a descriptor, a prototype, an integrity level, a deletion) could change a locked owner's field or a
retained collection's writer unseen by the instrument, or make a frozen run compute what production does not. Only
`src/type-inference/` and the tests import the core. The tests and `tests/helpers/` hold retained owners and use this
layer on purpose, to observe the core (`type-core-held-host.ts` defines accessors on an owner to watch its reads); they
are outside the rule, which reads only type inference. A type-inference author who needs a refused form takes it to the
coordinator; there is no waiting list and no local disable.

## Decisions by a message's words

`tools/oxlint/type-core/check-message-words.mjs` keeps the compiler from deciding by its own words (#8077): a builder who
rewords a message must not change a plan, a code or a place. It refuses, in `src/` outside the messages' own folder
(`core/messages/`), the runtime and the generator, a comparison with, a search in, or a key made of a diagnostic's
`message`, a refusal's `what` or `gate`, or an owed check's `target` or `on`. It follows the text through variables,
fields, parameters and results, and back to the name that is put into such a field; its header gives the forms it admits
and what it cannot see.

Refused? Give the fact a field of its own with a closed type, and read that. A `what` typed as a list of literals is such
a field, so comparing it passes. The uses that stand today are in the check's `LISTED`, each with the step of #8077 that
removes it; an entry whose use is gone is refused. Work on the words themselves, such as cutting a full stop, belongs in
`core/messages/`.

What it cannot see, the reworded compiles hold for the messages their scripts publish: `type-core-rewording.test.ts`
compiles them with every message of the compiler reworded in six ways (`tests/helpers/type-core/rewording/`) and compares
plans, codes and places.

## Recursion

`tools/oxlint/type-core/check-recursion.mjs` refuses, under `src/type-inference/core/` and `src/compiler/javascript/`, a
function that may call itself: its native stack can grow with what it walks, which an author's source can make deep
enough to exhaust the host's stack (`TSC007`). It reads each function by its root, the outermost function around it, and
refuses a cycle among a root and the functions and classes nested in it. Its edges are calls that may happen, not
proved ones: a call the checker resolves to one of them, through parentheses and type assertions; a nested function
handed to a call as an argument, by name too, or called on the spot; a class's construction, by name or where it is
written, which runs its constructor and its instance fields' initializers; a generator's call, except one handed
straight to `compileChild`. A method's computed name runs where its class is defined. A closure or class only stored or
returned is no call.

Walk with an explicit work list instead, or name what bounds the depth on a `// DEPTH:` line on the line directly above
the function's declaration (a `const` holding an arrow, an overload's implementation). A limit id the line begins with
must be a row of `docs/RESOURCE-LIMITS.md` (`compiler.core-read-depth`); other words are review's to judge. A `// DEPTH:`
line anywhere else is refused. A marked function breaks the cycles through it, not another cycle beside it. Recursion
with no bound found on `main` is in the check's `FILED` list (#3513); an entry is refused once its
function stops recursing or has a `DEPTH:` line.

It cannot see, and review covers: recursion between two roots (two functions or methods that call each other, such as
the solver's read chain), a call through a value (a parameter, a table, `.call`, `.bind`), an interface or an override,
recursion through files outside the two folders, and implicit calls (a getter, `toString`). So a green check does not
mean no recursion: `inheritedAt` and `inheritedAtKey` call each other, a cycle it does not see (bounded today).

## Kinds of the plan in the runtime

`tools/oxlint/runtime/check-plan-kinds.mjs` refuses, in `src/runtime/`, code that a new kind of expression or instruction
passes through without a word (#9247, #9279). The `kind` of an expression of the plan, or of what a play's facts say of
an instruction (`ProgramSite`), is read there only as the subject of a `switch` that names every kind, without a
`default`. Every other read is refused, also one that decides nothing, such as a label in an error. Refused? Ask a shared
answer, such as `callTarget`, `temporaryRead` or `hasRole`, or write the whole `switch`. Where every case returns, end it
with `satisfies never`, as `methodReceiver` does, so that a new kind fails `tsc` too; where one goes on after the
`switch`, that line would not type-check, and this check alone holds it.

An instruction's kind may also be read where every other kind throws at once, as an entry does that checks that a place is
its own: `if (site?.kind !== "lock" || …) throw …`, or a `switch` whose `default` throws. Such a place hears of a new kind
only when a play reaches it. Do not turn a refused read into a test of another field (`"text" in site`) unless the place
reads that field of whatever has it: the check does not see it, and a new kind with that field passes. The check's header
says what else it cannot see.

## Evidence and exceptions

Every non-const type assertion needs an `EVIDENCE:` comment attached to that assertion or its immediate statement.
State the actual invariant, validation stage, external contract, or intentionally invalid fixture. A comment above a
function or block does not justify assertions inside it. A comment immediately before an object property applies to
assertions in that property's value. For example:

```ts
// EVIDENCE: validation: the preceding descriptor checks captured every required envelope field.
```

Use a rule-specific line exception when a selected rule would reject a necessary construct:

```ts
// oxlint-disable-next-line anti-slop/no-reflect-get -- EVIDENCE: fixture: forward unchanged proxy keys while varying items.
```

Only `oxlint-disable-next-line` and `oxlint-disable-line` with explicit rule names and an `EVIDENCE:` explanation are
allowed. Multiple named rules may apply to the same operation. File/block/all-rule disables and alternative inline
configuration are prohibited. A separate comment check enforces this syntax; Oxlint rejects unused disables.
A `@ts-expect-error` needs a description of at least 10 characters after it, as in
`// @ts-expect-error -- a string is no number.`; `@ts-ignore` and `@ts-nocheck` are refused (`typescript/ban-ts-comment`).
An evidence comment alone does not disable other rules. Search for `EVIDENCE:` to find intentional exceptions.

Legitimate cases include external capture/validation, branded constructors, compiler invariants not represented by
TypeScript, and malformed-data or proxy fixtures. File location alone is not evidence. Keep fixture setup and outcome
assertions typed where possible; do not centralize exceptions in universal unchecked cast or mutation helpers.
Comments must describe real evidence, not merely repeat that an assertion is safe. Their truth remains a review
responsibility: the checker validates attachment and syntax, not the underlying invariant.

## Maintenance

Oxlint and its plugin API package are development-only dependencies pinned together in `package.json` and the lockfile.
They execute native/JavaScript code during local checks and CI. Vendored source retains upstream attribution and the
selected revision in `tools/oxlint/anti-slop/`; upgrades require reviewing changes and rerunning local rule fixtures.
The local adaptations allow precise contracts and honest `unknown` dictionaries and restrict assertion-comment scope.
Do not enable new upstream defaults as an incidental upgrade.

`oxlint-tsgolint`, which gives oxlint its type-aware rules, is a development dependency pinned exactly. Oxlint declares
it as an optional peer and speaks its protocol, so the two are upgraded together. It is a native Go binary per
platform, installed through optional dependencies and published by oxlint's maintainers with npm provenance, and it is
built on typescript-go 7.0, the compiler line of the repository's `@typescript/native`. It reads the source in local
checks and CI; nothing of it reaches the Playroom bundle. The alternative, typescript-eslint's typed rules, type-checks
through TypeScript's JavaScript API at another version and was not measured. `node_modules/typescript` is TypeScript
6.0.3, the ESLint parser's and `vue-tsc`'s peer, which `package.json` declares; the repository's `tsc` is
`@typescript/native` 7.0.2 (`node_modules/.bin/tsc`, `pnpm run typecheck`).

This type-evidence route avoids a schema library, another test runner, and a second type-checking engine. Node runs
the rule fixtures directly; the existing compiler type-checks their source. The separate exception checker reuses the
existing `ts-morph` parser dependency. The costs are maintaining the selected plugin source and reviewing justified
exceptions; the plugin's lexical analysis does not prove cross-file type safety or replace runtime boundary tests.

## Playroom design lint

`pnpm run lint:design` checks the Playroom's Vue/TypeScript under `player/vue/src/`, including shared `components/ui`
source (including CVA variants) and `PlayerActionButton.vue`. `eslint.design.config.mjs` owns the executable scope and
contracts. The command and `pnpm run test:lint:design` are required by `pnpm run check`, including CI.
Selected rules are errors; warnings fail the command. This scope does not cover the framework-independent `player/*.ts`
modules; the lint configuration remains the executable scope owner.

Use semantic theme utilities and complete class names. Shared components own their appearance;
choose their variants instead of adding padding, color, shape or typography overrides at call sites.
Composition can control placement and containment. Check ownership before adding a variant or
exception: an existing override is not evidence of a sound boundary. The embedded Textarea variant
removes field chrome because Composer owns the enclosing surface and focus treatment;
`TranscriptMessage.vue` owns a bubble's reading size. Playroom-owned material, authored appearance and specialized
chrome stay in their local components. File/component-specific contracts allow their named CSS hooks,
not arbitrary overrides throughout the application. Inline ESLint configuration is disabled; necessary
exceptions belong in the configuration with a concrete rationale and regression coverage.

The arbitrary-value rule rejects bracket values outside the configured mechanics and theme-derived
component formulas. It does **not** impose a finite spacing scale: Tailwind values such as `p-3.25`
remain valid. Do not replace a rejected value mechanically to make lint pass; assess the design intent.
The local fragmented-class rule catches direct interpolation/concatenation in Vue class bindings and
`cn`, `clsx` and `cva` calls, including native elements. Use complete literal alternatives. Unlike upstream
`require-static-classes`, it permits safe helpers; it does not resolve arbitrary helper bodies, aliased
class builders or data flow. Review those paths when changing them.

Disabled controls take the theme's `text-disabled`, `surface-disabled` and `border-disabled` roles from one unlayered
rule in `player/vue/src/style.css`, which overrides Tailwind's layered utilities. An opacity class on the element's own
disabled state therefore never shows, or with `!important` overrides the theme's disabled treatment.
`design/no-disabled-opacity` refuses both:

- **Routes.** It reads class text from four routes only: a static `class`, a `:class` expression, a direct
  `v-bind="{ … }"` object's statically named `class` property, and the arguments of `cn`, `clsx` and `cva`. Class text
  built elsewhere (helpers, spreads, data flow) is not read; the fragmented-class rule shares these routes.
- **Recognition.** Every class that names `opacity` must parse under a closed class grammar (`plugin.mjs`); one it cannot
  read, with quotes, a backslash or unbalanced brackets, is refused by name.
- **Admission.** The variants before an opacity utility are admitted only in a closed set of forms that cannot select
  the element's own disabled state (`ADMITTED_VARIANTS`): breakpoints, media and direction, element states,
  pseudo-elements (only as the last variant, as some compositions after one are nested), `aria-*`, data attributes other than
  `data-disabled`, and `group-*`/`peer-*`, which read another element.
- **Refusals.** `disabled`, `data-disabled`, `data-[disabled…]` and arbitrary selectors naming `:disabled`, `[disabled]`
  or `[data-disabled]` are refused as overridden; any other variant, such as another arbitrary selector or `not-*`, by
  name until a row admits it.

`aria-disabled` stays admitted: the shared rule does not cover it, and it marks controls that dim while busy yet keep
focus.

The rule's tests check it against Tailwind's own output (`tools/design-lint/oracle.mjs`).

- **The oracle.** Tailwind compiles each tested class with the Playroom's `style.css`. `postcss` finds the selector of
  each `opacity` declaration, and `postcss-selector-parser` reads its subject compounds, expanding `:is()` and
  `:where()`.
- **Its verdicts.** A class is refused when a subject holds `:disabled`, `[disabled]` or `[data-disabled…]`, or when
  its selector holds anything outside the oracle's inventory of known subject atoms: a nested rule, `:not`, or a
  functional pseudo-class with another argument than the admitted variants emit. Every admitted tested class must
  compile cleanly.
- **What the tests cover.** A generated family of spellings × variant order × utility spellings, a matrix of 88
  admitted representatives in both orders, and each route. A run checks a seeded sample of 500 matrix rows (default
  seed 2102), as the property campaign samples its cases; `DESIGN_LINT_MATRIX_SEED=<n>` picks another sample and
  `DESIGN_LINT_MATRIX=full node --test tools/design-lint/test.mjs` checks all 7,744. A failure names its seed.

Named residuals:

- a class the grammar reads but Tailwind reads differently, with the oracle rows as its check (an admitted class for
  which Tailwind emits no CSS sets no opacity);
- parameterised admitted forms beyond the tested rows;
- a utility that sets opacity without naming it.

The oracle uses Tailwind's `__unstable__loadDesignSystem`, as `@shadcn/lint` does, so a Tailwind upgrade that changes
that API fails the oracle tests loudly. Then update `loadTailwind` in `oracle.mjs` to the new API, or pin Tailwind until
it can be. Keep the rule's tests running against Tailwind's output, never without the oracle.

These checks do not inspect CSS declarations, compute contrast, validate author colors, or prove visual
consistency. Scoped/global CSS, runtime style objects and externally supplied classes still need review
and relevant browser checks. `no-inline-styles` stays off because authored styles, virtualizer offsets
and measured geometry are legitimate; forcing them through CSS variables solely for lint adds indirection.
Do not move a violation into CSS or an opaque helper to evade a diagnostic. Preserve author-selected
foreground/background pairs under the Playroom color contract. A CSS linter is not added here: meaningful
palette validation would also need to distinguish theme definitions, technical masks/lighting, debug
overlays and author data, beyond this utility/component check.

ESLint, `@shadcn/lint` and the Vue/TypeScript parsers are pinned development dependencies. Oxlint remains
the JavaScript/type-evidence check; its plugin route cannot inspect Vue templates. These packages parse
local source and load theme configuration during checks, execute code in local/CI environments, and add
no browser runtime. The alternative was manual review alone or a larger custom Vue analyzer. Keep the
local rule limited to the demonstrated upstream gap; review parser/plugin compatibility and dependency
advisories on upgrades and run the configured positive/negative fixtures. Upstream currently prints
informational notices for exact scoped CSS hook contracts; these are not ESLint diagnostics and do not
weaken the rules. Do not broaden them to wildcards to hide those notices.
