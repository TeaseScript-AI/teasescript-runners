import { unwrap } from "../../../expression-children.js";
import type { FunctionId, FunctionSignature, PlaceId } from "../../graph.js";
import {
  keyOf,
  type Definition,
  type DefinitionIndex,
  type DefinitionLists,
} from "../definitions.js";
import type { GuardIndex } from "../indexes/guards.js";
import type { Item } from "../items.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import type { Binding } from "./environments.js";

/** The written types that hold values of one kind alone, so that no test of a type can tell two arguments apart. */
const ONE_KIND: ReadonlySet<string> = new Set(["boolean", "integer", "string"]);

/** How a parameter gets its value from a call, or its default; any other store into it gives it another. */
const PASSED: ReadonlySet<string> = new Set(["argument", "parameter", "parameter default"]);

/** The defaults that are no test: any other may choose by another parameter's type. */
const LITERALS: ReadonlySet<string> = new Set(["booleanLiteral", "numberLiteral", "stringLiteral"]);

/**
 * What a pass knows of a function as a whole: each fact asked of its owner at the moment it is asked, through the
 * owner's own memo and charge, so a reader that asks here does the work it did before, in the same order. Only
 * `returnsMustAgree`, a fact of several owners, is worked out and kept here.
 */
export class FunctionSummaries {
  readonly #agreeing = Retained.map<FunctionId, boolean>("FunctionSummaries.#agreeing");

  public constructor(
    private readonly program: AnalysisInput,
    private readonly definitions: DefinitionIndex,
    private readonly lists: DefinitionLists,
    private readonly guards: GuardIndex,
    /** The environment the pass reads the program in (`environmentPass`), or `null` for the analysis's own. */
    readonly binding: Binding | null = null,
  ) {
    Retained.owner(this, "FunctionSummaries");
  }

  /**
   * A parameter's input in the pass's environment: its items, or `null` where the call leaves it out and its default
   * answers; `undefined` where the pass binds no such parameter.
   */
  public bound(parameter: PlaceId): readonly Item[] | null | undefined {
    return this.binding?.inputs.get(parameter);
  }

  /** Whether the function has one live, non-recursive call site (`DefinitionLists.singleSite`). */
  public singleSite(fn: number | undefined): boolean {
    return this.lists.singleSite(fn);
  }

  /** The default a function's parameter declares, not a built-in call's `default:`. */
  public defaultOf(parameter: PlaceId): Definition | undefined {
    return this.definitions.defaultOf(parameter);
  }

  /**
   * The function's parameters without a written type whose arguments the pass joins: all, unless it has one live,
   * non-recursive call site (so also where it has no live call).
   */
  public deferredParameters(fn: FunctionSignature): readonly PlaceId[] {
    if (this.singleSite(fn.id)) return [];
    return fn.parameters.filter((parameter) => {
      const kind = this.program.place(parameter).kind;
      return kind.kind === "parameter" && kind.written === null;
    });
  }

  /** Whether the function's result has two or more returns (`return` and `no-value` definitions). */
  public deferredResult(fn: FunctionSignature): boolean {
    const returns = (this.definitions.byKey.get(keyOf(fn.result, [])) ?? []).filter(
      (d) => d.how === "return" || d.how === "no-value",
    );
    return returns.length > 1;
  }

  /**
   * Whether a function's known returns must agree (V30 §17, r4-556): no argument's type chooses between them, each
   * parameter written with one kind (`ONE_KIND`) or the body choosing by plain tests (`GuardIndex.plainTests`) of
   * parameters only calls and literal defaults fill, a call counting as one that returns; and none rests on dead code.
   */
  public returnsMustAgree(fn: FunctionId): boolean {
    let agreeing = this.#agreeing.get(fn);
    if (agreeing === undefined)
      this.#agreeing.set(
        fn,
        (agreeing =
          this.#reachedByAnyType(fn) &&
          !this.definitions.restsOnDeadCode(this.program.functionOf(fn).result)),
      );
    return agreeing;
  }

  /** Whether no argument's type chooses between a function's returns, by the closed list; else `false`. */
  #reachedByAnyType(fn: FunctionId): boolean {
    const { program } = this;
    const region = program.functionRegion(fn);
    if (region === undefined) return false;
    const { parameters } = region.declaration;
    program.work.charge("checks", parameters.length + 1);
    if (
      parameters.every(
        ({ typeAnnotation: type }) => type?.kind === "namedType" && ONE_KIND.has(type.name),
      )
    )
      return true;
    const tested = this.guards.plainTests(region);
    if (tested === null) return false;
    for (const place of tested) {
      const { kind } = program.place(place);
      if (kind.kind !== "parameter" || kind.fn !== fn) return false;
      const { defaultValue } = parameters[kind.index]!;
      if (defaultValue !== null && !LITERALS.has(unwrap(defaultValue).kind)) return false;
      for (const stored of this.definitions.byKey.get(keyOf(place, [])) ?? []) {
        program.work.charge("checks");
        if (!PASSED.has(stored.how)) return false;
      }
    }
    return true;
  }
}
