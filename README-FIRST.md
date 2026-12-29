# Read this first

## Project phase

The project is pre-alpha, a proof of concept, and has no users: no author, player, script, save or checkpoint exists
outside the agents' own tests. No behavior, format or API is a compatibility promise. When a better design needs it,
change or remove it, saves and checkpoints included, without migration or transition; what counts is the product's
quality when the proof of concept is done. This removes compatibility as a reason to keep something, not the decision:
accepted syntax, architecture and owner decisions still change only as the next section says. Comparing with existing
behavior stays a way to find defects: a difference is something to explain, not something to preserve.

## Authority and conflict handling

Use project material in this order:

1. Check whether an accepted ADR, accepted specification, or controlling current topic document covers the exact
   issue. A post-V30 owner decision becomes durable only after it is synchronized into the applicable accepted source.
   Chat, issue, pull-request, test, review, or wish text remains evidence or task context until that synchronization
   occurs.
2. For TeaseScript syntax and semantics, use `docs/specifications/accepted-syntaxes-v30.md` unless a later accepted
   ADR or accepted specification update supersedes the exact point within its stated scope.
3. Use `CURRENT-DESIGN.md` and `PHASE-STATUS.md` for current architecture and implementation status.
4. Use the task-specific current topic document in `docs/`.
5. Use `docs/planning/RELEASE-ROADMAP.md` for owner-selected release-stage placement, open release-stage outcomes,
   and compact roadmap progress history. Placement does not schedule work or define accepted architecture, syntax,
   behavior, or current status.
6. Use other files in `docs/planning/` only for active, non-implemented planning. Planning text is non-authoritative,
   does not schedule implementation, and may not override accepted decisions or current topic sources.
7. Use `WISHES.xml` for product intent and decision history; an active wish is not automatically an implementation decision or backlog commitment.
8. Treat capability research, old project packages, audit reports, and source examples as non-authoritative reference material.

When files conflict, identify the exact conflict. Do not silently combine historical syntax, planning proposals, and accepted syntax.

## Current design and status

Use `CURRENT-DESIGN.md` for the stable cross-component architecture, trust, isolation, persistence, language/library,
and deterministic-runtime boundaries. Use `PHASE-STATUS.md` for the current phase, gates, implemented capability
groups, and major exclusions. Load a topic document only when the assignment depends on its detailed contract.

Exact source layout, internal format revisions, dependency versions, test results, and live workflow state belong in
their executable or topic sources rather than this task router.

## Documentation routing

Start with applicable `AGENTS.md` instructions and the assigned issue or pull request. Read the
[sections `docs/agents/README.md` names for your role](docs/agents/README.md#reading-before-starting), then load only
the task-controlling sources. Before implementation or a review, read
`docs/review-and-audit/IMPLEMENTATION-AND-REVIEW.md` whole; reuse it for final self-review. Read
`docs/review-and-audit/AUDIT.md` only for an explicitly assigned audit; ordinary work does not load both routes. Read
`CURRENT-DESIGN.md` for architecture-affecting or broad cross-component work and `PHASE-STATUS.md` for milestone, gate,
integration-status, or current-capability work.

- `CURRENT-DESIGN.md`: current architecture and implementation boundaries.
- `PHASE-STATUS.md`: current phase, gate, and high-level implemented-capability status.
- Issue #7581: the list of TeaseScript features that are not built, and of what the owner only considers.
- `AGENTS.md`: coding, review, and Git rules for every agent.
- `docs/review-and-audit/`: role-based implementation, review, and explicitly
  assigned audit guidance.
- `docs/DEVELOPMENT-WORKFLOW.md`: universal issue, branch, pull-request,
  review, documentation, merge, and verification rules; `docs/agents/README.md` selects startup sections by role.
- `docs/agents/README.md`: the sections each role reads before starting; task guidance is routed separately.
- `docs/README.md`: documentation map.
- `docs/PRODUCT.md`: creator audience and product intent. For language or authoring-tool design, also read
  `docs/TEASESCRIPT.md#language-design-intent` for simplicity, defaults, and advanced control.
- `docs/DESIGN-AND-REVIEW-SYNTAX.md`: designing, proposing or reviewing TeaseScript syntax.
- `docs/CODE-EDITOR.md`: browser code editor and tooling integration.
- `docs/DEBUGGER.md`: runtime inspection, simulation, and debug execution.
- `docs/ui/PLAYROOM-UI.md`: normative Standard Playroom UI, including which message shows where. While `Upstream
  contract integration` is non-empty, Playroom work must also read that section.
- `docs/ui/DESIGN-AND-REVIEW-UI.md`: designing, implementing or reviewing any frontend UI; narrow tasks use its focused
  reading route.
- `docs/DOCUMENTATION-OWNERSHIP.md`: mandatory documentation-edit/review guidance and the boundary between canonical repository material and non-authoritative research.
- `docs/specifications/`: accepted consolidated specifications.
- `docs/decisions/`: accepted and proposed ADRs.
- `docs/OPEN-DECISIONS.md`: unresolved choices; read it only when the task depends on a gap that current authority does not resolve.
- `docs/planning/RELEASE-ROADMAP.md`: owner-selected release-stage placement, open release-stage outcomes, and compact
  roadmap progress history; it does not schedule work or replace current implementation status.
- `docs/planning/`: release-stage roadmap plus active, non-implemented planning; read `docs/planning/README.md` for its
  lifecycle and authority boundary. Entries are non-authoritative and not automatically scheduled.
- `docs/reference/`: the status of detailed research, legacy documents and source archives, which this repository does not keep.
