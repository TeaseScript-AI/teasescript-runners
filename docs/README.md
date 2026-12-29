# Documentation map

## Authority and lifecycle

- `../README-FIRST.md`: authority and conflict-routing rules.
- `specifications/accepted-syntaxes-v30.md`: accepted consolidated syntax baseline.
- `specifications/message-markup.md`: accepted authored Standard-chat `say` presentation markup and escaping contract.
- `specifications/type-inference-accepted-record/`: accepted implementation rules of the V2 type inference, one page per topic.
- `decisions/`: accepted and proposed ADRs; each file states its status.
- `../CURRENT-DESIGN.md`: stable cross-component architecture and implementation boundaries.
- `../PHASE-STATUS.md`: current phase, gate, and high-level implemented-capability status.
- `OPEN-DECISIONS.md`: unresolved choices only; it is not accepted authority.
- `../WISHES.xml`: product intent and decision history; wishes are not automatic implementation decisions.

## Current topic documents

- `PRODUCT.md`
- `ARCHITECTURE.md`
- `TEASESCRIPT.md`
- `TEASESCRIPT-REFERENCE.md`: non-authoritative summary of every accepted construct, with status and V30 links.
- `DESIGN-AND-REVIEW-SYNTAX.md`: designing, proposing or reviewing TeaseScript syntax.
- `runtime/README.md`: the overview of the runtime documents, one topic per file.
- `runtime/ERRORS.md`: the runtime's error codes, each with what failed and its repair.
- `DIAGNOSTICS.md`: the message rules, the codes of compiler diagnostics, and where runtime and checkpoint codes are
  listed.
- `ENCRYPTION.md`: the locks of `encryptText`, `encryptFile`, `decryptText`, and `decryptFile`: scheme, format, drand
  time locks, what is recorded, and honest limits.
- `RESOURCE-LIMITS.md`: canonical resource-limit inventory, evidence/policy status, coupling, and reassessment routing.
- `DATA-AND-API.md`
- `LIBRARIES.md`
- `SECURITY.md`
- `CONTINUOUS-PERSONALITIES.md`
- `CODE-EDITOR.md`: browser code editor and tooling integration.
- `DEBUGGER.md`: runtime inspection, simulation, and debug execution.
- `ui/PLAYROOM-UI.md`: normative Standard Playroom presentation, including intended behavior that may lead
  implementation and which message shows where; while `Upstream contract integration` is non-empty, Playroom work
  also reads that section.
- `ui/DESIGN-AND-REVIEW-UI.md`: designing, implementing or reviewing any frontend UI; narrow tasks use its focused
  reading route.
- `LLM-INTEGRATION.md`
- `MATH-EXPRESSIONS.md`
- `TESTING.md`: current testing strategy, runtime invariants, and future quality gates.
- `LINTING.md`: type-evidence rules, narrow exceptions, and lint maintenance.

These files provide maintained topic detail and orientation. They must not duplicate or override accepted syntax or
ADRs.

## Development workflow

- `../README-FIRST.md` selects the repository-wide task route.
- `agents/README.md` names the sections each role reads before starting.
- `agents/BUILDER.md`: the rules the runtime and Playroom coordinator's and the compiler coordinator's builders share,
  and repository facts a builder needs, beside the workflow and the implementation guide.
- `review-and-audit/README.md` mirrors the `../README-FIRST.md` task choice locally and links to normal
  implementation/review guidance or explicitly assigned audit guidance.
- `DEVELOPMENT-WORKFLOW.md` owns the universal issue, branch, pull-request, documentation, merge, and verification
  workflow.
- `ORCHESTRATION.md`: coordinators' rules of thumb, guidance, not workflow; and the owner's decision on which
  coordinator owns which part of the repository.
- `FRICTION.md`: the classes of friction reports, who owns each, and how a filed one is labelled.
- `../AGENTS.md` contains the short mandatory rules that apply to every agent.

Focused guides contain their own procedure. This map does not duplicate their route tables or steps. Temporary work
breakdowns, executor assignments, and merge tracking remain outside the repository.

## Implementation, review, and audit

`../README-FIRST.md` selects the repository-wide task and routes directly to the shared implementation/review guide or
the separate explicitly assigned audit guide. `review-and-audit/README.md` mirrors that choice as the local subrouter;
detailed procedures remain in those two guides.

## Planning

`planning/README.md` defines the lifecycle and authority boundary for this directory. It contains the release-roadmap
progress record plus active, non-implemented planning; entries do not schedule themselves or define accepted behavior.

- `planning/RELEASE-ROADMAP.md` records owner-selected release-stage placement, open release-stage outcomes, and
  compact roadmap progress history.
- `planning/TIMER-AND-RECOVERY-FOLLOW-UPS.md` retains absolute-event/deadline and author-defined recovery-point direction.
- `planning/CALENDAR-DURATION-FOLLOW-UPS.md` retains calendar-recurrence and year-duration direction for later design.
- `planning/CAMERA-MEDIA-AND-TIME-INTEGRITY-FOLLOW-UPS.md` retains open camera ownership, capture, media-lifetime, and
  browser/server time-integrity direction.
- `planning/MAINTENANCE-CANDIDATES.md` lists optimization and maintenance candidates to revalidate when selected for
  implementation.
- `planning/TESTS-BEFORE-STABLE.md` lists what is to be tested before the stable release.

## Reference

`CAPABILITY-MATRIX.md` is the compact repository-level capability-research summary. `reference/` explains the status
of non-authoritative capability research, legacy documents, and source archives. Large third-party source examples and
historical package material are intentionally kept outside this repository.

## Documentation ownership

See `DOCUMENTATION-OWNERSHIP.md` for mandatory documentation-edit/review guidance and the boundary between canonical repository documentation and non-authoritative research.
