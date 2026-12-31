# Runtime host integration

The Playroom execution adapter, the host values and capabilities a session receives, what a host gives a hosted
Playroom's parent page, and the date and time context. The [overview](README.md) says which runtime document decides
each question.

## Playroom execution adapter

`player/runtime/runtime-adapter.ts` is the framework-independent Playroom adapter. It maps validated pending actions and
runtime events to Playroom presentation,
submits typed interactions, pacing/time observations, media load reports, and media progress, projects the Stage and
active media for playback, and uses the canonical runtime checkpoint operations. The Playroom plays the
projected audio through `player/media/media-device.ts` and shows the Stage image; browser video playback remains deferred.
`playground/workspace/controller.ts` is the playground's DOM-free compile facade, for its page and its
development-automation API; it runs no source. The adapter does not normalize answers, match choices, derive canonical
transcript text, or retain an independent action lifecycle.

The Playroom's sessions live in the engine's host behind the bridge (`player/engine-bridge/`): the main realm holds a
`PlayerSession`, the published state with its transcript, which it builds from each reply's publication. The host runs
in the engine's module Worker, which the page starts (`player/engine-bridge/browser-client.ts`); a Worker that cannot
start, or cannot load a part of its own code to prepare the script (a `worker` error, `worker-part.ts`), is the page's
failure to open the script, whose card says "The Playroom ran into an error"
([session start](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)). The Playroom on the playground
development server (`?package=<id>` without `?dev`) loads a package as the playground server published it (#2708, the
development delivery route), so neither the page nor the Worker loads the compiler or a plan. The page reads the
package's manifest, `/dev-package/<id>/manifest.json` ([a published Tease](FORMATS.md#a-published-tease)), and hands
the build it names to the Worker, which loads its table and its module (#1695) and keeps the build's identity as a kept
session's plan text. One function loads every file a manifest names (`loadPublishedFile`,
`playground/package-catalog.ts`): it gives the bytes only where their size and SHA-256 are the manifest's, before the
table is read or the module runs; a page without `crypto.subtle`, over plain HTTP, works the hash out itself. One
function loads every table, for the Worker, Debug and the parent page's review of an imported session (`loadBuildData`,
`player/engine-bridge/build-data.ts`): only one of the code its manifest names. A
malformed or missing manifest, one of another version, a build the server or the Worker refuses, with its reason in
Technical details (#5269), and a table or a module of the release that is gone or is not the one its manifest names, as
after a new publication, show "This Tease can't be opened". A hosted Playroom's parent shows that for the manifest
alone; what the room then cannot load shows "This Tease couldn't open here" with Try again, once the player chose. A script error's line of code is not loaded until its dialog
opens, which then fetches the source file; without it the dialog has no line. The
Worker loads the build's debug form (`/dev-package/<id>/debug-manifest.json` and the files that names), with the source
file for Debug's draw code ([Random draws](../DEBUGGER.md#random-draws)), when a held plan first needs it,
for the page's ask before it offers Steps or Random draws (`loadDebugForm`), Debug Start, a Start under Debug's
random control or value trace, Step, Step to event, and to read a save taken at a statement stop or an event hold
(#3027); it keeps the form, or why there is none, and loads again after a load that failed. A session under the
trace runs in that form once it is loaded ([Variables](../DEBUGGER.md#playroom-debug)); the page sends the tracing
intent (`debugTracing`), Continue's `restartTrace` and its ask for the form, and the Worker decides which held session
the trace records ([Debug trace](DEBUGGING.md#debug-trace)). The
development preview plays a package the same way, and each of its scenario scripts by the generated build the Worker
makes of its own copy of the source (`player/engine-bridge/development-scenario-build.ts`); the editor compiles
source and plays none of it. The hosted Playroom replaces a lost
connection only after the player's click; the development preview has no replacement factory and stays at the error stop
([Playroom UI](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-end-and-failure); whether it should recover is open, #2853). Work that completes after a reply shows only while the session that
issued it still owns the UI, and the player's input is posted only then. The Playroom runs each session on one
[runtime session](EXECUTION.md#runtime-sessions), which its adapter holds as its runner (`GeneratedPlayerRunner`, `player/runtime/generated-runner.ts`). A `PlayerRuntimeSession` is one publication of it, as the host holds it: `state` holds the view, projections, active calls, and date and time presentation it shows. Each reply publishes the critical view: that state without its active calls, and the file, line and kind of the instruction that owns each live action the readers name, by action ID (`facts`); the page reads where an action is in the script there, not from the action's own fields. The active calls, with the next instruction's facts and each call's return instruction's, come only while the main side views the session's calls (`viewCalls`, while Debug's Now view or the error dialog shows them), and with a stop's acknowledgement. The complete state
is exported only where one is kept, as the session's save: for the kept session, a restore point and a session export,
each checked where it is restored. The host writes the kept session's state and a
session export's save, supplies the plan's text for a first save (its build's identity), restores the kept session Continue offers, and reads
an exported file of saved data or a session, whose checkpoint it restores and keeps for the import; the main realm stores
and posts them as text. Keeping, Continue preparation, and session or saved-data imports share one
persistence-operation ownership: room, store, plan tenure and preparation. Losing ownership is permanent. All store
calls, including helper calls, go through its handles and are admitted only while current; refusal reaches no store and
ends the operation with `StaleOperation`. An admitted call may finish after retirement. Page effects run through a
synchronous ownership `commit`. The saved-data revision is different: it follows the store of the route shown and
advances when that store's change finishes, even if the issuing operation became stale. The plan's text is its build's
identity, fixed when the host holds the build; first saves, Continue comparisons and imports read it from the held plan.
A session import stores the text of the plan current when the player confirms it, which the host does not compare with
the plan its review restored the session with: a change of plan on the same connection between the two would pair the
new identity with the earlier save. The direct Playroom's import writes the plan and release its review was made on,
and nothing where a Start adopted another meanwhile (#6334). After a connection is lost, the page
rejects session imports read on that connection.
Continue restores a kept session through its build
(`restoreGeneratedPlayerSession`), whose save reader checks the envelope, code identity and checksum once.
An operation goes through a publication that shows the current state; once an operation changed the state, one made
from an earlier publication throws. When an engine call ends the runner by throwing, the error reaches the Playroom;
the session stays at its latest publication, which the Playroom keeps showing, and its next use throws the same error
again.
An engine error of the scene clock's own observation
instead stops the session as a Playroom error ([Playroom UI](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-end-and-failure)): the
host may have observed and lost only its reply. An operation's events reach the transcript only once the
run that follows it has finished, so the transcript stays as shown too.

A blocking `wait` therefore reports `actionRequested` and `waiting`; it is neither a completed timer nor a halted runtime. Action completion, warnings, runtime failures, exit, and plan completion remain technical events.

## Host values and capabilities

Host and builtin capabilities are explicitly injected and are not serialized into runtime state.

The current boundaries are:

- only explicitly registered own builtin names are callable; inherited JavaScript prototype names do not create capabilities;
- core built-ins retain precedence over injected capabilities with the same names;
- low-level named builtin arguments use an immutable prototype-free record and duplicate detection uses own properties;
- values entering globals or returning from builtins are copied and validated as serializable runtime values, and may
  not contain timer handles, media handles, or speaker references, which only the runtime creates;
- invalid builtin return values become structured runtime failures, including `TSR013` for invalid values;
- normally declared TeaseScript speakers remain runtime-managed state and continue to use stable serialized speaker IDs.

A fresh session begins at `FreshRuntimeOptions.seed`, or at `DEFAULT_PLAYGROUND_SEED` without one, as tests and tools
start it. The Playroom's Start, in either room, gives each session a seed of its own, which the page draws from
`crypto.getRandomValues` over the whole domain ([`runtime.rng-seed-state-domain`](../RESOURCE-LIMITS.md)); a kept,
imported or copied session goes on from its saved state.

Every draw advances the session's serialized `xorshift32-v1` state, which a save holds; a host changes an outcome only
through [controlled randomness](DEBUGGING.md#controlled-randomness).

Future Playroom capabilities must return typed, validated, JSON-safe outcomes correlated to one action ID and obey
any separately justified capability/interaction boundary. Raw DOM exceptions, browser handles, streams, callbacks, and
mutable host objects do not enter the snapshot.

Under ADR 0017, Standard Library and package-library wrappers may call documented typed capabilities, but they do not bypass these boundaries or become alternate owners of canonical action state.

## Media files

A host that serves a Tease's sound and video files answers HTTP byte ranges (`Accept-Ranges: bytes`, `206 Partial
Content`), as the playground's server does (`playground/server.ts`). In #6016's probe, Chromium, also on Android, could
not seek in a file served whole, however much of it it held (its `seekable` range was `[0, 0]`); Firefox and WebKit
could. So without ranges, where Chromium offers `[0, 0]`, a sound that needs a position its element does not stand at
(one that starts later than 0, or a Continue, jump or repeated range elsewhere) cannot be positioned, and the Playroom
reports it failed rather than play it from elsewhere ([time and media](TIME-AND-MEDIA.md), "Playroom projection").

## Releases

A host keeps each release of a Tease it published unchanged, its two manifests, the files they name and its media, and
points to the latest (#6334): the pointer answers the latest's name, or 404 for a Tease without
releases; a page that opens a Tease by it and gets neither opens nothing. In its normal room the direct Playroom
(`?package=<id>`) continues a kept session on its release, opens the latest where it refuses that release for good, and
starts the release latest at Start's press; its Debug room keeps no release. A frame its parent binds plays the package
itself until the hallway binds a release. On the playground,
`node dist/playground/package-releases.js ROOT ID` publishes the package folder `ROOT/ID` as a new release, under a name
the host makes of the publication's UTC second and 32 random bits, and makes it the latest; a release still kept
refuses a second publication under its name (`playground/package-releases.ts`).
`/dev-package/<id>/latest.json` names it, `{"release": "<name>"}`, and `/dev-package/<id>/releases/<name>/` serves the
release's `manifest.json`, `debug-manifest.json`, the files those name and
`files/<path>`, the last with byte ranges, all as `Cache-Control: public, max-age=31536000, immutable`; a release
removed from the host, and a pointer to it, answer 404. A release from before the manifest answers `manifest.json` with
the `published.json` it stored, which the Playroom refuses as another version. The package's own addresses keep serving
its folder.

Continue waits for the result of one uncached `HEAD` of the kept release's `manifest.json`. A 404 gives the latest
Start even with a warm cache. Otherwise the browser can reuse the release's manifest and files, including its
Debug form, even if the request failed. The Playroom, the parent page and the playground end a request for the pointer,
a manifest, a file it names or a catalog whose answer has not begun within
10 seconds, as a failed one; a body still arriving is not cut (#6504, #6547). So a host that needs longer for a manifest
can begin its answer early, as the playground server does before it compiles a package (#9606): a `HEAD` request's with
the head, a `GET` request's with the body's first bytes too, before which Firefox counts no answer. A proxy in front
passes them on as they come. From then on no limit ends the wait, also where the host stops for good with the connection
open. An answer that breaks off is a failed request too, never a malformed one, and what is kept stays.
The host sends a strong `ETag` on release media and honors matching `If-Range` so the same device can replay a cached
clip, though Chromium needed the server again before playing any of a partly received clip.
When the server does not answer, that clip and uncached media get the existing sound or image notice and the script goes on.

## Prepared publications

The playground server compiles a package when its first visitor asks for it, which takes more than ten seconds for the
largest converted ones, and keeps the last 16 it made in memory. A host whose packages are played can make them before
(#9544):

```shell
node dist/playground/launch.js --prepare PACKAGES_ROOT FOLDER [ID…]
PLAYGROUND_PACKAGES=PACKAGES_ROOT PLAYGROUND_PUBLICATIONS=FOLDER node dist/playground/launch.js
```

The first publishes the named packages, or all, in both forms, and several runs may fill one `FOLDER` side by side. A
server uses a publication only where the same build made it, of the package's scripts, image tags and media paths as
they are now, and compiles any other package as it does without the folder. The build and the folder may each be moved
as a whole. Nothing removes what an earlier build made.

`playground/launch.ts` names a build by Node's version, by what each import of the server resolved to, and by the text
Node loaded for each file, imported JSON included. This holds for a program started as shown above; a tool that is
loaded before it must stay visible in Node's options. Where the build has no name, the run that prepares ends with
status 1 and the server compiles every package, and each says why on standard error:

- Node was started with options, or with `NODE_OPTIONS` other than one `--max-old-space-size=N`; another program
  imported it; or `server.js` was started itself.
- A file of the build is neither an ES module nor JSON, is loaded by `require`, or is not found or cannot be read when
  it is imported.
- A module is imported only after the start. This is said when it happens: from then on the server compiles, and
  nothing more is prepared.

A name holds no setting: code that makes a publication may read none, neither from a file nor from the environment.

## What a host gives the parent page

A host that frames the Playroom ([the parent's port](../DATA-AND-API.md#the-parents-port)) gives its parent page, from
its own origin and never from the address: the launch (the player, the frame's origin, and the devices the Tease needs,
which join the frame's `allow`); the build the parent binds keeps against; and the facts its hallway shows before a
room loads, the Tease's `identity` (`title` and `author`, each text or `null`) and, of one that does not compile, the
`errors` that keep it from starting, as compiler diagnostics. On the
playground these are `/launch.json` and the package's manifests with the tables they name
(`playground/parent-host.ts`), a release's too, and the latest release's name
([releases](#releases)); a missing package answers 404, and the hallway says that the Tease cannot be found.

The welcome that the parent page sends the Playroom names the version of the player data it keeps, and a Playroom of
another version doesn't start. That version stands for where a saved value is stored and for the messages about it: a
parent page of version 2 knows no `values.edit` with the `rows` of a key, and refuses one.

## Date and time context

Date and time values ([§35](../specifications/accepted-syntaxes-v30.md#35-date-time-and-durations)) need the
player's time zone, presentation, and wall clock, but the engine reads no clock and no host time-zone or locale data.
A fresh session takes them as data in `FreshRuntimeOptions.temporalContext` and `wallClockMs`, and records them in
`RuntimeSnapshot.temporalCaptures`, so restore and replay compute the same times and text on every host. A context
holds:

- `zone`: the IANA name, the offset at the start of 1970, and the offset transitions up to 2100, each located to the
  second. Converting a moment outside 1970 through 2099 fails with `TSR063` instead of guessing the rules.
- `presentation`: templates for numeric dates, times, and both, with and without seconds, using the placeholders
  `{year}`, `{month}`, `{day}`, `{hour}`, `{minute}`, `{second}`, and `{dayPeriod}`; whether day, month, and hour are
  padded; the hour cycle (`h11`, `h12`, `h23`, or `h24`); and the two day-period markers. Digits are Latin and the
  calendar Gregorian.

`captureTemporalContext(timeZone, locale)` builds the context from the host's `Intl` data. Zone offsets are sampled
daily and each change located by bisection, so two changes less than a day apart that cancel each other out are not
seen. Where the host's `Temporal` lists the zone's transitions, the samples read that list instead of formatting each
day, which gives the same rules; a host without a usable list is scanned with `Intl.DateTimeFormat`. Fresh-session
creation rejects a malformed context with `RangeError`. Without a context a session uses UTC and locale-neutral text such as
`2026-10-04 18:30`.

Each capture records a context, the UTC wall clock (or `null` when the host supplied none), its boundary scene time,
and the session's next event sequence when it was recorded. Session start records the first capture at
`initialSessionTimeMs`. When the player continues a restored session, the host records the capture with the session's
`recordContinueCapture({ wallClockMs, temporalContext? })`, which executes nothing, and then runs the session before
the scene clock resumes; this recorded input takes effect at the saved `observedSessionTimeMs`, and a new context may
be omitted to keep the earlier one. The Playroom's `continuePlayerRuntimeSession` does both, with a context, and runs
only after a capture it recorded. Restore itself records nothing.

- Execution at scene time `t` uses the last capture whose boundary is not later than `t`, so saved catch-up before the
  boundary keeps the earlier capture and execution from the boundary on uses the new one.
- `getAbsoluteDateTime()` is the capture's wall clock plus the scene time since its boundary, rounded to whole
  milliseconds; it never goes backwards within one capture. `getDate()`, `getTime()`, and `getDateTime()` read that moment through the
  capture's zone. Without a clock they fail with `TSR064`.
- `recordContinueCapture({ sleptMs })` records that the wall clock ran on by so many whole milliseconds while scene time
  stood still, as while the device sleeps: a capture at the observed time, `sleptMs` later than the one in force gives
  and in its context, so the moment never goes backwards. A session without a clock records nothing.
- Interaction buttons keep the presentation they were shown with, the capture in force at the interaction's
  `createdAtMs` among those recorded before its request event.
- A capture replaces the previous one only when nothing happened in between. Recording a capture drops captures no
  open interaction, current execution, or saved catch-up can use any more.

The Playroom resolves the host's account setting, else the browser's zone and language, and then reads `Date.now()`,
when Start creates a session and again at Continue. In between it compares, at each observation, how far `Date.now()`
is ahead of `performance.now()` with how far it was when the session's moment last followed. From one second, the
smallest part of a time that a Tease shows, it sends the difference with the observation as `sleptMs`, which counts as
followed once the engine recorded it. A device clock set ahead is followed in the same way; one set back is not, as
the moment never goes backwards, and the next sleep first makes up for it.
