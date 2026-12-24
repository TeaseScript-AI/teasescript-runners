# Current phase status

## Current phase and gate

The current implementation phase combines the deterministic TypeScript language/runtime POC with the
production-direction Vue Playroom foundation and local browser development surfaces. This file records verified
capability state at a high level; it is not the canonical source for source identity, live CI state, detailed
contracts, or historical execution evidence.

Owner-selected release-stage outcomes, including work that remains open for POC / Foundation or Alpha, are tracked
in [`docs/planning/RELEASE-ROADMAP.md`](docs/planning/RELEASE-ROADMAP.md). Roadmap placement does not schedule work or
accept syntax, architecture, or implementation details.

Normal play has switched to generated code and the interpreter is removed (#1695); the type core is the compiler's one
checker and the legacy checker is removed (#5692)
([The V2 route and the cutover](CURRENT-DESIGN.md#the-v2-route-and-the-cutover)); per route:

- **Today's route:** production compilation uses the type core; a script it does not cover yet gets `TSC014` and no
  plan, so the capability groups below hold for the scripts it plans.
- **V2 runtime side:** generated code runs on the entries and the frame chain, and its tests state or freeze what each
  play gives, live and across saves; `src/runtime/chain/README.md`'s first paragraph says what the chain runs today, and the generator's
  README what the generator admits. On the development package route, the Playroom plays the build the development
  server makes of a package's files (#1695), with Debug as an inspection room (#3027,
  [Playroom Debug](docs/DEBUGGER.md#playroom-debug)).
- **V2 compile side:** the type core is the compiler's checker; the JavaScript generator admits a closed set of
  instructions that grows by pull request (its README lists it) and refuses the rest by name, and normal play runs on
  what it builds.

## Implemented capability groups

- **Source pipeline:** lexer, parser, immutable AST, source spans, diagnostics, semantic validation, type checking,
  and compilation for the implemented TeaseScript subset.
- **Language foundation:** values including elapsed durations and date, time, datetime, and `absoluteDateTime` values,
  variables, assignments including `+=`/`-=`, speakers, output, collections, expressions, interpolated single-line and block
  strings, constrained authored `say` message markup, protected `escapeMarkup` literal insertion, control flow,
  deterministic random, weighted choice, and distributions, rounding, numeric, exponential, logarithm, angle,
  `min`/`max`, statistics, and trend built-ins, text operations and list `join`, `take`, `takeLast`, `indexOf`,
  `lastIndexOf`, `count`, and `get` with `default:`, `+` on two texts or two lists, the
  `toString`/`toNumber`/`toInteger`/`toBoolean` conversions, `toJson`/`fromJson`/`toBase64`/`fromBase64` for data
  that other programs exchange, with stored files as data URLs, `fileFromBase64`/`fileToBase64` for stored files of any
  type, `hashText`/`hashFile` SHA-256 hashes, `encryptText`/`encryptFile`/`decryptText`/`decryptFile` locks with a
  password, age or OpenSSH public keys, and a drand time lock, `askPassword` with its hash or, in a lock call, the
  password itself, RE2 regex literals, `toRegex`, the regex searches `matches`, `contains`, `find`, `capture`,
  `indexOf`, `findAll`, `count`, and `lastIndexOf`, and `split` and `replace` with a regex, within a work limit, list
  `addAll`, `sort`/`shuffle`/`reverse` and set
  operations, top-level user-defined functions, labels and `goto`, and explicit endings with a required `exit`
  (ADR 0022). Projects of several `.tease` files compile into one plan, with globals, global functions, and speakers
  shared by all files, `goto` and `call` that start another file at its top, `end` that returns to the calling file,
  glob targets, and computed targets from `script(...)` references.
- **Deterministic runtime:** versioned JSON-safe instruction plans, generated code whose state is explicit JSON-safe
  data at every stop, one save format that names its code, deterministic RNG state, typed sequenced events, defensive
  restore validation, and
  [engine-owned runtime sessions](docs/runtime/EXECUTION.md#runtime-sessions) that validate only new host input between
  saves, and [controlled randomness](docs/runtime/DEBUGGING.md#controlled-randomness),
  with which a host chooses random outcomes or pauses at draws.
- **Script storage:** `save`/`load`/`delete`, required lazy defaults, typed loads that ignore stored values of another
  type, and a validated checkpointed session view, stored with the player's place in one write, under
  [Runtime](docs/runtime/VALUES-AND-STORAGE.md#script-storage). The Playroom keeps it in the browser's database with
  its session, with a Clear this Tease's saved data control; a hosted Playroom keeps it in its parent page's database, plays a
  Tease in one tab at a time, and shows its Clear, export and import on that page
  ([`DATA-AND-API.md`](docs/DATA-AND-API.md#the-parents-port)).
- **Pending actions, timers, and chat pacing:** blocking `wait`/`timer` and asynchronous timers with presentation metadata,
  labels, opaque handles, lifecycle control, repetition, queued expiry interrupts, and scene-time checkpoint/restore;
  permanent buttons (`showPermanentButton`, `button.remove()`) whose clicks run their blocks like expiry interrupts;
  timer, media, and button blocks that share the function and block variables of the code that creates them (ADR 0024);
  protected compact interactions on one typed foreground family, which also holds `showPopup`'s dialog outside the
  chat, `exportText`'s dialog in which the player copies or downloads a text, and `openUrl`, which the Playroom settles
  once a new tab shows the address; and ADR 0018 resumable `say` pacing, where a paced
  `say` lasts its reading time before anything after it runs, with typed skip settlement. A `say` used as a value gives a `messageHandle`
  whose `text` changes the message in place and whose `remove()` takes it out of the conversation
  ([Runtime](docs/runtime/INTERACTIONS.md#message-handles)), which the Playroom shows and announces politely.
- **Stage image and media:** `showImage`/`hideImage` Stage state, tag queries over the compiled package image catalog
  and photos taken with tags (`showImage tagged`, `findImages`, `takePhoto(tags:)`), and selection of files by
  their header tags (`goto tagged`, `call tagged`, `findScripts`), and blocking or asynchronous `playAudio`/`playVideo`
  with playback ranges, repetition, volume, handles, seeks, timeline cues, `stopAudio`, Playroom load/progress
  observations, and checkpoint restore at the language, compiler, and runtime level. The Playroom shows the Stage image
  and plays audio after explicit Start; browser video playback remains deferred.
- **Camera capture:** `takePhoto()` as a typed capture action with trusted reference admission and non-fatal
  unavailability under [Runtime](docs/runtime/TIME-AND-MEDIA.md#camera-capture). The Playroom
  captures silently from the session camera ([`SECURITY.md`](docs/SECURITY.md#accepted-pending-action-boundary)); a photo saved through script storage is stored in
  the browser and
  shown again in a later run. Scripts show the camera's live view in a floating window or over the Stage with `showCamera [stage]` and hide it with `hideCamera`.
  `askImage(...)` is a mandatory image interaction under [Runtime](docs/runtime/INTERACTIONS.md#image-input); the
  Playroom answers it in two steps under the question: a photo taken in a viewfinder the player opens, or an image file
  chosen or dropped
  onto the composer, becomes a preview on the Stage, and "Use image" answers with it, stored like a photo. Recording APIs and the advanced package media API remain
  deferred.
- **Playroom:** the POC Playroom is the Vue implementation under `player/vue/src/` (#418), served on `/player/`. Its engine
  runs in a module Worker (#1144). It uses
  Vue/Vite, Tailwind CSS 4 and repository-owned shadcn-vue/Reka primitives; the conversation owns its window on the
  browser's native scroller. A framework-independent adapter connects it to the implemented transcript,
  foreground-interaction, pacing,
  time-observation, runtime timer, checkpoint, and restore slice, including typed message markup with controlled links;
  authored runtime timers render in its timer rail on a session-owned scene clock (#444), and permanent buttons below
  them, inactive while their block runs (#610).
  It also has the tools framework and browser-local Playroom Settings, and Debug as an inspection room over generated
  code (#3027), whose offered tools [Playroom Debug](docs/DEBUGGER.md#playroom-debug) lists; the debug export's
  recording and reader are removed, and an old export file is read with the tag `v1-engine-reference-at-switch`
  (`docs/DEBUGGER.md#debug-export`). It shows the runtime Stage image and plays authored
  audio through `player/media/media-device.ts` after the explicit Start activation (#446). The default build plays,
  with `?package=<id>`, a package of the playground's development package root as one project by its generated build,
  listing its diagnostics when it does not compile (#570) and refusing one the generator does not build, and shows on an address naming no package that it cannot be opened; the development server or
  `?dev` loads the development preview with Visual Lab and Layout Debug instead.
- **Development and verification:** a standalone browser playground that compiles a source and shows its diagnostics
  and plan;
  source-to-runtime conformance coverage; focused runtime/checkpoint/state-validation tests; reproducible desktop and
  narrow-screen browser smoke coverage that plays the `conversation` test package by generated code, development-preview browser checks, and a bounded
  deterministic property campaign.

These summaries are orientation only. The current topic documents below are canonical for the detailed implementation
contracts and boundaries.

## Current major exclusions and blockers

- complete V30 coverage, complete static typing, measurement units, generalized duration ranges, and locale-aware
  duration presentation;
- production cross-origin Playroom/host integration, richer editor support, and final browser acceptance coverage;
- pending-action capabilities beyond the implemented timer, permanent button, interaction, pacing, and media
  families; browser video playback, the layered scene, camera capture beyond `takePhoto()`, and custom views;
- production browser security integration, and of the cross-origin Playroom-host protocol all but the parent's port
  for a Tease's kept session, saved values and photos ([`DATA-AND-API.md`](docs/DATA-AND-API.md#the-parents-port));
- TypeScript library linkage, final Standard Library/package identity and compatibility, richer module selection, and
  community dependency resolution;
- Laravel/PostgreSQL persistence, accounts, catalog, publishing, moderation, scheduling, continuous personalities,
  and LLM/vision integration.

Current unresolved choices are recorded in [`docs/OPEN-DECISIONS.md`](docs/OPEN-DECISIONS.md). Concrete
implementation work is tracked in GitHub issues rather than in this status file.

## Verification entrypoint

Use the runtime version declared by [`.nvmrc`](.nvmrc) and the dependency graph declared by
[`package.json`](package.json) and [`pnpm-lock.yaml`](pnpm-lock.yaml):

```shell
pnpm install --frozen-lockfile
pnpm run check
git diff --check
```

Inspect the complete diff and any affected security or playground route matrix. Resolve live pull-request and CI
state from GitHub.

## Current topic sources

- Product scope and current implementation focus: [`docs/PRODUCT.md`](docs/PRODUCT.md)
- Architecture and component boundaries: [`CURRENT-DESIGN.md`](CURRENT-DESIGN.md) and
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- Accepted syntax baseline:
  [`docs/specifications/accepted-syntaxes-v30.md`](docs/specifications/accepted-syntaxes-v30.md); the status of each
  construct: the [syntax reference](docs/TEASESCRIPT-REFERENCE.md); language design intent and boundaries:
  [`docs/TEASESCRIPT.md`](docs/TEASESCRIPT.md)
- Runtime, actions, checkpoints, and current internal formats: [`docs/runtime/`](docs/runtime/README.md)
- Engine primitives and libraries: [`docs/LIBRARIES.md`](docs/LIBRARIES.md)
- Browser editor and current playground authoring surface: [`docs/CODE-EDITOR.md`](docs/CODE-EDITOR.md)
- Debugger, simulator, and diagnostic execution: [`docs/DEBUGGER.md`](docs/DEBUGGER.md)
- Testing strategy and configured verification: [`docs/TESTING.md`](docs/TESTING.md)
- Security and trust boundaries: [`docs/SECURITY.md`](docs/SECURITY.md)
