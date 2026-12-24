import { dictMethod } from "../../../dict-operations.js";
import { staticText, unwrap } from "../../../expression-children.js";
import { handleMethod, isHandleKind } from "../../../handle-members.js";
import { listMethod } from "../../../list-methods.js";
import { isTextMethod } from "../../../text-operations.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { FormFieldEvidence, PlaceId } from "../../graph.js";
import { conversionKind, defaultOf, operatorOf } from "../contract.js";
import { writtenReader } from "../contract/value-kinds.js";
import { toggleItems } from "../contract/kinds.js";
import { kindedCallOf } from "../contract/operations.js";
import type { Definition, DefinitionIndex } from "../definitions.js";
import { literalCell } from "../flow-graph/literals.js";
import { fixedField, SpeakerReferences } from "./speakers.js";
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
import { type CoreProgram, joinOperands, placeAt, type ValueConstraint } from "../program.js";
import { propertyStep } from "../projection-steps.js";
import type { LoadConstraint } from "../storage/key-index.js";
import type { Script } from "./script.js";
import { choiceLabels } from "../contract/choices.js";
import { find } from "./maps.js";
import { below } from "./steps.js";
import { typeValue } from "./types.js";
import {
  COLLECTIONS,
  DEFAULTED,
  DICT,
  kindsIn,
  LIST,
  ONE_OF,
  LOOSE,
  OBJECT,
  OPEN_ELEMENT,
  OUTSIDE,
  PARTIAL,
  SET,
  UNION,
  UNKNOWN,
  UNMET,
  EITHER,
  untypedOutside,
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
  /** What a receiver or an owner is once the code between it and its use has run (V30 §5). */
  receiver(value: PlaceId): Value;
  /** What a call's callee gave. */
  returned(result: PlaceId): Value;
}

type Operation = Extract<ValueConstraint, { readonly kind: "operation" }>;
/** The walk reads a receiver after the arguments. Re-evaluation may need a nested call for either read. */
export type Evaluation = Generator<PlaceId | { receiver: PlaceId }, Value, Value>;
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
  readonly #speakers: SpeakerReferences;

  public constructor(
    private readonly script: Script,
    private readonly definitions: DefinitionIndex,
    private readonly values: Values,
  ) {
    this.#program = script.program;
    this.#speakers = new SpeakerReferences(script.program, definitions, values);
  }

  /** What the expression `value` stands for gives; an expression of no form named here gives what is not known. */
  public valueOf(value: PlaceId, here: Here): Value {
    const { values } = this;
    const program = this.#program;
    const read = program.speakerReads.get(value);
    if (read !== undefined) return this.#speakers.read(read.speaker, read.property, here.variable);
    const variable = program.occurrenceOf.get(value);
    if (variable !== undefined) return here.variable(variable);
    const projection = program.projOf.get(value);
    if (projection !== undefined) {
      const owner = here.receiver(projection.owner);
      return this.#speakers.project(owner, projection.step, here.variable) ??
        below(values, owner, this.script.stepOf(value, here.operand));
    }
    if (program.hasOf.has(value)) return this.#literal(value, here);
    const result = program.callSites.get(value)?.knownResult();
    if (result !== undefined) return here.returned(result);
    const operation = program.opOf.get(value);
    if (operation !== undefined) {
      const task = this.operation(operation);
      let step = task.next();
      while (!step.done) {
        const read = step.value;
        step = task.next(typeof read === "number" ? here.operand(read) : here.receiver(read.receiver));
      }
      return step.value;
    }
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
    for (const { type, speaker } of this.#program.hasOf.get(literal)!) {
      let one: Value;
      const own =
        type.kind === "list" && type.element.kind === "ref" ? cells(type.element.place) : [];
      if (type.kind === "list" && (type.element.kind === "never" || own.length > 0)) {
        // (a list written in place knows its elements by position, up to one that brings an unknown number of them)
        one = values.of(LIST, { element: null, length: 0 });
        for (const d of own) one = values.added(one, given(d), d.how === "element");
      } else if (type.kind === "dict" && type.element.kind === "ref") {
        const site = this.#program.place(literal).site;
        const dict = site === null ? null : this.#program.syntaxAt(site);
        const entries = cells(type.element.place);
        let known: Value["cells"] = null;
        let element = values.nothing;
        for (const [at, d] of entries.entries()) {
          const part = given(d);
          element = values.join(element, part);
          const entry = dict?.kind === "dictLiteral" ? dict.entries[at] : undefined;
          // A computed key can replace any earlier entry. A later exact key stands for itself.
          const key =
            site !== null &&
            entry !== undefined &&
            placeAt(this.#program, site.file, unwrap(entry.value).span) === d.value
              ? staticText(entry.key)
              : undefined;
          known =
            key === undefined ? null : values.trees.set(known, values.entryPosition(key), part);
        }
        one = values.of(DICT, {
          element: element === values.nothing ? null : element,
          cells: known,
        });
      } else one = typeValue(values, type, joined);
      if (speaker !== undefined)
        one = values.with(one, { speakers: values.trees.set(null, values.name(speaker), values.nothing) });
      made = values.join(made, one);
    }
    return unmet ? values.with(made, { marks: made.marks | UNMET }) : made;
  }

  /** `value` without `null`. */
  #present(value: Value): Value {
    return this.values.with(value, { kinds: value.kinds & ~NULL });
  }

  /** A known fallback decides the result when what it stands in for is untyped (V30 §§16, 18, 40). */
  #defaulted(left: Value, right: Value): Value {
    const { values } = this;
    if (
      (left.marks & OUTSIDE) === 0 ||
      (right.kinds & ~NULL) === 0 ||
      untypedOutside(right) ||
      (right.marks & (UNKNOWN | UNMET)) !== 0
    )
      return values.join(left, right);
    // A computed key's own default decides nothing about the result of an enclosing `otherwise`.
    const found = (left.marks & LOOSE) === 0 ? left : values.with(values.outside, {
      kinds: left.kinds & NULL,
      refs: left.refs,
    });
    const joined = values.join(found, right);
    return values.with(joined, { marks: joined.marks | DEFAULTED });
  }

  public *operation(c: ValueConstraint): Evaluation {
    const { values } = this;
    switch (c.kind) {
      case "fallback": {
        const left = yield c.left;
        const right = values.doubtedApart(yield c.right);
        const joined = this.#defaulted(this.#present(left), right);
        const open =
          (left.marks & OPEN_ELEMENT) !== 0 ||
          ((left.marks & OUTSIDE) !== 0 &&
            (right.marks & OPEN_ELEMENT) !== 0 &&
            (right.kinds & COLLECTIONS) !== 0);
        if (!open || joined.element === null)
          return values.madeOf(left, joined);
        // The fallback may run, but cannot settle the open element. An independent store still can.
        return values.madeOf(left, values.with(joined, {
          marks: joined.marks | OPEN_ELEMENT,
          element: values.loose(values.join(values.outside, joined.element)),
          cells: null,
          length: -1,
        }));
      }
      case "get": {
        const owner = yield { receiver: c.receiver };
        const other = values.doubtedApart(yield c.fallback);
        const at = c.key === null ? undefined : this.#cell(c.receiver, c.key);
        if (at === null) return values.madeOf(owner, other);
        const entry = at === undefined ? values.element(owner) : yield at;
        if (at !== undefined && !untypedOutside(entry)) return values.madeOf(owner, entry);
        const joined = values.join(entry, other);
        return values.madeOf(owner, (joined.marks & OPEN_ELEMENT) !== 0
          ? joined
          : this.#defaulted(this.#independent(entry), this.#independent(other)));
      }
      case "load":
        return yield* this.#loaded(c);
      case "operation":
        return yield* this.#contract(c);
      default:
        return values.unknown;
    }
  }

  /** A literal's selected entry, null for a definite miss, undefined for a runtime choice. */
  #cell(receiver: PlaceId, key: PlaceId): PlaceId | null | undefined {
    const program = this.#program;
    if (!program.hasOf.has(receiver)) return undefined;
    const object = program.place(receiver).site;
    const index = program.place(key).site;
    if (object === null || index === null) return undefined;
    const literal = program.exprAt(object)?.expression;
    const selector = program.exprAt(index)?.expression;
    if (literal == null || selector == null) return undefined;
    const cell = literalCell(literal, selector, (steps) => this.values.charge(steps));
    return cell == null ? cell : placeAt(program, object.file, cell.span);
  }

  /** A separate entry or an inferred reader can decide the element that an open left did not. */
  #independent(value: Value): Value {
    if ((value.marks & OPEN_ELEMENT) === 0) return value;
    const { element } = value;
    return this.values.with(value, {
      marks: value.marks & ~OPEN_ELEMENT,
      element: element === null ? null : this.values.with(element, { marks: element.marks & ~LOOSE }),
    });
  }

  /** What an operation gives; where no value passes the test before one of its operands, none comes of it either. */
  *#contract(c: Operation): Evaluation {
    let given = yield* this.#result(c);
    // (`and` and `or` may leave their second operand; all three are the answer of the saved tests that their operands are)
    for (const each of c.arguments) {
      const operand = yield each;
      given = c.contract.family === "logic"
        ? this.values.answering(given, operand.answers)
        : this.values.madeOf(operand, given);
    }
    return given;
  }

  *#result(c: Operation): Evaluation {
    const { values } = this;
    const { family, name } = c.contract;
    const fallback = defaultOf(c);
    function* orDefault(value: Value): Evaluation {
      return fallback === undefined ? value : values.join(value, values.doubtedApart(yield fallback));
    }
    const operator = operatorOf(c);
    if (operator !== null) return yield* this.#operator(c, operator);
    const kinded = kindedCallOf(c, this.#program);
    if (kinded !== null) return yield* this.#computed(kinded, c);
    switch (family) {
      case "builtin": {
        const result = builtinResult(name);
        return result === undefined ? values.outside : yield* orDefault(this.#kinds(result));
      }
      case "conversion": {
        const conversion = conversionCategory(name);
        if (conversion?.kind === "parses") {
          const written = writtenReader(this.definitions, c);
          if (written === null)
            return fallback === undefined
              ? values.outside
              : this.#open(this.#independent(yield fallback), "fromJson");
          const read = this.#open(typeValue(values, written), "fromJson");
          return fallback !== undefined && ((yield fallback).kinds & NULL) !== 0
            ? values.with(read, { kinds: read.kinds | NULL })
            : read;
        }
        if (conversion?.kind !== "converts") return values.unknown;
        const result = this.#kinds(conversionKind(conversion.result));
        return fallback === undefined && conversion.optional
          ? values.with(result, { kinds: result.kinds | NULL })
          : yield* orDefault(result);
      }
      case "interaction":
      case "capture":
        return yield* this.#answer(c);
      case "method": {
        if (c.receiver === null) return values.unknown;
        const receiver = yield { receiver: c.receiver };
        return values.madeOf(receiver, yield* this.#method(c, receiver));
      }
      case "speakerField":
        return fixedField(values, c.contract.name, true) ?? values.unknown;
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

  *#answer(c: Operation): Evaluation {
    const { contract, evidence } = c;
    const { values } = this;
    const asked = interactionCategory(contract.name);
    if (asked?.kind === "options") return yield* this.#chosen(c);
    if (asked?.kind === "toggles")
      return values.with(this.#items(toggleItems(c, [])), {
        element: this.#items(toggleItems(c, ["element"])),
      });
    if (asked?.kind !== "form") return this.#row(c);
    if (evidence?.kind === "toggleDict")
      return values.of(evidence.cancellable ? DICT | NULL : DICT, { element: values.of(BOOLEAN) });
    if (evidence?.kind !== "form") return values.unknown;
    const place = c.named.find((argument) => argument.name === "fields")?.value;
    const fields = place === undefined ? values.unknown : yield place;
    if (evidence.fields === null) {
      if (
        evidence.entries === null &&
        (fields.kinds !== DICT || (fields.marks & (OUTSIDE | UNKNOWN)) !== 0)
      )
        return values.unknown;
      return values.of(evidence.cancellable ? DICT | NULL : DICT, { element: values.unknown });
    }
    let form = values.of(OBJECT, { parts: null });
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
    // (a field that starts another way without a property is not followed)
    const part = (name: string): Value => {
      const step = values.name(propertyStep(name));
      const has = values.hasPart(given, step);
      return has === "yes" ? find(given.parts, step)! : has === "no" ? values.nothing : values.unknown;
    };
    const closed = (value: Value): boolean => (value.marks & (UNKNOWN | OUTSIDE)) === 0;
    const isObject = (given.kinds & ~NULL) === OBJECT;
    // (a cycle's option is no `null`: V30 §20)
    if (list) return this.#present(this.#button(given));
    const start = isObject ? part("value") : given;
    if (!closed(start) || !closed(given)) return values.unknown;
    if (options && !typed && start.kinds === BOOLEAN) return start;
    if (options && (start.kinds & BOOLEAN) !== 0) return values.unknown;
    if (options || typed) return this.#present(this.#button(part("options")));
    const kinds = start.kinds & STARTS;
    return kinds === 0 || isObject !== ((given.kinds & OBJECT) !== 0) ? values.unknown : values.of(kinds);
  }

  /** What a call gives whose arguments' kinds decide it, `abs` or `max` (V30 §13, §16). */
  *#computed({ name, compared }: KindedCallShape, c: Operation): Evaluation {
    const { values } = this;
    let operands: Value[] = [];
    for (const each of c.arguments) operands.push(yield each);
    if (compared !== null) {
      const [list] = operands;
      if ((list!.marks & UNKNOWN) !== 0) operands = [values.unknown];
      else if ((list!.marks & OUTSIDE) !== 0) operands = [values.outside];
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
    // An unknown operand leaves a choice among successful rows. It cannot add another result,
    // or prove that any one of those rows actually runs (ADR 0021 rule 1.7).
    const open =
      operands.some((each) => sideOf(each) === null || (each.marks & ONE_OF) !== 0) && kindsIn(kinds).length > 1;
    const either = tags.includes("integer") && tags.includes("number");
    const bare = open ? 0 : either ? kinds & ~FRACTION : kinds;
    return values.of(kinds, { bare, marks: (either ? EITHER : 0) | (open ? ONE_OF : 0) });
  }

  *#operator(c: Operation, operator: Operator): Evaluation {
    const { values } = this;
    const operands: Value[] = [];
    for (const each of c.arguments) operands.push(yield each);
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
    const own = (from: Value): Value => {
      const part = values.element(from);
      // A join brings every cell. A known first cell witnesses its kind even though an
      // arbitrary read cannot. Keep the aggregate for the other cells and their parts.
      if (!values.placed(from, 0)) return part;
      const first = values.cell(from, 0);
      return first.bare === 0 ? part : values.with(part, { bare: first.bare });
    };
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

  *#method(c: Operation, receiver: Value): Evaluation {
    const { values } = this;
    const { name } = c.contract;
    const fixed = fixedDeclaredResult(name);
    if (fixed !== undefined) return this.#kinds(fixed);
    const joined = joinOperands(c);
    if (receiver === values.nothing) return receiver;
    const kinds = receiver.kinds & ~NULL;
    if ((receiver.marks & UNKNOWN) !== 0) return values.unknown;
    // (what a method makes of a value of an unknown type has no known type either: ADR 0021 rule 1.7)
    if ((receiver.marks & OUTSIDE) !== 0) return this.#madeOfAny(name);
    // A handle's methods give null. A method of the same name on another kind may give a value (dict.remove).
    if (
      kinds !== 0 &&
      kindsIn(kinds).every((kind) => isHandleKind(kind) && handleMethod(kind, name) !== undefined)
    )
      return this.#kinds("null");
    if ((kinds & ~(LIST | SET)) === 0) {
      if (joined !== null) return this.#together(kinds, receiver, yield joined[1]);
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
      const position =
        name === "removeFirst"
          ? 0
          : name === "removeLast"
            ? receiver.length - 1
            : this.script.positionOf(c.arguments[0] ?? c.named[0]?.value);
      const element = values.cell(receiver, position);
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
  *#loaded(c: LoadConstraint): Evaluation {
    const { values } = this;
    const program = this.#program;
    const missing = c.fallback === null ? values.nothing : yield c.fallback;
    if (c.key === null)
      return missing === values.nothing ? values.outside : values.standIn(missing);
    const declared = writtenReader(this.definitions, c);
    if (declared !== null) {
      const type = typeValue(values, declared);
      if ((type.marks & (UNKNOWN | OUTSIDE | UNION)) !== 0) return values.unknown;
      // (no saved value is `null`: a key without one gives the default)
      const saved = c.fallback === null ? type : values.with(type, { kinds: type.kinds & ~NULL });
      // A root object's named fields still come from the repair template (ADR 0021 rule 6.5).
      if (saved.kinds === OBJECT && missing.parts !== null)
        return values.with(saved, {
          kinds: saved.kinds | (missing.kinds & NULL),
          parts: this.#open(missing, "load").parts,
          mayLack: missing.mayLack,
        });
      if (values.leavesOpen(type))
        return values.with(saved, { kinds: saved.kinds | (missing.kinds & NULL) });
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
    return plain ? missing : this.#open(this.#independent(missing), "load");
  }

  /** What the buttons of an `askChoice` give: a label's kind, else each option's or element's own value (V30 §19). */
  *#chosen(c: Operation): Evaluation {
    const { values } = this;
    const labels = choiceLabels(c);
    let given = values.nothing;
    for (const [at, option] of c.arguments.entries()) {
      const label = labels[at];
      if (label !== null) given = values.join(given, label === undefined ? this.#button(yield option) : this.#kinds(label));
    }
    // (which button it is, the player says)
    return values.doubted(given);
  }

  // DEPTH: `DEEPEST`: each call reads a value one level down
  #button(option: Value): Value {
    const { values } = this;
    if (option === values.unknown || (option.marks & (OUTSIDE | PARTIAL)) !== 0)
      return option === values.unknown || (option.marks & OUTSIDE) === 0 ? values.unknown : values.outside;
    // (a button of a plain `null` gives that: V30 §19)
    let made = values.of(option.kinds & ~(COLLECTIONS | OBJECT));
    if ((option.kinds & OBJECT) !== 0) {
      const part = (name: string): Value => find(option.parts, values.name(name)) ?? values.unknown;
      const has = values.hasPart(option, values.name("value"));
      if (has !== "no") made = values.join(made, part("value"));
      // (an option without a value gives its text; which one lacks it, if any, is not known where one may)
      if (has !== "yes")
        made = values.join(made, has === "maybe" ? values.doubted(part("text")) : part("text"));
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
  #open(whole: Value, reader: "load" | "fromJson"): Value {
    const { values } = this;
    const given = values.opened(whole);
    if (given === values.unknown || (given.kinds & ~NULL) === 0)
      return given === values.unknown ? given : values.join(given, values.outside);
    let { parts } = given;
    for (const [name, part] of values.trees.entries(parts)) {
      const read = this.#open(part, reader);
      // When the repair template lacks this field, load keeps even a wrong saved value. JSON omits it.
      const kept = reader === "load" && values.hasPart(given, name) === "maybe";
      parts = values.trees.set(parts, name, kept ? values.join(read, values.outside) : read);
    }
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
          : this.#savedElement(given, reader),
      parts,
      cells: null,
      length: -1,
    });
  }

  /** What a method gives of a value from outside: a list or a set where it gives one whatever it is asked of. */
  #madeOfAny(name: string): Value {
    const { values } = this;
    const list = listMethod(name);
    if (list === undefined || isTextMethod(name) || dictMethod(name) !== undefined) return values.outside;
    const { result, notOnSet } = list;
    const kind = result === "same" && notOnSet !== undefined ? "list" : result;
    return kind === "list" || kind === "set"
      ? values.of(kindBits(kind), { element: values.outside })
      : values.outside;
  }

  /** What is saved for the elements of a default: an object under a dict's key keeps what it lacks (V30 §25). */
  // DEPTH: `DEEPEST`: each call reads a value one level down
  #savedElement(given: Value, reader: "load" | "fromJson"): Value {
    const element = this.#open(given.element!, reader);
    return (given.kinds & DICT) === 0 ? element : this.values.openObject(element);
  }
}
