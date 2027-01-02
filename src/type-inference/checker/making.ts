/**
 * The graph as it is made: the body and the way that the next step goes into, the names in sight, and each form that the
 * checker does not take yet, which is refused by name so that nothing in a script goes unseen.
 */
import type { Expression, Program, Statement, TypeAnnotation } from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import type { SourceSpan } from "../../source.js";
import { unwrap } from "../../expression-children.js";
import { row, type Row } from "./forms.js";
import type { Body, Known, NotTaken, Step, StepOf, Turn, Variable, Way } from "./graph.js";
import type { KindTable, PlainSide } from "./kinds.js";
import { type WrittenType, writtenType } from "./written.js";

export interface Scope {
  readonly names: Map<string, Variable | Body>;
  readonly outer: Scope | null;
}
export const scopeIn = (outer: Scope | null): Scope => ({ names: new Map(), outer });

/** The files stand far enough apart for `at` to order the lines of all of them. */
const FILE = 2 ** 32;
/** How many ways may stand in each other (`compiler.checker-nesting`). */
const NESTING_LIMIT = 256;

type Bare<K extends Step["kind"]> = Omit<
  StepOf<K>,
  "kind" | "number" | "body" | "at" | "span" | "statement"
>;

export class Making {
  readonly bodies: Body[] = [];
  readonly variables: Variable[] = [];
  readonly notTaken: NotTaken[] = [];
  tooDeep: Statement | null = null;
  /** The number of the file that is being read. */
  file = 0;
  #statement: Statement | null = null;
  #way: Turn[] = [];
  #body: Body;
  #nested = 0;

  constructor(
    readonly table: KindTable,
    main: Program,
  ) {
    this.#body = this.newBody({ kind: "file", name: "main", node: main });
  }
  /** The body that is being read. */
  get body(): Body {
    return this.#body;
  }

  newBody(
    own: Pick<Body, "kind" | "name" | "node"> &
      Partial<Pick<Body, "shownIn" | "interrupt" | "writtenResult">>,
  ): Body {
    const made: Body = {
      shownIn: null,
      interrupt: null,
      writtenResult: null,
      ...own,
      file: this.file,
      parameters: [],
      way: [],
      steps: [],
      runBy: [],
      outs: [],
    };
    this.bodies.push(made);
    return made;
  }
  /** Reads something as a way of its own. */
  *wayOf(read: CompileTask<void>): CompileTask<Way> {
    const outer = this.#way;
    const own: Turn[] = [];
    this.#way = own;
    this.#nested += 1;
    if (this.#nested <= NESTING_LIMIT) yield* compileChild(read);
    else this.tooDeep ??= this.#statement;
    this.#nested -= 1;
    this.#way = outer;
    return own;
  }
  *inBody(own: Body, read: CompileTask<void>): CompileTask<void> {
    const [outer, file] = [this.#body, this.file];
    this.#body = own;
    this.file = own.file;
    own.way = yield* this.wayOf(read);
    this.#body = outer;
    this.file = file;
  }
  *inLine(statement: Statement, read: CompileTask<void>): CompileTask<void> {
    const outer = this.#statement;
    this.#statement = statement;
    this.turn({ kind: "line", node: statement });
    yield* compileChild(read);
    this.#statement = outer;
  }

  variable(
    name: string,
    written: TypeAnnotation | null,
    isConstant: boolean,
    owner: Body = this.#body,
  ): Variable {
    const made: Variable = {
      kind: "variable",
      name,
      owner,
      isConstant,
      written: this.typeOf(written),
      parameter: null,
      stores: [],
      puts: [],
      fields: null,
    };
    this.variables.push(made);
    return made;
  }
  typeOf(written: TypeAnnotation | null): WrittenType | null {
    return written === null ? null : writtenType(this.table, written);
  }

  /** The next thing that this body does. */
  add<K extends Step["kind"]>(kind: K, span: SourceSpan, own: Bare<K>): StepOf<K> {
    const body = this.#body;
    const made = {
      kind,
      ...own,
      number: body.steps.length,
      body,
      at: this.file * FILE + span.start.offset,
      span,
      statement: this.#statement,
    };
    // EVIDENCE: invariant: `own` has every field of this kind of step but those that stand here.
    const step = made as StepOf<K>;
    body.steps.push(step);
    this.#way.push({ kind: "step", step });
    this.#joins(step);
    return step;
  }
  /** What a step means for the variables and the bodies that it names. */
  #joins(step: Step): void {
    if (step.kind === "store" || step.kind === "each") step.variable.stores.push(step);
    else if (step.kind === "put") step.variable?.puts.push(step);
    else if (step.kind === "call") step.callee.runBy.push(step);
    else if (step.kind === "show") step.block.runBy.push(step);
    if (step.kind === "store" || step.kind === "put" || step.kind === "return") {
      if (step.value?.kind === "list") step.value.goesInto = step;
    } else if (step.kind === "list")
      for (const cell of step.cells) if (cell.kind === "list") cell.goesInto = step;
  }
  known(span: SourceSpan, own: Row, inputs: readonly Step[]): Known {
    return this.add("known", span, { row: own, inputs });
  }
  /** A value of which the text shows the kind and nothing else. */
  valueOf(span: SourceSpan, side: PlainSide, inputs: readonly Step[] = []): Known {
    return this.known(span, row(side, { gives: (_, table) => table.of(side) }), inputs);
  }
  /** A value leaves the script here. */
  out(node: Expression, of: Step): void {
    this.#body.outs.push({ node: unwrap(node), of });
  }
  /** Where a line begins, or something that parts the way or repeats it. */
  turn(turn: Exclude<Turn, { kind: "step" }>): void {
    this.#way.push(turn);
  }
  /** A form that is not taken: its value is one that nobody knows. */
  refuse(form: string, span: SourceSpan, inputs: readonly Step[] = []): Known {
    this.notTaken.push({ form, span, file: this.file });
    return this.valueOf(span, "unknown", inputs);
  }
}
export function lookUp(name: string, scope: Scope | null): Variable | Body | undefined {
  for (let at = scope; at !== null; at = at.outer) {
    const found = at.names.get(name);
    if (found !== undefined) return found;
  }
  return undefined;
}
