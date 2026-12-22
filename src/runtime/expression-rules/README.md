# Expression rules

The rules generated code calls for its expressions, through the runtime library's entries (`../entries/`).

- `access.ts`: reading a property or an element.
- `assignment.ts`: the faults of an assignment to an undeclared name or to a speaker, and the checks of a call's or a
  collection's receiver.
- `bindings.ts`: which binding a name refers to, and its failures: a name declared twice, one nothing declares, and a
  top-level variable used before its `let`.
- `collections.ts`: list, set, and dict methods, and a range's `toList`.
- `draws.ts`: random functions, random elements, shuffles, and image tag queries.
- `handles.ts`: the methods and properties of timer, media, message, camera-view, and permanent-button handles.
- `speakers.ts`: speakers, the copy of the player profile, and the text a say shows.
- `storage-load.ts`: what a `load` finds under its key, and the check and repair of its default, which the runtime
  library's storage entries call too.
- `support.ts`: what the families share, such as `fault` and `USE_DEFAULT`.

## Handle methods and writes by state

What a method call or a property store does on a media, camera view or message handle in each state of its record: the
runtime library's entries (`../entries/`) call the deciding functions each table names. The members are
`HANDLE_MEMBERS`' (`src/handle-members.ts`); the author's
semantics are V30's ([media](../../../docs/specifications/accepted-syntaxes-v30.md#media-handles),
[camera view](../../../docs/specifications/accepted-syntaxes-v30.md#camera-view),
[messages](../../../docs/specifications/accepted-syntaxes-v30.md#updatable-messages)), and the media timeline's design is
in [Time and media](../../../docs/runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback). A timer's and a permanent
button's outcomes stand at `callTimer`, `assignTimerProperty` and `callPermanentButton`.

A row applies once the checks below its table pass. Every fault and warning is at the span the caller gives; a method
gives `null` and a store nothing, in every state.

### Media

Running and paused media is active (`activeMediaAction`), finished and stopped media settled. Scripts hold handles only
to loaded or settled media (`pauseMedia`'s comment, `../background/media.ts`).

| Operation | Running | Paused | Finished | Stopped | Deciding code |
| --- | --- | --- | --- | --- | --- |
| `pause()` | Starts a segment where playback has reached, then pauses. | No change. | `TSW010`; no change. | `TSW010`; no change. | `controlMedia`, `pauseMedia` |
| `resume()` | No change. | Starts a segment at the held position, then runs. | `TSW010`; no change. | `TSW010`; no change. | `controlMedia`, `resumeMedia` |
| `stop()` | Starts a segment where playback has reached, stops and settles; its queued blocks that have not started are dropped. | Stops where it holds and settles, its blocks dropped as when running. | Stays finished; its queued blocks that have not started are dropped, `finish` included. No warning. | No change, no warning. | `stopMediaHandle`, `stopMediaAction`, `stopMedia`, `dropQueuedCues` |
| Store `position` | Seeks to that source position, clamped to the active range (Seeks below). | The same seek; the media stays paused while active. | `TSW010`; no change. | `TSW010`; no change. | `storeMediaProperty`, `seekMedia`, then `drainMediaEvents` again |
| Store `remaining` | Seeks to that duration before the effective end, clamped as for `position`. | The same seek; the media stays paused while active. | `TSW010`; no change. | `TSW010`; no change. | The same, `seekMedia` taking `remaining` |
| Store `volume` | Sets the volume, with no drain and no new segment. | The same. | `TSW010`; no change. | `TSW010`; no change. | `storeMediaProperty`, `setMediaVolume` |

- **Before the state.** A method checks its name (`TSR016`) and arguments (`TSR028`, `handleMethodName`), then the
  record (`TSR053`, `handleMedia`). A store checks the record (`TSR053`), then `checkedHandleProperty`: a name it cannot
  assign, such as `duration`, `TSV037`; a value of another type `TSV041`, naming the receiver by its label, or as "this
  object" without one; a volume outside 0 through 1 `TSV037`. A `position` or `remaining` duration then fails `TSR050`
  when its milliseconds are not finite, naming "this object", and `TSR065` when it is a calendar duration
  (`exactDurationMilliseconds`). A failed check changes nothing.
- **Earlier events.** `pause()`, `resume()` and both seeks first commit the active media's timeline events due strictly
  before now (`drainMediaEvents`), and `stop()` does through `stopMediaAction`; a volume store does not. These can queue
  cue blocks and finish the media, which the operation then finds finished: `pause()`, `resume()` and a seek warn
  `TSW010`, and `stop()` drops the blocks just queued, `finish` included. So a pause or resume that changes nothing
  itself can still commit earlier events. Events due exactly now are left to catch-up, which commits those still due
  after the operation in its order: it can, for example, finish a just-paused media whose repeat duration ends now,
  while a seek away from a cue reached now replaces that cue's pending start, which then never fires.
- **Sampled progress.** When `pauseMedia`, `resumeMedia`, `seekMedia` or `stopMedia` (of loaded media) starts a segment,
  `startSegment` first commits where running media has played by now, from the Playroom's samples and never past the
  next uncommitted arrival; paused media keeps its held position. A pause or resume that changes nothing starts no
  segment and commits no sampled progress.
- **Seeks.** After that segment start, `seekMedia` moves to the clamped target and anchors the segment there: the jump
  adds nothing to `elapsed` and fires no cue it passes. Below the effective end, the cues at the target are pending and
  ordinarily fire when playback departs from it, on paused media only after `resume()`. `storeMediaProperty` then
  drains again with the arrivals due now (`includeNow`); a departure due now stays with catch-up. A seek to the
  effective end is such an arrival, also while paused: it queues the cues at the end in source order and completes the
  pass (`commitMediaEvent`), where another pass restarts at `startAt` with its start cues pending, running or paused as
  before, or the media finishes. So is a repeat duration used up by the time of the seek, running or paused: that drain
  commits an arrival at the landing (`nextArrival`), queues the cues pending there, without a departure, and finishes
  the media (`commitMediaEvent`).
- **Settlement.** Media that finishes queues its `finish` block, if it has one, after the cues of that arrival
  (`applyMediaEvent`). Finishing or stopping settles it (`settleMediaAction`): the record leaves background work keeping
  what its handle reads, the session's `sweep` hook runs (as after a finished media's `stop()`), and `actionCompleted`
  is published. A wait on that media parked under the running block then completes with its own `actionCompleted`, its
  outcome the media's end, or a failed load for a wait on the load or for media that never loaded, and its script goes
  on once the block returns normally (`releaseMediaWait`). A stop queues no `finish`. `stopAudio` (`stopAllAudio`) and
  the end of the Stage video (`stopStageVideo`) end active media as `stopMediaAction` does and leave finished media and
  its queued blocks alone, media their own drain finishes included.

### Camera views

A session has one camera view (`RuntimeSnapshot.cameraView`), shown or hidden, which every handle to it reads.

| Operation | Shown | Hidden | Deciding code |
| --- | --- | --- | --- |
| Store `placement` | The view moves to that placement; no event. | `TSW010`; the view stays hidden, its placement unchanged. | `writeCameraProperty` |

Before the state, `checkedHandleProperty`: a name it cannot assign `TSV059`, a value that is not text `TSV041` (naming
the receiver as for media), a placement other than `"window"` and `"stage"` `TSV059`. A camera view has no methods: a
call fails `TSR016` (`handleMethodName`).

### Messages

A message's record (`RuntimeSnapshot.liveMessages`) is present, or removed after `remove()`; it keeps its text either
way.

| Operation | Present | Removed | Deciding code |
| --- | --- | --- | --- |
| `remove()` | A `messageRemoved` event; the record is marked `removed: true`. | No change. | `removeMessage` |
| Store `text` | The same text: no change. Other text: parsed as markup, a `messageUpdated` event, and the record holds the new text. | `TSW010`, for the same text too; no change. | `writeMessageText` |

Before the state, a call checks its name (`TSR016`) and arguments (`TSR028`), a store its name (`TSV043`) and that the
value is text (`TSV041`, naming the receiver as for media); then both check the record (`TSR053`). The removed
message's warning advises emptying a message instead, naming the receiver by its label, or as `line` without one.
Neither starts a reading time, and a text write keeps the message's speaker, presentation and place in the
conversation.
