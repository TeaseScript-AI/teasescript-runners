// long-comment -- the contract of `probe.mjs --compare-route --judge`: what it joins, what it prints and fails on
// `tools/probe.mjs --compare-route --judge <expected.json> <base.jsonl> <head.jsonl>` (its header gives the exit
// statuses): two outputs of `probe.mjs --route [--run]` of one case file, base and head, each judged per case and held
// mode against one expected file as `--judge` judges one (`judge.mjs`' header), and the two verdicts joined, so that
// the misses a head inherits stand apart from those it makes. A line per case and group of modes with one verdict, in
// the head's order, then the base's cases it lacks: `"<case>" [<modes>]: <base outcome>-><head outcome>, <class>`, the
// class `right at both`, `missed at both`, `newly missed`, `newly wrong` or `newly right`. `newly wrong`: both sides
// miss, and the head plans or throws where the base did neither, gives errors where the base refused and every answer
// the case admits is a plan (a base refusal the head turns into errors stays `missed at both` where the case admits an
// answer but a plan), or plans where the base plans and lacks a check, a warning, a run or a run's stop the base's plan
// has (`compare.mjs`' `lostAtHead`; a check whose type alone changed is not lacking: whether the type is right is the
// expected answer's to say), or misses what the base's plan gives right, under every answer the case admits that is a
// plan: a run the base played and passes (each, where the head gives no plan), the checks at a place, a check there
// whose type alone changed, or a diagnostic (by code, place or words) the answer names or does not expect (`judge.mjs`'
// `newAtHead`), whatever else the base misses; or the base refused
// rightly, and the head plans with runs (`--run`) that no answer the case admits gives, its checks and warnings aside
// (`judge.mjs`' `runsAdmitted`; with runs it does give, a head's other miss stays `newly missed`). A lost check alone
// is not `newly wrong` where the answer gives runs, all the head misses reads the same at the base, and each run it
// misses is the base's, its storage and end included (`judge.mjs`' `sameMisses`). Then
// `(base: …; head: …)`, each side's what differs or the `anyOf` answers it passed on, `(both: …)` where the two say the
// same, `; lost: …` what the head's plan lacks, comma-separated, `; changed: …` the checks it has with another type
// (`<base type> → <head type>`), where both plans miss, and `; new: …` what it newly misses, under the first such
// answer with the fewest, as its verdict says it or by name;
// `"<case>" [<modes>]: only in base` (or `head`) for a mode or a case one output lacks; `"<case>": no expected answer`;
// `"<case>": no record` for an expected case neither holds. Then `<a>-><b>, <class>: N` per outcome
// transition and class, and `N case-modes: A right at both, B missed at both, C newly missed, W newly wrong, D newly
// right; K not judged at both; E expected cases without a record`, K counting the modes of the lines that name no class.
// It fails where C, W, K or E is above 0. With `byCase` (`--by-case`) a case's lines are one, `"<case>": <base> ->
// <head>, <class> <n>, …`, each side `right`, `missed` or `right in K of N` over the modes judged at both, then each
// class with its modes, then `; changed: …` as above, of any mode, then `; new at head: …`, what the head newly misses
// in any mode, by name (`run <input> (<build> <continuation>)`, `warning <code> at <place>`, …), then `; lost at head:
// …`, what the head's plan lacks in any mode where both miss, then `; only in base <n>` (or `head`) for the modes not
// judged; the counts, as the summary's.
import { lostAtHead, recordsOf, retypedAtHead } from "./compare.mjs";
import { expectedOf, newAtHead, oneLine, runsAdmitted, sameMisses, verdictOf } from "./judge.mjs";

const CLASSES = ["right at both", "missed at both", "newly missed", "newly wrong", "newly right"];
/** The outcomes that make a miss `newly wrong` where the head gives one and the base none. */
const PLAN_OR_THROW = new Set(["plan", "threw"]);

/** The lines `--compare-route --judge` prints for an expected file's and two outputs' texts, and whether one fails. */
export function judgeJoined(expectedText, baseText, headText, byCase = false) {
  const expected = expectedOf(expectedText);
  const [base, head] = [recordsOf(baseText, "base"), recordsOf(headText, "head")];
  const lines = [];
  const transitions = new Map();
  const classes = new Map(CLASSES.map((name) => [name, 0]));
  let unjudged = 0;
  for (const name of new Set([...head.keys(), ...base.keys()])) {
    const routes = [base, head].map((side) => side.get(name)?.route ?? {});
    const modes = [...new Set(routes.flatMap(Object.keys))];
    const want = expected.get(name);
    if (want === undefined) {
      unjudged += modes.length;
      lines.push(`${JSON.stringify(name)}: no expected answer`);
      continue;
    }
    const found = modes.map((mode) => {
      const [a, b] = routes.map((route) => (Object.hasOwn(route, mode) ? route[mode] : undefined));
      if (a === undefined || b === undefined)
        return { mode, kind: null, text: `only in ${a === undefined ? "head" : "base"}` };
      const [x, y] = [verdictOf(want, a), verdictOf(want, b)];
      const rights = [x.problem === null, y.problem === null];
      const plansMiss = !rights[0] && !rights[1] && a.outcome === "plan" && b.outcome === "plan";
      const lost = plansMiss ? lostAtHead(a, b) : [];
      const changed = plansMiss ? retypedAtHead(a, b).map(({ text }) => text) : [];
      const fresh = !rights[0] && !rights[1] && a.outcome === "plan" ? newAtHead(want, a, b) : [];
      const kind = classOf(want, a, b, rights, lost, fresh);
      const [p, q] = [x, y].map(({ problem, chosen }) => oneLine(problem ?? chosen.join(" ")));
      const said =
        p === q
          ? [["both", p]]
          : [
              ["base", p],
              ["head", q],
            ];
      const parts = [
        ...said.filter(([, text]) => text !== "").map(([side, text]) => `${side}: ${text}`),
        ...(lost.length === 0 ? [] : [`lost: ${oneLine(lost.join(", "))}`]),
        ...(changed.length === 0 ? [] : [`changed: ${oneLine(changed.join(", "))}`]),
        ...(fresh.length === 0
          ? []
          : [`new: ${oneLine(fresh.map(({ key, text }) => text || key).join("; "))}`]),
      ];
      const notes = parts.length === 0 ? "" : ` (${parts.join("; ")})`;
      const transition = `${a.outcome}->${b.outcome}, ${kind}`;
      return {
        mode,
        kind,
        rights,
        changed,
        fresh,
        lost,
        transition,
        text: `${transition}${notes}`,
      };
    });
    for (const { kind, transition } of found) {
      if (kind === null) unjudged += 1;
      else {
        transitions.set(transition, (transitions.get(transition) ?? 0) + 1);
        classes.set(kind, classes.get(kind) + 1);
      }
    }
    if (byCase) lines.push(`${JSON.stringify(name)}: ${caseLine(found)}`);
    else
      for (const group of Map.groupBy(found, ({ text }) => text).values())
        lines.push(
          `${JSON.stringify(name)} [${group.map(({ mode }) => mode).join(" / ")}]: ${group[0].text}`,
        );
  }
  const missing = [...expected.keys()].filter((name) => !head.has(name) && !base.has(name));
  for (const name of missing) lines.push(`${JSON.stringify(name)}: no record`);
  for (const [transition, count] of [...transitions].sort(([x], [y]) => (x < y ? -1 : 1)))
    lines.push(`${transition}: ${count}`);
  const judged = [...classes.values()].reduce((sum, count) => sum + count, 0);
  lines.push(
    `${judged} case-modes: ${CLASSES.map((kind) => `${classes.get(kind)} ${kind}`).join(", ")}; ${unjudged} not judged at both; ${missing.length} expected cases without a record`,
  );
  const newly = classes.get("newly missed") + classes.get("newly wrong");
  return { lines, failed: newly > 0 || unjudged > 0 || missing.length > 0 };
}

/** A case's line under `byCase` (the header's), from its modes' classes and verdicts. */
function caseLine(found) {
  const judged = found.filter(({ kind }) => kind !== null);
  const parts = [];
  if (judged.length > 0) {
    const side = (at) => {
      const right = judged.filter(({ rights }) => rights[at]).length;
      if (right === judged.length) return "right";
      return right === 0 ? "missed" : `right in ${right} of ${judged.length}`;
    };
    const counts = CLASSES.map((kind) => [
      kind,
      judged.filter((each) => each.kind === kind).length,
    ]);
    const named = counts
      .filter(([, count]) => count > 0)
      .map(([kind, count]) => `${kind} ${count}`);
    parts.push(`${side(0)} -> ${side(1)}, ${named.join(", ")}`);
    const changed = [...new Set(judged.flatMap((each) => each.changed))];
    if (changed.length > 0) parts.push(`changed: ${oneLine(changed.join(", "))}`);
    const fresh = [...new Set(judged.flatMap((each) => each.fresh.map(({ key }) => key)))];
    if (fresh.length > 0) parts.push(`new at head: ${oneLine(fresh.join(", "))}`);
    const lost = [...new Set(judged.flatMap((each) => each.lost))];
    if (lost.length > 0) parts.push(`lost at head: ${oneLine(lost.join(", "))}`);
  }
  const apart = Map.groupBy(
    found.filter(({ kind }) => kind === null),
    ({ text }) => text,
  );
  for (const [text, group] of apart) parts.push(`${text} ${group.length}`);
  return parts.join("; ");
}

/** Whether every answer `want` admits is a plan, so that errors are a wrong answer, not another one (the header). */
const plansOnly = (want) => (want.anyOf ?? [want]).every((answer) => answer.plan === true);

/**
 * A case-mode's class (the header's) from `want`, the base's answer `a`, the head's `b`, which are right, `lost` and
 * `fresh`, what the head's plan misses that the base's gives right (`newAtHead`).
 */
function classOf(want, a, b, [baseRight, headRight], lost, fresh) {
  if (baseRight) {
    if (headRight) return "right at both";
    const ranWrong =
      a.outcome === "refused" &&
      b.outcome === "plan" &&
      b.runs !== undefined &&
      !runsAdmitted(want, b);
    return ranWrong ? "newly wrong" : "newly missed";
  }
  if (headRight) return "newly right";
  const planned = PLAN_OR_THROW.has(b.outcome) && !PLAN_OR_THROW.has(a.outcome);
  const erred = a.outcome === "refused" && b.outcome === "errors" && plansOnly(want);
  const worse =
    fresh.length > 0 ||
    lost.some((each) => !each.startsWith("check ")) ||
    (lost.length > 0 && !sameMisses(want, a, b));
  return planned || erred || worse ? "newly wrong" : "missed at both";
}
