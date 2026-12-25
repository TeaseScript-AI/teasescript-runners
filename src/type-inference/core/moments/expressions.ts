import { listMethod } from "../../../list-methods.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import { conversionKind, defaultOf, operatorOf, writtenOf } from "../contract.js";
import { toggleItems } from "../contract/kinds.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import type { Item, ItemTag } from "../items.js";
import {
  builtinResult,
  conversionCategory,
  declaredElement,
  declaredMethod,
  declaredResult,
  fixedDeclaredResult,
  formFieldKind,
  interactionCategory,
  methodCategory,
} from "../method-categories.js";
import {
  type Allowed,
  FRACTION,
  kindBits,
  KINDS,
  NULL,
  tagBits,
  WHOLE,
} from "../narrowing/kind-bits.js";
import { givesOf } from "../operation-rows/gives.js";
import { type Operator, operatorRow } from "../operator-table.js";
import { type CoreProgram, joinOperands, type ValueConstraint } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { keyDeclaration, type LoadConstraint } from "../storage/key-index.js";
import type { Script } from "./script.js";
import { below } from "./steps.js";
import { typeValue } from "./types.js";
import {
  COLLECTIONS,
  DICT,
  kindsIn,
  LIST,
  OBJECT,
  OUTSIDE,
  type Part,
  SET,
  UNION,
  UNKNOWN,
  UNMET,
  type Value,
  type Values,
} from "./values.js";

/** What the walk knows where an expression is read. */
export interface Here {
  /** What a variable holds, read from its place. */
  variable(place: PlaceId): Value;
  /** What an operand gave where it stands. */
  operand(value: PlaceId): Value;
  /** What a receiver or an owner is once the code between it and its use has run (V30 §5). */
  receiver(value: PlaceId): Value;
  /** What a call's callee gave. */
  returned(result: PlaceId): Value;
}

type Operation = Extract<ValueConstraint, { readonly kind: "operation" }>;
const STRING = kindBits("string");

/** What each form of expression gives, from what its parts gave. */
export class Expressions {
  readonly #operators = new Map<string, Allowed>();
  readonly #program: CoreProgram;

  public constructor(
    script: Script,
    private readonly definitions: DefinitionIndex,
    private readonly values: Values,
  ) {
    this.#program = script.program;
    this.#stepOf = (value) => script.stepOf(value);
  }

  readonly #stepOf: Script["stepOf"];

  /** `given`, a copy of what the expression `value` gave, as a store or a literal puts it below another value. */
  public put(given: Value, value: PlaceId): Part {
    return this.values.put(given, this.#program.hasOf.has(value) ? null : value);
  }

  /** What the expression `value` stands for gives; an expression of no form named here gives what is not known. */
  public valueOf(value: PlaceId, here: Here): Value {
    const { values } = this;
    const program = this.#program;
    if (program.speakerPlaces.has(value)) return values.unknown;
    const variable = program.occurrenceOf.get(value);
    if (variable !== undefined) return here.variable(variable);
    const projection = program.projOf.get(value);
    if (projection !== undefined)
      return below(values, here.receiver(projection.owner), this.#stepOf(value));
    if (program.hasOf.has(value)) return this.#literal(value, here);
    const result = program.callSites.get(value)?.knownResult();
    if (result !== undefined) return here.returned(result);
    const operation = program.opOf.get(value);
    if (operation !== undefined) return this.#operation(operation, here);
    return program.isHost(value) ? values.outside : values.unknown;
  }

  #kinds(...tags: readonly ItemTag[]): Part {
    return this.values.of(tags.reduce((kinds, tag) => kinds | tagBits(tag), 0));
  }

  /** A value of the kinds `tags`, a list among them, whose elements are of the kinds `element`. */
  #listing(tags: readonly ItemTag[], element: readonly ItemTag[]): Value {
    return this.values.of(this.#kinds(...tags).kinds, { element: this.#kinds(...element) });
  }

  #items(items: readonly Item[]): Part {
    return this.#kinds(...items.map(({ tag }) => tag));
  }

  #literal(literal: PlaceId, here: Here): Value {
    const { values, definitions } = this;
    let unmet = false;
    const cells = (place: PlaceId): readonly Definition[] =>
      (definitions.cellDefs.get(place) ?? []).filter(({ node }) => node.mayRun);
    const given = ({ how, value }: Definition): Part => {
      this.#program.work.charge("momentSteps");
      if (value === undefined) return values.nothing;
      const whole = here.operand(value);
      unmet ||= (whole.marks & UNMET) !== 0;
      const own = how === "elements" ? values.element(whole) : whole;
      return this.put(values.stored(values.copied(own)), value);
    };
    const joined = (place: PlaceId): Part =>
      cells(place).reduce((sum, d) => values.join(sum, given(d)), values.nothing);
    let made: Value = values.nothing;
    for (const { type } of this.#program.hasOf.get(literal)!) {
      let one: Value;
      const own =
        type.kind === "list" && type.element.kind === "ref" ? cells(type.element.place) : [];
      if (type.kind === "list" && (type.element.kind === "never" || own.length > 0)) {
        // (a list written in place knows its elements by position, up to one that brings an unknown number of them)
        one = values.of(LIST, { element: null, length: 0 });
        for (const d of own) one = values.added(one, given(d), d.how === "element");
        one = values.evened(one, literal);
      } else one = typeValue(values, type, joined);
      made = values.join(made, one);
    }
    return unmet ? values.with(made, { marks: made.marks | UNMET }) : made;
  }

  /** `value` without `null`. */
  #present(value: Value): Value {
    return this.values.with(value, { kinds: value.kinds & ~NULL });
  }

  #operation(c: ValueConstraint, here: Here): Value {
    const { values } = this;
    switch (c.kind) {
      case "fallback": {
        const left = here.operand(c.left);
        return values.madeOf(left, values.join(this.#present(left), here.operand(c.right)));
      }
      case "get": {
        const owner = here.receiver(c.receiver);
        return values.madeOf(owner, values.join(values.element(owner), here.operand(c.fallback)));
      }
      case "load":
        return this.#loaded(c, here);
      case "operation":
        return this.#contract(c, here);
      default:
        return values.unknown;
    }
  }

  /** What an operation gives; where no value passes the test before one of its operands, none comes of it either. */
  #contract(c: Operation, here: Here): Value {
    const given = this.#result(c, here);
    // (`and` and `or` may leave their second operand)
    if (c.contract.family === "logic") return given;
    return c.arguments.reduce((made, each) => this.values.madeOf(here.operand(each), made), given);
  }

  #result(c: Operation, here: Here): Value {
    const { values } = this;
    const { family, name } = c.contract;
    const fallback = defaultOf(c);
    const orDefault = (value: Value): Value =>
      fallback === undefined ? value : values.join(value, here.operand(fallback));
    const operator = operatorOf(c);
    if (operator !== null) return this.#operator(c, operator, here);
    switch (family) {
      case "builtin": {
        const result = builtinResult(name);
        return result === undefined ? values.outside : orDefault(this.#kinds(result));
      }
      case "conversion": {
        const conversion = conversionCategory(name);
        if (conversion?.kind === "parses")
          return fallback === undefined ? values.outside : values.unknown;
        if (conversion?.kind !== "converts") return values.unknown;
        const result = this.#kinds(conversionKind(conversion.result));
        return fallback === undefined && conversion.optional
          ? values.with(result, { kinds: result.kinds | NULL })
          : orDefault(result);
      }
      case "interaction":
      case "capture":
        return this.#answer(c);
      case "method": {
        if (c.receiver === null) return values.unknown;
        const receiver = here.receiver(c.receiver);
        return values.madeOf(receiver, this.#method(c, receiver, here));
      }
      // (the player profile's fields: this does not follow them)
      case "speakerField":
        return values.unknown;
      default:
        return this.#row(c);
    }
  }

  /** What an operation's row says by itself, with no operand read; any other row is not known here. */
  #row(c: Operation): Value {
    const gives = givesOf(c);
    if (gives.kind === "value") return this.#kinds(...gives.kinds);
    if (gives.kind === "handle") return this.#kinds(gives.handle);
    if (gives.kind === "list") return this.#listing(["list"], [gives.element]);
    return this.values.unknown;
  }

  #answer(c: Operation): Value {
    const { contract, evidence } = c;
    const { values } = this;
    const asked = interactionCategory(contract.name);
    if (asked?.kind === "toggles")
      return values.with(this.#items(toggleItems(c, [])), {
        element: this.#items(toggleItems(c, ["element"])),
      });
    if (asked?.kind !== "form") return this.#row(c);
    if (evidence?.kind !== "form" || evidence.fields === null) return values.unknown;
    let form = values.of(OBJECT, { parts: null });
    for (const { name, type, optional } of evidence.fields) {
      this.#program.work.charge("momentSteps");
      const kind = type === null ? undefined : formFieldKind(type);
      const answer =
        kind === undefined
          ? values.unknown
          : this.#kinds(kind, ...(optional ? ["null" as const] : []));
      form = values.property(form, values.name(propertyStep(name)), answer);
    }
    return evidence.cancellable ? values.with(form, { kinds: OBJECT | NULL }) : form;
  }

  #operator(c: Operation, operator: Operator, here: Here): Value {
    const { values } = this;
    const operands = c.arguments.map((each) => here.operand(each));
    if (operands.includes(values.nothing)) return values.nothing;
    const joins = joinOperands(c) !== null;
    // (a value of any kind leaves only what the operator gives whatever it is: `text + data` is text)
    const any = operands.map(({ marks }) => (marks & (UNKNOWN | OUTSIDE)) !== 0);
    const sides = operands.map(({ kinds }, at) => (any[at]! ? null : kinds));
    const key = `${operator}.${sides.join(".")}`;
    let kinds = this.#operators.get(key);
    if (kinds === undefined) this.#operators.set(key, (kinds = this.#results(operator, sides)));
    if (joins && kinds !== 0 && (kinds & ~(LIST | SET)) === 0)
      return this.#together(kinds, operands[0]!, operands[1]!);
    // (of kinds the operator does not take it gives nothing: the run fails there, or others come once more is known)
    if (!any.includes(true)) return kinds === 0 ? values.nothing : values.of(kinds);
    // (of a number it does not say whether it is whole, but `1 / data` is a `number` whatever `data` is)
    const numeric = (kinds & (WHOLE | FRACTION)) !== 0 && (operator !== "/" || any[0]!);
    if (kindsIn(kinds).length === 1 && !numeric) return values.of(kinds);
    return operands.includes(values.unknown) ? values.unknown : values.outside;
  }

  /** A new collection of `kinds` with the elements of both. */
  #together(kinds: Allowed, a: Value, b: Value): Value {
    const { values } = this;
    const element = values.join(values.elementOf(a), values.elementOf(b));
    return values.of(kinds, { element: element === values.nothing ? null : values.level(element) });
  }

  /** The kinds an operator gives by its table over each pair of its operands' kinds; `null` stands for every kind. */
  #results(operator: Operator, sides: readonly (Allowed | null)[]): Allowed {
    const [left, right] = sides.map((kinds) => (kinds === null ? KINDS : kindsIn(kinds)));
    let results = 0;
    for (const a of left!)
      for (const b of right ?? [null]) {
        this.#program.work.charge("momentSteps");
        const row = operatorRow(operator, b === null ? [a] : [a, b]);
        if (row !== undefined) results |= tagBits(row.result);
      }
    return results;
  }

  #method(c: Operation, receiver: Value, here: Here): Value {
    const { values } = this;
    const { name } = c.contract;
    const fixed = fixedDeclaredResult(name);
    if (fixed !== undefined) return this.#kinds(fixed);
    const joined = joinOperands(c);
    if (receiver === values.nothing) return receiver;
    const kinds = receiver.kinds & ~NULL;
    if ((receiver.marks & (UNKNOWN | OUTSIDE)) !== 0) return values.unknown;
    if ((kinds & ~(LIST | SET)) === 0) {
      if (joined !== null) return this.#together(kinds, receiver, here.operand(joined[1]));
      if (listMethod(name)?.result === "same") return values.unplaced(this.#present(receiver));
    }
    const method = methodCategory(name);
    if (method === undefined) {
      const declared = kinds === STRING ? declaredMethod("string", name) : undefined;
      if (declared === undefined) return values.unknown;
      const element = declaredElement("string", name);
      return element === undefined
        ? this.#kinds(...declared)
        : this.#listing(declared, element.kinds);
    }
    const { gives } = method;
    if (gives.kind === "declared") {
      const results = kindsIn(kinds).flatMap((kind) => declaredResult(name, gives.kinds, kind));
      // (a list the method makes has elements this does not name)
      return results.some((kind) => (tagBits(kind) & (COLLECTIONS | OBJECT)) !== 0)
        ? values.unknown
        : this.#kinds(...results);
    }
    if (gives.kind === "removed") {
      const element = values.element(receiver);
      return gives.fromList === "element" || kinds === DICT
        ? element
        : (kinds & DICT) === 0
          ? this.#kinds("null")
          : values.join(element, this.#kinds("null"));
    }
    if (gives.kind !== "copy" || (kinds & ~(LIST | SET)) !== 0) return values.unknown;
    const element = values.elements(receiver);
    return values.of(gives.into === "list" ? LIST : SET, {
      element: element && values.level(element),
    });
  }

  /**
   * What a load gives, which checks it (V30 §25, ADR 0021 rule 6.2): under a computed key data from outside; else its
   * key's declared type, or its default's, beside the default itself.
   */
  #loaded(c: LoadConstraint, here: Here): Value {
    const { values } = this;
    const program = this.#program;
    const missing = c.fallback === null ? values.nothing : here.operand(c.fallback);
    if (c.key === null) return values.join(values.outside, missing);
    const declared = c.receiver ?? keyDeclaration(program, c) ?? this.#writtenDefault(c.fallback);
    if (declared !== null) {
      const type = typeValue(values, declared);
      return (type.marks & (UNKNOWN | OUTSIDE | UNION)) !== 0
        ? values.unknown
        : values.join(type, missing);
    }
    // (its check is of the default's type, which the analysis also takes from code that cannot run, #7492: only a plain
    // literal says it by itself)
    const { fallback } = c;
    const plain =
      fallback !== null &&
      program.hasOf.has(fallback) &&
      (missing.kinds & (COLLECTIONS | OBJECT)) === 0 &&
      (missing.kinds & ~NULL) !== 0;
    return plain ? missing : values.unknown;
  }

  /** The type written for the variable that is a load's default; `null` for any other default. */
  #writtenDefault(fallback: PlaceId | null): TypeTerm | null {
    const program = this.#program;
    const variable = fallback === null ? undefined : program.occurrenceOf.get(fallback);
    return variable === undefined ? null : writtenOf(program.place(variable).kind);
  }
}
