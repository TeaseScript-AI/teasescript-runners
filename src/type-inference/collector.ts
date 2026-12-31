import type {
  AssignmentStatement,
  Block,
  CallExpression,
  Expression,
  ForStatement,
  FunctionDeclaration,
  GlobalStatement,
  Identifier,
  InteractionExpression,
  LetStatement,
  Program,
  SpeakerDeclaration,
  Statement,
  TypeAnnotation,
} from "../ast.js";
import { isCalledProperty } from "../list-methods.js";
import { isAskImageCall, isTakePhotoCall } from "../capture-call.js";
import { compileChild, runCompileTask, type CompileTask } from "../compile-continuation.js";
import { isConversion } from "../conversions.js";
import {
  askOperands,
  expressionChildren,
  handlerBlocks,
  mediaOperands,
  namedAskArguments,
  sayOperands,
  showButtonOptions,
  statementExpressions,
  staticText,
  timerOperands,
  unwrap,
} from "../expression-children.js";
import {
  BUILT_IN_VALUES,
  CORE_RUNTIME_BUILTINS,
  PLATFORM_STANDARD_LIBRARY_PRELUDE,
} from "../language-facts.js";
import { lazyDefaultArgument } from "../lazy-defaults.js";
import { isListFunction } from "../list-function-rules.js";
import { receiverChangingMethodNames } from "../list-methods.js";
import { isNumericFunction } from "../numeric-functions.js";
import { enumUseOf } from "../operation-checks.js";
import { playerProfileCopy, sessionDeclarations, someNode } from "../project-globals.js";
import { isRandomFunction } from "../random-functions.js";
import type { SourceSpan } from "../source.js";
import { PERSON_FIELDS, PLAYER, SPEAKER_NAME_LISTS } from "../speaker-terms.js";
import { isClockFunction } from "../temporal-builtins.js";
import type { ValueKind } from "../values/value-kinds.js";
import type { TypeAnalysisRequest } from "./backend.js";
import { repeatedCollections } from "./core/written.js";
import { hasOwnSpeaker } from "./message-speaker.js";
import type {
  Constraint,
  ConstraintGraph,
  ContractRef,
  FunctionId,
  FunctionSignature,
  HandlerRegion,
  NamedPlace,
  Origin,
  Place,
  PlaceId,
  PlaceKind,
  ProjectionStep,
  RegionRef,
  Role,
  SourceSite,
  StoreKind,
  SyntaxEvidence,
  TestShape,
  TypeTerm,
} from "./graph.js";
import { conditionShape } from "./narrowing-shapes.js";
import { toggleDictAsks } from "./form-dicts.js";
import { imageEvidence, interactionEvidence } from "./syntax-evidence.js";

// The collector decides nothing: it reads no type and reports no diagnostic.

/** The methods that change the list, set or dict they are called on (`receiverChangingMethodNames`). */
const CHANGING: ReadonlySet<string> = new Set(receiverChangingMethodNames());

/**
 * Whether a method of `name` changes the collection it is called on in place: a list's, a set's or a dict's that adds,
 * removes, clears or reorders. The collector records its `mutate` by this rule.
 */
export function changesCollection(name: string): boolean {
  return CHANGING.has(name);
}

/**
 * Names resolve, since the type analysis runs after name checking succeeded; a name that resolves to nothing is a host
 * global, of which the compiler knows nothing.
 */
export function collectGraph(request: TypeAnalysisRequest): ConstraintGraph {
  return new Collector(request).collect();
}

type Entry =
  | {
      readonly kind: "binding";
      readonly place: PlaceId;
      /** The code the binding belongs to, `null` for a global, for the known-value links of its reads. */
      readonly body: object | null;
      /** The initializer a read may count as the variable's value. */
      readonly keeps: SourceSite | null;
      /**
       * A switch's start (ADR 0021 rule 1.11): the `true` or `false` the analysis's view reads where a `let` or a
       * `global` without `default:` is declared and that nothing writes again; the flow graph asks the source whether it
       * is written there.
       */
      readonly switch?: Expression;
    }
  | { readonly kind: "speaker"; readonly name: string }
  | { readonly kind: "function"; readonly id: FunctionId };

class Scope {
  readonly #entries = new Map<string, Entry>();

  public constructor(readonly parent: Scope | null) {}

  public resolve(name: string): Entry | undefined {
    // oxlint-disable-next-line typescript/no-this-alias -- EVIDENCE: invariant: a loop variable walks the parent chain from this scope; no closure captures it.
    for (let scope: Scope | null = this; scope !== null; scope = scope.parent) {
      const entry = scope.#entries.get(name);
      if (entry !== undefined) return entry;
    }
    return undefined;
  }

  public declare(name: string, entry: Entry): void {
    this.#entries.set(name, entry);
  }

  /** The names visible here down to `boundary`, in a new scope under `boundary`. */
  public visibleAbove(boundary: Scope): Scope {
    const copy = new Scope(boundary);
    // oxlint-disable-next-line typescript/no-this-alias -- EVIDENCE: invariant: a loop variable walks the parent chain from this scope; no closure captures it.
    for (let scope: Scope | null = this; scope !== null && scope !== boundary; scope = scope.parent)
      for (const [name, entry] of scope.#entries)
        if (!copy.#entries.has(name)) copy.#entries.set(name, entry);
    return copy;
  }
}

interface Handler {
  readonly id: number;
  readonly block: Block;
  readonly selfHandle: string | null;
  readonly scope: Scope;
  readonly file: number;
}

/** A node with a span, as the collector sites it. */
interface Spanned {
  readonly span: SourceSpan;
}

const BUILTINS: ReadonlySet<string> = new Set([
  ...CORE_RUNTIME_BUILTINS,
  ...PLATFORM_STANDARD_LIBRARY_PRELUDE,
]);

class Collector {
  readonly #files: readonly { readonly path: string; readonly program: Program }[];
  readonly #programs: readonly Program[];
  /** The `askForm`s whose `fields:` is a dict of toggles, by file, worked out at the file's first `askForm`. */
  readonly #toggleDicts = new Map<number, ReadonlySet<InteractionExpression>>();
  readonly #places: Place[] = [];
  readonly #functions: FunctionSignature[] = [];
  readonly #handlerRegions: HandlerRegion[] = [];
  readonly #constraints: Constraint[] = [];
  /** The value place of each visited expression. */
  readonly #values = new Map<Expression, PlaceId>();
  readonly #project = new Scope(null);
  readonly #written: NonNullable<TypeAnalysisRequest["options"]["written"]> | null;
  readonly #speakers: ReadonlyMap<Identifier, string>;
  readonly #builtins: ReadonlySet<string>;
  readonly #handlers: Handler[] = [];
  /** Each read of a switch (`Entry.switch`) with its start, in any code that sees it. */
  readonly #switchReads = new Map<Identifier, Expression>();
  /** The speaker names that are only a property's or a copy's receiver, and whether another reads one as a value. */
  readonly #speakerReceivers = new WeakSet<Expression>();
  #speakerValues = false;
  /** The variable of the default speaker, which `speaker` reads where no `as` names one (V30 §37), once asked for. */
  #defaultSpeaker: PlaceId | null = null;
  /** The message whose operands the walk is in. */
  #message: Statement | Expression | null = null;
  /** The speaker whose block the walk is in, with the properties it has declared so far. */
  #declaring: { readonly name: string; readonly properties: Set<string> } | null = null;
  /** The code the walk is in, which every constraint names. */
  #region: RegionRef = { kind: "start" };
  /**
   * The play that is a `let`'s own value, with that `let`'s name, which the play's blocks bind to its own handle; a play
   * among its operands has none, as the lowering keys it (`selfHandleByInitializer`).
   */
  #selfHandle: { readonly play: Expression; readonly name: string } | null = null;
  /** The file of the node the walk is at, which every site names. */
  #file = 0;
  /** The scope a block's handlers see names down to. */
  #outer: Scope = this.#project;
  /** The function whose body is walked, whose `return`s are recorded; `null` outside a body. */
  #function: FunctionId | null = null;
  /** The code being walked, in which a `let` counts as kept. */
  #body: object = this.#project;

  public constructor(request: TypeAnalysisRequest) {
    this.#files = request.files;
    this.#programs = request.files.map((file) => file.program);
    this.#written = request.options.written ?? null;
    this.#speakers = request.options.speakers ?? new Map();
    this.#builtins = new Set([...BUILTINS, ...(request.options.builtins ?? [])]);
    for (const name of request.options.globals ?? []) {
      const place = this.#place(null, name, {
        kind: "binding",
        declared: "host",
        name,
        written: null,
      });
      this.#project.declare(name, { kind: "binding", place, body: null, keeps: null });
    }
  }

  public collect(): ConstraintGraph {
    const programs = this.#programs;
    const functionsByFile = programs.map(() => new Map<FunctionDeclaration, FunctionId>());
    for (const [file, program] of programs.entries())
      for (const statement of program.statements)
        if (statement.kind === "functionDeclaration" && statement.global)
          functionsByFile[file]!.set(
            statement,
            this.#declareFunction(statement, file, this.#project),
          );
    const copy = playerProfileCopy(programs);
    const copyFile =
      copy === undefined
        ? -1
        : programs.findIndex((program) => someNode(program, (node) => node === copy));
    for (const { file, declaration } of sessionDeclarations(programs)) {
      this.#file = file;
      this.#outer = this.#project;
      this.#body = this.#project;
      this.#region = { kind: "start" };
      if (declaration.kind === "globalStatement")
        runCompileTask(this.#let(declaration, this.#project));
      else
        runCompileTask(
          this.#speaker(
            declaration,
            copy === undefined ? undefined : { call: copy, file: copyFile },
          ),
        );
    }
    for (const [file, program] of programs.entries()) {
      this.#file = file;
      const root = new Scope(this.#project);
      this.#outer = root;
      const functions = functionsByFile[file]!;
      for (const statement of program.statements)
        if (statement.kind === "functionDeclaration" && !statement.global)
          functions.set(statement, this.#declareFunction(statement, file, root));
      this.#body = program;
      this.#region = { kind: "file", file };
      runCompileTask(
        this.#statements(
          program.statements.filter((statement) => statement.kind !== "functionDeclaration"),
          root,
        ),
      );
      for (const statement of program.statements)
        if (statement.kind === "functionDeclaration")
          runCompileTask(
            this.#functionBody(
              statement,
              functions.get(statement)!,
              statement.global ? this.#project : root,
            ),
          );
      for (let index = 0; index < this.#handlers.length; index += 1) {
        const handler = this.#handlers[index]!;
        this.#file = handler.file;
        this.#region = { kind: "handler", handler: handler.id };
        const scope = new Scope(handler.scope);
        if (handler.selfHandle !== null) {
          // A block's own handle has no declaration of its own: it is the `let` that holds the media, seen from inside.
          const place = this.#place(null, handler.selfHandle, {
            kind: "binding",
            declared: "let",
            name: handler.selfHandle,
            written: null,
          });
          this.#has(place, { kind: "atom", name: "media" }, handler.block, "initializer");
          scope.declare(handler.selfHandle, { kind: "binding", place, body: handler, keeps: null });
        }
        this.#function = null;
        this.#outer = handler.scope.parent ?? this.#project;
        this.#body = handler;
        runCompileTask(this.#statements(handler.block.statements, scope));
      }
      this.#handlers.length = 0;
    }
    return {
      files: this.#files.map((file) => file.path),
      places: this.#places,
      functions: this.#functions,
      handlers: this.#handlerRegions,
      constraints: this.#constraints,
      switchReads: this.#switchReads,
      speakerValues: this.#speakerValues,
    };
  }

  #site(node: Spanned): SourceSite {
    return { file: this.#file, start: node.span.start.offset, end: node.span.end.offset };
  }

  #origin(node: Spanned, role: Role): Origin {
    return { site: this.#site(node), role, region: this.#region };
  }

  #place(node: Spanned | null, label: string, kind: PlaceKind): PlaceId {
    const id = this.#places.length;
    this.#places.push({ id, site: node === null ? null : this.#site(node), label, kind });
    return id;
  }

  /** The value place of an expression occurrence, made when first asked for. */
  #value(expression: Expression, kind: "value" | "target" = "value"): PlaceId {
    const known = this.#values.get(expression);
    if (known !== undefined) return known;
    const place = this.#place(expression, `@${expression.span.start.offset}`, {
      kind,
      node: expression.kind,
    });
    this.#values.set(expression, place);
    return place;
  }

  #add(constraint: Constraint): void {
    this.#constraints.push(constraint);
  }

  /** Walks the operands of `message` by `walk`: a `speaker` in them that no `as` names is the message's own. */
  *#within<T>(message: Statement | Expression, walk: CompileTask<T>): CompileTask<T> {
    const outer = this.#message;
    this.#message = message;
    const result = yield* compileChild(walk);
    this.#message = outer;
    return result;
  }

  #speakerPlace(): PlaceId {
    return (this.#defaultSpeaker ??= this.#place(null, "speaker", {
      kind: "binding",
      declared: "global",
      name: "speaker",
      written: null,
    }));
  }

  /** The place of an expression that was visited, which every operand of an interaction was. */
  #placeOf(expression: Expression): PlaceId {
    const place = this.#values.get(expression);
    if (place === undefined)
      throw new Error("The collector did not visit an expression it cites as evidence.");
    return place;
  }

  #has(place: PlaceId, type: TypeTerm, node: Spanned, role: Role): void {
    this.#add({ ...this.#origin(node, role), kind: "has", place, type });
  }

  #store(value: PlaceId, into: PlaceId, how: StoreKind, node: Spanned, role: Role): void {
    this.#add({ ...this.#origin(node, role), kind: "store", value, into, how });
  }

  #test(subject: PlaceId, shape: TestShape, node: Spanned): void {
    this.#add({
      ...this.#origin(node, "condition"),
      kind: "test",
      subject,
      shape,
      point: { site: this.#site(node) },
    });
  }

  #projection(
    owner: PlaceId,
    step: ProjectionStep,
    into: PlaceId,
    node: Spanned,
    role: Role,
  ): void {
    this.#add({
      ...this.#origin(node, role),
      kind: "project",
      owner,
      step,
      into,
      ...(this.#declaring === null ? {} : { declaring: true }),
    });
  }

  #operation(
    contract: ContractRef,
    receiver: PlaceId | null,
    args: readonly PlaceId[],
    named: readonly NamedPlace[],
    node: Expression,
    role: Role = "operand",
    evidence?: SyntaxEvidence,
  ): PlaceId {
    const result = this.#value(node);
    this.#add({
      ...this.#origin(node, role),
      kind: "operation",
      contract,
      receiver,
      arguments: args,
      named,
      result,
      ...(evidence === undefined ? {} : { evidence }),
    });
    return result;
  }

  /** A compound assignment's operation on the current value and the written one, with the result as a new place. */
  #compound(current: PlaceId, operand: PlaceId, statement: AssignmentStatement): PlaceId {
    const result = this.#place(statement, `@${statement.span.start.offset}`, {
      kind: "value",
      node: "compound",
    });
    this.#add({
      ...this.#origin(statement, "compound assignment"),
      kind: "operation",
      contract: { family: "operator", name: statement.operator.slice(0, 1) },
      receiver: null,
      arguments: [current, operand],
      named: [],
      result,
    });
    return result;
  }

  #declareFunction(declaration: FunctionDeclaration, file: number, scope: Scope): FunctionId {
    const id = this.#functions.length;
    const previous = this.#file;
    this.#file = file;
    const parameters = declaration.parameters.map((parameter, index) =>
      this.#place(parameter, `${declaration.name.name}.${parameter.name.name}`, {
        kind: "parameter",
        fn: id,
        index,
        name: parameter.name.name,
        written: parameter.typeAnnotation === null ? null : typeTerm(parameter.typeAnnotation),
      }),
    );
    const result = this.#place(declaration.name, `${declaration.name.name}.result`, {
      kind: "result",
      fn: id,
      written:
        declaration.returnTypeAnnotation === null
          ? null
          : typeTerm(declaration.returnTypeAnnotation),
    });
    this.#functions.push({
      id,
      name: declaration.name.name,
      site: this.#site(declaration),
      global: declaration.global,
      parameters,
      result,
    });
    this.#file = previous;
    scope.declare(declaration.name.name, { kind: "function", id });
    return id;
  }

  /** Walks a function's parameter defaults and body, every function once, called or not. */
  *#functionBody(
    declaration: FunctionDeclaration,
    id: FunctionId,
    outer: Scope,
  ): CompileTask<void> {
    const signature = this.#functions[id]!;
    const scope = new Scope(outer);
    const outerBody = this.#body;
    const outerFunction = this.#function;
    const outerScope = this.#outer;
    const outerRegion = this.#region;
    this.#body = declaration;
    this.#outer = outer;
    this.#region = { kind: "function", fn: id };
    for (const [index, parameter] of declaration.parameters.entries()) {
      const place = signature.parameters[index]!;
      // A default runs when the function is called, with the parameters before it in view.
      if (parameter.defaultValue !== null) {
        const value = yield* compileChild(this.#expression(parameter.defaultValue, scope));
        this.#store(value, place, "parameter default", parameter.defaultValue, "parameter default");
      }
      scope.declare(parameter.name.name, {
        kind: "binding",
        place,
        body: declaration,
        keeps: null,
      });
    }
    this.#function = id;
    yield* compileChild(this.#statements(declaration.body.statements, scope));
    // (whether the end of the body is reached is not decided here)
    this.#add({ ...this.#origin(declaration.body, "return"), kind: "exit", fn: id });
    this.#function = outerFunction;
    this.#body = outerBody;
    this.#outer = outerScope;
    this.#region = outerRegion;
  }

  *#let(statement: LetStatement | GlobalStatement, scope: Scope): CompileTask<void> {
    const name = statement.name.name;
    const global = statement.kind === "globalStatement";
    const written = global ? statement.initial : statement.initializer;
    const receiver = statement.typeAnnotation === null ? null : typeTerm(statement.typeAnnotation);
    const play = unwrap(written);
    this.#selfHandle = play.kind === "playMediaExpression" ? { play, name } : null;
    const value = yield* compileChild(this.#expression(written, scope, receiver));
    this.#selfHandle = null;
    // (messages name an enum's constant as the script names the enum)
    const shown = statement.ofEnum?.name ?? name;
    const place = this.#place(statement, shown, {
      kind: "binding",
      declared: global ? "global" : "let",
      name: shown,
      written: receiver,
      ...(statement.constant ? { constant: true } : {}),
    });
    this.#store(value, place, "initializer", written, global ? "start value" : "initializer");
    // A variable that no code writes keeps its first value, which its reads may count as known.
    const keeps =
      this.#written !== null &&
      !(global ? this.#written.globals.has(name) : this.#written.lets.has(statement));
    // (a `global` with `default:` is written by its own assignment, so `keeps` leaves it out: no switch)
    const isSwitch = keeps && unwrap(written).kind === "booleanLiteral";
    scope.declare(name, {
      kind: "binding",
      place,
      body: global ? null : this.#body,
      keeps: keeps ? this.#site(written) : null,
      ...(isSwitch ? { switch: written } : {}),
    });
  }

  *#speaker(
    declaration: SpeakerDeclaration,
    copy: { readonly call: CallExpression; readonly file: number } | undefined,
  ): CompileTask<void> {
    const name = declaration.name.name;
    this.#project.declare(name, { kind: "speaker", name });
    // A copy of the player profile anywhere gives the player each person field from the start, with its terms and name
    // lists as text (V30 §37). The seeds are sited at the copy, in its own file.
    if (copy !== undefined && name === PLAYER) {
      const file = this.#file;
      this.#file = copy.file;
      this.#playerProfileFields(copy.call, "start value");
      this.#file = file;
    }
    const declaring = { name, properties: new Set<string>() };
    this.#declaring = declaring;
    for (const property of declaration.properties) {
      const value = yield* compileChild(this.#expression(property.value, this.#project));
      this.#add({
        ...this.#origin(property.value, "start value"),
        kind: "speakerStore",
        speaker: name,
        property: property.name.name,
        value,
      });
      declaring.properties.add(property.name.name);
    }
    this.#declaring = null;
  }

  /** The person fields that `player.copyFrom(playerProfile)` gives the player, each as text or a list of text. */
  #playerProfileFields(copy: CallExpression, role: Role): void {
    for (const field of PERSON_FIELDS) {
      const place = this.#place(copy, `${PLAYER}.${field}`, { kind: "value", node: "copyFrom" });
      this.#has(
        place,
        SPEAKER_NAME_LISTS.has(field)
          ? { kind: "list", element: { kind: "atom", name: "string" } }
          : { kind: "atom", name: "string" },
        copy,
        role,
      );
      this.#add({
        ...this.#origin(copy, role),
        kind: "speakerStore",
        speaker: PLAYER,
        property: field,
        value: place,
      });
    }
  }

  *#statements(statements: readonly Statement[], scope: Scope): CompileTask<void> {
    for (const statement of statements) yield* compileChild(this.#statement(statement, scope));
  }

  *#block(block: Block, scope: Scope): CompileTask<void> {
    yield* compileChild(this.#statements(block.statements, new Scope(scope)));
  }

  #statement(statement: Statement, scope: Scope): CompileTask<void> {
    const walk = this.#parts(statement, scope);
    return hasOwnSpeaker(statement) ? this.#within(statement, walk) : walk;
  }

  *#parts(statement: Statement, scope: Scope): CompileTask<void> {
    switch (statement.kind) {
      case "letStatement":
        yield* compileChild(this.#let(statement, scope));
        return;
      case "globalStatement":
        // The start value was walked with the session's declarations; `default:` assigns where the statement stands.
        if (statement.assignment !== null)
          yield* compileChild(this.#assignment(statement.assignment, scope));
        return;
      case "speakerSetterStatement": {
        // (naming who speaks gives no other holder of the speaker)
        this.#speakerReceivers.add(statement.speaker);
        const value = this.#read(statement.speaker, scope);
        const binding = this.#speakerPlace();
        this.#store(value, binding, "assignment", statement.speaker, "assignment");
        this.#add({
          ...this.#origin(statement, "assignment"),
          kind: "assign",
          binding,
          value,
          point: { site: this.#site(statement) },
        });
        return;
      }
      case "speakerDeclaration":
      case "functionDeclaration":
      case "labelStatement":
      case "breakStatement":
      case "continueStatement":
      case "exitStatement":
      case "endStatement":
        return;
      case "assignmentStatement":
        yield* compileChild(this.#assignment(statement, scope));
        return;
      case "expressionStatement":
        yield* compileChild(this.#expression(statement.expression, scope));
        return;
      case "ifStatement":
        yield* compileChild(this.#expression(statement.condition, scope));
        yield* compileChild(this.#block(statement.thenBlock, scope));
        if (statement.elseBlock === null) return;
        if (statement.elseBlock.kind === "ifStatement")
          yield* compileChild(this.#statement(statement.elseBlock, scope));
        else yield* compileChild(this.#block(statement.elseBlock, scope));
        return;
      case "whileStatement":
        yield* compileChild(this.#expression(statement.condition, scope));
        yield* compileChild(this.#block(statement.body, scope));
        return;
      case "repeatStatement":
        yield* compileChild(this.#expression(statement.count, scope));
        yield* compileChild(this.#block(statement.body, scope));
        return;
      case "forStatement":
        yield* compileChild(this.#loop(statement, scope));
        return;
      case "switchStatement": {
        const subject = yield* compileChild(this.#expression(statement.subject, scope));
        const tested = this.#plainVariable(statement.subject, scope);
        for (const switchCase of statement.cases) {
          if (switchCase.typeTest !== null && tested !== undefined)
            this.#test(
              tested,
              {
                kind: "type",
                type: typeTerm(switchCase.typeTest.type),
                negated: switchCase.typeTest.negated,
              },
              switchCase.typeTest,
            );
          for (const value of switchCase.values) {
            const place = yield* compileChild(this.#expression(value, scope));
            // The case's comparison has a result of its own; the case value stays an operand.
            const matched = this.#place(value, `@${value.span.start.offset}`, {
              kind: "value",
              node: "case",
            });
            this.#add({
              ...this.#origin(value, "condition"),
              kind: "operation",
              contract: { family: "comparison", name: "case" },
              receiver: null,
              arguments: [subject, place],
              named: [],
              result: matched,
            });
          }
          yield* compileChild(this.#block(switchCase.body, scope));
        }
        if (statement.defaultBlock !== null)
          yield* compileChild(this.#block(statement.defaultBlock, scope));
        return;
      }
      case "returnStatement": {
        const value =
          statement.value === null
            ? null
            : yield* compileChild(this.#expression(statement.value, scope));
        if (this.#function !== null)
          this.#add({
            ...this.#origin(statement, "return"),
            kind: "return",
            fn: this.#function,
            value,
          });
        return;
      }
      case "saveStatement": {
        const value = yield* compileChild(this.#expression(statement.value, scope));
        yield* compileChild(this.#expression(statement.key, scope));
        this.#add({
          ...this.#origin(statement.value, "saved value"),
          kind: "save",
          key: staticText(statement.key) ?? null,
          value,
        });
        return;
      }
      case "deleteStatement":
        yield* compileChild(this.#expression(statement.key, scope));
        return;
      case "gotoStatement":
      case "callFileStatement":
        if (statement.target.kind === "scriptTarget")
          yield* compileChild(this.#expression(statement.target.expression, scope));
        return;
      default:
        // A command: its operands are evaluated in order, and its blocks run later with the names visible here.
        for (const operand of statementExpressions(statement))
          yield* compileChild(this.#expression(operand, scope));
        this.#pendHandlers(statement, scope);
        return;
    }
  }

  #pendHandlers(
    node: Statement | Expression,
    scope: Scope,
    selfHandle: string | null = null,
  ): void {
    for (const block of handlerBlocks(node)) {
      const id = this.#handlerRegions.length;
      this.#handlerRegions.push({ id, site: this.#site(block), created: this.#region, selfHandle });
      this.#handlers.push({
        id,
        block,
        selfHandle,
        scope: scope.visibleAbove(this.#outer),
        file: this.#file,
      });
    }
  }

  *#loop(statement: ForStatement, scope: Scope): CompileTask<void> {
    const iterable = yield* compileChild(this.#expression(statement.iterable, scope));
    const loopScope = new Scope(scope);
    // The first variable's declaration is the `for` statement, a pair loop's value variable its own name.
    const binding = (name: Identifier, declaration: Spanned): PlaceId => {
      const place = this.#place(declaration, name.name, {
        kind: "binding",
        declared: "loop",
        name: name.name,
        written: null,
      });
      loopScope.declare(name.name, { kind: "binding", place, body: this.#body, keeps: null });
      return place;
    };
    // (a pair loop's sources stand at the iterable: a check its store into a variable owes is sited at its source, and
    // the value variable's name is no expression)
    const source = (name: Identifier, step: ProjectionStep, site: Spanned): PlaceId => {
      const target = this.#place(site, `${name.name}'s source`, {
        kind: "target",
        node: "forStatement",
      });
      this.#projection(iterable, step, target, statement.iterable, "loop variable");
      return target;
    };
    if (statement.valueVariable === null) {
      // A loop over a list or set copies each element, over a dict each key, over a range each number.
      const target = source(statement.variable, "iteration", statement.variable);
      const place = binding(statement.variable, statement);
      this.#store(target, place, "loop variable", statement.iterable, "loop variable");
    } else {
      // (the key is text, V30 §23: a source of its own that holds text, stored as any loop variable is)
      const text = this.#place(statement.iterable, `${statement.variable.name}'s source`, {
        kind: "target",
        node: "forStatement",
      });
      this.#has(text, { kind: "atom", name: "string" }, statement.iterable, "loop variable");
      const key = binding(statement.variable, statement);
      this.#store(text, key, "loop variable", statement.iterable, "loop variable");
      const target = source(statement.valueVariable, "entry", statement.iterable);
      const value = binding(statement.valueVariable, statement.valueVariable);
      this.#store(target, value, "loop variable", statement.iterable, "loop variable");
    }
    yield* compileChild(this.#statements(statement.body.statements, loopScope));
  }

  *#assignment(statement: AssignmentStatement, scope: Scope): CompileTask<void> {
    const target = statement.target;
    const compound = statement.operator !== "=";
    const role: Role = compound ? "compound assignment" : "assignment";
    if (target.kind === "identifier") {
      const entry = scope.resolve(target.name);
      const binding = entry?.kind === "binding" ? entry.place : undefined;
      const written = binding === undefined ? undefined : this.#places[binding]!.kind;
      const receiver =
        written?.kind === "binding" || written?.kind === "parameter" ? written.written : null;
      let value: PlaceId;
      if (compound) {
        // The current value is read before the written one is evaluated.
        const current = this.#read(target, scope);
        const operand = yield* compileChild(this.#expression(statement.value, scope));
        value = this.#compound(current, operand, statement);
      } else value = yield* compileChild(this.#expression(statement.value, scope, receiver));
      if (binding === undefined) return;
      // (the name pass refuses a write to a constant's name, so its value reaches no place, V30 §12)
      if (written?.kind === "binding" && written.constant === true) return;
      this.#store(value, binding, compound ? "compound" : "assignment", statement.value, role);
      this.#add({
        ...this.#origin(statement, role),
        kind: "assign",
        binding,
        value,
        point: { site: this.#site(statement) },
      });
      return;
    }
    const speaker = this.#speakerName(target.object, scope);
    if (target.kind === "propertyAccessExpression" && speaker !== undefined) {
      this.#speakerReceivers.add(unwrap(target.object));
      yield* compileChild(this.#expression(target.object, scope));
      let value: PlaceId;
      if (compound) {
        const current = this.#value(target, "target");
        this.#add({
          ...this.#origin(target, "read"),
          kind: "speakerRead",
          speaker,
          property: target.property.name,
          occurrence: current,
        });
        const operand = yield* compileChild(this.#expression(statement.value, scope));
        value = this.#compound(current, operand, statement);
      } else value = yield* compileChild(this.#expression(statement.value, scope));
      this.#add({
        ...this.#origin(statement.value, role),
        kind: "speakerStore",
        speaker,
        property: target.property.name,
        value,
        target: this.#site(target),
      });
      return;
    }
    // A store through an element or property reaches the place in its owner, and changes the root variable in place.
    const owner = yield* compileChild(this.#expression(target.object, scope));
    const step: ProjectionStep =
      target.kind === "indexExpression" ? "index" : { property: target.property.name };
    if (target.kind === "indexExpression")
      yield* compileChild(this.#expression(target.index, scope));
    const into = this.#value(target, "target");
    this.#projection(owner, step, into, target, role);
    let value: PlaceId;
    if (compound) {
      const operand = yield* compileChild(this.#expression(statement.value, scope));
      value = this.#compound(into, operand, statement);
    } else value = yield* compileChild(this.#expression(statement.value, scope));
    const how = compound ? "compound" : target.kind === "indexExpression" ? "element" : "property";
    if (enumUseOf(target.object) === undefined)
      this.#store(value, into, how, statement.value, role);
    this.#mutate(target.object, scope, statement);
  }

  /** Records the `mutate` of the root variable a store through `expression` changes in place, if it is one. */
  #mutate(expression: Expression, scope: Scope, at: Spanned): void {
    if (isBelowCopy(expression)) return;
    let node = unwrap(expression);
    while (node.kind === "propertyAccessExpression" || node.kind === "indexExpression")
      node = unwrap(node.object);
    if (node.kind !== "identifier") return;
    const entry = scope.resolve(node.name);
    if (entry?.kind !== "binding") return;
    this.#add({
      ...this.#origin(at, "assignment"),
      kind: "mutate",
      binding: entry.place,
      point: { site: this.#site(at) },
    });
  }

  /** The binding of a plain variable: the subject of a `test` constraint, which the graph records for no other. */
  #plainVariable(expression: Expression, scope: Scope): PlaceId | undefined {
    const node = unwrap(expression);
    if (node.kind !== "identifier") return undefined;
    const entry = scope.resolve(node.name);
    return entry?.kind === "binding" ? entry.place : undefined;
  }

  /**
   * The declared speaker an expression names: a speaker's name, `speaker` as the name pass resolved it under `as`, or
   * in a speaker's own block, or `null` for a `speaker` that may be any.
   */
  #speakerName(expression: Expression, scope: Scope): string | null | undefined {
    const node = unwrap(expression);
    if (node.kind !== "identifier") return undefined;
    const entry = scope.resolve(node.name);
    if (entry?.kind === "speaker") return entry.name;
    if (entry === undefined && node.name === "speaker")
      return this.#speakers.get(node) ?? this.#declaring?.name ?? null;
    return undefined;
  }

  /**
   * Walks an expression and returns its value place. `receiver` is the written type of the variable a load starts or
   * is assigned to, which declares the load's key (ADR 0021 §6.2); it reaches only a load that is the value itself.
   */
  #expression(
    expression: Expression,
    scope: Scope,
    receiver: TypeTerm | null = null,
  ): CompileTask<PlaceId> {
    const walk = this.#operands(expression, scope, receiver);
    return hasOwnSpeaker(expression) ? this.#within(expression, walk) : walk;
  }

  *#operands(
    expression: Expression,
    scope: Scope,
    receiver: TypeTerm | null,
  ): CompileTask<PlaceId> {
    switch (expression.kind) {
      case "booleanLiteral":
        return this.#literal(expression, "boolean");
      case "nullLiteral":
        return this.#literal(expression, "null");
      case "numberLiteral":
        return this.#literal(
          expression,
          expression.numericType === "integer" ? "integer" : "number",
        );
      case "durationLiteral":
        return this.#literal(expression, expression.calendar ? "calendarDuration" : "duration");
      case "regexLiteral":
        return this.#literal(expression, "regex");
      case "stringLiteral": {
        const place = this.#value(expression);
        for (const part of expression.parts)
          if (part.kind === "stringInterpolation") {
            const shown = yield* compileChild(this.#expression(part.expression, scope));
            this.#add({
              ...this.#origin(part.expression, "operand"),
              kind: "operation",
              contract: { family: "interpolation", name: "show" },
              receiver: null,
              arguments: [shown],
              named: [],
              result: place,
            });
          }
        this.#has(place, { kind: "atom", name: "string" }, expression, "operand");
        return place;
      }
      case "parenthesizedExpression": {
        const inner = yield* compileChild(this.#expression(expression.expression, scope, receiver));
        this.#values.set(expression, inner);
        return inner;
      }
      case "identifier":
        return this.#read(expression, scope);
      case "listLiteral":
      case "setLiteral": {
        const place = this.#value(expression);
        const kind = expression.kind === "listLiteral" ? "list" : "set";
        const cell = this.#place(expression, `${kind}@${expression.span.start.offset}[]`, {
          kind: "cell",
          owner: place,
          step: "element",
        });
        this.#has(place, { kind, element: { kind: "ref", place: cell } }, expression, "operand");
        for (const element of expression.elements) {
          const value = yield* compileChild(this.#expression(element, scope));
          this.#store(value, cell, "element", element, "element");
        }
        return place;
      }
      case "dictLiteral": {
        const place = this.#value(expression);
        const cell = this.#place(expression, `dict@${expression.span.start.offset}{}`, {
          kind: "cell",
          owner: place,
          step: "entry",
        });
        this.#has(
          place,
          { kind: "dict", element: { kind: "ref", place: cell } },
          expression,
          "operand",
        );
        for (const entry of expression.entries) {
          yield* compileChild(this.#expression(entry.key, scope));
          const value = yield* compileChild(this.#expression(entry.value, scope));
          this.#store(value, cell, "entry", entry.value, "entry");
        }
        return place;
      }
      case "objectLiteral": {
        const place = this.#value(expression);
        const properties: { readonly name: string; readonly type: TypeTerm }[] = [];
        for (const property of expression.properties) {
          const value = yield* compileChild(this.#expression(property.value, scope));
          const cell = this.#place(
            property,
            `@${expression.span.start.offset}.${property.name.name}`,
            { kind: "property", owner: place, name: property.name.name },
          );
          this.#store(value, cell, "property", property.value, "property");
          properties.push({ name: property.name.name, type: { kind: "ref", place: cell } });
        }
        this.#has(place, { kind: "object", properties }, expression, "operand");
        return place;
      }
      case "propertyAccessExpression": {
        const name = expression.property.name;
        const speaker = this.#speakerName(expression.object, scope);
        if (speaker != null && !isCalledProperty(name)) {
          this.#speakerReceivers.add(unwrap(expression.object));
          yield* compileChild(this.#expression(expression.object, scope));
          const place = this.#value(expression, "target");
          this.#add({
            ...this.#origin(expression, "read"),
            kind: "speakerRead",
            speaker,
            property: name,
            occurrence: place,
            ...(this.#declaring === null ||
            this.#declaring.name !== speaker ||
            this.#declaring.properties.has(name)
              ? {}
              : { later: true }),
          });
          return place;
        }
        const object = unwrap(expression.object);
        if (
          object.kind === "identifier" &&
          object.name === "playerProfile" &&
          scope.resolve("playerProfile") === undefined
        )
          return this.#operation(
            { family: "speakerField", name },
            null,
            [],
            [],
            expression,
            "read",
          );
        const owner = yield* compileChild(this.#expression(expression.object, scope));
        const place = this.#value(expression, "target");
        this.#projection(owner, { property: name }, place, expression, "read");
        return place;
      }
      case "indexExpression": {
        const owner = yield* compileChild(this.#expression(expression.object, scope));
        yield* compileChild(this.#expression(expression.index, scope));
        const place = this.#value(expression, "target");
        this.#projection(owner, "index", place, expression, "read");
        return place;
      }
      case "callExpression":
        return yield* compileChild(this.#call(expression, scope));
      case "unaryExpression": {
        const operand = yield* compileChild(this.#expression(expression.operand, scope));
        return this.#operation(
          { family: expression.operator === "not" ? "logic" : "unary", name: expression.operator },
          null,
          [operand],
          [],
          expression,
        );
      }
      case "binaryExpression":
        return yield* compileChild(this.#binary(expression, scope));
      case "typeTestExpression": {
        const value = yield* compileChild(this.#expression(expression.value, scope));
        const shape = conditionShape(expression);
        const tested = shape.kind === "type" ? this.#plainVariable(shape.tested, scope) : undefined;
        if (tested !== undefined)
          this.#test(
            tested,
            { kind: "type", type: typeTerm(expression.type), negated: expression.negated },
            expression,
          );
        return this.#operation(
          { family: "typeTest", name: expression.negated ? "is not" : "is" },
          null,
          [value],
          [],
          expression,
        );
      }
      case "rangeExpression": {
        const start = yield* compileChild(this.#expression(expression.start, scope));
        const end = yield* compileChild(this.#expression(expression.end, scope));
        return this.#operation(
          { family: "range", name: expression.inclusive ? "..=" : ".." },
          null,
          [start, end],
          [],
          expression,
        );
      }
      case "unitExpression": {
        const operand = yield* compileChild(this.#expression(expression.operand, scope));
        return this.#operation(
          { family: "unit", name: `${expression.calendar ? "calendar " : ""}${expression.unit}` },
          null,
          [operand],
          [],
          expression,
        );
      }
      case "angleExpression": {
        const operand = yield* compileChild(this.#expression(expression.operand, scope));
        return this.#operation(
          { family: "angle", name: expression.unit },
          null,
          [operand],
          [],
          expression,
        );
      }
      case "loadExpression": {
        yield* compileChild(this.#expression(expression.key, scope));
        const key = staticText(expression.key) ?? null;
        const fallback =
          expression.defaultValue === null
            ? null
            : yield* compileChild(this.#expression(expression.defaultValue, scope));
        const view = this.#place(expression, `load@${expression.span.start.offset}`, {
          kind: "loadView",
          key,
        });
        const result = this.#value(expression);
        this.#add({
          ...this.#origin(expression, "load"),
          kind: "load",
          key,
          view,
          receiver,
          fallback,
          result,
        });
        return result;
      }
      case "interactionExpression":
        return yield* compileChild(this.#interaction(expression, scope));
      case "tagQueryExpression": {
        const operands: PlaceId[] = [];
        for (const operand of expressionChildren(expression))
          operands.push(yield* compileChild(this.#expression(operand, scope)));
        return this.#operation(
          { family: "tagQuery", name: `${expression.catalog}.${expression.select}` },
          null,
          operands,
          [],
          expression,
        );
      }
      case "sayExpression": {
        const operands: PlaceId[] = [];
        for (const operand of sayOperands(expression))
          operands.push(yield* compileChild(this.#expression(operand, scope)));
        return this.#operation({ family: "say", name: "say" }, null, operands, [], expression);
      }
      case "showButtonExpression": {
        const label = yield* compileChild(this.#expression(expression.label, scope));
        const named: NamedPlace[] = [];
        for (const option of showButtonOptions(expression))
          named.push({
            name: option.name,
            value: yield* compileChild(this.#expression(option.value, scope)),
          });
        return this.#operation(
          { family: "showButton", name: "showButton" },
          null,
          [label],
          named,
          expression,
        );
      }
      case "showPopupExpression": {
        const named: NamedPlace[] = [];
        for (const argument of expression.arguments)
          named.push({
            name: argument.kind === "namedArgument" ? argument.name.name : "",
            value: yield* compileChild(this.#expression(argument.value, scope)),
          });
        return this.#operation({ family: "popup", name: "showPopup" }, null, [], named, expression);
      }
      case "importTextExpression": {
        const named: NamedPlace[] = [];
        for (const argument of expression.arguments)
          named.push({
            name: argument.kind === "namedArgument" ? argument.name.name : "",
            value: yield* compileChild(this.#expression(argument.value, scope)),
          });
        return this.#operation(
          { family: "interaction", name: "importText" },
          null,
          [],
          named,
          expression,
        );
      }
      case "timerExpression": {
        const operands: PlaceId[] = [];
        for (const operand of timerOperands(expression))
          operands.push(yield* compileChild(this.#expression(operand, scope)));
        this.#pendHandlers(expression, scope);
        return this.#operation(
          { family: "timer", name: expression.form },
          null,
          operands,
          [],
          expression,
        );
      }
      case "playMediaExpression": {
        const operands: PlaceId[] = [];
        for (const operand of mediaOperands(expression))
          operands.push(yield* compileChild(this.#expression(operand, scope)));
        const own = this.#selfHandle?.play === expression ? this.#selfHandle.name : null;
        this.#pendHandlers(expression, scope, own);
        return this.#operation(
          { family: "media", name: expression.media },
          null,
          operands,
          [],
          expression,
        );
      }
      case "showCameraExpression":
        return this.#operation({ family: "camera", name: "showCamera" }, null, [], [], expression);
      case "showPermanentButtonExpression": {
        const text = yield* compileChild(this.#expression(expression.text, scope));
        this.#pendHandlers(expression, scope);
        return this.#operation(
          { family: "showButton", name: "showPermanentButton" },
          null,
          [text],
          [],
          expression,
        );
      }
    }
  }

  #literal(expression: Expression, name: ValueKind): PlaceId {
    const place = this.#value(expression);
    this.#has(place, { kind: "atom", name }, expression, "operand");
    return place;
  }

  #read(expression: Identifier, scope: Scope): PlaceId {
    const place = this.#value(expression);
    const entry = scope.resolve(expression.name);
    if (entry?.kind === "binding") {
      if (entry.switch !== undefined) this.#switchReads.set(expression, entry.switch);
      this.#add({
        ...this.#origin(expression, "read"),
        kind: "read",
        binding: entry.place,
        occurrence: place,
        point: { site: this.#site(expression) },
      });
      if (entry.keeps !== null && (entry.body === null || entry.body === this.#body))
        this.#add({
          ...this.#origin(expression, "read"),
          kind: "knownValue",
          occurrence: place,
          initializer: entry.keeps,
        });
      return place;
    }
    if (entry?.kind === "speaker" || (entry === undefined && expression.name === "speaker")) {
      if (!this.#speakerReceivers.has(expression)) this.#speakerValues = true;
      const name = this.#speakerName(expression, scope);
      if (name == null) {
        // (a receiver too: which speakers it may be is the analysis's answer, as for any variable)
        this.#speakerValues = true;
        this.#add({
          ...this.#origin(expression, "read"),
          kind: "read",
          binding: this.#speakerPlace(),
          occurrence: place,
          point: { site: this.#site(expression) },
          ...(this.#message === null ? {} : { message: this.#site(this.#message) }),
        });
        return place;
      }
      this.#has(
        place,
        { kind: "atom", name: "speaker", ...(name == null ? {} : { speaker: name }) },
        expression,
        "read",
      );
      return place;
    }
    if (entry?.kind === "function") return place;
    const builtIn = BUILT_IN_VALUES.get(expression.name);
    if (builtIn !== undefined) {
      this.#has(place, { kind: "atom", name: builtIn }, expression, "read");
      return place;
    }
    this.#has(place, { kind: "dynamic", why: "host" }, expression, "read");
    return place;
  }

  *#binary(
    expression: Extract<Expression, { kind: "binaryExpression" }>,
    scope: Scope,
  ): CompileTask<PlaceId> {
    if (expression.operator === "otherwise") {
      const left = yield* compileChild(this.#expression(expression.left, scope));
      const right = yield* compileChild(this.#expression(expression.right, scope));
      const result = this.#value(expression);
      this.#add({ ...this.#origin(expression, "operand"), kind: "fallback", left, right, result });
      return result;
    }
    const left = yield* compileChild(this.#expression(expression.left, scope));
    const right = yield* compileChild(this.#expression(expression.right, scope));
    const logic = expression.operator === "and" || expression.operator === "or";
    const comparison = ["==", "!=", "<", "<=", ">", ">="].includes(expression.operator);
    const shape = conditionShape(expression);
    if (shape.kind === "null") {
      const tested = this.#plainVariable(shape.tested, scope);
      if (tested !== undefined)
        this.#test(tested, { kind: "null", negated: shape.negated }, expression);
    }
    return this.#operation(
      {
        family: logic ? "logic" : comparison ? "comparison" : "operator",
        name: expression.operator,
      },
      null,
      [left, right],
      [],
      expression,
    );
  }

  *#call(expression: CallExpression, scope: Scope): CompileTask<PlaceId> {
    const callee = unwrap(expression.callee);
    if (isTakePhotoCall(expression)) {
      const args = yield* compileChild(this.#arguments(expression, scope));
      return this.#operation(
        { family: "capture", name: "takePhoto" },
        null,
        args.positional,
        args.named,
        expression,
      );
    }
    if (isAskImageCall(expression)) {
      // The options of the question's mode are evaluated first, as for `say`.
      const presentation: NamedPlace[] =
        expression.presentation === undefined
          ? []
          : [
              {
                name: "presentation",
                value: yield* compileChild(this.#expression(expression.presentation, scope)),
              },
            ];
      const args = yield* compileChild(this.#arguments(expression, scope));
      return this.#operation(
        { family: "interaction", name: "askImage" },
        null,
        args.positional,
        [...presentation, ...args.named],
        expression,
        "operand",
        imageEvidence(expression),
      );
    }
    if (callee.kind === "identifier") {
      const entry = scope.resolve(callee.name);
      if (entry?.kind === "function") {
        const args = yield* compileChild(this.#arguments(expression, scope));
        const result = this.#value(expression);
        this.#add({
          ...this.#origin(expression, "call"),
          kind: "call",
          fn: entry.id,
          arguments: args.positional,
          named: args.named,
          result,
        });
        return result;
      }
      const args = yield* compileChild(this.#arguments(expression, scope));
      if (entry === undefined && this.#builtins.has(callee.name)) {
        const family = builtinFamily(callee.name);
        return this.#operation(
          { family, name: callee.name },
          null,
          args.positional,
          args.named,
          expression,
        );
      }
      const place = this.#value(expression);
      this.#has(place, { kind: "dynamic", why: "unknown callee" }, expression, "call");
      return place;
    }
    if (callee.kind !== "propertyAccessExpression") {
      yield* compileChild(this.#expression(callee, scope));
      yield* compileChild(this.#arguments(expression, scope));
      const place = this.#value(expression);
      this.#has(place, { kind: "dynamic", why: "unknown callee" }, expression, "call");
      return place;
    }
    const method = callee.property.name;
    const speaker = this.#speakerName(callee.object, scope);
    if (method === "copyFrom" && speaker === PLAYER) {
      this.#speakerReceivers.add(unwrap(callee.object));
      yield* compileChild(this.#expression(callee.object, scope));
      yield* compileChild(this.#arguments(expression, scope));
      const result = this.#value(expression);
      this.#has(result, { kind: "atom", name: "null" }, expression, "call");
      this.#playerProfileFields(expression, "assignment");
      return result;
    }
    const receiver = yield* compileChild(this.#expression(callee.object, scope));
    const positional = expression.arguments.filter(
      (argument) => argument.kind === "positionalArgument",
    );
    const defaultArgument = expression.arguments.find(
      (argument) => argument.kind === "namedArgument" && argument.name.name === "default",
    );
    if (
      (method === "add" || method === "addAll") &&
      positional.length === 1 &&
      expression.arguments.length === 1
    ) {
      const value = yield* compileChild(this.#expression(positional[0]!.value, scope));
      const target = this.#place(expression, `${label(callee.object)}[]`, {
        kind: "target",
        node: "callExpression",
      });
      this.#projection(receiver, "element", target, expression, "element");
      const how = method === "add" ? "element" : "elements";
      if (!isBelowCopy(callee.object)) this.#store(value, target, how, positional[0]!.value, how);
      this.#mutate(callee.object, scope, expression);
      const result = this.#value(expression);
      this.#has(result, { kind: "atom", name: "null" }, expression, "call");
      return result;
    }
    if (
      method === "get" &&
      defaultArgument !== undefined &&
      positional.length === 1 &&
      expression.arguments.length === 2
    ) {
      // The default runs last, only when the call needs it.
      const key = yield* compileChild(this.#expression(positional[0]!.value, scope));
      const fallback = yield* compileChild(this.#expression(defaultArgument.value, scope));
      const result = this.#value(expression);
      this.#add({
        ...this.#origin(expression, "default"),
        kind: "get",
        receiver,
        key,
        fallback,
        result,
      });
      return result;
    }
    const args = yield* compileChild(this.#arguments(expression, scope));
    if (changesCollection(method)) this.#mutate(callee.object, scope, expression);
    return this.#operation(
      { family: "method", name: method },
      receiver,
      args.positional,
      args.named,
      expression,
    );
  }

  /** The arguments of a call as they are evaluated: positional and named in written order; a lazy `default:` last. */
  *#arguments(
    expression: CallExpression,
    scope: Scope,
  ): CompileTask<{ readonly positional: PlaceId[]; readonly named: NamedPlace[] }> {
    const positional: PlaceId[] = [];
    const named: NamedPlace[] = [];
    // Only a `default:` that runs when the call needs it comes last.
    const lazy = lazyDefaultArgument(expression)?.argument;
    const ordered = [
      ...expression.arguments.filter((argument) => argument !== lazy),
      ...(lazy === undefined ? [] : [lazy]),
    ];
    for (const argument of ordered) {
      const value = yield* compileChild(this.#expression(argument.value, scope));
      if (argument.kind === "positionalArgument") positional.push(value);
      else named.push({ name: argument.name.name, value });
    }
    return { positional, named };
  }

  *#interaction(expression: InteractionExpression, scope: Scope): CompileTask<PlaceId> {
    // The options of the question's mode are evaluated first, as for `say`; then the options of `askChoice`, each
    // the value of its expression (a label written before `:` is evidence, not source); then the other operands.
    const named: NamedPlace[] = [];
    if (expression.presentation !== null)
      named.push({
        name: "presentation",
        value: yield* compileChild(this.#expression(expression.presentation, scope)),
      });
    const options: PlaceId[] = [];
    for (const option of expression.options)
      options.push(yield* compileChild(this.#expression(option.expression, scope)));
    for (const operand of askOperands(expression)) {
      if (operand === expression.presentation) continue;
      const argument = namedAskArguments(expression).find(
        (candidate) => candidate.value === operand,
      );
      named.push({
        name:
          argument?.name ??
          (operand === expression.question
            ? "message"
            : operand === expression.hint
              ? "hint"
              : operand === expression.prefill
                ? "prefill"
                : "operand"),
        value: yield* compileChild(this.#expression(operand, scope)),
      });
    }
    return this.#operation(
      { family: "interaction", name: expression.interactionKind },
      null,
      options,
      named,
      expression,
      "operand",
      interactionEvidence(
        expression,
        (node) => this.#placeOf(node),
        expression.interactionKind === "form" && this.#asksToggleDict(expression),
      ),
    );
  }

  #asksToggleDict(ask: InteractionExpression): boolean {
    let asks = this.#toggleDicts.get(this.#file);
    if (asks === undefined)
      this.#toggleDicts.set(this.#file, (asks = toggleDictAsks(this.#programs[this.#file]!)));
    return asks.has(ask);
  }
}

function builtinFamily(name: string): ContractRef["family"] {
  if (isRandomFunction(name)) return "random";
  if (isNumericFunction(name)) return "numeric";
  if (isConversion(name)) return "conversion";
  if (isClockFunction(name)) return "clock";
  if (isListFunction(name)) return "listFunction";
  return "builtin";
}

/**
 * Whether a place stands in a copy of an enum's data that no variable holds: a change there is lost with the copy
 * (V30 §16), so it is no store of the constant that the copy has its data from.
 */
function isBelowCopy(place: Expression): boolean {
  return enumUseOf(place)?.method !== undefined;
}

/** The spelling of a receiver for a label, or its site. */
function label(expression: Expression): string {
  // A loop, not a descent: a receiver may be a property path of any length.
  const properties: string[] = [];
  let node = unwrap(expression);
  while (node.kind === "propertyAccessExpression") {
    properties.push(node.property.name);
    node = unwrap(node.object);
  }
  const base = node.kind === "identifier" ? node.name : `@${node.span.start.offset}`;
  return [base, ...properties.reverse()].join(".");
}

/**
 * The term a written annotation names, a collection type a union repeats once (`repeatedCollections`). A compile task:
 * an annotation nests as deep as it is written.
 */
export function typeTerm(annotation: TypeAnnotation): TypeTerm {
  return runCompileTask(typeTermTask(annotation, repeatedCollections(annotation)));
}

function* typeTermTask(
  annotation: TypeAnnotation,
  repeated: ReadonlySet<TypeAnnotation>,
): CompileTask<TypeTerm> {
  switch (annotation.kind) {
    case "namedType":
      switch (annotation.name) {
        case "list":
        case "set":
        case "dict":
          return { kind: annotation.name, element: { kind: "dynamic", why: "unwritten parts" } };
        case "object":
          return { kind: "object", properties: null };
        default:
          return { kind: "atom", name: annotation.name };
      }
    case "listType":
    case "setType":
    case "dictType":
      return {
        kind:
          annotation.kind === "listType" ? "list" : annotation.kind === "setType" ? "set" : "dict",
        element: yield* compileChild(typeTermTask(annotation.element, repeated)),
      };
    case "optionalType":
      // (`T | T?` adds only `null`)
      if (repeated.has(annotation.value)) return { kind: "atom", name: "null" };
      return {
        kind: "union",
        members: [
          yield* compileChild(typeTermTask(annotation.value, repeated)),
          { kind: "atom", name: "null" },
        ],
      };
    case "unionType": {
      const members: TypeTerm[] = [];
      for (const member of annotation.members)
        if (!repeated.has(member))
          members.push(yield* compileChild(typeTermTask(member, repeated)));
      return members.length === 1 ? members[0]! : { kind: "union", members };
    }
  }
}
