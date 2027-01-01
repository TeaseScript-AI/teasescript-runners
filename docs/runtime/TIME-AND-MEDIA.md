# Runtime time and media

Timers and scene time, permanent buttons, Stage image and media playback, camera capture, and camera views. The
[overview](README.md) says which runtime document decides each question.

## Timers and scene time

Timers and `wait` measure Playroom-executed scene time on the persisted session coordinate. The engine never reads a
clock. A live Playroom maps a monotonic clock onto the session coordinate and submits explicit observations at the
next deadline or timeline event of running media, before input continues the script, before a keep, an export or
Debug's first rewind Back takes the session as it is now, when the page's visibility changes, and on `pagehide`; while
media only play on, or a repeat with no event begins its next pass, it observes nothing. Callbacks
are only observation opportunities, so a throttled background callback catches up rather than losing elapsed time,
and visibility changes never pause time. The Playroom catches up a late observation without media progress or a sleep
on a copy of the session, in ordinary observations at each next timed event and then at the observed time, and gives the
browser a turn after each task of them. The session shows nothing of it until it adopts the copy in one publication, with the
result of one observation; any operation on the session meanwhile, such as input, drops the copy, and the session
observes in one go. An observation close to its next event, and every observation while the Playroom requests value
tracing or random-draw control ([what Debug offers today](../DEBUGGER.md#playroom-debug)), is one observation.
When restored execution resumes, the Playroom rebases its clock on the saved
`observedSessionTimeMs`: new observations are `savedObservedSessionTimeMs + monotonicDeltaSinceResume`, while held
catch-up continues from the saved `currentSessionTimeMs`. After a page reload, the explicit Continue of
[Session start and user activation](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation)
precedes that resumption, so
waiting for Continue does not consume scene or playback time. The gap while no Playroom ran, including a device handoff,
therefore does not consume timer time; a timer continues with its saved remaining time.

While a device sleeps, scene time stands still where the browser's running clock does (a phone, a Mac or Linux laptop;
on Windows it runs on), and waits and timers with it. A locked phone is awake part of the time, and scene time runs
then. The Playroom's next observation moves the session's
[moment](HOST-INTEGRATION.md#date-and-time-context) on by the time slept before anything else runs. Browsers freeze a
hidden page, Chrome on Android after about a minute, so work that comes due while the phone is still awake is often
observed only on the return, after a sleep. Which came first is then not known: its block reads a moment too late by
that sleep, but none past the device's clock unless that was set back, so a time lock it makes does not open early.

Absolute wall-clock deadlines belong to future scheduled events, not to timers.
Presentation refresh cadence does not impose a minimum timer duration.

Scene time, deadlines, a timer's running state, media samples and positions, and a reported media length keep what was
measured. A duration a script reads is made whole where it is read
([V30 §35](../specifications/accepted-syntaxes-v30.md#35-date-time-and-durations)): a timer's `remaining`, `elapsed` and
`repeatDuration`, a medium's `position`, `elapsed`, `remaining` and `duration`, a button's or popup's elapsed result,
and a difference of two absolute moments. Each is its measured value made whole, so reads need not add up. Within the
last half millisecond a running timer reads `remaining` 0. At an exact half millisecond, its `elapsed` and `remaining`
both round up, so they add up to one more than its round. A medium's `position` and `remaining` can likewise add up to
one more than its `duration`. A click within the last half millisecond before a button's timeout returns the timeout,
as a timeout does. A number and a unit written apart, as in `wait x ms`, are made whole after the number's sign is
checked. A wait or one-shot timer made 0 takes the path of a written 0. A repeating round, a timeout, a repeat budget
or a media range that becomes 0 or empty is refused with the message of a written 0. A repeating timer's split round,
the number before its unit, that is not 0 but rounds to 0 shows its amount in milliseconds with the note that it rounds
to 0 seconds. A host's value and a stored value are made whole when admitted, and of set members that become equal the
first stays. A media cue or playback limit can still miss a coincidence when sub-millisecond inputs or computed script
amounts are made whole, or when binary sums and differences use fractional timeline values such as a duration reported
by the host.

Debug's time controls ([`player/README.md`](../../player/README.md#development-only-behavior)) jump scene time forward
without an engine mode. A jump first observes the time that really elapsed, then submits one
ordinary observation at each next timed event up to its target: the earliest Playroom deadline or media timeline event,
with running loaded media reported as playing on at 1× from their last sample. Rounds of a repeating timer without an
expiry block and passes of repeating media without cues run nothing, so they are passed within one observation, as
silent catch-up passes them; such media stop a jump only at their end. Blocks, timeouts, and continuations
therefore run in scene-time order, and a block's change to playback or its `save`, `delete`, or `takePhoto()` applies
before later events; the jump waits while such a host answer is pending. The Playroom then seeks its media elements to
the reported playhead and rebases its clock on the new observed time. A session with jumps is an ordinary session:
`getAbsoluteDateTime()` differences and elapsed results include the jumped time, and checkpoints record no jump.

A Debug statement stop of generated code ([Playroom Debug](../DEBUGGER.md#playroom-debug)) holds execution, not time: an observation
there is recorded, samples included, and settles nothing until Step or Run releases the stop, after which its statement
runs at the scene time it was reached and catch-up spends the observed time as on any other release. The Playroom catches up a
debug build's session on no copy: a late observation reaches it whole. A time jump at a stop is refused, the session
unchanged.

A blocking `timer` is a foreground `delay` like `wait`, with its presentation (`visible`, `mystery`, or `hidden`) and
evaluated label. An asynchronous timer is a background action of kind `timer`: it allocates an action ID and emits
`actionRequested` when started and `actionCompleted` when it finishes naturally or through `stop()`; script-end and
`exit` cleanup stop remaining timers without individual completion events. No Playroom completion can target
it, so its settlement is not retained as `lastSettlement`. The action holds the timer record: state, presentation,
label, repeat configuration, current-round length, and either its deadline (running) or remaining time (paused), plus
accumulated elapsed time. A finished or stopped timer moves to `settledTimers` with only what a handle still reads (its
state, presentation, label, `repeatDuration`, and elapsed time) and whether it persists, which a transfer needs for its
queued blocks. `settledTimers` keeps only the records that an opaque handle (`{ kind: "timerHandle", timerId }`) or a
queued or running expiry block of the timer still reaches.
Every public operation drops the others before it returns, with the search and cost bound described for settled media
([Stage image and media playback](#stage-image-and-media-playback)). `nextTimerId` allocates handle IDs.

`observeTime` processes due work globally by `(scene time, phase, action ID)`: foreground delays and reading times,
the timeout of the presented button, timer rounds, and media timeline events (see [Stage image and media playback](#stage-image-and-media-playback)).
`runtimeTimedWork(view)` lists that work for a session view with its deadlines, so a host knows when to observe next;
a media event appears there only once reported progress reached it.
A round that expires naturally ends at its deadline and a repeating timer starts its next round there, drawing a
repeating range from the session RNG; `remaining` reaching zero ends the round at the current scene time, as does
pausing a round that is already due. An expired round with an expiry block is queued in `pendingTimerHandlers` in due
order; consecutive expiries of one timer share an entry with a count. A
fixed-length repeating timer computes each round's deadline from an anchor as
`anchor + (anchoredRounds + 1) * repeatDuration` instead of accumulating it, so every observation schedule yields the
same deadlines. Silent rounds of a handler-free timer settle as if each expired on time; the current implementation
skips them arithmetically up to the next other due work instead of expiring them one by one. Rounds shorter than the
deadline's numeric resolution may end at the same time; an anchored timer finishes only when its round index is
exhausted or its next deadline leaves the session range. A script change to the current round (`pause`, `resume`,
`remaining`, or `repeatDuration`) starts a new anchor at the next full round. Observations after a runtime failure
record the observed time but settle no further work.

An observation records `observedSessionTimeMs`; `currentSessionTimeMs` is the scene time at which execution stands.
Due work settles one deadline at a time, advancing scene time to each. Whenever the script or an expiry block can
execute, catch-up pauses with scene time at the moment that work became due: the script continues after a `wait` or
reading time at its deadline, a block starts at its expiry's deadline, and catch-up continues toward the observed time
once execution waits or ends. Every delay, pacing-gate, timer, and media settlement records the scene time at which it
happened: a time-driven settlement records its deadline, and a skipped reading time records the current scene time. A
late observation therefore gives the same output, events, and snapshot as observing every deadline on time: a block
can `stop()` a later timer before it expires, and a timer it starts orders by its own deadline.

Time reaches waits and timers only through `observeTime`; a Playroom cannot complete them. Host input (an interaction
answer, a pacing skip or a button's click) happens at the observed time, so `completeAction` returns `executionPending`
without changing anything while scene time is behind the observed time or a due expiry block can run; a click behind a
storage write is taken instead ([Permanent buttons](#permanent-buttons)). A storage write acknowledgement
is the exception: it is accepted at the current scene time (see [Script storage](VALUES-AND-STORAGE.md#script-storage)), as is a debugging tool's
storage edit. The Playroom then runs the engine
and retries with the same action ID; if a block ended or replaced that action, the retry reports it as no longer
active. A failed session accepts no host input: such a request is `invalidPayload`, and Playrooms schedule no further
observation for it.

Expiry blocks compile to parameterless handler regions. A handler of the plan with `higherLevel` is a block of the
higher level, which `priorityInterrupt: true` gives it, every other one basic (#8508). A runtime entry starts a queued
block before executing the next instruction, including from `waiting`; as only a wait or a line's own effect queues one,
none comes between two other lines
([ADR 0016](../decisions/0016-resumable-pending-action-runtime-contract.md#where-other-code-runs)). While no block
runs, the oldest of the higher level goes first, else the oldest; while a basic one runs, the oldest of the higher
level. None starts while one of the higher level runs, a single-instruction commit window is open (an interaction result handoff or a settled terminal action), or
a host step is pending: a storage write, capture, file store, or lock `work` step. Two blocks of different levels due
at the same moment have two orders (#8781). The blocks of one sound that are due together, all of one level, are queued
together. Any other due work is settled one piece at a time, in the order below, and a queued block that may start does
so before the next piece: a basic timer due first runs to its first wait before a higher timer, or a higher block of a
sound, that is due with it, and can still stop that one. Where neither
could start when it was due, as under a running higher block, both are queued by the time one can, and the higher one
goes first. Within a level the due order stands. The block runs in an interrupt call frame that saves the interrupted
position, temporaries, scope and loop depth, the scene time the block started (`startedAtMs`), and the interrupted
foreground delay, interaction, reading time, media wait, or lock `ask` step. An interrupt frame is not an author call,
so `maxCallDepth` does not hold it back.

The suspended foreground action is inert: a completion for it returns `suspendedAction` without mutation. It also stands
still (preempt and resume, owner decision on #829, 2026-10-11): it is no due work while the block runs. Its request's
rule checks the deadline it resumes with first, where that is later than the return: one past the scene-time limit fails
the session at the block's return, the block's frame gone, with the request's `TSR050` (`TSR052` for a form) and message
at the action's file and line.
A delay or reading time moves its `createdAtMs` and `deadlineMs` forward by the time the block ran, so a blocking
timer's visible countdown stops meanwhile; an interaction adds that time to `pausedMs`, which its timeout
(`createdAtMs + pausedMs + timeoutMs`) and a button's or popup's elapsed result leave out. Only a media wait keeps
watching its media: when the media ends or loads during the block, the wait settles then and publishes
`actionCompleted` without replacing `lastSettlement`, and its continuation runs once the block returns. Asynchronous
timers and media keep running throughout.

Blocks of one level never interrupt each other, so a repeating timer whose block takes at least as long as its period
has its next round due whenever the block returns, and while that repeats the interrupted path cannot continue (owner
decision, 2026-10-12). Developer warning `TSW018` reports this once per timer: when a still-active timer's block returns
normally after a whole round of that timer ran out at its deadline inside the block. Its message names the timer
statement and that round's length, and for a timer of the higher level that basic buttons do nothing meanwhile. A round
is inside the block when it began at a round end during the block, or, for
the round running as the block starts, when the expiry that queued the block began it. Rounds that another block held
back, the round running as a held-back block starts, a round that the script ends through `remaining` or `pause()`, and
a block left by `goto`, `end`, or `exit` do not count, nor does a round in which a block of the higher level ran over
this one for any time. Engine order and stored times decide this, without arithmetic on lengths.
The interrupt frame keeps whether its timer's current round is inside it (`currentRoundInBlock`) and the length of the
last whole round (`endedRoundMs`), and the active timer record whether the warning was reported (`overrunReported`), so
a restored session reports it at the same return, once.

`stop()` on an active timer cancels its unstarted queued blocks; on a finished timer it cancels only those blocks, and
the timer stays finished; on a stopped timer, which has none, it does nothing. None of these warns.
`exit` inside a block halts the session and discards the interrupted action. A `goto` inside a block, or in a function
it calls, also discards the interrupted action, without a settlement, and continues at its label. `exit` stops every
timer and drops queued blocks. A timer records the root of the activation that started it (`rootScopeId`); a transfer
that leaves an activation (a `goto` from it, its `end`, or a block's `goto` that abandons it) stops that activation's
non-persistent timers, with a `stopped` settlement each, and drops their queued blocks and those of its finished
non-persistent timers. A `call` stops nothing; persistent timers and their queued blocks stay. A failed session clears
its foreground action.

## Permanent buttons

Author-facing behavior is defined in specification
[§28](../specifications/accepted-syntaxes-v30.md#28-permanent-buttons). A shown button is a background action of kind
`permanentButton` ([ADR 0016](../decisions/0016-resumable-pending-action-runtime-contract.md)): `showPermanentButton`
evaluates its text, then its `background:`, makes the button as every command does (`buttonValues`), allocates an
action ID and a button ID (`nextPermanentButtonId`), emits `actionRequested`, and continues; as a value it gives the
handle `{ kind: "permanentButtonHandle", buttonId }`. The action holds the button record: `buttonId`, `text`,
`background` where the script gives one, `persist`, its block's parameterless handler region
(`handler: "button"`), and the root of the activation that showed it (`rootScopeId`), in which the block runs. Shown
buttons keep creation order. `button.remove()`, and a transfer that leaves the activation of a non-persistent
button as it stops a non-persistent timer, settle the action with an `actionCompleted` `removed` settlement that is not
retained as `lastSettlement` and drop its admitted or queued click; removing a removed button does nothing. `exit` clears every
button and admitted click without events.

When the player clicks a button, the Playroom submits that click through its build's session (`pressPermanentButton`);
`completeAction` cannot target it. A click is host input at the observed time while the session waits. It is
`executionPending` while the script runs, a due block can run, or scene time is behind the observed time while nothing
holds it; `busy` while the button's click is admitted or queued or its block runs; `removedButton` for an issued ID that
is no longer shown;
`unknownButton` for an unissued one; and `invalidPayload` for a malformed ID or a failed session. These change nothing.
A `pressed` click publishes `permanentButtonPressed`; unless it is admitted (below), it joins the end of
`pendingTimerHandlers` due at the current scene time (`{ buttonId, handlerFunctionId, rootScopeId, dueAtMs, count: 1 }`).
Its block then starts like a timer expiry
block, under the interrupt, suspension, return, `goto`, and `exit` rules of
[Timers and scene time](#timers-and-scene-time); its interrupt frame records `buttonId`. The block of a button removed
meanwhile finishes. `permanentButtonProjection` gives the shown buttons in creation order with `buttonId`, `text`,
`background`, and `busy`.

A storage write holds catch-up behind a queued block (`timerHandlerHoldsCatchUp`), so a click after a later observation
would come before work the scene has not reached (#3708). Such a click, and any click while clicks wait so, is
admitted instead: `pressed` and `permanentButtonPressed` at once, it joins the end of `admittedPresses` as
`{ buttonId, observedAtMs }`, the observed time. Catch-up settles the work due by that time first, work due at it
included, then reaches it and queues the click's block there, before the next admitted click and before any later work;
its silent rounds and passes stop there too. A removal or an `exit` before then drops the click. The Playroom shows a
button inactive from its click until the reply, after which the runtime's `busy` holds.

## Stage image and media playback

Author-facing behavior is defined in specification
[§22](../specifications/accepted-syntaxes-v30.md#22-stage-image-audio-and-video). This section defines the runtime
contract that Playrooms and hosts rely on.

**State.** `stageImage` holds the persistent Stage image reference or `null`. Each play creates a background `media`
action (ADR 0016 identity, request event, creation time) holding a media record; the script-visible handle
`{ kind: "mediaHandle", mediaId }` refers to that record. Finished and stopped media move to `settledMedia` with only
what a handle still reads: the source, state, duration, volume, and the position and elapsed time where playback ended.
`settledMedia` keeps only the records that something can still read: a handle in the roots that runtime identities
are read from ([Message handles](INTERACTIONS.md#message-handles)), or a queued or running cue block of
the media, which sees its own handle. Before it returns, every
public operation drops the other records, as it does for messages; no handle to such media can appear again, so
where an operation boundary falls does not change the state. The search
walks the roots side by side and stops once it has reached every record, so its work grows with how far it must walk in
root order to reach the last kept record, not with the values after it: a record whose only handle comes after many
unrelated roots, or lies deep in a large value, costs that walk on every operation, as message records do. `nextMediaId`
issues IDs. A media settlement publishes `actionCompleted` and, like a timer settlement, is not retained as
`lastSettlement`. At most one video is active; a new video, `showImage`, or `hideImage` stops it.

**Waiting and load.** A play first waits in a foreground `mediaPlayback` action: an async play until the Playroom's load
report, a blocking play until the media finishes, stops, or fails. The wait settles through runtime work, never
through `completeAction`; its settlement is retained like a delay's, it may be a terminal action, and an interrupt
block may suspend it. A `null` file plays nothing and creates no wait. The Playroom reports the initial load result of
each active unloaded media with `reportMediaLoad(plan, snapshot, mediaId, report)`: `{ kind: "loaded", durationMs }`
records the source duration and starts the first playback segment when the effective range is non-empty; an empty
range reports `TSW013` and stops without cues or `finish`, keeping the duration readable. `{ kind: "failed",
message? }` reports `TSW013`, stops the media without cues or `finish`, and releases any wait; its handle reads `null`
for `duration` and `remaining`. After a `loaded` report, the Playroom reports at most one more: `{ kind: "failed" }` when
playback fails, as when the browser's audio output errors. It reports `TSW013` and stops the active media as a stop
does: events due before the observed time commit, cue blocks not yet started are dropped, a cue block already running
completes, the media and a blocking wait settle `stopped`, and its handle keeps the duration and reads `0` for
`remaining`. Like host input, a load result applies at the observed time: while scene time is behind it or a due block
can run, the report is `executionPending` without changing anything, and the Playroom runs the engine and retries. A
second `loaded` report, a report for settled media, and a second failure are `ignored`; unissued IDs are
`unknownMedia`, and malformed input is `invalidReport`. The runtime defines no load timeout; a Playroom that gives up
before loading reports `failed`, and one that cannot play a loaded media from its position, or to its end, reports the
playback failure (Playroom projection, below). This Playroom gives up a sound the script waits for when it
[does not play on for ten seconds](../ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation).

**Progress observations.** Playback progress enters only through validated observations:
`observeTime(plan, snapshot, nowMs, [{ mediaId, segment, progressMs }])`, where `progressMs` is the active playback
time of the current segment, excluding stalls and pauses. Each accepted report becomes a sample `(nowMs, progressMs)`;
samples must increase in time and must not decrease in progress, and reports for another segment or unknown, settled,
or unloaded media are ignored, as are reports with non-increasing times or decreasing progress; a malformed report
batch rejects the whole observation as `invalidObservation`. A running media without a report in an observation has
made no known progress, so
Playrooms report every running media on every observation. The engine interpolates only between reported samples and
never extrapolates past the latest one: a gap between reports usually means buffering, a throttled or suspended
background tab, or blocked playback, so assumed progress could fire cues for content that never played, and a
committed cue cannot be withdrawn. A late report instead places each crossing at its canonical scene time, so waiting
costs only latency. A Playroom may extrapolate for display, such as a progress bar, but reports only measured progress; only a development
time jump (see [Timers and scene time](#timers-and-scene-time)) reports 1× progress, after which the Playroom seeks its
elements to it. Every canonical timeline change starts a new segment
anchored at `(scene time, 0)`: load, pause, resume from pause, seek, stop, and Stage replacement; lifecycle no-ops and
volume changes do not. A Playroom acknowledges a new segment by reporting progress `0` when it applies it.

**Timeline events.** The engine owns passes, repeat limits, cue order, and settlement. Between samples, progress is
interpolated linearly using the exact values of the reported samples. Nonzero-progress arrivals are due at their exact
crossing rounded up to a whole millisecond, so an observation at that time has always reported them; progress zero is
reached at the segment anchor's exact time. When playback proceeds beyond a sampled position, its departure uses the
exact time of the last equal-progress sample (the right edge of a stall); otherwise it uses the rounded-up crossing.
Progress read at a scene time rounds to the nearest whole millisecond, with halves up, including at sample points; an
arrival due by that time is reached exactly. The next event is
either an arrival (the next cue point, the end of the pass, or the end of a repeat duration) due when reported
progress reaches it, or a departure (cues waiting for playback to move on from their position: at a start position
after load, seek, or a pass wrap, or at an arrival playback had reached when it paused before that arrival's turn; a
departure only before the end of the pass and with time left in any repeat duration, where such cues are otherwise an
arrival) due when playback proceeds from that position (the right edge of a stall there). `processDueWorkThrough` orders media
events with delays, pacing gates, and timers by `(scene time, phase, action ID)`, where departures have phase 1 and all
other work phase 0, and commits one event per step, so queued cue blocks hold catch-up exactly like timer expiry blocks.
Pass ends of repeating media without cues in their active range produce nothing observable; like silent timer rounds, they
settle as if each was committed on time, and the implementation skips them arithmetically up to the next other due
work. An
arrival queues every cue exactly at its point in source order and, at the end of the range, completes the pass
atomically: the next pass restarts at `startAt` with its start cues pending, or the media finishes and queues `finish`.
A repeat duration that ends mid-pass queues the cues reached there, then finishes. Every event's segment progress is
calculated from the segment's anchor (its start position, completed passes, and total playback) rather than
accumulated, so the same events produce the same values however the Playroom's samples are spaced, and the final arrival
equals `terminalProgressMs` exactly, also for fractional ranges.
As for timers, catch-up pauses whenever the script or a cue block can execute, so both behave as if every sample had
arrived on time, and every media settlement records the scene time at which it happened.

**Script operations.** Handle reads, `pause()`, seeks, and stops use the progress interpolated at current scene time,
capped at the next uncommitted arrival; at the scene time of an event they use that event's own progress, before and
after it commits. Before `pause()`, `resume()`, `stop()`, a seek, or a Stage replacement changes a segment, the
media's events due strictly before current scene time are committed; events due exactly now keep their global
catch-up order. While paused, an already-reached arrival at a range end or repeat-duration limit still commits and can
wrap or finish; other uncommitted cues at the pause position wait until playback proceeds. After a seek, a pass that
the seek completed is committed at once, also while paused, where the next pass stays paused. `stop()` and replacement
drop the media's queued, not yet started cue blocks. `stop()` also drops them, `finish` included, from media that has
finished, also through those commits; the media stays finished. A `stopAudio` instruction ends every active audio
record in media ID order, which is start order, and leaves video alone: it commits each one's events due before now
and then stops it as `stop()` does, but audio that those commits finish keeps its queued blocks, `finish` included,
where `stop()` drops them (`stopAllAudio`, `stopMediaHandle`). Neither it nor replacement touches media that had
already finished. Author-visible seek, lifecycle, cue, and handle behavior is defined in specification §22.

**Cue blocks.** Cue, compact, and `finish` blocks compile to parameterless handler regions (`handler: "media"`),
optionally with a self-handle name bound on entry to the media's handle. Their invocations share the timer expiry
queue and interrupt machinery above; interrupt frames record `mediaId` instead of `timerId`.

**Cleanup and restore.** `exit` stops all media without events and drops queued blocks; the Stage image stays. A `goto`
leaves media and their queued cue blocks running. Checkpoints carry the complete media state, including unprocessed
samples, and restore does not advance or rewrite it. Cross-device handoff is not part of this contract.

**Playroom projection.** `mediaPlaybackProjection(snapshot)` exposes each active media's identity, source, `loaded`,
state, `segment`, active range, `volume`, `playheadMs` (the source position that the reported progress reaches),
`reportedProgressMs`, `playheadPass` (the segment's passes before the one that holds `playheadMs`),
`firstPassEndProgressMs` (segment progress at the end of the segment's first pass; `null` before loading) and
`terminalProgressMs` (segment progress at which playback ends; `null` before loading or when repeating indefinitely);
`stageProjection(snapshot)` gives the Stage image and active video. Segment progress at the end of pass `n` is
`n × (endMs − startAtMs) + firstPassEndProgressMs`, the runtime's own formula, so a pass end the Playroom reports by it
is the one the runtime waits for, also after a restore or a jump. The Playroom reports the load result of unloaded
media and keeps paused media silent. It positions an element in one place (`MediaDevice`): on a new segment at
`playheadMs` with progress `0` (the first after a restore, and every segment a development jump projects, with
`reportedProgressMs`), and at each next pass at `startAtMs` with the completed pass's end progress; a position whose
progress reached `terminalProgressMs` stays silent. It pauses the element, writes a seek only to a position in the
browser's `seekable` ranges and one at a time, the latest position taking over once the one under way completed, and
takes a landing within 30 ms of its target and before both the range end and the source's end; an element that stands
exactly at its target, not seeking and not ended, with a rest to play, needs no seek. From an accepted landing the element plays
while the projection runs and stays paused while
it is paused. Progress counts from the landing: the source from the landing to the range end maps linearly onto the
progress from the position's to the pass end's, a stall reports the progress it stands at, and the pass end is
reported exactly once the element reached the range end, or at the source's end when the duration it reads is at least
the range end less 30 ms, whatever position it reads there; then the next pass begins, or playback stops at
`terminalProgressMs`. An element at
its source's end is measured, never played again from its start. A position the element cannot reach (outside its
seekable ranges, as in a file served without byte ranges, [media files](HOST-INTEGRATION.md#media-files); a landing
farther off or at the range end or the source's; a seek not completed within the Playroom's 10 s; a source that ends
more than 30 ms before its range end) fails the media once, by the playback failure report, after the progress it played; the media
stays silent. The Playroom's device measures a range's end at that end, not at a later sample, and starts a repeat's
next pass itself there or at the source's `ended`; a pass
end that finishes the media or that it could not measure, and a stall's start and end (`waiting`, then `playing`), are
observation opportunities, not settlement, so progress between two samples stays steady. Reported progress is the
natural playback of the current segment only: the
Playroom never moves a media on its own, pauses an element only to position it, for a paused projection, at the end
it settles and at a failure, and a browser-forced pause or
buffering appears as a stall. Any future user control of media playback enters the runtime as typed host input and
changes segments like the script's own controls; it is an open decision in [`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md).

## Camera capture

`takePhoto()` implements specification
[§33](../specifications/accepted-syntaxes-v30.md#33-browser-api-file-folder-and-camera-references). It is a reserved
call, not a builtin: hosts cannot inject or override it, it takes only an optional `tags:` list (`TSV020` otherwise;
[§41](../specifications/accepted-syntaxes-v30.md#image-tags) gives its validation and catalog rules), it is not a value
(`TSV028`), and it cannot run in a parameter default (`TSV032`). It lowers to a `capture` instruction whose result is handed off
through a temporary like an interaction result; plan validation rejects an unlowered `takePhoto` call.

Executing it creates a foreground `capture` action and waits. The host answers through `completeAction`:

```text
{ actionId, actionKind: "capture", payload: { kind: "captured", media: { kind: "image", reference } } }
{ actionId, actionKind: "capture", payload: { kind: "unavailable", reason } }
```

`reason` is `unconfigured`, `denied`, `notFound`, `busy`, `unsupported`, `revoked`, or `failed`. A captured reference is
accepted only when the trusted host's `ActionCompletionOptions.capturedMedia.holds(reference, "image")` vouches for it,
so a well-formed string from anywhere else never becomes a captured photo; the engine does not inspect the reference's
private spelling. An unavailable camera yields `null` and one `TSW015` developer warning, and the script continues.
A settled capture is retained as `lastSettlement`, so a repeated completion replays as `alreadySettled`. Captures are
not interrupted: a due block runs once the capture settles and
[its result is taken](../specifications/accepted-syntaxes-v30.md#expiry-blocks). They emit no transcript.

## Camera view

`showCamera [stage]`, `hideCamera`, and camera view handles implement specification
[§22](../specifications/accepted-syntaxes-v30.md#camera-view). `showCamera` lowers to a `showCamera` instruction with its
`placement` and, used as a value, a destination temporary for the handle; `hideCamera` lowers to `hideCamera`.
Executing them changes `RuntimeSnapshot.cameraView`
at once: the instruction never waits for the host, and the runtime does not know whether a camera exists. The snapshot
keeps one record for the default camera from the first `showCamera` on, so handles stay readable after `hideCamera`;
`exit` sets it hidden. A handle is `{ kind: "cameraView" }`. The Playroom shows the view whenever the restored or
current snapshot says so and it has an open session camera.
