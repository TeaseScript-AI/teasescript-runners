/** Reads the lines of a file into the bodies, ways and steps of the graph. */
import type {
  AssignmentStatement,
  Block,
  Expression,
  FunctionDeclaration,
  GlobalStatement,
  IfStatement,
  LetStatement,
  Statement,
} from "../../ast.js";
import { handlerBlocks, nestedStatements, unwrap } from "../../expression-children.js";
import { isStaticDuration, literalScalar } from "../../static-evaluation.js";
import { Expressions } from "./expressions.js";
import type {
  Body,
  Condition,
  Count,
  Each,
  Exit,
  ForkRuns,
  LoopRuns,
  Parameter,
  Read,
  Return,
  Say,
  Script,
  Show,
  Step,
  Store,
  Sum,
  Test,
  Variable,
  Wait,
} from "./graph.js";
import { Literals } from "./literals.js";
import { Making, type Scope } from "./making.js";

/** How deep statements may nest, an `else if` one level (`compiler.checker-statement-nesting`). */
const NESTING_LIMIT = 256;

/** What the script can do. `hostNames` are the names that the host gives a value. */
export function graphOf(
  statements: readonly Statement[],
  file: number,
  hostNames: ReadonlySet<string>,
): Script {
  const making = new Making(file);
  const main = making.body;
  const all = linesIn(statements);
  const lines = new Lines(making, new Expressions(making, hostNames));
  lines.file(statements, all);
  const { bodies, variables, notTaken, noTypes } = making;
  return { files: [main], bodies, variables, notTaken, noTypes, tooDeep: lines.tooDeep };
}

class Lines {
  readonly #making: Making;
  readonly #expressions: Expressions;
  readonly #literals = new Literals("literals and switch names");
  readonly #written = new Literals("fixed values");
  /** The names of the file, which its functions see too. */
  readonly #names: Scope = { names: new Map(), outer: null };
  readonly #functions = new Map<FunctionDeclaration, { own: Body; parameters: Parameter[] }>();
  readonly #globals = new Map<GlobalStatement, Variable>();
  #nested = 0;
  tooDeep: Body | null = null;

  constructor(making: Making, expressions: Expressions) {
    this.#making = making;
    this.#expressions = expressions;
  }

  /** `all` are its lines with those inside functions and blocks. */
  file(statements: readonly Statement[], all: readonly Statement[]): void {
    const main = this.#making.body;
    for (const statement of statements)
      if (statement.kind === "functionDeclaration") this.#hoist(statement);
    // A `global` belongs to the project, whichever body declares it.
    const globals = all
      .filter((statement): statement is GlobalStatement => statement.kind === "globalStatement")
      .sort((a, b) => a.span.start.offset - b.span.start.offset);
    for (const statement of globals) {
      const { name, typeAnnotation, constant } = statement;
      const own = this.#making.variable(name.name, typeAnnotation, constant, this.#names, main);
      this.#globals.set(statement, own);
    }
    // A function sees the names of the file wherever they are declared, so the file's own lines are read first.
    this.#making.inBody(main, () => {
      // (a global gets its start value before the story runs)
      for (const statement of globals) this.#declare(statement, statement.initial, this.#names);
      for (const statement of statements) this.#line(statement, this.#names);
    });
    for (const [declaration, { own, parameters }] of this.#functions)
      this.#making.inBody(own, () => this.#readFunction(declaration, parameters));
  }

  #hoist(declaration: FunctionDeclaration): void {
    if (declaration.global) this.#making.refuse("`global function`", declaration.span);
    const parameters: Parameter[] = [];
    const own = this.#making.newBody({
      kind: "function",
      name: declaration.name.name,
      node: declaration,
      shownIn: null,
      parameters,
      writtenResult: this.#making.typeOf(declaration.returnTypeAnnotation),
      nameOfResult: this.#making.nameOf(declaration.returnTypeAnnotation),
    });
    this.#functions.set(declaration, { own, parameters });
    this.#names.names.set(own.name, own);
  }
  #readFunction(declaration: FunctionDeclaration, parameters: Parameter[]): void {
    const scope: Scope = { names: new Map(), outer: this.#names };
    for (const [index, node] of declaration.parameters.entries()) {
      const { defaultValue } = node;
      const given: { value: Step | null } = { value: null };
      const way = this.#making.wayOf(() => {
        if (defaultValue !== null) given.value = this.#expressions.give(defaultValue, scope);
      });
      const { value } = given;
      const fallback = value === null ? null : { value, way };
      const made = this.#making.variable(node.name.name, node.typeAnnotation, false, scope);
      const parameter: Parameter = { kind: "parameter", index, node, variable: made, fallback };
      made.parameter = parameter;
      if (value?.kind === "list") value.goesInto = parameter;
      parameters.push(parameter);
    }
    for (const statement of declaration.body.statements) this.#line(statement, scope);
  }

  /** Calls nest here as the statements do, which `NESTING_LIMIT` bounds. */
  #block(own: Block, outer: Scope): void {
    const scope: Scope = { names: new Map(), outer };
    this.#deeper(() => own.statements.forEach((statement) => this.#line(statement, scope)));
  }
  #deeper(read: () => void): void {
    this.#nested += 1;
    if (this.#nested > NESTING_LIMIT) this.tooDeep ??= this.#making.body;
    else read();
    this.#nested -= 1;
  }
  #line(statement: Statement, scope: Scope): void {
    this.#making.turn({ kind: "line", node: statement });
    switch (statement.kind) {
      case "letStatement":
        return this.#declare(statement, statement.initializer, scope);
      case "globalStatement":
        if (statement.assignment !== null)
          this.#making.refuse("`default:` at a `global`", statement.span);
        if (statement.constant) this.#making.refuse("`global const`", statement.span);
        return;
      case "assignmentStatement":
        return this.#assign(statement, scope);
      case "sayStatement": {
        if (statement.speaker !== null) this.#making.refuse("`say as`", statement.speaker.span);
        if (statement.presentation !== null)
          this.#making.refuse("`bubble` or `prose`", statement.presentation.span);
        if (statement.skipPolicy !== null)
          this.#making.refuse("`skippable` or `unskippable`", statement.span);
        const { pacing } = statement;
        if (pacing !== null && pacing !== "instant")
          this.#making.refuse("a pacing other than `instant`", pacing.span);
        const value = this.#expressions.give(statement.value, scope);
        this.#making.add<Say>(
          (base) => ({ ...base, kind: "say", value, isInstant: pacing === "instant" }),
          statement.span,
        );
        return;
      }
      case "waitStatement": {
        const { duration } = statement;
        const length = this.#expressions.lengthOf(duration, scope);
        const written = literalScalar(duration);
        const isNothing = isStaticDuration(written) && written.milliseconds === 0;
        this.#making.add<Wait>(
          (base) => ({ ...base, kind: "wait", length, isNothing }),
          statement.span,
        );
        return;
      }
      case "showPermanentButtonStatement": {
        if (statement.persist) this.#making.refuse("`persist:`", statement.span);
        if (statement.priorityInterrupt)
          this.#making.refuse("`priorityInterrupt:`", statement.span);
        const caption = this.#expressions.give(statement.text, scope);
        const shown = this.#making.newBody({
          kind: "block",
          name: "the button's block",
          node: statement.handler,
          shownIn: this.#making.body,
          parameters: [],
          writtenResult: null,
          nameOfResult: null,
        });
        this.#making.inBody(shown, () => this.#block(statement.handler, scope));
        this.#making.add<Show>(
          (base) => ({ ...base, kind: "show", caption, block: shown, node: statement.handler }),
          statement.span,
        );
        return;
      }
      case "ifStatement":
        return this.#fork(statement, scope);
      case "whileStatement": {
        const place = this.#placeOfLoop();
        const found: { by: { value: Step; test: Test | null } | null } = { by: null };
        const head = this.#making.wayOf(() => {
          found.by = this.#condition(statement.condition, scope);
        });
        const { value, test } = found.by!;
        const [literals, written] = [this.#literals, this.#written];
        const runsBy = (of: Literals): LoopRuns => {
          const known = of.of(value);
          return known === undefined ? "maybe" : known === true ? "endlessly" : "never";
        };
        this.#making.turn({
          kind: "loop",
          node: statement,
          get runs() {
            return runsBy(literals);
          },
          get asWritten() {
            return runsBy(written);
          },
          head,
          condition: value,
          test,
          ...place,
          body: this.#making.wayOf(() => this.#block(statement.body, scope)),
        });
        return;
      }
      case "repeatStatement": {
        const value = this.#expressions.give(statement.count, scope);
        this.#making.add<Count>(
          (base) => ({ ...base, kind: "count", value }),
          statement.count.span,
        );
        const [literals, written] = [this.#literals, this.#written];
        const runsBy = (of: Literals): LoopRuns => {
          const known = of.of(value);
          return typeof known !== "number" ? "maybe" : known >= 1 ? "surely" : "never";
        };
        this.#making.turn({
          kind: "loop",
          node: statement,
          get runs() {
            return runsBy(literals);
          },
          get asWritten() {
            return runsBy(written);
          },
          head: [],
          condition: null,
          test: null,
          ...this.#placeOfLoop(),
          body: this.#making.wayOf(() => this.#block(statement.body, scope)),
        });
        return;
      }
      case "forStatement": {
        if (statement.valueVariable !== null)
          this.#making.refuse("`for` with a key and a value", statement.valueVariable.span);
        const of = this.#expressions.give(statement.iterable, scope);
        const inner: Scope = { names: new Map(), outer: scope };
        const own = this.#making.variable(statement.variable.name, null, false, inner);
        const place = this.#placeOfLoop();
        const round = this.#making.wayOf(() => {
          this.#making.add<Each>(
            (base) => ({ ...base, kind: "each", variable: own, of }),
            statement.variable.span,
          );
          this.#block(statement.body, inner);
        });
        const cells = unwrap(statement.iterable);
        const runs =
          cells.kind !== "listLiteral" ? "maybe" : cells.elements.length > 0 ? "surely" : "never";
        this.#making.turn({
          kind: "loop",
          node: statement,
          runs,
          asWritten: runs,
          head: [],
          condition: null,
          test: null,
          ...place,
          body: round,
        });
        return;
      }
      case "functionDeclaration":
        if (scope !== this.#names) this.#making.refuse("a function inside a block", statement.span);
        return;
      case "returnStatement": {
        if (this.#making.body.kind === "block")
          this.#making.refuse("`return` in a button's block", statement.span);
        const value =
          statement.value === null ? null : this.#expressions.give(statement.value, scope);
        this.#making.add<Return>(
          (base) => ({ ...base, kind: "return", value, node: statement }),
          statement.span,
        );
        return;
      }
      case "exitStatement":
        this.#making.add<Exit>((base) => ({ ...base, kind: "exit" }), statement.span);
        return;
      case "expressionStatement":
        this.#expressions.give(statement.expression, scope);
        return;
      case "speakerDeclaration":
      case "speakerSetterStatement":
        this.#making.refuse("a speaker", statement.span);
        return;
      case "showButtonStatement":
      case "timerStatement":
      case "showImageStatement":
      case "hideImageStatement":
      case "showCameraStatement":
      case "hideCameraStatement":
      case "showPopupStatement":
      case "exportTextStatement":
      case "playMediaStatement":
      case "stopAudioStatement":
      case "saveStatement":
      case "deleteStatement":
      case "endStatement":
      case "labelStatement":
      case "gotoStatement":
      case "callFileStatement":
      case "switchStatement":
      case "breakStatement":
      case "continueStatement":
        this.#making.refuse(`\`${statement.kind.replace(/Statement$/, "")}\``, statement.span);
        return;
      default:
        statement satisfies never;
    }
  }
  #declare(statement: LetStatement | GlobalStatement, initial: Expression, scope: Scope): void {
    const value = this.#expressions.give(initial, scope);
    const { name, typeAnnotation, constant } = statement;
    const own =
      statement.kind === "globalStatement"
        ? this.#globals.get(statement)!
        : this.#making.variable(name.name, typeAnnotation, constant, scope);
    this.#store(own, value, true, statement);
  }
  #assign(statement: AssignmentStatement, scope: Scope): void {
    const { target, operator } = statement;
    const own = target.kind === "identifier" ? this.#making.lookUp(target.name, scope) : undefined;
    if (own === undefined || "way" in own) {
      this.#expressions.give(statement.value, scope);
      this.#making.refuse(
        target.kind === "identifier" ? `a store into \`${target.name}\`` : "a store into a part",
        target.span,
      );
      return;
    }
    let value: Step;
    if (operator === "=") value = this.#expressions.give(statement.value, scope);
    else {
      const left = this.#making.add<Read>(
        (base) => ({ ...base, kind: "read", variable: own }),
        target.span,
      );
      const right = this.#expressions.give(statement.value, scope);
      value = this.#making.add<Sum>(
        (base) => ({ ...base, kind: "sum", operator: operator === "+=" ? "+" : "-", left, right }),
        statement.span,
      );
    }
    this.#store(own, value, false, statement);
  }
  #store(variable: Variable, value: Step, isDeclaration: boolean, node: Store["node"]): void {
    this.#making.add<Store>(
      (base) => ({ ...base, kind: "store", variable, value, isDeclaration, node }),
      node.span,
    );
  }
  #fork(statement: IfStatement, scope: Scope): void {
    const { value, test } = this.#condition(statement.condition, scope);
    const first = this.#making.wayOf(() => this.#block(statement.thenBlock, scope));
    const { elseBlock } = statement;
    const second = this.#making.wayOf(() => {
      if (elseBlock === null) return;
      if (elseBlock.kind === "block") this.#block(elseBlock, scope);
      else this.#deeper(() => this.#line(elseBlock, scope));
    });
    const [literals, written] = [this.#literals, this.#written];
    const runsBy = (of: Literals): ForkRuns => {
      const known = of.of(value);
      return known === undefined ? "both" : known === true ? "first" : "second";
    };
    this.#making.turn({
      kind: "fork",
      node: statement,
      get runs() {
        return runsBy(literals);
      },
      get asWritten() {
        return runsBy(written);
      },
      condition: value,
      test,
      first,
      second,
      last: this.#making.body.steps.length - 1,
    });
  }
  /** Is asked before anything of the loop is read. */
  #placeOfLoop(): { readonly first: number; readonly nested: number } {
    return { first: this.#making.body.steps.length, nested: this.#nested };
  }
  #condition(expression: Expression, scope: Scope): { value: Step; test: Test | null } {
    const value = this.#expressions.give(expression, scope);
    this.#making.add<Condition>((base) => ({ ...base, kind: "condition", value }), expression.span);
    if (value.kind !== "nullTest") return { value, test: null };
    const { of } = value;
    if (of.kind !== "read" && of.kind !== "part") return { value, test: null };
    const nullOn = value.operator === "==" ? "first" : "second";
    return { value, test: { tested: of, by: value, nullOn } };
  }
}

/** Every line of the text, those inside functions and blocks too. */
function linesIn(statements: readonly Statement[]): readonly Statement[] {
  const all = [...statements];
  for (const statement of all) {
    all.push(...nestedStatements(statement));
    for (const block of handlerBlocks(statement)) all.push(...block.statements);
    if (statement.kind === "functionDeclaration") all.push(...statement.body.statements);
  }
  return all;
}
