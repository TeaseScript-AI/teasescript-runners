import { RANDOM_DRAW_KINDS, type SemanticRandomDrawKind } from "../language-facts.js";
import { instructionDraws } from "./instruction-draws.js";
import { type InstructionPlan, isDeclaration, type PlanSourceLocation } from "./model.js";

/** A place in the plan where a random draw can happen. */
export interface RandomSite {
  /** `path:line:column`, counted from 1. */
  readonly id: string;
  readonly path: string;
  readonly line: number;
  readonly column: number;
  /**
   * Where the draw's source ends, exclusive, counted from 1; a site with several kinds ends where its first one does.
   */
  readonly endLine: number;
  readonly endColumn: number;
  /** The kinds of draw that can happen there, in `RANDOM_DRAW_KINDS` order. */
  readonly kinds: readonly SemanticRandomDrawKind[];
}

/** A draw of an instruction, in the source of the file at `path`. */
interface SourceDraw {
  readonly path: string;
  readonly kind: SemanticRandomDrawKind;
  readonly span: PlanSourceLocation;
}

/** The sites of `draws`, every draw of a script whose files stand in the order `paths` gives, in file and source order. */
export function randomSites(
  paths: readonly string[],
  draws: readonly SourceDraw[],
): readonly RandomSite[] {
  const files = new Map(paths.map((path, at) => [path, at]));
  const found = new Map<
    string,
    { readonly draw: SourceDraw; readonly kinds: Set<SemanticRandomDrawKind> }
  >();
  for (const draw of draws) {
    const id = siteId(draw.path, draw.span.sl, draw.span.sc);
    const site = found.get(id);
    if (site === undefined) found.set(id, { draw, kinds: new Set([draw.kind]) });
    else site.kinds.add(draw.kind);
  }
  return Object.freeze(
    [...found]
      .sort(
        ([, { draw: left }], [, { draw: right }]) =>
          files.get(left.path)! - files.get(right.path)! ||
          left.span.sl - right.span.sl ||
          left.span.sc - right.span.sc,
      )
      .map(([id, { draw, kinds }]) =>
        Object.freeze({
          id,
          path: draw.path,
          line: draw.span.sl + 1,
          column: draw.span.sc + 1,
          endLine: draw.span.el + 1,
          endColumn: draw.span.ec + 1,
          kinds: Object.freeze(RANDOM_DRAW_KINDS.filter((kind) => kinds.has(kind))),
        }),
      ),
  );
}

/** The site of a draw at a zero-based line and column of the file at `path`. */
export function siteId(path: string, line: number, column: number): string {
  return `${path}:${line + 1}:${column + 1}`;
}

/** Where a random draw can happen in `plan`, a compiled or loaded plan it trusts, in file and source order. */
export function listRandomSites(plan: InstructionPlan): readonly RandomSite[] {
  const { files, instructions } = plan;
  let file = 0;
  return randomSites(
    files.map(({ path }) => path),
    instructions.flatMap((instruction, at) => {
      while (at >= files[file]!.endInstruction) file += 1;
      const source = isDeclaration(instruction) ? instruction.file : file;
      return instructionDraws(instruction).map((draw) => ({ path: files[source]!.path, ...draw }));
    }),
  );
}
