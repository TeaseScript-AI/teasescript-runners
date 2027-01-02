import type {
  AssignmentStatement,
  BinaryExpression,
  Block,
  CallArgument,
  CallExpression,
  Expression,
  FileTarget,
  FunctionDeclaration,
  FunctionParameter,
  GlobalStatement,
  Identifier,
  InteractionExpression,
  LetStatement,
  LoadExpression,
  Program,
  Statement,
} from "../ast.js";
import type { Diagnostic } from "../diagnostics.js";
import type { ConstantWrite } from "../constant-rules.js";
import type { CatalogImage } from "../image-catalog.js";
import type { Sharing } from "../operation-checks.js";
import type {
  AddCheckPlan,
  PartCheckPlan,
  PlanTag,
  PreparedFormShape,
  TypeCheckPlan,
  TypePlan,
} from "../plan/model.js";
import type { VariableSite } from "../semantic/scope.js";
import type { SourceSpan } from "../source.js";
import type { SpeakerFlowInput } from "../speaker-flow.js";
import type { KnownValue } from "../static-evaluation.js";
import type { WayFacts } from "../way-facts.js";

/**
 * The boundary in front of the type analysis of a project (ADR 0021): the compiler hands it the parsed files and what
 * name checking found, and takes back what lowering and the checks that follow the plan consume; the compiler never
 * sees how a backend decides them. An analysis past a limit of the compiler throws `TypeAnalysisRefused` instead of an
 * outcome.
 */
export interface TypeAnalysisBackend {
  /** `checker` is the new type checker (#7927), which only a caller that hands it over asks. */
  readonly name: "core" | "checker";
  analyze(request: TypeAnalysisRequest): TypeAnalysisOutcome;
}

/** A limit of the compiler an analysis can pass: its work limit, statement nesting, read depth or value depth. */
export type AnalysisLimit = "work" | "nesting" | "read-depth" | "value-depth";

/**
 * An analysis past a limit of the compiler (ADR 0021 rule 1.10, #2801): no plan, and `TSC012` at `span` of file `file`
 * (project order). Work and read depth: the costliest function at its name, or a file's top level at its start
 * (`place`); nesting: the function or top level holding the first block too deep; value depth: the value or the store.
 */
export class TypeAnalysisRefused extends Error {
  public constructor(
    readonly limit: AnalysisLimit,
    readonly file: number,
    readonly span: SourceSpan,
    readonly place: "function" | "file",
  ) {
    super(`The type analysis passed its ${limit} limit.`);
    this.name = "TypeAnalysisRefused";
  }
}

/** A file of the project as the analysis reads it. */
export interface TypeAnalysisFile {
  readonly path: string;
  readonly program: Program;
  /** The file's text, which names the operands an obligation checks (the coarse core). */
  readonly source?: string;
  /** The files each glob target may start, from name checking, as the lowering takes them. */
  readonly picks?: ReadonlyMap<FileTarget, readonly string[]>;
}

export interface TypeAnalysisRequest {
  /** The project's files with their parsed programs, in project order. */
  readonly files: readonly TypeAnalysisFile[];
  readonly options: TypeCheckOptions;
  /** Hears of each file whose source the analysis enters, so a stack exhaustion is blamed on the right file. */
  readonly onFile?: (file: number) => void;
}

export interface TypeAnalysisOutcome {
  /** What the compiler consumes: diagnostics, runtime checks, form shapes, way facts, speaker input, storage plans. */
  readonly checked: TypeCheckResult;
  /** The bodies of the plan with the checks of each, which then stand in place of all other checks. */
  readonly bodies?: PlannedBodies;
  /** The settled analysis facts, in a form that two analyses of the same sources can be compared by. */
  facts(): SolvedTypeFacts;
}

export interface TypeCheckOptions {
  readonly globals?: readonly string[];
  readonly builtins?: readonly string[];
  /**
   * The analysis's work limit (`CompileOptions.typeAnalysisWorkLimit`), which the compiler has validated; the coarse
   * core's default without it (`allowanceFor`).
   */
  readonly typeAnalysisWorkLimit?: number;
  /** The package images that tag queries search, when the compilation was given them. */
  readonly imageCatalog?: readonly CatalogImage[];
  /** Whether some file of the project takes photos with tags, which join the catalog at runtime. */
  readonly capturesTaggedPhotos?: boolean;
  /**
   * The project's files with the tags of their headers, which script tag queries match; `null` tags for a file of
   * declarations only, which is never picked or listed.
   */
  readonly scriptCatalog?: readonly {
    readonly path: string;
    readonly tags: readonly PlanTag[] | null;
  }[];
  /**
   * The declarations of the variables that a timer, media, or button block shares and assigns or changes in place, with
   * how, from name checking.
   */
  readonly sharedWrites?: ReadonlyMap<VariableSite, Sharing>;
  /**
   * The `let` declarations and globals whose variables some code assigns, stores into, or changes or reorders in place,
   * from name checking. Every other one keeps its first value, which counts as known (see `KnownValues`). Without it,
   * no variable counts as known.
   */
  readonly written?: {
    readonly lets: ReadonlySet<LetStatement>;
    readonly globals: ReadonlySet<string>;
  };
  /**
   * The speaker that each `speaker` names, where a message names it with `as` or its properties use it, from name
   * checking.
   */
  readonly speakers?: ReadonlyMap<Identifier, string>;
}

/** The names that the dict or the object of a variable can ever hold, and whether these are all of them. */
export interface HeldNames {
  readonly of: "dict" | "object";
  readonly names: ReadonlySet<string>;
  /** Whether it can hold no other name: every line that adds one writes it, and none comes from outside the script. */
  readonly closed: boolean;
}

export interface TypeCheckResult {
  /** The diagnostics of each file, in project order. */
  readonly diagnostics: readonly (readonly Diagnostic[])[];
  /** The runtime checks of values the compiler cannot know, by the source of the instruction that stores them. */
  readonly runtimeChecks: ReadonlyMap<RuntimeCheckSite, TypeCheckPlan>;
  /** The result shape the runtime needs for each `askForm`. */
  readonly formShapes: ReadonlyMap<InteractionExpression, PreparedFormShape>;
  /** Which ways through the source can run, which the checks that follow the compiled plan take from the check. */
  readonly ways: WayFacts;
  /**
   * The statements that the check found never run once their function, block, or file runs, which its narrowing and its
   * loop effects follow: the plan's reachability finds the same ones (reachability-differential.test.ts).
   */
  readonly unreachable: ReadonlySet<Statement>;
  /** What the flow check of speaker properties needs from the check, once the project is lowered (V30 §37). */
  readonly speakerFlow: SpeakerFlowInput;
  /**
   * For each storage key written as a string literal that a load gives a type, the type that every load of it accepts,
   * which a saved value has to fit when the script runs (ADR 0021 §6), sorted by key.
   */
  readonly storageTypes: readonly { readonly key: string; readonly type: TypePlan }[];
  /** The value an expression of the source is known to have, for the checks that follow the plan (see `KnownValues`). */
  readonly known: (expression: Expression) => KnownValue | undefined;
  /**
   * `ways` where no test that a `TSV081` tells of has a known answer, `null` without such a test: code that never runs
   * in `ways` alone gets no second warning (#9434).
   */
  readonly untoldWays: WayFacts | null;
  /** The runtime checks the coarse core owes (see `CoreRuntimeChecks`). */
  readonly coreChecks?: CoreRuntimeChecks;
}

/**
 * The runtime checks of the discharge map's new rows, as plan content that only the coarse core emits, so a legacy plan
 * keeps today's runtime behaviour until the core is selected (D7;
 * docs/specifications/type-inference-accepted-record/oracles.md#section-obligation-discharge).
 */
export interface CoreRuntimeChecks {
  /** The collection literals' cells checked where the literal is built (#4461), each by its cell's expression. */
  readonly cellChecks?: ReadonlyMap<Expression, TypeCheckPlan>;
  /** The property stores into an object that may lack the property (C5c): the store requires it. */
  readonly requireExisting: ReadonlySet<AssignmentStatement>;
  /**
   * The writes through a constant that may reach its ordinary data or a speaker or a handle (V30 §12): the run stops
   * one that reaches data.
   */
  readonly constantWrites?: ReadonlyMap<AssignmentStatement | CallExpression, ConstantWrite>;
  /** The list `get` calls whose index may be no whole number (C2): the call rejects it. */
  readonly indexChecks: ReadonlySet<CallExpression>;
  /** The check of the fallback of an `otherwise`, or of a call's `default:`, where it is selected (C10). */
  readonly fallbackChecks: ReadonlyMap<BinaryExpression | CallExpression, TypeCheckPlan>;
  /** The type a `fromJson` call reads its JSON as (F18, ADR 0021 rule 2.6). */
  readonly expected: ReadonlyMap<CallExpression, TypePlan>;
  /** The typed loads, each read by field by its type, a bad or missing part taken from its default (ADR 0021 rule 6.5). */
  readonly repairs: ReadonlySet<LoadExpression>;
  /** The checks of parts below a store's destination whose whole the core leaves unchecked (#1224). */
  readonly partChecks: ReadonlyMap<LetStatement | AssignmentStatement, readonly PartCheckPlan[]>;
  /** The list adds whose receiver's items settle its element when the script runs, with their checks (#3706). */
  readonly addChecks?: ReadonlyMap<CallExpression, AddCheckPlan>;
  /** The stores `old = fresh` into a parameter without a written type whose check `old`'s value chooses (#2768). */
  readonly chosenChecks?: ReadonlyMap<AssignmentStatement, ChosenCheck>;
}

/**
 * The bodies that the plan holds. A function has one, or one for each group of its calls that asks other checks, other
 * stops or other bodies of the functions it calls (ADR 0033, decision 11). A file has one.
 */
export interface PlannedBodies {
  readonly files: readonly PlannedBody[];
  readonly functions: ReadonlyMap<FunctionDeclaration, readonly PlannedBody[]>;
}

/** One body as the lowering writes it: a file's lines, a function, or a block that a line shows. */
export interface PlannedBody {
  readonly checks: readonly PlannedCheck[];
  /** The places of which the language asks a type and that get no check, each with why. */
  readonly unchecked: readonly UncheckedPlace[];
  /** The body that each call in it runs, and that each line which shows a block shows. */
  readonly runs: ReadonlyMap<CallExpression | Block, PlannedBody>;
}

/** One check of the plan. The lowering reads the whole list in one place, so a kind that it does not read has no row. */
export interface PlannedCheck {
  readonly place: CheckedPlace;
  readonly check: TypeCheckPlan | AddCheckPlan | ByValueCheck;
}

export interface UncheckedPlace {
  readonly place: CheckedPlace;
  readonly why: UncheckedReason;
}
/**
 * `any`: the creator wrote a type that takes every value. `unknown`: nothing in the script says a type, and a warning
 * says so. `handle`: a value that the engine alone makes. `never`: no call comes to this line, which stops the Tease
 * itself. `plain`, at a `shown` place alone: a value that holds no other values, so that no list leaves there.
 */
export type UncheckedReason = "any" | "unknown" | "handle" | "never" | "plain";

/** The check of a store into a variable whose kind is not known: what stands in it at that moment chooses the type. */
export interface ByValueCheck {
  /** Each way is tried in turn. */
  readonly by: readonly { readonly when: TypePlan; readonly type: TypePlan }[];
  /** What the value has to fit where no way holds, or null: then it goes in. */
  readonly otherwise: TypePlan | null;
  /** The variable. */
  readonly name: string;
  readonly place: string;
}

/** What takes the value that a check looks at, by the node of the source that the plan is written from. */
export type CheckedPlace =
  | { readonly kind: "store"; readonly node: LetStatement | GlobalStatement | AssignmentStatement }
  | { readonly kind: "argument"; readonly node: CallArgument }
  | { readonly kind: "default"; readonly node: FunctionParameter }
  | { readonly kind: "return"; readonly node: Extract<Statement, { kind: "returnStatement" }> }
  /** An element of a list literal, without its parentheses. */
  | { readonly kind: "cell"; readonly node: Expression }
  /** A list that leaves the script, as where a line shows it: the whole list is looked at. */
  | { readonly kind: "shown"; readonly node: Expression }
  /** What `xs.add(…)` puts into the list. */
  | { readonly kind: "add"; readonly node: CallExpression }
  /** A line that the checker says no call of this kind comes to: coming there stops the Tease. */
  | { readonly kind: "closed"; readonly node: Statement }
  /** What a variable holds behind a line that changed it: the whole value is looked at. */
  | { readonly kind: "after"; readonly node: Statement; readonly name: string }
  /** A store that `ByValueCheck` checks. */
  | { readonly kind: "standing"; readonly node: AssignmentStatement }
  /** The end of a function whose written result takes no `null`, which is what it gives there. */
  | { readonly kind: "end"; readonly node: FunctionDeclaration };

/**
 * The check of a store `old = fresh` that the parameter's value before it chooses (V30 §11; accepted record r4-540): the
 * store runs where `old` holds one of `kinds` and `fresh` fits that one; any other value of `old` stops there.
 */
export interface ChosenCheck {
  /** The families the parameter's calls and default bring, a whole number counted as a `number` where one widens. */
  readonly kinds: readonly ("integer" | "number" | "string" | "boolean")[];
  /** The receiving place as the message names it (`TypeCheckPlan.place`). */
  readonly place: string;
}

/** No core checks, which lowering reads for a legacy result. */
export const NO_CORE_CHECKS: CoreRuntimeChecks = {
  requireExisting: new Set(),
  indexChecks: new Set(),
  fallbackChecks: new Map(),
  expected: new Map(),
  repairs: new Set(),
  partChecks: new Map(),
};

/**
 * Where a value is stored in a place of known type: a `let` or assignment, the start value of a `global`, a list or
 * set `add` call, the default of a dict `get` call, an argument of an author function, a parameter default, or a
 * `return`.
 */
export type RuntimeCheckSite =
  | LetStatement
  | GlobalStatement
  | AssignmentStatement
  | CallExpression
  | CallArgument
  | FunctionParameter
  | Extract<Statement, { kind: "returnStatement" }>
  | LoadExpression;

/** A source site: the index of its file in the project and the offsets of its span in that file's source. */
export interface FactSite {
  readonly file: number;
  readonly start: number;
  readonly end: number;
}

/**
 * A type as `typeKey` writes it in detail (see `storage-types.ts`): `integer`, `list<(null|string)>`,
 * `{"a":integer,"b":?}`, `(integer|string)`, `integer{1|2}` for a scalar restricted to values; `?` for a place no
 * value decided yet, `?null` for one that so far took only null, `!` after a place that a value the compiler cannot
 * know reached, and `+` in an object whose properties may be more than the known ones.
 */
export type TypeText = string;

/**
 * The facts a type analysis settled on, each at the source site it belongs to, sorted by file, start, and end offset.
 * Types are texts, so facts of two builds or two backends compare as data; a lookup by site is a consumer's own index.
 */
export interface SolvedTypeFacts {
  /** The `let`, `global`, parameter, and loop variable declarations with the type each variable keeps. */
  readonly bindings: readonly {
    readonly site: FactSite;
    /** The declaration's node kind: `letStatement`, `globalStatement`, `functionParameter`, `forStatement`, `identifier`. */
    readonly kind: string;
    readonly name: string;
    readonly type: TypeText;
  }[];
  /** Every checked expression with the type the analysis gave it. */
  readonly values: readonly {
    readonly site: FactSite;
    readonly kind: string;
    readonly type: TypeText;
  }[];
  /** Each read of a variable with the declaration it resolved to; a host global has none. */
  readonly reads: readonly {
    readonly site: FactSite;
    readonly name: string;
    readonly binding: FactSite | null;
  }[];
  /**
   * Author functions: the parameter types their declaration and defaults give, the parameters as the body accepts
   * them, and the result. `null` stands for a part the analysis did not compute; a part it computed but could not
   * know is the text `unknown`. The legacy check completes every declared function, called or not (ADR 0021 §1.6).
   */
  readonly functions: readonly {
    readonly site: FactSite;
    readonly name: string;
    readonly parameters: readonly TypeText[] | null;
    readonly accepted: readonly TypeText[] | null;
    readonly result: TypeText | null;
  }[];
  /** The declared speakers with the types of their custom properties, by name. */
  readonly speakers: readonly {
    readonly name: string;
    readonly properties: readonly { readonly name: string; readonly type: TypeText }[];
  }[];
  /** The custom property names that no speaker keeps a type for. */
  readonly uncheckedProperties: readonly string[];
  /** Each storage key written as a string literal that a load gives a type, with the view of each of its loads. */
  readonly storage: readonly {
    readonly key: string;
    /** The type every load accepts, which a saved value has to fit. */
    readonly type: TypeText;
    /** Whether a load declares the type by the variable it starts or is assigned to. */
    readonly declared: boolean;
    readonly loads: readonly {
      readonly site: FactSite;
      readonly type: TypeText;
      readonly declared: boolean;
    }[];
  }[];
}
