/** Reads the lines of a body into the ways and steps of the graph. */
import type {
  AssignmentStatement,
  Block,
  IfStatement,
  LetStatement,
  Statement,
  SwitchStatement,
} from "../../ast.js";
import { compileChild, type CompileTask } from "../../compile-continuation.js";
import { handlerBlocks, nestedStatements, unwrap } from "../../expression-children.js";
import { Allowed } from "./allowed.js";
import { propertyStoreRow } from "./built-ins.js";
import type { Condition } from "./conditions.js";
import { row } from "./forms.js";
import type { Branch, Loop, Step, Variable } from "./graph.js";
import { isInterrupt, isNothing } from "./interrupts.js";
import { lookUp, type Scope, scopeIn } from "./making.js";
import type { Reader } from "./reader.js";

export class Lines {
  readonly #reader: Reader;
  constructor(reader: Reader) {
    this.#reader = reader;
  }

  *block({ statements }: Block, outer: Scope): CompileTask<void> {
    const scope = scopeIn(outer);
    for (const each of statements) yield* compileChild(this.line(each, scope));
  }
  *line(statement: Statement, scope: Scope): CompileTask<void> {
    yield* compileChild(this.#reader.making.inLine(statement, this.#line(statement, scope)));
  }
  *#line(statement: Statement, scope: Scope): CompileTask<void> {
    const { making, expressions, interrupts, projects } = this.#reader;
    const { span } = statement;
    const give = (each: Parameters<Reader["give"]>[0]): CompileTask<Step> =>
      compileChild(this.#reader.give(each, scope));
    switch (statement.kind) {
      case "letStatement":
        return yield* compileChild(this.#declare(statement, scope));
      case "globalStatement":
        if (statement.assignment !== null)
          yield* compileChild(this.#assign(statement.assignment, scope));
        return;
      case "assignmentStatement":
        return yield* compileChild(this.#assign(statement, scope));
      case "sayStatement":
        yield* give({ ...statement, kind: "sayExpression" });
        return;
      case "waitStatement": {
        const { duration, unit } = statement;
        const length = yield* compileChild(interrupts.lengthOf(duration, scope));
        making.add("wait", span, {
          length: unit === null ? length : null,
          isNothing: isNothing(duration),
        });
        return;
      }
      case "showButtonStatement":
        yield* give({ ...statement, kind: "showButtonExpression" });
        return;
      case "showPopupStatement":
        yield* give({ ...statement, kind: "showPopupExpression" });
        return;
      case "exportTextStatement": {
        for (const { value } of statement.arguments) making.out(value, yield* give(value));
        expressions.pause(span);
        return;
      }
      case "showPermanentButtonStatement":
        yield* compileChild(interrupts.button(statement, scope));
        return;
      case "timerStatement":
        yield* compileChild(interrupts.timer(statement, scope));
        return;
      case "playMediaStatement":
        yield* compileChild(interrupts.media(statement, scope));
        return;
      case "stopAudioStatement":
        return interrupts.stopAudio(span);
      case "showImageStatement": {
        // (V30 §34: it clears the picture, with a warning)
        const own = row("showImage", { needs: [Allowed.not("null")], playsOn: true });
        making.known(span, own, [yield* give(statement.image)]);
        return;
      }
      case "saveStatement":
        making.out(statement.value, yield* give(statement.value));
        yield* give(statement.key);
        return;
      case "deleteStatement":
        yield* give(statement.key);
        return;
      case "ifStatement":
        return yield* compileChild(this.#fork(statement, scope));
      case "switchStatement":
        return yield* compileChild(this.#switch(statement, scope));
      case "whileStatement":
      case "repeatStatement":
      case "forStatement":
        return yield* compileChild(this.#loop(statement, scope));
      case "breakStatement":
        return making.turn({ kind: "break" });
      case "continueStatement":
        return making.turn({ kind: "continue" });
      case "speakerDeclaration":
        for (const { value } of statement.properties) yield* give(value);
        return;
      case "returnStatement": {
        const value = statement.value === null ? null : yield* give(statement.value);
        making.add("return", span, { value, node: statement });
        return;
      }
      case "exitStatement":
        making.add("exit", span, {});
        return;
      case "endStatement":
      case "gotoStatement":
      case "callFileStatement":
        return yield* compileChild(projects.leave(statement, scope));
      case "expressionStatement":
        yield* give(statement.expression);
        return;
      case "functionDeclaration":
      case "labelStatement":
      case "speakerSetterStatement":
      case "hideImageStatement":
      case "showCameraStatement":
      case "hideCameraStatement":
        return;
    }
  }

  *#declare(statement: LetStatement, scope: Scope): CompileTask<void> {
    const { making, interrupts, objects } = this.#reader;
    const { name, typeAnnotation, constant, span } = statement;
    const node = unwrap(statement.initializer);
    // (a variable of a file is there before its line is read: its parts and functions see it too)
    const own = (): Variable => {
      const known = this.#reader.projects.ownOf(statement);
      if (known !== null) return known;
      const made = making.variable(name.name, typeAnnotation, constant);
      objects.follow(made, typeAnnotation, node, scope);
      return made;
    };
    const named = (variable: Variable): Variable => {
      scope.names.set(name.name, variable);
      return variable;
    };
    if (isInterrupt(node)) {
      const variable = named(own());
      const keep = (value: Step): void => {
        making.add("store", span, { variable, value, isDeclaration: true, node: statement });
      };
      yield* compileChild(interrupts.give(node, scope, keep));
      return;
    }
    // (the line's own value does not see the name that it makes)
    const variable = own();
    yield* compileChild(objects.store(variable, node, scope, true, span, statement));
    named(variable);
  }

  *#assign(statement: AssignmentStatement, scope: Scope): CompileTask<void> {
    const { making, objects, interrupts, expressions } = this.#reader;
    const { target, operator, span } = statement;
    const node = unwrap(statement.value);
    const give = (each: typeof node): CompileTask<Step> =>
      compileChild(this.#reader.give(each, scope));
    const sumOf = function* (left: Step): CompileTask<Step> {
      const right = yield* give(node);
      const own = { operator: operator === "+=" ? "+" : "-", left, right } as const;
      return making.add("sum", span, own);
    };
    if (target.kind === "indexExpression") {
      const into = yield* give(target.object);
      const index = yield* give(target.index);
      if (operator === "=") {
        expressions.put(into, "index", yield* give(node), index, statement);
        return;
      }
      const by = { kind: "index", index } as const;
      const had = making.add("part", target.span, { of: into, by, other: null, isTested: false });
      expressions.put(into, "index", yield* sumOf(had), index, statement);
      return;
    }
    const own =
      target.kind === "identifier" ? lookUp(target.name, scope) : objects.fieldOf(target, scope);
    if (own === "absent") {
      yield* give(node);
      if (target.kind === "propertyAccessExpression")
        yield* compileChild(objects.absent(target, scope));
      return;
    }
    if (own === null || own?.kind !== "variable") {
      if (target.kind === "propertyAccessExpression")
        return yield* compileChild(this.#intoMember(statement, target, scope));
      yield* give(node);
      return;
    }
    const line = target.kind === "identifier" ? statement : null;
    if (operator !== "=") {
      const value = yield* sumOf(making.add("read", target.span, { variable: own }));
      making.add("store", span, { variable: own, value, isDeclaration: false, node: line });
    } else if (isInterrupt(node)) {
      const keep = (value: Step): void => {
        making.add("store", span, { variable: own, value, isDeclaration: false, node: line });
      };
      yield* compileChild(interrupts.give(node, scope, keep));
    } else yield* compileChild(objects.store(own, node, scope, false, span, line));
  }
  /** A store into a member of what nobody follows by its fields: a handle, or an object from elsewhere. */
  *#intoMember(
    { value, span }: AssignmentStatement,
    target: Extract<AssignmentStatement["target"], { kind: "propertyAccessExpression" }>,
    scope: Scope,
  ): CompileTask<void> {
    const { making } = this.#reader;
    const of = yield* compileChild(this.#reader.give(target.object, scope));
    const given = yield* compileChild(this.#reader.give(value, scope));
    if (target.property.name === "remaining" && of.kind === "read")
      making.add("stir", span, { of });
    making.known(span, propertyStoreRow(target.property.name), [of, given]);
  }

  *#fork(statement: IfStatement, scope: Scope): CompileTask<void> {
    const branches: Branch[] = [];
    let at: IfStatement | Block | null = statement;
    while (at?.kind === "ifStatement") {
      const { condition, thenBlock }: IfStatement = at;
      const own = this.#reader.conditions.condition(condition, scope);
      branches.push(yield* compileChild(this.#branch(own, thenBlock, scope, thenBlock.span)));
      at = at.elseBlock;
    }
    yield* compileChild(this.#forked(branches, at, scope, statement.span));
  }
  *#switch(statement: SwitchStatement, scope: Scope): CompileTask<void> {
    const { conditions, making } = this.#reader;
    const reader = this.#reader;
    const subject = yield* compileChild(reader.give(statement.subject, scope));
    const branches: Branch[] = [];
    for (const { values, typeTest, body, span } of statement.cases) {
      const condition = function* (): CompileTask<Condition> {
        if (typeTest !== null) return conditions.kindTest(subject, typeTest, span);
        const all: Condition[] = [];
        for (const each of values)
          all.push(
            conditions.same(subject, yield* compileChild(reader.give(each, scope)), "==", span),
          );
        if (all.length === 1) return all[0]!;
        const value = making.add("anyOf", span, { all: all.map((each) => each.value) });
        return { value, test: null };
      };
      branches.push(yield* compileChild(this.#branch(condition(), body, scope, span)));
    }
    yield* compileChild(this.#forked(branches, statement.defaultBlock, scope, statement.span));
  }
  *#forked(
    branches: readonly Branch[],
    last: Block | null,
    scope: Scope,
    whole: Branch["span"],
  ): CompileTask<void> {
    const { making } = this.#reader;
    const way = last === null ? [] : yield* making.wayOf(this.block(last, scope));
    making.turn({ kind: "fork", branches, last: way, span: last?.span ?? whole });
  }
  *#branch(
    condition: CompileTask<Condition>,
    block: Block,
    scope: Scope,
    span: Branch["span"],
  ): CompileTask<Branch> {
    const { making, fixed } = this.#reader;
    const found: { own: Condition | null } = { own: null };
    const head = yield* making.wayOf(
      (function* () {
        found.own = yield* compileChild(condition);
      })(),
    );
    const own = found.own ?? {
      value: making.refuse("a line that stands too deep", span),
      test: null,
    };
    const way = yield* making.wayOf(this.block(block, scope));
    const made = { head, condition: own.value, test: own.test, way, span };
    const branch: typeof made & { runs: Branch["runs"] } = { ...made, runs: "maybe" };
    this.#reader.atEnd(() => {
      const known = fixed.of(own.value);
      if (known !== undefined) branch.runs = known === true ? "always" : "never";
    });
    return branch;
  }

  *#loop(
    statement: Extract<Statement, { kind: "whileStatement" | "repeatStatement" | "forStatement" }>,
    scope: Scope,
  ): CompileTask<void> {
    const { making, fixed, conditions } = this.#reader;
    const reader = this.#reader;
    const own: { -readonly [K in keyof Loop]: Loop[K] } = {
      kind: "loop",
      runs: "maybe",
      head: [],
      condition: null,
      test: null,
      by: null,
      body: [],
    };
    if (statement.kind === "whileStatement") {
      const condition = conditions.condition(statement.condition, scope);
      own.head = yield* making.wayOf(
        (function* () {
          const { value, test } = yield* compileChild(condition);
          [own.condition, own.test] = [value, test];
        })(),
      );
      own.body = yield* making.wayOf(this.block(statement.body, scope));
      reader.atEnd(() => {
        const known = own.condition === null ? undefined : fixed.of(own.condition);
        if (known !== undefined) own.runs = known === true ? "endlessly" : "never";
      });
    } else if (statement.kind === "repeatStatement") {
      const by = (own.by = yield* compileChild(reader.give(statement.count, scope)));
      making.add("count", statement.count.span, { value: by });
      own.body = yield* making.wayOf(this.block(statement.body, scope));
      reader.atEnd(() => {
        const known = fixed.of(by);
        if (typeof known === "number") own.runs = known >= 1 ? "surely" : "never";
      });
    } else {
      const of = (own.by = yield* compileChild(reader.give(statement.iterable, scope)));
      const inner = scopeIn(scope);
      const named = (name: string): Variable => {
        const made = making.variable(name, null, false);
        inner.names.set(name, made);
        return made;
      };
      const first = named(statement.variable.name);
      const second = statement.valueVariable === null ? null : named(statement.valueVariable.name);
      const { span } = statement.variable;
      const block = this.block(statement.body, inner);
      own.body = yield* making.wayOf(
        (function* () {
          const takes = second === null ? "keys" : "items";
          making.add("each", span, { variable: second ?? first, of, takes });
          if (second !== null) {
            const value = making.valueOf(span, "string");
            making.add("store", span, { variable: first, value, isDeclaration: true, node: null });
          }
          yield* compileChild(block);
        })(),
      );
      if (of.kind === "list") own.runs = of.cells.length > 0 ? "surely" : "never";
    }
    making.turn(own);
  }
}

/** Every line of the text, those inside functions and blocks too. */
export function linesIn(statements: readonly Statement[]): readonly Statement[] {
  const all = [...statements];
  for (const statement of all) {
    all.push(...nestedStatements(statement));
    if (statement.kind === "functionDeclaration") all.push(...statement.body.statements);
    for (const { statements: own } of blocksOf(statement)) all.push(...own);
  }
  return all;
}
/** The blocks of a button, a timer, a sound or a video that a line starts, also where it keeps the handle. */
function blocksOf(statement: Statement): readonly Block[] {
  if (statement.kind === "letStatement") return handlerBlocks(unwrap(statement.initializer));
  if (statement.kind === "assignmentStatement") return handlerBlocks(unwrap(statement.value));
  return handlerBlocks(statement);
}
