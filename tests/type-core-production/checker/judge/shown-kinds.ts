/**
 * What the text shows of kinds, without a play: a store whose value's kind the text shows counts for the kind of its
 * place wherever it stands, and two such stores of different kinds are an error at the later line, whichever line runs
 * (the owner's order of 2 January 2027, #7927 comment 209560; ADR 0044, rules 1 and 5).
 */
import type {
  CallExpression,
  Expression,
  FunctionDeclaration,
  Statement,
  TypeAnnotation,
} from "../../../../src/ast.js";
import { RESULTS } from "./built-ins.js";
import type { Landings } from "./landings.js";
import type { Names, Routine, Variable } from "./names.js";
import type { IsKindTest } from "./kind-tests.js";
import {
  isBefore,
  type PlaceKind,
  type Position,
  sourceKey,
  type SourcesOf,
  STEP,
  type Store,
  writtenAt,
} from "./places.js";

/** What the text shows of a value: the kind of each part by its path. Empty where it shows nothing. */
type Shown = readonly (readonly [string, PlaceKind])[];
export interface TextFault {
  readonly at: Position;
  /** The line that decided the kind, or null where a written type or the line itself does. */
  readonly decidedAt: Position | null;
  /** Inside what nothing starts yet it is a warning (rule 5). */
  readonly isUnstarted: boolean;
  readonly text: string;
}
export interface ShownKinds {
  readonly byText: ReadonlyMap<string, readonly Store[]>;
  readonly sourcesOf: SourcesOf;
  readonly faults: readonly TextFault[];
}
export const resultOf = (routine: Routine): string => `result of ${routine.id}`;
export const literalAt = (file: number, { span }: Expression): string =>
  `literal ${file}:${span.start.offset}`;

const NOTHING: Shown = [];
const one = (kind: PlaceKind): Shown => [["", kind]];
const under = (step: string, parts: Shown): Shown =>
  parts.map(([path, kind]) => [step + path, kind]);

/** The functions that something started by the first file may call, and the files that it may go to. */
function startedIn(names: Names): { routines: ReadonlySet<Routine>; files: ReadonlySet<number> } {
  const routines = new Set<Routine>();
  const files = new Set<number>([0]);
  const todo: { readonly part: unknown; readonly file: number }[] = [];
  const enter = (file: number): void => {
    files.add(file);
    for (const statement of names.files[file]!.program.statements)
      if (statement.kind !== "functionDeclaration") todo.push({ part: statement, file });
  };
  enter(0);
  for (let next = todo.pop(); next !== undefined; next = todo.pop()) {
    const { part, file } = next;
    if (typeof part !== "object" || part === null) continue;
    if ("kind" in part && part.kind === "callExpression" && "callee" in part) {
      // EVIDENCE: invariant: the parser gives a node of this kind the shape of its type.
      const { callee } = part as CallExpression;
      const own = callee.kind === "identifier" ? names.routineOf(callee.name, file) : undefined;
      if (own !== undefined && !routines.has(own)) {
        routines.add(own);
        todo.push({ part: own.declaration.body, file: own.file });
        todo.push({ part: own.declaration.parameters, file: own.file });
      }
    }
    const isScript =
      "kind" in part && (part.kind === "scriptTarget" || part.kind === "tagQueryExpression");
    const path = "kind" in part && part.kind === "fileTarget" && "path" in part ? part.path : null;
    for (const other of names.files)
      if (!files.has(other.number) && (isScript || other.path === path || isGlob(path)))
        enter(other.number);
    for (const inner of Object.values(part)) todo.push({ part: inner, file });
  }
  return { routines, files };
}
const isGlob = (path: unknown): boolean => typeof path === "string" && path.includes("*");

interface Site {
  readonly key: string;
  readonly path: string;
  readonly written: TypeAnnotation | null;
  readonly at: Position;
  readonly value: Expression | null;
  /** What the store brings where no single expression says it. */
  readonly shown?: () => Shown;
  readonly isNullWrong: boolean;
  readonly isUnstarted: boolean;
  readonly isTested: boolean;
}

export function shownKinds(names: Names, landings: Landings, isKindTest: IsKindTest): ShownKinds {
  return new Reading(names, landings, isKindTest).result();
}

class Reading {
  readonly #names: Names;
  readonly #landings: Landings;
  readonly #isKindTest: IsKindTest;
  readonly #sites: Site[] = [];
  readonly #sources = new Map<string, Set<string>>();
  /** The stores of each place, whatever they bring. */
  readonly #readBy = new Map<string, Set<Position>>();
  /** Whether the line that is being read stands behind a test on a kind in a function. */
  #isTested = false;
  readonly #returns = new Map<Routine, Extract<Statement, { kind: "returnStatement" }>[]>();
  /** The store that decides the kind of a place, by the place. */
  readonly #settled = new Map<string, Store>();
  /** The line that makes a variable, by its place. */
  readonly #made = new Map<string, Site>();
  readonly #isMaking = new Set<string>();
  /** Whether a value that is being read hangs on a place that is not settled yet. */
  #isWaiting = false;
  readonly #faults: TextFault[] = [];

  constructor(names: Names, landings: Landings, isKindTest: IsKindTest) {
    this.#names = names;
    this.#landings = landings;
    this.#isKindTest = isKindTest;
    const started = startedIn(names);
    for (const { program, number, functions } of names.files) {
      const isUnstarted = !started.files.has(number);
      for (const statement of program.statements)
        if (statement.kind === "functionDeclaration") {
          const own =
            functions.get(statement.name.name) ?? names.globalFunctions.get(statement.name.name)!;
          this.#inRoutine(statement, own, !started.routines.has(own));
        } else this.#read(statement, number, null, isUnstarted);
    }
  }

  result(): ShownKinds {
    while (this.#settleNext());
    const byText = this.#gathered().stores;
    for (const site of this.#sites) this.#hold(site);
    for (const ask of this.#late) ask();
    return { byText, sourcesOf: this.#sourcesOf, faults: this.#faults };
  }
  readonly #sourcesOf: SourcesOf = (at, isSettled) => {
    const own = new Set(this.#sources.get(sourceKey(at)));
    // (a set gives what is added while it is walked too)
    for (const key of own)
      if (!isSettled(key))
        for (const store of this.#readBy.get(key) ?? [])
          for (const source of this.#sources.get(sourceKey(store)) ?? []) own.add(source);
    return own;
  };
  /**
   * Settles the places whose first store says its kind and that no store above it can still say. Where every place waits
   * for another one, the known store that stands first in the text settles its own (#7927 comment 209109, section 2).
   */
  #settleNext(): boolean {
    const { stores, waiting } = this.#gathered();
    const open: { readonly key: string; readonly store: Store; readonly isFree: boolean }[] = [];
    for (const [key, [store]] of stores)
      if (store !== undefined && !this.#settled.has(key))
        open.push({
          key,
          store,
          isFree: !waiting.some(({ base, at }) => key.startsWith(base) && isBefore(at, store.at)),
        });
    const free = open.filter(({ isFree }) => isFree);
    const next =
      free.length > 0
        ? free
        : open
            .toSorted((one, other) => (isBefore(one.store.at, other.store.at) ? -1 : 1))
            .slice(0, 1);
    for (const { key, store } of next) this.#settled.set(key, store);
    return next.length > 0;
  }
  /** What each store says now, and the stores that wait for another place. */
  #gathered(): {
    readonly stores: ReadonlyMap<string, readonly Store[]>;
    readonly waiting: readonly { readonly base: string; readonly at: Position }[];
  } {
    const stores = new Map<string, Store[]>();
    const waiting: { readonly base: string; readonly at: Position }[] = [];
    for (const site of this.#sites) {
      if (site.isUnstarted || site.written !== null) continue;
      const base = site.key + site.path;
      this.#isWaiting = false;
      const shown = this.#valueOf(site);
      if (this.#isWaiting) waiting.push({ base, at: site.at });
      for (const [inner, kind] of shown) {
        const all = stores.get(base + inner) ?? [];
        stores.set(base + inner, all);
        all.push({ at: site.at, kind, isOutside: false, isTested: site.isTested });
      }
    }
    for (const all of stores.values())
      all.sort((one, other) =>
        isBefore(one.at, other.at) ? -1 : isBefore(other.at, one.at) ? 1 : 0,
      );
    return { stores, waiting };
  }
  readonly #valueOf = (site: Site): Shown =>
    site.shown?.() ?? (site.value === null ? NOTHING : this.#shown(site.value, site.at.file));

  /** Holds one store against the kind of its place. */
  #hold(site: Site): void {
    const { at, isUnstarted, written, path, key } = site;
    const tell = (text: string, decidedAt: Position | null): void => {
      this.#faults.push({ at, decidedAt, isUnstarted, text });
    };
    if (written !== null) {
      const type = writtenAt(written, path);
      if (type === null || type === "any") return;
      if (site.isNullWrong && isNull(site.value) && !takes(type, null))
        tell("null goes into a place whose written type takes none", null);
      for (const [inner, kind] of this.#valueOf(site)) {
        const own = writtenAt(type, inner);
        if (own !== null && own !== "any" && !takes(own, kind)) {
          tell(`${kind} goes into a place of another written type`, null);
          return;
        }
      }
      return;
    }
    for (const [inner, kind] of this.#valueOf(site)) {
      const first = this.#settled.get(key + path + inner);
      if (first === undefined || first.kind === kind) continue;
      if (isBefore(first.at, at) || first.at.offset === at.offset) {
        tell(`${kind} goes into a place that holds ${first.kind}`, first.at);
        return;
      }
    }
  }

  #inRoutine(declaration: FunctionDeclaration, own: Routine, isUnstarted: boolean): void {
    this.#returns.set(own, []);
    for (const { defaultValue, typeAnnotation, name } of declaration.parameters) {
      if (defaultValue === null) continue;
      // (what a call leaves out is one call's own matter, so a default decides nothing by the text)
      if (typeAnnotation !== null)
        this.#site(name, own.file, "", defaultValue, defaultValue, isUnstarted);
      this.#read(defaultValue, own.file, own, isUnstarted);
    }
    this.#read(declaration.body, own.file, own, isUnstarted);
  }
  #site(
    target: Parameters<Names["made"]["get"]>[0],
    file: number,
    path: string,
    value: Expression | null,
    at: { readonly span: Expression["span"] },
    isUnstarted: boolean,
    shown?: () => Shown,
  ): void {
    const own = this.#names.made.get(target) ?? this.#names.uses.get(target);
    if (own === undefined) return;
    const site: Site = {
      key: own.id,
      path,
      written: own.written,
      at: positionOf(file, at),
      value,
      ...(shown === undefined ? {} : { shown }),
      isNullWrong: true,
      isUnstarted,
      isTested: this.#isTested,
    };
    this.#made.set(own.id, site);
    this.#reads(own.id, site.at, value);
    this.#sites.push(site);
  }
  /** Writes down which places the value of a store into `key` is read from. */
  #reads(key: string, at: Position, value: unknown): void {
    const readBy = this.#readBy.get(key) ?? new Set<Position>();
    this.#readBy.set(key, readBy.add(at));
    const own = this.#sources.get(sourceKey(at)) ?? new Set<string>();
    this.#sources.set(sourceKey(at), own);
    const walk = (part: unknown): void => {
      if (typeof part !== "object" || part === null) return;
      if ("kind" in part && part.kind === "identifier") {
        // EVIDENCE: invariant: the parser gives a node of this kind the shape of its type.
        const name = part as Extract<Expression, { kind: "identifier" }>;
        const variable = this.#names.uses.get(name);
        const routine = this.#names.routineOf(name.name, at.file);
        if (variable !== undefined) own.add(variable.id);
        else if (routine !== undefined) own.add(resultOf(routine));
      }
      for (const inner of Object.values(part)) walk(inner);
    };
    walk(value);
  }

  /** Walks a part of the tree and writes down the stores in it. */
  #read(part: unknown, file: number, routine: Routine | null, isUnstarted: boolean): void {
    if (Array.isArray(part)) {
      for (const each of part) this.#read(each, file, routine, isUnstarted);
      return;
    }
    if (typeof part !== "object" || part === null || !("kind" in part)) {
      if (typeof part === "object" && part !== null && !("start" in part) && !("offset" in part))
        for (const inner of Object.values(part)) this.#read(inner, file, routine, isUnstarted);
      return;
    }
    // EVIDENCE: invariant: every object of the tree with a `kind` is a node of the parser's own types.
    const node = part as Statement | Expression;
    this.#storesOf(node, file, routine, isUnstarted);
    const isOuter = this.#isTested;
    if (node.kind === "ifStatement" && this.#isOfKind(node.condition, file)) this.#isTested = true;
    if (node.kind === "switchStatement" && node.cases.some(({ typeTest }) => typeTest !== null))
      this.#isTested = true;
    for (const inner of Object.values(node)) this.#read(inner, file, routine, isUnstarted);
    this.#isTested = isOuter;
  }
  #storesOf(
    node: Statement | Expression,
    file: number,
    routine: Routine | null,
    isUnstarted: boolean,
  ): void {
    switch (node.kind) {
      case "letStatement":
        this.#site(node.name, file, "", node.initializer, node, isUnstarted);
        return;
      case "globalStatement":
        this.#site(node.name, file, "", node.initial, node, isUnstarted);
        return;
      case "assignmentStatement": {
        const place = this.#placeOf(node.target, file);
        if (place === null) return;
        const { value, operator } = node;
        const shown = () =>
          operator === "=" ? this.#shown(value, file) : topOf(this.#sumOf(node, file));
        this.#sites.push({
          ...place,
          at: positionOf(file, node),
          value: operator === "=" ? value : null,
          shown,
          isNullWrong: true,
          isUnstarted,
          isTested: this.#isTested,
        });
        this.#reads(place.key, positionOf(file, node), operator === "=" ? value : node);
        return;
      }
      case "forStatement": {
        const { iterable, variable } = node;
        this.#site(variable, file, "", null, variable, isUnstarted, () =>
          this.#itemsOf(iterable, file),
        );
        const own = this.#names.made.get(variable);
        if (own !== undefined) this.#reads(own.id, positionOf(file, variable), iterable);
        return;
      }
      case "returnStatement":
        if (routine === null || node.value === null) return;
        this.#returns.get(routine)?.push(node);
        this.#sites.push({
          key: resultOf(routine),
          path: "",
          written: routine.declaration.returnTypeAnnotation,
          at: positionOf(file, node),
          value: node.value,
          isNullWrong: true,
          isUnstarted,
          isTested: this.#isTested,
        });
        this.#reads(resultOf(routine), positionOf(file, node), node.value);
        return;
      case "listLiteral":
      case "setLiteral": {
        const step = node.kind === "listLiteral" ? STEP.list : STEP.set;
        for (const element of node.elements) this.#cell(node, step, element, file, isUnstarted);
        return;
      }
      case "dictLiteral":
        for (const { value } of node.entries) this.#cell(node, STEP.dict, value, file, isUnstarted);
        return;
      case "callExpression":
        this.#inCall(node, file, isUnstarted);
        return;
      case "binaryExpression":
        this.#inSum(node, file, isUnstarted);
        return;
      default:
    }
  }
  /** `x is string` keeps the other kinds of call out; a test on `null` does not (#7927 comment 209573, point 3). */
  #isOfKind(condition: Expression, file: number): boolean {
    const hasType = (part: unknown): boolean =>
      typeof part === "object" &&
      part !== null &&
      (("kind" in part && part.kind === "typeTestExpression") || Object.values(part).some(hasType));
    return this.#isKindTest(condition, file) && hasType(condition);
  }
  /** A cell of a literal goes beside the cells before it. A literal that lands in a written type is held there. */
  #cell(
    literal: Expression,
    step: string,
    value: Expression,
    file: number,
    isUnstarted: boolean,
  ): void {
    if (this.#landings.has(literal)) return;
    this.#sites.push({
      key: literalAt(file, literal),
      path: step,
      written: null,
      at: positionOf(file, value),
      value,
      isNullWrong: false,
      isUnstarted,
      isTested: this.#isTested,
    });
    this.#reads(literalAt(file, literal), positionOf(file, value), value);
  }
  #inCall(node: CallExpression, file: number, isUnstarted: boolean): void {
    const { callee } = node;
    const [first] = node.arguments;
    if (callee.kind === "propertyAccessExpression") {
      const isOne = callee.property.name === "add";
      if (first === undefined || (!isOne && callee.property.name !== "addAll")) return;
      const place = this.#placeOf(callee.object, file);
      if (place === null) return;
      const isSet = this.#kindAt(place.key + place.path) === "set";
      this.#sites.push({
        ...place,
        path: place.path + (isSet ? STEP.set : STEP.list),
        at: positionOf(file, node),
        value: isOne ? first.value : null,
        ...(isOne ? {} : { shown: () => this.#itemsOf(first.value, file) }),
        isNullWrong: isOne,
        isUnstarted,
        isTested: this.#isTested,
      });
      this.#reads(place.key, positionOf(file, node), first.value);
      return;
    }
    if (callee.kind !== "identifier") return;
    const routine = this.#names.routineOf(callee.name, file);
    if (routine === undefined) return;
    for (const [i, argument] of node.arguments.entries()) {
      const own =
        argument.kind === "namedArgument"
          ? routine.parameters.find(({ name }) => name === argument.name.name)
          : routine.parameters[i];
      // (only a written type holds a call by the text: without one each call is a matter of its own)
      const made = routine.declaration.parameters.find(({ name }) => name.name === own?.name);
      if (own !== undefined && made !== undefined)
        this.#reads(own.id, positionOf(routine.file, made), argument.value);
      if (own?.written == null) continue;
      this.#sites.push({
        key: own.id,
        path: "",
        written: own.written,
        at: positionOf(file, argument),
        value: argument.value,
        isNullWrong: true,
        isUnstarted,
        isTested: this.#isTested,
      });
    }
  }
  /** Two kinds that no `+`, `-` or comparison takes together are wrong by the text alone (rule 5). */
  #inSum(
    node: Extract<Expression, { kind: "binaryExpression" }>,
    file: number,
    isUnstarted: boolean,
  ): void {
    const kindOfSide = (side: Expression) => this.#shown(side, file)[0]?.[1];
    if (node.operator === "otherwise") {
      // (a fallback has the kind of what it stands in for, but where a written union takes both: V30 §18)
      if (this.#landings.has(node)) return;
      this.#late.push(() => {
        const [a, b] = [kindOfSide(node.left), kindOfSide(node.right)];
        if (a === undefined || b === undefined || a === b) return;
        const at = positionOf(file, node);
        this.#faults.push({ at, decidedAt: null, isUnstarted, text: `${a} otherwise ${b}` });
      });
      return;
    }
    if (!["+", "-", "*", "/", "<", "<=", ">", ">="].includes(node.operator)) return;
    this.#late.push(() => {
      const [a, b] = [kindOfSide(node.left), kindOfSide(node.right)];
      if (a === undefined || b === undefined || goTogether(node.operator, a, b)) return;
      this.#faults.push({
        at: positionOf(file, node),
        decidedAt: null,
        isUnstarted,
        text: `${a} ${node.operator} ${b}`,
      });
    });
  }
  /** What is asked of a line once every kind is known. */
  readonly #late: (() => void)[] = [];

  /** The place that an expression names, by the text. */
  #placeOf(
    expression: Expression,
    file: number,
  ): {
    readonly key: string;
    readonly path: string;
    readonly written: TypeAnnotation | null;
  } | null {
    switch (expression.kind) {
      case "identifier": {
        const own = this.#names.uses.get(expression);
        return own === undefined ? null : { key: own.id, path: "", written: own.written };
      }
      case "parenthesizedExpression":
        return this.#placeOf(expression.expression, file);
      case "propertyAccessExpression": {
        const own = this.#placeOf(expression.object, file);
        if (own === null) return null;
        const { name } = expression.property;
        const kind = this.#kindAt(own.key + own.path);
        if (kind === "object") return { ...own, path: `${own.path}.${name}` };
        if ((kind === "list" || kind === "set") && ITEM_NAMES.has(name))
          return { ...own, path: own.path + STEP[kind] };
        return null;
      }
      case "indexExpression": {
        const own = this.#placeOf(expression.object, file);
        if (own === null) return null;
        const type = own.written === null ? null : writtenAt(own.written, own.path);
        const kind =
          this.#kindAt(own.key + own.path) ??
          (type === null || type === "any" ? undefined : shownByType(type)[0]?.[1]);
        return kind === "list" || kind === "dict" ? { ...own, path: own.path + STEP[kind] } : null;
      }
      default:
        return null;
    }
  }
  #kindAt = (key: string): PlaceKind | undefined => {
    const own = this.#settled.get(key);
    if (own === undefined) this.#isWaiting = true;
    return own?.kind;
  };

  /** What goes round in a `for`, or what `addAll` adds. */
  #itemsOf(expression: Expression, file: number): Shown {
    if (expression.kind === "rangeExpression") return one("number");
    const all = this.#shown(expression, file);
    if (all[0]?.[1] === "dict") return one("string");
    const items = all
      .filter(([path]) => path.startsWith(STEP.list) || path.startsWith(STEP.set))
      .map(([path, kind]): readonly [string, PlaceKind] => [path.slice(2), kind]);
    if (items.length > 0) return items;
    const place = this.#placeOf(expression, file);
    if (place === null) return NOTHING;
    const kind = this.#kindAt(place.key + place.path + STEP.list);
    return kind === undefined ? NOTHING : one(kind);
  }
  #sumOf(node: Extract<Statement, { kind: "assignmentStatement" }>, file: number): Shown {
    return this.#joined(
      node.operator === "+=" ? "+" : "-",
      this.#shown(node.target, file),
      this.#shown(node.value, file),
    );
  }
  #joined(operator: string, left: Shown, right: Shown): Shown {
    const [a, b] = [left[0]?.[1], right[0]?.[1]];
    const isMoment = (kind: PlaceKind | undefined) => kind !== undefined && MOMENTS.has(kind);
    if (isMoment(a) || isMoment(b)) {
      if (operator === "-" && isMoment(a) && isMoment(b)) return one("duration");
      return a !== undefined && b !== undefined ? one(isMoment(a) ? a : b) : NOTHING;
    }
    if (operator === "+" || operator === "-") {
      if (a !== undefined && b !== undefined && a !== b) return NOTHING;
      const known = a === undefined ? right : left;
      // (an item of a list that is joined is of the list's kind, and that list may be empty)
      return known.length === 0
        ? NOTHING
        : a === "list"
          ? [...left, ...right.slice(1)]
          : topOf(known);
    }
    if (a === undefined || b === undefined) return NOTHING;
    if (operator === "/" && a === b) return one("number");
    return a === "number" ? one(b) : one(a);
  }

  /** What the text shows of a value. */
  #shown(expression: Expression, file: number): Shown {
    switch (expression.kind) {
      case "numberLiteral":
        return one("number");
      case "stringLiteral":
        return one("string");
      case "booleanLiteral":
      case "typeTestExpression":
        return one("boolean");
      case "durationLiteral":
      case "unitExpression":
        return one(expression.calendar ? "calendarDuration" : "duration");
      case "angleExpression":
        return one("angle");
      case "regexLiteral":
        return one("regex");
      case "rangeExpression":
        return one("range");
      case "showButtonExpression":
      case "showPopupExpression":
        return one("duration");
      case "sayExpression":
        return one("messageHandle");
      case "timerExpression":
        return one("timer");
      case "playMediaExpression":
        return one("media");
      case "showCameraExpression":
        return one("camera");
      case "showPermanentButtonExpression":
        return one("permanentButton");
      case "importTextExpression":
        return one("string");
      case "nullLiteral":
        return NOTHING;
      case "parenthesizedExpression":
        return this.#shown(expression.expression, file);
      case "listLiteral":
        return [
          ["", "list"],
          ...expression.elements.flatMap((cell) => under(STEP.list, this.#shown(cell, file))),
        ];
      case "setLiteral":
        return [
          ["", "set"],
          ...expression.elements.flatMap((cell) => under(STEP.set, this.#shown(cell, file))),
        ];
      case "dictLiteral":
        return [
          ["", "dict"],
          ...expression.entries.flatMap(({ value }) => under(STEP.dict, this.#shown(value, file))),
        ];
      case "objectLiteral":
        return [
          ["", "object"],
          ...expression.properties.flatMap(({ name, value }) =>
            under(`.${name.name}`, this.#shown(value, file)),
          ),
        ];
      case "unaryExpression":
        return expression.operator === "not"
          ? one("boolean")
          : topOf(this.#shown(expression.operand, file));
      case "binaryExpression":
        return this.#binary(expression, file);
      case "interactionExpression":
        return this.#asked(expression, file);
      case "loadExpression":
        return expression.defaultValue === null
          ? NOTHING
          : this.#shown(expression.defaultValue, file);
      case "tagQueryExpression":
        return expression.select === "list"
          ? [
              ["", "list"],
              [STEP.list, expression.catalog === "images" ? "string" : "script"],
            ]
          : one(expression.catalog === "images" ? "string" : "script");
      case "callExpression":
        return this.#called(expression, file);
      case "identifier": {
        const own = this.#names.uses.get(expression);
        if (own !== undefined) return this.#variable(own);
        return this.#names.speakers.has(expression.name) || expression.name === "player"
          ? one("speaker")
          : NOTHING;
      }
      case "propertyAccessExpression":
      case "indexExpression": {
        if (expression.kind === "propertyAccessExpression" && expression.property.name === "length")
          return one("number");
        const place = this.#placeOf(expression, file);
        if (place === null) return NOTHING;
        const type = place.written === null ? null : writtenAt(place.written, place.path);
        if (type === "any") return NOTHING;
        if (type !== null) return shownByType(type);
        const kind = this.#kindAt(place.key + place.path);
        return kind === undefined ? NOTHING : one(kind);
      }
    }
  }
  /**
   * Of a variable its one kind, where it has a value from the start: else it may still be null at the line that copies
   * it, which a play says (#7927 comment 209596). What stands in a list of it hangs on that line too (rule 10).
   */
  #variable(own: Variable): Shown {
    if (own.written !== null) return shownByType(own.written);
    const kind = this.#kindAt(own.id);
    const isParameter = own.routine?.parameters.includes(own) ?? false;
    return kind === undefined || isParameter || !this.#isSetFromStart(own.id) ? NOTHING : one(kind);
  }
  #isSetFromStart(key: string): boolean {
    const made = this.#made.get(key);
    if (made === undefined || this.#isMaking.has(key)) return false;
    this.#isMaking.add(key);
    const isSet = this.#valueOf(made).length > 0;
    this.#isMaking.delete(key);
    return isSet;
  }
  #binary(expression: Extract<Expression, { kind: "binaryExpression" }>, file: number): Shown {
    const { operator } = expression;
    if (operator === "otherwise") {
      const left = this.#shown(expression.left, file);
      return left.length > 0 || !isNull(expression.left)
        ? left
        : this.#shown(expression.right, file);
    }
    if (["+", "-", "*", "/", "%"].includes(operator))
      return this.#joined(
        operator,
        this.#shown(expression.left, file),
        this.#shown(expression.right, file),
      );
    return one("boolean");
  }
  #asked(ask: Extract<Expression, { kind: "interactionExpression" }>, file: number): Shown {
    switch (ask.interactionKind) {
      case "text":
      case "password":
        return one("string");
      case "number":
      case "integer":
        return one("number");
      case "date":
      case "time":
      case "datetime":
      case "boolean":
        return one(ask.interactionKind);
      case "choice":
      case "choices": {
        const kinds = new Set(
          ask.options.map(({ value, expression }) =>
            value === null
              ? this.#optionKind(expression, file)
              : value.kind === "identifier"
                ? "string"
                : this.#shown(value, file)[0]?.[1],
          ),
        );
        const [kind] = kinds;
        const own = kinds.size === 1 && kind !== undefined ? one(kind) : NOTHING;
        return ask.interactionKind === "choice" ? own : [["", "list"], ...under(STEP.list, own)];
      }
      case "form":
        return NOTHING;
    }
  }
  #optionKind(option: Expression, file: number): PlaceKind | undefined {
    const shown = this.#shown(option, file);
    const [top] = shown;
    if (top?.[1] !== "list" && top?.[1] !== "set" && top?.[1] !== "object") return top?.[1];
    const kinds = new Set(
      shown.filter(([path]) => path === STEP.list || path === STEP.set).map(([, kind]) => kind),
    );
    const [kind] = kinds;
    return kinds.size === 1 && kind !== "object" ? kind : undefined;
  }
  #called(call: CallExpression, file: number): Shown {
    const { callee } = call;
    if (callee.kind !== "identifier") {
      const name = callee.kind === "propertyAccessExpression" ? callee.property.name : "";
      const kind = RESULTS.methods.get(name);
      return kind === undefined ? NOTHING : one(kind);
    }
    const routine = this.#names.routineOf(callee.name, file);
    if (routine === undefined) {
      const kind = RESULTS.functions.get(callee.name);
      return kind === undefined ? NOTHING : one(kind);
    }
    const { returnTypeAnnotation } = routine.declaration;
    if (returnTypeAnnotation !== null) return shownByType(returnTypeAnnotation);
    const returns = this.#returns.get(routine) ?? [];
    const isShown = returns.every(
      ({ value }) =>
        value === null ||
        isNull(value) ||
        (!this.#isCalling.has(routine) && this.#within(routine, value)),
    );
    const kind = this.#kindAt(resultOf(routine));
    return isShown && kind !== undefined ? one(kind) : NOTHING;
  }
  readonly #isCalling = new Set<Routine>();
  #within(routine: Routine, value: Expression): boolean {
    this.#isCalling.add(routine);
    const own = this.#shown(value, routine.file).length > 0;
    this.#isCalling.delete(routine);
    return own;
  }
}
const ITEM_NAMES: ReadonlySet<string> = new Set(["first", "last", "random()"]);
const MOMENTS: ReadonlySet<PlaceKind> = new Set(["date", "time", "datetime", "absoluteDateTime"]);

const topOf = (shown: Shown): Shown => shown.filter(([path]) => path === "");
const isNull = (value: Expression | null): boolean =>
  value !== null &&
  (value.kind === "nullLiteral" ||
    (value.kind === "parenthesizedExpression" && isNull(value.expression)));
export const positionOf = (
  file: number,
  { span }: { readonly span: Expression["span"] },
): Position => ({ file, offset: span.start.offset, line: span.start.line + 1 });

function goTogether(operator: string, a: PlaceKind, b: PlaceKind): boolean {
  if (operator === "+" && a === b) return ADDED.has(a);
  if (operator === "-" && a === b) return SUBTRACTED.has(a) || MOMENTS.has(a);
  if (operator === "+" || operator === "-")
    return (MOMENTS.has(a) && SPANS.has(b)) || (operator === "+" && SPANS.has(a) && MOMENTS.has(b));
  if (operator === "*" || operator === "/")
    return SUBTRACTED.has(a) && SUBTRACTED.has(b) && (a === b || a === "number" || b === "number");
  return a === b;
}
const ADDED: ReadonlySet<PlaceKind> = new Set([
  "number",
  "string",
  "list",
  "duration",
  "calendarDuration",
  "angle",
]);
const SUBTRACTED: ReadonlySet<PlaceKind> = new Set([
  "number",
  "duration",
  "calendarDuration",
  "angle",
]);
const SPANS: ReadonlySet<PlaceKind> = new Set(["duration", "calendarDuration"]);

function takes(type: TypeAnnotation, kind: PlaceKind | null): boolean {
  switch (type.kind) {
    case "namedType":
      return kind === null
        ? type.name === "null"
        : type.name === kind || (type.name === "integer" && kind === "number");
    case "optionalType":
      return kind === null || takes(type.value, kind);
    case "unionType":
      return type.members.some((member) => takes(member, kind));
    case "listType":
      return kind === "list";
    case "setType":
      return kind === "set";
    case "dictType":
      return kind === "dict";
  }
}
function shownByType(type: TypeAnnotation): Shown {
  switch (type.kind) {
    case "namedType":
      return type.name === "null" ? NOTHING : one(type.name === "integer" ? "number" : type.name);
    case "optionalType":
      return shownByType(type.value);
    case "unionType": {
      const own = type.members
        .filter((member) => member.kind !== "namedType" || member.name !== "null")
        .map(shownByType);
      return own.length === 1 ? own[0]! : NOTHING;
    }
    case "listType":
      return [["", "list"], ...under(STEP.list, shownByType(type.element))];
    case "setType":
      return [["", "set"], ...under(STEP.set, shownByType(type.element))];
    case "dictType":
      return [["", "dict"], ...under(STEP.dict, shownByType(type.element))];
  }
}
