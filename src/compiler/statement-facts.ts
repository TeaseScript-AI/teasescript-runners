import type { Statement } from "../ast.js";
import type { LoweringTrace } from "./lowering/compiler.js";

/** How the debug form marks a statement (`src/compiler/javascript/statement-marks.ts`). */
type StatementClass = "statement" | "if" | "while" | "rounds" | "switch";

/**
 * A statement the lowering wrote instructions for: its instructions `start` up to `end` in the region where it
 * stands, and, for an `if` or a loop, the `jumpIfFalse` or `loopStart` it decides at (its trace origin), else `null`.
 * Indices only, no source span; that two compilations with one plan text record one list is checked over the
 * corpus (#4082), not proved.
 */
export interface StatementFact {
  readonly start: number;
  readonly end: number;
  readonly decides: number | null;
  readonly class: StatementClass;
}

/**
 * The class of each statement kind, or `null` for one that is not marked where it stands: a declaration that runs
 * nothing there, a function declaration (its body is its own region), and a `global` (its `default:` is an assignment
 * of its own, which the lowering records with the same range).
 */
function classOf(statement: Statement): StatementClass | null {
  switch (statement.kind) {
    case "functionDeclaration":
    case "speakerDeclaration":
    case "labelStatement":
    case "globalStatement":
      return null;
    case "ifStatement":
      return "if";
    case "whileStatement":
      return "while";
    case "repeatStatement":
    case "forStatement":
      return "rounds";
    case "switchStatement":
      return "switch";
    case "sayStatement":
    case "showButtonStatement":
    case "waitStatement":
    case "timerStatement":
    case "showImageStatement":
    case "hideImageStatement":
    case "showCameraStatement":
    case "hideCameraStatement":
    case "showPopupStatement":
    case "exportTextStatement":
    case "showPermanentButtonStatement":
    case "playMediaStatement":
    case "stopAudioStatement":
    case "saveStatement":
    case "deleteStatement":
    case "exitStatement":
    case "endStatement":
    case "gotoStatement":
    case "callFileStatement":
    case "letStatement":
    case "assignmentStatement":
    case "breakStatement":
    case "continueStatement":
    case "returnStatement":
    case "expressionStatement":
    case "speakerSetterStatement":
      return "statement";
  }
  return statement satisfies never;
}

/** The facts of `trace`'s statements with instructions, by `start` ascending and, at one start, `end` descending. */
export function statementFacts(trace: LoweringTrace): StatementFact[] {
  // (a statement of a function with several bodies decides once in each, in the order of the instructions)
  const decides = new Map<Statement, number[]>();
  for (const [instruction, origin] of trace.origins)
    if (origin.kind === "if" || origin.kind === "loop") {
      const own = decides.get(origin.statement);
      if (own === undefined) decides.set(origin.statement, [instruction]);
      else own.push(instruction);
    }
  const met = new Map<Statement, number>();
  const facts: StatementFact[] = [];
  const ranges = [...trace.statements].map(([statement, range]) => ({ statement, ...range }));
  for (const { statement, start, end } of [...ranges, ...trace.copies]) {
    const kind = classOf(statement);
    if (kind === null || end <= start) continue;
    const own = decides.get(statement);
    const next = met.get(statement) ?? 0;
    const instruction = own?.[next] ?? -1;
    const isOwn = instruction >= start && instruction < end;
    if (isOwn) met.set(statement, next + 1);
    facts.push({ start, end, decides: isOwn ? instruction : null, class: kind });
  }
  return facts.sort((left, right) => left.start - right.start || right.end - left.end);
}

const CLASSES: readonly StatementClass[] = ["statement", "if", "while", "rounds", "switch"];

/**
 * `facts` as one `Int32Array` of four numbers each, `start`, `end`, `decides` (`-1` for `null`) and the class's index,
 * as a compiled plan keeps them for its life (`src/compiler.ts`).
 */
export function packedFacts(facts: readonly StatementFact[]): Int32Array {
  const packed = new Int32Array(4 * facts.length);
  facts.forEach(({ start, end, decides, class: kind }, at) =>
    packed.set([start, end, decides ?? -1, CLASSES.indexOf(kind)], 4 * at),
  );
  return packed;
}

/** The facts `packedFacts` packed, in their order. */
export function unpackedFacts(packed: Int32Array): StatementFact[] {
  const facts: StatementFact[] = [];
  for (let at = 0; at < packed.length; at += 4)
    facts.push({
      start: packed[at]!,
      end: packed[at + 1]!,
      decides: packed[at + 2]! < 0 ? null : packed[at + 2]!,
      class: CLASSES[packed[at + 3]!]!,
    });
  return facts;
}
