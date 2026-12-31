# The Worker activation gate kit

The kit measured what the Playroom's engine costs in its Worker. The gate is decided: the engine runs in its Worker, and
#2410's description has the figures. The cost report that summed up the rows is gone (#6215); `drive.mjs` still runs each
scenario, passes or fails each sample and writes its records.

It runs real browsers and the Pixel 4a, outside CI, and never sets a threshold. It changes no product file. It measures:

- the production Playroom builds it is given;
- gate variants of those builds, made by `variants/vite.config.mjs`: an `instrumented` bridge seam,
  and `delayed` replies at 0, 50 or 250 ms; both give the driver the Playroom's host object (`globalThis.__gatePlayer`).

Playwright is loaded from the package.json that `PLAYWRIGHT_PACKAGE` names. Without it, or without a phone, the kit
exits 2.

## What passes a sample

Pass or fail is derived from the probe's records:

- a session's pass comes from its playable times, its first save and its turns;
- the demo's pass comes from its errors and turns;
- the keys' pass comes from each case's outcome against its expected one and its errors;
- a keep trial's outcome comes from its lifecycle and transactions, `keepDurable`'s from its stored scene time.

The derivations read a value that may be absent with `lib/evidence.mjs`'s `nullable`, whose `NULLABLE` lists each such
field, and a session's and a keep trial's intervals with its `span`, which refuses a missing end and one before the
start. A keep trial's records are read strictly: any other missing value is refused too. A refusal fails the sample,
whose row then holds the error.

## Files

- **`drive.mjs`** runs one scenario in one engine, for one build or an interleaved pair. It writes one JSON line per
  sample with its raw records (`lib/sample-row.mjs`). The scenarios:
  - `session`: cold open to playable, the first save, cold-load bytes and heap; reload and Continue; turns and the
    final heap. On the CDP engines it also counts bytes on a second cold page. The byte page may be loaded twice,
    cold, when CDP leaves a request open on the first; the row keeps the discarded one's requests. The timing page never
    is.
  - `sessionInstrumented`;
  - `aa`: the full probe's incremental cost beyond the shared observer, over the cold interval;
  - `taps`: CDP touches every 16 ms while the start page loads, on Chromium and the Pixel;
  - the hidden-page keep: `keepHandler` on the desktop, `keepCompletion` and `keepDurable` on the Pixel;
  - `demo`: the gate's "demo and kept-session reload", on `/player/?package=conversation`, so `--packages` must hold
    the `conversation` test package (`tests/fixtures/packages/` does);
  - `keys`: keys pressed right after Enter on a `delayed` build, while the answer is in flight (#2430), on
    `/player/?dev` and the `answer-flight` fixture package. Each case expects the outcome the composer's rules give
    (`scenarios/keys.mjs`): nothing typed in flight is lost, and Enter, Send and Space in an empty composer act on no
    other question while the answer is pending; a form's field commit or toggle in flight is no answer and goes in
    order. A completed case first checks the answer in flight as sent: its line, its controls gone, Send and the field
    usable. It runs on the `delayed` variant at 250 ms (**The keys** below); a build whose answers settle at once is no
    oracle, since a key can land after the answer settled and then belongs to the next question. A block case moves
    the page's clock past its block's timer just before Enter, so the block always overtakes the answer, and fails by
    that name if it does not. On the `composer-area` fixture package, the answer to each of its twelve question
    kinds, read while it is on its way, leaves the composer's area as it is while nothing is asked: the same elements
    in the same order, with their attributes, own text, `disabled`, `readOnly` and `value`. Left out are the field's
    token, `id`, `for`, `aria-describedby` and `aria-controls`, and behaviour, focus and styles; a password's field is
    checked only as empty and read-only. A form's date or time field committed by Enter, and the lock's phases, keep
    the focus their continuation gives.
    A Start the host prepares over each of those questions or the lock's dialog, alone or after an error stop in the
    same task, is reached by the pointer and by Tab, and activates.
- **`generated-wait.mjs`** runs by itself: a pass or fail of a Playroom package address for a session of generated
  code (#2831's slice B2) on the package `wait-say`, whose script `tests/helpers/generated-waiting/modules/` holds. It
  first requires a host of the same build that serves no development package to run no generated code: its engine
  Worker, started on plain `/player/` unnamed or under any name, and the one `/player/?package=absent`
  starts beside the route's notice, refuse a `prepare` that carries a build and load no package's build; nor does an
  id that leads out of its package's address (`..`) or an address that redirects to another origin. It then
  starts the package, sees its wait in the host object of a gate variant (`--player-app`), hides the page, reads the
  keep from the store, reloads before the deadline, presses Continue and waits for the last line and the end dialog.
  Before that trial the same keep is made invalid in the store; the reloaded page must offer Start alone, whose click
  begins anew (#3029). `--package timer-block-wait`, a source the script writes and the host builds, is kept and
  reloaded while a timer's block waits.
  A package address plays only generated code (#1695); a checkout before that measures the interpreter. With the
  instrumented variant it also measures the keep
  after hiding, the restore and the first publication after Continue.
- **`generated-asks.mjs`** runs by itself too: a pass or fail of the same route answering a session of generated
  code's asks (#3032), on `ask-play`'s package, or with `--package ask-form-play` that one's. On `ask-play` it skips the
  reading time with Space (on the Pixel, a tap near the chat's top), answers each ask through its own control, reloads
  at the choice from the keep its presentation made (no hiding), presses Continue and plays to the end dialog. On
  `ask-form-play` it edits a form through its field controls, the composer, Clear and Back, submits it with an open
  field's text, reloads at the second form and cancels it, skips two images and closes an export. It then plays the same
  in the development preview (`&dev`), which plays the same build, and passes when both show the same asks, transcript
  and settled asks. On the Pixel (`--engine pixel`) it runs from the gate tree as `generated-wait.mjs` does.
- **`cells.mjs`** lists the values each axis of a row may have; `drive.mjs` refuses any other.
- **`artifacts.mjs`** lists a build's files with raw, gzip and brotli sizes, each marked eager, lazy or Worker (what a
  Worker entry imports, also by `import()`), and for the page that frames a hosted Playroom parent eager or parent lazy;
  a JavaScript file no root reaches, or an `import(` it cannot read, fails it. `tests/player/player-build.test.ts` runs
  the marking, not the sizes, on the real build.
  It reads the imports written in the build's own files: what a package's module, handed to the generated-build loader
  as data, imports when it runs is not counted, so its Worker total holds for the module text of the measured packages.

Every row names its route (the full Playroom's), its backend and its engine:

- the `session` rows come from unmodified builds with the passive probe;
- the instrumented variant is a diagnostic;
- taps are an active-input cohort.

## Running the kit

Each step runs through the queue; nothing runs on the LXC except the Pixel, which runs on the LXC under the phone lock.

- **Desktop, one engine at a time.** On the desktop worker, `sx-job submit --host desktop --mem 4G --checkout <head>
--in r0.sh -- bash -c 'bash "$SX_IN/r0.sh" <engine>'` runs for `chromium`, then `firefox`, then `webkit`. One
  engine at a time keeps their measurements off each other's load.
  - `r0.sh` builds the instrumented variant.
  - It then runs every scenario of that engine.
  - Its Chromium run also packs the gate tree for the Pixel from the built checkout:
    `node tools/player-gate/pack-tree.mjs --out "$SX_OUT/gate-tree.tgz" --add <folder>...`. The tree holds the
    checkout's `dist/playground`, `dist/src`, `dist/player`, `dist/player-app` and `package.json`, the installed
    packages the server's built code imports with their dependencies (`node_modules/`), and each `--add` folder (the
    instrumented variant, a packages folder) at its top under its own name.
- **The Pixel.** Copy `gate-tree.tgz` from the job's results to the LXC, unpack it into a folder of its own and run
  the Pixel script from the LXC under `flock -o ~/opt/phone-bench/phone.lock`. It sets `PIXEL_SERIAL` from
  `connect.sh`, opens Chrome and forwards `localabstract:chrome_devtools_remote`, then runs `drive.mjs --engine pixel`
  for each phone scenario, with `--build` and `--packages` naming the tree and its folders
  (`generated-wait.mjs --engine pixel`: `--tree`, `--player-app` and `--packages`).
- **The delayed smoke.** The delayed smoke job builds the `delayed` variant at 0, 50 and 250 ms into the checkout and
  runs `tools/player-browser-smoke.mjs` unchanged.
- **The keys.** The keys job builds the `delayed` variant at 250 ms and runs `drive.mjs --scenario keys` in each
  desktop engine, with `--packages tests/fixtures/packages`.
- **The sizes.** Run `artifacts.mjs` on the tree's `dist/player-app`.

## Recorded conditions

- Start and Continue are pressed at the first frame they are ready, with no stability wait. The enabled → input delay
  is the driver's and is reported apart.
- The driver answers an image ask with Skip on every engine. It never opens a camera or a file picker.
- A Start that asks for the camera (a script that takes photos) gets none and goes on: headless Chromium on the
  desktop has no camera, and on the Pixel the kit refuses the camera to each gate origin through CDP before the first
  page and resets that when it closes, so Chrome opens no permission sheet. No row includes opening a camera.
