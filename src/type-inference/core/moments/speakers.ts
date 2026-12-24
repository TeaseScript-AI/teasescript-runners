import type { Expression } from "../../../ast.js";
import { fieldSources, PERSON_FIELDS, PLAYER, SPEAKER_FIELD_DOMAINS, SPEAKER_NAME_LISTS, SPEAKER_TEXT_PROPERTIES } from "../../../speaker-terms.js";
import type { PlaceId } from "../../graph.js";
import { type Definition, type DefinitionIndex, keyOf } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import type { CoreProgram } from "../program.js";
import { propertyName, type ResolvedStep, type StepOp } from "../projection-steps.js";
import type { Takes } from "./takes.js";
import { HAS_SPEAKER, LIST, OBJECT, OUTSIDE, SPEAKER, SUMMED, UNKNOWN, type Value, type Values } from "./values.js";
import type { Found } from "./walk.js";

/** What a successful read gives, independently of whether that field is present (V30 §37). */
export function fixedField(values: Values, name: string, profile = false): Value | undefined {
  const domain = SPEAKER_FIELD_DOMAINS.get(name);
  const text = values.of(kindBits("string"));
  if (SPEAKER_NAME_LISTS.has(name)) return values.of(LIST, { element: text });
  if (domain?.kind === "fixed" || name === "alias" || (profile && PERSON_FIELDS.has(name))) return text;
  return undefined;
}

/** Follow references in the walk itself so copies, calls and collection cells carry their identities too. */
export class SpeakerReferences {
  readonly #slots = new Map<string, PlaceId>();
  readonly #changes = new Map<string, { path: readonly string[]; start: number }[]>();

  public constructor(program: CoreProgram, definitions: DefinitionIndex, private readonly values: Values) {
    if (program.fieldStores.size === 0) return;
    for (const id of program.fieldStores.values()) {
      const { kind } = program.place(id);
      if (kind.kind === "speakerProperty") this.#slots.set(`${kind.speaker}.${kind.name}`, id);
    }
    // Keep the remaining path without copying it. A write through an alias can replace a reference.
    const change = (name: string, path: readonly string[], start: number): void => {
      const list = this.#changes.get(name);
      if (list === undefined) this.#changes.set(name, [{ path, start }]);
      else list.push({ path, start });
    };
    for (const d of definitions.storeDefs) {
      program.work.charge("momentSteps", 1 + d.path.length);
      const read = program.speakerReads.get(d.place);
      const path = d.kind === "add" ? [...d.path, "element"] : d.path;
      if (read !== undefined) change(read.property, path, 0);
      for (const [i, step] of path.entries()) if (step !== "element") change(propertyName(step), path, i + 1);
    }
  }

  public read(speaker: string | null, name: string, held: (place: PlaceId) => Value): Value {
    const { values } = this;
    const place = speaker === null ? undefined : this.#slots.get(`${speaker}.${name}`);
    const given = place === undefined ? undefined : held(place);
    if (given === undefined || (given.has & HAS_SPEAKER) === 0) return values.outside;
    for (const { path, start } of this.#changes.get(name) ?? []) {
      // Changing a speaker reached through a list or object leaves the reference in that container alone.
      let part = given;
      let i = start;
      while (i < path.length && part.kinds !== SPEAKER && (part.has & HAS_SPEAKER) !== 0) {
        values.charge();
        const step = path[i++]!;
        part = step === "element" ? values.element(part) : values.part(part, values.name(step));
      }
      if (i === path.length && (part.has & HAS_SPEAKER) !== 0)
        return given.kinds === SPEAKER ? values.of(SPEAKER) : values.unknown;
    }
    return given;
  }

  public project(owner: Value, step: ResolvedStep, held: (place: PlaceId) => Value): Value | undefined {
    if (owner.kinds !== SPEAKER || owner.speakers === null || !isNamed(step.op)) return undefined;
    const { values } = this;
    let result = values.nothing;
    for (const [id] of values.trees.entries(owner.speakers)) {
      const field = this.read(values.nameOf(id), propertyName(step.stored), held);
      result = values.join(result, field);
    }
    return (result.has & HAS_SPEAKER) === 0 ? undefined : result;
  }
}

interface Destination {
  readonly owner: PlaceId | null;
  readonly mixed: boolean;
  readonly name: string;
  readonly people: readonly string[];
  readonly targets: readonly Definition[];
}

/** The last speaker on a store's path owns the rest of that path, even through a copy or a call. */
export class SpeakerFields {
  readonly #places = new Map<string, Map<string, PlaceId>>();
  readonly #fields = new Set<PlaceId>();
  // A later pass may rebuild the definitions of this same program. Its target occurrences keep their ids.
  readonly #destinations = new Map<PlaceId, Destination>();
  readonly #adds = new Set<Expression>();
  readonly #writes = new Map<PlaceId, Definition[]>();

  public constructor(
    private readonly program: CoreProgram,
    private readonly found: Found,
    private readonly definitions: DefinitionIndex,
  ) {
    for (const id of program.fieldStores.values()) {
      const { kind } = program.place(id);
      if (kind.kind === "speakerProperty") this.#keep(kind.speaker, kind.name, id);
    }
  }

  #keep(speaker: string, name: string, place: PlaceId): PlaceId {
    let fields = this.#places.get(name);
    if (fields === undefined) this.#places.set(name, (fields = new Map()));
    fields.set(speaker, place);
    this.#fields.add(place);
    return place;
  }

  public has(place: PlaceId): boolean {
    return this.#fields.has(place);
  }

  public addToField(call: Expression): boolean {
    return this.#adds.has(call);
  }

  #stores(speaker: string, name: string): readonly Definition[] {
    const place = this.#places.get(name)?.get(speaker);
    return place === undefined ? [] : this.#writes.get(place) ?? [];
  }

  /** §37: only player can acquire a custom property outside the declaration. */
  public missing(d: Definition, name: string): string | undefined {
    if (SPEAKER_FIELD_DOMAINS.has(name)) return undefined;
    const { kind } = this.program.place(d.place);
    const people = this.#destinations.get(d.into!)?.people ?? (kind.kind === "speakerProperty" ? [kind.speaker] : []);
    return people.find((speaker) => speaker !== PLAYER && speaker !== "*" &&
      !this.#stores(speaker, name).some((store) => store.how === "initializer"));
  }

  public prepared(read: PlaceId, node: FlowNode | null): boolean {
    const direct = this.program.speakerReads.get(read);
    if (direct !== undefined) return direct.speaker !== null && this.present(direct.speaker, direct.property, node);
    const projection = this.program.projOf.get(read);
    return projection !== undefined && this.through(projection.owner, propertyName(projection.step.stored), node);
  }

  /** Presence is separate from the type of a successful read. A name list may be absent from the profile. */
  public present(speaker: string, name: string, node: FlowNode | null): boolean {
    if (name === "alias") return true;
    if (speaker === PLAYER && this.program.copiesProfile && PERSON_FIELDS.has(name)) return false;
    return fieldSources(name).some((source) => {
      const stores = this.#stores(speaker, source);
      if (source === "gender" && name !== source && !stores.every(({ value }) => {
        const site = value === undefined ? null : this.program.place(value).site;
        const literal = site === null ? undefined : this.program.exprAt(site)?.expression;
        const part = literal?.kind === "stringLiteral" && literal.parts.length === 1 ? literal.parts[0] : undefined;
        return part?.kind === "stringText" && (part.value === "male" || part.value === "female");
      })) return false;
      const place = this.#places.get(source)?.get(speaker);
      if (node !== null && place !== undefined && this.found.heldAt(node, place) !== undefined) return true;
      return stores.some((d) =>
        d.how === "initializer" ||
        (node !== null && d.path.length === 0 && d.kind === "whole" && d.node !== node &&
          this.destinations(d).length === 1 && this.program.dom.dominates(d.node, node)));
    });
  }

  /** A direct player field assigned locally on only some ways (§37). Calls and aliases can give it elsewhere. */
  public conditional(name: string, node: FlowNode): boolean {
    if (SPEAKER_FIELD_DOMAINS.has(name) || !this.found.came(node)) return false;
    const stores = this.#stores(PLAYER, name);
    return stores.length > 0 && stores.every((d) =>
      d.node.region === node.region && this.program.place(d.place).kind.kind === "speakerProperty" &&
      !this.#destinations.has(d.into!) && d.kind === "whole" && d.path.length === 0);
  }

  public through(owner: PlaceId, name: string, node: FlowNode | null): boolean {
    const people = this.#alone(owner);
    return people.length > 0 && people.every((speaker) => this.present(speaker, name, node));
  }

  #alone(owner: PlaceId): string[] {
    const value = this.found.seen.get(owner);
    return value?.kinds === SPEAKER && (value.marks & (OUTSIDE | SUMMED | UNKNOWN)) === 0 ? this.#people(value) : [];
  }

  #copiedField(value: PlaceId): PlaceId | undefined {
    const place = this.program.occurrenceOf.get(value);
    if (place === undefined) return undefined;
    const from = this.definitions.declOf.get(place)?.value;
    return from !== undefined && this.program.speakerReads.has(from) &&
      this.definitions.byKey.get(keyOf(place, []))?.filter((d) => d.kind === "whole").length === 1
      ? from : undefined;
  }

  #people(owner: Value): string[] {
    const { values } = this.found;
    return [...values.trees.entries(owner.speakers)].map(([id]) => values.nameOf(id));
  }

  public read(value: PlaceId): Value | undefined {
    const read = this.program.speakerReads.get(value);
    if (read !== undefined) {
      if (read.speaker !== null && !SPEAKER_FIELD_DOMAINS.has(read.property)) {
        // A single replacement visible on every way decides whether this read still holds null.
        const writes = this.#stores(read.speaker, read.property).filter((d) => d.how !== "initializer");
        const [only] = writes;
        if (writes.length === 1 && only?.value !== undefined && only.kind === "whole" && only.path.length === 0 &&
            this.destinations(only).length === 1 && this.found.seen.get(only.value)?.kinds === NULL) {
          const site = this.program.place(value).site;
          const node = site === null ? null : this.program.exprAt(site);
          if (node !== null && this.program.dom.dominates(only.node, node)) return this.found.values.of(NULL);
        }
      }
      return this.#read(read.speaker === null ? [] : [read.speaker], read.property);
    }
    const projection = this.program.projOf.get(value);
    if (projection === undefined || !isNamed(projection.step.op)) return undefined;
    const people = this.#alone(projection.owner);
    return people.length === 0 ? undefined : this.#read(people, propertyName(projection.step.stored));
  }

  #read(people: readonly string[], name: string): Value {
    const { values } = this.found;
    const fixed = fixedField(values, name);
    if (fixed !== undefined) return fixed;
    if (people.length === 0) return values.outside;
    if (SPEAKER_TEXT_PROPERTIES.has(name)) {
      // §16 allows numbers here too. A fallback title reads the original value.
      const text = kindBits("string");
      const stores = people.flatMap((person) => fieldSources(name).flatMap((key) => this.#stores(person, key)));
      return stores.length > 0 && stores.every(({ value }) => {
        const given = value === undefined ? undefined : this.found.seen.get(value);
        return given?.kinds === text && (given.marks & (OUTSIDE | SUMMED | UNKNOWN)) === 0;
      }) ? values.of(text) : values.outside;
    }
    if (SPEAKER_FIELD_DOMAINS.has(name)) return values.outside;
    let refs = null;
    for (const person of people) {
      const place = this.#places.get(name)?.get(person);
      if (place === undefined) return values.outside;
      refs = values.trees.set(refs, values.refTo(place, []), values.nothing);
    }
    return values.with(values.outside, { refs });
  }

  /** Successful reads, after stores have been judged. No assumption about availability or optional object keys. */
  public held(value: PlaceId, view: Takes): Value | undefined {
    if (this.#copiedField(value) !== undefined) {
      const place = this.program.occurrenceOf.get(value)!;
      const level = view.trailOf(place)?.level;
      return level === undefined ? undefined : view.levels.valueOf(level);
    }
    const read = this.read(value);
    return read === undefined ? undefined : view.resolved(read);
  }

  /** A decided object type alone says nothing about whether an individual property exists (§15). */
  public member(d: Definition, property: string): "all" | "none" | "some" {
    const into = this.#destinations.get(d.into!);
    if (into === undefined) return "some";
    const { values } = this.found;
    const key = values.name(property);
    const states = into.targets.flatMap(({ place }) => (this.#writes.get(place) ?? []).flatMap((write) => {
      if (write.kind !== "whole" || write.path.length > 0 || write.value === undefined) return [];
      const raw = this.found.seen.get(write.value);
      return [raw?.kinds === OBJECT ? values.hasPart(raw, key) : "not known"];
    }));
    if (states.length === 0) return "some";
    if (states.every((state) => state === "yes")) return "all";
    return states.every((state) => state === "no") ? "none" : "some";
  }

  /** Index a store once, after the walk and before any field's type is decided. */
  public stores(d: Definition): readonly Definition[] {
    if (this.#fields.has(d.place)) this.#record(d);
    const direct = this.program.speakerReads.get(d.place);
    if (d.into === undefined || (direct === undefined && d.path.length === 0)) return [d];
    let at = d.into;
    if (d.kind === "add") at = this.program.projOf.get(at)?.owner ?? at;
    const later = this.found.later.get(d.into);
    for (let i = d.path.length - 1; i >= 0; i--) {
      const projection = this.program.projOf.get(at);
      if (projection === undefined) break;
      const { owner, step } = projection;
      const after = later?.find((part) => part.path === owner)?.value;
      const value = after ?? this.found.seen.get(owner);
      if (isNamed(step.op) && value !== undefined) {
        const name = propertyName(step.stored);
        if ((value.kinds & SPEAKER) !== 0 || ((value.marks & UNKNOWN) !== 0 && this.#places.has(name))) {
          const mixed = (value.kinds & ~(SPEAKER | NULL)) !== 0 || (value.marks & (OUTSIDE | UNKNOWN)) !== 0;
          return this.#bind(d, after === undefined ? owner : null, name, this.#people(value), d.path.slice(i + 1), at, mixed);
        }
      }
      at = owner;
    }
    if (direct !== undefined)
      return this.#bind(d, null, direct.property, direct.speaker === null ? [] : [direct.speaker], d.path, d.place);
    return [d];
  }

  #bind(d: Definition, owner: PlaceId | null, name: string, known: string[], path: readonly string[], at: PlaceId, mixed = false) {
    const people = known.length > 0 ? known : [...(this.#places.get(name)?.keys() ?? [])];
    if (people.length === 0) people.push("*");
    const targets = people.map((speaker) => {
      this.program.work.charge("momentSteps");
      // An assignment through an alias can introduce a custom property of player (§37).
      const place = this.#places.get(name)?.get(speaker) ?? this.#keep(speaker, name, at);
      return { ...d, place, path, key: keyOf(place, path) };
    });
    const destination = { owner, name, people, targets, mixed };
    this.#destinations.set(d.into!, destination);
    if (d.kind === "add" && d.node.expression != null) this.#adds.add(d.node.expression);
    for (const target of targets) this.#record(target);
    return targets;
  }

  #record(d: Definition): void {
    const writes = this.#writes.get(d.place);
    if (writes === undefined) this.#writes.set(d.place, [d]);
    else writes.push(d);
  }

  public receiver(d: Definition): PlaceId | null {
    return this.#destinations.get(d.into!)?.owner ?? null;
  }

  public mixed(d: Definition): boolean {
    return this.#destinations.get(d.into!)?.mixed === true;
  }

  public field(d: Definition): string | undefined {
    const { kind } = this.program.place(d.place);
    return kind.kind === "speakerProperty" ? kind.name : this.#destinations.get(d.into!)?.name;
  }

  public destinations(d: Definition, seen?: (id: PlaceId) => Value | undefined): readonly Definition[] {
    const destination = this.#destinations.get(d.into!);
    if (destination === undefined) return [d];
    const { owner, people, targets } = destination;
    const held = owner === null || targets.length === 1 ? undefined : seen?.(owner);
    if (held?.speakers == null) return targets;
    const names = new Set(this.#people(held));
    const selected = targets.filter((_, i) => names.has(people[i]!));
    return selected.length > 0 ? selected : targets;
  }
}

const isNamed = (op: StepOp): boolean =>
  op !== "index" && op !== "entry" && op !== "element" && op !== "iteration";
