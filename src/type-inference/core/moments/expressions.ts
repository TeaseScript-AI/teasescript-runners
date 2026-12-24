import { listMethod } from "../../../list-methods.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { FormFieldEvidence, PlaceId, TypeTerm } from "../../graph.js";
import { conversionKind, defaultOf, operatorOf, writtenOf } from "../contract.js";
import { toggleItems } from "../contract/kinds.js";
import { kindedCallOf } from "../contract/operations.js";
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
import { callResults, type Operator, operatorRow } from "../operator-table.js";
import { type CoreProgram, joinOperands, type ValueConstraint } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import { keyDeclaration, type LoadConstraint } from "../storage/key-index.js";
import type { Script } from "./script.js";
import { choiceLabels } from "../contract/choices.js";
import { find } from "./maps.js";
import { below } from "./steps.js";
import { typeValue } from "./types.js";
import {
  BORROWED,
  COLLECTIONS,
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
  EITHER,
  LACKED,
  type Value,
  type Values,
} from "./values.js";

/** What the walk knows where an expression is read. */
export interface Here {
  /** TRIAL: whether this is code that nothing runs, walked by itself. */
  readonly draft: boolean;
  /** What a variable holds, read from its place. */
  variable(place: PlaceId): Value;
  /** What an operand gave where it stands. */
  operand(value: PlaceId): Value;
  /** The same, without what only a test around the body says of it (V30 §13). */
  asked(value: PlaceId): Value;
  /** What a receiver or an owner is once the code between it and its use has run (V30 §5). */
  receiver(value: PlaceId): Value;
  /** What a call's callee gave. */
  returned(result: PlaceId): Value;
}

type Operation = Extract<ValueConstraint, { readonly kind: "operation" }>;
type KindedCallShape = NonNullable<ReturnType<typeof kindedCallOf>>;
const [STRING, BOOLEAN] = [kindBits("string"), kindBits("boolean")];
/** The kinds a form's field may start as (V30 §20). */
const STARTS = ["string", "boolean", "date", "time", "datetime"].reduce(
  (kinds, kind) => kinds | kindBits(kind as "string"),
  WHOLE | FRACTION,
);

/** What each form of expression gives, from what its parts gave. */
/** The kinds an operand may be of, a number that may be whole as both; `null` for any. */
const sideOf = ({ kinds, marks }: Value): readonly ValueKind[] | null =>
  (marks & (UNKNOWN | OUTSIDE)) !== 0
    ? null
    : (marks & EITHER) !== 0
      ? ["integer", ...kindsIn(kinds)]
      : kindsIn(kinds);

export class Expressions {
  readonly #operators = new Map<string, readonly ItemTag[]>();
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
    let unmet = false;
    const cells = (place: PlaceId): readonly Definition[] =>
      (definitions.cellDefs.get(place) ?? []).filter(({ node }) => here.draft || node.mayRun);
    const given = ({ how, value }: Definition): Value => {
      values.charge();
      if (value === undefined) return values.nothing;
      const whole = here.operand(value);
      unmet ||= (whole.marks & UNMET) !== 0;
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
        return values.madeOf(left, values.join(this.#present(left), this.#instead(c.right, here)));
      }
      case "get": {
        const owner = here.receiver(c.receiver);
        const other = this.#instead(c.fallback, here);
        return values.madeOf(owner, values.join(values.element(owner), other));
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

  /** What stands in for a value that is not there: whether it comes by, only a run knows. */
  #instead(fallback: PlaceId, here: Here): Value {
    return this.values.doubted(here.operand(fallback));
  }

  #result(c: Operation, here: Here): Value {
    const { values } = this;
    const { family, name } = c.contract;
    const fallback = defaultOf(c);
    const orDefault = (value: Value): Value =>
      fallback === undefined ? value : values.join(value, this.#instead(fallback, here));
    const operator = operatorOf(c);
    if (operator !== null) return this.#operator(c, operator, here);
    const kinded = kindedCallOf(c, this.#program);
    if (kinded !== null) return this.#computed(kinded, c, here);
    switch (family) {
      case "builtin": {
        const result = builtinResult(name);
        return result === undefined ? values.outside : orDefault(this.#kinds(result));
      }
      case "conversion": {
        const conversion = conversionCategory(name);
        if (conversion?.kind === "parses")
          return fallback === undefined ? values.outside : this.#open(here.operand(fallback));
        if (conversion?.kind !== "converts") return values.unknown;
        const result = this.#kinds(conversionKind(conversion.result));
        return fallback === undefined && conversion.optional
          ? values.with(result, { kinds: result.kinds | NULL })
          : orDefault(result);
      }
      case "interaction":
      case "capture":
        return this.#answer(c, here);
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

  #answer(c: Operation, here: Here): Value {
    const { contract, evidence } = c;
    const { values } = this;
    const asked = interactionCategory(contract.name);
    if (asked?.kind === "options") return this.#chosen(c, here);
    if (asked?.kind === "toggles")
      return values.with(this.#items(toggleItems(c, [])), {
        element: this.#items(toggleItems(c, ["element"])),
      });
    if (asked?.kind !== "form") return this.#row(c);
    if (evidence?.kind !== "form" || evidence.fields === null) return values.unknown;
    let form = values.of(OBJECT, { parts: null });
    const place = c.named.find((argument) => argument.name === "fields")?.value;
    const fields = place === undefined ? values.unknown : here.operand(place);
    for (const written of evidence.fields) {
      values.charge();
      const step = values.name(propertyStep(written.name));
      const answer = this.#field(written, find(fields.parts, step) ?? values.unknown);
      form = values.property(
        form,
        step,
        written.optional ? values.join(answer, values.of(NULL)) : answer,
      );
    }
    return evidence.cancellable ? values.with(form, { kinds: OBJECT | NULL }) : form;
  }

  /** What a form's field answers, as the form decides it when it opens: by its `type:`, its options or its start (V30 §20). */
  #field({ type, typed, options, list }: FormFieldEvidence, given: Value): Value {
    const { values } = this;
    const kind = type === null ? undefined : formFieldKind(type);
    if (kind !== undefined) return this.#kinds(kind);
    if (typed && type !== "cycle") return values.unknown;
    const part = (name: string): Value =>
      find(given.parts, values.name(propertyStep(name))) ??
      ((given.marks & (UNKNOWN | OUTSIDE | PARTIAL)) === 0 ? values.nothing : values.unknown);
    const closed = (value: Value): boolean => (value.marks & (UNKNOWN | OUTSIDE)) === 0;
    const isObject = (given.kinds & ~NULL) === OBJECT;
    if (list) return this.#button(given);
    const start = isObject ? part("value") : given;
    if (!closed(start) || !closed(given)) return values.unknown;
    if (options && !typed && start.kinds === BOOLEAN) return start;
    if (options && (start.kinds & BOOLEAN) !== 0) return values.unknown;
    if (options || typed) return this.#button(part("options"));
    const kinds = start.kinds & STARTS;
    return kinds === 0 || isObject !== ((given.kinds & OBJECT) !== 0) ? values.unknown : values.of(kinds);
  }

  /** What a call gives whose arguments' kinds decide it, `abs` or `max` (V30 §13, §16). */
  #computed({ name, compared }: KindedCallShape, c: Operation, here: Here): Value {
    const { values } = this;
    let operands = c.arguments.map((each) => here.asked(each));
    if (compared !== null) {
      const [list] = operands;
      if ((list!.marks & (UNKNOWN | OUTSIDE)) !== 0) operands = [values.unknown];
      else {
        let element = values.element(list!);
        for (const step of compared.slice(1))
          element = find(element.parts, values.name(step)) ?? values.unknown;
        operands = [element];
      }
    }
    if (operands.includes(values.nothing)) return values.nothing;
    return this.#among(callResults(name, operands.map(sideOf), () => values.charge()), operands);
  }

  /** One of the results `tags`, as far as the operands say which. */
  #among(tags: readonly ItemTag[], operands: readonly Value[]): Value {
    const { values } = this;
    if (tags.length === 0) return values.nothing;
    const kinds = tags.reduce((sum, tag) => sum | tagBits(tag), 0);
    const open = operands.some((each) => sideOf(each) === null);
    if (open && kindsIn(kinds).length > 1)
      return operands.includes(values.unknown) ? values.unknown : values.outside;
    // (where an operand is not known, a number may not say whether it is whole: all that is certain is that it is a
    // number, which an earlier visit that knew it as a whole one says too, so that the order of the visits says nothing)
    return tags.includes("integer") && tags.includes("number")
      ? values.of(kinds, { bare: kinds & ~FRACTION, marks: EITHER })
      : values.of(kinds);
  }

  #operator(c: Operation, operator: Operator, here: Here): Value {
    const { values } = this;
    const operands = c.arguments.map((each) => here.asked(each));
    if (operands.includes(values.nothing)) return values.nothing;
    const joins = joinOperands(c) !== null;
    // (a value of any kind leaves only what the operator gives whatever it is: `text + data` is text)
    const sides = operands.map(sideOf);
    const key = `${operator}.${sides.map((side) => side?.join() ?? "").join(".")}`;
    let tags = this.#operators.get(key);
    if (tags === undefined) this.#operators.set(key, (tags = this.#results(operator, sides)));
    const kinds = tags.reduce((sum, tag) => sum | tagBits(tag), 0);
    if (joins && kinds !== 0 && (kinds & ~(LIST | SET)) === 0)
      return this.#together(kinds, operands[0]!, operands[1]!);
    // (of kinds the operator does not take it gives nothing: the run fails there, or others come once more is known)
    return this.#among(tags, operands);
  }

  /** A new collection of `kinds` with the elements of both. */
  #together(kinds: Allowed, a: Value, b: Value): Value {
    const { values } = this;
    // (an empty collection brings none, whatever it comes to hold later)
    const own = (from: Value): Value =>
      ((from.element?.marks ?? 0) & BORROWED) === 0 ? values.element(from) : values.nothing;
    const element = values.join(own(a), own(b));
    return values.of(kinds, { element: element === values.nothing ? null : element });
  }

  /** The kinds an operator gives by its table over each pair of its operands' kinds; `null` stands for every kind. */
  #results(operator: Operator, sides: readonly (readonly ValueKind[] | null)[]): readonly ItemTag[] {
    const [left, right] = sides.map((kinds) => kinds ?? KINDS);
    const results = new Set<ItemTag>();
    for (const a of left!)
      for (const b of right ?? [null]) {
        this.values.charge();
        const row = operatorRow(operator, b === null ? [a] : [a, b]);
        if (row !== undefined) results.add(row.result);
      }
    return [...results];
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
    return values.of(gives.into === "list" ? LIST : SET, {
      element: values.opened(receiver).element,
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
    if (c.key === null)
      return missing === values.nothing ? values.outside : values.standIn(missing);
    const declared = c.receiver ?? keyDeclaration(program, c) ?? this.#writtenDefault(c.fallback);
    if (declared !== null) {
      const type = typeValue(values, declared);
      if ((type.marks & (UNKNOWN | OUTSIDE | UNION)) !== 0) return values.unknown;
      // (no saved value is `null`: a key without one gives the default)
      const saved = c.fallback === null ? type : values.with(type, { kinds: type.kinds & ~NULL });
      return values.join(saved, missing);
    }
    // (its check is of the default's type, which the analysis also takes from code that cannot run, #7492: only a plain
    // literal says it by itself)
    const { fallback } = c;
    const plain =
      fallback !== null &&
      program.hasOf.has(fallback) &&
      (missing.kinds & (COLLECTIONS | OBJECT)) === 0 &&
      (missing.kinds & ~NULL) !== 0;
    return plain ? missing : this.#open(missing);
  }

  /** What the buttons of an `askChoice` give: a label's kind, else each option's or element's own value (V30 §19). */
  #chosen(c: Operation, here: Here): Value {
    const { values } = this;
    const labels = choiceLabels(c);
    const given = c.arguments.reduce((made, option, at) => {
      const label = labels[at];
      if (label === null) return made;
      return values.join(
        made,
        label === undefined ? this.#button(here.operand(option)) : this.#kinds(label),
      );
    }, values.nothing);
    // (which button it is, the player says)
    return values.doubted(given);
  }

  // DEPTH: `DEEPEST`: each call reads a value one level down
  #button(option: Value): Value {
    const { values } = this;
    if (option === values.unknown || (option.marks & (OUTSIDE | PARTIAL)) !== 0)
      return option === values.unknown || (option.marks & OUTSIDE) === 0 ? values.unknown : values.outside;
    let made = values.of(option.kinds & ~(COLLECTIONS | OBJECT | NULL));
    if ((option.kinds & OBJECT) !== 0) {
      const part = (name: string): Value | null => find(option.parts, values.name(name));
      const [value, text] = [part("value"), part("text")];
      made = values.join(made, value ?? text ?? values.unknown);
      // (an option without a `value` gives its text)
      if (value !== null && (value.marks & LACKED) !== 0)
        made = values.join(made, text ?? values.unknown);
    }
    if ((option.kinds & COLLECTIONS) !== 0 && option.element !== null)
      made = values.join(made, this.#button(option.element));
    return made;
  }

  /**
   * A value read by the type of what stands in for it: of its kinds, with whatever was saved below them, which the place
   * it lands in checks. A saved object may have properties that its default does not.
   */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  #open(whole: Value): Value {
    const { values } = this;
    const given = values.opened(whole);
    if (given === values.unknown || (given.kinds & ~NULL) === 0)
      return given === values.unknown ? given : values.join(given, values.outside);
    let { parts } = given;
    for (const [name, part] of values.trees.entries(parts))
      parts = values.trees.set(parts, name, this.#open(part));
    const holds = (given.kinds & COLLECTIONS) !== 0;
    return values.with(given, {
      marks: given.marks | ((given.kinds & OBJECT) !== 0 ? PARTIAL : 0),
      bare: 0,
      from: -1,
      ways: null,
      element: !holds
        ? null
        : given.element === null || given.element.kinds === 0
          ? values.outside
          : this.#open(given.element),
      parts,
      cells: null,
      length: -1,
    });
  }

  /** The type written for the variable that is a load's default; `null` for any other default. */
  #writtenDefault(fallback: PlaceId | null): TypeTerm | null {
    const program = this.#program;
    const variable = fallback === null ? undefined : program.occurrenceOf.get(fallback);
    return variable === undefined ? null : writtenOf(program.place(variable).kind);
  }
}
