// A watch on the compiler: holds the value that each expression leaves, as the counted program tells it, against what the
// compiler concluded that may stand there (`concluded.ts`).
import type { Look as Expression } from "../src/compiler/javascript/model.js";
import { toCanonical } from "../src/runtime/native/values/codec.js";
import type { NativeValue } from "../src/runtime/native/values/native-value.js";
import {
  EVERY,
  FRACTION,
  kindBits,
  KINDS,
  NULL,
  WHOLE,
} from "../src/type-inference/core/narrowing/kind-bits.js";
import { propertyStep } from "../src/type-inference/core/projection-steps.js";
import { VALUE_KINDS, valueKindOf } from "../src/values/value-kinds.js";
import { printOf } from "./acts.js";
import { type Look, lookOf } from "./earlier.js";
import { type Script, siteOf } from "./engine.js";
import { stepText } from "./outside.js";
import { type Lost, printsOf, type Sight } from "./save-watch.js";

/** How many parts of one value it looks at, those nearest to the whole first. */
const PARTS = 500;
/** How often it looks at one expression's values whole before it does so at each doubling only. */
const WHOLES = 20;
const STRING = kindBits("string");
const BOOLEAN = kindBits("boolean");
const LIST = kindBits("list");

/** The bit of a list, set, object or dict, which tell their kind themselves; `null` for another value. */
function collectionBit(value: Exclude<NativeValue, string | number | boolean | null>) {
  if (Array.isArray(value)) return LIST;
  const { kind } = value;
  return kind === "set" || kind === "object" || kind === "dict" ? kindBits(kind) : null;
}

function bitOf(value: NativeValue): number {
  if (value === null) return NULL;
  if (typeof value === "string") return STRING;
  if (typeof value === "boolean") return BOOLEAN;
  if (typeof value === "number") return Number.isInteger(value) ? WHOLE | FRACTION : FRACTION;
  return collectionBit(value) ?? kindBits(valueKindOf(toCanonical(value)));
}

/** The value of an expression, or a part of `of`: its property `name`, or an element of it where that is `null`. */
interface Part {
  readonly value: NativeValue;
  readonly node: number;
  readonly of: Part | null;
  readonly name: string | null;
}

/** Where `part` is in the whole value, as `.price` or `[].price`; "" for the whole one. */
const pathOf = ({ of, name }: Part): string =>
  of === null ? "" : `${pathOf(of)}${stepText(name)}`;

export class ValueWatch {
  /** What it saw at each look of `wanted` that play came to. */
  readonly saw = new Map<string, Sight>();
  readonly #script: Script;
  /** By look, as `Expected.kinds`: asked at each value. */
  readonly #kinds: Int32Array;
  /** By look, how often its expression left a value. */
  readonly #came: Uint32Array;
  readonly #wanted: ReadonlySet<string> | null;
  /** The how manieth looks that `wanted` names, by step. */
  readonly #nths = new Map<number, Set<number | null>>();
  /** With `wanted`, how often each expression left a value, by its first look (`Expected.first`). */
  readonly #times: Uint32Array;
  /** What it found since `begins`: each fault once, by its expression and `what`. */
  readonly #found = new Map<string, Lost>();
  /** The step of play that runs. */
  #step = 0;

  /**
   * Without `wanted` it looks at the parts of a value only as often as `WHOLES` says. With it, it looks at all of each
   * value in one play from the start, and keeps what it saw at those looks.
   */
  constructor(script: Script, wanted: readonly Look[] | null = null) {
    this.#script = script;
    this.#wanted = wanted && printsOf(wanted);
    for (const { step, nth } of wanted ?? [])
      this.#nths.set(step, (this.#nths.get(step) ?? new Set()).add(nth));
    const { looks, kinds } = script.expected;
    this.#kinds = kinds;
    this.#came = new Uint32Array(looks.length);
    this.#times = new Uint32Array(wanted === null ? 0 : looks.length);
  }

  /**
   * How many values came, and from how many expressions: `held` against a kind, `made` by the compiler, or `unknown`. One
   * at whose words the compiler made another too counts by its own.
   */
  get counts(): Readonly<Record<"values" | "held" | "made" | "unknown", number>> {
    const { alone, first, kinds } = this.#script.expected;
    const counts = { values: 0, held: 0, made: 0, unknown: 0 };
    const told = new Map<number, "held" | "made" | "unknown">();
    for (const [look, came] of this.#came.entries()) {
      if (came === 0) continue;
      counts.values += came;
      if ((told.get(first[look]!) ?? "made") !== "made") continue;
      const isUnknown = kinds[look] === -1 || kinds[look] === EVERY;
      told.set(first[look]!, alone[look] === "made" ? "made" : isUnknown ? "unknown" : "held");
    }
    for (const as of told.values()) counts[as] += 1;
    return counts;
  }

  /** Play begins step `step`. */
  begins(step: number): void {
    this.#step = step;
    this.#found.clear();
  }

  /** What it found since then. */
  get found(): readonly Lost[] {
    return this.#found.size === 0 ? [] : [...this.#found.values()];
  }

  /** The expression with number `look` left `value`. */
  value(look: number, value: NativeValue): void {
    const came = (this.#came[look]! += 1);
    const kinds = this.#kinds[look]!;
    if (this.#wanted !== null) {
      const nth = (this.#times[this.#script.expected.first[look]!]! += 1);
      const sight = kinds === -1 ? { wrong: [], isWhole: false } : this.#hold(look, value);
      if (this.#nths.get(this.#step)?.has(nth) !== true) return;
      const key = lookOf(this.#lookAt(look));
      if (key !== null && this.#wanted.has(key)) this.saw.set(key, sight);
      return;
    }
    if (kinds === -1) return;
    if (typeof value === "number") {
      if ((kinds & FRACTION) !== 0 || ((kinds & WHOLE) !== 0 && Number.isInteger(value))) return;
    } else if (typeof value === "string") {
      if ((kinds & STRING) !== 0) return;
    } else if (typeof value === "boolean") {
      if ((kinds & BOOLEAN) !== 0) return;
    } else if (value === null) {
      if ((kinds & NULL) !== 0) return;
    } else if (came > WHOLES && (came & (came - 1)) !== 0) {
      // The kind of a collection itself costs little, so that is asked each time.
      const bit = collectionBit(value);
      if (bit === null || (kinds & bit) !== 0) return;
    }
    this.#hold(look, value);
  }

  /** Holds `whole` and its parts against what may stand there, and notes each that may not. */
  #hold(look: number, whole: NativeValue): Sight {
    const { node: nodeOf, nodes } = this.#script.expected;
    const parts: Part[] = [{ value: whole, node: nodeOf[look]!, of: null, name: null }];
    const wrong: string[] = [];
    let isWhole = true;
    // The list grows while it is read, so that the parts nearest to the whole come first.
    for (const part of parts) {
      const { value, node } = part;
      const { kinds, element, parts: named } = nodes[node]!;
      if (kinds === EVERY) isWhole = false;
      if ((kinds & bitOf(value)) === 0) {
        wrong.push(this.#note(look, part, kinds));
        continue;
      }
      if (typeof value !== "object" || value === null) continue;
      /** Whether `each` is looked at too: there is room for it, and it is known what may stand there. */
      const add = (each: NativeValue, at = -1, name: string | null = null): boolean => {
        const isLookedAt = at !== -1 && parts.length <= PARTS;
        if (isLookedAt) parts.push({ value: each, node: at, of: part, name });
        else isWhole = false;
        return isLookedAt;
      };
      if (!Array.isArray(value) && value.kind === "object") {
        for (const [name, each] of value.properties) add(each, named.get(propertyStep(name)), name);
        continue;
      }
      const items =
        Array.isArray(value) || value.kind === "set"
          ? value
          : value.kind === "dict"
            ? value.entries.values()
            : null;
      for (const each of items ?? []) if (!add(each, element)) break;
    }
    return { wrong, isWhole };
  }

  /** Notes that `part` may not stand there; gives what is wrong, as `Lost.what`. */
  #note(look: number, part: Part, allowed: number): string {
    const own = this.#script.expected.looks[look]!;
    const { value } = part;
    const [path, kind] = [pathOf(part), valueKindOf(toCanonical(value))];
    const what = path === "" ? kind : `${path}: ${kind}`;
    const key = `${this.#script.expected.first[look]} ${what}`;
    if (this.#found.has(key)) return what;
    // (a number may be whole, so where both may stand "a number" says it)
    const may = KINDS.filter((each) =>
      each === "integer"
        ? (allowed & (WHOLE | FRACTION)) === WHOLE
        : (allowed & kindBits(each)) === kindBits(each),
    ).map((each) => VALUE_KINDS[each].description);
    const words = this.#textOf(own).replaceAll(/\s+/gu, " ");
    const shown = `\`${words.length > 80 ? `${words.slice(0, 80)}...` : words}\``;
    const message = `${path === "" ? shown : `\`${path}\` of ${shown}`} is ${VALUE_KINDS[kind].description} here, where the compiler concluded ${may.join(" or ") || "that nothing ever stands"}.`;
    const at = {
      instruction: own.instruction,
      place: this.#placeOf(own),
      look: this.#lookAt(look),
    };
    this.#found.set(key, { kind: "value", what, message, ...at });
    return what;
  }

  /** The look at the value that the expression of `look` left last. */
  #lookAt(look: number): Look {
    const { expected, kinds } = this.#script;
    const own = expected.looks[look]!;
    return {
      ...siteOf(this.#script, this.#placeOf(own), kinds.calls.running, true),
      of: printOf(this.#textOf(own)),
      step: this.#step,
      nth: this.#times[expected.first[look]!] ?? null,
    };
  }

  /** Where it begins, as `path:line:column`. */
  #placeOf({ instruction, span }: Expression): string {
    return `${this.#fileOf(instruction)}:${span.sl + 1}:${span.sc + 1}`;
  }

  #textOf({ instruction, span }: Expression): string {
    return this.#script.wording.part(this.#fileOf(instruction), span.so, span.eo);
  }

  #fileOf(instruction: number): string {
    const { flow, plan } = this.#script;
    return plan.files[flow.fileOf(instruction)]!.path;
  }
}
