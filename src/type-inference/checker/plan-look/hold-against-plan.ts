/**
 * A second look at the finished plan (ADR 0033, decision 11). A proof takes away the warning and never the check, and
 * the compiler can be wrong: so this starts from what the plan does, asks nothing of the checker but its list of
 * bodies, and works out no types.
 */
import {
  type InstructionPlan,
  type PlanSourceLocation,
  startupDeclarations,
  type TypePlan,
} from "../../../plan/model.js";
import { sourceSpanToPlanLocation } from "../../../plan/source-location.js";
import type {
  CheckedPlace,
  PlannedBodies,
  PlannedBody,
  PlannedCheck,
  UncheckedReason,
} from "../../backend.js";
import { bodiesById } from "./bodies-by-id.js";
import { type BodyRange, readBody } from "./body-reading.js";
import {
  type At,
  type Found,
  type FoundInBody,
  type FoundRun,
  placeKey,
  PlanLookError,
  spanKey,
  wordsOf,
} from "./places.js";
import { planFacts, planWays, type PlanWays } from "./plan-facts.js";
import type { Fail } from "./value-reading.js";

/**
 * Throws where the plan and the bodies that it was made from differ: each place that takes a value has the check that
 * its body gives, or none and a reason; each call and each shown block runs the body that it was given.
 */
export function holdAgainstPlan(plan: InstructionPlan, bodies: PlannedBodies): void {
  const facts = planFacts(plan);
  const { flow } = facts;
  const read = (name: string, range: BodyRange): Part => {
    const fail: Fail = (span, what) => {
      throw new PlanLookError(name, span.sl, what);
    };
    return { fail, found: readBody(plan, facts, range, fail) };
  };
  const starts = startupDeclarations(plan.instructions);
  const files = plan.files.map(({ path, entryInstruction: from, rootEndInstruction: to }, file) =>
    read(path, {
      from,
      to,
      starts: starts.flatMap((start, index) => (start.file === file ? [index] : [])),
      fixed: plan.fixed.flatMap((each) => (each.file === file ? [each.value] : [])),
      bodySpan: null,
    }),
  );
  const functions = new Map(
    plan.functions.map((definition) => {
      const { id, name, body, handler, entryInstruction, endInstruction } = definition;
      const isBlock = handler !== null;
      const path = plan.files[flow.fileOf(entryInstruction)]!.path;
      const range = {
        from: entryInstruction,
        to: endInstruction,
        starts: [],
        fixed: [],
        bodySpan: isBlock ? null : definition.bodySpan,
      };
      return [id, read(`${path}, '${name}' (body ${body ?? 1})`, range)];
    }),
  );

  const bodyOf = bodiesById(plan, bodies, (index) => flow.fileOf(index));
  const ways = planWays(plan, flow);
  const work = files.map((part, index) => ({ part, body: bodies.files[index]! }));
  for (const [id, body] of bodyOf) work.push({ part: functions.get(id)!, body });
  for (const { part, body } of work) {
    holdPlaces(part, body, ways);
    for (const { functionId, body: shown } of holdRuns(part, body, bodyOf))
      work.push({ part: functions.get(functionId)!, body: shown });
  }
}

/** What the plan does in one body, and how the look ends with a message that names that body. */
interface Part {
  readonly found: FoundInBody;
  readonly fail: Fail;
}

/** What a body gives at a place: a check, or why there is none. */
type Given =
  | { readonly place: CheckedPlace; readonly check: PlannedCheck["check"] }
  | { readonly place: CheckedPlace; readonly why: UncheckedReason };

const spanOf = (place: CheckedPlace): PlanSourceLocation =>
  sourceSpanToPlanLocation(place.kind === "end" ? place.node.body.span : place.node.span);

function holdPlaces({ found, fail }: Part, body: PlannedBody, ways: PlanWays): void {
  const given = new Map<string, Given>();
  const keyOf = (place: CheckedPlace): string =>
    placeKey(place.kind, spanOf(place), "name" in place ? place.name : null);
  for (const each of body.unchecked) given.set(keyOf(each.place), each);
  for (const each of body.checks) {
    const { place } = each;
    if (given.has(keyOf(place)))
      fail(spanOf(place), `the body gives the ${place.kind} a check and something else`);
    given.set(keyOf(place), each);
  }
  for (const each of found.places) {
    const key = [each.kind, ...(SAME_CHECK[each.kind] ?? [])]
      .map((kind) => placeKey(kind, each.span, each.name))
      .find((one) => given.has(one));
    if (key === undefined)
      return fail(each.span, `the ${each.kind} has neither a check nor a reason in its body`);
    const fault = faultAt(each, given.get(key)!, ways);
    if (fault !== null) fail(each.span, fault);
    given.delete(key);
  }
  // (an entry of an enum that no line uses is not in the plan, and each cell that is there was asked above)
  for (const each of given.values())
    if ("check" in each && each.place.kind !== "cell")
      fail(
        spanOf(each.place),
        `the body gives the ${each.place.kind} a check, and the plan makes none`,
      );
}
/** In the plan these are one: a check on the value itself. */
const SAME_CHECK: Partial<Readonly<Record<CheckedPlace["kind"], readonly CheckedPlace["kind"][]>>> =
  { cell: ["shown"], shown: ["cell"] };

/** What is wrong between a place of the plan and what its body gives there, or null. */
function faultAt(found: Found, given: Given, ways: PlanWays): string | null {
  const { kind, at } = found;
  const written =
    found.written !== null && "variable" in found.written
      ? ways.writtenFor(found.written.variable, found.written.index)
      : found.written;
  if ("why" in given) {
    const gives = `its body gives '${given.why}'`;
    if (found.check !== null)
      return `the plan asks ${wordsOf(found.check)} of the ${kind}, and ${gives}`;
    switch (given.why) {
      case "any":
      case "unknown":
        return written === null
          ? null
          : `the ${kind} has the written type ${JSON.stringify(written)}, and ${gives}`;
      case "never":
        return isStopped(at, ways) ? null : `a play can come to the ${kind}, and ${gives}`;
      case "plain":
        return kind === "shown" && given.place.kind === "shown"
          ? null
          : `the ${kind} is not shown, and ${gives}`;
      case "handle":
        return null;
    }
    given.why satisfies never;
    return `the look does not know the reason of the ${kind}`;
  }
  const gives = `its body gives ${wordsOf(given.check)}`;
  if (found.check === null) return `the ${kind} has no check in the plan, and ${gives}`;
  if (wordsOf(found.check) !== wordsOf(given.check))
    return `the plan asks ${wordsOf(found.check)} of the ${kind}, and ${gives}`;
  return written === null || hasKindsOf(written, found.check)
    ? null
    : `the ${kind} has the written type ${JSON.stringify(written)}, and ${gives}`;
}

const isStopped = ({ index, isInStop }: At, ways: PlanWays): boolean =>
  isInStop || (index !== null && ways.isStopped(index));

/** Whether a check asks the kinds of the written type. What stands in a collection is not always looked at. */
function hasKindsOf(written: TypePlan, check: PlannedCheck["check"]): boolean {
  if (!("type" in check) || "first" in check) return false;
  const kinds = (type: TypePlan): string =>
    [...new Set((type.kind === "union" ? type.members : [type]).map(({ kind }) => kind))]
      .sort()
      .join();
  return kinds(written) === kinds(check.type);
}

/** Holds the calls and the blocks of a body, and gives the blocks with their bodies. */
function holdRuns(
  { found, fail }: Part,
  { runs }: PlannedBody,
  bodyOf: ReadonlyMap<number, PlannedBody>,
): readonly { readonly functionId: number; readonly body: PlannedBody }[] {
  const keyOf = (what: FoundRun["what"], span: PlanSourceLocation): string =>
    `${what} ${spanKey(span)}`;
  const given = new Map(
    [...runs].map(([node, body]) => {
      const span = sourceSpanToPlanLocation(node.span);
      return [keyOf(node.kind === "block" ? "block" : "call", span), { span, body }];
    }),
  );
  const blocks: { readonly functionId: number; readonly body: PlannedBody }[] = [];
  for (const { what, span, functionId } of found.runs) {
    const own = given.get(keyOf(what, span));
    given.delete(keyOf(what, span));
    if (own === undefined) fail(span, `the body does not name what the ${what} runs`);
    else if (what === "block") blocks.push({ functionId, body: own.body });
    else if (bodyOf.get(functionId) !== own.body)
      fail(span, "the call runs another body in the plan than the one that it was given");
  }
  for (const { span } of given.values())
    fail(span, "the body names what it runs there, and the plan runs nothing");
  return blocks;
}
