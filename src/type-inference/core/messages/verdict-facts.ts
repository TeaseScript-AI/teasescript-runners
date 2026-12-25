import type { Expression } from "../../../ast.js";
import { expressionParts } from "../../../expression-children.js";
import type { TypePlan } from "../../../plan/model.js";
import { SPEAKER_FIELD_DOMAINS, SPEAKER_FIELD_TAKES } from "../../../speaker-terms.js";
import type { ValueKind } from "../../../values/value-kinds.js";
import type { FunctionSignature, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import type { Answers } from "../answers.js";
import type { CheckedDiagnostic } from "../result.js";
import { choiceLabels } from "../contract/choices.js";
import { defaultOf, termAt, typeTags, writtenOf } from "../contract/terms.js";
import { type Definition, type DefinitionIndex, destinationOf } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { arrivalsOf } from "../invocations/arrivals.js";
import type { ItemTag } from "../items.js";
import { conversionCategory } from "../method-categories.js";
import { pathOf } from "../moments/paths.js";
import { kindOf, kindOfEach } from "../moments/levels.js";
import { type Moments, momentsOf } from "../moments/moments.js";
import { orderOf } from "../moments/script.js";
import { type Came, type Source, Sources } from "../moments/sources.js";
import type { Decider } from "../moments/takes.js";
import {
  COLLECTIONS,
  EITHER,
  isOnly,
  kindsIn,
  LIST,
  MIXED,
  namedBare,
  namedKinds,
  NULLED,
  OBJECT,
  OUTSIDE,
  SUMMED,
  UNASKED,
  UNION,
  type Value,
} from "../moments/values.js";
import type { Judged } from "../moments/verdict.js";
import { FRACTION, kindBits, NULL } from "../narrowing/kind-bits.js";
import { type CoreProgram, joinOperands, siteKey, type ValueConstraint } from "../program.js";
import { propertyName, propertyStep } from "../projection-steps.js";
import { type StoreRoot, type StoreStep, wordedPath } from "../result.js";
import type { BindingRead } from "../consumers/stores/bindings.js";
import type { MessageSource } from "./site.js";
import {
  diagnosticOf,
  type Into,
  type MixedSide,
  placeWords,
  refusedWords,
  type Saying,
  sayingsOf,
  storeStep,
  type Told,
  type Why,
} from "./verdicts.js";

/*
 * TRIAL (`pj-switch-words`). Fills in `Told`, what the words need of a verdict, from the verdict's row (`Judged`), the walk's
 * finished table and the source. It works out nothing of its own about a value: each question goes to the walk (`Moments`)
 * for one expression. What neither says is left empty, and the sentence is made without it.
 */

/** A sentence with the verdict it is said of. */
type Said = Saying & Pick<Judged, "word" | "runs">;

/** Outside data carries a placeholder null. Only include a null the script itself can supply. */
function ownKinds(value: Value | null): number {
  if (value === null || value.unknown) return 0;
  return value.outside && (value.marks & NULLED) === 0 && (namedBare(value) & NULL) === 0
    ? namedKinds(value) & ~NULL
    : namedKinds(value);
}

/** The kinds that a sentence can name of a value: none where nothing is known of it. */
// NOT KNOWN (value): a sentence names the kinds that the script itself brings
const saidKinds = (value: Value): readonly ValueKind[] => (value.unknown ? [] : kindsIn(namedKinds(value)));

/** The step from a row's value to what the place takes: an element of a list whose elements are added, or of what a loop goes through. */
const stepInto = ({ how }: Judged): readonly string[] =>
  how === "elements" || how === "loop variable" || how === "join" ? ["element"] : [];

/**
 * A verdict, where it is told, and whether that is a dict whose values a loop goes through beside its keys; `part`, which of
 * its checks it is told of, where each has a sentence of its own (`VerdictFacts.apart`).
 */
export interface ToldAt {
  readonly one: Judged;
  readonly at: SourceSite;
  readonly entries: boolean;
  readonly part?: string;
}

/** The words of the verdicts on a program's stores. What they need of the walk is asked at the first of them. */
export class StoreWords {
  #facts: VerdictFacts | undefined;

  public constructor(private readonly answers: Answers) {}

  #asked(): VerdictFacts {
    return (this.#facts ??= new VerdictFacts(this.answers));
  }

  /** The place that a check holds a value to, as the stop that the check makes names it. */
  public place(row: Judged): string {
    const words = placeWords(this.#asked().into(row, true));
    if (row.how === "loop variable") return `what ${words} goes through`;
    const { kind } = this.answers.program().place(row.place ?? row.value!);
    // (a stop of an argument or a default stands at the call or the function's head: the parameter's name alone says nothing)
    const isPassed = row.how === "argument" || row.how === "parameter default";
    return isPassed && kind.kind === "parameter" && row.at.length === 0
      ? `parameter ${words} of '${this.answers.program().functionOf(kind.fn).name}'`
      : words;
  }

  /** What the plan has no check for, as the refusal names it. */
  public refused(row: Judged): string {
    const { site } = row;
    const source = this.answers.program().files[site.file]!.source.slice(site.start, site.end);
    const text = source.length > 60 || source.includes("\n") ? null : source;
    return refusedWords(this.#asked().into(row), text, /^each call/.test(row.lacks ?? ""));
  }

  /**
   * The sentences of the rows, one at a site: an error's before a warning's, else the first. Checks of several parts at one
   * store are told one by one.
   */
  public said(
    rows: readonly ToldAt[],
    sourceOf: (made: readonly CheckedDiagnostic[]) => MessageSource,
  ): readonly Said[] {
    if (rows.length === 0) return [];
    const facts = this.#asked();
    facts.about(rows);
    const text = (site: SourceSite): string =>
      this.answers.program().files[site.file]!.source.slice(site.start, site.end);
    const made = rows
      .flatMap((row) => facts.apart(row))
      .map(({ one, at, entries, part = "" }) => {
        const told = facts.told(one, at, entries);
        return { one, part, told, diagnostic: diagnosticOf(told, facts.binding, { text }) };
      });
    const source = sourceOf(
      made.flatMap(({ diagnostic }) => (diagnostic === null ? [] : [diagnostic])),
    );
    const rank = ({ word, runs }: Pick<Judged, "word" | "runs">): number =>
      word === "owed" ? 0 : runs ? 2 : 1;
    const at = new Map<string, Map<string, Said>>();
    for (const { one, part, told, diagnostic } of made)
      for (const saying of sayingsOf(told, diagnostic, source)) {
        const key = siteKey(saying.site);
        const own: Said = { ...saying, word: one.word, runs: one.runs };
        const there = at.get(key);
        const [first] = there?.values() ?? [];
        if (there === undefined || rank(first!) < rank(one)) at.set(key, new Map([[part, own]]));
        else if (part !== "" && !there.has("") && !there.has(part) && rank(first!) === rank(one))
          there.set(part, own);
      }
    return [...at.values()].flatMap((there) => [...there.values()]);
  }
}

/** The expressions of which a fix may write the values down again: each reads no more than its parts. */
const PLAIN: ReadonlySet<Expression["kind"]> = new Set<Expression["kind"]>([
  "booleanLiteral",
  "nullLiteral",
  "numberLiteral",
  "durationLiteral",
  "regexLiteral",
  "stringLiteral",
  "identifier",
  "parenthesizedExpression",
  "listLiteral",
  "setLiteral",
  "objectLiteral",
  "dictLiteral",
  "propertyAccessExpression",
  "unaryExpression",
  "unitExpression",
  "binaryExpression",
]);

const COLLECTION = { listLiteral: "list", setLiteral: "set", dictLiteral: "dict" } as const;
type Collection = (typeof COLLECTION)[keyof typeof COLLECTION];

type SpeakerStore = Extract<CoreProgram["constraints"][number], { readonly kind: "speakerStore" }>;

/** Where a value goes: the store that takes it, and the way from that store's own part down to it. */
interface Landing {
  readonly d: Definition;
  readonly path: readonly string[];
}

class VerdictFacts {
  readonly #program: CoreProgram;
  readonly #definitions: DefinitionIndex;
  readonly #moments: Moments;
  /** The stores of each place, in the order in which they may decide what it takes. */
  readonly #stores = new Map<PlaceId, Definition[]>();
  readonly #functions = new Map<unknown, FunctionSignature>();
  /** The operation that a value is an operand of, where it stands in for another value or joins one. */
  readonly #taker = new Map<PlaceId, ValueConstraint>();
  /** What each conversion gives, by its default: the run holds that to it, so the default's row has no check. */
  readonly #converted = new Map<PlaceId, ItemTag>();
  /** The store that decided a part of a place, by both. */
  readonly #deciders = new Map<string, Definition | null>();
  /** What an object's literal holds, by the step to it. */
  readonly #properties = new Map<TypeTerm, ReadonlyMap<string, TypeTerm>>();
  readonly #fields = new Map<string, SpeakerStore>();
  readonly #optional = new Map<PlaceId, boolean>();
  readonly #calls = new Map<number, readonly SourceSite[]>();
  readonly #groups = new Map<Judged["warningCalls"][number], readonly SourceSite[]>();
  /** The expressions that all messages are about, and which stores brought them: the walk's second round, at the first question. */
  #values: readonly PlaceId[] = [];
  #sources: Sources | undefined;

  public constructor(private readonly answers: Answers) {
    this.#program = answers.program();
    this.#definitions = answers.definitions();
    this.#moments = momentsOf(this.#program, this.#definitions);
    const { work } = this.#program;
    work.charge(
      "momentSteps",
      this.#definitions.storeDefs.length + this.#program.constraints.length,
    );
    for (const d of [...this.#definitions.storeDefs, ...this.#definitions.transferDefs]) {
      const own = this.#stores.get(d.place);
      if (own === undefined) this.#stores.set(d.place, [d]);
      else own.push(d);
    }
    for (const own of this.#stores.values()) own.sort((a, b) => orderOf(a) - orderOf(b));
    for (const each of this.#program.functions)
      this.#functions.set(this.#program.functionRegion(each.id), each);
    for (const c of this.#program.constraints) {
      if (c.kind === "speakerStore") this.#fields.set(siteKey(c.site), c);
      else if (c.kind === "fallback")
        for (const side of [c.left, c.right]) this.#taker.set(side, c);
      else if (c.kind === "operation") {
        for (const side of joinOperands(c) ?? []) this.#taker.set(side, c);
        const { family, name } = c.contract;
        const own = family === "conversion" ? conversionCategory(name) : undefined;
        const right = defaultOf(c);
        if (own?.kind === "converts" && right != null) this.#converted.set(right, own.result);
      } else if ((c.kind === "get" || c.kind === "load") && c.fallback !== null)
        this.#taker.set(c.fallback, c);
    }
  }

  // What takes it

  /** Says which verdicts will be told, so that their lines are asked of the walk at once. */
  public about(rows: readonly ToldAt[]): void {
    this.#values = rows.flatMap(({ one, at }) => {
      const there = this.#program.placeBySite.get(siteKey(at));
      return [one.value, there ?? null].filter((value) => value !== null);
    });
  }

  /**
   * A row whose place takes no type as a whole, by the parts that do and that the value may not fit: the place says nothing
   * of itself, and each part has a check, a type and a store that decided it of its own.
   */
  public apart(row: ToldAt): readonly ToldAt[] {
    const { one, at } = row;
    const { place, path, parts } = one;
    if (
      one.word !== "owed" ||
      one.check !== null ||
      one.byCall !== null ||
      parts.length === 0 ||
      (path.length > one.at.length && one.misfits.length > 0) ||
      this.into(one).form !== "place"
    )
      return [row];
    const value =
      siteKey(at) === siteKey(one.site) ? one.value : this.#program.placeBySite.get(siteKey(at));
    const trail = place === null ? null : this.#moments.takes.trailOf(place);
    const open = parts.filter((each) => {
      const own = value == null ? null : this.#part(value, [...stepInto(one), ...each.path]);
      return own === null || !own.known || (own.marks & SUMMED) !== 0;
    });
    this.#program.work.charge("momentSteps", parts.length);
    return (open.length === 0 ? parts : open).map((each) => {
      const own = [...one.at, ...each.path];
      return {
        ...row,
        one: { ...one, path: own, decider: trail?.decider(this.#moments.takes.levels, own) ?? null },
        part: own.join("."),
      };
    });
  }

  /** What takes the value of a row: at the part where it does not fit, or with `whole` at the part that takes it. */
  public into(row: Judged, whole = false): Into {
    const { how, place, value } = row;
    if (how === "speaker field") return this.#field(row);
    if (how === "fallback")
      return {
        form: "fallback",
        otherwise: this.#isOtherwise(value),
        root: this.#landsTyped(value),
      };
    if (place !== null) {
      const d = this.#storeOf(row);
      const handle = d === undefined ? null : this.answers.handleStore(d.node);
      return this.#place(place, whole ? row.at : row.path, row, handle);
    }
    // (a cell or the side of a join: an owed one is told of the place that takes the whole, main's words for it)
    const from = how === "join" ? this.#taker.get(value!) : undefined;
    const owner =
      from !== undefined && "result" in from
        ? from.result
        : value === null
          ? undefined
          : this.#ownerOf(value);
    const path = whole ? [] : row.path;
    const landing = owner === undefined ? null : this.#landing(owner);
    if (row.word === "owed" && landing !== null)
      return this.#place(
        landing.d.place,
        [...destinationOf(landing.d), ...landing.path, "element", ...path],
        row,
        null,
      );
    const literal = owner === undefined ? undefined : this.#collectionOf(owner);
    if (row.word === "owed" && how !== "join")
      return { form: "literal", literal: literal ?? "list" };
    const start =
      landing !== null && landing.path.length === 0 && landing.d.path.length === 0
        ? landing.d
        : null;
    const layers = !whole && row.word === "wrong" && path.includes("element");
    const first =
      !layers || owner === undefined
        ? undefined
        : from === undefined
          ? this.#firstOf(owner)
          : joinOperands(from)?.[0];
    return {
      form: "mixed",
      first: this.#mixedSide(first, path, from !== undefined),
      other: this.#mixedSide(layers ? value : null, path, from !== undefined),
      collection: how === "join" ? this.#joinedAs(from) : (literal ?? "list"),
      path: wordedPath(path, (above) => this.#planKinds(row.check, above)),
      operator: how === "join" ? this.#operatorOf(from) : null,
      root:
        start !== null && (start.how === "initializer" || start.how === "parameter default")
          ? this.#rootOf(start.place)
          : null,
      levels: this.#levelsOf(row, path),
    };
  }

  readonly #first = new Map<PlaceId, PlaceId | undefined>();

  #firstOf(owner: PlaceId): PlaceId | undefined {
    if (!this.#first.has(owner)) this.#first.set(owner, this.#cells(owner, "element")[0]);
    return this.#first.get(owner);
  }

  /** The check combines both sides. A description needs each occurrence separately. */
  #mixedSide(value: PlaceId | null | undefined, path: readonly string[], join: boolean): MixedSide {
    if (value === null || value === undefined)
      return { shown: path, optional: [], nullable: undefined };
    let part = this.#seen(value);
    // At the read use the occurrence. Below it a written collection keeps its declared optional layers.
    let written = this.#writtenRead(value);
    if (join && written !== null) written = termAt(written, ["element"]);
    if (join && part !== null) part = this.#moments.calls.part(part, "element");
    const shown: string[] = [];
    const optional: boolean[] = [];
    const property = path.findLastIndex((step) => step !== "element");
    for (const [at, step] of path.entries()) {
      const kinds = kindsIn(ownKinds(part));
      if (at > property + 1)
        optional.push((written === null ? kinds : typeTags(written)).includes("null"));
      const layer = kinds.includes("set") ? "member" : kinds.includes("dict") ? "entry" : step;
      shown.push(step === "element" ? layer : step);
      if (part !== null) part = this.#moments.calls.part(part, step);
      if (written !== null) written = termAt(written, [step]);
    }
    return {
      shown,
      optional,
      nullable:
        written !== null
          ? typeTags(written).includes("null")
          : part === null
            ? undefined
            : (ownKinds(part) & NULL) !== 0,
    };
  }

  #place(
    place: PlaceId,
    path: readonly string[],
    row: Judged,
    handle: Extract<Into, { form: "place" }>["handle"],
  ): Into {
    const { kind } = this.#program.place(place);
    const steps = path.map((step) =>
      step === "element" || !step.startsWith("#") ? step : "element",
    );
    const above = steps.map((_, length) => this.#levelAt(place, steps.slice(0, length), row));
    // (a part alone was decided, so the value from outside may be of any collection there)
    const isPart = row.check === null && row.parts.length > 0;
    return {
      form: "place",
      name:
        kind.kind === "binding" || kind.kind === "parameter"
          ? kind.name
          : kind.kind === "result"
            ? `${this.#program.functionOf(kind.fn).name}()`
            : this.#program.place(place).label,
      root: this.#rootOf(place),
      path: wordedPath(steps, (before) => above[before.length]!),
      steps: steps.map((step, at) => {
        const own = storeStep(step, above[at]!);
        return isPart && above[at]!.length === 0 && "collection" in own
          ? { ...own, unsure: true }
          : own;
      }),
      written: writtenOf(kind) !== null,
      optional: this.#levelAt(place, [], row).includes("null"),
      handle,
    };
  }

  #field({ site, brings, value: id }: Judged): Extract<Into, { form: "field" }> {
    const c = this.#fields.get(siteKey(site));
    const field = c?.property ?? (brings !== null && typeof brings !== "number"
      ? this.#moments.calls.fields.field(brings) : undefined) ?? "";
    const domain = SPEAKER_FIELD_DOMAINS.get(field);
    const value = id === null ? null : this.#seen(id);
    const list = value !== null && isOnly(value, LIST) && (value.marks & SUMMED) === 0;
    const names = domain?.kind === "fixed" && domain.list;
    return {
      form: "field",
      field,
      takes:
        domain === undefined || domain.kind === "text field"
          ? "text"
          : domain.kind === "takes"
            ? domain.kinds
            : domain.kind === "fixed"
              ? names
                ? "text list"
                : ["string"]
              : [],
      list,
    };
  }

  /** The kinds a place takes at a path above the part that a row is on. */
  #levelAt(
    place: PlaceId,
    path: readonly string[],
    { place: own, at, check }: Judged,
  ): readonly ItemTag[] {
    const written = writtenOf(this.#program.place(place).kind);
    const term = written === null ? null : termAt(written, path);
    if (term !== null) return typeTags(term);
    if (place === own && path.length >= at.length) {
      const kinds = this.#planKinds(check, path.slice(at.length));
      if (kinds.length > 0) return kinds;
    }
    const { takes } = this.#moments;
    const level = takes.at(place, []);
    if (level === null) return [];
    const { taken, nullable } = takes.downTo(level, path);
    const kind = kindOf(taken) ?? kindOfEach(taken);
    return kind === null ? [] : nullable ? [kind, "null"] : [kind];
  }

  /** The variable, parameter or result that a fix can declare. */
  #rootOf(place: PlaceId): StoreRoot | null {
    const { kind, site } = this.#program.place(place);
    if (kind.kind === "binding")
      return kind.declared === "let" || kind.declared === "global"
        ? { kind: kind.declared, name: kind.name, site }
        : null;
    if (kind.kind === "result")
      return { kind: "result", name: this.#program.functionOf(kind.fn).name, site: null };
    return kind.kind === "parameter" ? { kind: "parameter", name: kind.name, site } : null;
  }

  // Where a literal, a join or a fallback stands

  /** The literal that a cell's value stands in. */
  #ownerOf(value: PlaceId): PlaceId | undefined {
    for (const { place } of this.#definitions.byValue.get(value) ?? []) {
      const { kind } = this.#program.place(place);
      if (kind.kind === "cell") return kind.owner;
    }
    return undefined;
  }

  #collectionOf(literal: PlaceId): Collection | undefined {
    const site = this.#program.place(literal).site;
    let syntax = site === null ? null : this.#program.syntaxAt(site);
    while (syntax?.kind === "parenthesizedExpression") syntax = syntax.expression;
    return syntax !== null && syntax !== undefined && Object.hasOwn(COLLECTION, syntax.kind)
      ? COLLECTION[syntax.kind as keyof typeof COLLECTION]
      : undefined;
  }

  /** The store that takes a value, through the literals, joins and fallbacks around it; `null` where none does. */
  // DEPTH: the expressions around one another
  #landing(value: PlaceId, path: readonly string[] = []): Landing | null {
    this.#program.work.charge("momentSteps");
    for (const d of this.#definitions.byValue.get(value) ?? []) {
      const { kind } = this.#program.place(d.place);
      if (kind.kind === "cell") return this.#landing(kind.owner, ["element", ...path]);
      if (kind.kind === "property")
        return this.#landing(kind.owner, [propertyStep(kind.name), ...path]);
      if (d.kind === "whole" || d.kind === "add")
        return { d, path: d.how === "elements" ? path.slice(1) : path };
    }
    const taker = this.#taker.get(value);
    return taker === undefined || !("result" in taker) ? null : this.#landing(taker.result, path);
  }

  #isOtherwise(value: PlaceId | null): boolean {
    return value !== null && this.#taker.get(value)?.kind === "fallback";
  }

  /** The variable with a written type in which the result lands that a value may stand in for. */
  #landsTyped(value: PlaceId | null): StoreRoot | null {
    const taker = value === null ? undefined : this.#taker.get(value);
    if (taker === undefined || !("result" in taker)) return null;
    const into = (this.#definitions.byValue.get(taker.result) ?? []).find(
      ({ kind, path }) => kind === "whole" && path.length === 0,
    );
    return into === undefined || writtenOf(this.#program.place(into.place).kind) === null
      ? null
      : this.#rootOf(into.place);
  }

  #operatorOf(c: ValueConstraint | undefined): "+" | "+=" | "union()" {
    if (c?.kind !== "operation") return "+";
    if (c.contract.family === "method") return "union()";
    return this.#isCompound(c) ? "+=" : "+";
  }

  #joinedAs(c: ValueConstraint | undefined): Collection {
    const left = c === undefined ? null : joinOperands(c)?.[0];
    const seen = left === null || left === undefined ? null : this.#seen(left);
    return seen !== null && seen !== undefined && saidKinds(seen).includes("set") ? "set" : "list";
  }

  /** What both sides of a join hold together at each level down to the part. */
  #levelsOf(
    { check, misfits }: Judged,
    path: readonly string[],
  ): readonly (readonly ItemTag[])[] | null {
    if (path.some((step) => step !== "element")) return null;
    return [...path, null].map((_, at) => {
      const kinds = this.#planKinds(check, path.slice(0, at));
      return at < path.length ? kinds : [...new Set([...kinds, ...misfits])];
    });
  }

  // What the plan's check says

  #planKinds(plan: TypePlan | null, path: readonly string[]): ItemTag[] {
    const kinds = [...new Set(kindsOfPlan(partOfPlan(plan, path)))];
    // Both spellings of T? read as “T or null”, including a union written with null first.
    if (kinds.length === 2 && kinds[0] === "null") kinds.reverse();
    return kinds;
  }

  /** The kinds that the part takes, `null` among them. */
  #takes(row: Judged): readonly ItemTag[] {
    if (row.how === "speaker field") return SPEAKER_FIELD_TAKES.get(this.#field(row).field) ?? [];
    // (where each call has a type of its own there: those of all calls)
    if (row.byCall !== null)
      return [
        ...new Set(
          row.byCall.asks.flatMap((ask) =>
            ask === null || ask === undefined ? [] : this.#takes({ ...row, ...ask, byCall: null }),
          ),
        ),
      ];
    const below = row.path.slice(row.at.length);
    // (a row whose place takes no type as a whole says what its parts take)
    const part = row.parts?.find(
      ({ path }) => path.length === below.length && path.every((step, at) => step === below[at]),
    );
    const kinds =
      part === undefined ? this.#planKinds(row.check, below) : this.#planKinds(part.type, []);
    const converted =
      row.how === "fallback" && row.value !== null ? this.#converted.get(row.value) : undefined;
    if (kinds.length === 0 && converted !== undefined) return [converted];
    if (kinds.length > 0 || row.place === null) return kinds;
    return this.#levelAt(row.place, row.path, row);
  }

  // What comes

  /** What an expression gives, without what the place it is read from refused; `null` where no way leads there. */
  #seen(value: PlaceId): Value | null {
    const { calls, takes } = this.#moments;
    const raw = calls.seen(value);
    return raw === undefined ? null : takes.leaf(value, raw);
  }

  /** A part of what an expression gives. */
  #part(value: PlaceId, path: readonly string[]): Value | null {
    let at = this.#seen(value);
    for (const step of path) at = at === null ? null : this.#moments.calls.part(at, step);
    return at;
  }

  /** Whether an expression reads a place, or a part of one, that has a written type. */
  #isWritten(value: PlaceId): boolean {
    const read = pathOf(this.#program, value);
    return read !== null && writtenOf(this.#program.place(read.root).kind) !== null;
  }

  #writtenRead(value: PlaceId): TypeTerm | null {
    const read = pathOf(this.#program, value);
    if (read === null) return null;
    const written = writtenOf(this.#program.place(read.root).kind);
    return written === null ? null : termAt(written, read.path);
  }

  /** What stands in for the value of a load, a `get` or an `otherwise`, where that is what does not fit. */
  #defaultOf(
    value: PlaceId,
    path: readonly string[],
    offends: (value: Value | null) => boolean,
  ): PlaceId | null {
    const c = this.#program.opOf.get(value);
    if (c === undefined) return null;
    const own =
      c.kind === "fallback"
        ? c.right
        : c.kind === "operation"
          ? (defaultOf(c) ?? null)
          : "fallback" in c
            ? c.fallback
            : null;
    return own !== null && offends(this.#part(own, path)) ? own : null;
  }

  /** Where main tells of a join: at the whole of it, and of a `+=` at what is added. */
  #joinSite({ how, value }: Judged, site: SourceSite): SourceSite {
    const c = how === "join" && value !== null ? this.#taker.get(value) : undefined;
    if (c === undefined || !("result" in c) || this.#operatorOf(c) === "+=") return site;
    return this.#program.place(c.result).site ?? site;
  }

  /** The store that a row is on. */
  #storeOf({ place, value, how }: Judged): Definition | undefined {
    if (place === null || value === null) return undefined;
    const all = (this.#definitions.byValue.get(value) ?? []).filter((d) => d.place === place);
    return all.find((d) => d.how === how) ?? all[0];
  }

  /** All that the words need of a verdict; `at`, another value that the same verdict stands for. */
  public told(row: Judged, told: SourceSite, entries: boolean): Told {
    const at = siteKey(told) === siteKey(row.site) ? null : told;
    const program = this.#program;
    program.work.charge("momentSteps");
    const error = row.word === "wrong";
    const d = this.#storeOf(row);
    const takes = this.#takes(row);
    const rest = [...stepInto(row), ...row.path.slice(row.at.length)];
    // (told of another site: what a loop goes through, or a later store of the variable)
    const whole = at === null ? row.value : (program.placeBySite.get(siteKey(at)) ?? null);
    const all = whole === null ? null : this.#part(whole, rest);
    const outside = /outside$/.test(row.why) || (!error && ((all?.marks ?? 0) & OUTSIDE) !== 0);
    // (what an open written type as `list` holds counts as from outside, also where the script's own stores say what it is)
    const known =
      row.misfits.length > 0 && (!outside || (whole !== null && this.#isWritten(whole)));
    const offends = (value: Value | null): boolean =>
      value !== null &&
      (known
        ? saidKinds(value).some((kind) => row.misfits.includes(kind))
        : (!value.known || (value.marks & SUMMED) !== 0));
    const brings: readonly ItemTag[] = known ? row.misfits : error ? [] : ["unknown"];
    // A setter checks the whole result. Its requirement need not be the type inferred for a default.
    const field = row.how === "speaker field";
    const standsIn =
      !field && error && row.place !== null && whole !== null && !brings.includes("null")
        ? this.#defaultOf(whole, rest, offends)
        : null;
    const start = field || whole === null ? null : this.#stand(standsIn ?? whole, rest, offends);
    const op = whole === null ? undefined : program.opOf.get(whole);
    const fallback =
      !field && !error && outside && rest.length === 0 && op?.kind === "fallback" &&
      this.#hostOf(op.left) !== null && !offends(this.#seen(op.right))
        ? op
        : null;
    const value = fallback?.left ?? start?.value ?? whole;
    const reached = start?.reached ?? 0;
    // (the store's own site says which argument, default or return it is)
    const site =
      value === whole || value === null
        ? (at ?? this.#siteOf(row, d))
        : (program.place(value).site ?? told);
    const below = rest.slice(reached);
    const into: Into =
      standsIn === null
        ? this.into(row)
        : {
            form: "fallback",
            otherwise: this.#isOtherwise(standsIn),
            root: rest.length === 0 ? this.#landsTyped(standsIn) : null,
          };
    const part = value === null ? null : this.#part(value, below);
    // (of several kinds an error names those beside a `null`: `requiredOf`)
    const others = row.misfits.filter((kind) => kind !== "null");
    // (a name list is judged by its elements)
    const blamed = into.form === "field" && into.list && into.takes === "text list" ? [...below, "element"] : below;
    // A warning that explains why a block inherits no test already says what to fix (ADR 0021, rule 5.5).
    const sources = (): readonly Source[] | null =>
      known && value !== null
        ? this.#broughtBy(value, others.length > 0 ? others : row.misfits, blamed)
        : null;
    const elements = into.form === "field" && into.takes === "text list" && into.list;
    // (beside data from outside, a fallback's own kind is the one to test a speaker field's value for)
    const fits =
      part === null || !(known || field) || elements
        ? []
        : saidKinds(part).filter((kind) => kind !== "null" && !row.misfits.includes(kind));
    // A possible fraction and a whole number share the name "number". The latter still gives a valid guard.
    if (!error && into.form === "fallback" && part !== null && (part.marks & (MIXED | EITHER)) !== 0 &&
        row.misfits.includes("number") && takes.includes("integer"))
      fits.push("integer");
    const each = error && row.calls.length > 0 && d !== undefined && this.#isOfTheCall(d);
    return {
      error,
      into,
      takes,
      decider: row.place === null ? this.#firstCell(row) : this.#decidedBy(row.decider, row, d),
      site: into.form === "mixed" && error ? this.#joinSite(row, site) : site,
      below:
        row.how === "loop variable" && reached === 0
          ? [{ collection: entries ? "dict" : "list" }, ...this.#stepsBelow(value, below).slice(1)]
          : this.#stepsBelow(value, below),
      brings,
      fits: row.calls.length > 0 ? [] : fits.filter((kind) => fitsIn(kind, takes)),
      why: outside && !known ? { word: "outside" } : this.#why(row, value, blamed, known, sources),
      union: this.#union(row, d, part),
      narrow: error && part !== null && (part.marks & UNION) !== 0 && below.length > 0,
      writer: error ? this.#writer(sources(), site) : null,
      nullable: null,
      ...(error && known && brings.includes("null") && below.length === 0 && value !== null
        ? this.#nullFrom(value, site)
        : {}),
      calls: each || !this.#isEveryCall(row, d) ? row.calls : [],
      warningCalls: row.byCall === null ? this.#warningCalls(row) : [],
      deciders: row.deciders,
      each,
      fallback: fallback === null ? null : program.place(fallback.right).site,
      chosen:
        error || row.byCall === null
          ? null
          : {
              ...this.#callers(d),
              brings: kindsIn(ownKinds(part)),
              optional: row.place !== null && this.#takesNull(row.place),
            },
      present: this.#isPresent(site),
      host: this.#hostOf(value),
    };
  }

  /** The site of the stored value, with the record of its argument, default or return where it is one. */
  #siteOf(row: Judged, d: Definition | undefined): SourceSite {
    if (d === undefined) return row.site;
    if (siteKey(d.site) === siteKey(row.site)) return d.site;
    // The view reads an identity call as a grouped argument but retains the call's span (r4-452).
    const { file, start, end } = row.site;
    if (d.site.file !== file || d.site.start > start || d.site.end < end) return row.site;
    return this.#program.syntaxAt(d.site)?.kind === "parenthesizedExpression" ? d.site : row.site;
  }

  /**
   * The innermost expression that brings the part: a cell of a literal in the order written, a side of a join, or the
   * right side of a `+=`; else the value itself. `reached`: how many of the path's steps it is below the value.
   */
  #stand(
    whole: PlaceId,
    path: readonly string[],
    offends: (value: Value | null) => boolean,
  ): { readonly value: PlaceId; readonly reached: number } {
    let at = { value: whole, reached: 0 };
    let marked = at;
    for (;;) {
      this.#program.work.charge("momentSteps");
      const step = path[at.reached];
      const cells =
        step === undefined
          ? []
          : this.#cells(at.value, step).map((value) => ({ value, reached: at.reached + 1 }));
      const sides =
        cells.length > 0
          ? []
          : this.#sides(at.value, step !== undefined).map((value) => ({
              value,
              reached: at.reached,
            }));
      const next = [...cells, ...sides].find(({ value, reached }) =>
        offends(this.#part(value, path.slice(reached))),
      );
      if (next === undefined || this.#program.place(next.value).site === null)
        return this.#takenIn(marked);
      // Selecting a fallback only leads us to the literal. Keep the operation until we reach a cell.
      if (this.#program.opOf.get(at.value)?.kind !== "fallback") marked = next;
      at = next;
    }
  }

  /** Of a compound assignment, the value it takes in, where that is not known to be whole; else the assignment. */
  #takenIn<At extends { readonly value: PlaceId }>(at: At): At {
    const c = this.#program.opOf.get(at.value);
    if (c?.kind !== "operation" || !this.#isCompound(c)) return at;
    const right = c.arguments[1];
    const value = right === undefined ? null : this.#seen(right);
    if (value === null) return at;
    const isWhole = value.known && (value.marks & SUMMED) === 0 && kindsIn(value.kinds).join() === "integer";
    return isWhole ? at : { ...at, value: right! };
  }

  #isCompound(c: Extract<ValueConstraint, { readonly kind: "operation" }>): boolean {
    const { kind } = this.#program.place(c.result);
    return kind.kind === "value" && kind.node === "compound";
  }

  /** The values of a literal's cells at one step, in the order written. */
  #cells(literal: PlaceId, step: string): readonly PlaceId[] {
    return (this.#program.hasOf.get(literal) ?? []).flatMap(({ type }) => {
      const cell = this.#cellAt(type, step);
      return cell?.kind !== "ref"
        ? []
        : [...(this.#definitions.cellDefs.get(cell.place) ?? [])]
            .sort((a, b) => orderOf(a) - orderOf(b))
            .flatMap(({ value, how }) =>
              value === undefined || how === "elements" ? [] : [value],
            );
    });
  }

  /** What a literal holds at one step: its elements, or a property's value. */
  #cellAt(term: TypeTerm, step: string): TypeTerm | null {
    if (term.kind === "list" || term.kind === "set" || term.kind === "dict")
      return step === "element" ? term.element : null;
    if (term.kind !== "object") return null;
    let own = this.#properties.get(term);
    if (own === undefined) {
      const properties = term.properties ?? [];
      this.#program.work.charge("momentSteps", properties.length);
      own = new Map(properties.map(({ name, type }) => [propertyStep(name), type]));
      this.#properties.set(term, own);
    }
    return own.get(step) ?? null;
  }

  /** Follow an otherwise arm only to locate a part inside it. A whole cell keeps the expression's site. */
  #sides(value: PlaceId, below: boolean): readonly PlaceId[] {
    const c = this.#program.opOf.get(value);
    if (below && c?.kind === "fallback") {
      const left = this.#seen(c.left);
      if (left === null || !left.known) return [];
      if (left.kinds === NULL) return [c.right];
      return (left.kinds & NULL) === 0 ? [c.left] : [];
    }
    if (c?.kind !== "operation") return [];
    if (this.#isCompound(c)) return c.arguments.slice(1);
    const sides = joinOperands(c);
    if (sides === null) return [];
    // The operands of a sum fit the operator. The result is what fails to fit the place.
    if (!below && c.contract.family === "operator" && (ownKinds(this.#seen(value)) & LIST) === 0)
      return [];
    return sides;
  }

  #stepsBelow(value: PlaceId | null, path: readonly string[]): readonly StoreStep[] {
    return path.map((step, at) => {
      const above = value === null ? null : this.#part(value, path.slice(0, at));
      return storeStep(
        step.startsWith("#") ? "element" : step,
        above === null ? [] : saidKinds(above),
      );
    });
  }

  // Why it is not known to fit

  #why(
    { word, misfits }: Judged,
    value: PlaceId | null,
    below: readonly string[],
    known: boolean,
    sources: () => readonly Source[] | null,
  ): Why {
    if (word === "wrong" || value === null) return { word: "not said" };
    const node = this.#nodeOf(value);
    const own = this.#beforeTheBody(value, node);
    if (own !== null) return own;
    if (!known) return { word: "not known" };
    const by = this.#byParameter(value, node);
    if (by !== null) return by;
    const op = this.#program.opOf.get(value);
    if (op?.kind === "operation" && op.evidence?.kind === "choice") {
      // Only an unlabelled button gets its answer from the option's value or text (V30 §19).
      const labels = choiceLabels(op);
        if (op.arguments.some((arg, i) => {
          const option = labels[i] === undefined ? this.#seen(arg) : null;
          return option?.known === true && (option.kinds & (COLLECTIONS | OBJECT)) !== 0;
        }))
        return { word: "choice" };
    }
    return (
      (below.length === 0 ? this.#element(value) : null) ??
      // (a place that a store makes a `number` is one before that store too: no way need lead from there, V30 §12)
      (misfits.includes("number") ? null : this.#changed(value, node, below, sources())) ?? {
        word: "not said",
      }
    );
  }

  // Which store brought it (`moments/sources.ts`)

  #broughtBy(
    value: PlaceId,
    kinds: readonly ValueKind[],
    path: readonly string[],
  ): readonly Source[] | null {
    this.#sources ??= new Sources(this.#program, this.#definitions, this.#values);
    // (of a number, the half that is not whole)
    const bits = kinds.reduce(
      (all, kind) => all | (kind === "number" ? FRACTION : kindBits(kind)),
      0,
    );
    return this.#sources.broughtBy(value, bits, path);
  }

  /** The one store that brings a kind to the variable read here; `null` where several may, or the expression itself does. */
  #writer(sources: readonly Source[] | null, { file }: SourceSite): Told["writer"] {
    const [only, ...others] = sources ?? [];
    if (only === undefined || others.length > 0 || only.came === "here" || only.value === null)
      return null;
    const { site } = only;
    return { site, file: site.file === file ? null : this.#program.pathOf(site.file) };
  }

  /** Of a variable that is read, how a store that brings the kind comes between. */
  #changed(
    value: PlaceId,
    node: FlowNode | null,
    below: readonly string[],
    sources: readonly Source[] | null,
  ): Why | null {
    const read = pathOf(this.#program, value);
    if (sources === null || read === null) return null;
    const stores = sources.filter(({ how }) => !/^(argument|parameter default|return)$/.test(how));
    const came = (word: Came): boolean => stores.some((source) => source.came === word);
    for (const by of ["block", "call", "round"] as const)
      if (came(by)) return { word: "changed", by };
    if (came("around")) {
      const before = this.#beforeTheBody(value, node);
      return before?.word === "before the call" ? before : null;
    }
    // (a value of one store alone hangs on no branch, and the elements of one collection stand beside each other)
    const held = [...read.path, ...below].some(
      (step) => step === "element" || step.startsWith("#"),
    );
    if (held || !came("before")) return null;
    const every = this.#part(value, below);
    const all = this.#broughtBy(value, every === null ? [] : saidKinds(every), below) ?? [];
    return all.length > 1 ? { word: "changed", by: "branch" } : null;
  }

  #nodeOf(value: PlaceId): FlowNode | null {
    const { site } = this.#program.place(value);
    return site === null ? null : this.#program.exprAt(site);
  }

  /** Of a value that stood in a variable before the block or the function around the read began. */
  #beforeTheBody(value: PlaceId, node: FlowNode | null): Why | null {
    if (node === null) return null;
    const handler = this.#program.handlerOf(node)?.handler;
    const callable = this.#program.callableAt(node);
    if (handler === undefined && callable?.kind !== "function") return null;
    const read = pathOf(this.#program, value);
    if (read === null) return null;
    // The read itself has already discarded tests from outside this body.
    const before = this.#moments.found.heldAt(node, read.root);
    if (before === undefined || (before.marks & UNASKED) === 0) return null;
    if (handler !== undefined) return { word: "before the block", handler };
    const { site } = this.#program.place(read.root);
    if (callable?.kind !== "function" || site === null) return null;
    const { start, end } = callable.declaration.span;
    const inside = site.file === node.file && site.start >= start.offset && site.end <= end.offset;
    return inside ? null : { word: "before the call", callable: callable.declaration.name.name };
  }

  #isOfSeveralCallsItself(place: PlaceId): boolean {
    const { kind } = this.#program.place(place);
    return kind.kind === "parameter" && this.#callsOf(kind.fn).length > 1;
  }

  /** Whether values hang on a parameter of a function with several calls, also by the one call that hands it on. */
  #isOfSeveralCalls(values: readonly PlaceId[]): boolean {
    const pending = [...values];
    const seen = new Set<PlaceId>();
    for (let value = pending.pop(); value !== undefined; value = pending.pop())
      for (const on of this.#moments.calls.hangsOn(value)) {
        this.#program.work.charge("momentSteps");
        if (seen.has(on)) continue;
        seen.add(on);
        if (this.#isOfSeveralCallsItself(on)) return true;
        for (const d of this.#stores.get(on) ?? []) if (d.value !== undefined) pending.push(d.value);
      }
    return false;
  }

  /** Of a value that hangs on a parameter of a function with several calls. */
  #byParameter(value: PlaceId, node: FlowNode | null): Why | null {
    // (what a call gives hangs on what its body returns)
    const called = this.#program.callSites.get(value)?.callee().result;
    const gives =
      called === undefined
        ? [value]
        : (this.#stores.get(called) ?? []).map((d) => d.value ?? value);
    if (!this.#isOfSeveralCalls(gives)) return null;
    const read = pathOf(this.#program, value);
    const callable = node === null ? null : this.#program.callableAt(node);
    const own =
      read !== null &&
      read.path.length === 0 &&
      this.#isOfSeveralCallsItself(read.root) &&
      callable?.kind === "function";
    return { word: "parameter", own, callable: own ? callable.declaration.name.name : null };
  }

  /** Of one element of a collection, where any may be of the kind. */
  #element(value: PlaceId): Why | null {
    const read = this.#program.projOf.get(value);
    if (read === undefined || !["index", "entry", "element", "selection"].includes(read.step.op))
      return null;
    const owner = this.#seen(read.owner);
    const { site } = this.#program.place(read.owner);
    if (owner === null || site === null) return null;
    const kinds = saidKinds(owner).filter((kind) => kind !== "null");
    return {
      word: "element",
      receiver: { text: this.#program.textAt(site), kinds, member: "[...]" },
    };
  }

  /** What brings a `null` where the expression says it itself: what it is, or a written type that lets one in. */
  #nullFrom(value: PlaceId, site: SourceSite): Partial<Pick<Told, "writer" | "nullable">> {
    const read = pathOf(this.#program, value);
    const selects = this.#element(value) !== null;
    if (read === null || selects) return { writer: { site, file: null } };
    const { kind, site: declared } = this.#program.place(read.root);
    const written = writtenOf(kind);
    if (kind.kind !== "parameter" || read.path.length > 0 || declared === null || written === null)
      return {};
    if (!typeTags(written).includes("null")) return {};
    return {
      nullable: {
        site: declared,
        file: declared.file === site.file ? null : this.#program.pathOf(declared.file),
      },
    };
  }

  /** A copy of a written union that a later store decides: only a start can be declared as that union. */
  #union(
    { why, place, path }: Judged,
    d: Definition | undefined,
    value: Value | null,
  ): Told["union"] {
    if (!/unsettled$/.test(why) || d?.how !== "initializer" || place === null || value === null)
      return null;
    return this.#decider(place, path, d)?.later === true ? saidKinds(value) : null;
  }

  #hostOf(value: PlaceId | null): string | null {
    const read = value === null ? null : pathOf(this.#program, value);
    if (read === null || !this.#program.isHost(read.root)) return null;
    const { kind } = this.#program.place(read.root);
    return "name" in kind ? kind.name : null;
  }

  // Which store decided it, as the verdict or the place's own trail says

  #decider(place: PlaceId, path: readonly string[], d: Definition | undefined): Told["decider"] {
    if (writtenOf(this.#program.place(place).kind) !== null) return null;
    const { takes } = this.#moments;
    const decider = takes.trailOf(place)?.decider(takes.levels, path) ?? null;
    return this.#decidedBy(decider, { place, path }, d);
  }

  #decidedBy(
    decider: Decider | null,
    { place, path }: Pick<Judged, "place" | "path">,
    d: Definition | undefined,
  ): Told["decider"] {
    const by = decider === null || place === null ? null : this.#storeAt(place, decider.site);
    if (by === null || decider === null) return null;
    // (that a value's own store decided it tells nothing, but of a literal, whose cells are held to each other)
    const isWhole = path.length === destinationOf(by).length;
    if (by === d && decider.call === null && isWhole) return null;
    return {
      // (of one store for several calls, the call that came first is what decided)
      site: decider.call?.first ?? by.site,
      later: d !== undefined && orderOf(d) < orderOf(by),
      copied: this.#isCopy(by, path),
      open: this.#open(by, path),
    };
  }

  /** The store of a place that a trail knows by its site. */
  #storeAt(place: PlaceId, site: SourceSite): Definition | null {
    const key = `${place} ${siteKey(site)}`;
    let by = this.#deciders.get(key);
    if (by === undefined) {
      const stores = this.#stores.get(place) ?? [];
      this.#program.work.charge("momentSteps", stores.length);
      by = stores.find((d) => siteKey(d.site) === siteKey(site)) ?? null;
      this.#deciders.set(key, by);
    }
    return by;
  }

  /** Whether what a deciding store brings to a part is read from a place, or given by a function, with a written type. */
  #isCopy({ value }: Definition, path: readonly string[]): boolean {
    let at = value;
    for (const step of path) {
      const cell = at === undefined ? undefined : this.#cells(at, step)[0];
      if (cell === undefined) break;
      at = cell;
    }
    if (at === undefined) return false;
    const called = this.#program.callSites.get(at)?.callee().result;
    return (
      this.#isWritten(at) ||
      (called !== undefined && writtenOf(this.#program.place(called).kind) !== null)
    );
  }

  /** The same of the place that a literal goes into: an earlier store of it, else the literal itself. */
  #firstCell(row: Judged): Told["decider"] {
    const into = this.#ownPlaceOf(row);
    return into === null
      ? null
      : this.#decider(
          into.d.place,
          [...destinationOf(into.d), ...into.path, "element", ...row.path],
          into.d,
        );
  }

  #ownPlaceOf({ how, value }: Judged): Landing | null {
    const from = how === "join" && value !== null ? this.#taker.get(value) : undefined;
    const owner =
      from !== undefined && "result" in from
        ? from.result
        : value === null
          ? undefined
          : this.#ownerOf(value);
    return owner === undefined || how === "fallback" ? null : this.#landing(owner);
  }

  /** The kinds of the written type that a deciding copy takes, where it leaves the part open (`object`, V30 §12). */
  #open(by: Definition, path: readonly string[]): readonly ItemTag[] | null {
    if (by.how !== "initializer" || by.value === undefined || path.length === 0) return null;
    const whole = this.#writtenRead(by.value);
    if (whole === null) return null;
    const term = termAt(whole, path);
    return term === null || typeTags(term).includes("unknown") ? typeTags(whole) : null;
  }

  // The calls

  /** Only the views that need the check. A relay may lead to the same call by several paths. */
  #warningCalls({ warningCalls }: Judged): readonly SourceSite[] {
    if (warningCalls.length === 0) return [];
    const calls = new Map<string, SourceSite>();
    for (const group of warningCalls) {
      let sites = this.#groups.get(group);
      if (sites === undefined) this.#groups.set(group, (sites = group()));
      for (const site of sites) calls.set(siteKey(site), site);
    }
    return [...calls.values()].sort((a, b) => a.file - b.file || a.start - b.start);
  }

  #callsOf(fn: number): readonly SourceSite[] {
    let sites = this.#calls.get(fn);
    if (sites === undefined) {
      sites = arrivalsOf(this.#program)
        .callsOf(fn)
        .filter(({ live }) => live)
        .map(({ site }) => site.call.site)
        .sort((a, b) => a.file - b.file || a.start - b.start);
      this.#calls.set(fn, sites);
    }
    return sites;
  }

  #around(d: Definition): FunctionSignature | undefined {
    return this.#functions.get(this.#program.callableAt(d.node));
  }

  /** Whether the calls of a row are all that the function around it has, so that naming them says nothing. */
  #isEveryCall({ calls }: Judged, d: Definition | undefined): boolean {
    const fn = d === undefined ? undefined : this.#around(d);
    if (fn === undefined) return false;
    const named = new Set(calls.map(siteKey));
    return this.#callsOf(fn.id).every((call) => named.has(siteKey(call)));
  }

  /** Whether each call has the place for itself: a parameter, or a variable of the function. */
  #isOfTheCall(d: Definition): boolean {
    const { kind, site } = this.#program.place(d.place);
    if (writtenOf(kind) !== null) return false;
    if (kind.kind === "parameter") return true;
    const callable = this.#program.callableAt(d.node);
    if (callable?.kind !== "function" || site === null || site.file !== d.node.file) return false;
    const { start, end } = callable.declaration.span;
    return site.start >= start.offset && site.end <= end.offset;
  }

  /** Whether some store of a place brings a `null`. */
  #takesNull(place: PlaceId): boolean {
    let own = this.#optional.get(place);
    if (own === undefined) {
      const stores = this.#stores.get(place) ?? [];
      this.#program.work.charge("momentSteps", stores.length);
      own = stores.some(
        ({ value }) => value !== undefined && (ownKinds(this.#seen(value)) & NULL) !== 0,
      );
      this.#optional.set(place, own);
    }
    return own;
  }

  #callers(d: Definition | undefined): Pick<NonNullable<Told["chosen"]>, "calls" | "defaulted"> {
    const fn = d === undefined ? undefined : this.#around(d);
    if (fn === undefined) return { calls: [], defaulted: false };
    const defaulted = arrivalsOf(this.#program)
      .callsOf(fn.id)
      .some(({ bound }) => bound !== null && bound.size < fn.parameters.length);
    return { calls: this.#callsOf(fn.id), defaulted };
  }

  // What a fix may write down again

  #isPresent(site: SourceSite): boolean {
    const root = this.#program.syntaxAt(site);
    const pending: Expression[] = root === null ? [] : [root];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      this.#program.work.charge("momentSteps");
      if (!PLAIN.has(at.kind)) return false;
      let inner = at;
      while (inner.kind === "parenthesizedExpression") inner = inner.expression;
      const { start, end } = inner.span;
      const place = this.#program.placeBySite.get(
        siteKey({ file: site.file, start: start.offset, end: end.offset }),
      );
      const value = place === undefined ? null : this.#seen(place);
      if (value === null || !value.known || (value.kinds & NULL) !== 0 || (value.marks & SUMMED) !== 0) return false;
      for (const part of expressionParts(at)) pending.push(part);
    }
    return root !== null;
  }

  /**
   * The variable, parameter or function with its own written type that a read at a site reads, for a copy's source
   * (`declaredRead` of the old judge, which goes with it).
   */
  public readonly binding: BindingRead = (read) => {
    const program = this.#program;
    const at = program.placeBySite.get(siteKey(read));
    if (at === undefined) return null;
    const place = program.occurrenceOf.get(at);
    if (place === undefined) {
      const call = program.callSites.get(at);
      if (call === undefined) return null;
      const fn = call.callee();
      const result = writtenOf(program.place(fn.result).kind);
      return result === null ? null : { name: fn.name, site: fn.site, type: typeTags(result) };
    }
    const { kind, site } = program.place(place);
    const written = writtenOf(kind);
    const named =
      kind.kind === "parameter" ||
      (kind.kind === "binding" && (kind.declared === "let" || kind.declared === "global"));
    return written === null || site === null || !named
      ? null
      : { name: kind.name, site, type: typeTags(written) };
  };
}

/** Whether a kind is one of those that a part takes: a whole number is a number too. */
const fitsIn = (kind: ItemTag, takes: readonly ItemTag[]): boolean =>
  takes.length === 0 || takes.includes(kind) || (kind === "integer" && takes.includes("number"));

function kindsOfPlan(type: TypePlan | null): ItemTag[] {
  if (type === null) return [];
  return type.kind === "union" ? type.members.flatMap(kindsOfPlan) : [type.kind as ItemTag];
}

// DEPTH: the steps of a path in a plan's type
function partOfPlan(type: TypePlan | null, path: readonly string[]): TypePlan | null {
  const [step, ...rest] = path;
  if (type === null || step === undefined) return type;
  if (type.kind === "union") {
    const own = type.members.map((each) => partOfPlan(each, path)).filter((each) => each !== null);
    return own.length === 0 ? null : own.length === 1 ? own[0]! : { kind: "union", members: own };
  }
  if (step === "element") return "element" in type ? partOfPlan(type.element, rest) : null;
  if (type.kind !== "object" || !("properties" in type)) return null;
  return partOfPlan(
    type.properties?.find(({ name }) => name === propertyName(step))?.type ?? null,
    rest,
  );
}
