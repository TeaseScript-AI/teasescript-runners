/** What an expression gives in a play, and what it stops on: each use asks of its value what V30 asks there. */
import type {
  AssignmentStatement,
  CallArgument,
  CallExpression,
  DurationUnit,
  Expression,
  ForStatement,
  Identifier,
  MediaParts,
  SayParts,
  ShowButtonParts,
  ShowPermanentButtonParts,
  Statement,
  TimerParts,
  TypeAnnotation,
} from "../../../../src/ast.js";
import type { SourceSpan } from "../../../../src/source.js";
import {
  type Call,
  functionNamed,
  kindText,
  methodNamed,
  othersLike,
  propertyOf,
  fitsLike,
} from "./built-ins.js";
import { UNKNOWN } from "./answers.js";
import { type PlaceName, STEP } from "./places.js";
import type { Answer, Env, Play } from "./play.js";
import { literalAt } from "./shown-kinds.js";
import { NotTaken, Over } from "./stops.js";
import {
  copied,
  type HandleValue,
  kindOf,
  listOf,
  same,
  secondsOf,
  type SpeakerValue,
  textOf,
  type Value,
} from "./values.js";
import { elementOf, fits } from "./written.js";

interface At {
  readonly span: SourceSpan;
}
/** Where a path starts: a variable, or a speaker that it reaches. */
interface Root {
  readonly name: PlaceName;
  readonly written: TypeAnnotation | null;
  /** What the variable holds, or null where it has no value yet. */
  standing(): Value;
  read(): Value;
  write(value: Value): void;
}
type Key =
  | { readonly kind: "field"; readonly name: string; readonly at: Identifier }
  | { readonly kind: "index"; readonly value: Value; readonly at: Expression };
/** A path with its keys worked out, which is used where it leads once the rest of its line has run (V30 §5). */
interface Path {
  readonly root: Root;
  readonly keys: readonly Key[];
}
const MISSING = Symbol("missing");
const MOST_LETTERS = 20_000;

/** Milliseconds of each exact unit. */
const UNITS: Readonly<Record<string, number>> = {
  ms: 1,
  s: 1000,
  sec: 1000,
  second: 1000,
  seconds: 1000,
  min: 60_000,
  minute: 60_000,
  minutes: 60_000,
  h: 3_600_000,
  hour: 3_600_000,
  hours: 3_600_000,
  day: 86_400_000,
  days: 86_400_000,
  week: 604_800_000,
  weeks: 604_800_000,
};

export class Expressions {
  readonly #play: Play;
  readonly #hosts = new Map<string, Value>();

  constructor(play: Play) {
    this.#play = play;
  }

  #fail(at: At, why: Parameters<Play["fail"]>[1], text: string): never {
    return this.#play.fail(at, why, text);
  }
  /** Stops on a value of a kind that is not asked there. */
  #wrong(at: At, value: Value, asked: string): never {
    return this.#fail(
      at,
      value === null ? "null" : "kind",
      `${asked} is asked, not ${kindText(value)}`,
    );
  }

  // ---- conditions and single kinds

  /** A condition, each part of it by itself: where a part is no test on a kind, a wrong kind behind it counts too. */
  isTrue(condition: Expression, env: Env): boolean {
    if (condition.kind === "parenthesizedExpression") return this.isTrue(condition.expression, env);
    if (condition.kind === "unaryExpression" && condition.operator === "not")
      return !this.isTrue(condition.operand, env);
    if (condition.kind === "binaryExpression") {
      if (condition.operator === "and")
        return this.isTrue(condition.left, env) && this.isTrue(condition.right, env);
      if (condition.operator === "or")
        return this.isTrue(condition.left, env) || this.isTrue(condition.right, env);
    }
    const own = this.#truth(condition, env);
    const isFree =
      condition.kind === "interactionExpression" ||
      this.#play.story.isKindTest(condition, this.#play.file);
    return !isFree && this.#play.fate.chooseForced(2) === 1 ? !own : own;
  }
  #truth(expression: Expression, env: Env): boolean {
    const own = this.value(expression, env);
    return typeof own === "boolean" ? own : this.#wrong(expression, own, "true or false");
  }
  whole(expression: Expression, env: Env): number {
    const own = this.#number(expression, env);
    return Number.isInteger(own) ? own : this.#fail(expression, "absent", "no whole number");
  }
  #number(expression: Expression, env: Env): number {
    const own = this.value(expression, env);
    return typeof own === "number" ? own : this.#wrong(expression, own, "a number");
  }
  text(expression: Expression, env: Env): string {
    const own = this.value(expression, env);
    return typeof own === "string" ? own : this.#wrong(expression, own, "a text");
  }
  /** The text of a button, a question or a window, which shows a single value and no `null`. */
  #field(expression: Expression, env: Env): string {
    const own = this.value(expression, env);
    if (own !== null && typeof own === "object" && own.kind === "object") {
      const text = own.fields.get("text");
      return typeof text === "string" ? text : this.#wrong(expression, text ?? null, "a text");
    }
    return own === null || !SHOWN.has(kindOf(own))
      ? this.#wrong(expression, own, "a text")
      : textOf(own);
  }
  isOf = (value: Value, type: TypeAnnotation): boolean => fits(value, type);
  isCase(subject: Value, own: Expression, env: Env): boolean {
    if (own.kind !== "rangeExpression") return same(subject, this.value(own, env));
    if (typeof subject !== "number") return false;
    const [start, end] = [this.#number(own.start, env), this.#number(own.end, env)];
    return subject >= start && (own.inclusive ? subject <= end : subject < end);
  }
  /** Milliseconds: a duration, or a number or a range with its unit. */
  lengthOf(duration: Expression, unit: DurationUnit | null, env: Env): number {
    const own = this.value(duration, env);
    let length: number;
    if (unit !== null && typeof own === "number") length = own * UNITS[unit]!;
    else if (unit !== null && own !== null && typeof own === "object" && own.kind === "range") {
      const count = own.end - own.start;
      if (count <= 0) this.#fail(duration, "absent", "the range holds no number");
      length = (own.start + this.#play.fate.choose(Math.min(count, 2))) * UNITS[unit]!;
    } else if (own !== null && typeof own === "object" && own.kind === "duration")
      length = own.amount;
    else return this.#wrong(duration, own, "a duration");
    return length < 0 ? this.#fail(duration, "absent", "a negative length") : length;
  }
  #duration(expression: Expression | null, env: Env): number | null {
    return expression === null ? null : this.lengthOf(expression, null, env);
  }

  // ---- paths

  /** The written type that goes along with a copy of this value (rule 10). */
  writtenOf(expression: Expression, env: Env): TypeAnnotation | null {
    switch (expression.kind) {
      case "parenthesizedExpression":
        return this.writtenOf(expression.expression, env);
      case "identifier": {
        const own = this.#play.story.names.uses.get(expression);
        return own === undefined
          ? null
          : (own.written ?? this.#play.cellOf(own, env)?.carried ?? null);
      }
      case "indexExpression":
        return elementOf(this.writtenOf(expression.object, env));
      case "propertyAccessExpression":
        return ITEM_NAMES.has(expression.property.name)
          ? elementOf(this.writtenOf(expression.object, env))
          : null;
      default:
        return null;
    }
  }
  /** Works out the keys of a path, or gives null for a value that no place holds. */
  #pathOf(expression: Expression, env: Env, isTested: boolean): Path | typeof MISSING | null {
    switch (expression.kind) {
      case "parenthesizedExpression":
        return this.#pathOf(expression.expression, env, isTested);
      case "identifier": {
        const root = this.#rootOf(expression, env);
        return root === null ? null : { root, keys: [] };
      }
      case "propertyAccessExpression": {
        const own = this.#pathOf(expression.object, env, isTested);
        if (own === null || own === MISSING) return own;
        const { property } = expression;
        if (!ITEM_NAMES.has(property.name))
          return {
            ...own,
            keys: [...own.keys, { kind: "field", name: property.name, at: property }],
          };
        const list = this.#walk(own, isTested, expression);
        if (list === MISSING) return MISSING;
        if (list === null || typeof list !== "object")
          return this.#wrong(expression.object, list, "a list");
        if (list.kind === "object" || list.kind === "speaker")
          return {
            ...own,
            keys: [...own.keys, { kind: "field", name: property.name, at: property }],
          };
        if (list.kind !== "list" && list.kind !== "set")
          return this.#wrong(expression.object, list, "a list");
        const { length } = list.items;
        if (length === 0)
          return isTested ? MISSING : this.#fail(expression, "absent", "the list is empty");
        const value =
          property.name === "first"
            ? 0
            : property.name === "last"
              ? length - 1
              : this.#play.fate.choose(length);
        return { ...own, keys: [...own.keys, { kind: "index", value, at: expression }] };
      }
      case "indexExpression": {
        const own = this.#pathOf(expression.object, env, isTested);
        if (own === null || own === MISSING) return own;
        // (a step that leads nowhere ends a tested path before the rest of it runs: V30 §13)
        if (isTested && this.#walk(own, true, expression) === MISSING) return MISSING;
        const value = isTested
          ? this.tested(expression.index, env)
          : this.value(expression.index, env);
        return { ...own, keys: [...own.keys, { kind: "index", value, at: expression.index }] };
      }
      default:
        return null;
    }
  }
  #rootOf(name: Identifier, env: Env): Root | null {
    const play = this.#play;
    const own = play.story.names.uses.get(name);
    if (own !== undefined) {
      const cell = play.cellOf(own, env);
      return {
        name: play.placeOf(own, env),
        written: own.written ?? cell?.carried ?? null,
        standing: () => cell?.value ?? null,
        read: () =>
          cell?.value === undefined
            ? this.#fail(name, "unset", `'${name.name}' has no value yet`)
            : cell.value,
        write: (value) => {
          if (cell === undefined) this.#fail(name, "unset", `'${name.name}' is not there yet`);
          cell.value = value;
        },
      };
    }
    const speaker = this.#speakerNamed(name);
    return speaker === null ? null : this.#speakerRoot(speaker);
  }
  #speakerNamed(name: Identifier): SpeakerValue | null {
    if (name.name === "speaker")
      return this.#play.speaker ?? this.#fail(name, "absent", "nobody speaks here");
    return this.#play.speakers.get(name.name) ?? null;
  }
  #speakerRoot(speaker: SpeakerValue): Root {
    return {
      name: { id: `speaker ${speaker.name}`, call: "" },
      written: null,
      standing: () => speaker,
      read: () => speaker,
      write: () => {
        throw new NotTaken("a store into a speaker itself");
      },
    };
  }
  /** What stands where a path leads, not copied. */
  #walk({ root, keys }: Path, isTested: boolean, at: At): Value | typeof MISSING {
    let own: Value | typeof MISSING = root.read();
    for (const key of keys) {
      if (own === MISSING) return MISSING;
      own = this.#stepInto(own, key, isTested, at);
    }
    return own;
  }
  #stepInto(own: Value, key: Key, isTested: boolean, at: At): Value | typeof MISSING {
    if (own === null) return this.#wrong(key.kind === "field" ? key.at : at, own, "a value");
    if (key.kind === "field") {
      if (typeof own === "object" && "fields" in own) {
        const field = own.fields.get(key.name);
        if (field !== undefined) return field;
        return isTested ? MISSING : this.#fail(key.at, "absent", `no field '${key.name}'`);
      }
      const property = propertyOf(own, key.name);
      return property === undefined
        ? this.#fail(key.at, "kind", `${kindText(own)} has no '${key.name}'`)
        : property;
    }
    if (typeof own !== "object") return this.#wrong(at, own, "a list or a dict");
    let item: Value | undefined;
    if (own.kind === "dict")
      item =
        typeof key.value === "string"
          ? own.entries.get(key.value)
          : this.#wrong(key.at, key.value, "a text as the key");
    else if (own.kind === "list" || own.kind === "set") {
      if (typeof key.value !== "number") return this.#wrong(key.at, key.value, "a whole number");
      if (!Number.isInteger(key.value)) this.#fail(key.at, "absent", "no whole number");
      item = own.items[key.value];
    } else return this.#wrong(at, own, "a list or a dict");
    if (item !== undefined) return item;
    return isTested ? MISSING : this.#fail(at, "absent", `nothing stands at ${textOf(key.value)}`);
  }
  /** The place that a path names, by the kinds of what it goes through: a speaker on the way starts it anew. */
  #placeAt({ root, keys }: Path, at: At): { readonly root: Root; readonly path: string } {
    let own: Value | typeof MISSING = root.read();
    let start = root;
    let path = "";
    for (const key of keys) {
      if (own !== null && own !== MISSING && typeof own === "object") {
        if (own.kind === "speaker") {
          start = this.#speakerRoot(own);
          path = "";
        }
        if (key.kind === "field") path += `.${key.name}`;
        else if (own.kind === "list" || own.kind === "set" || own.kind === "dict")
          path += STEP[own.kind];
      }
      if (own === MISSING) break;
      own = key === keys.at(-1) ? MISSING : this.#stepInto(own, key, false, at);
    }
    return { root: start, path };
  }
  /** The value of a tested path, which answers with null where it leads to nothing (V30 §13). */
  tested(expression: Expression, env: Env): Value {
    const path = this.#pathOf(expression, env, true);
    if (path === null) return this.value(expression, env);
    if (path === MISSING) return null;
    const own = this.#walk(path, true, expression);
    return own === MISSING ? null : copied(own);
  }

  // ---- stores

  assign(statement: AssignmentStatement, env: Env): void {
    const play = this.#play;
    const { target, operator, value: source } = statement;
    const path = this.#pathOf(target, env, false);
    if (path === null || path === MISSING) throw new NotTaken(`a store into ${target.kind}`);
    const before = operator === "=" ? null : this.#walk(path, false, target);
    const outer = play.lastReturn;
    play.lastReturn = null;
    const right = copied(this.value(source, env));
    const from = source.kind === "callExpression" ? play.lastReturn : null;
    play.lastReturn = outer;
    const value =
      operator === "=" || before === MISSING
        ? right
        : this.#sum(operator === "+=" ? "+" : "-", before, right, statement, env);
    const last = path.keys.at(-1);
    const { root, path: text } = this.#placeAt(path, target);
    if (last === undefined) {
      play.hold(root.name, "", value, statement, root.written, root.standing(), from);
      root.write(value);
      return;
    }
    const isStillWhole = (): void => {
      this.#isWhole(root, statement);
    };
    const holder = this.#walk({ root: path.root, keys: path.keys.slice(0, -1) }, false, target);
    if (holder === null || holder === MISSING || typeof holder !== "object")
      return this.#wrong(target, holder === MISSING ? null : holder, "a value with parts");
    if (last.kind === "field" && "blocks" in holder)
      return this.#setHandle(holder, last, value, statement);
    const isOwn =
      last.kind === "field"
        ? "fields" in holder && (holder.fields.has(last.name) || isPlayer(holder))
        : holder.kind === "dict" || holder.kind === "list";
    if (!isOwn)
      this.#fail(
        target,
        last.kind === "field" && "fields" in holder ? "absent" : "kind",
        `${kindText(holder)} takes no such part`,
      );
    if (last.kind === "index" && holder.kind === "list") {
      if (typeof last.value !== "number") this.#wrong(last.at, last.value, "a whole number");
      if (!(last.value in holder.items)) this.#fail(target, "absent", `nothing at ${last.value}`);
    }
    if (last.kind === "index" && holder.kind === "dict" && typeof last.value !== "string")
      this.#wrong(last.at, last.value, "a text as the key");
    play.hold(root.name, text, value, statement, root.written, root.standing(), from);
    if (last.kind === "field" && "fields" in holder) holder.fields.set(last.name, value);
    else if (last.kind === "index" && holder.kind === "dict")
      holder.entries.set(String(last.value), value);
    else if (last.kind === "index" && holder.kind === "list")
      holder.items[Number(last.value)] = value;
    isStillWhole();
  }
  /** A written choice of lists, `integer[] | string[]`, holds one of them whole, also after an item went in. */
  #isWhole({ written, standing }: Root, at: At): void {
    if (written !== null && !fits(standing(), written))
      this.#fail(at, "place", "what stands there fits no side of the written type");
  }
  /** A timer, a sound or a view takes only what its own property holds. */
  #setHandle(
    handle: HandleValue,
    { name, at }: Extract<Key, { kind: "field" }>,
    value: Value,
    statement: At,
  ): void {
    const own = handle.fields.get(name);
    if (own === undefined) this.#fail(at, "kind", `no property '${name}' to set`);
    const asked = HANDLE_KINDS[name] ?? kindOf(own);
    const kind = kindOf(value);
    if (kind !== asked && !(asked === "number" && kind === "integer"))
      this.#wrong(statement, value, `a ${asked}`);
    handle.fields.set(name, value);
  }

  // ---- commands

  command(
    statement: Extract<
      Statement,
      {
        kind:
          | "sayStatement"
          | "showButtonStatement"
          | "showPopupStatement"
          | "timerStatement"
          | "playMediaStatement"
          | "showPermanentButtonStatement"
          | "showCameraStatement";
      }
    >,
    env: Env,
  ): void {
    switch (statement.kind) {
      case "sayStatement":
        this.#say(statement, env);
        return;
      case "showButtonStatement":
        this.#button(statement, env);
        return;
      case "showPopupStatement":
        this.#popup(statement.arguments, env, statement);
        return;
      case "timerStatement":
        this.#timer(statement, env);
        return;
      case "playMediaStatement":
        this.#media(statement, env);
        return;
      case "showPermanentButtonStatement":
        this.#permanentButton(statement, env);
        return;
      case "showCameraStatement":
        return;
    }
  }
  #say(parts: SayParts, env: Env): HandleValue {
    const play = this.#play;
    const outer = play.speaker;
    if (parts.presentation !== null) this.value(parts.presentation, env);
    if (parts.speaker !== null) play.speaker = this.#speakerNamed(parts.speaker);
    const own = this.value(parts.value, env);
    play.speaker = outer;
    if (own === null) this.#showsNothing(parts.value);
    const text = textOf(own);
    if (parts.pacing !== null && parts.pacing !== "instant") {
      const pacing = this.value(parts.pacing, env);
      if (
        typeof pacing !== "number" &&
        (pacing === null || typeof pacing !== "object" || pacing.kind !== "duration")
      )
        this.#wrong(parts.pacing, pacing, "a pace");
    }
    play.says.push(text);
    if (parts.pacing !== "instant") play.wait(null, 1);
    return handleOf("messageHandle", { text });
  }
  #showsNothing(at: At): void {
    this.#play.empties.add(`${this.#play.file}:${at.span.start.line + 1}`);
  }
  #button({ label, background, timeout }: ShowButtonParts, env: Env): Value {
    this.#field(label, env);
    if (background !== null) this.text(background, env);
    this.#duration(timeout, env);
    this.#play.wait(null, null);
    return secondsOf(5);
  }
  #popup(all: readonly CallArgument[], env: Env, at: At): Value {
    this.texts(all, env, at);
    this.#play.wait(null, null);
    return secondsOf(5);
  }
  texts(all: readonly CallArgument[], env: Env, at: At): void {
    if (all.length === 0) this.#fail(at, "kind", "a text is asked");
    for (const { value } of all) this.#field(value, env);
  }
  #timer(parts: TimerParts, env: Env): Value {
    const lasts = this.lengthOf(parts.duration, parts.unit, env);
    if (parts.display !== null && typeof parts.display !== "string") this.text(parts.display, env);
    const label = parts.label === null ? null : this.#field(parts.label, env);
    if (!parts.async) {
      this.#play.wait(null, lasts);
      return null;
    }
    const handle = handleOf("timer", {
      remaining: secondsOf(lasts / 1000),
      elapsed: secondsOf(0),
      repeatDuration: secondsOf(lasts / 1000),
      display: "visible",
      label,
      state: "running",
    });
    if (parts.handler !== null)
      this.#play.show({
        block: parts.handler,
        env,
        caption: null,
        handle,
        isHigh: parts.priorityInterrupt,
        isOnce: !parts.repeat,
        isPersistent: parts.persist,
        every: parts.repeat ? lasts : null,
        lasts,
      });
    return handle;
  }
  #media(parts: MediaParts, env: Env): Value {
    const file = this.value(parts.file, env);
    if (file !== null && typeof file !== "string") this.#wrong(parts.file, file, "a file");
    for (const at of [parts.startAt, parts.endAt]) this.#duration(at, env);
    if (parts.volume !== null) this.#number(parts.volume, env);
    if (parts.repeat?.kind === "times") this.whole(parts.repeat.count, env);
    if (parts.repeat?.kind === "value") {
      const own = this.value(parts.repeat.value, env);
      if (
        typeof own !== "boolean" &&
        (own === null || typeof own !== "object" || own.kind !== "duration")
      )
        this.#wrong(parts.repeat.value, own, "true, false or a duration");
    }
    if (parts.handlers?.kind === "cues")
      for (const { offset } of parts.handlers.cues) this.#duration(offset, env);
    const handle = handleOf("media", {
      position: secondsOf(0),
      elapsed: secondsOf(0),
      volume: 1,
      state: "running",
      // (a sound that does not load has no length)
      ...(parts.async && this.#play.fate.choose(2) === 1
        ? { duration: null, remaining: null }
        : { duration: secondsOf(3), remaining: secondsOf(3) }),
    });
    this.#play.showMedia(parts, handle, env);
    if (parts.async) return handle;
    this.#play.wait(null, null);
    this.#play.gone(handle);
    return null;
  }
  #permanentButton(parts: ShowPermanentButtonParts, env: Env): Value {
    const caption = this.#field(parts.text, env);
    if (parts.background !== null) this.text(parts.background, env);
    const handle = handleOf("permanentButton", {});
    this.#play.show({
      block: parts.handler,
      env,
      caption,
      handle,
      isHigh: parts.priorityInterrupt,
      isOnce: false,
      isPersistent: parts.persist,
      every: null,
      lasts: null,
    });
    return handle;
  }

  // ---- values

  value(expression: Expression, env: Env): Value {
    const play = this.#play;
    switch (expression.kind) {
      case "nullLiteral":
        return null;
      case "booleanLiteral":
      case "numberLiteral":
        return expression.value;
      case "durationLiteral":
        return expression.calendar
          ? { kind: "calendarDuration", amount: expression.amount.value, unit: expression.unit }
          : secondsOf((expression.amount.value * UNITS[expression.unit]!) / 1000);
      case "unitExpression": {
        const amount = this.#number(expression.operand, env);
        return expression.calendar
          ? { kind: "calendarDuration", amount, unit: expression.unit }
          : secondsOf((amount * UNITS[expression.unit]!) / 1000);
      }
      case "angleExpression":
        return {
          kind: "angle",
          amount: this.#number(expression.operand, env),
          unit: expression.unit,
        };
      case "regexLiteral":
        return { kind: "regex", pattern: new RegExp(expression.source, expression.flags) };
      case "stringLiteral":
        return expression.parts
          .map((part) =>
            part.kind === "stringText" ? part.value : this.#interpolated(part.expression, env),
          )
          .join("");
      case "parenthesizedExpression":
        return this.value(expression.expression, env);
      case "identifier":
      case "propertyAccessExpression":
      case "indexExpression":
        return this.#read(expression, env);
      case "listLiteral":
      case "setLiteral": {
        const kind = expression.kind === "listLiteral" ? "list" : "set";
        const cells = expression.elements.map((cell) => copied(this.value(cell, env)));
        this.#together(expression, STEP[kind], cells, expression.elements, env);
        const items =
          kind === "list"
            ? cells
            : cells.filter((cell, i) => cells.findIndex((other) => same(cell, other)) === i);
        return { kind, items };
      }
      case "dictLiteral": {
        const entries = new Map<string, Value>();
        const cells: Value[] = [];
        for (const { key, value } of expression.entries) {
          const name = key.kind === "identifier" ? key.name : this.text(key, env);
          const own = copied(this.value(value, env));
          cells.push(own);
          entries.set(name, own);
        }
        this.#together(
          expression,
          STEP.dict,
          cells,
          expression.entries.map(({ value }) => value),
          env,
        );
        return { kind: "dict", entries };
      }
      case "objectLiteral":
        return {
          kind: "object",
          fields: new Map(
            expression.properties.map(({ name, value }) => [
              name.name,
              copied(this.value(value, env)),
            ]),
          ),
        };
      case "unaryExpression": {
        if (expression.operator === "not") return !this.#truth(expression.operand, env);
        const own = this.value(expression.operand, env);
        const sign = expression.operator === "-" ? -1 : 1;
        if (typeof own === "number") return sign * own;
        if (own !== null && typeof own === "object" && "amount" in own)
          return { ...own, amount: sign * own.amount };
        return this.#wrong(expression.operand, own, "a number");
      }
      case "binaryExpression":
        return this.#binary(expression, env);
      case "rangeExpression": {
        const [start, end] = [this.whole(expression.start, env), this.whole(expression.end, env)];
        return { kind: "range", start, end: expression.inclusive ? end + 1 : end };
      }
      case "typeTestExpression":
        return fits(this.tested(expression.value, env), expression.type) !== expression.negated;
      case "interactionExpression":
        return this.#ask(expression, env);
      case "sayExpression":
        return this.#say(expression, env);
      case "showButtonExpression":
        return this.#button(expression, env);
      case "showPopupExpression":
        return this.#popup(expression.arguments, env, expression);
      case "timerExpression":
        return this.#timer(expression, env);
      case "playMediaExpression":
        return this.#media(expression, env);
      case "showPermanentButtonExpression":
        return this.#permanentButton(expression, env);
      case "showCameraExpression":
        return handleOf("camera", { placement: expression.placement });
      case "loadExpression":
        return this.#load(expression, env);
      case "importTextExpression": {
        for (const { value } of expression.arguments) {
          const own = this.value(value, env);
          if (own !== null && typeof own !== "string") this.#wrong(value, own, "a text");
        }
        const { texts } = play.story.typed;
        return play.wait(
          [...texts, null].map((value) => ({ value, text: value })),
          null,
        );
      }
      case "tagQueryExpression":
        return this.#query(expression, env);
      case "callExpression":
        return this.#call(expression, env);
    }
  }
  #read(expression: Expression, env: Env): Value {
    const path = this.#pathOf(expression, env, false);
    if (path !== null && path !== MISSING) {
      const own = this.#walk(path, false, expression);
      return own === MISSING ? null : copied(own);
    }
    if (expression.kind === "identifier") return this.#named(expression);
    if (expression.kind === "propertyAccessExpression") {
      const entry = this.#enumEntry(expression, env);
      if (entry !== undefined) return entry;
      const own = this.value(expression.object, env);
      const { name } = expression.property;
      if (ITEM_NAMES.has(name) && own !== null && typeof own === "object" && "items" in own) {
        const { items } = own;
        if (items.length === 0) this.#fail(expression, "absent", "the list is empty");
        const at =
          name === "first"
            ? 0
            : name === "last"
              ? items.length - 1
              : this.#play.fate.choose(items.length);
        return items[at]!;
      }
      const key: Key = { kind: "field", name, at: expression.property };
      const found = this.#stepInto(own, key, false, expression);
      return found === MISSING ? null : found;
    }
    if (expression.kind === "indexExpression") {
      const own = this.value(expression.object, env);
      const key: Key = {
        kind: "index",
        value: this.value(expression.index, env),
        at: expression.index,
      };
      const found = this.#stepInto(own, key, false, expression);
      return found === MISSING ? null : found;
    }
    throw new NotTaken(expression.kind);
  }
  #enumEntry(
    { object, property }: Extract<Expression, { kind: "propertyAccessExpression" }>,
    env: Env,
  ): Value | undefined {
    if (object.kind !== "identifier") return undefined;
    const own = this.#play.story.names.files[this.#play.file]!.enums.get(object.name);
    const entry = own?.entries.find(({ name }) => name.name === property.name);
    if (own === undefined) return undefined;
    if (entry?.data == null) throw new NotTaken("an enum's entry as a value");
    return this.value(entry.data, env);
  }
  /** A name that no line of the script makes. */
  #named(name: Identifier): Value {
    const { story, fate } = this.#play;
    if (name.name === "pi") return Math.PI;
    if (name.name === "debugMode") return false;
    if (!story.globals.has(name.name)) throw new NotTaken(`the name ${name.name}`);
    const known = this.#hosts.get(name.name);
    if (known !== undefined) return copied(known);
    const given = story.globals.get(name.name)!;
    const ways = [given, ...UNKNOWN.filter((each) => !same(each, given))];
    const own = ways[fate.chooseOutside(ways.length, false, true)]!;
    this.#hosts.set(name.name, own);
    return copied(own);
  }
  #interpolated(expression: Expression, env: Env): string {
    let own = this.value(expression, env);
    if (own !== null && typeof own === "object" && (own.kind === "list" || own.kind === "set")) {
      const { items } = own;
      const other = items.find((item) => !SHOWN.has(kindOf(item)));
      if (other !== undefined) this.#wrong(expression, other, "a value that a text shows");
      if (items.length === 0) this.#fail(expression, "absent", "the list is empty");
      own = items[this.#play.fate.choose(items.length)]!;
    }
    if (own === null) this.#showsNothing(expression);
    return SHOWN.has(kindOf(own))
      ? textOf(own)
      : this.#wrong(expression, own, "a value that a text shows");
  }
  /** What stands in one literal is of one kind, as in every list (rule 7). */
  #together(
    literal: Expression,
    step: string,
    cells: readonly Value[],
    nodes: readonly Expression[],
    { call }: Env,
  ): void {
    const play = this.#play;
    if (play.story.landings.has(literal)) return;
    const place = { id: literalAt(play.file, literal), call: call.kind };
    for (const [i, cell] of cells.entries()) play.hold(place, step, cell, nodes[i]!, null, null);
  }
  #binary(expression: Extract<Expression, { kind: "binaryExpression" }>, env: Env): Value {
    const { operator, left, right } = expression;
    switch (operator) {
      case "and":
        return this.#truth(left, env) && this.#truth(right, env);
      case "or":
        return this.#truth(left, env) || this.#truth(right, env);
      case "otherwise":
        return this.value(left, env) ?? this.value(right, env);
      case "==":
        return same(this.tested(left, env), this.tested(right, env));
      case "!=":
        return !same(this.tested(left, env), this.tested(right, env));
      case "<":
      case "<=":
      case ">":
      case ">=":
        return this.#compared(operator, this.value(left, env), this.value(right, env), expression);
      case "+":
      case "-":
      case "*":
      case "/":
      case "%":
        return this.#sum(operator, this.value(left, env), this.value(right, env), expression, env);
    }
  }
  #compared(operator: string, left: Value, right: Value, at: At): boolean {
    const [a, b] = [orderOf(left), orderOf(right)];
    if (a === null || b === null || a.family !== b.family)
      return this.#wrong(
        at,
        left === null || right === null ? null : left,
        "two values of one kind",
      );
    const order = a.by < b.by ? -1 : a.by > b.by ? 1 : 0;
    return operator === "<"
      ? order < 0
      : operator === "<="
        ? order <= 0
        : operator === ">"
          ? order > 0
          : order >= 0;
  }
  #sum(operator: string, left: Value, right: Value, at: Statement | Expression, env: Env): Value {
    const wrong = (): never =>
      this.#wrong(at, left === null || right === null ? null : left, "two values that go together");
    if (typeof left === "string" && typeof right === "string") {
      if (operator !== "+") return wrong();
      if (left.length + right.length > MOST_LETTERS) throw new Over(true);
      return left + right;
    }
    if (typeof left === "number" && typeof right === "number")
      return this.#calculated(operator, left, right, at);
    if (left === null || right === null) return wrong();
    if (typeof left === "object" && typeof right === "object") {
      if (left.kind === "list" && right.kind === "list" && operator === "+") {
        const items = [...left.items, ...right.items].map(copied);
        const place = {
          id: `joined ${this.#play.file}:${at.span.start.offset}`,
          call: env.call.kind,
        };
        for (const item of items) this.#play.hold(place, STEP.list, item, at, null, null);
        return listOf(items);
      }
      if ("amount" in left && "amount" in right && left.kind === right.kind) {
        if (operator === "/") return this.#calculated("/", left.amount, right.amount, at);
        return operator === "*"
          ? wrong()
          : { ...left, amount: this.#calculated(operator, left.amount, right.amount, at) };
      }
      if ("text" in left && "text" in right && left.kind === right.kind && operator === "-")
        return secondsOf(0);
      if ("text" in left && "amount" in right && (operator === "+" || operator === "-"))
        return left;
      if ("amount" in left && "text" in right && operator === "+") return right;
      return wrong();
    }
    if (typeof left === "object" && "amount" in left && typeof right === "number")
      return operator === "*" || operator === "/"
        ? { ...left, amount: this.#calculated(operator, left.amount, right, at) }
        : wrong();
    if (typeof left === "number" && typeof right === "object" && "amount" in right)
      return operator === "*" ? { ...right, amount: left * right.amount } : wrong();
    return wrong();
  }
  #calculated(operator: string, a: number, b: number, at: At): number {
    if ((operator === "/" || operator === "%") && b === 0)
      this.#fail(at, "absent", "a division by zero");
    switch (operator) {
      case "+":
        return a + b;
      case "-":
        return a - b;
      case "*":
        return a * b;
      case "/":
        return a / b;
      default:
        return a % b;
    }
  }
  /** What a `for` goes over, as it is when the loop starts. */
  rounds(statement: ForStatement, env: Env): readonly (readonly [Value, Value?])[] {
    const own = this.value(statement.iterable, env);
    const isPair = statement.valueVariable !== null;
    if (own !== null && typeof own === "object") {
      if (own.kind === "dict")
        return isPair ? [...own.entries] : [...own.entries.keys()].map((key) => [key]);
      if (!isPair && (own.kind === "list" || own.kind === "set"))
        return own.items.map((item) => [item]);
      if (!isPair && own.kind === "range")
        return Array.from({ length: Math.max(0, Math.min(own.end - own.start, 200)) }, (_, i) => [
          own.start + i,
        ]);
    }
    return this.#wrong(statement.iterable, own, isPair ? "a dict" : "a list");
  }

  // ---- questions and what comes from outside

  #ask(ask: Extract<Expression, { kind: "interactionExpression" }>, env: Env): Value {
    const play = this.#play;
    const { typed } = play.story;
    if (ask.question !== null) this.#field(ask.question, env);
    const options = ask.options.flatMap((option) => this.#option(option, env));
    if (ask.hint !== null) this.#field(ask.hint, env);
    if (ask.prefill !== null) this.value(ask.prefill, env);
    const read = (own: (text: string) => Value) => (value: Value) => ({
      value,
      text: null,
      read: own,
    });
    const moments = (kind: "date" | "time" | "datetime", ...all: readonly string[]) =>
      all.map((text) => ({ kind, text }) as const).map(read((text) => ({ kind, text })));
    switch (ask.interactionKind) {
      case "text":
      case "password":
        return play.wait(typed.texts.map(read((text) => text)), null);
      case "integer":
        return play.wait(typed.integers.map(read(Number)), null);
      case "number":
        return play.wait(typed.numbers.map(read(Number)), null);
      case "date":
        return play.wait(moments("date", "2026-10-05"), null);
      case "time":
        return play.wait(moments("time", "20:00"), null);
      case "datetime":
        return play.wait(moments("datetime", "2026-10-05T20:00"), null);
      case "boolean":
        return play.wait(
          [
            { value: true, text: "Yes" },
            { value: false, text: "No" },
          ],
          null,
        );
      case "choice":
        if (options.length === 0) this.#fail(ask, "absent", "no button to press");
        return play.wait(options, null);
      case "choices": {
        const picks = [options, [], ...options.map((each) => [each])];
        return play.wait(
          picks.map((each) => ({
            value: listOf(each.map(({ value }) => value)),
            text: each.map(({ text }) => text).join(", "),
          })),
          null,
        );
      }
      case "form":
        return this.#form(ask, env);
    }
  }
  /** The buttons of one option of a choice. */
  #option(
    {
      value: written,
      expression,
    }: Extract<Expression, { kind: "interactionExpression" }>["options"][number],
    env: Env,
  ): readonly Answer[] {
    const own = this.value(expression, env);
    const fixed =
      written === null ? undefined : written.kind === "identifier" ? written.name : written.value;
    const button = (each: Value): Answer => {
      if (each !== null && typeof each === "object" && each.kind === "object") {
        const text = each.fields.get("text") ?? null;
        const shown = SHOWN.has(kindOf(text))
          ? textOf(text)
          : this.#wrong(expression, text, "a text");
        return { value: fixed ?? each.fields.get("value") ?? text, text: shown };
      }
      if (!SHOWN.has(kindOf(each))) this.#wrong(expression, each, "a value that a button shows");
      return { value: fixed === undefined ? each : fixed, text: textOf(each) };
    };
    const isMany =
      own !== null && typeof own === "object" && (own.kind === "list" || own.kind === "set");
    return isMany ? own.items.map(button) : [button(own)];
  }
  #form(ask: Extract<Expression, { kind: "interactionExpression" }>, env: Env): Value {
    let fields: Value = null;
    let isCancelled = false;
    for (const { name, value } of ask.formArguments) {
      const own = this.value(value, env);
      if (name.name === "fields") fields = own;
      else if (name.name === "cancel") isCancelled = true;
      else if (name.name === "onTimeout") isCancelled ||= own === "cancel";
      else if (name.name === "message" || name.name === "submit" || name.name === "outro")
        this.#field(value, env);
    }
    if (
      fields === null ||
      typeof fields !== "object" ||
      (fields.kind !== "object" && fields.kind !== "dict")
    )
      return this.#wrong(ask, fields, "an object of fields");
    const starts = fields.kind === "object" ? fields.fields : fields.entries;
    const answered = (isEmpty: boolean): Value => {
      const all = new Map(
        [...starts].map(([name, start]) => [name, this.#answered(start, isEmpty, ask)]),
      );
      return fields.kind === "object"
        ? { kind: "object", fields: all }
        : { kind: "dict", entries: all };
    };
    const [full, empty] = [answered(false), answered(true)];
    const ways = [full, ...(same(full, empty) ? [] : [empty]), ...(isCancelled ? [null] : [])];
    return this.#play.wait(
      ways.map((value) => ({ value, text: value === null ? "Cancel" : "OK" })),
      null,
    );
  }
  /** What one field of a form gives, and with `isEmpty` what it gives where the player leaves it empty. */
  #answered(start: Value, isEmpty: boolean, at: At): Value {
    if (start === null) return this.#wrong(at, start, "a start that says the kind of its field");
    if (typeof start !== "object") return start;
    if (start.kind === "list") {
      const [first = null] = start.items;
      const isChoice = first !== null && typeof first === "object" && first.kind === "object";
      return isChoice ? (first.fields.get("value") ?? first.fields.get("text") ?? null) : first;
    }
    if (start.kind !== "object") return start;
    if (isEmpty && start.fields.get("optional") === true) return null;
    const own = start.fields.get("value") ?? null;
    if (own !== null) return own;
    const options = start.fields.get("options");
    if (options !== undefined) return this.#answered(options, false, at);
    switch (start.fields.get("type")) {
      case "boolean":
        return false;
      case "integer":
      case "number":
        return 1;
      case "text":
        return "zz";
      case "date":
        return { kind: "date", text: "2026-10-05" };
      case "time":
        return { kind: "time", text: "20:00" };
      case "datetime":
        return { kind: "datetime", text: "2026-10-05T20:00" };
      default:
        return this.#wrong(at, null, "a start that says the kind of its field");
    }
  }
  #load(load: Extract<Expression, { kind: "loadExpression" }>, env: Env): Value {
    const play = this.#play;
    const key = this.text(load.key, env);
    const saved = play.storage.get(key);
    const { defaultValue } = load;
    if (defaultValue === null) throw new NotTaken("a load without a default");
    const into = play.story.landings.get(load) ?? this.writtenOf(defaultValue, env);
    // (a default that asks runs only where it is needed, so what else may be saved is not tried there)
    const isQuiet = !asks(defaultValue);
    const isKnown = saved !== undefined && (into !== null ? fits(saved.value, into) : !isQuiet);
    if (isKnown && !isQuiet) return copied(saved.value);
    const fallback = copied(this.value(defaultValue, env));
    const isFitting = saved !== undefined && fitsLike(saved.value, into, fallback);
    const first = isFitting ? withFields(saved.value, fallback) : fallback;
    if (saved?.isOwn === true || !isQuiet) return copied(first);
    const ways = [first, ...othersLike(into, fallback, first)];
    const isKindKnown = into !== null || fallback !== null;
    return copied(ways[play.fate.chooseOutside(ways.length, isKindKnown, same(first, fallback))]!);
  }
  #query(query: Extract<Expression, { kind: "tagQueryExpression" }>, env: Env): Value {
    for (const step of query.steps) {
      if (step.kind === "tagCompare") this.#number(step.bound, env);
      if (step.kind === "tagList") this.value(step.value, env);
    }
    const { files } = this.#play.story.names;
    const found: readonly Value[] =
      query.catalog === "images"
        ? ["a.jpg", "b.jpg"]
        : files.slice(1).map(({ path }): Value => ({ kind: "script", path }));
    if (query.select === "list")
      return this.#play.fate.choose(2) === 0 ? listOf(found) : listOf([]);
    return [...found, null][this.#play.fate.choose(found.length + 1)]!;
  }

  // ---- calls

  #call(call: CallExpression, env: Env): Value {
    const { callee } = call;
    if (callee.kind === "propertyAccessExpression") return this.#method(call, callee, env);
    if (callee.kind !== "identifier") throw new NotTaken("a call of a value");
    const play = this.#play;
    const routine = play.story.names.routineOf(callee.name, play.file);
    if (routine !== undefined) {
      const given: (Value | undefined)[] = routine.parameters.map(() => undefined);
      const sources: (Expression | null)[] = routine.parameters.map(() => null);
      for (const [i, argument] of call.arguments.entries()) {
        const at =
          argument.kind === "namedArgument"
            ? routine.parameters.findIndex(({ name }) => name === argument.name.name)
            : i;
        given[at] = copied(this.value(argument.value, env));
        sources[at] = argument.value;
      }
      return play.call(routine, given, sources, env, call);
    }
    const own = functionNamed(callee.name);
    if (own !== undefined) return own(this.#handed(call, env));
    const host = play.story.hostFunctions.get(callee.name);
    if (host === undefined) throw new NotTaken(`the function ${callee.name}`);
    for (const { value } of call.arguments) this.value(value, env);
    const ways = [host, ...UNKNOWN.filter((each) => !same(each, host))];
    return copied(ways[play.fate.chooseOutside(ways.length, false, true)]!);
  }
  #handed(call: CallExpression, env: Env): Call {
    const play = this.#play;
    const positional: Value[] = [];
    const named = new Map<string, Value>();
    let fallback: (() => Value) | null = null;
    let into = play.story.landings.get(call) ?? null;
    for (const argument of call.arguments) {
      if (argument.kind === "positionalArgument") positional.push(this.value(argument.value, env));
      else if (argument.name.name === "default") {
        fallback = () => this.value(argument.value, env);
        into ??= this.writtenOf(argument.value, env);
      } else named.set(argument.name.name, this.value(argument.value, env));
    }
    return {
      positional,
      named,
      fallback,
      into,
      fate: play.fate,
      typed: play.story.typed,
      fail: (why, text) => this.#fail(call, why, text),
      asks: (answers) =>
        play.wait(
          answers.map((value) => ({ value, text: value === null ? "Skip" : textOf(value) })),
          null,
        ),
      works: () => {
        play.works();
      },
    };
  }
  #method(
    call: CallExpression,
    callee: Extract<Expression, { kind: "propertyAccessExpression" }>,
    env: Env,
  ): Value {
    const { name } = callee.property;
    const { object } = callee;
    if (object.kind === "identifier" && name === "toObject") {
      const own = this.#play.story.names.files[this.#play.file]!.enums.get(object.name);
      if (own !== undefined)
        return {
          kind: "object",
          fields: new Map(
            own.entries.map(({ name: entry, data }) => [
              entry.name,
              data === null ? { kind: "object", fields: new Map() } : this.value(data, env),
            ]),
          ),
        };
    }
    if (!CHANGING.has(name)) {
      const own = this.value(object, env);
      if (own === null) return this.#wrong(object, own, "a value");
      if (typeof own === "object" && "blocks" in own) return this.#handleDoes(own, name, callee);
      const run = methodNamed(name);
      if (run === undefined) throw new NotTaken(`the method ${name}`);
      const given = this.#handed(call, env);
      return (
        run(own, given) ??
        (this.#answersNull(own, name) ? null : this.#wrong(object, own, `a value with '${name}'`))
      );
    }
    const path = this.#pathOf(object, env, false);
    if (path === MISSING) return null;
    const given = this.#handed(call, env);
    const own = path === null ? this.value(object, env) : this.#walk(path, false, object);
    if (own === null || own === MISSING) return this.#wrong(object, null, "a value");
    if (typeof own === "object" && "blocks" in own) return this.#handleDoes(own, name, callee);
    return this.#change(own, name, given, path, call, object);
  }
  readonly #answersNull = (own: Value, name: string): boolean => {
    const kind = kindOf(own);
    return (NULLABLE.get(name) ?? []).includes(kind);
  };
  #handleDoes(handle: HandleValue, name: string, at: At): Value {
    if (name === "stop" || name === "remove") this.#play.gone(handle);
    else if (name !== "pause" && name !== "resume") this.#fail(at, "kind", `no '${name}' here`);
    if (name === "stop") handle.fields.set("state", "stopped");
    return null;
  }
  /** The methods that change what they are called on. */
  #change(
    own: Value,
    name: string,
    given: Call,
    path: Path | null,
    at: CallExpression,
    object: Expression,
  ): Value {
    const isList =
      own !== null && typeof own === "object" && (own.kind === "list" || own.kind === "set");
    const [first = null] = given.positional;
    if (own !== null && typeof own === "object" && own.kind === "dict") {
      if (name === "clear") {
        own.entries.clear();
        return null;
      }
      if (name !== "remove") return this.#wrong(object, own, "a list");
      if (typeof first !== "string") return this.#wrong(at, first, "a text as the key");
      const found = own.entries.get(first);
      if (found === undefined) return this.#fail(at, "absent", `no key '${first}'`);
      own.entries.delete(first);
      return found;
    }
    if (!isList) return this.#wrong(object, own, "a list");
    const { items } = own;
    const taken = (index: number): Value =>
      items[index] === undefined
        ? this.#fail(at, "absent", `nothing at ${index}`)
        : items.splice(index, 1)[0]!;
    const put = (value: Value): void => {
      if (own.kind === "set" && items.some((item) => same(item, value))) return;
      if (path !== null) {
        const { root, path: text } = this.#placeAt(path, object);
        const inner = text + STEP[own.kind];
        this.#play.hold(root.name, inner, value, at, root.written, root.standing());
      }
      items.push(copied(value));
      if (path !== null) this.#isWhole(this.#placeAt(path, object).root, at);
    };
    switch (name) {
      case "add":
        put(first);
        return null;
      case "addAll": {
        if (first === null || typeof first !== "object" || !("items" in first))
          return this.#wrong(at, first, "a list");
        for (const item of first.items) put(item);
        return null;
      }
      case "remove": {
        const index = items.findIndex((item) => same(item, first));
        if (index >= 0) items.splice(index, 1);
        return null;
      }
      case "removeAt":
        if (typeof first !== "number") return this.#wrong(at, first, "a whole number");
        return taken(first);
      case "removeFirst":
        return taken(0);
      case "removeLast":
        return taken(items.length - 1);
      case "clear":
        items.length = 0;
        return null;
      case "reverse":
      case "shuffle":
        items.reverse();
        return null;
      case "sort": {
        const orders = items.map(orderOf);
        const wrong = orders.findIndex(
          (order) => order === null || order.family !== orders[0]?.family,
        );
        if (wrong >= 0)
          return this.#wrong(at, items[wrong]!, "items of one kind that has an order");
        const sorted = items
          .map((item, i) => ({ item, by: orders[i]!.by }))
          .sort((a, b) => (a.by < b.by ? -1 : a.by > b.by ? 1 : 0));
        for (const [i, { item }] of sorted.entries()) items[i] = item;
        return null;
      }
      default:
        throw new NotTaken(`the method ${name}`);
    }
  }
}

const ITEM_NAMES: ReadonlySet<string> = new Set(["first", "last", "random()"]);
const CHANGING: ReadonlySet<string> = new Set([
  "add",
  "addAll",
  "remove",
  "removeAt",
  "removeFirst",
  "removeLast",
  "clear",
  "sort",
  "shuffle",
  "reverse",
]);
/** The methods that give null where they find nothing, by what they are called on. */
const NULLABLE: ReadonlyMap<string, readonly string[]> = new Map([
  ["indexOf", ["string", "list"]],
  ["lastIndexOf", ["string", "list"]],
  ["find", ["string"]],
  ["capture", ["string"]],
  ["get", ["list", "dict"]],
]);
/** What a property of a timer, a sound or a view takes. */
const HANDLE_KINDS: Readonly<Record<string, string>> = {
  remaining: "duration",
  position: "duration",
  repeatDuration: "duration",
  display: "string",
  placement: "string",
  text: "string",
  volume: "number",
};
/** The kinds that `${…}`, a button and a question show. */
const SHOWN: ReadonlySet<string> = new Set([
  "null",
  "string",
  "integer",
  "number",
  "boolean",
  "duration",
  "calendarDuration",
  "angle",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
  "script",
  "regex",
]);
const isPlayer = (holder: Value): boolean =>
  holder !== null &&
  typeof holder === "object" &&
  holder.kind === "speaker" &&
  holder.name === "player";

function handleOf(kind: HandleValue["kind"], fields: Readonly<Record<string, Value>>): HandleValue {
  return { kind, blocks: [], fields: new Map(Object.entries(fields)) };
}
/** What `<` and `sort()` go by. */
function orderOf(value: Value): { readonly family: string; readonly by: string | number } | null {
  if (typeof value === "number") return { family: "number", by: value };
  if (typeof value === "string") return { family: "string", by: value };
  if (value === null || typeof value !== "object") return null;
  if ("amount" in value) return { family: value.kind, by: value.amount };
  return "text" in value ? { family: value.kind, by: value.text } : null;
}
/** A saved object takes the fields that it lacks, or has of another kind, from the default. */
function withFields(saved: Value, fallback: Value): Value {
  if (saved === null || typeof saved !== "object" || saved.kind !== "object") return saved;
  if (fallback === null || typeof fallback !== "object" || fallback.kind !== "object") return saved;
  const fields = new Map(saved.fields);
  for (const [name, value] of fallback.fields)
    if (!fields.has(name) || !fitsLike(fields.get(name)!, null, value)) fields.set(name, value);
  return { kind: "object", fields };
}
/** Whether an expression may ask the player or run a line of the script. */
function asks(expression: Expression): boolean {
  switch (expression.kind) {
    case "callExpression":
    case "interactionExpression":
    case "importTextExpression":
      return true;
    case "parenthesizedExpression":
      return asks(expression.expression);
    case "binaryExpression":
      return asks(expression.left) || asks(expression.right);
    default:
      return false;
  }
}
