import type { PlaceId } from "../../graph.js";
import { conversionKind, defaultOf, operatorOf, writtenOf } from "../contract.js";
import { importItems, toggleItems } from "../contract/kinds.js";
import { unitKind } from "../contract/terms.js";
import { type Definition, type DefinitionIndex, keyOf } from "../definitions.js";
import type { Item, ItemTag } from "../items.js";
import {
  builtinResult,
  clockResult,
  contractKind,
  conversionCategory,
  declaredElement,
  declaredMethod,
  declaredResult,
  fixedDeclaredResult,
  formFieldKind,
  interactionCategory,
  mediaKinds,
  mediaRequest,
  memberResult,
  methodCategory,
  shownResult,
  tagQueryElement,
  tagQueryPick,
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
import { type Operator, operatorRow } from "../operator-table.js";
import { type CoreProgram, joinOperands, type ValueConstraint } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { keyDeclaration, type LoadConstraint } from "../storage/key-index.js";
import type { Script } from "./script.js";
import { below } from "./steps.js";
import { typeValue } from "./types.js";
import {
  DICT,
  kindsIn,
  LIST,
  OBJECT,
  OUTSIDE,
  PARTIAL,
  SET,
  UNION,
  UNKNOWN,
  UNMET,
  type Value,
  type Values,
} from "./values.js";

/** How many variables the type of a load's default is followed through. */
const FOLLOWED = 8;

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
  /** A place's written type, else what it ever took. */
  took(place: PlaceId): Value;
}

type Operation = Extract<ValueConstraint, { readonly kind: "operation" }>;
const [STRING, BOOLEAN] = [kindBits("string"), kindBits("boolean")];
const COLLECTIONS = LIST | SET | DICT;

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

  #kinds(...tags: readonly ItemTag[]): Value {
    return this.values.of(tags.reduce((kinds, tag) => kinds | tagBits(tag), 0));
  }

  /** A value of the kinds `tags`, a list among them, whose elements are of the kinds `element`. */
  #listing(tags: readonly ItemTag[], element: readonly ItemTag[]): Value {
    return this.values.of(this.#kinds(...tags).kinds, { element: this.#kinds(...element) });
  }

  #items(items: readonly Item[]): Value {
    return this.#kinds(...items.map(({ tag }) => tag));
  }

  #literal(literal: PlaceId, here: Here): Value {
    const { values, definitions } = this;
    const cells = (place: PlaceId): readonly Definition[] =>
      (definitions.cellDefs.get(place) ?? []).filter(({ node }) => node.mayRun);
    const given = ({ how, value }: Definition): Value => {
      this.#program.work.charge("momentSteps");
      if (value === undefined) return values.nothing;
      const whole = here.operand(value);
      return values.stored(values.copied(how === "elements" ? values.element(whole) : whole));
    };
    const joined = (place: PlaceId): Value =>
      cells(place).reduce((sum, d) => values.join(sum, given(d)), values.nothing);
    let made = values.nothing;
    for (const { type } of this.#program.hasOf.get(literal)!) {
      let one: Value;
      const own =
        type.kind === "list" && type.element.kind === "ref" ? cells(type.element.place) : [];
      if (type.kind === "list" && (type.element.kind === "never" || own.length > 0)) {
        // (a list written in place knows its elements by position, up to one that brings an unknown number of them)
        one = values.of(LIST, { element: null, length: 0 });
        for (const d of own) one = values.added(one, given(d), d.how === "element");
      } else one = typeValue(values, type, joined);
      made = values.join(made, one);
    }
    return made;
  }

  /** `value` without `null`. */
  #present(value: Value): Value {
    return this.values.with(value, { kinds: value.kinds & ~NULL });
  }

  #operation(c: ValueConstraint, here: Here): Value {
    const { values } = this;
    switch (c.kind) {
      case "fallback":
        return values.join(this.#present(here.operand(c.left)), here.operand(c.right));
      case "get":
        return values.join(values.element(here.receiver(c.receiver)), here.operand(c.fallback));
      case "load":
        return this.#loaded(c, here);
      case "operation":
        return this.#contract(c, here);
      default:
        return values.unknown;
    }
  }

  #contract(c: Operation, here: Here): Value {
    const { values } = this;
    const { family, name } = c.contract;
    const fallback = defaultOf(c);
    const orDefault = (value: Value): Value =>
      fallback === undefined ? value : values.join(value, here.operand(fallback));
    const operator = operatorOf(c);
    if (operator !== null) {
      const given = this.#operator(c, operator, here);
      const met = c.arguments.every((each) => (here.operand(each).marks & UNMET) === 0);
      return met || given === values.nothing
        ? given
        : values.with(given, { marks: given.marks | UNMET });
    }
    switch (family) {
      case "interpolation":
        return values.of(STRING);
      case "logic":
      case "typeTest":
      case "comparison":
        return values.of(BOOLEAN);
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
      case "say":
        return this.#kinds("messageHandle");
      case "timer":
      case "media":
      case "range":
        return this.#kinds(family);
      case "unit":
      case "angle":
        return this.#kinds(unitKind(family, name));
      case "tagQuery": {
        const [element, picked] = [tagQueryElement(name), tagQueryPick(name)];
        if (element !== undefined) return this.#listing(["list"], [element]);
        return picked === undefined ? values.unknown : this.#kinds(picked);
      }
      case "clock":
        return this.#kinds(clockResult(name) ?? "unknown");
      case "numeric":
      case "random": {
        const named = c.named.map((argument) => argument.name);
        const kind = contractKind(name, c.arguments.length, named);
        return kind === undefined ? values.unknown : this.#kinds(kind);
      }
      case "member": {
        const kinds = memberResult(name);
        return kinds === undefined ? values.unknown : this.#kinds(...kinds);
      }
      case "method":
        return c.receiver === null
          ? values.unknown
          : this.#method(c, here.receiver(c.receiver), here);
      default: {
        const shown = shownResult(name);
        return shown === undefined ? values.unknown : this.#kinds(shown);
      }
    }
  }

  #answer(c: Operation): Value {
    const { contract, evidence } = c;
    const { family, name } = contract;
    const { values } = this;
    const media = mediaRequest(family, name, evidence);
    if (media !== undefined) return this.#kinds(...mediaKinds(media, []));
    const asked = interactionCategory(name);
    if (asked?.kind === "asks") return this.#kinds(asked.result);
    if (asked?.kind === "import") return this.#items(importItems([]));
    if (asked?.kind === "toggles")
      return values.with(this.#items(toggleItems(c, [])), {
        element: this.#items(toggleItems(c, ["element"])),
      });
    if (asked?.kind !== "form" || evidence?.kind !== "form" || evidence.fields === null)
      return values.unknown;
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
    const collections = operands.every(
      ({ kinds, marks }) => (kinds & (LIST | SET)) !== 0 && (marks & OUTSIDE) === 0,
    );
    const joins = joinOperands(c) !== null;
    if (joins && collections) return values.unplaced(values.join(operands[0]!, operands[1]!));
    // (a value of any kind leaves only what the operator gives whatever it is: `text + data` is text)
    const any = operands.map(({ marks }) => (marks & (UNKNOWN | OUTSIDE)) !== 0);
    const sides = operands.map(({ kinds }, at) => (any[at]! ? null : kinds));
    const key = `${operator}.${sides.join(".")}`;
    let kinds = this.#operators.get(key);
    if (kinds === undefined) this.#operators.set(key, (kinds = this.#results(operator, sides)));
    if (joins && kinds !== 0 && (kinds & ~(LIST | SET)) === 0) {
      const elements = operands.map((each) => values.element(each));
      return values.of(kinds, { element: values.join(elements[0]!, elements[1]!) });
    }
    if (!any.includes(true)) return kinds === 0 ? values.unknown : values.of(kinds);
    // (of a number it does not say whether it is whole, but `1 / data` is a `number` whatever `data` is)
    const numeric = (kinds & (WHOLE | FRACTION)) !== 0 && (operator !== "/" || any[0]!);
    if (kindsIn(kinds).length === 1 && !numeric) return values.of(kinds);
    return operands.includes(values.unknown) ? values.unknown : values.outside;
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
      if (joined !== null) return values.unplaced(values.join(receiver, here.operand(joined[1])));
      if (name === "difference" || name === "intersection")
        return values.unplaced(this.#present(receiver));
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
    if ((kinds & ~(LIST | SET)) !== 0) return values.unknown;
    return values.of(gives.into === "list" ? LIST : SET, { element: receiver.element });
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
    const declared = c.receiver ?? keyDeclaration(program, c);
    if (declared !== null) {
      const type = typeValue(values, declared);
      return (type.marks & (UNKNOWN | OUTSIDE | UNION)) !== 0
        ? values.unknown
        : values.join(type, missing);
    }
    // (the check is of the default's type, not of what it holds: `xs[0]` holds 5 and may be of a list of `integer?`)
    const sources = c.fallback === null ? null : this.#literalsBehind(c.fallback);
    if (sources === null) return values.unknown;
    const type = sources.reduce((sum, place) => values.join(sum, here.took(place)), missing);
    // (a list's, a dict's or an object's default does not say what a stored one holds)
    const plain = (type.kinds & (COLLECTIONS | OBJECT)) === 0 && (type.kinds & ~NULL) !== 0;
    return plain && (type.marks & (UNKNOWN | OUTSIDE | UNION | PARTIAL)) === 0
      ? type
      : values.unknown;
  }

  /**
   * The variables a default's type comes from, where all they ever take says it: each has a written type, or takes only
   * literals and other such variables. `null` for any other default, and for one behind more than `FOLLOWED` variables.
   */
  #literalsBehind(fallback: PlaceId): readonly PlaceId[] | null {
    const program = this.#program;
    const met = new Set<PlaceId>();
    const pending = [fallback];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      program.work.charge("momentSteps");
      const variable = program.occurrenceOf.get(at);
      if (variable === undefined && !program.hasOf.has(at)) return null;
      if (variable === undefined || met.has(variable)) continue;
      if (met.size === FOLLOWED || program.isHost(variable)) return null;
      met.add(variable);
      if (writtenOf(program.place(variable).kind) !== null) continue;
      const given = this.#givenTo(variable);
      if (given === null) return null;
      pending.push(...given);
    }
    return [...met];
  }

  readonly #given = new Map<PlaceId, readonly PlaceId[] | null>();

  /** The variables a variable takes, each once; `null` where it takes anything else that is no literal. */
  #givenTo(variable: PlaceId): readonly PlaceId[] | null {
    const program = this.#program;
    const known = this.#given.get(variable);
    if (known !== undefined) return known;
    const read = new Map<PlaceId, PlaceId>();
    const stores = this.definitions.byKey.get(keyOf(variable, [])) ?? [];
    program.work.charge("momentSteps", stores.length);
    const proven = stores.every(({ kind, value, how, node }) => {
      if (!node.mayRun || how === "no-value") return true;
      if (value === undefined || kind !== "whole") return false;
      const source = program.occurrenceOf.get(value);
      if (source !== undefined) read.set(source, value);
      return source !== undefined || program.hasOf.has(value);
    });
    const given = proven ? [...read.values()] : null;
    this.#given.set(variable, given);
    return given;
  }
}
