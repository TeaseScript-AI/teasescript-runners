import type {
  EnumDeclaration,
  ForStatement,
  FunctionDeclaration,
  FunctionParameter,
  Identifier,
  LetStatement,
} from "../ast.js";
import { NameIndex } from "../nearest-name.js";
import type { SourceSpan } from "../source.js";

/** `global` is a name the host configures; a `global` declared in a script is a project `variable`. */
export type BindingKind = "variable" | "speaker" | "global" | "function" | "enum";

export interface Binding {
  readonly kind: BindingKind;
  readonly declaration?: FunctionDeclaration;
  readonly enum?: EnumDeclaration;
  /** Where the project declares a global, a speaker, or a global function, which every file sees. */
  readonly project?: ProjectDeclaration;
  site?: VariableSite;
  /** Whether a `global const` declares it; a file's own `const` is its `site`. */
  readonly constant?: boolean;
}

/** Whether a constant's declaration (V30 §12) gives `binding` its value. */
export function isConstant(binding: Binding | undefined): boolean {
  return (
    binding?.constant === true || (binding?.site?.kind === "letStatement" && binding.site.constant)
  );
}

/**
 * The declaration of a function, loop, or block variable: its `let`, its `for` (the key of a pair loop), the value name
 * of a pair loop, or its parameter.
 */
export type VariableSite = LetStatement | ForStatement | Identifier | FunctionParameter;

export interface ProjectDeclaration {
  readonly file: number;
  readonly span: SourceSpan;
  readonly description: "global" | "speaker" | "global function";
  /** The position of a global or speaker in the order a session initializes them; a global function has none. */
  readonly order: number | null;
}

export class SemanticScope {
  readonly bindings = new Map<string, Binding>();

  /** The protected names that variables of this scope were refused, each once that is reported (`TSV001`). */
  readonly refusedVariables = new Set<string>();

  /**
   * For the scope of the locals a timer, media, or button block shares with the code that created it: the names the
   * block uses from it, in the order of first use.
   */
  readonly captured: Set<string> | null;

  /** The names of the project's scopes that a question was asked in, and whether this scope's are among them. */
  readonly #names: NameIndex;

  #indexed = false;

  /**
   * `seen`: the last place in the file whose variables a block sees in its parent, the file's scope. One declared later is
   * not visible where the block is created (V30 §14).
   */
  public constructor(
    readonly parent: SemanticScope | null = null,
    captures = false,
    readonly seen = Infinity,
  ) {
    this.captured = captures ? new Set() : null;
    this.#names = parent === null ? new NameIndex() : parent.#names;
  }

  public resolve(name: string): Binding | undefined {
    const scope = this.#holder(name);
    const binding = scope?.bindings.get(name);
    if (binding?.kind === "variable") scope!.captured?.add(name);
    return binding;
  }

  /** The declaration of the variable `name` when it is one that a block shares with the code that created it. */
  public sharedSite(name: string): VariableSite | undefined {
    const scope = this.#holder(name);
    return (scope?.captured ?? null) === null ? undefined : scope!.bindings.get(name)!.site;
  }

  /** The binding of `name`, without counting it as a use of a variable that a block shares. */
  public lookup(name: string): Binding | undefined {
    return this.#holder(name)?.bindings.get(name);
  }

  /** Whether a variable in reach was refused `name`. */
  public isRefused(name: string): boolean {
    // oxlint-disable-next-line typescript/no-this-alias -- EVIDENCE: invariant: a loop variable walks the parent chain from this scope; no closure captures it.
    for (let scope: SemanticScope | null = this; scope !== null; scope = scope.parent)
      if (scope.refusedVariables.has(name)) return true;
    return false;
  }

  /** The scope of the `name` that code here sees: for a block, not a variable that its file declares after creating it. */
  #holder(name: string): SemanticScope | undefined {
    let seen = Infinity;
    // oxlint-disable-next-line typescript/no-this-alias -- EVIDENCE: invariant: a loop variable walks the parent chain from this scope; no closure captures it.
    for (let scope: SemanticScope | null = this; scope !== null; scope = scope.parent) {
      const binding = scope.bindings.get(name);
      if (binding !== undefined && (binding.site?.span.start.offset ?? 0) <= seen) return scope;
      seen = scope.seen;
    }
    return undefined;
  }

  public declare(name: string, binding: Binding): boolean {
    if (this.#holder(name) !== undefined) return false;
    this.bindings.set(name, binding);
    if (this.#indexed) this.#names.add(name);
    return true;
  }

  /** As `nearestName`, among the names in reach here whose binding `stands` at the place; it counts as no use of one. */
  public nearest(name: string, stands: (binding: Binding) => boolean): string | null | undefined {
    // oxlint-disable-next-line typescript/no-this-alias -- EVIDENCE: invariant: a loop variable walks the parent chain from this scope; no closure captures it.
    for (let scope: SemanticScope | null = this; scope !== null; scope = scope.parent) {
      if (scope.#indexed) continue;
      scope.#indexed = true;
      for (const known of scope.bindings.keys()) this.#names.add(known);
    }
    return this.#names.nearest(name, (candidate) => {
      const binding = this.lookup(candidate);
      return binding !== undefined && stands(binding);
    });
  }
}
