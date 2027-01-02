// Where each place of a script gets its values from, by the plan: which lines fill it, with what, and what somebody
// wrote about its type. A place is a variable, a global, or a part of one, by the steps that lead there.
import type { PlanControlFlow } from "../src/plan/control-flow.js";
import { DICT_METHODS } from "../src/dict-operations.js";
import { LIST_METHODS, LIST_PROPERTIES } from "../src/list-methods.js";
import { expressionPlanChildren } from "../src/plan/expression-children.js";
import { instructionExpressions } from "../src/plan/instruction-expressions.js";
import type { ExpressionPlan, Instruction, InstructionPlan, TypePlan } from "../src/plan/model.js";
import { type PlanNames, planNames } from "../src/plan/names.js";
import type { ValueKind } from "../src/values/value-kinds.js";
import type { ProgramPlace } from "../src/plan/program-facts.js";

/** A step into a value: a property by its name, `null` for any element of a list, a set or a dict. */
export type Path = readonly (string | null)[];

/** What a line puts into a place. */
type Value =
  | ExpressionPlan
  /** What the function returns. */
  | { readonly kind: "result"; readonly functionId: number }
  /** Each element of `of`, in turn. */
  | { readonly kind: "each"; readonly of: ExpressionPlan }
  /** What a `fromJson` that is an instruction of its own reads, as `type`. */
  | { readonly kind: "json"; readonly type: TypePlan | null; readonly source: string };

/** A line that fills a place: `path` of the variable or global `slot`. */
export interface Filling {
  readonly instruction: number;
  readonly slot: string;
  readonly path: Path;
  /** `null` for an argument: what its parameter gets is told by the lines that call. */
  readonly value: Value | null;
  /** Which part of `value` goes there: each element of a list that is added to another. */
  readonly within: Path;
  /** Whether the variable is another place for each chain of calls that leads to it. */
  readonly perCall: boolean;
}

/**
 * What a walk from a place to its origins asks: whether a value can come there of which nobody wrote what it holds
 * (`open`), or one out of a written type of which `typed` is true. `endless` is the answer where the walk gives up: at a
 * variable that keeps taking a part of itself, as `a = a.inner`, which is another part each time, and at `DEEPER`.
 */
interface Question {
  readonly open: boolean;
  typed(type: TypePlan): boolean;
  readonly endless: boolean;
}

/** What a walk came by: the places, and how deep into each variable or global it first looked. */
interface Walked {
  readonly places: Set<string>;
  readonly depths: Map<string, number>;
}
const walked = (): Walked => ({ places: new Set(), depths: new Map() });

const MIXED: Question = { open: false, typed: (type) => kindsOf(type).size > 1, endless: false };
/** A walk gives up where it comes back to a variable so many steps deeper than it first did: it could have no end. */
const DEEPER = 6;
/** The slot of a store that names no place, as one into what a call gives back. */
export const NOWHERE = "nowhere";
/** The methods that take one element out of what they are called on, and the properties that give one. */
const ONE_OF: ReadonlySet<string> = new Set([
  ...Object.values(LIST_METHODS).flatMap(({ name, result }) =>
    result === "element" ? [name] : [],
  ),
  ...Object.values(LIST_PROPERTIES).flatMap(({ name, gives }) =>
    gives === "element" ? [name] : [],
  ),
]);
/** The methods whose arguments without a name only say which value they give: a `default:` can be that value. */
const PICKS: ReadonlySet<string> = new Set([
  ...ONE_OF,
  ...Object.values(DICT_METHODS).flatMap(({ name, result }) => (result === "value" ? [name] : [])),
]);

const members = (type: TypePlan): readonly Exclude<TypePlan, { kind: "union" }>[] =>
  type.kind === "union" ? type.members.flatMap(members) : [type];

/** The kinds a type names, `null` left out and a whole number as the number it is. */
export const kindsOf = (type: TypePlan): Set<ValueKind> =>
  new Set(
    members(type).flatMap(({ kind }) => {
      if (kind === "null" || kind === "never") return [];
      return [kind === "integer" ? "number" : kind];
    }),
  );

export const takesNull = (type: TypePlan): boolean =>
  members(type).some(({ kind }) => kind === "null");

/** Whether a number there must be whole. */
export const isWhole = (type: TypePlan): boolean => {
  const kinds = members(type).map(({ kind }) => kind);
  return kinds.includes("integer") && !kinds.includes("number");
};

/**
 * The part of `type` at `path`: `null` where the type leaves it open, `undefined` where it says nothing of it. `bare`
 * is the answer for the elements of a `list`, `set` or `dict` whose type names none. In a script they follow from what
 * goes in, as in a place without a type (ADR 0029); in the type that data from outside is read as, nobody knows them.
 */
function partOf(type: TypePlan, path: Path, bare: null | undefined): TypePlan | null | undefined {
  let now = type;
  for (const step of path) {
    const parts: TypePlan[] = [];
    for (const member of members(now)) {
      if (step === null && "element" in member) {
        if (member.element === null) return bare;
        parts.push(member.element);
      } else if (step !== null && member.kind === "object") {
        const found = member.properties.find(({ name }) => name === step);
        if (found === undefined) return null;
        parts.push(found.type);
      }
    }
    if (parts.length === 0) return undefined;
    now = parts.length === 1 ? parts[0]! : { kind: "union", members: parts };
  }
  return now;
}

/** Whether `type` holds a `list`, `set` or `dict` that names no type for what is in it. */
const hasBare = (type: TypePlan): boolean =>
  members(type).some((each) =>
    "element" in each
      ? each.element === null || hasBare(each.element)
      : each.kind === "object" && each.properties.some((part) => hasBare(part.type)),
  );

export class Origins {
  readonly names: PlanNames;
  /** Every line that fills a place, by the slot. */
  readonly #fillings = new Map<string, Filling[]>();
  /** Those that a store tells: by instruction, a loop's `variable` first and then its `valueVariable`. */
  readonly #stores = new Map<number, Filling[]>();
  /** Those of the calls of `add` and `addAll`, by place. */
  readonly added = new Map<number, Filling>();
  /** Those of a speaker's start values, by its instruction and the property. */
  readonly starts = new Map<string, Filling>();
  /** What each source of data from outside is read as: `null` where nobody wrote it. */
  readonly sources = new Map<string, TypePlan | null>();
  readonly #written = new Map<string, TypePlan>();
  /** What goes into each temporary, and where. */
  readonly #temporaries = new Map<number, { instruction: number; value: Value }[]>();
  readonly #sourcesOf = new Map<Filling, ReadonlySet<string>>();
  /** The places that a line was seen to fill where its text does not name them, for each line. */
  readonly #seen = new Map<Filling, Map<string, Filling>>();
  readonly #plan: InstructionPlan;
  readonly #flow: PlanControlFlow;

  constructor(plan: InstructionPlan, flow: PlanControlFlow, places: readonly ProgramPlace[]) {
    this.#plan = plan;
    this.#flow = flow;
    this.names = planNames(plan, flow);
    this.#collectTemporaries();
    this.#collectFillings(places);
  }

  /** The line that fills a place where `instruction` stores, its `nth` where it binds two variables. */
  storeAt(instruction: number, nth = 0): Filling | undefined {
    return this.#stores.get(instruction)?.[nth];
  }

  /**
   * The line `filling`, where its store went to `path` of `slot`. That can be another place than its text names: a
   * speaker is one and the same under each name that holds it, and a list's `first` is one of its elements.
   */
  at(filling: Filling, slot: string, path: Path): Filling {
    const named = filling.path;
    if (
      slot === filling.slot &&
      path.length === named.length &&
      path.every((step, depth) => step === named[depth])
    )
      return filling;
    let known = this.#seen.get(filling);
    if (known === undefined) this.#seen.set(filling, (known = new Map()));
    const key = `${slot} ${JSON.stringify(path)}`;
    let own = known.get(key);
    if (own === undefined) {
      const perCall = slot === filling.slot && filling.perCall;
      known.set(key, (own = { ...filling, slot, path, perCall }));
      this.#add(own);
    }
    return own;
  }

  /** What the script wrote as the type of `path` in `slot`: `null` where that leaves it open, `undefined` where nothing. */
  writtenAt(slot: string, path: Path): TypePlan | null | undefined {
    const type = this.#written.get(slot);
    return type === undefined ? undefined : partOf(type, path, undefined);
  }

  /** `slot` and `path` as a script would write them. */
  nameOf(slot: string, path: Path): string {
    const [kind, name] = slot.split(" ");
    const start = kind === "variable" ? this.names.variables[Number(name)]!.name : name!;
    return start + path.map((step) => (step === null ? "[]" : `.${step}`)).join("");
  }

  // ---- Collecting them.

  #collectTemporaries(): void {
    this.#plan.instructions.forEach((each, instruction) => {
      const add = (id: number | null | undefined, value: Value): void => {
        if (typeof id !== "number") return;
        const known = this.#temporaries.get(id);
        if (known === undefined) this.#temporaries.set(id, [{ instruction, value }]);
        else known.push({ instruction, value });
      };
      if (each.kind === "prepareReference") add(each.destinationTemporary, each.expression);
      else if (each.kind === "storeTemporary") add(each.temporaryId, each.value);
      else if (each.kind === "callFunction")
        add(each.destinationTemporary, { kind: "result", functionId: each.functionId });
      else if (each.kind === "fileStore" && each.call === "fromJson") {
        const source = sourceAt("fromJson", instruction, each.span.so);
        const type = each.expected ?? null;
        this.sources.set(source, type);
        add(each.destinationTemporary, { kind: "json", type, source });
      }
    });
  }

  #add(filling: Filling): void {
    const known = this.#fillings.get(filling.slot);
    if (known === undefined) this.#fillings.set(filling.slot, [filling]);
    else known.push(filling);
  }

  #collectFillings(places: readonly ProgramPlace[]): void {
    const { instructions } = this.#plan;
    const isSeveral = this.#calledFromSeveral();
    const parameters = new Map<string, string>();
    instructions.forEach((each, at) => {
      if (each.kind !== "bindSuppliedParameter" && each.kind !== "bindDefaultParameter") return;
      const { name, placeType } = this.#flow.functionById(each.functionId)!.parameters[
        each.parameterIndex
      ]!;
      const slot = this.#declared(name, at);
      parameters.set(`${each.functionId} ${name}`, slot);
      if (placeType !== undefined) this.#written.set(slot, placeType);
    });
    // The written types first: whether a place is one for each call hangs on them.
    instructions.forEach((each, at) => {
      if (
        (each.kind === "declareGlobal" || each.kind === "declareBinding") &&
        each.placeType !== undefined
      )
        this.#written.set(
          each.kind === "declareGlobal" ? `global ${each.name}` : this.#declared(each.name, at),
          each.placeType,
        );
    });
    const fill = (
      instruction: number,
      slot: string,
      path: Path,
      value: Value | null,
      within: Path = [],
    ): Filling => {
      const written = this.#written.get(slot);
      const [kind, id] = slot.split(" ");
      const variable = kind === "variable" ? this.names.variables[Number(id)]! : null;
      const inside =
        variable === null || variable.kind === "root"
          ? null
          : this.#flow.functionOf(variable.scope.at);
      const filling: Filling = {
        instruction,
        slot,
        path,
        value,
        within,
        perCall:
          inside !== null && isSeveral(inside.id) && (written === undefined || hasBare(written)),
      };
      this.#add(filling);
      return filling;
    };
    instructions.forEach((each, at) => {
      switch (each.kind) {
        case "declareGlobal":
          this.#stores.set(at, [fill(at, `global ${each.name}`, [], each.value)]);
          return;
        case "declareBinding":
          this.#stores.set(at, [fill(at, this.#declared(each.name, at), [], each.value)]);
          return;
        case "assign": {
          const { slot, path } = this.#whereOf(each.target, at) ?? { slot: NOWHERE, path: [] };
          this.#stores.set(at, [fill(at, slot, path, each.value)]);
          return;
        }
        case "loopStart": {
          if (each.loopKind !== "for") return;
          const { variable, valueVariable, expression: of } = each;
          this.#stores.set(
            at,
            [variable, ...(valueVariable === undefined ? [] : [valueVariable])].map((name) =>
              fill(at, this.#declared(name, at), [], { kind: "each", of }),
            ),
          );
          return;
        }
        case "declareSpeaker":
          for (const { name, value } of each.properties)
            this.starts.set(`${at} ${name}`, fill(at, `global ${each.name}`, [name], value));
          return;
        case "callFunction":
          for (const { parameterName, value } of each.arguments) {
            const slot = parameters.get(`${each.functionId} ${parameterName}`);
            if (slot !== undefined) fill(at, slot, [], value);
          }
          return;
        case "bindSuppliedParameter":
        case "bindDefaultParameter": {
          const { name } = this.#flow.functionById(each.functionId)!.parameters[
            each.parameterIndex
          ]!;
          const value = each.kind === "bindDefaultParameter" ? each.value : null;
          this.#stores.set(at, [
            fill(at, parameters.get(`${each.functionId} ${name}`)!, [], value),
          ]);
          return;
        }
        case "returnValue": {
          const inside = this.#flow.functionOf(at);
          if (inside !== null) fill(at, `result ${inside.id}`, [], each.value);
          return;
        }
        default:
      }
    });
    const placeOf = new Map(
      places.map(({ instruction, span }, place) => [`${instruction} ${span.so} ${span.eo}`, place]),
    );
    instructions.forEach((instruction, at) =>
      eachExpression(instructionExpressions(instruction), (each) => {
        if (each.kind === "storageLoad")
          this.sources.set(sourceAt("load", at, each.span.so), each.type);
        if (each.kind !== "call") return;
        const { callee, span } = each;
        if (callee.kind === "identifier" && callee.name === "fromJson")
          this.sources.set(sourceAt("fromJson", at, span.so), each.expected ?? null);
        if (callee.kind !== "property" || (callee.name !== "add" && callee.name !== "addAll"))
          return;
        const where = this.#whereOf(callee.object, at) ?? { slot: NOWHERE, path: [] };
        const value = each.arguments[0]?.value;
        const place = placeOf.get(`${at} ${span.so} ${span.eo}`);
        if (value === undefined || place === undefined) return;
        const path = [...where.path, null];
        this.added.set(
          place,
          fill(at, where.slot, path, value, callee.name === "add" ? [] : [null]),
        );
      }),
    );
  }

  /** The variable `name` that `instruction` declares. */
  #declared(name: string, instruction: number): string {
    const found = this.names.declaredAt(instruction).find((each) => each.name === name);
    if (found === undefined) throw new Error(`Instruction ${instruction} declares no ${name}.`);
    return `variable ${found.id}`;
  }

  /**
   * Whether function `id` runs for more than one chain of calls. The block of a timer, a button, a sound or a video
   * belongs to the line that starts that, whose variables it shares.
   */
  #calledFromSeveral(): (id: number) => boolean {
    const calls = new Map<number, number[]>();
    this.#plan.instructions.forEach((each, at) => {
      for (const id of calledBy(each)) calls.set(id, [...(calls.get(id) ?? []), at]);
    });
    const answers = new Map<number, boolean>();
    const isSeveral = (id: number): boolean => {
      const known = answers.get(id);
      if (known !== undefined) return known;
      // A function that calls itself is called from there too.
      answers.set(id, true);
      const from = calls.get(id) ?? [];
      const answer =
        from.length > 1 ||
        from.some((at) => {
          const inside = this.#flow.functionOf(at);
          return inside !== null && isSeveral(inside.id);
        });
      answers.set(id, answer);
      return answer;
    };
    return isSeveral;
  }

  #slotOf(name: string, instruction: number): string | null {
    const target = this.names.readsAt(instruction).get(name);
    if (target === undefined) return null;
    return target.kind === "global" ? `global ${target.name}` : `variable ${target.variable.id}`;
  }

  /** The place that `expression` leads to, or `null` where it names none, as what a call gives back. */
  #whereOf(
    expression: ExpressionPlan,
    instruction: number,
  ): { readonly slot: string; readonly path: Path } | null {
    switch (expression.kind) {
      case "identifier": {
        const slot = this.#slotOf(expression.name, instruction);
        return slot === null ? null : { slot, path: [] };
      }
      case "group":
        return this.#whereOf(expression.expression, instruction);
      case "property":
      case "index": {
        const where = this.#whereOf(expression.object, instruction);
        const step = expression.kind === "property" ? expression.name : null;
        return where === null ? null : { slot: where.slot, path: [...where.path, step] };
      }
      case "preparedReference": {
        const [from, ...others] = this.#temporaries.get(expression.temporaryId) ?? [];
        if (from === undefined || others.length > 0 || !isExpression(from.value)) return null;
        return this.#whereOf(from.value, from.instruction);
      }
      default:
        return null;
    }
  }

  // ---- Following them back.

  /** Whether what `filling` puts `below` its place can come out of a written type that leaves it open or names several kinds. */
  isMixed(filling: Filling, below: Path): boolean {
    return this.follow(MIXED, filling, below);
  }

  /** `question` of the part `below` the place of `filling`, of what this line alone brings there. */
  follow(question: Question, filling: Filling, below: Path): boolean {
    const { value, instruction, within, slot, path } = filling;
    // What a parameter gets is what the lines that call give it.
    if (value === null) return this.#comes(question, slot, [...path, ...below], walked());
    return this.#follow(question, value, instruction, [...within, ...below], walked());
  }

  /** The same of all that comes to `path` of `slot`, by whatever line. */
  comes(question: Question, slot: string, path: Path): boolean {
    return this.#comes(question, slot, path, walked());
  }

  #comes(question: Question, slot: string, path: Path, seen: Walked): boolean {
    const written = this.writtenAt(slot, path);
    if (written !== undefined) return written === null || question.typed(written);
    const key = `${slot} ${JSON.stringify(path)}`;
    if (seen.places.has(key)) return false;
    seen.places.add(key);
    // A dict's `values` lead to what it holds, but an object can have a property of that name.
    const values = path.indexOf("values");
    if (values >= 0 && this.#comes(question, slot, path.toSpliced(values, 1), seen)) return true;
    const first = seen.depths.get(slot);
    if (first === undefined) seen.depths.set(slot, path.length);
    else if (path.length > first + DEEPER) return question.endless;
    return (this.#fillings.get(slot) ?? []).some((filling) => {
      const { value, instruction, within } = filling;
      const above = filling.path;
      if (value === null || above.length > path.length) return false;
      if (!above.every((step, depth) => step === path[depth])) return false;
      return (
        (question.endless && this.#descends(filling)) ||
        this.#follow(question, value, instruction, [...within, ...path.slice(above.length)], seen)
      );
    });
  }

  /** Whether `filling` puts a part of its place into that place, as `a = a.inner`. */
  #descends({ slot, path, value, instruction }: Filling): boolean {
    if (value === null || !isExpression(value)) return false;
    const from = this.#whereOf(value, instruction);
    return from !== null && from.slot === slot && from.path.length > path.length;
  }

  #follow(question: Question, value: Value, at: number, path: Path, seen: Walked): boolean {
    const on = (next: Value, below: Path): boolean => this.#follow(question, next, at, below, seen);
    const outside = (type: TypePlan | null): boolean => {
      const part = type === null ? null : partOf(type, path, null);
      return part === null ? question.open : part !== undefined && question.typed(part);
    };
    const [step, ...rest] = path;
    switch (value.kind) {
      case "result":
        return this.#comes(question, `result ${value.functionId}`, path, seen);
      case "each":
        return on(value.of, [null, ...path]);
      case "json":
        return outside(value.type);
      case "group":
        return on(value.expression, path);
      case "identifier": {
        const slot = this.#slotOf(value.name, at);
        return slot !== null && this.#comes(question, slot, path, seen);
      }
      case "temporary":
      case "preparedReference":
        return (this.#temporaries.get(value.temporaryId) ?? []).some((each) =>
          this.#follow(question, each.value, each.instruction, path, seen),
        );
      case "property":
        // A dict's `values`, and a list's `first`: an object can have a property of that name as well.
        return (
          on(value.object, [value.name, ...path]) ||
          (value.name === "values" && on(value.object, path)) ||
          (ONE_OF.has(value.name) && on(value.object, [null, ...path]))
        );
      case "index":
        return on(value.object, [null, ...path]);
      case "list":
      case "set":
        return step === null && value.elements.some((each) => on(each, rest));
      case "dict":
        return step === null && value.entries.some((each) => on(each.value, rest));
      case "object":
        return value.properties.some((each) => each.name === step && on(each.value, rest));
      case "binary":
        return (
          ["+", "-", "otherwise"].includes(value.operator) &&
          (on(value.left, path) || on(value.right, path))
        );
      case "storageLoad":
        return (
          outside(value.type) ||
          (value.type === null && value.default !== null && on(value.default, path))
        );
      case "call": {
        const { callee } = value;
        if (callee.kind !== "property") {
          if (callee.kind === "identifier" && callee.name === "fromJson")
            return outside(value.expected ?? null);
          return value.arguments.some(
            ({ value: each }) => on(each, path) || on(each, [null, ...path]),
          );
        }
        return (
          value.arguments.some(
            (each) =>
              !(each.kind === "positional" && PICKS.has(callee.name)) && on(each.value, path),
          ) || on(callee.object, ONE_OF.has(callee.name) ? [null, ...path] : path)
        );
      }
      default:
        return false;
    }
  }

  // ---- What comes from outside.

  /** The sources of data from outside, by `sourceAt`, of which something can come into what `filling` brings. */
  sourcesOf(filling: Filling): ReadonlySet<string> {
    const known = this.#sourcesOf.get(filling);
    if (known !== undefined) return known;
    const found = new Set<string>();
    this.#sourcesOf.set(filling, found);
    const slots = new Set<string>();
    const temporaries = new Set<number>();
    const pending: { value: Value; at: number }[] = [];
    const slot = (name: string | null): void => {
      if (name === null || slots.has(name)) return;
      slots.add(name);
      for (const { value, instruction } of this.#fillings.get(name) ?? [])
        if (value !== null) pending.push({ value, at: instruction });
    };
    if (filling.value === null) slot(filling.slot);
    else pending.push({ value: filling.value, at: filling.instruction });
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const { value, at } = next;
      if (value.kind === "result") slot(`result ${value.functionId}`);
      else if (value.kind === "json") found.add(value.source);
      else
        eachExpression([value.kind === "each" ? value.of : value], (each) => {
          if (each.kind === "identifier") slot(this.#slotOf(each.name, at));
          else if (each.kind === "temporary" || each.kind === "preparedReference") {
            if (temporaries.has(each.temporaryId)) return;
            temporaries.add(each.temporaryId);
            for (const { value: from, instruction } of this.#temporaries.get(each.temporaryId) ??
              [])
              pending.push({ value: from, at: instruction });
          } else {
            const source = sourceAt(
              each.kind === "storageLoad" ? "load" : "fromJson",
              at,
              each.span.so,
            );
            if (this.sources.has(source)) found.add(source);
          }
        });
    }
    return found;
  }

  /** Whether a value of `kind` can come at `path` of what `source` reads: the run repairs what its type does not take. */
  takes(source: string, path: Path, kind: string): boolean {
    const type = this.sources.get(source) ?? null;
    const part = type === null ? null : partOf(type, path, null);
    return (
      part === null || (part !== undefined && [...kindsOf(part)].some((each) => each === kind))
    );
  }
}

/** A place where data from outside is read: a `load` or a `fromJson`, by its instruction and where it is written. */
export const sourceAt = (word: "load" | "fromJson", instruction: number, offset: number): string =>
  `${word} ${instruction} ${offset}`;

const isExpression = (value: Value): value is ExpressionPlan =>
  value.kind !== "result" && value.kind !== "each" && value.kind !== "json";

/** The functions that `instruction` calls, and those of the blocks it starts. */
function calledBy(instruction: Instruction): readonly number[] {
  switch (instruction.kind) {
    case "callFunction":
      return [instruction.functionId];
    case "startTimer":
    case "showPermanentButton":
      return instruction.handlerFunctionId === null ? [] : [instruction.handlerFunctionId];
    case "playMedia": {
      const { cues, finishFunctionId } = instruction;
      const blocks = cues.map(({ functionId }) => functionId);
      return finishFunctionId === null ? blocks : [...blocks, finishFunctionId];
    }
    default:
      return [];
  }
}

/** Calls `visit` with each of `roots` and with every expression below them. */
function eachExpression(
  roots: readonly ExpressionPlan[],
  visit: (expression: ExpressionPlan) => void,
): void {
  const pending = [...roots];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    visit(next);
    for (const child of expressionPlanChildren(next)) pending.push(child);
  }
}
