import type { FunctionSignature, PlaceId } from "../../graph.js";
import {
  keyOf,
  type Definition,
  type DefinitionIndex,
  type DefinitionLists,
} from "../definitions.js";
import type { Item } from "../items.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import type { Binding } from "./environments.js";

/**
 * What a pass knows of a function as a whole: each fact asked of its owner at the moment it is asked, through the
 * owner's own memo and charge, so a reader that asks here does the work it did before, in the same order.
 */
export class FunctionSummaries {
  public constructor(
    private readonly program: AnalysisInput,
    private readonly definitions: DefinitionIndex,
    private readonly lists: DefinitionLists,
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
}
