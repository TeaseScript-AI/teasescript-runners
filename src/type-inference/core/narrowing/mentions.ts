import type { Expression, Statement } from "../../../ast.js";
import { syntaxNodes } from "../../../parser/syntax-nodes.js";
import type { PlaceId } from "../../graph.js";
import type { WorkLedger } from "../budget.js";
import { each, steps } from "../charged-iteration.js";
import { placeAt } from "../program.js";
import { Retained, retainedModule } from "../retained/retained.js";
import { peel, shapeOf, type NarrowingIndex } from "./narrowings.js";

/*
 * #7239: the roots a test may name, read from the files as their author wrote them (`identity.source`) before any
 * outcome, reach or region filters them: every type test, every null comparison and every `switch` subject, at any
 * depth, a dead or later one included. Only a root none names may be read as no test's (`validity`'s `clear`).
 */

/**
 * What a statement or expression tests: a `switch`'s subject, by its cases; a type test's or a null comparison's
 * operand (`shapeOf`); else nothing. Each kind is named, so a kind added to the syntax fails the type check here until it
 * is classed; a record of no statement's or expression's kind, a block or a case, names nothing.
 */
function testedBy(syntax: Statement | Expression, work: WorkLedger): Expression | null {
  work.charge("indexSteps");
  switch (syntax.kind) {
    case "switchStatement":
      return syntax.subject;
    case "binaryExpression":
    case "typeTestExpression": {
      const shape = shapeOf(syntax, work);
      return shape.kind === "type" || shape.kind === "null" ? shape.tested : null;
    }
    case "speakerDeclaration":
    case "speakerSetterStatement":
    case "sayStatement":
    case "showButtonStatement":
    case "waitStatement":
    case "timerStatement":
    case "showImageStatement":
    case "hideImageStatement":
    case "showCameraStatement":
    case "hideCameraStatement":
    case "showPopupStatement":
    case "openUrlStatement":
    case "exportTextStatement":
    case "showPermanentButtonStatement":
    case "playMediaStatement":
    case "stopAudioStatement":
    case "saveStatement":
    case "deleteStatement":
    case "exitStatement":
    case "endStatement":
    case "labelStatement":
    case "gotoStatement":
    case "callFileStatement":
    case "letStatement":
    case "globalStatement":
    case "assignmentStatement":
    case "ifStatement":
    case "repeatStatement":
    case "forStatement":
    case "whileStatement":
    case "breakStatement":
    case "continueStatement":
    case "functionDeclaration":
    case "returnStatement":
    case "expressionStatement":
    case "identifier":
    case "booleanLiteral":
    case "nullLiteral":
    case "numberLiteral":
    case "durationLiteral":
    case "unitExpression":
    case "angleExpression":
    case "stringLiteral":
    case "regexLiteral":
    case "listLiteral":
    case "objectLiteral":
    case "setLiteral":
    case "dictLiteral":
    case "parenthesizedExpression":
    case "propertyAccessExpression":
    case "indexExpression":
    case "callExpression":
    case "unaryExpression":
    case "rangeExpression":
    case "interactionExpression":
    case "sayExpression":
    case "showButtonExpression":
    case "showPopupExpression":
    case "timerExpression":
    case "playMediaExpression":
    case "showCameraExpression":
    case "showPermanentButtonExpression":
    case "loadExpression":
    case "importTextExpression":
    case "tagQueryExpression":
      return null;
    default: {
      const other: never = syntax;
      void other;
      return null;
    }
  }
}

const MENTIONS = retainedModule<ReadonlyMap<PlaceId, PlaceId>, ReadonlySet<PlaceId>>(
  "mentions.MENTIONS",
  "weakMap",
);

/**
 * The roots tests may name in `narrowing`'s program, walked once per program on its first ask, as work every later
 * ask shares (`WorkLedger.shared`): kept by the program's occurrences, which each pass's view of it shares.
 */
export function testMentions(narrowing: Pick<NarrowingIndex, "program">): ReadonlySet<PlaceId> {
  narrowing.program.work.charge("indexSteps");
  const program = narrowing.program;
  const work = program.work;
  const known = MENTIONS().get(program.occurrenceOf);
  if (known !== undefined) return known;
  const mentions = work.shared(() => {
    work.charge("indexSteps");
    return inventory(narrowing);
  });
  MENTIONS().set(program.occurrenceOf, mentions);
  return mentions;
}

/**
 * `testMentions`' walk, not kept: for a reader before the program's index ends (`reserveCells`, #4551), whose
 * occurrences the retained state cannot hold yet. `keepMentions` keeps its answer once the index ends.
 */
export function walkedMentions(narrowing: Pick<NarrowingIndex, "program">): ReadonlySet<PlaceId> {
  narrowing.program.work.charge("indexSteps");
  const work = narrowing.program.work;
  return work.shared(() => {
    work.charge("indexSteps");
    return inventory(narrowing);
  });
}

/** Keeps `mentions`, `walkedMentions`' answer, as the program's (`testMentions`), unless it has one. */
export function keepMentions(
  narrowing: Pick<NarrowingIndex, "program">,
  mentions: ReadonlySet<PlaceId>,
): void {
  narrowing.program.work.charge("indexSteps");
  const program = narrowing.program;
  if (MENTIONS().get(program.occurrenceOf) === undefined)
    MENTIONS().set(program.occurrenceOf, mentions);
}

/** One walk of every record of each file as written (`syntaxNodes`), each test's subject's root marked. */
function inventory(narrowing: Pick<NarrowingIndex, "program">): ReadonlySet<PlaceId> {
  narrowing.program.work.charge("indexSteps");
  const program = narrowing.program;
  const work = program.work;
  const roots = Retained.set<PlaceId>("mentions.roots");
  for (const [file, { program: parsed }] of each(
    work,
    "indexSteps",
    program.identity.source.files.entries(),
  ))
    for (const node of each(work, "indexSteps", syntaxNodes(parsed))) {
      if (typeof node.kind !== "string") continue;
      // EVIDENCE: invariant: a record with a kind is a statement, an expression, or a part `testedBy` names nothing of.
      const syntax = node as Statement | Expression;
      const tested = testedBy(syntax, work);
      if (tested === null) continue;
      // (a subject's root: the identifier its properties and indexes stand on, whatever its selectors; a call or a
      // literal names no place, r4-520)
      let base = peel(tested, work);
      for (const _ of steps(
        work,
        "indexSteps",
        () => base.kind === "propertyAccessExpression" || base.kind === "indexExpression",
      ))
        if (base.kind === "propertyAccessExpression" || base.kind === "indexExpression")
          base = peel(base.object, work);
      if (base.kind !== "identifier") continue;
      const place = placeAt(program, file, base.span);
      // (an identifier no read stands at, as a function's name, names no root a read could have)
      if (place !== undefined) roots.add(program.occurrenceOf.get(place) ?? place);
    }
  return roots;
}
