// The candidate's slice of the source: its statements, expressions and spans by site (`SliceIndex`), and its refusal of
// a construct outside it (`OutsideContract`).
import type {
  LetStatement,
  AssignmentStatement,
  Expression,
  ForStatement,
  Statement,
  ListLiteral,
  DictLiteral,
  Identifier,
  PropertyAccessExpression,
  CallExpression,
  LoadExpression,
  BinaryExpression,
  ImportTextExpression,
  InteractionExpression,
  PlayMediaExpression,
  ShowButtonExpression,
  ShowPermanentButtonExpression,
  ShowPopupExpression,
  TimerExpression,
  SayExpression,
  SayParts,
  Program,
  UnitExpression,
  AngleExpression,
  CallArgument,
  FunctionDeclaration,
  FunctionParameter,
  TypeAnnotation,
  GlobalStatement,
  StringLiteral,
  TagQueryExpression,
} from "../../../ast.js";
import { authorFunctions } from "../slice-syntax.js";
import { type AddCall, addCall, addRoot, temporaryAdd } from "../slice-syntax/operand-rules.js";
import { listMethod } from "../../../list-methods.js";
import { authorCallee, isStatement } from "../slice-syntax/union-reads.js";
import { type SourceSpan } from "../../../source.js";
import { PLAYER, SPEAKER_FIELD_DOMAINS } from "../../../speaker-terms.js";
import {
  nestedStatements,
  handlerBlocks,
  statementExpressions,
  expressionParts,
  sayOperands,
  askParts,
  unwrap,
} from "../../../expression-children.js";
import type { FactSite } from "../../backend.js";
import type { SourceSite, PlaceId } from "../../graph.js";
import { type Answers } from "../answers.js";
import { SLICE_DEPTH, VALUE_DEPTH } from "../contract-descriptors.js";
import { methodCategory } from "../method-categories.js";
import { type FlowNode } from "../flow-graph.js";

export { unwrap } from "../../../expression-children.js";

/**
 * The store of the slice that brings an expression into its place: a statement, a `global`'s start value at the
 * session's start (ADR 0022 §6), a transfer, or an add (`AddCall`).
 */
export type Store = LetStatement | GlobalStatement | AssignmentStatement | Transfer | AddCall;

export type ReturnStatement = Extract<Statement, { kind: "returnStatement" }>;

/**
 * A value stored into a place of a function the script declares: an argument of a call of it, a parameter's default, or
 * a returned value (`definitions.ts`'s argument, parameter default and return definitions).
 */
export type Transfer = CallArgument | FunctionParameter | ReturnStatement;

export function isTransfer(store: Store): store is Transfer {
  return (
    store.kind !== "letStatement" &&
    store.kind !== "globalStatement" &&
    store.kind !== "assignmentStatement" &&
    store.kind !== "callExpression"
  );
}

/** Whether a store is an `addAll`, whose stored value is a list of the values that land at its destination. */
export function addsList(store: Store): boolean {
  return store.kind === "callExpression" && store.callee.property.name === "addAll";
}

/**
 * What a store's check reads of the declaration of the place it writes: its kind (a `let`, a `global`, a function's
 * parameter or its result, a speaker's built-in field, a loop variable, a host global), its name and its written type.
 */
export interface Declaration {
  readonly kind:
    | "letStatement"
    | "globalStatement"
    | "functionParameter"
    | "functionResult"
    | "speakerField"
    | "forStatement"
    | "hostGlobal";
  readonly name: Identifier;
  readonly typeAnnotation: TypeAnnotation | null;
}

/** The value a store brings into its place (a parameter or a `return` is a store only with its value, `SliceIndex`). */
export function storedValue(store: Store): Expression {
  switch (store.kind) {
    case "letStatement":
      return store.initializer;
    case "globalStatement":
      return store.initial;
    case "assignmentStatement":
    case "positionalArgument":
    case "namedArgument":
      return store.value;
    case "functionParameter":
      return store.defaultValue!;
    case "returnStatement":
      return store.value!;
    case "callExpression":
      return store.arguments[0].value;
  }
}

/**
 * The place a store writes, as the answers name it: a statement's by its flow node (`Answers.storedPlace`), an add's
 * destination by its definition (`Answers.storedDestination`), a transfer's where the analysis's definition stores its
 * value (`Answers.transferPlace`); `null` where they name none.
 */
export function storePlace(
  answers: Answers,
  index: SliceIndex,
  store: Store,
): { readonly id: PlaceId; readonly path: readonly string[] } | null {
  if (store.kind === "callExpression")
    return answers.storedDestination(nodeOf(answers, index, store));
  if (!isTransfer(store)) return answers.storedPlace(nodeOf(answers, index, store));
  const value = storedValue(store);
  const how =
    store.kind === "functionParameter"
      ? "parameter default"
      : store.kind === "returnStatement"
        ? "return"
        : "argument";
  return transferAt(answers, index, value, how);
}

/**
 * The place a store's value lands in as a whole: its own place (`storePlace`), but an `addAll`'s list the receiver's,
 * whose elements land at the destination (`Answers.storedPlace`, the add's definition's receiver path).
 */
export function valuePlace(
  answers: Answers,
  index: SliceIndex,
  store: Store,
): { readonly id: PlaceId; readonly path: readonly string[] } | null {
  return store.kind === "callExpression" && addsList(store)
    ? answers.storedPlace(nodeOf(answers, index, store))
    : storePlace(answers, index, store);
}

/** Where the transfer of `how` stores `value` (`Answers.transferPlace`), found by its unwrapped site, else its own. */
export function transferAt(
  answers: Answers,
  index: SliceIndex,
  value: Expression,
  how: string,
): ReturnType<Answers["transferPlace"]> {
  return (
    answers.transferPlace(index.site(unwrap(value)), how) ??
    answers.transferPlace(index.site(value), how)
  );
}

export function siteKey(file: number, span: SourceSpan): string {
  return `${file}:${span.start.offset}:${span.end.offset}`;
}

export function factSite(file: number, span: SourceSpan): FactSite {
  return { file, start: span.start.offset, end: span.end.offset };
}

/** An operand and the expressions it holds in parentheses, outermost first. */
function operands(expression: Expression): Expression[] {
  const found = [expression];
  for (let at = expression; at.kind === "parenthesizedExpression"; at = at.expression)
    found.push(at.expression);
  return found;
}

/** An item of the slice's walk: a statement, or an expression with the store it belongs to. */
type Entry =
  | { readonly statement: Statement }
  | {
      readonly expression: Expression;
      readonly store: Store | null;
      readonly parent?: Expression | null;
    };

/** A statement's lexical place, as the walk proves it (`SliceIndex.#place`). */
type Place = "file" | "function" | "registered";

/** Whether the walk proves an expression's place, by its owner, file scope or a function's body or default. */
function placeProved(owner: Statement | undefined, places: ReadonlyMap<Statement, Place>): boolean {
  if (owner === undefined) return false;
  if (owner.kind === "functionDeclaration") return true;
  const place = places.get(owner);
  return place === "file" || place === "function";
}

/** Pushes a statement list onto the walk's stack, last first, so it is walked in source order. */
function pushStatements(pending: Entry[], list: readonly Statement[]): void {
  for (let at = list.length - 1; at >= 0; at -= 1) pending.push({ statement: list[at]! });
}

/** Pushes an expression's parts (`expressionParts`) onto the walk's stack, last first, so they are walked in order. */
function pushParts(pending: Entry[], expression: Expression, store: Store | null): void {
  const parts = expressionParts(expression);
  for (let at = parts.length - 1; at >= 0; at -= 1)
    pending.push({ expression: parts[at]!, store, parent: expression });
}

/** The source of a program inside the slice, walked once: its statements, its expressions and what each belongs to. */
export class SliceIndex {
  readonly lets: LetStatement[] = [];
  readonly statements: Statement[] = [];
  /**
   * Every expression the analysis answers: all but a plain assignment's target; a compound assignment reads its
   * variable, so that one is answered.
   */
  readonly expressions: Expression[] = [];
  readonly lists: ListLiteral[] = [];
  readonly dicts: DictLiteral[] = [];
  /** The reads of variables and host values. */
  readonly reads: Identifier[] = [];
  /** The reads of a property, not as a store's target. */
  readonly properties: PropertyAccessExpression[] = [];
  /** The calls and loads, in source order. */
  readonly calls: CallExpression[] = [];
  /** The adds on a value no name holds (`temporaryAdd`), in source order. */
  readonly temporaryAdds: AddCall[] = [];
  /** The calls of a method that clears its receiver (`methodCategory`), in source order. */
  readonly clears: CallExpression[] = [];
  /** The adds the slice takes (`addCall`), as statements or as values whose place the walk proves, in walk order. */
  readonly adds: AddCall[] = [];
  /**
   * Every other call of an add's method (`LIST_METHODS`, `changes: "adds"`): of other arguments or receivers, or a
   * value whose place the walk does not prove.
   */
  readonly otherAdds: CallExpression[] = [];
  readonly loads: LoadExpression[] = [];
  /** The slice's assignments, in source order. */
  readonly assignments: AssignmentStatement[] = [];
  /** The values `say` shows. */
  readonly shown: Expression[] = [];
  /** The text literals with `${…}` parts, in source order. */
  readonly interpolated: StringLiteral[] = [];
  /** The asks, in source order. */
  readonly asks: InteractionExpression[] = [];
  /** The buttons used as values, in source order. */
  readonly buttons: ShowButtonExpression[] = [];
  /**
   * The popups, imports, permanent buttons, timers and plays used as values, whose operands the table judges, in source
   * order.
   */
  readonly commands: (
    | ShowPopupExpression
    | ImportTextExpression
    | ShowPermanentButtonExpression
    | TimerExpression
    | PlayMediaExpression
  )[] = [];
  /** The say values, in source order. */
  readonly says: SayExpression[] = [];
  /** The unit and angle expressions, `n s` and `n deg`, in source order. */
  readonly units: (UnitExpression | AngleExpression)[] = [];
  /** The tag queries, in source order. */
  readonly tagQueries: TagQueryExpression[] = [];
  /** The `otherwise`, call or load that each fallback or `default:` belongs to, by its operand and what it holds. */
  readonly #fallbackOf = new Map<Expression, BinaryExpression | CallExpression | LoadExpression>();
  /** The property store whose target's receiver each expression is. */
  readonly #storeOfReceiver = new Map<Expression, AssignmentStatement>();
  /** The `get` call whose index each expression is. */
  readonly #getOfIndex = new Map<Expression, CallExpression>();
  /** The expression each expression is an operand of, within its statement. */
  readonly #parent = new Map<Expression, Expression>();
  /** The name of the property each value of an object literal gives. */
  readonly #propertyOf = new Map<Expression, string>();
  /** Where each property name is first written, in a literal or as a store's target: its file and offset. */
  readonly #written = new Map<string, readonly [number, number]>();
  readonly #file = new Map<object, number>();
  readonly #bySite = new Map<string, Expression>();
  readonly #statementsBySite = new Map<string, Statement>();
  readonly #store = new Map<Expression, Store>();
  /** The adds of `adds`, for the walk of a call. */
  readonly #adds = new Set<AddCall>();
  /**
   * Each expression's lexical owner, a store's target's included: the statement whose own expressions hold it, or a
   * function for its defaults.
   */
  readonly #owner = new Map<Expression, Statement>();
  /**
   * Each statement's lexical place, as the walk proves it: at file scope, a block registered there included; or in a
   * function's body; or in a block a function registers, at any depth. A statement without one has none proved.
   */
  readonly #place = new Map<Statement, Place>();
  /** The statements of the blocks a statement or an expression registers (`handlerBlocks`). */
  readonly #registered = new Set<Statement>();
  /** The iterables of the `for` loops. */
  readonly #iterables = new Set<Expression>();
  /** The `for` loops by the sites the analysis gives their variables: a value beside a key stands at its own name. */
  readonly #loops = new Map<string, ForStatement>();
  /** The sites of the dict literals' keys and of a `remove`'s argument, inside any parentheses, where the key rule reports. */
  readonly #dictKeys = new Set<string>();
  /** The presentations of a `say`, an ask or an `askImage` call, whose option names are not written property names. */
  readonly #presentations = new Set<Expression>();
  /** The function the script declares that each argument's call calls. */
  readonly #calleeOf = new Map<CallArgument, FunctionDeclaration>();
  readonly #callOf = new Map<CallArgument, CallExpression>();
  /** The function whose body holds each statement there, and whose list holds each parameter. */
  readonly #functionOf = new Map<Statement | FunctionParameter, FunctionDeclaration>();
  /**
   * Each function's parameters by name, and the globals and the declared speakers by theirs, the first of a name each:
   * where a store's declaration is found (`parameterNamed`, `globalNamed`, `speakerNamed`).
   */
  readonly #parameters = new Map<FunctionDeclaration, Map<string, FunctionParameter>>();
  readonly #globals = new Map<string, GlobalStatement>();
  readonly #speakers = new Set<string>();
  /** The statement whose block holds each statement the statement walk records (no handler an expression holds). */
  readonly #enclosing = new Map<Statement, Statement>();
  /** Each file's functions the script declares, by name (`authorFunctions`). */
  readonly #functionsOf: ReturnType<typeof authorFunctions>;

  /** `onFile`, the request's progress callback, hears of each file as the walk enters it. */
  public constructor(programs: readonly Program[], onFile: (file: number) => void = () => {}) {
    const functionsOf = authorFunctions(programs);
    this.#functionsOf = functionsOf;
    for (const program of programs)
      for (const fn of program.statements) {
        if (fn.kind !== "functionDeclaration") continue;
        const named = new Map<string, FunctionParameter>();
        for (const parameter of fn.parameters) {
          this.#functionOf.set(parameter, fn);
          if (!named.has(parameter.name.name)) named.set(parameter.name.name, parameter);
        }
        this.#parameters.set(fn, named);
        const inner: Statement[] = [...fn.body.statements];
        for (let statement = inner.pop(); statement !== undefined; statement = inner.pop()) {
          this.#functionOf.set(statement, fn);
          for (const nested of nestedStatements(statement)) inner.push(nested);
        }
      }
    programs.forEach((program, file) => {
      onFile(file);
      const pending: Entry[] = program.statements.map((statement) => ({ statement })).reverse();
      for (const statement of program.statements) this.#place.set(statement, "file");
      for (let entry = pending.pop(); entry !== undefined; entry = pending.pop()) {
        // (what this entry pushes is its own: a statement's expressions, an expression's parts; a handler block's
        // statements own theirs)
        const from = pending.length;
        if ("statement" in entry) {
          const statement = entry.statement;
          this.#file.set(statement, file);
          this.statements.push(statement);
          if (statement.kind === "globalStatement" && !this.#globals.has(statement.name.name))
            this.#globals.set(statement.name.name, statement);
          if (statement.kind === "speakerDeclaration") this.#speakers.add(statement.name.name);
          const key = siteKey(file, statement.span);
          // (a `global` with `default:` leaves its site to the assignment it performs, as the flow graph's
          // `statementAt` does; its start value is found by the value's own site)
          if (
            !this.#statementsBySite.has(key) &&
            !(statement.kind === "globalStatement" && statement.assignment !== null)
          )
            this.#statementsBySite.set(key, statement);
          this.#statement(statement, pending);
          this.#own(pending, from, statement);
          continue;
        }
        const { expression, store } = entry;
        const lexical = this.#owner.get(expression);
        if ("parent" in entry && entry.parent !== null) this.#parent.set(expression, entry.parent);
        this.#file.set(expression, file);
        this.expressions.push(expression);
        const key = siteKey(file, expression.span);
        if (!this.#bySite.has(key)) this.#bySite.set(key, expression);
        if (store !== null) this.#store.set(expression, store);
        switch (expression.kind) {
          case "identifier":
            this.reads.push(expression);
            break;
          case "listLiteral":
            this.lists.push(expression);
            pushParts(pending, expression, store);
            break;
          case "dictLiteral":
            this.dicts.push(expression);
            for (const entry of expression.entries)
              this.#dictKeys.add(siteKey(file, unwrap(entry.key).span));
            pushParts(pending, expression, store);
            break;
          case "indexExpression":
          case "parenthesizedExpression":
            pushParts(pending, expression, store);
            break;
          case "objectLiteral":
            for (let at = expression.properties.length - 1; at >= 0; at -= 1) {
              const property = expression.properties[at]!;
              this.#propertyOf.set(property.value, property.name.name);
              // (a presentation's options are no properties of the script's values)
              if (!this.#presentations.has(expression))
                this.#write(property.name.name, file, property.name.span);
              pending.push({ expression: property.value, store, parent: expression });
            }
            break;
          case "propertyAccessExpression":
            this.properties.push(expression);
            pushParts(pending, expression, store);
            break;
          case "binaryExpression":
            // `otherwise`, the slice's one operator with a fallback
            if (expression.operator === "otherwise")
              for (const held of operands(expression.right)) this.#fallbackOf.set(held, expression);
            pushParts(pending, expression, store);
            break;
          case "callExpression": {
            this.calls.push(expression);
            // (r4-517: an add whose value is used is an add as a statement's is, its value `null` (V30 §16), where the
            // walk proves its place file scope or a function's body or default; in a block a function registers the
            // check it owes per call has no place in the plan, #6660)
            if (
              addCall(expression) &&
              !this.#adds.has(expression) &&
              placeProved(lexical, this.#place)
            ) {
              this.adds.push(expression);
              this.#adds.add(expression);
            }
            if (temporaryAdd(expression)) this.temporaryAdds.push(expression);
            else if (
              expression.callee.kind === "propertyAccessExpression" &&
              listMethod(expression.callee.property.name)?.changes === "adds" &&
              !(addCall(expression) && this.#adds.has(expression))
            )
              this.otherAdds.push(expression);
            if (
              expression.callee.kind === "propertyAccessExpression" &&
              methodCategory(expression.callee.property.name)?.receiver === "clears"
            )
              this.clears.push(expression);
            // a call of a function the script declares (as the syntax table reads it, `authorCallee`): each argument a
            // store of its own into the parameter it fills
            const author = authorCallee(expression, functionsOf(file));
            if (author !== undefined) {
              for (let at = expression.arguments.length - 1; at >= 0; at -= 1) {
                const argument = expression.arguments[at]!;
                this.#calleeOf.set(argument, author);
                this.#callOf.set(argument, expression);
                this.#file.set(argument, file);
                pending.push({ expression: argument.value, store: argument });
              }
              break;
            }
            for (const argument of expression.arguments)
              if (argument.kind === "namedArgument" && argument.name.name === "default")
                for (const held of operands(argument.value)) this.#fallbackOf.set(held, expression);
            const callee = unwrap(expression.callee);
            const method = callee.kind === "propertyAccessExpression" ? callee : null;
            const index = expression.arguments[0];
            // (a dict's `remove` takes a key, which the key rule judges as at a literal's, V30 §40, #4321)
            if (
              method?.property.name === "remove" &&
              expression.arguments.length === 1 &&
              index?.kind === "positionalArgument"
            )
              this.#dictKeys.add(siteKey(file, unwrap(index.value).span));
            if (method?.property.name === "get" && index?.kind === "positionalArgument") {
              for (const held of operands(index.value)) this.#getOfIndex.set(held, expression);
            }
            // (an add's argument is its own store, `adds`; its receiver is no part of it)
            const owner = addCall(expression) && this.#adds.has(expression) ? expression : store;
            for (let at = expression.arguments.length - 1; at >= 0; at -= 1)
              pending.push({
                expression: expression.arguments[at]!.value,
                store: owner,
                parent: expression,
              });
            // (an `askImage` question's presentation, evaluated before its arguments: its options are no properties)
            if (expression.presentation !== undefined) {
              this.#presentations.add(expression.presentation);
              pending.push({ expression: expression.presentation, store, parent: expression });
            }
            if (method !== null)
              pending.push({ expression: method.object, store, parent: expression });
            break;
          }
          case "stringLiteral": {
            let interpolated = false;
            for (let at = expression.parts.length - 1; at >= 0; at -= 1) {
              const part = expression.parts[at]!;
              if (part.kind !== "stringInterpolation") continue;
              interpolated = true;
              pending.push({ expression: part.expression, store, parent: expression });
            }
            if (interpolated) this.interpolated.push(expression);
            break;
          }
          case "unitExpression":
          case "angleExpression":
            this.units.push(expression);
            pushParts(pending, expression, store);
            break;
          case "tagQueryExpression":
            this.tagQueries.push(expression);
            pushParts(pending, expression, store);
            break;
          case "showButtonExpression": {
            this.buttons.push(expression);
            pushParts(pending, expression, store);
            break;
          }
          case "sayExpression":
            this.says.push(expression);
            this.#say(expression, pending, store, expression);
            break;
          case "interactionExpression": {
            this.asks.push(expression);
            // (a question's presentation options are no properties of the script's values)
            if (expression.presentation !== null) this.#presentations.add(expression.presentation);
            const parts = askParts(expression);
            for (let at = parts.length - 1; at >= 0; at -= 1)
              pending.push({ expression: parts[at]!, store, parent: expression });
            break;
          }
          default: {
            // any other expression (a popup's, an import's, a permanent button's, a timer's or a play's value, whose
            // operands the table judges, or one outside the slice): its parts, then the statements of the handlers it
            // registers
            if (
              expression.kind === "showPopupExpression" ||
              expression.kind === "importTextExpression" ||
              expression.kind === "showPermanentButtonExpression" ||
              expression.kind === "timerExpression" ||
              expression.kind === "playMediaExpression"
            )
              this.commands.push(expression);
            for (const block of handlerBlocks(expression)) {
              for (const statement of block.statements) this.#registered.add(statement);
              pushStatements(pending, block.statements);
            }
            pushParts(pending, expression, store);
            break;
          }
          case "loadExpression":
            this.loads.push(expression);
            if (expression.defaultValue !== null)
              for (const held of operands(expression.defaultValue))
                this.#fallbackOf.set(held, expression);
            pushParts(pending, expression, store);
            break;
        }
        if (lexical !== undefined) this.#own(pending, from, lexical);
      }
    });
  }

  /**
   * Gives the expressions pushed since `from` their owner, and the statements their place: a function's body its
   * function's, a registered block's file scope's at file scope and a function's registered block's in a function.
   */
  #own(pending: readonly Entry[], from: number, owner: Statement): void {
    const place = owner.kind === "functionDeclaration" ? "function" : this.#place.get(owner);
    for (let at = from; at < pending.length; at += 1) {
      const entry = pending[at]!;
      if ("expression" in entry) this.#owner.set(entry.expression, owner);
      else if (place !== undefined)
        this.#place.set(
          entry.statement,
          !this.#registered.has(entry.statement) || place === "file" ? place : "registered",
        );
    }
  }

  /**
   * A `say`'s parts, a statement's and a value's alike (B1 of #2488's design round): its text, which it shows, its
   * presentation, whose options are no written property names, and every operand in evaluation order.
   */
  #say(say: SayParts, pending: Entry[], store: Store | null, parent: Expression | null): void {
    this.shown.push(say.value);
    if (say.presentation !== null) this.#presentations.add(say.presentation);
    const operands = sayOperands(say);
    for (let at = operands.length - 1; at >= 0; at -= 1)
      pending.push({ expression: operands[at]!, store, parent });
  }

  /** A statement's own work in the walk: what it records, and its expressions and nested statements pushed to `pending`. */
  #statement(statement: Statement, pending: Entry[]): void {
    const statements = (list: readonly Statement[]): void => {
      for (const nested of list) this.#enclosing.set(nested, statement);
      pushStatements(pending, list);
    };
    const file = this.fileOf(statement);
    switch (statement.kind) {
      case "letStatement":
        this.lets.push(statement);
        pending.push({ expression: statement.initializer, store: statement });
        break;
      case "globalStatement":
        // its start value, stored at the session's start; with `default:`, then the assignment it performs where it
        // stands, which comes first in the source
        pending.push({ expression: statement.initial, store: statement });
        if (statement.assignment !== null) statements([statement.assignment]);
        break;
      case "assignmentStatement":
        this.assignments.push(statement);
        pending.push({ expression: statement.value, store: statement });
        // a property store reads its receiver, which a member check at the store reads (C5c)
        if (statement.target.kind === "propertyAccessExpression") {
          // C5 diagnostics name the whole target
          // (docs/specifications/type-inference-accepted-record/contract.md#section-diagnostic-sites); it is a store,
          // so do not visit it as a read.
          this.#bySite.set(siteKey(file, statement.target.span), statement.target);
          this.#file.set(statement.target, file);
          this.#owner.set(statement.target, statement);
          this.#storeOfReceiver.set(statement.target, statement);
          this.#write(statement.target.property.name, file, statement.target.property.span);
          for (const held of operands(statement.target.object))
            this.#storeOfReceiver.set(held, statement);
          pending.push({ expression: statement.target.object, store: null });
        } else if (statement.target.kind === "identifier" && statement.operator !== "=") {
          // a compound assignment reads its variable before its value, as the flow graph does
          pending.push({ expression: statement.target, store: null });
        } else if (statement.target.kind === "indexExpression") {
          // an element store's target is no read either, but a member warning names it, as a property store's (#2807);
          // the store owes no check for it: the runtime's element store checks its receiver and index itself
          const key = siteKey(file, statement.target.span);
          if (!this.#bySite.has(key)) this.#bySite.set(key, statement.target);
          this.#file.set(statement.target, file);
          this.#owner.set(statement.target, statement);
          // an element store reads its receiver and its index
          pending.push({ expression: statement.target.index, store: null });
          pending.push({ expression: statement.target.object, store: null });
        }
        break;
      case "ifStatement":
        if (statement.elseBlock?.kind === "block") statements(statement.elseBlock.statements);
        else if (statement.elseBlock !== null) {
          this.#enclosing.set(statement.elseBlock, statement);
          pending.push({ statement: statement.elseBlock });
        }
        statements(statement.thenBlock.statements);
        pending.push({ expression: statement.condition, store: null });
        break;
      case "repeatStatement":
        statements(statement.body.statements);
        pending.push({ expression: statement.count, store: null });
        break;
      case "sayStatement":
        this.#say(statement, pending, null, null);
        break;
      case "functionDeclaration":
        // its body, and each parameter's default a store of its own into the parameter
        statements(statement.body.statements);
        for (let at = statement.parameters.length - 1; at >= 0; at -= 1) {
          const parameter = statement.parameters[at]!;
          if (parameter.defaultValue === null) continue;
          this.#file.set(parameter, file);
          pending.push({ expression: parameter.defaultValue, store: parameter });
        }
        break;
      case "returnStatement":
        // the returned value, a store of its own into the function's result
        if (statement.value !== null)
          pending.push({ expression: statement.value, store: statement });
        break;
      case "forStatement":
        this.#iterables.add(statement.iterable);
        for (const { span } of [statement, statement.valueVariable ?? statement])
          this.#loops.set(siteKey(this.fileOf(statement), span), statement);
        statements(statement.body.statements);
        pending.push({ expression: statement.iterable, store: null });
        break;
      default: {
        if (
          statement.kind === "expressionStatement" &&
          statement.expression.kind === "callExpression" &&
          addCall(statement.expression)
        ) {
          this.adds.push(statement.expression);
          this.#adds.add(statement.expression);
        }
        // any other statement (outside the candidate's slice, `backend.ts`): its own expressions, then its
        // nested statements and blocks, in walk order, so the checks that read every expression find them (a record
        // of any program)
        const registered = handlerBlocks(statement).flatMap((block) => block.statements);
        for (const nested of registered) this.#registered.add(nested);
        const nested = [...nestedStatements(statement), ...registered];
        statements(nested.sort((a, b) => a.span.start.offset - b.span.start.offset));
        const own = statementExpressions(statement);
        for (let at = own.length - 1; at >= 0; at -= 1)
          pending.push({ expression: own[at]!, store: null });
      }
    }
  }

  public loopVariableNamed(statement: Statement, name: string): Identifier | undefined {
    for (let at = this.#enclosing.get(statement); at !== undefined; at = this.#enclosing.get(at))
      if (at.kind === "forStatement") {
        if (at.variable.name === name) return at.variable;
        if (at.valueVariable?.name === name) return at.valueVariable;
      }
    return undefined;
  }

  /**
   * The function whose body holds a statement, through the blocks its statements register (V30 §14: they share its
   * parameters); a block an expression registers, as `let t = timer(…) { … }`, has no enclosing statement here (#3706).
   */
  public functionRegistering(statement: Statement): FunctionDeclaration | undefined {
    const own = this.#functionOf.get(statement);
    if (own !== undefined) return own;
    for (let at = this.#enclosing.get(statement); at !== undefined; at = this.#enclosing.get(at))
      if (at.kind === "functionDeclaration") return at;
    return undefined;
  }

  /** The function the script declares that an argument's call calls; `undefined` for any other call's argument. */
  public calleeOf(argument: CallArgument): FunctionDeclaration | undefined {
    return this.#calleeOf.get(argument);
  }

  /** The function the script declares that a call calls (`authorCallee`); `undefined` for any other call. */
  public authorOf(call: CallExpression): FunctionDeclaration | undefined {
    return authorCallee(call, this.#functionsOf(this.fileOf(call)));
  }

  /** The call of a function the script declares whose argument `argument` is. */
  public callOf(argument: CallArgument): CallExpression | undefined {
    return this.#callOf.get(argument);
  }

  /** The function whose body holds a statement, or whose list holds a parameter; `undefined` outside every one. */
  public functionOf(node: Statement | FunctionParameter): FunctionDeclaration | undefined {
    return this.#functionOf.get(node);
  }

  public parameterNamed(fn: FunctionDeclaration, name: string): FunctionParameter | undefined {
    return this.#parameters.get(fn)?.get(name);
  }

  public globalNamed(name: string): GlobalStatement | undefined {
    return this.#globals.get(name);
  }

  public speakerNamed(name: string): boolean {
    return this.#speakers.has(name);
  }

  /** Whether the walk met `node`, so that it has a file and a site. */
  public knows(node: Statement | Expression): boolean {
    return this.#file.has(node);
  }

  public fileOf(node: Statement | Expression | CallArgument | FunctionParameter): number {
    const file = this.#file.get(node);
    if (file === undefined) throw new Error(`The slice's source has no ${node.kind} there.`);
    return file;
  }

  /** The expression at a site of the analysis. */
  public expressionAt(site: SourceSite): Expression {
    const found = this.findExpressionAt(site);
    if (found === undefined)
      throw new Error(`The slice's source has no expression at ${site.file}:${site.start}.`);
    return found;
  }

  /** The statement whose own expressions hold `expression`: its function's declaration for a parameter's default. */
  public statementOf(expression: Expression): Statement | undefined {
    return this.#owner.get(expression);
  }

  /** Whether `expression` stands in a parameter's default, at any depth: its lexical owner is its function's declaration. */
  public inDefault(expression: Expression): boolean {
    return this.#owner.get(expression)?.kind === "functionDeclaration";
  }

  /**
   * The function an add stands in: `functionOf` its statement's, which leaves a block the function registers out, or
   * the declaration whose parameter default it stands in.
   */
  public functionOfAdd(add: AddCall): FunctionDeclaration | undefined {
    const owner = this.#owner.get(add);
    return owner?.kind === "functionDeclaration"
      ? owner
      : owner === undefined
        ? undefined
        : this.functionOf(owner);
  }

  /** The expression at a site, if the slice's source has one. */
  /** The statement at a site, if the slice has one there. */
  public findStatementAt(site: SourceSite): Statement | undefined {
    return this.#statementsBySite.get(`${site.file}:${site.start}:${site.end}`);
  }

  public findExpressionAt(site: SourceSite): Expression | undefined {
    return this.#bySite.get(`${site.file}:${site.start}:${site.end}`);
  }

  /** The store (`Store`) whose stored value holds `expression`, if any: an add's argument's is the add. */
  public storeOf(expression: Expression): Store | undefined {
    return this.#store.get(expression);
  }

  /** Whether a site is a dict literal's key or a `remove`'s argument. */
  public isDictKey(site: SourceSite): boolean {
    return this.#dictKeys.has(`${site.file}:${site.start}:${site.end}`);
  }

  /** The store (`Store`) a site names: the statement itself, or the store whose stored value holds the expression. */
  public storeAt(site: SourceSite): Store | undefined {
    const key = `${site.file}:${site.start}:${site.end}`;
    const statement = this.#statementsBySite.get(key);
    if (
      statement?.kind === "letStatement" ||
      statement?.kind === "assignmentStatement" ||
      statement?.kind === "returnStatement"
    )
      return statement;
    const expression = this.#bySite.get(key);
    return expression === undefined ? undefined : this.#store.get(expression);
  }

  /** The span of the expression or statement at a site of the analysis. */
  public spanAt(site: SourceSite): SourceSpan {
    const key = `${site.file}:${site.start}:${site.end}`;
    const found = this.#bySite.get(key) ?? this.#statementsBySite.get(key);
    if (found === undefined)
      throw new Error(`The slice's source has nothing at ${site.file}:${site.start}.`);
    return found.span;
  }

  /** Whether `expression` is a `for` loop's iterable. */
  public iterates(expression: Expression): boolean {
    return this.#iterables.has(expression);
  }

  /** The `for` loop whose variable stands at a site. */
  public loopAt(site: SourceSite): ForStatement | undefined {
    return this.#loops.get(`${site.file}:${site.start}:${site.end}`);
  }

  /** The `otherwise` whose fallback, or the call or load whose `default:`, `expression` is or holds in parentheses. */
  public fallbackOf(
    expression: Expression,
  ): BinaryExpression | CallExpression | LoadExpression | undefined {
    return this.#fallbackOf.get(expression);
  }

  /** The property store whose whole target or receiver `expression` is, or holds in parentheses. */
  public storeOfReceiver(expression: Expression): AssignmentStatement | undefined {
    return this.#storeOfReceiver.get(expression);
  }

  /** The `get` call whose index `expression` is, or holds in parentheses. */
  public getOfIndex(expression: Expression): CallExpression | undefined {
    return this.#getOfIndex.get(expression);
  }

  /** The expression `expression` is an operand of, or `undefined` for a statement's own expression. */
  public parentOf(expression: Expression): Expression | undefined {
    return this.#parent.get(expression);
  }

  /** Whether `expression` is a `say`'s, an ask's or a call's presentation, whose options are no values of the script. */
  public isPresentation(expression: Expression): boolean {
    return this.#presentations.has(expression);
  }

  #write(name: string, file: number, span: SourceSpan): void {
    const known = this.#written.get(name);
    if (
      known === undefined ||
      file < known[0] ||
      (file === known[0] && span.start.offset < known[1])
    )
      this.#written.set(name, [file, span.start.offset]);
  }

  /** Property names in the order the program first writes them, in a literal or as a store's target, then by name. */
  public inWrittenOrder(names: Iterable<string>): string[] {
    const at = (name: string): readonly [number, number] =>
      this.#written.get(name) ?? [Infinity, Infinity];
    const compare = <T>(a: T, b: T): number => (a === b ? 0 : a < b ? -1 : 1);
    return [...names]
      .map((name) => ({ name, key: at(name) }))
      .sort(
        (a, b) =>
          compare(a.key[0], b.key[0]) || compare(a.key[1], b.key[1]) || compare(a.name, b.name),
      )
      .map(({ name }) => name);
  }

  /** The name of the property whose value `expression` is in an object literal, or `undefined`. */
  public propertyOf(expression: Expression): string | undefined {
    return this.#propertyOf.get(expression);
  }

  public site(node: Statement | Expression | CallArgument | FunctionParameter): SourceSite {
    return { file: this.fileOf(node), start: node.span.start.offset, end: node.span.end.offset };
  }
}

/**
 * The flow graph's node of a statement or an expression of the slice: an `if`'s is its condition's, a `repeat`'s its
 * count's and a `for`'s its iterable's, which run first; a `global`'s is its store at the session's start;
 * parentheses have their content's, whose value they are (a consumer's site is the expression inside them).
 */
export function nodeOf(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
): FlowNode {
  const found = flowNodeAt(answers, index, node);
  if (found === undefined) throw new Error(`The flow graph has no node for this ${node.kind}.`);
  return found;
}

/**
 * Where a statement of the slice stands in its region's flow: a statement of a list where control has reached just
 * before it (`placeOf`), `null` in code that does not go on there; a label by its own node, which a `goto` enters as
 * well; an `else if`, which stands in no list, by its condition's (`nodeOf`).
 */
export function statementPlace(
  answers: Answers,
  index: SliceIndex,
  statement: Statement,
): FlowNode | null {
  const place =
    statement.kind === "labelStatement" ? undefined : answers.graph.placeOf(index.site(statement));
  return place === undefined ? nodeOf(answers, index, statement) : place;
}

/**
 * Whether the code at `site` (`at`, where the caller holds it) may run by rule 1.11's list (`CoreProgram.mayRun`), `null`
 * where no code of the program stands: by the node there, else the nearest one around it, else its statement's place (a
 * store's target has no node).
 */
export function mayRunAt(
  answers: Answers,
  index: SliceIndex,
  site: SourceSite,
  at: Expression | Statement | undefined = index.findExpressionAt(site) ??
    index.findStatementAt(site),
): boolean | null {
  const program = answers.program();
  const own = answers.graph.expressionAt(site) ?? answers.graph.statementAt(site);
  if (own !== undefined) return program.mayRun(own);
  let around = at;
  while (around !== undefined && !isStatement(around)) {
    const node = flowNodeAt(answers, index, around);
    if (node !== undefined) return program.mayRun(node);
    around = index.parentOf(around) ?? index.statementOf(around);
  }
  if (around === undefined) return null;
  const place = statementPlace(answers, index, around);
  return place !== null && program.mayRun(place);
}

/**
 * `nodeOf`, or `undefined` where the flow graph has no node for it. `Answers.at` there answers the value's own kinds (a
 * nearby test need not still hold; a `number` holding 3 answers `integer`), and `place` `null` where no binding holds
 * it. Asked at a group's own node instead, `at` answers `null`.
 */
export function flowNodeAt(
  answers: Answers,
  index: SliceIndex,
  node: Statement | Expression,
): FlowNode | undefined {
  let current: Statement | Expression = node;
  for (;;)
    if (current.kind === "ifStatement") current = current.condition;
    else if (current.kind === "repeatStatement") current = current.count;
    else if (current.kind === "forStatement") current = current.iterable;
    else if (current.kind === "expressionStatement") current = current.expression;
    else if (current.kind === "parenthesizedExpression") current = current.expression;
    else break;
  const site = index.site(current);
  return current.kind === "globalStatement"
    ? answers.graph.startupAt(site)
    : current.kind.endsWith("Statement")
      ? answers.graph.statementAt(site)
      : answers.graph.expressionAt(site);
}

const LETS = new WeakMap<Answers, ReadonlyMap<PlaceId, LetStatement>>();

/** The `let` that declares each variable of the slice, by its place, built once per analysis; `index` is of its files. */
export function declarations(
  answers: Answers,
  index: SliceIndex,
): ReadonlyMap<PlaceId, LetStatement> {
  const built = LETS.get(answers);
  if (built !== undefined) return built;
  const found = new Map<PlaceId, LetStatement>();
  for (const statement of index.lets) {
    const place = answers.at(nodeOf(answers, index, statement))?.place;
    if (place !== null && place !== undefined) found.set(place.id, statement);
  }
  LETS.set(answers, found);
  return found;
}

/**
 * The kinds of place an assignment of the slice resolves to a declaration (`declarationOf`), tried in order. A case takes
 * the assignment and the place the analysis reads at it, and gives that place's declaration, or `undefined` where the
 * place is not of its kind; a further kind of place is one case more.
 */
const DECLARED: readonly ((
  index: SliceIndex,
  lets: ReadonlyMap<PlaceId, LetStatement>,
  store: AssignmentStatement,
  place: PlaceId,
) => Declaration | undefined)[] = [
  // a variable a `let` of the slice declares
  (_index, lets, _store, place) => lets.get(place),
  // a parameter of the function whose body holds the store, through the blocks it registers (`functionRegistering`),
  // also at a path below it, found by the name the target's root reads, not by `place`: no name of the body, its blocks
  // or its file is a parameter's too (TSV001), so the name is the parameter's place
  (index, _lets, store) => {
    const fn = index.functionRegistering(store);
    const root = targetRoot(store.target);
    return fn === undefined || root.kind !== "identifier"
      ? undefined
      : index.parameterNamed(fn, root.name);
  },
  // a `global`, found by the name the target's root reads: a global's name is unique in the project and nothing shadows
  // it (V30, "Global variables")
  (index, _lets, store) => {
    const root = targetRoot(store.target);
    return root.kind === "identifier" ? index.globalNamed(root.name) : undefined;
  },
  // a speaker's built-in field, which a store through the speaker's name writes (V30 §37, #2819): `player` or a declared
  // speaker, whose name no variable shares, and a field with a domain; it has no declaration, so it names itself
  (index, _lets, store) => {
    const target = store.target;
    if (target.kind !== "propertyAccessExpression") return undefined;
    const object = unwrap(target.object);
    if (
      object.kind !== "identifier" ||
      !SPEAKER_FIELD_DOMAINS.has(target.property.name) ||
      (object.name !== PLAYER && !index.speakerNamed(object.name))
    )
      return undefined;
    return {
      kind: "speakerField",
      name: {
        kind: "identifier",
        name: `${object.name}.${target.property.name}`,
        span: target.span,
      },
      typeAnnotation: null,
    };
  },
  // a `for` loop's variable or a pair loop's value variable, found by the name the target's root reads in the loops whose
  // bodies hold the store: at most one of them has it (V30 §14, TSV001), and no visible parameter, global or speaker
  // shares it; it has no written type. Last, as it walks up the store's enclosing statements to find the name, where the
  // cases before it look the name up directly
  (index, _lets, store) => {
    const root = targetRoot(store.target);
    const variable =
      root.kind === "identifier" ? index.loopVariableNamed(store, root.name) : undefined;
    return variable === undefined
      ? undefined
      : { kind: "forStatement", name: variable, typeAnnotation: null };
  },
];

/** What an assignment's target stores below: past its properties and elements, through receivers in parentheses. */
function targetRoot(target: Expression): Expression {
  let root = target;
  while (root.kind === "propertyAccessExpression" || root.kind === "indexExpression")
    root = unwrap(root.object);
  return root;
}

/**
 * The declaration of the place an assignment writes, by the first case of `DECLARED` that resolves it; an add's, its
 * receiver's `let`, or the parameter, global or loop variable that names its root where no `let` holds it (r4-526).
 */
export function declaredAt(
  index: SliceIndex,
  lets: ReadonlyMap<PlaceId, LetStatement>,
  store: AssignmentStatement | AddCall,
  place: PlaceId,
): Declaration | undefined {
  if (store.kind === "callExpression") {
    const local = lets.get(place);
    if (local !== undefined) return local;
    const root = addRoot(store);
    if (root.kind !== "identifier") return undefined;
    const fn = index.functionOfAdd(store);
    const parameter = fn === undefined ? undefined : index.parameterNamed(fn, root.name);
    if (parameter !== undefined) return parameter;
    const global = index.globalNamed(root.name);
    if (global !== undefined) return global;
    const statement = index.statementOf(store);
    if (statement === undefined) return undefined;
    const variable = index.loopVariableNamed(statement, root.name);
    if (variable !== undefined)
      return { kind: "forStatement", name: variable, typeAnnotation: null };
    // (a parameter of the function whose statement registers the add's block, only with a written type: an untyped one
    // owes each call's own element there, #2768, #6660)
    const registering = fn === undefined ? index.functionRegistering(statement) : undefined;
    const shared =
      registering === undefined ? undefined : index.parameterNamed(registering, root.name);
    return shared?.typeAnnotation === null ? undefined : shared;
  }
  for (const declared of DECLARED) {
    const found = declared(index, lets, store, place);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The declaration of the place a store writes: a `let` or a `global`'s start value its own; an assignment's or an add's
 * by the place it writes (`declaredAt`), else an add's into a host global, which names that global (r4-526). A refusal
 * names the place's kind and `owed`, the obligation that asked, where the caller gives one.
 */
export function declarationOf(
  answers: Answers,
  index: SliceIndex,
  lets: ReadonlyMap<PlaceId, LetStatement>,
  store: LetStatement | GlobalStatement | AssignmentStatement | AddCall,
  owed?: () => string,
): Declaration {
  if (store.kind === "letStatement" || store.kind === "globalStatement") return store;
  // (the place the store writes: a compound assignment's node is its operation, which `at` answers with no place)
  const place = storePlace(answers, index, store);
  const declaration = place === null ? undefined : declaredAt(index, lets, store, place.id);
  if (declaration !== undefined) return declaration;
  // (an add into a host global, outside data that decides nothing: V30 §12)
  if (store.kind === "callExpression" && place !== null && answers.program().isHost(place.id)) {
    const root = addRoot(store);
    if (root.kind === "identifier") return { kind: "hostGlobal", name: root, typeAnnotation: null };
  }
  throw new OutsideContract(
    storedValue(store),
    NO_DECLARATION,
    () =>
      `${place === null ? "no place" : `a ${answers.program().place(place.id).kind.kind} place`}${
        owed === undefined ? "" : `, ${owed()}`
      } @${store.kind}${owed === undefined ? "" : " obligation"}`,
  );
}

/**
 * The refusals at a function's place that the route answers per call, else over all calls (#2768): the route tells
 * them by this code, and `FUNCTION_PLACE_WORDS` renders their words. `untypedFunctionPlace`: a check into a parameter or
 * result without a written type, whose contract is one over every call and return (F21), not what the function requires
 * of each call (V30 §11; #2667's ruling); `transferDerived`: a diagnostic that reads an answer from transfers.
 */
export type FunctionPlaceReason = "untypedFunctionPlace" | "transferDerived";

const FUNCTION_PLACE_WORDS: Readonly<Record<FunctionPlaceReason, string>> = {
  untypedFunctionPlace:
    "a check or a diagnostic at a function's parameter or result without a written type",
  transferDerived: "a diagnostic that depends on an answer taken from a function's transfers",
};

/**
 * A function place's refusal over all calls, where answers per call are not published (#2768): `checked`, its diagnostic
 * with a check that admits no more than V30; `unowed`, a store into a parameter without a written type or a returned
 * value of outside data, owing no check (ADR 0021 rule 1.5; #2512), with its `TSV078` sentence; `named`, one whose call
 * the published warnings at these uses name, they alone, each with the run-check record. Any other stays refused.
 */
export type OverAllCalls =
  "checked" | { readonly named: readonly Expression[] } | { readonly unowed: string };

/** A function place's refusal: its reason, and how the answer over all calls stands in, where it does. */
export interface FunctionPlaceRefusal {
  readonly reason: FunctionPlaceReason;
  readonly overAllCalls: OverAllCalls | undefined;
}
/** A store that owes a check and whose place no case of `DECLARED` resolves: refused, not checked against no place. */
const NO_DECLARATION = "a store into a place that no declaration of the slice holds";
/** A part check at an argument, a default or a returned value, which lowering has no place for. */
export const PART_CHECK_AT_TRANSFER = "a part check of an argument, a default or a returned value";

export const PART_CHECK_AT_ADD = "a part check of an add's argument";

/** A part of a start value that its global's whole check does not reach: the plan's `declareGlobal` checks it whole. */
export const PART_CHECK_AT_START = "a part check of a start value";
/** A check a checked read's proof relies on (`ReceivingDomain.reserved`) that the plan's store does not hold (#5272). */
export const LOST_RESERVED = "a store whose check a checked read relies on was lost";
/** A typed parse's or load's default whose level a stop left unproven (#1767). */
export const OPEN_BY_STOP = "a typed parse's or load's default that a stop left open";
/** After a settled stop, an owed obligation against `unknown` that is no store's or fallback's (`settledOwed`). */
export const UNESTABLISHED_AT_BUDGET =
  "a store whose required checks could not be established at the budget";
/** After a settled stop, a fallback's obligation against `unknown`: its check the plan cannot make (#2183). */
export const DEFAULT_LOST_AT_BUDGET = "a default whose check was lost at the budget";

/**
 * The reasons the stop's gate (`settledOwed`) and rule (R) (`OPEN_BY_STOP`) decline with (#2080, the owner's go,
 * 2026-11-10): tests count them by `limit`, which reads this list, so no site marks one without its reason. A refusal the
 * slice makes from a diagnostic or a contract a stop shaped carries its coverage reason and is not here: nothing at its
 * site tells it from the same refusal without a stop (#2236).
 */
export const LIMIT_REASONS: readonly string[] = [
  OPEN_BY_STOP,
  UNESTABLISHED_AT_BUDGET,
  DEFAULT_LOST_AT_BUDGET,
];

/**
 * A contract the plan cannot carry exactly as the core decided it: one deeper than the slice follows (`SLICE_DEPTH`), a
 * record field that some records of a list lack, a typed parse or load into a copy of a written type, a typed parse's or
 * load's default a stop left open (#1767). The candidate route rejects its program, at `expression`, rather than check
 * less than the core decided; with `checkedWhenRun`, a value the run checks, where the route warns and plans past it.
 */
export class OutsideContract extends Error {
  /** Whether its reason is one the stop's gates or rule (R) decline with (`LIMIT_REASONS`). */
  readonly limit: boolean;
  /** What is declined, in words: those given, or a function place's rendered from its reason. */
  readonly what: string;
  /** A function place's refusal, which the route reads by its reason; `undefined` for any other. */
  readonly functionPlace: FunctionPlaceRefusal | undefined;
  public constructor(
    /** Where the program is declined or warned at: an expression, or a statement for a diagnostic sited at one. */
    readonly expression: Expression | Statement,
    refused: string | FunctionPlaceRefusal,
    /** Test-only, as `Outside`'s. */
    readonly because?: () => string,
    /** A run-checked gate's `TSV078` message (`RunChecked`): the route warns there and plans past it. */
    readonly checkedWhenRun?: string,
  ) {
    const what = typeof refused === "string" ? refused : FUNCTION_PLACE_WORDS[refused.reason];
    super(`The slice does not follow ${what}.`);
    this.name = "OutsideContract";
    this.what = what;
    this.functionPlace = typeof refused === "string" ? undefined : refused;
    this.limit = LIMIT_REASONS.includes(what);
  }
}

// (the backend's slice rule reads the facts' depth here, where it read it before the service had it)
export { SLICE_DEPTH };

/** A value whose contract is deeper than the facts follow (`pastValueDepth`): `TSC012` at it. */
export function outsideStructure(at: Expression): never {
  throw new OutsideContract(at, VALUE_DEPTH);
}
