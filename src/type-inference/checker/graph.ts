/**
 * What the script can do, in the order in which it does it. A body holds steps and the ways between them, and a step
 * names each step whose value it takes. Everything after the reading of the syntax asks only this.
 */
import type {
  AssignmentStatement,
  Block,
  CallArgument,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  Program,
  Statement,
} from "../../ast.js";
import type { SourceSpan } from "../../source.js";
import type { Allowed } from "./allowed.js";
import type { Row } from "./forms.js";
import type { Shape } from "./kinds.js";
import type { WrittenType } from "./written.js";

export interface Variable {
  readonly kind: "variable";
  readonly name: string;
  readonly owner: Body;
  readonly isConstant: boolean;
  readonly written: WrittenType | null;
  parameter: Parameter | null;
  /** Every step that stores into it, and every one that puts something into what it holds, in the order of the source. */
  readonly stores: (Store | Each)[];
  readonly puts: Put[];
  /** The fields of the object that it holds, where every object that goes into it is written out. */
  fields: Fields | null;
}
export interface Fields {
  readonly of: ReadonlyMap<string, Variable>;
  /** Whether the object may come from outside, so that it may have a field that the text does not name. */
  readonly isOutside: boolean;
}
export interface Parameter {
  readonly kind: "parameter";
  readonly index: number;
  readonly node: FunctionParameter;
  readonly variable: Variable;
  /** The value of a call that leaves it out, with the steps that work it out in the function's own frame. */
  fallback: { readonly value: Step; readonly way: Way } | null;
}

/** A file, the part of a file behind a label that something goes to, a function, or a block that a line shows. */
export interface Body {
  readonly kind: "file" | "part" | "function" | "block";
  readonly name: string;
  readonly file: number;
  readonly node: Program | FunctionDeclaration | Block;
  /** The body whose line shows a block, and whose variables it shares. */
  readonly shownIn: Body | null;
  /** How a block runs; null for any other body. */
  readonly interrupt: Interrupt | null;
  readonly parameters: Parameter[];
  readonly writtenResult: WrittenType | null;
  way: Way;
  readonly steps: Step[];
  /** The calls of a function or a part, or the line that shows a block. */
  readonly runBy: (Call | Show)[];
  /** Each value that leaves the script here, as where a line shows it: a list is looked at whole there (ADR 0033). */
  readonly outs: { readonly node: Expression; readonly of: Step }[];
}
export interface Interrupt {
  readonly of: "button" | "timer" | "audio" | "video";
  /** Whether it comes in between the lines of another block too (`priorityInterrupt`). */
  readonly isHigh: boolean;
  readonly isOnce: boolean;
  /** Whether it may run at the line that starts it, as a timer of 0 seconds does. */
  readonly isNow: boolean;
}

interface Base {
  /** Its number inside its own body. */
  readonly number: number;
  readonly body: Body;
  /** Where it stands in the source, over all files: the order of the stores into a place. */
  readonly at: number;
  readonly span: SourceSpan;
  /** The line that it is a part of; null for what a file does before its first line. */
  readonly statement: Statement | null;
}
export type Scalar = string | number | boolean | null;
export type Literal = Base & { readonly kind: "literal"; readonly value: Scalar };
/** A text with something in it that is worked out. */
export type Text = Base & {
  readonly kind: "text";
  readonly parts: readonly (string | Step)[];
  readonly shown: readonly Step[];
};
export type List = Base & {
  readonly kind: "list";
  readonly shape: Shape;
  readonly cells: readonly Step[];
  /** The keys of a dict, beside its values. */
  readonly keys: readonly Step[] | null;
  readonly nodes: readonly Expression[];
  /** What takes it: a written type there is the literal's own (V30 §12). */
  goesInto: Store | Put | Return | List | Parameter | null;
};
export type Read = Base & { readonly kind: "read"; readonly variable: Variable };
export type Host = Base & { readonly kind: "host"; readonly name: string };
/** An item of a list, or the value of a key. */
export type Part = Base & {
  readonly kind: "part";
  readonly of: Step;
  readonly by: PartBy;
  /** What `get` gives where there is none; null for any other part. */
  readonly other: { readonly value: Step | null } | null;
  /** Whether it is held against `null`, or a part of it is: an item that is not there counts as `null` there. */
  isTested: boolean;
};
export type PartBy =
  | { readonly kind: "index"; readonly index: Step }
  | { readonly kind: "place"; readonly name: "first" | "last" | "random" };
export type Call = Base & {
  readonly kind: "call";
  readonly callee: Body;
  /** By the callee's parameters; undefined where the call leaves one out. */
  readonly args: readonly (Step | undefined)[];
  readonly nodes: readonly (CallArgument | undefined)[];
  /** Null for a jump to a part. */
  readonly node: CallExpression | null;
};
export type SumOperator = "+" | "-" | "*" | "/" | "%";
export type Sum = Base & {
  readonly kind: "sum";
  readonly operator: SumOperator;
  readonly left: Step;
  readonly right: Step;
};
export type Compare = Base & {
  readonly kind: "compare";
  readonly operator: "<" | "<=" | ">" | ">=";
  readonly left: Step;
  readonly right: Step;
};
export type Same = Base & {
  readonly kind: "same";
  readonly operator: "==" | "!=";
  readonly left: Step;
  readonly right: Step;
};
export type NullTest = Base & {
  readonly kind: "nullTest";
  readonly operator: "==" | "!=";
  readonly of: Step;
  readonly says: Says;
};
export type KindTest = Base & {
  readonly kind: "kindTest";
  readonly of: Step;
  /** What it asks for, and whether it is written with `is not`. */
  readonly asks: Allowed;
  readonly isNegated: boolean;
  readonly says: Says;
};
/** Whether one of the values of a `case` is the same as what the `switch` looks at. */
export type AnyOf = Base & { readonly kind: "anyOf"; readonly all: readonly Step[] };
/** An `and`, an `or` or a `not`; its parts stand in the turn of the same name. */
export type Logic = Base & { readonly kind: "logic"; readonly sides: Sides };
/** `a otherwise b`. */
export type Either = Base & { readonly kind: "either"; readonly of: Step; readonly other: Step };
export type Range = Base & { readonly kind: "range"; readonly left: Step; readonly right: Step };
export type Ask = Base & {
  readonly kind: "ask";
  readonly question: Step | null;
  readonly inputs: readonly Step[];
  readonly row: Row;
  /** The answers that it can give, where the text names them all. */
  readonly values: readonly Scalar[] | null;
};
/** A built-in function, method or property, or a value with a kind of its own: its row says all that is known of it. */
export type Known = Base & {
  readonly kind: "known";
  readonly row: Row;
  readonly inputs: readonly Step[];
};
export type Store = Base & {
  readonly kind: "store";
  readonly variable: Variable;
  readonly value: Step;
  readonly isDeclaration: boolean;
  /** Null for the store of a field of a whole object, and for what a file does before its first line. */
  readonly node: Statement | null;
};
/** One round of a `for`: the next item, or the next key, goes into the loop's variable. */
export type Each = Base & {
  readonly kind: "each";
  readonly variable: Variable;
  readonly of: Step;
  readonly takes: "items" | "keys";
};
/** Something goes into a collection. */
export type Put = Base & {
  readonly kind: "put";
  readonly into: Step;
  readonly how: "index" | "add" | "addAll";
  readonly value: Step;
  readonly index: Step | null;
  /** The variable that holds the collection, and how many steps into it: 1 for an item of its own. */
  readonly variable: Variable | null;
  readonly depth: number;
  readonly node: AssignmentStatement | CallExpression;
};
export type Say = Base & {
  readonly kind: "say";
  readonly value: Step;
  readonly isInstant: boolean;
};
/** The script waits here, so that an interrupt may run. `length` is null where nothing is asked of it. */
export type Wait = Base & {
  readonly kind: "wait";
  readonly length: Step | null;
  /** That it is `wait 0 s`, which goes on at once (V30 §27). */
  readonly isNothing: boolean;
};
/** A block counts from here on (ADR 0044, rule 8). */
export type Show = Base & {
  readonly kind: "show";
  readonly caption: Step | null;
  readonly block: Body;
  readonly node: Block;
};
/** The value of a button, a timer, a sound or a video. */
export type Handle = Base & {
  readonly kind: "handle";
  readonly side: "permanentButton" | "timer" | "media";
  readonly blocks: readonly Body[];
};
/** These blocks run no more; `of` is the handle that names them, where no list does. */
export type Gone = Base & {
  readonly kind: "gone";
  readonly of: Step | null;
  /** Filled as the text is read: a `goto` takes away also what a later line of the text shows. */
  readonly blocks: readonly Body[];
};
/** A changed `remaining`: a timer of which nobody knows any more when it runs. */
export type Stir = Base & { readonly kind: "stir"; readonly of: Step };
export type Condition = Base & { readonly kind: "condition"; readonly value: Step };
export type Count = Base & { readonly kind: "count"; readonly value: Step };
export type Return = Base & {
  readonly kind: "return";
  readonly value: Step | null;
  /** Null where a part of a file ends with a jump. */
  readonly node: Extract<Statement, { kind: "returnStatement" }> | null;
};
export type Exit = Base & { readonly kind: "exit" };

export type Step =
  | Literal
  | Text
  | List
  | Read
  | Host
  | Part
  | Call
  | Sum
  | Compare
  | Same
  | NullTest
  | KindTest
  | AnyOf
  | Logic
  | Either
  | Range
  | Ask
  | Known
  | Store
  | Each
  | Put
  | Say
  | Wait
  | Show
  | Handle
  | Gone
  | Stir
  | Condition
  | Count
  | Return
  | Exit;
export type StepOf<K extends Step["kind"]> = Extract<Step, { kind: K }>;

/**
 * The ways through a body. Which of them can run is told from what the text fixes alone. A loop runs its body `maybe`,
 * `surely` once or more, `endlessly` (only a `break` leaves it), or `never`.
 */
export type Way = readonly Turn[];
export type LoopRuns = "maybe" | "surely" | "endlessly" | "never";
export type Turn =
  | { readonly kind: "step"; readonly step: Step }
  /** Where a line of the source begins, also one that does nothing. */
  | { readonly kind: "line"; readonly node: Statement }
  | Fork
  | Loop
  | { readonly kind: "logic"; readonly step: Logic }
  /** The right side of `otherwise`, which runs only where the left one is `null`. */
  | {
      readonly kind: "either";
      readonly step: Either;
      readonly test: Test | null;
      readonly node: Expression;
      readonly way: Way;
    }
  | { readonly kind: "break" }
  | { readonly kind: "continue" };
/** An `if` with each `else if`, or a `switch`: the first branch whose condition is true, else the last way. */
export interface Fork {
  readonly kind: "fork";
  readonly branches: readonly Branch[];
  readonly last: Way;
  /** Where the last way stands in the source, or the whole where there is none. */
  readonly span: SourceSpan;
}
export interface Branch {
  /** What is evaluated before the branch is taken or not. */
  readonly head: Way;
  readonly condition: Step;
  readonly test: Test | null;
  /** Whether it is taken where the script comes to it: `maybe`, or what the text fixes. */
  readonly runs: "maybe" | "always" | "never";
  readonly way: Way;
  readonly span: SourceSpan;
}
export interface Loop {
  readonly kind: "loop";
  readonly runs: LoopRuns;
  /** What is evaluated before each round, and once more before the loop ends. */
  readonly head: Way;
  readonly condition: Step | null;
  readonly test: Test | null;
  /** How often, or what it goes through; null for a `while`. */
  readonly by: Step | null;
  readonly body: Way;
}
/** The parts of a condition, each with its steps in a way of its own, for the right side may not run. */
export type Sides =
  | { readonly kind: "plain"; readonly way: Way; readonly value: Step; readonly test: Test | null }
  | { readonly kind: "not"; readonly of: Sides }
  | { readonly kind: "and" | "or"; readonly parts: readonly Sides[] };

/** The sides that a test leaves of a value where it is true, and where it is false. */
export interface Says {
  readonly onTrue: Allowed;
  readonly onFalse: Allowed;
}
/** What a condition says of a variable or a part. */
export interface Test extends Says {
  readonly tested: Read | Part;
}

/** A form that the checker does not take yet, by name: a script that has one is refused. */
export interface NotTaken {
  readonly form: string;
  readonly span: SourceSpan;
  readonly file: number;
}
export interface Script {
  /** What runs first: the start values of every file, and then `main`. */
  readonly main: Body;
  /** Every body, a function's before those of the blocks it shows. */
  readonly bodies: readonly Body[];
  readonly variables: readonly Variable[];
  readonly notTaken: readonly NotTaken[];
  /** The first line that stands in too many others, or null (`compiler.checker-nesting`). */
  readonly tooDeep: Statement | null;
  readonly paths: readonly string[];
}
/** Whether other lines run it and go on behind them: a function, or a part of a file. */
export const isCalled = ({ kind }: Body): boolean => kind === "function" || kind === "part";
