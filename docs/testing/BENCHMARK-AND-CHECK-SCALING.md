# Performance

Coverage and performance boundaries: coverage policy, benchmarks, and the scaling and growth rules. The
[testing overview](../TESTING.md) says when to read each testing document.

## Coverage and performance boundaries

The repository does not use an arbitrary mandatory line-coverage threshold such as 95 percent. Coverage may later help identify untouched branches and error paths, but correctness, determinism, restore equivalence, and boundary validation are more important than maximizing a percentage.

Performance benchmarks are separate from correctness tests. The runtime benchmark
([`benchmarks/runtime/README.md`](../../benchmarks/runtime/README.md)) keeps the two apart in one tool: CI checks that
every case compiles, and the exact results on generated code of all but its costliest cases against a baseline that a
PR updates on purpose, and its paired CPU comparison runs on
demand on a queue worker, reported and never a threshold. That baseline is the record of what the runtime does (every
cut's events, state and random state): a change to it is
explained in the PR that makes it. Generated code counts no work (ADR 0027), so CI holds no count of work per case;
cost is the CPU comparison's. [`planning/RELEASE-ROADMAP.md`](../planning/RELEASE-ROADMAP.md) tracks the Beta
outcome **Establish a runtime performance baseline and optimization plan**.

Performance workloads should measure long-running runtime-state growth as well as instruction throughput. This includes growth in runtime-managed identities, snapshots, checkpoints, cloning, validation, and serialization costs. Repeated timer or media creation is a representative workload, but measurements and reachability/lifetime analysis must precede any reclamation or garbage-collection rule.

### Scaling diagnostics

When a change introduces or materially alters a path whose work, memory/allocation, serialized representation, or
native-JavaScript exposure grows with valid `.tease` input or derived engine data, use the smallest bounded scale
probe that resolves a material uncertainty. A `1x`/`2x`/`4x`/`8x` series is often enough to expose repeated work,
representation amplification, allocation jumps, or a native-engine cliff. Vary the dimension actually at risk (such
as source width or nesting, expression/instruction count, calls or arguments, temporaries, collection width, or text
bytes) rather than treating file size alone as the scale model.

Prefer deterministic structural measurements before wall-clock timing: emitted instructions, temporaries/frames,
traversal or validation visits, serialized plan/checkpoint bytes, and observed depth are examples. Use timing and peak
memory/RSS when CPU or memory cost is the actual question; for a whole compile's on two trees,
`tools/time-compile.mjs` gives both, and whether the trees differ by more than a loaded machine's noise. Exercise the
relevant public or trusted pipeline when a native failure is the concern so a helper-specific or host-library failure
is not mistaken for engine behavior.

These probes are diagnostic evidence, not capacity contracts. The largest passing fixture, first observed JavaScript
`RangeError` or other native failure, host timing, and peak memory do not become supported TeaseScript maxima. Test an
accepted product or technical limit separately against its authoritative boundary. Do not require scale probes for
every PR or create permanent benchmark infrastructure for a bounded question; use them when changed scalable code or
inspection leaves a credible amplification, memory, representation, or native-failure risk unresolved.

A full-route change's [growth bar](../DEVELOPMENT-WORKFLOW.md#evidence) compares head with base by this method:
deterministic counters for both at doublings of each dimension the work reads (each count and each size), also crossed
with each other. The head/base ratio falls, or rises by less than a fraction the page states where growth is a named
risk, or else the coordinator's ruling names before the comparison runs, at each doubling rather than cumulatively. What
the fraction must catch is a rise that itself grows from doubling to doubling, the mark of a term that multiplies two
dimensions; a rise that falls or stays level is recorded with its figures and its cause. That fraction is an acceptance
criterion of that pull request, not a project limit or capacity contract. Read each factor against the input's own
growth: a factor near 4 per doubling of a linearly growing input is quadratic.

For the type checker correctness comes first and performance second (owner, 2026-11-16): first a type checker that
works, its speed after (owner, 2026-12-21). It must work well and give the developer true, useful feedback. A checker
that checks more needs more work, so a change that builds a rule, adds a check or repairs a defect keeps its extra work
as low as it can and says what it costs; the bottlenecks are found and repaired once the checker works. An optimisation
that takes little effort and gains much need not wait for that, since a faster compiler also gets through the tests
faster (owner, 2026-12-21). There is no owner percentage, speed bar or absolute limit on work. The growth gate is a
signal that the checker is getting out of hand: that work should in general not grow quadratically is the compiler
coordinator's idea, which the owner wants applied with common sense, with an exception where one makes sense, and as no
hard rule (owner, 2026-12-21). A change that builds a rule, adds a check or repairs a defect still makes its gate report
and states every row as measured; a row over the gate is recorded with its figures and its cause and is no reason to
hold the change. In a change that only makes the checker faster or cleaner, a row over the gate is a regression under
the workflow's rule ([DEVELOPMENT-WORKFLOW.md](../DEVELOPMENT-WORKFLOW.md#evidence)). Work is never saved by silently
dropping a check from a script that compiles. Large scripts must compile well; the converted scripts use only part of
the language, so nothing is tuned to that corpus alone.

A structural repair of the type core reports against its growth gate, and these rules define what its gate report must
show. A row is within the gate where per-doubling growth is no greater than `main`'s at every measured doubling. Total
work at each family's largest measured size and the work spent on checks at every size are reported beside `main`'s,
with any excess attributed through the work ledger (#1444, 2026-10-31); they are figures, not a bar. This gate applies
instead of requiring cost at or below `main` before other measurements (#1547, 2026-11-01).

A change to the type analysis also reports the work on the rows `main` already answers: every work counter over the
whole compile (`compileProjectWithBackend`, not `analyseCore` alone) beside `main`'s, each row equal or its difference
attributed. A measurement of the analysis alone stops before the route's own queries spend their work (#3780,
2026-11-22).

The readings below say when growth is within the gate and how a row's figures are attributed; where one names a share
or a bound, it says when an excess is accounted for, not a limit the change must meet.

- **The largest-size exception:** where both versions' work is linear, an excess of at most 10 % is within the gate,
  attributed to the extra representation the repair retains (#1547, 2026-11-01). For landing families whose output grows
  superlinearly, both versions' landing work is instead bounded by a constant multiple of the paths returned, and the
  excess lies within named work outside the reporter that is linear in input size; it need not equal that work, and the
  10 % is of `main`'s landing work at the largest completed size (#1428 and #1547, 2026-11-04). Per-doubling growth
  still meets the gate in every mode. A size where both runs stop establishes nothing.
- **A count with a fixed intercept:** the gate's count term is read across the measured doublings. A site whose count is
  exactly linear with a fixed intercept is within the gate when, at each doubling after the smallest, its doubling ratio
  exceeds total charged work's by no more than that intercept accounts for; its excess at the smallest doubling is the
  intercept, not growth. A site that exceeds at the largest doubling is over the gate (the lead's reading, #1466,
  2026-10-31).
- **A saving:** a candidate at or below `main` at every measured size meets the growth clause when the saving comes
  from the accepted representation change and does not shrink in absolute terms over the last doubling, whatever its
  shape (#1466, 2026-11-01). The report names this `under main at every size`, with the saving's sequence; for a
  linear saving it reports the common remainder as `main`'s work (#1444, 2026-10-31).
- **A converging slope:** for an excess whose slope per input size rises and converges, make any bounded repair the
  ledger identifies, then extend the measurements by one or two doublings where cost allows. The later two slopes
  within 3 % meet the growth clause, the smaller sizes' deviation from the linear fit being the fixed intercept; the
  largest-size total is attributed through the largest-size exception where its conditions hold. If the slopes still
  diverge at the extended sizes, the row is over the growth clause (#1466, 2026-11-01).
- **A restored obligation:** where `main` is cheaper because it drops an obligation a correctness repair restores, its
  cost is not the reference for the largest-size total or work spent on checks on that family. The repaired family's
  growth is linear, or of `main`'s order where `main` is superlinear, its work is bounded per read, and the ledger
  attributes the entire excess to the restored obligation; an untouched family at or below `main` serves as a control,
  and an excess on one is attributed on its own. The report names this reading, and the PR each repaired family with
  its ratio and attribution (#1491 and #1502, 2026-11-01).
- **Work `main` does uncounted:** where the candidate charges inside the analysis work `main` does uncounted after it,
  the candidate's charged total is compared with `main`'s charged total plus its uncounted work for the same
  obligations, and an output-bound term is judged by the candidate's work per output node (#1526, 2026-11-02).
- **A lazily activated index:** a run asked at exactly the activation count, whose walk costs less than the index, may
  pay at most one construction per run per pass above `main` at the largest size. The excess is linear, grows no faster
  than `main`'s, and is entirely construction in the ledger; the report names this reading, and the PR lists each such
  sibling with its excess (#1384, 2026-11-01). Amortised activation, indexing a root only once its walks have paid the
  index's cost, is a separate mechanism to propose if a real source shows this boundary cost matters.

Recorded over the gate:

- **#2794, the nesting cut (2026-11-16):** 8 of 39 shapes are within the 10 % at 256 and 31 are over it, 30 of them by
  10.3–48.3 %; `type-core-nesting-levels` pins every row's figure. The 31st, `routes × both` (many copies of one object
  into one place, and many of its properties each read there and stored back a level deeper), is 500.0 % over and grows
  faster than its size (#2914); its figures and where it reaches the work allowance are its row in
  [Accepted work products under the allowance](../RESOURCE-LIMITS.md#accepted-work-products-under-the-allowance).
- **#8833, the moment table's walk, which nothing in a compile asks yet (2026-12-25):** it knows a tree that a script
  builds of its own result at every level, where a depth cut left `n` or more reads of it not known. Steps at 32, 64 and
  128:

  | Shape | Steps | With the depth cut |
  | --- | --- | --- |
  | a builder of n kinds of node, three children each | 29,906, 64,444, 138,148 | 35,544, 73,113, 150,554 |
  | blocks that wrap two globals around each other | 13,782, 36,030, 106,025 | 14,083, 28,579, 58,403 |
  | blocks that wrap three globals in a ring | 15,012, 37,560, 105,207 | 14,536, 29,388, 59,878 |
  | n functions that each wrap one global, called by chance in a loop | 20,053, 43,368, 93,754 | 28,232, 58,680, 122,664 |
  | n builders, each of two others | 21,295, 61,685, 198,485 | 11,577, 38,526, 69,758 |
  | n stores of one object into itself | 8,506, 21,416, 50,277 | 864, 1,440, 2,592 |
  | a ring of n functions that hand n variables on | 80,694, 277,816, 630,656 | 52,718, 120,531, 251,779 |

  In all but the last, each of the n stores puts in what the others put in too, so what stands in the tree is worked out
  again as each brings its own part. The last grows no tree: the walk goes along with 72 rounds of it in place of 24.
  Two shapes that grow no tree grow faster than the script too, for the notes that reads leave (#8948): 80, 160 and 320
  guests put in one list, 61,954, 162,057 and 464,789 steps; 16, 32 and 64 rooms copied field by field, 81,875, 336,448
  and 1,330,181.
