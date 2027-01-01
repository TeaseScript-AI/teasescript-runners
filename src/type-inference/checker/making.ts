/**
 * The graph as it is made: the body and the way that the next step goes into, the names in sight, and each form that the
 * checker does not take yet, which is refused by name so that nothing in a script goes unseen.
 */
import type { TypeAnnotation } from "../../ast.js";
import type { TypePlan } from "../../plan/model.js";
import type { SourceSpan } from "../../source.js";
import { typeFromAnnotation } from "../../static-types/annotations.js";
import { typeName } from "../../static-types/type-names.js";
import { typePlan } from "../../type-plans.js";
import {
  type Body,
  type Literal,
  type NotTaken,
  type NoType,
  type Step,
  type Turn,
  type Variable,
  type Way,
} from "./graph.js";
import { formOf } from "./forms.js";

export interface Scope {
  readonly names: Map<string, Variable | Body>;
  readonly outer: Scope | null;
}
type Base = Pick<Step, "number" | "body" | "at" | "span">;
/** The files stand far enough apart for `at` to order the lines of all of them. */
const FILE = 2 ** 32;
const TAKEN_TYPES: ReadonlySet<string> = new Set([
  "integer",
  "number",
  "string",
  "boolean",
  "null",
  "list",
]);

export class Making {
  readonly bodies: Body[] = [];
  readonly variables: Variable[] = [];
  readonly notTaken: NotTaken[] = [];
  readonly noTypes: NoType[] = [];
  readonly #file: number;
  /** The way that the lines read so far go into. */
  #way: Turn[] = [];
  #body: Body;

  constructor(file: number) {
    this.#file = file;
    this.#body = this.newBody({
      kind: "file",
      name: "main",
      node: null,
      shownIn: null,
      parameters: [],
      writtenResult: null,
      nameOfResult: null,
    });
  }
  /** The body that is being read. */
  get body(): Body {
    return this.#body;
  }

  newBody(own: Omit<Body, "file" | "way" | "steps" | "runBy">): Body {
    const made: Body = { ...own, file: this.#file, way: [], steps: [], runBy: [] };
    this.bodies.push(made);
    return made;
  }
  /** Reads lines as a way of their own. */
  wayOf(read: () => void): Way {
    const outer = this.#way;
    const own: Turn[] = [];
    this.#way = own;
    read();
    this.#way = outer;
    return own;
  }
  inBody(own: Body, read: () => void): void {
    const outer = this.#body;
    this.#body = own;
    own.way = this.wayOf(read);
    this.#body = outer;
  }
  variable(
    name: string,
    written: TypeAnnotation | null,
    isConstant: boolean,
    scope: Scope,
    owner = this.#body,
  ): Variable {
    const made: Variable = {
      kind: "variable",
      name,
      owner,
      isConstant,
      written: this.typeOf(written),
      parameter: null,
      stores: [],
    };
    this.variables.push(made);
    scope.names.set(name, made);
    return made;
  }
  /**
   * What a written type means, in the words that the plan has for it: the only place where the checker reads one. A type
   * that it does not take yet is refused by name, and one that holds nothing but `null` is none (ADR 0021 rule 3.3).
   */
  typeOf(written: TypeAnnotation | null): TypePlan | null {
    if (written === null) return null;
    const next = [written];
    for (const type of next) {
      if (type.kind === "listType") next.push(type.element);
      else if (type.kind === "optionalType") next.push(type.value);
      else if (type.kind === "unionType") next.push(...type.members);
      else if (type.kind !== "namedType" || !TAKEN_TYPES.has(type.name))
        this.#refused(
          `\`${type.kind === "namedType" ? type.name : type.kind}\` as a written type`,
          type.span,
        );
    }
    const type = typePlan(typeFromAnnotation(written));
    if (type !== null && holdsOnlyNull(type))
      this.noTypes.push({
        why: "This type can hold nothing but `null`. Write the type of the value beside it, such as `string?` or `(string | null)[]`.",
        span: written.span,
      });
    return type;
  }
  nameOf(written: TypeAnnotation | null): string | null {
    return written === null ? null : typeName(typeFromAnnotation(written));
  }
  lookUp(name: string, scope: Scope | null): Variable | Body | undefined {
    for (let at = scope; at !== null; at = at.outer) {
      const found = at.names.get(name);
      if (found !== undefined) return found;
    }
    return undefined;
  }
  #refused(form: string, span: SourceSpan): void {
    this.notTaken.push({ form, span });
  }
  refuse(form: string, span: SourceSpan): Step {
    this.#refused(form, span);
    return this.add<Literal>(
      (base) => ({ ...base, kind: "literal", value: null, isDecimal: false }),
      span,
    );
  }
  /** The next thing that this body does. */
  add<T extends Step>(make: (base: Base) => T, span: SourceSpan): T {
    const body = this.#body;
    const number = body.steps.length;
    const at = this.#file * FILE + span.start.offset;
    const step = make({ number, body, at, span });
    body.steps.push(step);
    this.#way.push({ kind: "step", step });
    for (const taken of formOf(step).takes(step)) if (taken.kind === "list") taken.goesInto = step;
    if (step.kind === "nullTest")
      for (let of = step.of; of.kind === "part"; of = of.of) of.isTested = true;
    if (step.kind === "store" || step.kind === "each") step.variable.stores.push(step);
    else if (step.kind === "call") step.callee.runBy.push(step);
    else if (step.kind === "show") step.block.runBy.push(step);
    return step;
  }
  /** Where a line begins, or a statement that parts the way or repeats it. */
  turn(turn: Exclude<Turn, { kind: "step" }>): void {
    this.#way.push(turn);
  }
}

/** Whether `null` alone is written somewhere in a type: for the place itself, or for the items of a list. */
function holdsOnlyNull(type: TypePlan): boolean {
  const next: (TypePlan | null)[] = [type];
  for (const each of next) {
    if (each?.kind === "null") return true;
    if (each?.kind === "list") next.push(each.element);
    if (each?.kind === "union") next.push(...each.members.filter(({ kind }) => kind !== "null"));
  }
  return false;
}
