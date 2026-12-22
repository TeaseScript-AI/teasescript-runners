# Playroom implementation

The Playroom implementation is under `vue/src/`. The canonical observable UI contract is
[`docs/ui/PLAYROOM-UI.md`](../docs/ui/PLAYROOM-UI.md). Do not infer new product requirements from HTML structure, CSS
selectors, TypeScript helpers, demo data, or other implementation details here.

General cross-surface UI engineering/design guidance lives in
[`docs/ui/DESIGN-AND-REVIEW-UI.md`](../docs/ui/DESIGN-AND-REVIEW-UI.md); narrow tasks use its focused reading
route. Accepted runtime, interaction, security, and custom-view semantics remain in their controlling specifications and
ADRs.

For local inspection, run `pnpm run dev:player --host 0.0.0.0` and open `/player/`; the development server loads the
development preview. The default build, served on `/player/` by `pnpm run playground`, plays with `?package=<id>` a package of a development
package root (see the repository `README.md`); an address that names no package shows that it cannot be opened.
It loads preview fixtures only when `?dev` is selected, and `?dev&package=<id>` plays the package in the development
preview. Both play it by the JavaScript the
generator makes of its files, which the server builds on request; without a written build, a package the generator does
not admit yet cannot be opened there, and the server's answer and log name the first form it refuses. A generated build
written into the package is served instead, without generation, and plays only when its plan is the one the server
publishes; it plays the module written there, which nothing on this route checks against the package's files.
[`docs/SECURITY.md`](../docs/SECURITY.md) states on which of these routes the Playroom has the camera capability and
when it requests the session camera.
This is a local inspection route, not the production cross-origin Playroom/host protocol.

## Implementation seams

- `runtime/runtime-adapter.ts` contains framework-independent runtime-to-Playroom translation and the Playroom's action
  helpers, including reporting a persisted script-storage write.
- `engine-bridge/` is the bridge to the engine's host (the engine's move into its Worker): its protocol, host, client and ops,
  which run the adapter's sessions where the host is. The main realm holds a `PlayerSession` (`runtime/runtime-view.ts`), the
  published state with its transcript, which `persistence/session-store.ts` builds from each reply; `runtime/player-bridge.ts` sends the
  requests; it serves one live Playroom at a time (`claim`), and a later Playroom may reuse it. The host runs in the
  engine's module Worker (`engine-bridge/engine.worker.ts`, started by `engine-bridge/browser-client.ts`): `vue/src/main.ts`
  opens the first Worker and supplies the hosted Playroom's replacement factory; the tests' in-process backend
  (`tests/helpers/bridge/in-process.ts`) is no product path; `engine-bridge/inventory.ts` lists what the main realm may load.
  The player's input reaches the host from one section of the shown session (`vue/src/session/runtime-input.ts`): it
  checks that the session still owns the UI and that the action the player acted on is still presented, then posts the
  control's op with the clock's time sample, which the host observes before it checks the action ID. Input's ops read no
  basis; an answer to another action is refused by its action ID.
  A permanent button's click, for example: `pressPermanentButton` (`vue/src/session/usePlayerSession.ts`) drops a
  repeated click and one of a session no longer shown, and sends the op `pressPermanentButton`
  (`engine-bridge/ops/input.ts`). `ANSWERS` (`runtime/answers.ts`) says which ops and replies are the player's answers,
  here only `pressed`. The shown run's answer ledger, `createAnswerLedger`
  (`vue/src/session/persistence/answerLedger.ts`, held by the keep, `useKeptSession`), is the one writer of its counts:
  its `track` counts the answer from its send to its reply, and an admitted one renews the save; a restart after a loss
  reads them to tell whether the last thing the player did was lost.
- `presentation/notices.ts` contains the Playroom notice channel and its fixed wording per condition; see
  [`playroom-ui/START-RESUME-AND-END-A-SESSION.md`](../docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#playroom-notices).
- `persistence/script-storage.ts` contains the asynchronous script-storage provider boundary and its browser-local
  implementation; see [`DATA-AND-API.md`](../docs/DATA-AND-API.md#script-storage-in-the-browser).
- `vue/src/` contains the Playroom composition, components, shared layout/theme CSS, package host, and development preview;
  its [component map](vue/src/README.md) records responsibility boundaries.
- `presentation/model.ts` and `presentation/presentation.ts` contain shared presentation shapes and timer formatting helpers.
- `theme/` owns theme generation and authored action-button material.
- `media/capture-device.ts`, `media/rgba-image.ts`, and `media/browser-capture.ts` contain the framework-independent camera/microphone
  capture foundation: Playroom-owned stream lifecycle, bounded failures, recording, still frames, pixel copies, and
  microphone sampling. `media/session-camera.ts` holds the session camera and answers `takePhoto()`;
  `media/captured-media.ts`, `media/indexeddb-media-repository.ts`, and `media/captured-media-persistence.ts` keep captured photos and
  images chosen for `askImage(...)` as session media and durable while saved script storage references them;
  `media/image-file.ts` checks a chosen file before it is stored. These shapes are implementation details rather
  than an accepted author-facing API.
- `persistence/transfer-encoding.ts` holds the base64url and gzip encoding of the files players move by hand:
  saved-data transfers (`persistence/storage-transfer.ts`), session transfers (`persistence/session-transfer.ts`),
  and debug exports (written by `debug/debug-export-file.ts`; see [`DEBUGGER.md`](../docs/DEBUGGER.md#debug-export)).
  `debug/debug-export-assembly.ts` builds an export from the player's choices. `debug/debug-history.ts` is the page's view of Debug's rewind history (see
  [`DEBUGGER.md`](../docs/DEBUGGER.md#rewind)), and
  `debug/debug-history-indexeddb.ts` deletes the history databases earlier pages left in the browser;
  `persistence/kept-sessions.ts` keeps sessions for a reload, also the debug room's (see
  [`playroom-ui/START-RESUME-AND-END-A-SESSION.md`](../docs/ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)); its held build restores
  one (`runtime/generated-runner.ts`).

Browser-native CSS remains responsible for layout and responsive composition. Vue 3 owns rendering and local
presentation state in the Playroom; Tailwind CSS 4 is integrated through Vite as a foundation layer,
repository-owned shadcn-vue source/config provides local component seams, Reka is the selected accessible
primitive/positioning/focus layer when interactive components need it, and the conversation owns its window and scroll
anchoring on the browser's native scroller. The engine and shared presentation contracts remain framework-independent
as required by ADR 0020.

`vue/src/style.css` owns shared Playroom geometry and semantic token mapping; `theme/` generates the currently
applied light/dark roles. Components consume semantic roles. Speaker, authored control, media, and technical mask
colours retain separate ownership. The maintained presentation contract and intended theme boundaries live in
[`docs/ui/PLAYROOM-UI.md`](../docs/ui/PLAYROOM-UI.md); provisional generator values do not settle final palette policy.

## Experimental dynamic theme evaluation

The Playroom currently renders generated light/dark theme roles. In the development preview, Visual Lab → Theme Lab
edits the live theme intent. See the [component map](vue/src/README.md).

`theme/palette.ts` resolves Material-based light/dark roles; `theme/material.ts` isolates MCU's tonal palettes;
`theme/color.ts` isolates Color.js conversion, gamut mapping and contrast. `vue/src/shell/usePlayerTheme.ts` applies the generated
roles to the document root, including body-portaled controls, and restores previous inline values on unmount.
Theme Lab edits session-local intent: accent, surface hue/tint, maximum chroma and monochrome. Contrast is shared
with Playroom Settings and kept browser-locally like the other Playroom Settings. Zero tint is achromatic; accent remains
independent. High contrast increases tone separation rather than saturation.
Colour-pair presets change surface/accent inputs without changing mode or contrast; they do not register themes.
While the Stage shows a photo, its colours replace the intent's surfaces and, under the photo accent A/B test's A, its
accent; Theme Lab's diagnostics show the intent's own theme.

Photo colours ([Stage and media presentation](../docs/ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)):
`theme/node-vibrant/swatches.ts` measures a photo's six swatches as node-vibrant 4.0.4 does, without the library; it is
derived from node-vibrant, whose MIT notice is kept in `theme/node-vibrant/LICENSE`. `theme/photo-theme.ts` maps the
swatches, of the family the photo colour family A/B test chooses, to surfaces and an accent seed for the generator,
and `vue/src/stage/stagePhotos.ts` measures the Stage image.

Surface roles drive canvas ambience, containers and neutral interaction states; accent drives primary actions,
focus and progress. Nested surfaces use less tint. Translucent media controls and Timer materials account for
background media independently of light/dark mode; theme generation does not control their geometry or recolour
content. Exact provisional tones and effects live in the implementation. Diagnostics measure opaque colour pairs;
they do not certify translucent overlays or perceptual state distinction.

The generator consumes resolved platform intent. User/package precedence, authored-theme registration and
missing-variant fallback are not yet implemented; see the
[theme boundary](../docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md#theme-and-customization-boundary). It does not convert authored
custom themes or scene/speaker colours. The generated system and its default light/dark intents are adopted
([default themes](../docs/ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md#default-themes)); preference persistence beyond Playroom Settings
and palette/contrast policy remain Owner decisions.

MCU (Apache-2.0) and Color.js (MIT) replace local colour-science implementations while leaving product role choices
explicit. Versions are pinned in the package manifest/lockfile. They add browser bundle size and dependency-update
review, without a network service or new data access. MCU 0.4.0's extensionless internal ESM imports require the Vite
bundler here: direct Node ESM execution of the adapter fails. No package patch or custom loader is installed.

## Component dependencies

The Playroom components follow the shadcn-vue structure and use four further pinned browser packages. `@lucide/vue`
supplies the shared SVG icons; the alternative is locally maintained SVGs. `@vueuse/core` supplies lifecycle-aware
events, observers, media queries, storage and textarea autosizing; the alternative is local browser-API composables.
`class-variance-authority` expresses the shared component variants that the design lint checks; the alternative is
computed class maps. `tw-animate-css` supplies the overlay enter/exit animation utilities used by the shadcn-vue
components; the alternative is maintained CSS keyframes. They add browser code/CSS and dependency-update review, without
a network service, data access or host boundary. On upgrades, verify icons, focus/autosizing, variants and overlay
animations.

`vue-sonner` (MIT) draws the Playroom notice toasts through shadcn-vue's Sonner wrapper: stacking, enter/exit
animation, swipe-to-hide, pause under the pointer and polite announcement. The alternative is a locally maintained
toast stack with its own timers, stacking and animation. It adds browser code/CSS and dependency-update review from a single
maintainer, without a network service, data access or host boundary; notice state, the bell and the panel stay
Playroom-owned. Version 2.0.9 orders its stack by mount, so `vue/src/notifications/PlayerToasts.vue` creates each toast in its own render. On
upgrades, verify that order, placement, swipe, expiry and the theme status colours.

## Tool panel ordering

The Tool Panel strip uses SortableJS for mouse/touch reordering and edge autoscroll. The binding restores
Sortable's DOM move before updating Vue's authoritative order; pinning and widths remain independent. Reka menu
actions provide the keyboard/non-drag alternative. A Vue wrapper adds little value for this single list, native drag
and drop has weaker touch support, and Pointer Events would require custom sorting/autoscroll.
SortableJS adds browser code and dependency maintenance, but no network service, runtime data access or host boundary.
Its type package is development-only; versions live in the manifest/lockfile. Verify sorting and scrolling on updates.

## Development-only behavior

`vue/src/development/DevelopmentPreview.vue` opens one runtime choice scenario and supplies Visual Lab's Owner A/B presentation settings:
Theme Lab, the Stage media picker, and timer/background-button fixtures. As the scenario's development host, it
resolves the scenario's Stage images to the development illustrations and its chime to a generated tone; the picker's
"Runtime" option shows the scenario's own Stage image, and a fixture overrides it. Visual Lab and Layout Debug are development
surfaces, not Standard Playroom product tools or runtime/package/host APIs. Fixture timer/control values remain local;
the scenarios play by the generated build the engine's Worker makes of its own copy of their source
(`engine-bridge/development-scenario-build.ts`, loaded only for a scenario).

Playroom Settings' **Debug menu** adds the **Debug** panel for testing long scripts where the page offers it, as the
session host's `debug` option (`debugOffered`) says ([`docs/DEBUGGER.md`](../docs/DEBUGGER.md#playroom-debug) says
which page does and how each room starts). The panel's **Debug** switch starts on and pauses its time controls (#615) and countdowns. **Skip event** advances scene time to the next wait, timer
expiry, pacing pause, button timeout, or audio cue or end (silent rounds of a repeating timer without an expiry block
and passes of looping audio without cues are no stops), and **+10 s** and **+1 min** advance it by that amount at any
point of a running session, also during waits and chat pacing, after a pending save, delete, or photo is answered.
The **Auto-skip** switch skips event after event while no input is pending and no media is loading, so
a player's think time and the background timers running meanwhile stay real time; a badge over the Stage shows it while
it is on. Auto-skip starts off. Jumps are ordinary observations (see
[`docs/runtime/TIME-AND-MEDIA.md`](../docs/runtime/TIME-AND-MEDIA.md#timers-and-scene-time)), made in short tasks so the
Playroom stays responsive; playing audio seeks along, and browser video seeking waits for video playback. A jump pressed
in a running session advances scene time by its whole amount across the clock's own work, saves, deletes, photos, and
draws (#6573): the real time the host takes to answer counts toward it, and what the script shows keeps the order it
has without the jump. The creator's own input ends a jump early, and so does a link the
Playroom opens by itself (#6600); a jump through the script's exit is #6589. Each jump adds
a line to the panel's **Debug log** ("⏩ 30 s skipped", newest first), which an invisible live region also announces
while the panel is closed; these lines are local UI state, never transcript entries, notices, or checkpoint data. The
explanations of Auto-skip and the jumps open from their labels. While Debug runs, `playerRuntimeDebugCountdown` selects
the foreground wait that the countdown line under the foreground controls shows, and the scene clock refreshes its
display estimate
for it. The **Now** tab (`vue/src/debug/DebugNow.vue`) combines `playerRuntimeDebugNow` (next statement, waiting statement, calls,
timers, and media with their start statements) with the Stage's load reports for its current image element
(`stageImageObservation`, judged by `debugStageImageStatus`); it adds nothing to the session. Its readers read only the
published view: while the tab or the error dialog's call chain shows, the session's publications carry its active calls
(`demandCallView`), from the first one after it opens; a session a Playroom error stopped carries them already. Automation finds the
controls by role and name (the `Debug menu` switch in Playroom Settings, the Debug launcher,
the `Debug` and `Auto-skip` switches, the `Skip event`, `+10 s` and `+1 min` buttons) or by
`[data-player-setting="debug-menu"]`, `[data-debug-active]` and `data-development-time-action` (`skip`, `advance-10s`,
`advance-1min`), the countdown in `[data-debug-countdown]`, the Now tab's `[data-debug-now]` with `-next`, `-waiting`,
`-calls` (and `-calls-toggle`), `-image` (its badge's `data-status`), `-image-path`, `-media`, and `-timers` (and
`-timers-toggle`), the tabs by `[data-debug-tab]`, the Storage tab's `[data-debug-storage]` with `-summary`, `-row`
(`-key`), `-photos` and `-refresh`, each value's `[data-storage-preview]`, `[data-storage-expand]` and
`[data-storage-more]`, the editor's `-add`, `-edit` and `-delete` buttons, its `[data-storage-editor]` dialog with
`-key`, `-type`, `-value`, `-flag`, `-problem` and `-save`, the result in `[data-debug-storage-saved]`, the
`[data-debug-storage-edited]` mark, a thumbnail's
`[data-storage-photo]` with its `data-state` (`loading`, `ready`, `missing`), the Variables tab's `[data-debug-variables]`
with `[data-debug-trace-status]`, each derivation list `[data-debug-trace]` with rows `[data-trace-row]` (their
`data-trace-kind` and enclosing `data-trace-depth`), toggles `[data-trace-toggle]`, `[data-trace-value]`,
`[data-trace-more]`, `[data-trace-expired]` and `[data-trace-reference]`, `[data-debug-background-toggle]`,
`[data-debug-variable-filter]`, `[data-debug-variable-group]` and `[data-debug-variable]`, the selected message's
`[data-debug-selected-message]` with `[data-debug-selected-dismiss]` and `[data-debug-selected-unavailable]`, each chat
message's `[data-explain-values]`, the log lines under
`[data-debug-log]` in
the Log tab, and the latest announcement in `[data-debug-announcement]`. The Storage tab (`vue/src/debug/DebugStorage.vue`) reads
the saved values through the session host's `readSavedData`, which in the debug room are the debug room's own,
refreshes on its `savedDataRevision`, renders each value as the flat, paged outline of `storageOutline`
(`player/persistence/storage-preview.ts`, `vue/src/debug/StorageValue.vue`), and loads a thumbnail through `savedPhoto` only once it is in view,
keyed by its reference. `vue/src/debug/StorageEditDialog.vue` edits through the host's `editSavedData`, which stores the edit through
the provider first, then applies it with the recorded `applyPlayerRuntimeStorageEdit`. It refuses an edit (`busy`)
while a script write waits for the host; a script write issued meanwhile settles first, and the session then follows
the value the provider kept (`overtaken` when that is the script's). `debugEdits` holds the Edited-while-debugging mark,
which `debugExportCandidate` passes to the debug export's `editedWhileDebugging` where the export runs.
`setDebugTracing` sends `debugTracing`, and when the last tracing request asked for on, Continue sends `restartTrace`;
the page reports a refusal of either as its error stop (`flushTracing`, Continue's activation).
A setting made before the host is reachable
waits as the Playroom's, and only its latest goes once the host is reachable, while the Playroom lives. The Variables tab (`vue/src/debug/DebugVariables.vue`, `vue/src/debug/DebugTraceRows.vue`) shows
views the host makes from its session (`debugView`, with the Now tab's Stage image origin where the value trace runs;
`player/debug/debug-view.ts`), with `player/debug/debug-variables.ts`: `playerDebugVariables` groups live variables, and
`playerDebugTraceRows` builds the visible derivation rows iteratively from the rows the player opened. The tabs keep
the filter and pages, and with the value trace the selection and opened rows, send them with each request (`vue/src/debug/useDebugView.ts`), and show a
reply only while it is of the shown publication and trace, from the first reply on. `PlayerApp`
provides Explain values (`vue/src/transcript/explainValues.ts`) to the transcript: a message offers it while the value
trace runs if
`playerRuntimeTranscriptEventSequence` reads a runtime event sequence from its entry ID, and choosing it stores the
selection in `usePlayerDebug` with the host's trace and epoch it belongs to (`traceId`, `epoch`), selects the Variables tab, and opens the panel
through `PlayerToolsShell`'s exposed `showTool`. The tab finds the selected message with
`playerRuntimeTranscriptMessage` in each published session and explains its `contentSequence`, the event whose content
it shows; `playerDebugMessageOrigin` gives that event's output record or why there is none, from the trace status's
`firstEventSequence`; `playerDebugImageOrigin` does the same for the Stage image in the Now tab, from `stageImageSet`.

Run retained presentation checks through `pnpm run test:player:preview <preview-url>`; see
[`docs/testing/VERIFY-PLAYROOM-AND-BRIDGE.md`](../docs/testing/VERIFY-PLAYROOM-AND-BRIDGE.md#playroom-browser-and-visual-verification)
for prerequisites and for the browser smoke's end-to-end checks.
