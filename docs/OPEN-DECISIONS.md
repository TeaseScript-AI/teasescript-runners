# Current open decisions

This file contains unresolved product, language, runtime, architecture, security, and compatibility choices only.
Accepted decisions belong in accepted ADRs or specifications; current implementation contracts belong in topic
documents; owner-selected release-stage placement and open roadmap outcomes belong in the release roadmap; concrete
execution work belongs in GitHub issues.

A listed question is not accepted direction. Its linked accepted or current sources constrain the decision without
deciding the remaining choice.

Related active planning is retained in
[`planning/TIMER-AND-RECOVERY-FOLLOW-UPS.md`](planning/TIMER-AND-RECOVERY-FOLLOW-UPS.md) and
[`planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md`](planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md).
Those files are non-authoritative owner-selected direction and do not decide the questions below.

## Runtime hardening and evolution

Current constraints: [`runtime/`](runtime/README.md), [`ARCHITECTURE.md`](ARCHITECTURE.md),
[ADR 0015](decisions/0015-serializable-runtime-architecture.md),
[ADR 0016](decisions/0016-resumable-pending-action-runtime-contract.md), and
[ADR 0017](decisions/0017-engine-primitives-and-standard-library-boundary.md).

- Exact package/source identity binding for browser checkpoints.
- Migration and compatibility policy across plan, snapshot, checkpoint, engine, Standard Library, and package
  versions. One case is decided: a session kept from before the switch to generated JavaScript is refused
  ([ADR 0027](decisions/0027-generated-javascript-runtime-choices.md#5-sessions-kept-from-before-the-switch)); the
  general policy stays open.
- Checkpoint frequency where a server keeps the session, incremental persistence policy, and evidence-based performance
  thresholds. When the browser keeps it is settled for now:
  [Session start and user activation](ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md#session-start-and-user-activation).
- Representation and optimization policy for large immutable or deep-copied values while preserving accepted value
  semantics.
- Host/global representation for future opaque engine references beyond speakers.
- Server-versus-browser authoritative checkpoint ownership and conflict resolution.
- Engine primitive contracts for deferred layered-scene and camera capabilities beyond the specification §22 playback
  foundation, under ADR 0017.
- Serializable lowering or engine-managed continuation representation for resumable library workflows not covered by
  ADR 0018's full-lowering choice.
- Recovery and missed-event ordering for absolute scheduled events/deadlines, including local/offline versus
  server-backed authority and cross-device persistence.
- Exact recovery-frontier mechanics for non-restorable custom presentation, including checkpoint selection and optional
  advanced reconstruction/snapshot support.
- Exact durable external-effect protocol across recovery boundaries: effect identity, ownership/release authority,
  transactional checkpoint/effect commit, reservation/lease lifecycle, idempotency, and cleanup behavior.
- Optional author-defined recovery points beyond automatic recovery frontiers, including rollback scope and treatment of
  irreversible external effects.
- **Published compiled delivery:** how the public host publishes, stores and delivers a compiled Tease. The owner
  prefers to send it compiled, so that the player's browser need not compile it (2026-11-14). It carries the generated
  module and not the plan, which is compile-time data and does not belong in the browser or the runtime
  ([ADR 0028](decisions/0028-generated-javascript-execution.md) points 1 and 2; owner, 2026-12-08; not built: #6047).
  The research of around 2026-11-04 (Brotli, with gzip as fallback, under immutable, cached URLs) measured the plan as
  JSON, and then paused. The owner's direction for published versions is wish W-063.
  [ADR 0010](decisions/0010-package-network-policy.md) serves published media from platform storage.

## Language, Standard Library, and modules

Current constraints: [`TEASESCRIPT.md`](TEASESCRIPT.md), [`LIBRARIES.md`](LIBRARIES.md), the
[accepted V30 syntax baseline](specifications/accepted-syntaxes-v30.md),
[ADR 0017](decisions/0017-engine-primitives-and-standard-library-boundary.md), and
[ADR 0018](decisions/0018-first-standard-library-poc-contract.md).

- TypeScript-library import and linkage syntax from `.tease` beyond ADR 0018's automatic first-POC Standard Library
  prelude.
- Final Standard Library packaging, exact identity binding for non-lowered behavior, compatibility, migration,
  capability access, and version-selection rules.
- Declaration/editor-metadata transport for autocomplete, signatures, hover documentation, navigation, and
  diagnostics.
- Advanced Standard Library default-prelude opt-out and replacement policy after the first POC.
- Package-local and published community-library packaging, imports, moderation, compatibility, replacement mappings,
  dependency locks, transitive resolution, cycles, capability propagation, and version conflicts.
- Module cooldown and history rules (ADR 0022 decides file targets, endings, and recursion; ADR 0023 decides file
  headers and tagged selection).

- Detailed interaction result objects, including the author-facing option that selects them.
- Compatibility mapping, names, and option shapes that expose the accepted V30 parenthesized input/choice options
  and custom compact `askChoice` field hints without changing their accepted behavior.
- Advanced accessibility override field for Standard UI and custom UI.
- Deterministic speaker-aware typing-indicator syntax, formula, defaults, checkpoint state, and relation to smart
  autoplay.
- Constrained LLM interpretation contract and author-facing options for natural-language numbers and non-exact choice
  answers.
- Generalized elapsed-duration range precision and locale-aware duration presentation beyond the implemented slice.
- Final scheduled-event author syntax and object/handle API under specification §36.
- The time features that [ADR 0026](decisions/0026-unified-time-semantics.md#not-decided) leaves open: anchored
  conversion with explicit zones, duration asks, and `waitUntil`.

## Editor and authoring

Current constraints: [`CODE-EDITOR.md`](CODE-EDITOR.md), [`ARCHITECTURE.md`](ARCHITECTURE.md), and
[ADR 0020](decisions/0020-vue-3-production-browser-ui.md).

- Final Monaco feature selection, worker loading, code splitting, and production bundle-size policy.
- Final beginner and advanced authoring modes, workspace layout, project/file navigation, and mobile-browser support.
- Whether editor-neutral tooling later gains CLI, LSP, or IDE consumers and the smallest stable adapter boundary they
  require.
- Source storage, version history, Git-backed workflows, collaboration, conflict resolution, and Laravel persistence.
  Decided (owner, 2026-12-23): scripts are public, and only a draft can be private
  ([`DATA-AND-API.md`](DATA-AND-API.md)).
- Final package/import/library linkage and metadata transport.

## Playroom and interactions

Current constraints: [`runtime/`](runtime/README.md), [`SECURITY.md`](SECURITY.md),
[`ui/PLAYROOM-UI.md`](ui/PLAYROOM-UI.md),
[ADR 0010](decisions/0010-package-network-policy.md),
[ADR 0012](decisions/0012-custom-view-capability.md),
[ADR 0016](decisions/0016-resumable-pending-action-runtime-contract.md), and
[ADR 0018](decisions/0018-first-standard-library-poc-contract.md). Owner-selected release-stage design outcomes
remain in the [`release roadmap`](planning/RELEASE-ROADMAP.md).

- Exact Playroom presentation for absolute deadlines and long/upcoming scheduled events; see specification §36 and
  [`planning/TIMER-AND-RECOVERY-FOLLOW-UPS.md`](planning/TIMER-AND-RECOVERY-FOLLOW-UPS.md).
- Cross-origin parent/Playroom message schemas, capability negotiation, sandbox flags, and Content Security Policy.
- Advanced timeout, cancellation, and recovery policies beyond ADR 0018's mandatory basic interactions and the
  media playback contract in [`runtime/TIME-AND-MEDIA.md`](runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback).
- Stable text-output target handles beyond the first Standard chat target.
- Exact author-facing theme schema/registration API.
  `ui/playroom-ui/LAYOUT-INPUT-AND-THEMES.md` fixes the default light/dark theme intents,
  precedence, standalone/light/dark theme semantics, missing-variant fallback, and the no-arbitrary-CSS boundary.
- The names and the stored form of a speaker's default button background colour and of a call's setting that colours all
  its buttons (#4819). Decided (owner, 2026-11-29): buttons take the active speaker's colour by default, and a call can
  colour all of its buttons at once, for `askChoice`, `askChoices`, `showButton`, `showPermanentButton` and `askForm`,
  not for the composer asks; a single button's own colour always wins.
- Remaining Standard Playroom accessibility policy beyond ADR 0018's accepted accessible-name/input rules, including
  minimum control sizing, contrast thresholds, and browser/platform responsibility.
- Playroom UI preference persistence beyond Playroom Settings: which panel/tool/theme/media-fit/text-display preferences
  survive reload or session changes, and whether account settings take over or synchronize the browser-local Playroom
  Settings that `ui/playroom-ui/OPEN-TOOLS-AND-CHANGE-SETTINGS.md` already keeps across reloads.
- Exact developer-facing declaration for a Playroom-generated Standard tool that combines a title, ordered static
  content, and typed controls such as toggles, numeric/text fields, and selects, including value binding, updates,
  submission, persistence, accessibility metadata, and the boundary with fully custom tools.
- Exact Standard/runtime API, data shapes, persistence binding, names, and author syntax for the owner-resolved
  long-lived control family; runtime semantics are maintained in `runtime/INTERACTIONS.md` and presentation in
  `ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md`.
- Exact custom-view registration/lifecycle API, typed input/event/result schemas, author syntax, surface isolation
  (including optional Shadow DOM), and reconstructible-state declaration/validation; ADR 0012 fixes capability
  semantics.
- Involved-speaker and conversation metadata for one visible chat with selectively separated future LLM contexts.
- The microphone's device switching and failure recovery (the camera's are built), and for both quality negotiation,
  reload and restore, and simultaneous-device policy; the host site's device grant and the permission and lifecycle
  model are accepted in [`SECURITY.md`](SECURITY.md). A Tease declares no capabilities: they follow from its TeaseScript
  and its libraries ([ADR 0030](decisions/0030-capabilities-follow-from-teasescript.md), once #5969 builds it).
- The public advanced-TypeScript media surface for arbitrary local image, video, and audio processing, author-facing
  recording APIs and results, how authors request recording composition (it is explicit; see `SECURITY.md`), and
  explicit session-media deletion. The Playroom capture foundation's shapes are implementation details, not this API;
  ephemeral handles are not restored after reload (ADR 0017).
- Captured-media quotas and reclamation timing; captured media stored on a server, and how the player consents to it
  ([`SECURITY.md`](SECURITY.md)). Saved-reference durability is accepted in the specification (§33); a kept session
  stores and restores the photos only it uses (`ui/playroom-ui/START-RESUME-AND-END-A-SESSION.md`), and a session import
  refuses a reference this browser holds with other media (`DATA-AND-API.md`).
- Motion detection, sampling, camera resource limits, and scene ownership.
- User control of media playback: whether players may seek, pause, or skip script media, whether authors can allow or
  forbid it per media, and its Playroom UI. The Playroom currently offers no media controls; accepted controls would enter
  the runtime as typed host input like script seeks
  ([`runtime/TIME-AND-MEDIA.md`](runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback)).
- Layered-scene media (backgrounds, overlays, blur, drawings, transitions) and its reconciliation with the Stage image
  model of specification §22.
- Persistent media identity, labels, timestamps, retrieval, privacy, retention, encryption, export, and quotas.
- Exact PWA offline, storage, cache, and update lifecycle under
  [ADR 0001](decisions/0001-browser-first.md): asset/media/data boundaries, offline session continuity, navigation
  fallback, and activation of a downloaded application version without replacing an active session mid-run.
- Browser-helper boundary for files, toys, camera, offline behavior, and OS capabilities.
- Time-integrity logging thresholds and whether a future typed anomaly hook is script-visible.

## Debugger and simulation

Current constraints: [`DEBUGGER.md`](DEBUGGER.md), [`runtime/`](runtime/README.md), and
[`DATA-AND-API.md`](DATA-AND-API.md).

- Player/developer debugger enablement, authorization, and history marking.
- Server test/simulation namespaces and external-effect behavior for disposable active-debug forks.

## Platform and continuous personalities

Current constraints: [`DATA-AND-API.md`](DATA-AND-API.md),
[`CONTINUOUS-PERSONALITIES.md`](CONTINUOUS-PERSONALITIES.md),
[`LLM-INTEGRATION.md`](LLM-INTEGRATION.md), and [`SECURITY.md`](SECURITY.md).

- Whether the backend is Laravel in Rust or in Go.
- Whether the forum is Discourse, the owner's choice so far (2026-12-24), and how it goes with Laravel's part.
- Exact platform/API schemas plus persistence and conflict rules for accepted account, toy, history, lock, global-data,
  and checkpoint capabilities.
- Persistent scheduler missed-event behavior, quotas, deduplication, concurrency, and execution location.
- Continuous-personality lifecycle, assignments, reports, permissions, statuses, and reconnect behavior.
- Speaker/personality relationships, dynamic LLM prompt assembly, transcript filtering, memory, summaries, and context
  isolation.
- Publishing, signing, versioning, moderation, and legacy importer contracts. What the owner decided for publishing
  stands in [ADR 0043](decisions/0043-the-version-of-a-tease-and-old-saves.md) (versions and old saves) and
  [ADR 0022](decisions/0022-multi-file-scripts.md) §4.5 (a story that is not finished).

## Expression evaluation

Current proposal sources: [ADR 0004](decisions/0004-expression-engine.md) and
[`MATH-EXPRESSIONS.md`](MATH-EXPRESSIONS.md).

- Whether the accepted measurement units are built in TeaseScript's own code or through a restricted math.js:
  [#7577](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/7577).
