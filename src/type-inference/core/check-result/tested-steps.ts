import type {
  DictLiteral,
  Expression,
  Identifier,
  IndexExpression,
  ListLiteral,
  ObjectLiteral,
  PropertyAccessExpression,
  SetLiteral,
} from "../../../ast.js";
import { compileChild, type CompileTask } from "../../../compile-continuation.js";
import { isPlayerProfile, testedPathSteps } from "../../../expression-children.js";
import { listMethod, reordersList } from "../../../list-methods.js";
import { copiesPlayerProfile } from "../../../project-globals.js";
import { listHasPosition } from "../../../runtime/values/collection-operations.js";
import { readsDefault, SPEAKER_FIELD_DOMAINS } from "../../../speaker-terms.js";
import type { KnownValue } from "../../../static-evaluation.js";
import type { Constraint, PlaceId } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { FlowNode } from "../flow-graph/model.js";
import { isMissing, type Item } from "../items.js";
import { methodCategory } from "../method-categories.js";
import { declarations, flowNodeAt, siteKey, unwrapped, type SliceIndex } from "./slice-index.js";

// Whether the tested path of `is` finds something (V30 §13; ADR 0021 rule 4.6), which the kinds of its value do not
// say: `xs[0]` and an `xs[i]` past the end both answer `integer`. What is not proved here may find something or nothing.

/** What a tested step does when the script runs: finds something each time, nothing each time, or either. */
export type Presence = "found" | "missing" | "either";

type Step = PropertyAccessExpression | IndexExpression;
type Literal = ListLiteral | SetLiteral | DictLiteral | ObjectLiteral;
type SpeakerRead = Extract<Constraint, { readonly kind: "speakerRead" }>;
type Definition = NonNullable<ReturnType<Answers["exactDefinition"]>>;

/** What a collection certainly holds where it is read: a literal, and what changed it since. */
interface Held {
  readonly literal: Literal;
  /** Whether nothing changed or moved its parts since, so that they are the literal's too. */
  readonly unchanged: boolean;
  /** How many elements a list has more than its literal. */
  readonly grown: number;
  /** Whether a store has certainly set `key` in a dict since. */
  readonly sets: (key: string) => boolean;
}

/** What a variable starts from whose stores only ever replace an element or set a key, and where each key is set. */
interface ElementStores {
  readonly start: FlowNode;
  readonly initial: Held;
  readonly keys: ReadonlyMap<string, readonly FlowNode[]>;
}

/** What the calls that change a variable in place do that its definitions do not say. */
interface Changes {
  /** Whether one reorders it or a part of it, wherever it stands: no definition records that (the kinds stay). */
  readonly reorders: boolean;
  /**
   * Per statement that takes elements away, which the definitions let act after every read of it (`effectNode`): the
   * receiver of its one such call, or `null` for several.
   */
  readonly removals: ReadonlyMap<FlowNode, Expression | null>;
}

/** What a dict or an object literal holds by its keys, and whether it may have others: a key that is not known. */
interface Parts {
  readonly parts: ReadonlyMap<string, Expression>;
  readonly open: boolean;
}

const NONE_SET = (): boolean => false;

export class TestedSteps {
  readonly #answers: Answers;
  readonly #index: SliceIndex;
  /** The value a run certainly gives an expression where it stands, by its literals and first values. */
  readonly #known: (expression: Expression) => KnownValue | undefined;
  /** The expression whose value a read of a variable gets, where one store or first value answers it. */
  readonly #producerOf: (read: Identifier) => Expression | undefined;
  /** The expression that gives each expression its value (`#source`). */
  readonly #sources = new Map<Expression, Expression>();
  /** What each read of a changed variable holds (`#changed`). */
  readonly #changes = new Map<Identifier, Held | null>();
  readonly #elementStores = new Map<PlaceId, ElementStores | null>();
  readonly #inPlace = new Map<PlaceId, Changes>();
  readonly #parts = new Map<DictLiteral | ObjectLiteral, Parts>();
  #speakerReads: ReadonlyMap<string, SpeakerRead> | null = null;

  public constructor(
    answers: Answers,
    index: SliceIndex,
    known: (expression: Expression) => KnownValue | undefined,
    producerOf: (read: Identifier) => Expression | undefined,
  ) {
    this.#answers = answers;
    this.#index = index;
    this.#known = known;
    this.#producerOf = producerOf;
  }

  /**
   * Whether the path of `tested` leads somewhere: a step that finds nothing, a key's own included, ends it. The steps of
   * an argument that the view writes in an identity call's place are not on it: they stop as anywhere.
   */
  public *presence(tested: Expression): CompileTask<Presence> {
    const program = this.#answers.program();
    let presence: Presence = "found";
    for (const step of testedPathSteps(tested)) {
      this.#charge();
      if (!program.onTestedPath(this.#index.site(step))) continue;
      const found = yield* compileChild(this.#step(step));
      if (found === "missing") return found;
      if (found === "either") presence = found;
    }
    return presence;
  }

  /** Whether the last step of `tested` reads a built-in field that gives its default where a speaker has none. */
  public readsDefault(tested: Expression): boolean {
    const read = unwrapped(this.#answers.work, tested);
    if (read.kind !== "propertyAccessExpression" || !readsDefault(read.property.name)) return false;
    return (
      isPlayerProfile(read.object) ||
      this.#items(read.object).some((item) => item.tag === "speaker")
    );
  }

  *#step(step: Step): CompileTask<Presence> {
    if (step.kind === "indexExpression") {
      const held = yield* compileChild(this.#held(step.object));
      if (held === null) return "either";
      return this.#keyPresence(held, this.#known(yield* compileChild(this.#source(step.index))));
    }
    const name = step.property.name;
    if (isPlayerProfile(step.object)) return readsDefault(name) ? "found" : "either";
    const receiver = this.#items(step.object);
    const holds = (tag: Item["tag"]): boolean => receiver.some((item) => item.tag === tag);
    if (receiver.length === 0 || holds("unknown")) return "either";
    if (receiver.every((item) => item.tag === "speaker")) return this.#fieldPresence(step);
    if (receiver.every((item) => item.tag === "object"))
      return this.#items(step).some(isMissing) ? "either" : "found";
    if (holds("speaker") || holds("object")) return "either";
    // (a property a list, a text or another kind always has)
    if (this.#answers.program().accessStep(step).op !== "selection") return "found";
    const held = yield* compileChild(this.#held(step.object));
    if (held === null) return "either";
    return sizeOf(held) > 0 ? "found" : "missing";
  }

  #keyPresence(held: Held, key: KnownValue | undefined): Presence {
    const { literal } = held;
    // (a key that is no whole number stops)
    if (literal.kind === "listLiteral" && typeof key === "number" && Number.isInteger(key))
      return listHasPosition(sizeOf(held), key) ? "found" : "missing";
    if (literal.kind === "dictLiteral" && typeof key === "string") {
      const { parts, open } = this.#partsOf(literal);
      if (parts.has(key) || held.sets(key)) return "found";
      return held.unchanged && !open ? "missing" : "either";
    }
    return "either";
  }

  /** Whether every speaker that `step` may read has the field: its own, a value stored for it, or its default. */
  #fieldPresence(step: PropertyAccessExpression): Presence {
    const name = step.property.name;
    if (!SPEAKER_FIELD_DOMAINS.has(name))
      return this.#speakerRead(step)?.reached?.lacking.length === 0 ? "found" : "either";
    if (readsDefault(name)) return "found";
    const at = flowNodeAt(this.#answers, this.#index, step);
    const stored = at === undefined ? null : this.#answers.exactDefinition(at);
    const value = stored === null ? undefined : wholeValue(this.#index, stored);
    // (a copy of the player's profile takes away a field the profile lacks)
    return value !== undefined && !copiesPlayerProfile(value) ? "found" : "either";
  }

  /** What `expression` certainly holds where it is read, or `null`. */
  *#held(expression: Expression): CompileTask<Held | null> {
    const source = yield* compileChild(this.#source(expression));
    switch (source.kind) {
      case "listLiteral":
      case "setLiteral":
      case "dictLiteral":
      case "objectLiteral":
        return { literal: source, unchanged: true, grown: 0, sets: NONE_SET };
      case "identifier": {
        let held = this.#changes.get(source);
        if (held === undefined) {
          this.#changes.set(source, null);
          held = yield* compileChild(this.#changed(source));
          this.#changes.set(source, held);
        }
        return held;
      }
      default:
        return null;
    }
  }

  /**
   * The expression whose value `expression` certainly has: a name's by its producer, a step's by the literal it reads a
   * part of; else itself. A producer says no more where something reorders the list or takes from it before the read.
   */
  *#source(expression: Expression): CompileTask<Expression> {
    const node = unwrapped(this.#answers.work, expression);
    const found = this.#sources.get(node);
    if (found !== undefined) return found;
    this.#charge();
    this.#sources.set(node, node);
    let from: Expression | undefined;
    if (node.kind === "identifier")
      from =
        this.#inPlaceOf(node)?.reorders === true || this.#takenFrom(node)
          ? undefined
          : this.#producerOf(node);
    else if (node.kind === "indexExpression" || node.kind === "propertyAccessExpression") {
      const held = yield* compileChild(this.#held(node.object));
      if (held !== null && held.unchanged)
        from = yield* compileChild(this.#partOf(held.literal, node));
    }
    const source = from === undefined ? node : yield* compileChild(this.#source(from));
    this.#sources.set(node, source);
    return source;
  }

  /** The part of `literal` that `step` reads, where it is one the source writes. */
  *#partOf(literal: Literal, step: Step): CompileTask<Expression | undefined> {
    if (step.kind === "propertyAccessExpression") {
      const name = step.property.name;
      if (literal.kind === "listLiteral")
        return name === "first"
          ? literal.elements[0]
          : name === "last"
            ? literal.elements.at(-1)
            : undefined;
      return literal.kind === "objectLiteral" ? this.#partsOf(literal).parts.get(name) : undefined;
    }
    const key = this.#known(yield* compileChild(this.#source(step.index)));
    if (literal.kind === "listLiteral")
      return typeof key === "number" ? literal.elements[key] : undefined;
    if (literal.kind !== "dictLiteral" || typeof key !== "string") return undefined;
    const { parts, open } = this.#partsOf(literal);
    return open ? undefined : parts.get(key);
  }

  #partsOf(literal: DictLiteral | ObjectLiteral): Parts {
    let found = this.#parts.get(literal);
    if (found === undefined) {
      const parts = new Map<string, Expression>();
      let open = false;
      if (literal.kind === "objectLiteral")
        for (const property of literal.properties) {
          this.#charge();
          parts.set(property.name.name, property.value);
        }
      else
        for (const entry of literal.entries) {
          this.#charge();
          const key = this.#known(entry.key);
          if (typeof key === "string") parts.set(key, entry.value);
          else open = true;
        }
      this.#parts.set(literal, (found = { parts, open }));
    }
    return found;
  }

  /**
   * What a variable whose value has no certain source at `read` certainly holds: as many elements as the value stored
   * whole last, which something reorders; a list by the call that last added one element to it or removed one; or what
   * its `let` gives where the script only ever replaces its elements or sets its keys, if anything, also as a function
   * reads it.
   */
  *#changed(read: Identifier): CompileTask<Held | null> {
    const answers = this.#answers;
    const at = flowNodeAt(answers, this.#index, read);
    const id = at === undefined ? null : answers.bindingAt(at);
    if (at === undefined || id === null || this.#takenFrom(read)) return null;
    const last = answers.exactDefinition(at);
    if (last !== null) {
      const value = wholeValue(this.#index, last);
      if (value === undefined) return yield* compileChild(this.#resized(last));
      const held = yield* compileChild(this.#held(value));
      return held === null ? null : { ...held, unchanged: false };
    }
    let stores = this.#elementStores.get(id);
    if (stores === undefined) {
      this.#elementStores.set(id, null);
      stores = yield* compileChild(this.#elementStoresOf(id));
      this.#elementStores.set(id, stores);
    }
    if (stores === null) return null;
    const { start, initial, keys } = stores;
    // (a key stays once set, as nothing takes one away)
    const sets = (key: string): boolean =>
      initial.sets(key) ||
      (at.region === start.region &&
        (keys.get(key) ?? []).some((store) => {
          this.#charge();
          return answers.dominators.dominates(store, at);
        }));
    return { ...initial, unchanged: false, sets };
  }

  /** Whether a removal may come before `read` in its own statement: any but the one `read` is the receiver of. */
  #takenFrom(read: Identifier): boolean {
    const statement = flowNodeAt(this.#answers, this.#index, read)?.enclosing;
    const receiver = statement && this.#inPlaceOf(read)?.removals.get(statement);
    return receiver !== undefined && receiver !== read;
  }

  /** What the calls that change the variable `read` names do to it, or `undefined` for a name that is none. */
  #inPlaceOf(read: Identifier): Changes | undefined {
    const at = flowNodeAt(this.#answers, this.#index, read);
    const id = at === undefined ? null : this.#answers.bindingAt(at);
    if (id === null) return undefined;
    let found = this.#inPlace.get(id);
    if (found === undefined) {
      const program = this.#answers.program();
      const removals = new Map<FlowNode, Expression | null>();
      let reorders = false;
      for (const site of program.writes.get(id) ?? []) {
        this.#charge();
        const write = this.#index.findExpressionAt(site) ?? this.#index.findStatementAt(site);
        if (write === undefined) reorders = true;
        if (write?.kind !== "callExpression" || write.callee.kind !== "propertyAccessExpression")
          continue;
        const { name } = write.callee.property;
        if (reordersList(name)) reorders = true;
        const statement = methodCategory(name)?.receiver && program.effectNode(site);
        if (statement)
          removals.set(
            statement,
            removals.has(statement) ? null : unwrapped(this.#answers.work, write.callee.object),
          );
      }
      this.#inPlace.set(id, (found = { reorders, removals }));
    }
    return found;
  }

  /** What the call `last` leaves of the list it changed: one element more or fewer. */
  *#resized(last: Definition): CompileTask<Held | null> {
    if (last.weak) return null;
    const by =
      last.kind === "add" && last.how === "element"
        ? 1
        : last.kind === "weaken" && listMethod(last.how)?.result === "element"
          ? -1
          : 0;
    const site = by === 0 ? undefined : this.#index.findExpressionAt(last.site);
    const call = by === 1 && site !== undefined ? this.#index.storeOf(site) : site;
    if (call?.kind !== "callExpression" || call.callee.kind !== "propertyAccessExpression")
      return null;
    if (!(yield* compileChild(this.#certainlyRuns(call)))) return null;
    // (an argument that is no known value may change the list before the call does)
    for (const argument of call.arguments) {
      this.#charge();
      if (this.#known(argument.value) === undefined) return null;
    }
    const before = yield* compileChild(this.#held(call.callee.object));
    return before === null || before.literal.kind !== "listLiteral"
      ? null
      : { ...before, unchanged: false, grown: before.grown + by };
  }

  /** Whether `call` has run wherever the code after it runs: a tested step that finds nothing skips the keys after it. */
  *#certainlyRuns(call: Expression): CompileTask<boolean> {
    let part = call;
    let whole = this.#index.parentOf(call);
    while (whole !== undefined) {
      this.#charge();
      if (
        whole.kind === "indexExpression" &&
        part !== whole.object &&
        this.#answers.program().onTestedPath(this.#index.site(whole)) &&
        (yield* compileChild(this.presence(whole.object))) !== "found"
      )
        return false;
      part = whole;
      whole = this.#index.parentOf(whole);
    }
    return true;
  }

  /** The stores into the variable `id`, where each replaces an element or sets a key of what its `let` gives it. */
  *#elementStoresOf(id: PlaceId): CompileTask<ElementStores | null> {
    const [answers, index] = [this.#answers, this.#index];
    const declaration = declarations(answers, index).get(id);
    const start = declaration && flowNodeAt(answers, index, declaration);
    if (declaration === undefined || start === undefined) return null;
    const keys = new Map<string, FlowNode[]>();
    for (const site of answers.program().writes.get(id) ?? []) {
      this.#charge();
      const store = index.findStatementAt(site);
      if (
        store?.kind !== "assignmentStatement" ||
        store.target.kind !== "indexExpression" ||
        unwrapped(answers.work, store.target.object).kind !== "identifier"
      )
        return null;
      const key = this.#known(store.target.index);
      const at = flowNodeAt(answers, index, store);
      if (
        typeof key !== "string" ||
        at?.region !== start.region ||
        !answers.dominators.dominates(start, at)
      )
        continue;
      const before = keys.get(key);
      if (before === undefined) keys.set(key, [at]);
      // (a store that an earlier one always comes before proves no more)
      else if (!answers.dominators.dominates(before.at(-1)!, at)) before.push(at);
    }
    const initial = yield* compileChild(this.#held(declaration.initializer));
    return initial === null ? null : { start, initial, keys };
  }

  /** The read of a speaker's field at `step`, with the speakers it may reach. */
  #speakerRead(step: PropertyAccessExpression): SpeakerRead | undefined {
    if (this.#speakerReads === null) {
      const program = this.#answers.program();
      const reads = new Map<string, SpeakerRead>();
      for (const read of program.constraints) {
        this.#charge();
        if (read.kind === "speakerRead" && program.onTestedPath(read.site))
          reads.set(`${read.site.file}:${read.site.start}:${read.site.end}`, read);
      }
      this.#speakerReads = reads;
    }
    return this.#speakerReads.get(siteKey(this.#index.fileOf(step), step.span));
  }

  #items(expression: Expression): readonly Item[] {
    const at = flowNodeAt(this.#answers, this.#index, expression);
    return (at === undefined ? null : this.#answers.at(at))?.items ?? [];
  }

  #charge(): void {
    this.#answers.work.charge("indexSteps");
  }
}

/** How many elements a list has, or how many a set's literal writes, of which it keeps one at least. */
function sizeOf({ literal, grown }: Held): number {
  return literal.kind === "listLiteral" || literal.kind === "setLiteral"
    ? literal.elements.length + grown
    : 0;
}

/** The expression a definition stores whole, an initializer's or a plain assignment's, or `undefined`. */
export function wholeValue(index: SliceIndex, stored: Definition): Expression | undefined {
  return stored.kind === "whole" &&
    !stored.weak &&
    (stored.how === "initializer" || stored.how === "assignment")
    ? index.findExpressionAt(stored.site)
    : undefined;
}
