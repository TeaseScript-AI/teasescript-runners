# Runtime

## Reading map

This map leads to the section that decides each question, also in another document; it decides nothing itself.

The runtime documents cover execution and session APIs, action completion, time, media, values, host inputs,
validation and the current formats, one topic per file. Read the section of the operation you change and the shared
boundaries it links.

- **[Execution](EXECUTION.md):** the accepted model, runtime ownership and primitive boundary, what the current runtime
  includes, files and activations, the compiler and execution entry points and their sessions, runtime defaults and
  limits, the API stability boundary, and remaining runtime work. Read it to change how a plan is compiled, entered,
  run or stepped, or what a session operation accepts.
- **[Host integration](HOST-INTEGRATION.md):** the Playroom execution adapter, the host values and
  capabilities a session is given, and the date and time context. Read it to change an adapter, a host capability, or
  the time zone, presentation and wall-clock input.
- **[Interactions](INTERACTIONS.md):** the first Standard Library runtime contract (foreground interactions, `say`
  smart autoplay and reading time, gate completion), owner-resolved future semantics, the resumable pending-action
  model, image input, forms, and message handles. Read it to change how an interaction is requested, answered, paced
  or continued, or what a message handle does.
- **[Time and media](TIME-AND-MEDIA.md):** timers and scene time, permanent buttons, Stage image and media playback,
  camera capture, and camera views. Read it to change scene time, a deadline, a time observation or interrupt, a
  button, media, or the camera.
- **[Values and storage](VALUES-AND-STORAGE.md):** script storage, the player and the player profile, globals, global
  functions and speakers, the visible text boundary, JSON and Base64 text, stored files, locks, and regexes. Read it to
  change a value, a conversion, a global, saved script data, a stored file, a lock, or a regex.
- **[Debugging](DEBUGGING.md):** controlled randomness, Debug mode, the deterministic RNG invariant, the debug trace,
  and the instruction trace. Read it to change how a host controls a random draw, Debug mode, or a trace.
- **[Formats](FORMATS.md):** the checkpoint boundary; the [save of generated code](FORMATS.md#save-of-generated-code),
  its fields and its reader's refusals; [Format evolution](FORMATS.md#format-evolution) has the current plan, snapshot
  and checkpoint revisions and when a revision rises. Read it to change what a checkpoint or a save holds, what restore
  validates, or a format revision.
- **[Error codes](ERRORS.md):** [Runtime errors](ERRORS.md#runtime-errors) has the rules for runtime error messages;
  the [catalog of runtime error codes](ERRORS.md#code-catalog) explains each code and its repair; look a failure
  up by its code.

By question:

- **Where does a script stop, and how does Continue work?** [Checkpoint boundary](FORMATS.md#checkpoint-boundary),
  [ADR 0015](../decisions/0015-serializable-runtime-architecture.md#checkpoints) and
  [ADR 0016](../decisions/0016-resumable-pending-action-runtime-contract.md); what the Playroom keeps and continues:
  [Session start and user activation](../ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation).
- **How does the Playroom load compiled code?** See the
  [playback and authoring entries](EXECUTION.md#canonical-source-to-runtime-route) and the
  [development package route](HOST-INTEGRATION.md#playroom-execution-adapter). Public delivery details remain in
  [open decisions](../OPEN-DECISIONS.md#runtime-hardening-and-evolution).
- **Who saves script data, and what do other tabs change?** [Script storage](VALUES-AND-STORAGE.md#script-storage) and
  [Script storage in the browser](../DATA-AND-API.md#script-storage-in-the-browser), other tabs included.
- **Where can Tease code run, what can it reach, and is there an inner boundary?**
  [Playroom isolation and external data](../SECURITY.md#playroom-isolation-and-external-data).
- **Which operation rules apply?** [Pending actions](INTERACTIONS.md#accepted-resumable-pending-action-model),
  [time and interrupts](TIME-AND-MEDIA.md#timers-and-scene-time), [media](TIME-AND-MEDIA.md#stage-image-and-media-playback),
  [session API](EXECUTION.md#runtime-sessions) or [Debug trace](DEBUGGING.md#debug-trace).
- **Is a choice already decided?** The topic's ADR links and the [ADR index](../decisions/README.md#index); then
  [open decisions](../OPEN-DECISIONS.md), whose entries accept no answer.
