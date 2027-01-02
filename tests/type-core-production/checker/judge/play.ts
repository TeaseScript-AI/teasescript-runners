/** One play of a project by the rules, from the parser's tree itself: its scopes, its lines, its calls and its interrupts. */
import type {
  Block,
  Expression,
  FunctionDeclaration,
  MediaParts,
  Statement,
  TransferTarget,
  TypeAnnotation,
} from "../../../../src/ast.js";
import type { SourceSpan } from "../../../../src/source.js";
import { type Fate, Lost, type Typed } from "./answers.js";
import { kindText } from "./built-ins.js";
import { Expressions } from "./expressions.js";
import type { IsKindTest } from "./kind-tests.js";
import type { Landings } from "./landings.js";
import type { File, Names, Routine, Variable } from "./names.js";
import { partsOf, type PlaceName, type Places, type Position } from "./places.js";
import { positionOf, resultOf } from "./shown-kinds.js";
import { Ended, JumpToFile, JumpToLabel, NotTaken, Over, Stop, type Why } from "./stops.js";
import { copied, type HandleValue, type SpeakerValue, type Value } from "./values.js";

/** What holds for every play of a project. */
export interface Story {
  readonly names: Names;
  readonly landings: Landings;
  readonly isKindTest: IsKindTest;
  readonly places: Places;
  readonly typed: Typed;
  readonly globals: ReadonlyMap<string, Value>;
  readonly hostFunctions: ReadonlyMap<string, Value>;
  readonly storage: ReadonlyMap<string, Value>;
  /** What each call was seen to bring for each argument, by its place and the kind of call that it is made in. */
  readonly brought: Map<string, Map<number, Brought>>;
}

interface Brought {
  /** A value of each kind but `null`. */
  readonly kinds: Map<string, Value>;
  /** Whether a play that can happen brought it, or only one that no answer brings. */
  isNullPlayed: boolean;
  isPlayed: boolean;
}
/** A variable of one run of its block. */
export interface Cell {
  /** Undefined until its `let` has run. */
  value: Value | undefined;
  /** The written type of its source, where it is a copy of a variable with one (rule 10). */
  carried: TypeAnnotation | null;
}
export interface Env {
  readonly cells: Map<Variable, Cell>;
  readonly outer: Env | null;
  readonly call: Frame;
}
/** One call of a function, or one entry of a file. */
export interface Frame {
  readonly routine: Routine | null;
  readonly file: number;
  /** What types the arguments have, which of them are null and which are left out. */
  readonly kind: string;
}
type Signal =
  { readonly kind: "break" | "continue" } | { readonly kind: "return"; readonly value: Value };

interface Shown {
  readonly block: Block;
  readonly env: Env;
  readonly caption: string | null;
  readonly handle: HandleValue;
  readonly isHigh: boolean;
  readonly isOnce: boolean;
  readonly isPersistent: boolean;
  /** When it is due, on the clock of a play that follows one of the engine. */
  at: number | null;
  readonly every: number | null;
}
const MOST_STEPS = 4000;
const MOST_DEPTH = 60;
const MOST_INTERRUPTS = 4;

export class Play {
  readonly story: Story;
  readonly fate: Fate;
  /** The lines that the play came to, as `file:line`. */
  readonly came = new Set<string>();
  readonly says: string[] = [];
  /** The lines that showed a value that is not there (rule 9). */
  readonly empties = new Set<string>();
  readonly storage: Map<string, { readonly value: Value; readonly isOwn: boolean }>;
  readonly speakers = new Map<string, SpeakerValue>();
  readonly globals = new Map<Variable, Cell>();
  speaker: SpeakerValue | null = null;
  file = 0;
  /** Where the value of the last call was given back. */
  lastReturn: Position | null = null;
  #shown: Shown[] = [];
  #steps = 0;
  #depth = 0;
  #level = 0;
  #interrupts = 0;
  #worked = false;
  #clock = 0;
  readonly #queue: Shown[] = [];
  readonly #busy = new Set<Shown>();
  readonly #expressions: Expressions;

  constructor(story: Story, fate: Fate) {
    this.story = story;
    this.fate = fate;
    this.storage = new Map(
      [...story.storage].map(([key, value]) => [key, { value, isOwn: false }]),
    );
    this.#expressions = new Expressions(this);
  }

  /** Plays to the end. Gives where it stops with an error, or null. */
  run(): { readonly stop: Stop | null; readonly isCut: boolean } {
    try {
      this.#starts();
      this.#story();
      return { stop: null, isCut: false };
    } catch (error) {
      if (error instanceof Stop) return { stop: error, isCut: false };
      if (error instanceof Over) return { stop: null, isCut: error.isCut };
      if (error instanceof RangeError) return { stop: null, isCut: true };
      throw error;
    }
  }
  /** What stands ready before the first line: the speakers and the globals. */
  #starts(): void {
    this.speakers.set("player", { kind: "speaker", name: "player", fields: new Map() });
    for (const { program } of this.story.names.files)
      for (const statement of program.statements)
        if (statement.kind === "speakerDeclaration")
          this.speakers.set(statement.name.name, {
            kind: "speaker",
            name: statement.name.name,
            fields: new Map(),
          });
    for (const file of this.story.names.files) {
      this.file = file.number;
      const env = this.#envOf(file);
      for (const statement of file.program.statements)
        if (statement.kind === "speakerDeclaration") {
          const own = this.speakers.get(statement.name.name)!;
          const outer = this.speaker;
          this.speaker = own;
          for (const { name, value } of statement.properties)
            own.fields.set(name.name, copied(this.value(value, env)));
          this.speaker = outer;
        } else if (statement.kind === "globalStatement") {
          const own = this.story.names.globals.get(statement.name.name)!;
          this.globals.set(own, newCell());
          this.declare(own, statement.initial, env, statement);
        }
    }
  }
  #envOf(file: File): Env {
    const cells = new Map([...file.variables.values()].map((own) => [own, newCell()]));
    return { cells, outer: null, call: { routine: null, file: file.number, kind: "" } };
  }

  /** The files one after another, from the first one on. */
  #story(): void {
    let file = 0;
    for (;;) {
      try {
        this.#entry(file);
        return;
      } catch (error) {
        if (error instanceof Ended) return;
        if (!(error instanceof JumpToFile)) throw error;
        this.#leave();
        ({ file } = error);
      }
    }
  }
  /** One entry of a file, from its top, with its labels. */
  #entry(number: number): void {
    const file = this.story.names.files[number]!;
    const env = this.#envOf(file);
    const { statements } = file.program;
    let at = 0;
    while (at < statements.length) {
      this.file = number;
      try {
        for (; at < statements.length; at += 1) this.#line(statements[at]!, env);
      } catch (error) {
        if (!(error instanceof JumpToLabel)) throw error;
        const { label } = error;
        const next = statements.findIndex(
          (each) => each.kind === "labelStatement" && each.name.name === label.name,
        );
        if (next < 0) throw new NotTaken("a label that is not in the file");
        this.#leave();
        this.#level = 0;
        at = next;
      }
    }
    const last = statements.at(-1);
    const isPlayed = statements.some(({ kind }) => !DECLARATIONS.has(kind));
    if (last !== undefined && isPlayed) this.fail(last, "ending", "the file has no end");
  }
  /** What was shown for this entry of a file goes with it. */
  #leave(): void {
    this.#shown = this.#shown.filter(({ isPersistent }) => isPersistent);
    this.#queue.length = 0;
  }

  fail(at: { readonly span: SourceSpan }, why: Why, text: string): never {
    throw new Stop(why, this.file, at.span, text);
  }
  position = (at: { readonly span: SourceSpan }): Position => positionOf(this.file, at);
  value = (expression: Expression, env: Env): Value => this.#expressions.value(expression, env);

  cellOf(own: Variable, env: Env): Cell | undefined {
    for (let at: Env | null = env; at !== null; at = at.outer) {
      const cell = at.cells.get(own);
      if (cell !== undefined) return cell;
    }
    return this.globals.get(own);
  }
  placeOf = (own: Variable, env: Env): PlaceName => ({
    id: own.id,
    call: own.routine === null ? "" : callOf(own.routine, env).kind,
  });

  /**
   * A value goes into a place: does it fit the one kind of that place? `from` is where a call gave it back, and `made`
   * where the place stands in the text, where that is not the line that fills it.
   */
  hold(
    place: PlaceName,
    path: string,
    value: Value,
    at: { readonly span: SourceSpan },
    written: TypeAnnotation | null,
    standing: Value,
    from: Position | null = null,
    made: Position | null = null,
  ): void {
    const { places } = this.story;
    const position = this.position(at);
    const own =
      made ?? (from === null ? position : { ...position, from: from.file * 2 ** 32 + from.offset });
    if (written === null) places.bring(place, path, value, own, this.fate);
    const misfit = places.misfit(place, path, value, written, standing);
    if (misfit !== null)
      this.fail(
        at,
        value === null ? "null" : "place",
        `${kindText(value)} goes into a place that holds ${misfit.kind ?? "its written type"}`,
      );
  }

  /** `let`, `global`, a parameter and a loop's variable: a fresh place with its first value. */
  declare(
    own: Variable,
    source: Expression | Value,
    env: Env,
    at: { readonly span: SourceSpan },
  ): void {
    const isExpression = isNode(source);
    const before = this.lastReturn;
    this.lastReturn = null;
    const value = isExpression ? this.value(source, env) : source;
    const from = this.lastReturn;
    this.lastReturn = before;
    const cell = this.cellOf(own, env) ?? newCell();
    if (this.cellOf(own, env) === undefined) env.cells.set(own, cell);
    cell.carried = isExpression ? this.#expressions.writtenOf(source, env) : null;
    const fresh = copied(value);
    const isCall = isExpression && source.kind === "callExpression";
    const type = own.written ?? cell.carried;
    this.hold(this.placeOf(own, env), "", fresh, at, type, null, isCall ? from : null);
    cell.value = fresh;
  }

  #step(): void {
    this.#steps += 1;
    if (this.#steps > MOST_STEPS) throw new Over(true);
  }
  block(block: Block, env: Env): Signal | null {
    const inner: Env = { cells: new Map(), outer: env, call: env.call };
    for (const statement of block.statements) {
      const signal = this.#line(statement, inner);
      if (signal !== null) return signal;
    }
    return null;
  }
  #line(statement: Statement, env: Env): Signal | null {
    this.#step();
    this.came.add(`${this.file}:${statement.span.start.line + 1}`);
    const signal = this.#statement(statement, env);
    if (this.#worked) {
      this.#worked = false;
      this.wait(null, 0);
    }
    return signal;
  }
  works(): void {
    this.#worked = true;
  }

  #statement(statement: Statement, env: Env): Signal | null {
    switch (statement.kind) {
      case "functionDeclaration":
      case "speakerDeclaration":
      case "labelStatement":
        return null;
      case "letStatement": {
        const own = this.story.names.made.get(statement.name)!;
        const { initializer } = statement;
        // (the blocks of `let music = playAudio async … { … }` see `music` itself)
        if (own.routine !== null || !env.cells.has(own))
          if (this.cellOf(own, env) === undefined) env.cells.set(own, newCell());
        this.declare(own, initializer, env, statement);
        return null;
      }
      case "globalStatement":
        return statement.assignment === null ? null : this.#statement(statement.assignment, env);
      case "assignmentStatement":
        this.#expressions.assign(statement, env);
        return null;
      case "expressionStatement":
        this.value(statement.expression, env);
        return null;
      case "sayStatement":
      case "showButtonStatement":
      case "showPopupStatement":
      case "timerStatement":
      case "playMediaStatement":
      case "showPermanentButtonStatement":
      case "showCameraStatement":
        this.#expressions.command(statement, env);
        return null;
      case "waitStatement":
        this.wait(null, this.#expressions.lengthOf(statement.duration, statement.unit, env));
        return null;
      case "showImageStatement": {
        const image = this.value(statement.image, env);
        if (image !== null && typeof image !== "string")
          this.fail(statement, "kind", `${kindText(image)} is no image`);
        return null;
      }
      case "exportTextStatement": {
        this.#expressions.texts(statement.arguments, env, statement);
        this.wait(null, null);
        return null;
      }
      case "hideImageStatement":
      case "hideCameraStatement":
        return null;
      case "stopAudioStatement":
        this.#shown = this.#shown.filter(({ handle }) => handle.kind !== "media");
        return null;
      case "saveStatement": {
        const value = copied(this.value(statement.value, env));
        const key = this.#expressions.text(statement.key, env);
        if (value === null) this.storage.delete(key);
        else this.storage.set(key, { value, isOwn: true });
        return null;
      }
      case "deleteStatement":
        this.storage.delete(this.#expressions.text(statement.key, env));
        return null;
      case "speakerSetterStatement":
        this.speaker = this.speakers.get(statement.speaker.name) ?? null;
        return null;
      case "exitStatement":
        throw new Over(false);
      case "endStatement":
        throw new Ended();
      case "gotoStatement":
        return this.#goto(statement.target, env);
      case "callFileStatement":
        this.#callFile(statement.target, env);
        return null;
      case "ifStatement": {
        const { condition, thenBlock, elseBlock } = statement;
        if (this.#expressions.isTrue(condition, env)) return this.block(thenBlock, env);
        if (elseBlock === null) return null;
        return elseBlock.kind === "block" ? this.block(elseBlock, env) : this.#line(elseBlock, env);
      }
      case "switchStatement":
        return this.#switch(statement, env);
      case "whileStatement":
        while (this.#expressions.isTrue(statement.condition, env)) {
          this.#step();
          const signal = this.block(statement.body, env);
          if (signal?.kind === "break") break;
          if (signal?.kind === "return") return signal;
        }
        return null;
      case "repeatStatement": {
        const count = this.#expressions.whole(statement.count, env);
        for (let i = 0; i < count; i += 1) {
          this.#step();
          const signal = this.block(statement.body, env);
          if (signal?.kind === "break") break;
          if (signal?.kind === "return") return signal;
        }
        return null;
      }
      case "forStatement":
        return this.#for(statement, env);
      case "breakStatement":
        return { kind: "break" };
      case "continueStatement":
        return { kind: "continue" };
      case "returnStatement":
        return this.#return(statement, env);
    }
  }
  #return(statement: Extract<Statement, { kind: "returnStatement" }>, env: Env): Signal {
    const before = this.lastReturn;
    this.lastReturn = null;
    const value = statement.value === null ? null : copied(this.value(statement.value, env));
    const from = this.lastReturn;
    this.lastReturn = before;
    const { routine } = env.call;
    if (routine !== null) {
      const place = { id: resultOf(routine), call: env.call.kind };
      const written = routine.declaration.returnTypeAnnotation;
      const isCall = statement.value?.kind === "callExpression";
      this.hold(place, "", value, statement, written, null, isCall ? from : null);
    }
    this.lastReturn = this.position(statement);
    return { kind: "return", value };
  }
  #switch(statement: Extract<Statement, { kind: "switchStatement" }>, env: Env): Signal | null {
    const subject = this.#expressions.tested(statement.subject, env);
    for (const own of statement.cases) {
      const isOwn =
        own.typeTest === null
          ? own.values.some((value) => this.#expressions.isCase(subject, value, env))
          : this.#expressions.isOf(subject, own.typeTest.type) !== own.typeTest.negated;
      // (a case on a value is no test on the kind, so what stands in it counts for its kinds also where none comes)
      const isTurned = own.typeTest === null && !isOwn && this.fate.chooseForced(2) === 1;
      if (isOwn || isTurned) return this.block(own.body, env);
    }
    return statement.defaultBlock === null ? null : this.block(statement.defaultBlock, env);
  }
  #for(statement: Extract<Statement, { kind: "forStatement" }>, env: Env): Signal | null {
    const rounds = this.#expressions.rounds(statement, env);
    const [name, other] = [statement.variable, statement.valueVariable].map((each) =>
      each === null ? undefined : this.story.names.made.get(each),
    );
    for (const [first, second] of rounds) {
      this.#step();
      const inner: Env = { cells: new Map(), outer: env, call: env.call };
      this.declare(name!, first, inner, statement.variable);
      if (other !== undefined) this.declare(other, second ?? null, inner, statement.variable);
      const signal = this.block(statement.body, inner);
      if (signal?.kind === "break") break;
      if (signal?.kind === "return") return signal;
    }
    return null;
  }

  #goto(target: TransferTarget, env: Env): never {
    if (target.kind === "labelTarget") throw new JumpToLabel(target.label);
    throw new JumpToFile(this.#fileOf(target, env));
  }
  #callFile(target: TransferTarget, env: Env): void {
    const outer = this.file;
    let file = this.#fileOf(target, env);
    this.#deeper();
    for (;;) {
      try {
        this.#entry(file);
        break;
      } catch (error) {
        if (error instanceof Ended) break;
        if (!(error instanceof JumpToFile)) throw error;
        ({ file } = error);
      }
    }
    this.#depth -= 1;
    this.file = outer;
  }
  #fileOf(target: TransferTarget, env: Env): number {
    const { files } = this.story.names;
    if (target.kind === "labelTarget") throw new NotTaken("a call of a label");
    let path: string;
    if (target.kind === "fileTarget") ({ path } = target);
    else {
      const own = this.value(target.expression, env);
      if (own === null || typeof own !== "object" || own.kind !== "script")
        this.fail(target, own === null ? "null" : "kind", `${kindText(own)} is no script`);
      ({ path } = own);
    }
    const all = path.includes("*")
      ? files.filter(({ path: each }) => asGlob(path).test(each))
      : files.filter((each) => each.path === path);
    if (all.length === 0) this.fail(target, "absent", `no file ${path}`);
    return all[this.fate.choose(all.length)]!.number;
  }
  #deeper(): void {
    this.#depth += 1;
    if (this.#depth > MOST_DEPTH) throw new Over(true);
  }

  /** Runs a function with what its parameters get, in their order; undefined where a call leaves one out. */
  call(
    routine: Routine,
    given: readonly (Value | undefined)[],
    sources: readonly (Expression | null)[],
    outer: Env,
    at: Expression,
  ): Value {
    this.#deeper();
    const before = this.file;
    const seen = this.#seenAt(`${before}:${at.span.start.offset} ${outer.call.kind}`);
    const values = this.#mixed(seen, given);
    const file = this.#fileEnv(routine, outer);
    const kind = values.map((value, i) => kindOfArgument(seen.get(i), value)).join("; ");
    const env: Env = { cells: new Map(), outer: file, call: { routine, file: routine.file, kind } };
    const { parameters } = routine.declaration;
    for (const [i, own] of routine.parameters.entries()) {
      const value = values[i];
      const source = sources[i] ?? null;
      const { defaultValue } = parameters[i]!;
      const cell = newCell();
      env.cells.set(own, cell);
      if (value !== undefined) {
        const carried = source === null ? null : this.#expressions.writtenOf(source, outer);
        cell.carried = carried;
        const fresh = copied(value);
        const place = { id: own.id, call: kind };
        const made = positionOf(routine.file, parameters[i]!);
        this.hold(place, "", fresh, source ?? at, own.written ?? carried, null, null, made);
        cell.value = fresh;
        continue;
      }
      this.file = routine.file;
      if (defaultValue === null) cell.value = null;
      else this.declare(own, defaultValue, env, parameters[i]!);
      this.file = before;
    }
    this.file = routine.file;
    const signal = this.block(routine.declaration.body, env);
    if (signal?.kind !== "return") {
      this.lastReturn = null;
      this.#endsWithout(routine.declaration);
    }
    this.file = before;
    this.#depth -= 1;
    return signal?.kind === "return" ? signal.value : null;
  }
  #endsWithout(declaration: FunctionDeclaration): void {
    const type = declaration.returnTypeAnnotation;
    if (type !== null && !this.#expressions.isOf(null, type))
      this.fail(declaration, "null", "the function ends without the value that it promises");
  }
  /**
   * The arguments of a call, or another mix of the kinds that each of them was seen to have there: a wrong kind counts
   * for every mix, and only a test on a kind keeps a call from a line (the owner's second order, point 3 of 209573).
   */
  #mixed(
    seen: Map<number, Brought>,
    given: readonly (Value | undefined)[],
  ): readonly (Value | undefined)[] {
    const { fate } = this;
    const ways = given.map((value, i): readonly (Value | undefined)[] => {
      const own = seen.get(i) ?? {
        kinds: new Map<string, Value>(),
        isNullPlayed: false,
        isPlayed: false,
      };
      seen.set(i, own);
      if (value === undefined) return [value];
      if (!fate.isForced) {
        own.isPlayed = true;
        if (value === null) own.isNullPlayed = true;
      }
      // (whether `null` comes is a question of what can happen, which such a play does not show)
      if (value === null && fate.isForced && own.isPlayed && !own.isNullPlayed)
        throw new Over(true);
      if (value === null) return [value];
      const text = typeText(value);
      if (!own.kinds.has(text) && own.kinds.size < 4) own.kinds.set(text, copied(value));
      return [value, ...[...own.kinds].filter(([kind]) => kind !== text).map(([, each]) => each)];
    });
    if (ways.filter((way) => way.length > 1).length < 2) return given;
    return ways.map((way) => way[fate.chooseForced(way.length)]);
  }
  #seenAt(call: string): Map<number, Brought> {
    const { brought } = this.story;
    const seen = brought.get(call) ?? new Map<number, Brought>();
    brought.set(call, seen);
    return seen;
  }
  #fileEnv(routine: Routine, env: Env): Env | null {
    if (routine.declaration.global) return null;
    for (let at: Env | null = env; at !== null; at = at.outer)
      if (at.outer === null && at.call.routine === null && at.call.file === routine.file) return at;
    return null;
  }

  /** Shows what starts a block, and takes it that the block may run from here on (rule 8). */
  show(own: Omit<Shown, "at"> & { readonly lasts: number | null }): void {
    const { lasts, ...shown } = own;
    const fresh: Shown = { ...shown, at: lasts === null ? null : this.#clock + lasts };
    this.#shown.push(fresh);
    if (this.fate.deeds !== null) return;
    for (let i = 0; i < 2 && this.#mayRun(fresh) && this.fate.choose(2) === 1; i += 1)
      this.#interrupt(fresh);
  }
  gone(handle: HandleValue): void {
    this.#shown = this.#shown.filter((each) => each.handle !== handle);
  }
  readonly #mayRun = (own: Shown): boolean =>
    this.#interrupts < MOST_INTERRUPTS &&
    this.#shown.includes(own) &&
    !this.#busy.has(own) &&
    this.#level < (own.isHigh ? 2 : 1);

  #interrupt(own: Shown): void {
    this.#interrupts += 1;
    if (own.isOnce) this.#shown = this.#shown.filter((each) => each !== own);
    const [level, file, speaker] = [this.#level, this.file, this.speaker];
    this.#level = own.isHigh ? 2 : 1;
    this.#busy.add(own);
    this.file = own.env.call.file;
    this.block(own.block, own.env);
    this.#busy.delete(own);
    this.#level = level;
    this.file = file;
    this.speaker = speaker;
  }

  /**
   * The script waits: for an answer, for `lasts` milliseconds, or with null until the player goes on. Each block that
   * is there may run, in every order (rule 8), and then the wait ends.
   */
  wait(asked: readonly Answer[] | null, lasts: number | null): Value {
    if (this.fate.deeds !== null) return this.#followedWait(asked, lasts);
    for (let i = 0; i < 2; i += 1) {
      const ready = this.#shown.filter(this.#mayRun);
      const own = this.fate.choose(ready.length + 1);
      if (own === 0) break;
      this.#interrupt(ready[own - 1]!);
    }
    return asked === null ? null : copied(asked[this.fate.choose(asked.length)]!.value);
  }
  /** The same where the player's deeds are those of a play of the engine, whose clock this one keeps. */
  #followedWait(asked: readonly Answer[] | null, lasts: number | null): Value {
    if (asked === null && lasts !== null && lasts <= 0) return null;
    let until = lasts === null ? Infinity : this.#clock + lasts;
    for (;;) {
      const deed = this.fate.deeds!.next();
      const began = this.#clock;
      if (typeof deed === "string") {
        const answer = asked?.find(({ text }) => text === deed || text === null);
        if (answer === undefined) throw new Lost(`no question takes "${deed}"`);
        return copied(answer.text === null ? answer.read!(deed) : answer.value);
      }
      if (deed === null) {
        const due = this.#shown.flatMap(({ at }) => (at === null ? [] : [at]));
        this.#clock = Math.max(this.#clock, Math.min(until, ...due));
        if (this.#clock === Infinity) throw new Lost("nothing to wait for");
        for (const own of this.#shown.filter(({ at }) => at !== null && at <= this.#clock)) {
          if (own.every === null) own.at = null;
          else own.at! += own.every;
          this.#queue.push(own);
        }
      } else {
        const own = this.#shown.find(
          (each) =>
            each.caption === deed.press && !this.#busy.has(each) && !this.#queue.includes(each),
        );
        if (own === undefined) throw new Lost(`no button "${deed.press}"`);
        this.#queue.push(own);
      }
      const passed = this.#clock;
      for (let next = this.#next(); next !== undefined; next = this.#next()) this.#interrupt(next);
      // (what the script waits for stands still while a block runs)
      if (this.#clock > passed) until += this.#clock - passed;
      if (deed === null && until <= this.#clock && began <= until) return null;
    }
  }
  #next(): Shown | undefined {
    const at = this.#queue.findIndex((own) => this.#level < (own.isHigh ? 2 : 1));
    if (at < 0) return undefined;
    const [own] = this.#queue.splice(at, 1);
    return own;
  }

  /** The blocks of a sound or a video are there while it plays. */
  showMedia(parts: MediaParts, handle: HandleValue, env: Env): void {
    const { handlers, priorityInterrupt, repeat } = parts;
    if (handlers === null) return;
    const blocks =
      handlers.kind === "compact" ? [handlers.body] : handlers.cues.map(({ body }) => body);
    for (const block of blocks)
      this.show({
        block,
        env,
        caption: null,
        handle,
        isHigh: priorityInterrupt,
        isOnce: repeat === null,
        isPersistent: true,
        every: null,
        lasts: this.fate.deeds === null ? null : 3000,
      });
  }
}
/** One answer that a question takes, with the text that the player gives; a typed one reads any text. */
export interface Answer {
  readonly value: Value;
  readonly text: string | null;
  readonly read?: (text: string) => Value;
}
const DECLARATIONS: ReadonlySet<Statement["kind"]> = new Set([
  "functionDeclaration",
  "speakerDeclaration",
  "globalStatement",
  "labelStatement",
]);
const newCell = (): Cell => ({ value: undefined, carried: null });
const isNode = (source: Expression | Value): source is Expression =>
  source !== null && typeof source === "object" && "span" in source;
function callOf(routine: Routine, env: Env): Frame {
  for (let at: Env | null = env; at !== null; at = at.outer)
    if (at.call.routine === routine) return at.call;
  return env.call;
}
/** The type of a value with all that is in it, as `list<number>`. */
/** The type of an argument as the call has it: where it may be null there, one kind of call has both. */
function kindOfArgument(seen: Brought | undefined, value: Value | undefined): string {
  if (value === undefined) return "-";
  const mark = seen?.isNullPlayed === true ? "?" : "";
  if (value !== null) return typeText(value) + mark;
  const [kind, ...others] = seen?.kinds.keys() ?? [];
  return kind === undefined || others.length > 0 ? "null" : kind + mark;
}
const typeText = (value: Value): string =>
  [...new Set([...partsOf(value)].map(([path, kind]) => path + kind))].sort().join(" ");
const asGlob = (path: string): RegExp =>
  new RegExp(
    `^${path.replaceAll(/[.+^${}()|[\]\\]/gu, String.raw`\$&`).replaceAll("*", "[^/]*")}$`,
    "u",
  );
