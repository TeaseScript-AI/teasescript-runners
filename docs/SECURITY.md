# Security boundaries

## Playground development automation

The constrained playground server has an ephemeral loopback-only development workspace API: `PUT /api/workspace/source`, `GET /api/workspace`, `POST /api/workspace/compile`, and `GET /api/workspace/result`. It emits no CORS headers, has no filesystem-write route, and preserves the static allowlist. Automation is rejected for non-loopback clients even if the static development listener is configured beyond loopback.

Source requires UTF-8 `text/plain; charset=utf-8`. Source ingestion has no repository-defined byte ceiling; the local
server buffers the upload and rejects malformed UTF-8 before storing it. Compile requests accept no body and
reject a non-empty body without buffering the complete payload. Unsupported methods/content types, malformed UTF-8,
and unsafe paths receive structured errors without stack traces. Remaining tooling guards are tracked in
[`RESOURCE-LIMITS.md`](RESOURCE-LIMITS.md). This is neither a public API nor a production backend.

## Playroom isolation and external data

**One sandbox** (Owner decision, 2026-11-14). The Playroom's iframe is the sandbox: everything inside it, its main
thread and every worker under it, is one sandbox. A Tease's own code may run anywhere inside it and may do anything
there; there is no inner boundary around a Tease's code, no separate realm per Tease and no extra worker for isolation.
The wall is between the host site and the Playroom. The host site is the gatekeeper: it decides what the Playroom gets
to see, and it does storage. The host site is not built yet; its parent page's port, which keeps a Tease's session,
saved values and photos, is ([`DATA-AND-API.md`](DATA-AND-API.md#the-parents-port)). Its Clear, export and import are
shown on the parent's own page; an import's contents are read and checked there, never taken from the frame.

**Devices are the host site's to grant** (Owner decision, 2026-11-14). The host site manages every sensitive device,
such as the camera, microphone, location, screen capture, notifications, Bluetooth and USB; the Playroom's frame gets
none of them by default. The host site asks the player for consent once, so no Tease has to ask again. When it grants a
device, it passes it to the frame (the iframe's `allow` attribute, Permissions Policy); from then on a Tease's code may
use the device however and whenever it wants, with no further limitation. The host site does not keep a device and pass
on only its results.

**We promise a player nothing that we cannot keep** (owner, 2026-12-23). Not built.

- A limit that a player sets, such as 80 % for a vibrator, reaches the library as an intention, which the library
  carries out: it can scale 0 to 100 into 0 to 80. We cannot enforce it, as a library that ignores it is not stopped, so
  we do not call it a guarantee. The control stays with the creator, who chooses the libraries.
- The Playroom has no emergency stop of ours for a device: it would fail when the connection does, and give a false
  impression of safety. A way out that does not need us, such as a spare key or the device's own off switch, is the
  player's responsibility, to be thought of beforehand.

- Run the complete Playroom and package code in a sandboxed cross-origin iframe with an origin of its own, which
  isolates it from the host site and lets the engine's Worker and the browser's database work; it need not start in a
  frame whose origin is opaque. That origin is a Playroom subdomain (a domain of its own is not ruled out) at launch or
  in the last phase of testing; until then a separate local origin is enough (owner, 2026-12-02, #2852).
- Keep main-site cookies host-only and unavailable to the Playroom.
- Validate every parent/Playroom message, checkpoint, package manifest, server response, and future integration result.
  Which tab plays a Tease is settled on the parent's origin, with its Web Locks and a `BroadcastChannel` the frame's
  origin cannot reach.
- Validate instruction plans, runtime snapshots, checkpoints, globals, and serializable values for supported shape,
  format/version, representation domains, references, control flow, and cross-state invariants before they can affect
  canonical execution. Live JavaScript input is stabilized into plain data as needed; current capture rejects accessors,
  trap failures, cycles, unsupported prototypes, non-finite numbers, and sparse or otherwise non-canonical arrays before
  detailed use. Captured arrays use an engine-owned prototype isolated from ambient numeric `Array.prototype`
  properties, and density checks require own indexes. Compiler-owned plans, and plan and checkpoint JSON that the engine
  parses itself, use complete inspect-only validation without this defensive copy; parsed arrays get the captured
  prototype first. A session of generated code checks a save whole when it restores it ([Runtime
  sessions](runtime/EXECUTION.md#runtime-sessions)). Defensive capture is correctness/robustness behavior, not by itself
  a TeaseScript content-capacity or security policy, and already validated internal representations do not need
  external-data capture merely because they share a capture or validation helper.
- A resource-based security rejection requires a concrete current cross-principal or protected-resource boundary,
  reachable influence across that boundary, and the consequence being prevented. Self-only local misuse is not
  sufficient. Generic work, node, size, or traversal-depth counters may be useful diagnostics, but they do not reject
  otherwise valid TeaseScript or structurally valid engine data without a separately justified current boundary. Future
  shared/server
  resource controls belong at the actual shared-resource or submission boundary rather than in speculative TeaseScript
  plan/snapshot/checkpoint size limits.
- Keep serializable-set validation and reconstruction linear while preserving insertion order, scalar equality, and the canonical array representation.
- Fresh-runtime global initialization consumes each already captured unique own global property once; it does not rescan previously constructed bindings.
- Detailed instruction-plan validation builds one local instruction-owner/function index. Validation work may be
  measured diagnostically, but structural validity is not conditioned on a generic validation-work budget.
- [`RESOURCE-LIMITS.md`](RESOURCE-LIMITS.md) owns resource-limit classification, coupling evidence, and follow-up routing; this security document owns the trust-boundary behavior.
- Interaction-result handoff validation is a fixed local structural check and does not add another control-flow fixed point, future-writer scan, or settlement-provenance cache.
- Package code has no unrestricted external network access; published media uses platform-managed storage/CDN.
- For a lock's time lock ([`ENCRYPTION.md`](ENCRYPTION.md#drand)) the Playroom itself, never package code, fetches drand
  quicknet beacons from four pinned relays without credentials and verifies each against the pinned chain key; a lock is
  untrusted data, and its PBKDF2 work is bounded. A password typed in a lock dialog or in `password: askPassword(...)`,
  and a key pasted in the unlock dialog, stay in the Playroom: they never reach the engine, so no kept session holds
  them, the parent's included; a password or key the script passes is a script value, kept as any value is
  ([`ENCRYPTION.md`](ENCRYPTION.md#what-is-stored-and-recorded)).
- Future external APIs use platform-managed typed integrations.
- LLM output is untrusted input and may not directly rewrite canonical state or bypass deterministic rules.
- Authored Standard-chat message markup crosses into the Playroom as validated typed blocks and spans. Angle-bracket HTML
  remains literal text, controlled style values cannot carry arbitrary CSS, and only canonical HTTP(S) targets become
  links. The Playroom renders this structure without a raw-HTML path and opens links with opener isolation. A Tease
  opens no website by itself: only the player's own press on a link does.
- The Playroom writes and reads no debug export today; it is rebuilt under #3040
  ([`DEBUGGER.md`](DEBUGGER.md#debug-export)), within these boundaries. An export is untrusted external data wherever it
  is read, and is neither encrypted nor signed. The Playroom
  writes one only on the player's request and downloads it only from the player's press, with no upload; personal
  content is off until chosen for that export. Cookies, browser credentials, storage outside the session, DOM, and host
  objects are never read; text the player entered can still contain a secret. Recognizing credentials and paths in
  free text is best effort: the export removes or leaves out what it recognizes, while the protection is the per-export
  category choice and the preview the dialog asks the player to check.
- Saved script data moves between browsers only by the player's own hand ([transfer](DATA-AND-API.md#saved-data-transfer)):
  an export stays in the browser until the player downloads or copies it, with no upload, URL, or clipboard read. It is
  neither encrypted nor signed and can contain private photos, which the Playroom says when exporting. An import is
  external data: it is decoded and validated completely, photos included, before the player confirms, writes each chosen
  script only into the storage scope it names, turns into photos only the references that script lists as its own,
  and gets media references only from the trusted media store.
- A player's private photos go to the server only with the player's consent (owner, 2026-10-04,
  [ADR 0023](decisions/0023-tags-for-scripts-and-images.md) §5). Standalone play sends none; online play, not yet built
  (#6068), sends the photos the camera takes, so that a session can go on at another device (owner, 2026-12-11). Whether
  choosing online play is that consent is open.

## Accepted pending-action boundary

ADR 0016 adds these requirements:

- Canonical `currentSessionTimeMs`, pending-action state, IDs, deadlines, continuation positions, expected result types, and `lastSettlement` remain runtime-owned.
- The Playroom may report a typed time observation or typed capability result, but may not mutate arbitrary snapshot fields, directly replace `currentSessionTimeMs`, or select a continuation.
- A time observation, including any media progress reports, is validated and applied atomically: persist `observedSessionTimeMs = max(observedSessionTimeMs, suppliedNow)` and the accepted progress samples, then settle due work toward that horizon as defined in `runtime/TIME-AND-MEDIA.md`; a malformed observation changes nothing.
- Every completion is correlated to one persisted action ID and is validated before any state mutation, result storage, event emission, RNG use, handler, or continuation.
- Completion lookup searches active foreground and background actions before matching `lastSettlement`, classifying an issued inactive ID as stale, or classifying an unissued ID as unknown.
- An older active background action may not be rejected merely because a newer action has already settled.
- Duplicate, unknown, stale, early, late, wrong-kind, and wrong-type requests produce structured outcomes and may not settle an action twice.
- Raw browser exceptions, DOM objects, `MediaStream` objects, file handles, callbacks, and other non-JSON values may not enter runtime state.
- Browser capability failures are translated into bounded typed plain data before crossing the runtime boundary.
- Clock observations are injected and validated. Local wall-clock time is not the sole authority for manipulation-sensitive or server-backed deadlines.
- Time-integrity anomalies are diagnostics, not automatic proof of cheating, until a later policy defines thresholds and script visibility.
- Restored Standard UI is reconstructed from validated canonical action payloads rather than replaying untrusted host state.

The implemented foreground-interaction boundary captures each completion request through the shared stable external-data
graph before inspecting it. The current implementation keeps separate completion/result/transcript string bytes, one
aggregate retained-definition byte budget, and option count as resource axes. Authored/materialized UI fields have no
independent per-field byte policy; each preflights against the remaining definition aggregate. Their current numeric
values are provisional Owner POC policy with the reassessment route recorded in
[`RESOURCE-LIMITS.md`](RESOURCE-LIMITS.md), not retained-capacity claims. Validation stops UTF-8 encoding after the
first applicable byte failure, uses set-based duplicate checks and bounded linear matching, and rejects unknown
persisted interaction fields so hidden data cannot bypass current validation. Rejected definitions and completions do not
truncate or partially mutate state.

The engine, not the caller, normalizes text, parses numbers, resolves choice values/text, and derives player transcript
content. Successful completion emits `actionCompleted`, preceded by `playerTranscript` for an interaction that adds a
transcript entry ([`runtime/INTERACTIONS.md`](runtime/INTERACTIONS.md#generic-foreground-interactions)); invalid or
duplicate attempts emit neither event. Interaction result destinations, speaker IDs, target, ownership, options,
settlement results, transcript text, and the single-use result handoff are validated against the immutable plan and
current snapshot. A result is atomically committed into a prepared ordinary runtime destination. Until the first
canonical consume, transfer, return, discard, or exit succeeds, the nullable handoff retains the canonical value
independently of `lastSettlement`; afterward it is removed immediately. `lastSettlement` remains bounded replay data and
is not a destination-liveness authority.

Within what the host site grants the Playroom's frame (above), browser permission is the external permission boundary
for camera and microphone. When the Playroom requests device access, the browser applies its current permission state
and may later revoke access, ask again, or fail. Other capture use, such as the microphone, is author-controlled after
the browser grants access and adds no Playroom-level permission or per-use approval. The session camera is the
selected or default camera the Playroom acquires for a session. A prepared plan's camera fact says whether the plan
contains a photo-capture or camera-view instruction, also one no run reaches; an image request (`askImage(...)`) is
neither. Start or Continue requests the session camera during the click, before ordinary TeaseScript execution begins,
when the host grants the camera capability and the plan's camera fact is not known to be false, so any browser
permission request happens there. A recovery's click reads the fact of the plan last prepared, before the replacement
connection prepares it again. If acquisition succeeds, the Playroom keeps the session camera between successful captures
and while the view is hidden; a switch or recovery may replace its stream, and a failure can leave it unavailable before
the session ends. Until the host site exists, the Playroom grants itself the camera capability on two development routes only:
the development preview's camera scenarios and, in the built Playroom outside the preview, a package address of the
development server (`/player/?package=<id>` without `dev`); on the published site the
grant stays the host site's. Direct capture such as `takePhoto()` uses only the session camera and never requests it
except to start recovery of a missing, ended, or persistently muted stream (below). A successful photo leaves the camera
open without signaling the capture moment, but a capture failure can close it. Direct capture has no Playroom indicator,
capture flash, per-photo message, preview, stop control, or per-use approval.
Separately, a script's camera view (`showCamera`,
[Playroom UI](ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md#stage-and-media-presentation)) may show
the user a live local preview of that open stream, for example before a photo; it is shown only when the script asks for
it, never captures, and showing or hiding it neither opens nor closes the camera. Native camera indicators stay on while
the stream is open, so they do not reveal individual captures. Normal session teardown, unmount, navigation, and `exit`
release the Playroom-owned camera resources. For a camera or microphone the Playroom opens itself, it owns the
underlying browser resources for revocation and cleanup, but adds no permission prompt, camera or microphone indicator,
or stop control of its own; native browser, OS, and device privacy indicators are sufficient. Complete revocation of
package-created derivatives of raw resources, such as cloned tracks, relies on the sandbox teardown or lifecycle
contract (ADR 0017). A captured-media reference grants access only when the trusted Playroom media store resolves it
within the owning package namespace, except that, once #6351 is built, a running Tease can also show a photo whose
reference it read from another Tease of the same player ([ADR 0031](decisions/0031-data-across-teases-and-players.md)
decision 2); a well-formed string, including one returned by `load`, is ordinary data. A file the player chooses for
`askImage(...)` is external data: the Playroom identifies the image type from the file's bytes and has the browser
decode it before storing it as session media, and only its reference reaches the runtime. An image request
(`askImage(...)`) offers its camera step only when it allows the camera and the browser has a camera interface
(`getUserMedia`). The step uses the session camera if that is available, also while a switch or a recovery replaces its
stream; otherwise, when the player chooses "Open camera", it requests a camera of its own, so the browser may ask
permission then. It shows its viewfinder while the player frames the photo, takes a photo only from the player's "Take
photo" or "Self-timer", and turns a camera it opened itself off again when the camera step ends. Such a camera serves
only that request, never `takePhoto()` or a script's camera view, and a photo or file reaches the runtime only through
"Use image". `takePhoto()` stays silent and uses only the session camera. When the Playroom detects that the session
camera's stream has ended or stalled, it tries to recover it while the page is visible; when the page is shown again, it
checks for a stream that ended or stayed muted in the background. Each recovery makes a few attempts at most, preferring
the chosen camera and using the browser's default if none was chosen or the chosen camera is gone. A refusal stops
recovery. If trouble keeps returning shortly after each recovery, the Playroom stops trying after a few recoveries;
showing the page again resets that limit if the camera is still marked available. A capture waits for a camera switch or
a running recovery rather than capturing from an ended stream. If the capture first finds the stream missing, ended, or
persistently muted, it may start recovery itself, so the camera indicator may come on then. A recording contains exactly
the sources the author requests; whether video includes microphone audio never depends on whether a microphone is
already open. A Tease's code may call browser capture APIs directly for a device the host site granted the frame
(above); the exact sandbox flags and frame permissions are open (below). A Tease declares no capabilities: the host site
grants the frame only the devices its TeaseScript uses and its libraries name, once the player has agreed to them
([ADR 0030](decisions/0030-capabilities-follow-from-teasescript.md), once #5969 builds it). The microphone's device
switching and failure recovery (the camera's are built: #909, #911), reload and restore, simultaneous-device policy,
captured-media retention, encryption, and persistent collections remain open; see
[`planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md`](planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md).

Exact iframe sandbox flags and frame permissions (the Playroom's screen wake lock needs `allow="screen-wake-lock"` in a
frame of another origin, and the framing page needs `interactive-widget=resizes-content`, see
[`playroom-ui/ANSWER-AND-USE-DIALOGS.md`](ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md#input-growth-focus-and-keyboard-behavior); the Playroom's engine runs in a module Worker loaded
from its own origin, which does not start in a frame whose origin is opaque (the Playroom's frame has an origin of its
own, above) and needs a CSP that allows it, such as `worker-src 'self'`; the engine's and the recovery Worker's own CSP
must have `blob:` among its script sources, since they import a Tease's module from an address they make), CSP, message
schemas, capability negotiation, signing, moderation workflows, the rest of the captured-media privacy policy, and
time-integrity policy remain to be specified.
