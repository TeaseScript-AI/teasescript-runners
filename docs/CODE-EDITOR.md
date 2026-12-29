# Code editor

The future browser editor owns source authoring: syntax highlighting, diagnostics, navigation, autocomplete, formatting,
and integration with compiler/runtime tooling. Runtime inspection and diagnostic execution belong to
[`DEBUGGER.md`](DEBUGGER.md); the editor may embed those controls without owning debugger semantics. When the creator
pauses typing, the editor checks the whole script; [ADR 0033](decisions/0033-one-place-knows-what-a-value-may-be.md)
decision 8 says what that asks of the type checker.

There is no editor UI at present. Once an editor exists, its settings include the type analysis's work limit
(`typeAnalysisWorkLimit`, [`RESOURCE-LIMITS.md`](RESOURCE-LIMITS.md)), which the creator may raise. The Monaco
proof-of-concept page under `editor/`, which the playground server served on `/editor/`, was removed on the owner's
decision of 2026-10-25; the last `main` commit that contains it is `138f7108f`. Its `editor/monaco.ts` (`registerTeaseScriptLanguage` and `watchProject`, about 168 lines) is the Monaco
language registration that a future Monaco-based editor can restore from that commit; it went with the page because it
needs the `monaco-editor` package. The editor-neutral tooling and the Monaco adapters remain for the future editor, the
Writer's Den ([Terminology](PRODUCT.md#terminology)).

`src/language-tooling.ts`, with `src/language-tooling/`, public through `src/index.ts`, provides diagnostics,
completions, hover, signature help, formatting, and token classes for a document, and a project overview that compiles
all files as one project, with the package's images, and gives each file its header
([V30 §41](specifications/accepted-syntaxes-v30.md#41-headers-and-tags)) and diagnostics. The adapters under
`src/editor/` map these to Monaco's shapes, register them as Monaco providers, and watch editor models for the project
overview; they do not import Monaco, whose values the caller passes in, and are not a second correctness grammar. Token
colours come from the compiler's classes (`classifyTokens`) as semantic tokens. The Playroom's palette
(`player/theme/palette.ts`) holds the code colours as contrast-checked roles, `syntax-keyword`, `syntax-name`,
`syntax-string`, `syntax-number`, `syntax-comment`, and `syntax-operator`, which the
[random draw picker](DEBUGGER.md#random-draws) applies to the same classes; the future editor should adopt these roles
(owner direction, #512) instead of keeping colours of its own. Hover and signature help of a conversion, numeric, angle,
random, clock, or list function call, such as `toNumber(...)`, `round(...)`, `sin(...)`, `chance(...)`, `getDate()`, or
`sum(...)`, of a method that only text has, such as `name.trim()`, of a method of date and time values, such as
`started.toISO()`, of one that only lists and sets have, such as `items.shuffle()`, and of one that only timers and
media have, such as `music.pause()`, come from its contract in `src/conversions.ts`, `src/numeric-functions.ts`,
`src/random-functions.ts`, `src/temporal-builtins.ts`, `src/list-function-rules.ts`, `src/text-operations.ts`,
`src/list-methods.ts`, or `src/handle-members.ts`, and those of a command cover its arguments as the parser reads them
and name the options of the parser's tables in `src/parser/`, which the parser and the name pass check.

The standalone playground is a local technical workspace, not the production editor. It uses an accessible native
textarea for ordinary `.tease` source, compiles it, and shows its diagnostics and instruction plan; it does not run a
source. With a development package folder (see the repository `README.md`), it compiles with that folder's tagged
images. With a root of packages, `?package=<id>` opens one package as a project at its `main.tease`: a file selector
switches the file shown, and a diagnostic names its file and opens it. It deliberately has no Monaco integration,
package authoring, library-aware completion, or cross-origin production-Playroom shell.

The technical workspace/controller implementation lives at `playground/workspace/controller.ts`; browser and server
entrypoints use that controller directly.

The Playroom implementation lives under `player/vue/src/`. Its framework-independent `player/runtime/runtime-adapter.ts`
translates canonical runtime state/events into presentation and typed input into runtime operations. See
[`player/README.md`](../player/README.md) for local inspection; that route does not define the future cross-origin
production Playroom/host protocol.

The browser stores authoring text under the versioned `teasescript-playground-draft-v1` localStorage key; edits of an
open package stay in the page and are not drafts. Storage failures are bounded technical messages; explicit example reload discards the
draft and never overwrites repository examples. A local `.tease` file may be imported or exported without repository or
server writes.

Every edit increments a source revision and invalidates the plan, snapshot, transcript, events, counters, and checkpoint
controls. Run, Step, checkpoint save/restore, and reset require a successfully compiled runtime at the current revision.
Reset recompiles the current source; restore accepts only a validated self-contained checkpoint whose plan matches the
current runtime. Source text is not checkpoint identity.

A production editor should build on the versioned parser/runtime interfaces after the host/Playroom boundary is specified.
The temporary TypeScript-export metadata POC has been removed; editor transport, `.tease` linkage, metadata format and
validation, automatic export discovery, and library-aware completion remain future consumer-driven work.

## Accepted library-aware tooling boundary

Under accepted ADR 0017, Standard Library and package-library functions use
ordinary TeaseScript call syntax when linkage is implemented. Future editor
support must not require parser extensions from libraries.

A future metadata pipeline should support at least:

- completion items for exported functions and types;
- parameter names, defaults, types, and signature help;
- hover documentation and deprecation notices;
- navigation to generated declarations or library source when permitted;
- compatible library/package version information;
- type-aware diagnostics and import suggestions;
- formatter support through the normal function-call grammar.

Special command, block, keyword, and token syntax remains parser-owned. A library export does not register new grammar or a formatter rewrite. The exact metadata format, caching, trust boundary, incremental updates, and Monaco integration remain open.

## Accepted first Standard Library POC tooling

ADR 0018 accepts parser-owned compact forms for `showButton`, `askText`,
`askNumber`, `askChoice`, and `say` pacing. Grammar-aware support for those
official forms is parser/compiler-owned.

The first implementation should provide:

- completion and hover documentation for the automatically available Standard Library names;
- signature guidance for optional `as speaker`, input hints, choice options with and without written values and list options, identifier and numeric values, `skippable`, `unskippable`, exact seconds, `0 s`, and `instant`;
- diagnostics for attempts to shadow selected Standard Library names;
- diagnostics for mixed value types where no union type is declared
  ([V30 §19](specifications/accepted-syntaxes-v30.md#19-choices)) and choices without buttons;
- diagnostics for negative, non-finite, unsupported-magnitude, or overflowing explicit pacing values;
- documentation that a basic ask's text is the question, which the requesting speaker says in the chat before the
  field opens, and that `hint:` is help shown in the field only
  ([questions and hints](decisions/0018-first-standard-library-poc-contract.md#ask-questions-and-hints));
- documentation of exact text/number normalization, simple return types, and mandatory interactions with no player cancellation result (timer expiry blocks may still discard an interrupted interaction; see [`runtime/TIME-AND-MEDIA.md`](runtime/TIME-AND-MEDIA.md#timers-and-scene-time));
- formatting that preserves the accepted compact order, keeps compact `askChoice` options in one statement, and works whenever the parser reports no errors, regardless of errors from later checks;
- source-span preservation from compact syntax through fully lowered plan instructions;
- debugger/simulator inspection of pending interaction kind, requesting speaker, normalized completion, pacing deadline, action location, and skip policy;
- diagnostics for concrete versioned technical limits selected by the implementation;
- canonical parser/semantic/compiler errors and current technical-limit diagnostics; usability-warning thresholds remain deferred until representative authoring and Playroom evidence exists.

The editor may preview the Playroom application's dynamic choice presentation, but button rows versus dropdown are not canonical runtime state. Buttons may use one or two rows; exact layout measurements and breakpoints remain Playroom UI work.

Editor metadata must not imply that the first POC supports imports, package manifests, Standard Library replacement, or checkpoint migration.

Completion follows accepted TeaseScript syntax, not the completeness of the current implementation slice. Accepted syntax may therefore appear before its implementation slice is complete; implementation status must not be encoded as a negative completion requirement. Completion, hover, and help text must not claim that an unimplemented capability already executes. The advanced detailed-result option, typing-indicator options, accessibility override field, and LLM interpretation options are not yet accepted syntax; concrete limit values and exact choice-layout thresholds remain deferred.
