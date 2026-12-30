# Release roadmap

This roadmap keeps future product work visible without turning every worthwhile idea into a GitHub issue. It records
owner-selected release-stage placement and compact progress history; it does not schedule implementation or replace the
accepted sources that define architecture, syntax, behavior, or current implementation state.

Release stages describe the maturity target for the product work selected for that stage. Individual subsystems may
mature earlier or later, and a stage does not require every planned product surface to exist.

## How to use this roadmap

- The Owner or designated coordinator selects roadmap placement. Agents may propose entries or moves.
- A section is the current target stage, not a permanent deadline. Move an item earlier or later when evidence,
  priorities, dependencies, or measured constraints justify it.
- Keep entries short. Put detailed design, acceptance criteria, and implementation plans in their canonical documents
  only when they are needed.
- A roadmap item does not need a GitHub issue. Create an issue when the work becomes concrete enough for near-term
  execution.
- Roadmap placement does not by itself accept architecture, syntax, compatibility, product behavior, or an
  implementation approach.
- A checked item may remain as compact roadmap progress history. Current implementation state stays in
  `PHASE-STATUS.md`, current topic documents, and code; accepted contracts stay in their ADRs or specifications.

### Item format

Use only the optional fields that add useful information. `Outcome` is the normal minimum.

```markdown
- [ ] **Short title**
  - **Outcome:** One or two sentences describing what should become true.
  - **Trigger:** Optional condition or evidence that should cause this item to be reconsidered, moved, or started.
  - **Reference:** Optional link to an existing planning document, decision, wish, or issue when that context is useful.
```

`[ ]` means the roadmap outcome is still open; `[x]` means that outcome is complete. Do not repeat the stage inside an
item because its section already supplies it.

## POC / Foundation

**Goal:** Prove the core technical foundations: TeaseScript, compilation, deterministic execution, save/resume,
Playroom/runtime boundaries, and the development tooling needed to exercise them.

**Expectation:** The system may still be developer-oriented and incomplete. Internal APIs, formats, tooling, and
architecture may change substantially while correctness and the basic model are being proven.

- [ ] **ADR 0018 Standard Library interactions and pacing**
  - **Outcome:** Implement the accepted ADR 0018 slice end to end: `showButton`, `askText`, `askNumber`, `askChoice`,
    and `say` pacing/skip behavior, together with the matching Standard Playroom controls and editor/simulator support.
    Keep the detailed runtime state-machine and checkpoint rules in their accepted runtime sources rather than
    repeating them here.
  - **Reference:** [ADR 0018](../decisions/0018-first-standard-library-poc-contract.md),
    [`runtime/INTERACTIONS.md`](../runtime/INTERACTIONS.md#accepted-first-standard-library-runtime-contract),
    [`LIBRARIES.md`](../LIBRARIES.md), [`CODE-EDITOR.md`](../CODE-EDITOR.md), and [`DEBUGGER.md`](../DEBUGGER.md).

- [x] **Foreground and background timers**
  - **Outcome:** Authored blocking and asynchronous timers have lifecycle control, expiry interrupts, Playroom
    presentation data, and deterministic scene-time save/resume.
  - **Reference:** [Accepted timer syntax](../specifications/accepted-syntaxes-v30.md#27-timers),
    [`runtime/TIME-AND-MEDIA.md`](../runtime/TIME-AND-MEDIA.md#timers-and-scene-time), and
    [`playroom-ui/STAGE-MEDIA-AND-TIMERS.md`](../ui/playroom-ui/STAGE-MEDIA-AND-TIMERS.md#timer-presentation).

- [ ] **Constraint-based type checker (O4)**
  - **Outcome:** Valid code compiles regardless of the order in which it is written or checked; invalid code is a
    compile error at a useful place wherever the compiler can know it; no type is silently unknown (a type is known, or
    the runtime check that remains is deliberate); one mechanism holds every type rule, without repeated checking
    rounds; and the compiler is fast. The type rules the owner decided for this checker from 2026-10-19 to 2026-10-23
    are in effect since it became the compiler's one checker (#5692). A script it does not cover yet gets `TSC014`, and
    no plan unless the form stands in code that cannot run; the item stays open until none is left (#1430).
  - **Reference:** [ADR 0021](../decisions/0021-static-types.md),
    [`ARCHITECTURE.md`](../ARCHITECTURE.md#static-type-analysis), and the
    [V30 status legend](../specifications/accepted-syntaxes-v30.md#status-legend), which lists the sections that state
    those rules.

- [ ] **Written object shapes**
  - **Outcome:** A creator can write which properties an object has, which gives the compiler more to check and leaves
    less for the run.
  - **Trigger:** The first new language feature once the new type checker has landed (owner, 2026-12-25). The landing
    meant then does not come; that it is now the switch to the checker built from zero is the compiler coordinator's
    reading (#7927). Since 2026-12-29 the owner has shapes go along in principle in the round after the reviews of
    that checker's two builds, once their open questions are answered (#9369).
  - **Reference:** #3930 and [ADR 0021](../decisions/0021-static-types.md).

- [ ] **Cutover to generated JavaScript**
  - **Outcome:** Every Tease runs as the JavaScript module generated from its plan, and the interpreter is deleted.
    A package's address in the Playroom plays its generated module (#1695); the interpreter plays no page and runs
    only in tests and tools.
  - **Reference:** [ADR 0028](../decisions/0028-generated-javascript-execution.md) decision 10.

- [ ] **Playroom UI**
  - **Outcome:** Replace the technical playground presentation with a practical Playroom interface for transcript output,
    Standard interactions, timers, status/errors, and the media capabilities selected for the POC. Keep development and
    debug controls secondary to the actual Playroom experience.
  - **Reference:** [`PRODUCT.md`](../PRODUCT.md), [`DEBUGGER.md`](../DEBUGGER.md),
    [`PLAYROOM-UI.md`](../ui/PLAYROOM-UI.md), and [`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md). The Vue Playroom is the
    selected direction; its foundation landed in #418, its runtime timers in #444, Stage image/audio in #446, and the
    single-script demo on `/player/` with legacy Playroom retirement in #448.

- [ ] **Iframe development host and virtual viewport**
  - **Outcome:** Run the Playroom through a small local host shell using the product's iframe boundary without requiring a
    Laravel site. Let the host set custom viewport dimensions plus useful phone, tablet, desktop, and 4K presets, scaling
    the preview to fit the available monitor while the Playroom lays itself out against the requested viewport; keep device
    simulation logic out of the Playroom itself.
  - **Reference:** [`ARCHITECTURE.md`](../ARCHITECTURE.md), [`SECURITY.md`](../SECURITY.md), and
    [`WISHES.xml` W-041](../../WISHES.xml).

- [ ] **Browser editor and Playroom preview**
  - **Outcome:** Provide the browser authoring environment with editing, diagnostics, simulation/debugging, and a Playroom
    preview that can use the same iframe host and virtual viewport. Keep the editor and Playroom as separate components even
    when they are shown side by side.
  - **Reference:** [`CODE-EDITOR.md`](../CODE-EDITOR.md), [`DEBUGGER.md`](../DEBUGGER.md), and
    [`WISHES.xml` W-031](../../WISHES.xml).

- [ ] **Audio and video playback**
  - **Outcome:** Support real Playroom audio playback and the Stage image for the POC, including blocking and background
    use, simultaneous identified resources, and targeted lifecycle control. The video authoring API is defined with
    audio; browser video playback may follow the POC. The language/runtime foundation landed for #445 in #452 and the
    Playroom audio and Stage-image integration in #446. Keep exact media APIs and persistence details in the
    runtime/specification rather than defining them in the roadmap.
  - **Reference:** [`runtime/TIME-AND-MEDIA.md`](../runtime/TIME-AND-MEDIA.md#stage-image-and-media-playback),
    [`LIBRARIES.md`](../LIBRARIES.md), and [`WISHES.xml` W-044](../../WISHES.xml).

## Alpha

**Goal:** Turn the proven foundation into a coherent usable product slice that can be exercised meaningfully, especially
the scripting, editor/tooling, and Playroom experience selected for alpha.

**Expectation:** Selected core flows should work together well enough for sustained testing. A production
website, community platform, or every planned product feature is not required. Rough UX, missing secondary capabilities,
and breaking changes remain acceptable.

- [ ] **Debug for creators**
  - **Outcome:** A creator can debug the story, more than its code: see the variables, choose random draws, rewind, and
    see which formula and inputs gave a value such as "22 min cornertime" (owner, 2026-12-08).
  - **Reference:** #2063 and [`DEBUGGER.md`](../DEBUGGER.md).
- [ ] **Review TeaseScript syntax coherence**
  - **Outcome:** Compare author-facing syntax across the language for consistent names, modifier and argument order,
    defaults, and compact versus named forms. Record any approved corrections in the canonical syntax specification.
  - **Trigger:** Begin when timer, audio, and video syntax and representative scripts are available, before stabilizing
    author-facing syntax.
  - **Reference:** [`TEASESCRIPT.md`](../TEASESCRIPT.md) and
    [`accepted-syntaxes-v30.md`](../specifications/accepted-syntaxes-v30.md).

- [ ] **Review all author- and player-facing messages**
  - **Outcome:** Review every compiler diagnostic, runtime error, developer warning, and Playroom error or status message
    in one pass, so that each one uses plain language for non-programmers, names the problem and a concrete fix, and
    fits the product's tone. Most current message wording is not owner-approved. Record the agreed message style once in
    its canonical document and apply it consistently.
  - **Trigger:** Start after the syntax work of tracker #512 has landed, so messages for the settled syntax are reviewed
    once, and before Alpha testing with authors.
  - **Reference:** Tracker #512, the diagnostic catalog in [`DIAGNOSTICS.md`](../DIAGNOSTICS.md), and
    [`PLAYROOM-UI.md`](../ui/PLAYROOM-UI.md).

- [ ] **Cross-origin Playroom host contract**
  - **Outcome:** Define the smallest coherent production contract between the application host shell and its cross-origin
    Playroom iframe: iframe creation/lifecycle, sandbox/CSP, validated parent/Playroom messages, capability negotiation,
    selected package/session data and any later host-owned account data, checkpoint storage acknowledgement/failure,
    restore/reconnect, resize/fullscreen/navigation, protocol errors, and responsibility boundaries. When that concrete
    boundary exists, verify the contract in real browsers for the relevant startup, restore, input, navigation, and
    malformed-message paths;
    browser tests verify the contract rather than define it.
  - **Reference:** [ADR 0012](../decisions/0012-custom-view-capability.md),
    [ADR 0015](../decisions/0015-serializable-runtime-architecture.md), [`ARCHITECTURE.md`](../ARCHITECTURE.md),
    [`runtime/`](../runtime/README.md), [`SECURITY.md`](../SECURITY.md), [`TESTING.md`](../TESTING.md),
    [`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md), and [`WISHES.xml` W-041](../../WISHES.xml).

- [ ] **Look at the resource limits again for cheap raises**
  - **Outcome:** Go through the limits in [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md), such as the nesting bound of
    generated code, and raise those that a low-cost change can raise.
  - **Trigger:** Before the Beta (the switch it waited for has happened, #5692).
  - **Reference:** Owner, 2026-12-03 (#5262).

## Beta

**Goal:** Exercise the selected product scope under realistic usage and integrate the additional product surfaces needed
for broader testing and eventual release.

**Expectation:** Shift emphasis from proving concepts to reliability, usability, performance, security, browser
behavior, persistence, operational behavior, and integration. Major redesign becomes less desirable, but different
subsystems may still have different maturity levels.

- [ ] **Reassess the public TypeScript package API**
  - **Outcome:** Use actual editor, Playroom, debugger, and integration needs to decide which compiler/runtime/tooling
    exports belong in the supported package API and which should remain internal. Preserve useful consumer capabilities;
    reassessment does not presume that exports must be removed or establish a compatibility promise.
  - **Trigger:** Reconsider when representative integrated authoring, execution, and debugging workflows provide enough
    evidence of consumer needs, or earlier when preparing a package publication with compatibility commitments. Defer
    export pruning during the early editor POC.
  - **Reference:** [`DATA-AND-API.md`](../DATA-AND-API.md), [`ARCHITECTURE.md`](../ARCHITECTURE.md),
    [`CODE-EDITOR.md`](../CODE-EDITOR.md), and [`DEBUGGER.md`](../DEBUGGER.md).

- [ ] **Complete the custom-view contract**
  - **Outcome:** Complete the parts ADR 0012 leaves open: registration/lifecycle APIs, typed input/events/results,
    reconstructible-state declaration, surface isolation/optional Shadow DOM, remaining keyboard/navigation behavior,
    accessibility, preview/debug tooling, and the author-facing TypeScript/TeaseScript API. Add real-browser Playroom/host
    coverage when package custom UI is implemented.
  - **Reference:** [ADR 0012](../decisions/0012-custom-view-capability.md),
    [ADR 0015](../decisions/0015-serializable-runtime-architecture.md), [`runtime/`](../runtime/README.md),
    [`LIBRARIES.md`](../LIBRARIES.md), [`SECURITY.md`](../SECURITY.md), [`CODE-EDITOR.md`](../CODE-EDITOR.md),
    [`DEBUGGER.md`](../DEBUGGER.md), [`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md), and
    [`WISHES.xml` W-042/W-055](../../WISHES.xml).

- [ ] **Establish a runtime performance baseline and optimization plan**
  - **Outcome:** Measure representative small, normal, stress, and long-running deterministic-runtime workloads before
    selecting production optimizations. Cover throughput and latency between externally visible events, runtime/checkpoint
    size, runtime-managed identity growth (including repeated scoped speakers), clone/validation/serialization cost,
    reachability and lifetime before reclamation or garbage collection, and any justified limits for loops, recursion,
    temporaries, scopes, identities, and large values under ADR 0019. Also evaluate snapshot-clone/defensive-validation
    cost, run-until-event batching and clone avoidance, checkpoint cadence and incremental persistence, precomputed
    temporary-liveness metadata, and copy-on-write options that preserve accepted copy semantics. Before treating this
    outcome as complete, obtain Owner approval for representative workloads, reproducible measurement commands,
    acceptance thresholds, and a prioritized optimization plan; schedule individual optimizations separately. JSON-safe
    state at instruction boundaries does not require persistence after every instruction, and no optimization may weaken
    deterministic source order, checkpoint validation, value-copy behavior, restore equivalence, or runtime identity
    correctness; do not assume scoped identities can be reclaimed at scope exit.
  - **Reference:** [ADR 0014](../decisions/0014-core-runtime-value-semantics.md),
    [ADR 0015](../decisions/0015-serializable-runtime-architecture.md),
    [ADR 0019](../decisions/0019-resource-limit-governance.md), [`CURRENT-DESIGN.md`](../../CURRENT-DESIGN.md),
    [`runtime/`](../runtime/README.md), [`TESTING.md`](../TESTING.md), and [`OPEN-DECISIONS.md`](../OPEN-DECISIONS.md).

- [ ] **Maintain a list of token burners**
  - **Outcome:** Keep [`TOKEN-BURNERS.md`](TOKEN-BURNERS.md) current: large, optional, well-specified work packages the
    Owner can launch when spare weekly agent budget would otherwise expire. Owner direction, 2026-10-08.

- [ ] **Establish Playroom bundle and startup performance baseline**
  - **Outcome:** Measure the production Playroom's cold and warm startup, compressed bundle sizes, module contribution,
    cache reuse, and normal-playback dependency graph. Use that evidence to remove accidental dependencies and choose
    appropriate code-splitting, lazy-loading, caching and versioning boundaries, and verify that compiled-script
    playback loads no compiler.
  - **Trigger:** Start once the representative Playroom and compiled-script load path are sufficiently complete to
    measure realistically; move earlier if Alpha testing shows material download or startup cost.
  - **Reference:** [`CURRENT-DESIGN.md`](../../CURRENT-DESIGN.md), [`DATA-AND-API.md`](../DATA-AND-API.md),
    [`PLAYROOM-UI.md`](../ui/PLAYROOM-UI.md), and [`TESTING.md`](../TESTING.md).

- [ ] **Evaluate editor usability warnings for interaction content**
  - **Outcome:** Use representative authoring, Playroom, accessibility, and usability evidence to decide whether non-blocking
    editor warnings are useful for unusually long interaction labels or unusually large choice sets. If warnings are
    adopted, define them as a separate usability policy rather than copying engine hard limits or treating provisional
    resource guards as recommendations. Do not invent placeholder thresholds merely to make the warning category finite.
  - **Trigger:** Reconsider after representative Alpha/Beta authoring and Playroom usage provides concrete evidence that
    technically valid interaction content creates a recurring usability or accessibility problem.
  - **Reference:** [ADR 0018](../decisions/0018-first-standard-library-poc-contract.md),
    [ADR 0019](../decisions/0019-resource-limit-governance.md), [`CODE-EDITOR.md`](../CODE-EDITOR.md), and
    [`RESOURCE-LIMITS.md`](../RESOURCE-LIMITS.md).

- [ ] **Reassess retained #288 numeric resource policies and defaults**
  - **Outcome:** Before any remaining numeric policy or default deliberately retained by Issue #288 becomes supported
    non-POC compatibility behavior, reassess it using then-current workload, safety, performance, compatibility, and
    maintenance evidence. This applies to the separately retained interaction, call-depth, and instruction-budget
    policies, defaults, and ceilings. Generic capture/traversal and validation-work counters are not retained rejection
    policies; stack-independent traversal remains an engineering resilience/performance option when evidence warrants it,
    not a reason to recreate a generic `capture.depth` rejection policy. Do not preselect replacement values or treat
    retained POC values as permanent capacity promises.
  - **Trigger:** Reassess no later than the Beta runtime-performance baseline, and earlier if representative valid
    workloads hit a retained boundary or new performance/security evidence shows that a current policy is materially wrong.
  - **Reference:** Issues #288 and #304, PR #293, [ADR 0019](../decisions/0019-resource-limit-governance.md),
    `docs/RESOURCE-LIMITS.md`, and **Establish a runtime performance baseline and optimization plan**.

- [ ] **Bundle supported author fonts**
  - **Outcome:** Provide a product-carried font set so supported authored font choices render consistently across
    devices.
  - **Reference:** Issue #421 and
    [`playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md`](../ui/playroom-ui/READ-AND-SCROLL-THE-CONVERSATION.md#message-presentation-and-provenance).

- [ ] **Autoplayer mark for slow scripts**
  - **Outcome:** Code that the autoplayer has played to the end with a generous time limit gets a "works, just slow"
    mark; for that code the Playroom shows only a busy indicator and no stop option, and the creator is told that their
    script is very slow at that point. Code without the mark gets the honest stop-or-wait message of ADR 0027.
    Owner-intended, 2026-11-15; not built.
  - **Trigger:** The autoplayer plays generated JavaScript. It exists only for the V1 compiler today and is to be
    updated later.
  - **Reference:** [ADR 0027](../decisions/0027-generated-javascript-runtime-choices.md#2-a-long-running-script); what
    the autoplayer is for and how it is built: [AUTOPLAYER.md](AUTOPLAYER.md).

- [ ] **Consider: Playroom polish and fidelity**
  - **Outcome:** Decide whether to make these Playroom refinements.
    - A permanent button click adds no line to the transcript.
    - Choice buttons and askForm toggles show their hover fill at once, while other Playroom buttons fade it in.
    - The shared dialog close icon is 16 px, below the 44 px touch target.

- [ ] **Consider: check literal media paths at compile time, as a warning**
  - **Outcome:** Decide whether to check literal media paths against the package files at compile time and warn about
    a missing file.
    - A misspelled literal image path shows up only at runtime, as a missing-media warning.

- [ ] **Accept a compile warning per case**
  - **Outcome:** An author can accept one warning at one place with a comment on the line before it, naming the
    warning's code and optionally a reason, such as `// accept TSV061: the tease really runs over two days` above
    `wait 2 days`. The warning is then no longer reported there. Every other warning, including a new one on the same
    line, is still shown. Errors cannot be accepted. An `accept` comment whose warning no longer occurs there is itself
    reported, so stale acceptances do not linger.
  - **Open for the design:** whether the comment may also stand at the end of the same line, and how Debug and the
    editor show an accepted warning.
  - **Reference:** Owner, 2026-10-12. There is no general switch to turn warnings off.

- [ ] **Consider: choose how numbers and other values are shown in text**
  - **Outcome:** Decide whether a script can choose how a value is shown in text, such as a fixed number of decimals.
    - Today `"${3.0} seconds"` shows "3 seconds", and `"${1 / 3}"` shows "0.3333333333333333". A script cannot show
      "3.0 seconds".
    - SexScript scripts wrote `String.format("%.1f seconds", t)`. The importer replaces that with a generated helper
      (14 places in 10 converted units).
  - **Reference:** Owner, 2026-10-12: not needed before the Beta, because the current output works.

- [ ] **Consider: small servers of our own near the players**
  - **Outcome:** Consider running small servers near players to relay traffic they cannot read between devices that
    cannot connect directly, such as a phone on 4G and a PC at home. They could also serve as our own CDN, caching the
    media most players use to speed up loading and reduce the load on the main server, especially for video.
  - **Trigger:** Once we have users and there is a need, as we approach Stable (owner, 2026-12-23).
  - **Reference:** [`WISHES.xml` W-003 and W-021](../../WISHES.xml).

## Release Candidate

**Goal:** Validate a specific candidate containing the scope selected for the first stable release.

**Expectation:** The intended 1.0 scope is effectively frozen. Work is dominated by blockers, regressions,
compatibility or migration problems, documentation gaps, and release verification rather than new features.

## 1.0 / Stable Release

**Goal:** Release the selected first stable product scope for normal supported use.

**Expectation:** The included functionality has deliberate compatibility, persistence, security, upgrade,
documentation, and operational expectations. `1.0` does not mean every desirable TeaseScript Platform feature has been
implemented.

- [ ] **Test what is planned before the stable release**
  - **Outcome:** Everything in [`TESTS-BEFORE-STABLE.md`](TESTS-BEFORE-STABLE.md) is done before the stable release.
  - **Reference:** Owner decision, 2026-12-19
    ([131437 on #6366](http://agents.home.arpa:3000/TeaseScript-AI/teasescript-platform/issues/6366#issuecomment-131437)).

## Future / Post-1.0

**Goal:** Preserve valuable capabilities, optimizations, and product directions that do not need to block `1.0`.

**Expectation:** No implementation commitment. Move work earlier when evidence or product priorities justify it.

- [ ] **Evaluate worker and parallel execution opportunities**
  - **Outcome:** Measure whether worker-based runtime isolation, parallel file/module parsing or AST work where dependency
    boundaries permit, or worker-based compilation for responsive editor feedback provides a useful benefit over the
    simpler single-threaded design. Account for worker startup, messaging/serialization overhead, browser concurrency,
    dependency ordering, determinism, cancellation, debugging, responsiveness, and maintenance cost before selecting any
    topology; do not preselect one-worker-per-file, logical-core counts, or a worker pool.
  - **Trigger:** Move this earlier if realistic Beta workloads show a material UI-responsiveness, compilation-latency, or
    runtime-throughput problem that workers could plausibly address.

- [ ] **Consider: glob extensions `**` and `{a,b}`**
  - **Outcome:** Decide whether to add `**` and `{a,b}` to script globs.
    - In a script glob, `*` matches within one folder or file name only, and there is no `{a,b}` alternative.
  - **Trigger:** Only when authors ask for them.

- [ ] **Consider: licenses for publicly hosted converted teases**
  - **Outcome:** Decide whether and how converted teases may be hosted publicly under their licenses.
    - Many converted packages are BY-NC-ND or have no license at all.
  - **Trigger:** Before converted teases are hosted publicly.

- [ ] **Consider: extended reviews with tag feedback**
  - **Outcome:** Decide whether to extend player reviews with feedback on the author's tags.
    - Besides stars and text, a player could approve or reject tags and suggest missing ones, such as untagged toys.
  - **Trigger:** After the website exists.

- [ ] **Consider: translate displayed values and units**
  - **Outcome:** Decide whether to show displayed values and units in the player's language.
    - Durations and other displayed values are always English, such as "2 days 6 hours".
  - **Trigger:** After a translation system exists.
