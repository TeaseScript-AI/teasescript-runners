/** Reads the syntax of a project into the graph. Each part reads one sort of form and asks the others through `Reader`. */
import type { Block, Expression, Program, Statement } from "../../ast.js";
import { runCompileTask, type CompileTask } from "../../compile-continuation.js";
import { Conditions } from "./conditions.js";
import { Expressions } from "./expressions.js";
import type { Script, Step } from "./graph.js";
import { Interrupts } from "./interrupts.js";
import type { KindTable } from "./kinds.js";
import { Lines } from "./lines.js";
import { Fixed } from "./literals.js";
import { Making, type Scope } from "./making.js";
import { Objects } from "./objects.js";
import { Projects } from "./projects.js";

export interface SourceFile {
  readonly path: string;
  readonly program: Program;
}
export class Reader {
  readonly making: Making;
  readonly fixed = new Fixed();
  readonly conditions = new Conditions(this);
  readonly expressions = new Expressions(this);
  readonly objects: Objects;
  readonly interrupts = new Interrupts(this);
  readonly lines = new Lines(this);
  readonly projects: Projects;
  /** What is told only once the whole text is read: a later line may still store into a name. */
  readonly #atEnd: (() => void)[] = [];

  /** `hostNames` are the names that the host gives a value. */
  constructor(
    table: KindTable,
    files: readonly SourceFile[],
    readonly hostNames: ReadonlySet<string>,
  ) {
    this.making = new Making(table, files[0]!.program);
    this.objects = new Objects(this, files);
    this.projects = new Projects(this, files);
  }
  atEnd(tell: () => void): void {
    this.#atEnd.push(tell);
  }
  give(expression: Expression, scope: Scope): CompileTask<Step> {
    return this.expressions.give(expression, scope);
  }
  block(block: Block, scope: Scope): CompileTask<void> {
    return this.lines.block(block, scope);
  }
  line(statement: Statement, scope: Scope): CompileTask<void> {
    return this.lines.line(statement, scope);
  }
  /** Reads all of it; once. */
  read(): Script {
    const main = this.making.body;
    runCompileTask(this.projects.read());
    for (const tell of this.#atEnd) tell();
    const { bodies, variables, notTaken, tooDeep } = this.making;
    return { main, bodies, variables, notTaken, tooDeep, paths: this.projects.paths };
  }
}
