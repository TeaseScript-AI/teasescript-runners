/**
 * What the script can do, in the order in which it does it. A body (a file, a function or a block) holds steps and the
 * ways between them, and a step names each step whose value it takes, in the order of evaluation. Everything after the
 * reading of the syntax asks only this.
 */
import type {
  AssignmentStatement,
  Block,
  CallExpression,
  Expression,
  FunctionDeclaration,
  FunctionParameter,
  GlobalStatement,
  IfStatement,
  LetStatement,
  Statement,
} from "../../ast.js";
import type { TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";

export type { Statement };

/** A variable of the script, declared by a line of the body that owns it. */
export interface Variable {
  readonly kind: "variable";
  readonly name: string;
  readonly owner: Body;
  readonly isConstant: boolean;
  /** The type that is written for it, as the plan has it. */
  readonly written: TypePlan | null;
  parameter: Parameter | null;
  /** Every step that stores into it, in the order of the source, its declaration first. */
  readonly stores: (Store | Each)[];
}
export interface Parameter {
  readonly kind: "parameter";
  readonly index: number;
  readonly node: FunctionParameter;
  readonly variable: Variable;
  /** The value of a call that leaves it out, with the steps that work it out in the function's own frame. */
  readonly fallback: { readonly value: Step; readonly way: Way } | null;
}

export interface Body {
  readonly kind: "file" | "function" | "block";
  readonly name: string;
  readonly file: number;
  readonly node: Block | FunctionDeclaration | null;
  /** The body whose line shows a block, and whose variables it shares. */
  readonly shownIn: Body | null;
  readonly parameters: readonly Parameter[];
  readonly writtenResult: TypePlan | null;
  /** The same as it is written, for a message. */
  readonly nameOfResult: string | null;
  way: Way;
  readonly steps: Step[];
  /** The calls of a function, or the line that shows a block. */
  readonly runBy: (Call | Show)[];
}

interface Base {
  /** Its number inside its own body. */
  readonly number: number;
  readonly body: Body;
  /** Where it stands in the source: the order of the stores into a place. */
  readonly at: number;
  readonly span: SourceSpan;
}
export type Literal = Base & {
  readonly kind: "literal";
  readonly value: string | number | boolean | null;
  /** That a number is written as one that may have decimals, as `4.0` is (ADR 0021 rule 2.2). */
  readonly isDecimal: boolean;
};
/** A text: what is written, and what each `${…}` shows, in their order. */
export type Text = Base & {
  readonly kind: "text";
  readonly parts: readonly (string | Step)[];
  /** The steps among them. */
  readonly shown: readonly Step[];
};
export type List = Base & {
  readonly kind: "list";
  readonly cells: readonly Step[];
  readonly nodes: readonly Expression[];
  /** What takes it: a written type there is the literal's own (V30 §12). */
  goesInto: Step | Parameter | null;
};
export type Read = Base & { readonly kind: "read"; readonly variable: Variable };
/** A name that the host gives a value: it comes from outside. */
export type Host = Base & { readonly kind: "host"; readonly name: string };
export type Part = Base & {
  readonly kind: "part";
  readonly of: Step;
  readonly index: Step;
  /** Whether it is compared with `null`, or a part of it is: an item that is not there counts as `null` there. */
  isTested: boolean;
};
export type Call = Base & {
  readonly kind: "call";
  readonly callee: Body;
  readonly args: readonly Step[];
  readonly node: CallExpression;
};
export type Sum = Base & {
  readonly kind: "sum";
  readonly operator: "+" | "-";
  readonly left: Step;
  readonly right: Step;
};
export type Compare = Base & {
  readonly kind: "compare";
  readonly operator: "<" | "<=" | ">" | ">=";
  readonly left: Step;
  readonly right: Step;
};
export type NullTest = Base & {
  readonly kind: "nullTest";
  readonly operator: "==" | "!=";
  readonly of: Step;
  /** Whether the `null` is written on the left. */
  readonly isTurned: boolean;
  /** What is tested, without its parentheses. */
  readonly node: Expression;
};
export type Ask = Base & { readonly kind: "ask"; readonly question: Step };
export type Store = Base & {
  readonly kind: "store";
  readonly variable: Variable;
  readonly value: Step;
  readonly isDeclaration: boolean;
  readonly node: LetStatement | GlobalStatement | AssignmentStatement;
};
/** One round of a `for`: the next item of a list goes into the loop's variable. */
export type Each = Base & { readonly kind: "each"; readonly variable: Variable; readonly of: Step };
export type Say = Base & {
  readonly kind: "say";
  readonly value: Step;
  readonly isInstant: boolean;
};
/** The length is null where it is written out, as in `wait 5 s`: nothing is asked of it. */
export type Wait = Base & {
  readonly kind: "wait";
  readonly length: Step | null;
  /** That it is `wait 0 s`, which goes on at once (V30 §27). */
  readonly isNothing: boolean;
};
export type Show = Base & {
  readonly kind: "show";
  readonly caption: Step;
  readonly block: Body;
  readonly node: Block;
};
export type Condition = Base & { readonly kind: "condition"; readonly value: Step };
export type Count = Base & { readonly kind: "count"; readonly value: Step };
export type Return = Base & {
  readonly kind: "return";
  readonly value: Step | null;
  readonly node: Extract<Statement, { kind: "returnStatement" }>;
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
  | NullTest
  | Ask
  | Store
  | Each
  | Say
  | Wait
  | Show
  | Condition
  | Count
  | Return
  | Exit;

/**
 * The ways through a body. `runs` is what ADR 0021 rule 1.11 decides, from literals and switch names alone: "both" ways
 * of a fork may run, or only one; a loop runs its body "maybe", "surely" once or more, "endlessly" (nothing comes after it),
 * or "never". `asWritten` is the same from the fixed values that stand there alone. Both are known once the whole text is read.
 */
export type Way = readonly Turn[];
export type ForkRuns = "both" | Side;
export type LoopRuns = "maybe" | "surely" | "endlessly" | "never";
/** One side of a fork, or what a loop goes round by or ends with. */
export type Side = "first" | "second";
export type Turn =
  | { readonly kind: "step"; readonly step: Step }
  /** Where a line of the source begins, also one that does nothing. */
  | { readonly kind: "line"; readonly node: Statement }
  | {
      readonly kind: "fork";
      readonly node: IfStatement;
      readonly runs: ForkRuns;
      readonly asWritten: ForkRuns;
      readonly condition: Step;
      readonly test: Test | null;
      readonly first: Way;
      readonly second: Way;
      /** The number of the last step that stands before what follows it. */
      readonly last: number;
    }
  | {
      readonly kind: "loop";
      readonly node: Extract<
        Statement,
        { kind: "whileStatement" | "repeatStatement" | "forStatement" }
      >;
      readonly runs: LoopRuns;
      readonly asWritten: LoopRuns;
      /** What is evaluated before each round, and once more before the loop ends. */
      readonly head: Way;
      readonly condition: Step | null;
      readonly test: Test | null;
      readonly body: Way;
      /** The number that its first step has, and in how many statements it stands. */
      readonly first: number;
      readonly nested: number;
    };
/** `x == null` or `xs[0] != null` as a condition: on which way the value is `null` (V30 §13). */
export interface Test {
  readonly tested: Read | Part;
  readonly by: NullTest;
  readonly nullOn: Side;
}

/** A form that the checker does not take yet, by name. */
export interface NotTaken {
  readonly form: string;
  readonly span: SourceSpan;
}
/** A type that the language does not allow, wherever it is written. */
export interface NoType {
  readonly why: string;
  readonly span: SourceSpan;
}

export interface Script {
  readonly files: readonly Body[];
  /** Every body, a function's before those of the blocks it shows. */
  readonly bodies: readonly Body[];
  readonly variables: readonly Variable[];
  readonly notTaken: readonly NotTaken[];
  readonly noTypes: readonly NoType[];
  /** The first body with statements that nest too deep, or null. */
  readonly tooDeep: Body | null;
}
