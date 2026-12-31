# Playroom and bridge testing

Playroom browser and visual verification, Worker-topology settings, the local browser
smoke and future host E2E gate, and the Worker activation gate kit. The [testing overview](../TESTING.md) says when
to read each testing document.

## Playroom browser and visual verification

Use focused unit tests for deterministic presentation logic and the repository's local Chromium smoke route for changed
browser behavior. While the Playroom UI is a proof of concept, keep these checks coarse: the Playroom loads, plays the `conversation` test package,
its main controls work, and settled text stays readable. Behavior that took repeated fixes keeps focused checks, such
as scrolling that must feel the same over the conversation, beside it, and over its scrollbar, and focus and input. Do
not pin animations, timings, exact colours, or layout; the scoped visual check below covers those by eye. The existing
Chromium DevTools smoke route has no browser-automation package dependency; it plays that package end to end (see
[Local browser smoke](#local-browser-smoke-and-future-host-e2e-gate)). For the development preview, run
`pnpm run test:player:preview`: it starts this checkout's preview on a port Vite chooses and ends it with the run,
however the run ends. `pnpm run test:player:preview <preview-url>` runs against a running `pnpm run dev:player`
server of this checkout instead, and refuses one that serves another. Both require `playwright-cli` on `PATH` and an
available Chromium browser. Both run outside `pnpm run check` and are not a final
cross-browser or production-host E2E suite. No CI run plays them: `check-changed.mjs` names them for a change to what
their groups exercise or to the checks, with a command that also takes changes not yet committed, and its
`--quick --needed` queues them (for a change to `player/` from a pushed commit, as it queues the browser smoke too).
Preview groups use fresh browser contexts, and a run goes on after a group that fails: its last line names each that
did. A run that does not pass, as
when a group fails, a started preview does not start or ends early, or the browser does not close, keeps its
artifacts and names their folder: a screenshot and Playwright trace of a failing group, the Playwright CLI's output,
and the started preview's log. When `SX_OUT` is set and not empty, as it is in a queue job, the folder is made there,
so the job's results hold it (the queue copies `$SX_OUT` back); otherwise it is in the system's temporary folder, to
delete after diagnosis. A passing run keeps nothing. A run ended before its cleanup, by a signal or by a job's time
limit, leaves the folder as far as it was written and prints no folder line: a group's screenshot and trace are taken
when the group fails, not when the run is ended. The preview's dependency cache is never among the kept artifacts: the
run's cleanup removes it, and a run ended before its cleanup leaves it.
`pnpm run test:player:firefox-camera` keeps its failure artifacts the same way (`tools/failure-artifacts.mjs`).
`pnpm test` separately checks that the default Playroom build does not statically load development preview content,
nor the engine Worker's host the development scenarios or the generator, and
`tests/player/player-conversation.test.ts` plays the `conversation` package to its exit through the runtime adapter and
media device.

After every visible UI change, the implementer must also open the affected flow with interactive browser tooling
(computer use where available) and inspect the changed state plus its immediate responsive/interaction neighbors. This
is a scoped visual check, not a full UI audit; it catches clipping, overlap, unreadable wrapping, misplaced popovers,
and other failures that source assertions or DOM semantics do not prove. A timing defect's regression test uses
deterministic delays or fakes, not a device. Use a real device only to judge feel, for the Playroom's level 3 evidence
([Checks and corpora by component](RUN-CHECKS-AND-RECORD-EVIDENCE.md#checks-and-corpora-by-component)), or when the behavior depends on
mobile browser chrome, a software keyboard, safe areas, or input hardware that emulation cannot reproduce.

**The layout-shift check** holds the [stable-layout rule](../ui/DESIGN-AND-REVIEW-UI.md#a-stable-layout) in the
browser smoke, in the interactions a scenario names (`tools/player-smoke/layout-shift.mjs`, whose header gives the
contract; #5615). Beside an action, a scenario declares the controls that must stay in place and the states the action
reaches; a move that is intended is left out of those controls or gets a window of its own. The check fails where a
protected control's box, transforms included, changed at one of those states, or where a source of a raw Chromium
`layout-shift` entry is or holds it, those within 500 ms of input included, which Google's Cumulative Layout Shift score
leaves out; also where a control is missing or a state is not reached. It covers only the interactions its scenarios exercise. A change that touches UI runs the browser smoke
before its first review round, and its pull request's body states that the check ran and each shift that is intended;
a missing line shows that it did not run (owner, 2026-12-04, 2026-12-16).

## Worker-topology settings

`tests/helpers/player/worker-topology.ts` runs a row on a Node Worker, as the Playroom runs its engine. Tests that need
the host's state synchronously use the in-process backend instead (`tests/helpers/bridge/in-process.ts`), which no
product path builds. Unlike a Worker, it delivers a stop's acknowledgement, and the session's replies still in transit,
before `halt` returns, unless it is built with `stopAsWorker` (#2862). One setting, read when the helper loads and refused when malformed:

- `PLAYER_TEST_WORKER_DELAY_MS`: a whole number of milliseconds (default 0). Every message and failure from a Worker
  reaches its client that late, in order, on real time that mocked timers neither move nor hold. A loss goes through
  the same queue as the replies by construction; no test asserts that a reply sent before it arrives first. A delivery
  received before a test ends still arrives through that test's own loss and waits; at its end, those still pending
  are dropped.

**The delayed challenge** runs one or more complete compiled files on the Worker with every message 3 s late, above
`until`'s `"step"` budget of about 2 s:

```sh
pnpm run build:focused
PLAYER_TEST_WORKER_DELAY_MS=3000 node tools/test-output-filter.mjs dist/tests/<file>.test.js
```

Select by file, not by test title: under a title filter the registries do not check that every row they owe ran. The runner's exit status is the result. The normal limit per test and
per hook is not raised for the challenge.

The challenge is a diagnostic, not a gate: no pull request owes a passing challenge. Run it on the affected file when a
Worker row failed on a loaded host with no defect behind it, or when `worker-topology.ts`'s delivery changes. It takes
3 s for every reply a row waits for, so a file of many rows runs for hours.

The challenge fails a positive wait bounded in turns while a host reply is still under way, and a premise that real
time stays short. It cannot fail an absence check made before the absent effect could arrive: a delay makes such a
check easier to pass. That needs the producer's own completion as the check's witness, which only reading the row
shows. `until`'s `on` argument is chosen by the wait's dependency (its doc comment); a wrong `"step"` shows as
`never: <label>` under the challenge. A failing row stops at its first failure, so the waits after it are not
challenged until it is repaired.

## Local browser smoke and future host E2E gate

The playground and the Playroom have a reproducible Chromium smoke route, which builds first:

```shell
pnpm run test:player:browser
```

Run it for a change to `player/` or to the fixture packages it opens (`tests/fixtures/packages/`): it needs a browser,
so it is not part of `pnpm run check`. Its READY names each scenario the change's whole run failed, beside those a run
of its base, made alongside it, fails, so that a failure only the change has stands out while another scenario is
flaky. On the agents' queue, `node tools/player-smoke/queue-smoke.mjs --owner O --campaign C COMMIT` is the whole run of a
pushed commit in six jobs side by side, and its last line says whether every scenario passed; run it as one background
command, with `--for landing` where a landing waits for it. `--list LIST` in place of the commit plays what a landing
list would land as, since two changes that each pass alone can fail it together (#8745). `--only NAME,… --compare BASE
HEAD` tells whether a scenario that failed fails as often on the base: it plays each scenario alone many times on both
commits and prints one table; `--part I/N` plays its whole part instead, at a far higher cost, as the tool's header
says. After a build, `node tools/player-browser-smoke.mjs` runs the smoke alone. On the LXC, where no queue job runs,
both refuse, the package script before its build, naming the queue commands. The Playroom build it serves,
`dist/player-app`, is written by `build:player` alone, never by `build:typescript` or `build:focused`; the smoke
refuses it by name where it is missing, lacks a file its page loads, or is older than a file of `player/`, `src/`,
`playground/` or their TypeScript output (`tools/player-smoke/playroom-build.mjs`). Then run `pnpm run build:tree`,
which rebuilds the TypeScript output the smoke's server runs, then the Playroom.

`PLAYER_SMOKE_ONLY=photoColour,camera` runs only the named scenarios (each scenario function's name without
`Scenario`; the technical playground is `playground`); an unknown name fails and lists the known ones.
A run goes on past a failing scenario, each next one in a fresh tab, and ends non-zero naming every scenario that
failed; `PLAYER_SMOKE_STOP_AT_FIRST=1`, for work on one scenario, stops it at its first failure. A later failure can
come from what an earlier failed scenario left in the profile or the smoke's server; run such a scenario alone to tell.
How often a scenario fails, `PLAYER_SMOKE_ONLY=scriptStorage PLAYER_SMOKE_TIMES=8` shows: it plays the one scenario that
many times, each in a fresh browser, prints the count after each play, and ends with each failure's text and the count.
On a build with local changes Debug reads no recording: a run with a scenario of its rewind or recovery that failed
nothing ends with 77, NOT PLAYED.

The smoke plays on machines a player could have (#8149): a desktop with a mouse, or, where the page loads in a window
narrower than 600 px, a phone with touch, unless a scenario starts a browser with other pointers; each scenario starts
in the desktop's window. The scenarios that place the conversation or a dialog, `transcriptMoves` apart, play again in a
browser of their own on a screen of another density, as at a browser zoom of 150 %, under names such as
`smartFollowAt150`; `tools/player-smoke/machine.mjs` lists the pointers, the densities and these scenarios.

The scenarios the type checker refuses since #5692 are listed in `tools/player-smoke/core-refusals.mjs`, as the tests
are in `tests/helpers/core-refusals.ts`: each by name, with a script it plays that gets `TSC014` and the issue whose
landing lifts that refusal. While one of its scripts still gets `TSC014`, compiled as the smoke's server or the
engine's host compiles it, a listed scenario is left out without running, and the PASS line counts it by issue and
names the file. Once none does, it runs and fails the smoke either way: where it passes, with "listed under #N but
passes: remove its entry". The landing that lifts a refusal removes its entries with the tests', or
`tests/player/browser-smoke-refusal-list.test.ts`, which CI runs, fails naming each entry whose script no longer gets
`TSC014`. `PLAYER_SMOKE_ONLY` selects a listed scenario as any other; a selection of which none played fails, naming
them.

A run that stops keeps, for each page the stop ends on, a screenshot, the DOM, the visible state and the last console
lines, with `stop.json` naming the scenario, the error and each scenario's seconds, and names their folder, made where
the preview checks make theirs (`tools/player-smoke/stop-record.mjs`). A run that went on past failures keeps each
failed scenario's page, and `stop.json` lists them with their errors in `failed`. A passing run keeps nothing.

A reviewer's or builder's own browser case needs no edit of the checkout: `PLAYER_SMOKE_EXTRA=<module>` adds the
scenarios of a module outside it, after the smoke's own, and `PLAYER_SMOKE_EXTRA_PACKAGES=<folder>` serves that folder's
packages beside the test packages. The module's form and what the smoke refuses stand in the header of
`tools/player-browser-smoke.mjs`.

Such a module is also the way to watch built code in a real browser, with no server or harness of its own: its
scenario plays a package with the driver (`driver.waitForKept` reads what the Playroom keeps, also a keep of generated
code), or imports compiled modules in `<origin>/smoke/` (`/smoke/…` is `dist/player/…`, `/src/…` `dist/src/…`, the
packages they import as `tools/player-smoke/package-addresses.mjs` says) and in Workers started there, with more pages
of the origin from `driver.openTab`; what it returns is printed. Run it alone on
the queue, in a `--checkout` (the queue builds the Playroom there), its files given with `--in`:
`PLAYER_SMOKE_EXTRA="$SX_IN/probe.mjs" PLAYER_SMOKE_ONLY=<scenario> node tools/player-browser-smoke.mjs`.

What Firefox and WebKit do beside Chromium, `node tools/player-smoke/three-engines.mjs` plays: scenarios of your own, on
one commit or several, with or without a patch, in a hosted room, at a phone's size, with real keys or on a bad line,
each answer printed beside the others. Its header gives the module's form. It only prints what each engine did: what
must keep holding belongs in the smoke or a test.

A UI review's recordings come from such a module as well: `clips.recordClip` writes a play as a clip into the job's
results, and `clips.pairClips`, or `tools/player-smoke/clips/pair.mjs` from two jobs' clips, sets two clips of one play
side by side, both starting at its first input. `driver.swipe` and `driver.pressShown` move and press the page where it
shows, without the scroll into view of `driver.touchTapOn`; `driver.playroomMode` sets light or dark through the
Playroom's own control, which the browser's colour preference does not set. What a clip shows, and that it is emulated
Chromium and not the phone, stands in `tools/player-smoke/clips/record.mjs`.

It covers the technical playground's loading, editing and compiling and, on the built Playroom with trusted input, plays the `conversation` package to
its end without console errors, by generated code: the typed answer,
buttons, Space that presses a `showButton`, Stage images and audible sounds. Space at a pacing gate only hurries that run along; `pacingSkip` shows, on the ten-minute gates of `pacing-skip`, that Space in the empty composer and a press on a message skip pacing and a press on a control or Space after text does not; `pacingSkipScroll`, that a press held while the conversation scrolls by itself still skips and one held while a conversation key moves it does not, though a key that cannot move it does not stop the skip. The answer is
one attempt in the package's 12 s patience window: the text and the Send are each admitted only while the question still
shows. Smart follow runs on the `smart-follow` package; its claim is the interval table in `FOLLOW`
(`tools/player-smoke/scenarios/smart-follow.mjs`), and `transcriptMoves` keeps the component interleavings and batched
entries; `conversationWheel` moves the conversation by one wheel notch over its column, both margins and its thumb, the
same distance each time, with one scrollable element in its region. The Playroom also starts over plain HTTP on a
local-network name.
It opens fixture packages by URL in the Playroom and the playground, including one that does not compile and `house`,
which makes no `getUserMedia` call from page initialization through the counter read after its Stage image and welcome
appear (its plan contains no photo-capture or camera-view instruction);
checks
script storage, a session kept across a reload with an image the script asked for, a kept session that stays kept when
a quota refuses the first save of a session started over it (#4506), saved data exported and imported into
a fresh profile, a session exported from one fresh profile and continued in another, also, on a second server over a package of one of the scripts in `tests/helpers/generated-waiting/modules/`, a session exported and continued in another profile (`ask`), a saved value found by a second play and after its export and import (`storage-default-waits`) the `lock-file` fixture played to its end, `media-start` with its audio, `media-cue-pass` with its cue and finish blocks, and with the fake camera the `capture` fixture, and, on the smoke's own server, played by the build that server generates from its files, the test package `porch` to its end, also in the development preview, and `button-press` with its button pressed, each showing what its source says, three damaged release tables refused at the start, one of them in the parent page and three of Debug's in Debug, a table of other code refused in all three, and a stop's place without its line of code where the server does not answer (`publishedFiles`), a package address with the Debug menu off, where only that switch is new, and its Debug room with live values, a storage edit, the end and Open in Debug (`debugMenuOff`, `debugRoom`), the rewind history's IndexedDB store, Debug's recording of every session with its sweep, stop and Clear (`debugRecording`) and what of it survives each way the browser's storage refuses it (`debugRecordingStorage`), readable text once photo
colours and the vignette have settled, a stop by a fault of the engine's own, with its report and Exit (`ownFault`), destructive text on a dialog, each glyph pixel painted as a copy of the text laid out by the scenario's `LAYOUT` list paints it in the written colour on the written backing, and readable there (#4674; a layout property outside the list fails the scenario; the other places destructive text shows, colour transitions, displays other than 8-bit sRGB, and glyphs a stylesheet rule by tag, descendant or `::first-letter` hides on the copy as on the text are not claimed), a photo shown again from the Playroom's cache with its colour, the reading position
while messages change and enter, and the camera with Chromium's two fake cameras, also the camera view's mirror and
Switch camera buttons clicked on a phone-sized screen and a camera that stops delivering frames opening again. Firefox
captures camera frames differently: after `pnpm run build`, `pnpm run test:player:firefox-camera` drives Firefox's single
fake camera, which offers no switch and also opens again, through `playwright-cli` and a Playwright-managed Firefox, and
skips explicitly when either is missing. Neither route needs a physical or virtual camera device. `CHROMIUM_BIN` is
tried before the `/usr/bin` Chromium paths and then the newest Playwright-managed Chromium; an unusable value falls back
to them. An unavailable Chromium executable is an explicit skip; an available browser must pass the configured smoke
checks.

A measurement on the test phone (the Pixel 4a; `~/opt/phone-bench/README.md` on the agents' host binds whole) runs a
change's own script through `tools/player-smoke/phone-run.mjs` under the bench's lock, and the script opens its pages
with `tools/player-smoke/phone-page.mjs`; their headers are the contract.

The page-timed fixture's measurements are in `tools/player-smoke/page-timed/`; each tool's header gives its figures,
whether a debugger was attached, and its command:

- the phone baseline against creeping slowdown: `baseline.mjs`;
- a photo turn's frames (#5473) in a dry play on the queue: `queue-play.mjs --owner O --campaign C [--browser-trace]
  TREE`. A traced play holds its worker alone, and a dry play that a busy worker spoiled fails as `spoiled`;
- a sitting on the phone: `sitting.mjs run [--browser-trace] LABEL=TREE...` under `phone-run.mjs`, then
  `sitting.mjs table OUT`;
- a traced play's figures: `trace-figures.mjs window|split|threads PLAYDIR`.

Production browser E2E coverage becomes required after the cross-origin host shell and Playroom exist. It should then
include:

- iframe sandboxing;
- Content Security Policy;
- typed or otherwise strictly validated `postMessage` communication;
- startup, reload, reconnect, and fatal failure;
- checkpoint save and restore;
- Standard UI, extending the same browser matrix to package custom UI once custom views are implemented;
- focus and keyboard behavior;
- fullscreen and navigation;
- invalid host/Playroom messages.

Select the production host's browser-automation stack when that concrete surface exists, based on the engines,
accessibility checks, isolation boundaries, cost, and stability it must prove. The current dependency-free Chromium
smoke does not predetermine that later tooling decision.

## The Worker activation gate kit

`tools/player-gate/` measured what the Playroom's engine costs in its Worker. The gate is decided: the engine runs in its
Worker, and #2410's description has the figures. The kit still runs its scenarios in real browsers and on the Pixel 4a,
outside CI, never with a threshold; it changes no product file. Its README
([`tools/player-gate/README.md`](../../tools/player-gate/README.md)) has what it measures, what passes a sample, the
files and how to run it.
