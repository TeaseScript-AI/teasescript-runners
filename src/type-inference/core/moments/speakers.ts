import type { Expression } from "../../../ast.js";
import type { DeclaredSpeaker } from "../../../object-properties.js";
import {
  fieldSources,
  PERSON_FIELDS,
  PLAYER,
  SPEAKER_FIELD_DOMAINS,
  SPEAKER_FIELD_TAKES,
  SPEAKER_NAME_LISTS,
  type SpeakerFieldDomain,
} from "../../../speaker-terms.js";
import type { PlaceId } from "../../graph.js";
import { type Definition, type DefinitionIndex, keyOf } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import { kindBits, NULL } from "../narrowing/kind-bits.js";
import { type CoreProgram, joinOperands, siteKey } from "../program.js";
import { propertyName, type ResolvedStep, type StepOp } from "../projection-steps.js";
import type { Here } from "./expressions.js";
import { find } from "./maps.js";
import type { Script } from "./script.js";
import { below, changed, type Step } from "./steps.js";
import type { Takes } from "./takes.js";
import {
  HAS_SPEAKER,
  isOnly,
  LIST,
  namedKinds,
  OBJECT,
  SPEAKER,
  SUMMED,
  type Value,
  type Values,
} from "./values.js";
import type { Found } from "./walk.js";

/** What a successful read gives, independently of whether that field is present (V30 §37). */
export function fixedField(values: Values, name: string, profile = false): Value | undefined {
  const domain = SPEAKER_FIELD_DOMAINS.get(name);
  const text = values.of(kindBits("string"));
  if (SPEAKER_NAME_LISTS.has(name)) return values.of(LIST, { element: text });
  if (domain?.kind === "fixed" || name === "alias" || (profile && PERSON_FIELDS.has(name)))
    return text;
  return undefined;
}

/** A store that sets a part of a speaker's field, or the whole field through another name than the speaker's own. */
interface FieldChange {
  /** The expression whose field is set, or the speaker by its name; `null` for one the compiler cannot tell apart. */
  readonly owner: PlaceId | string | null;
  /** The parts on the way from the field to what is set, by the expressions that name them. */
  readonly parts: readonly PlaceId[];
  readonly value: PlaceId;
  readonly adds: boolean;
}

/** Follow references in the walk itself so copies, calls and collection cells carry their identities too. */
export class SpeakerReferences {
  readonly #slots = new Map<string, Map<string, PlaceId>>();
  /** Of each field that a speaker may come into, the stores that its variable does not see, the shallowest first. */
  readonly #changes = new Map<string, FieldChange[]>();

  public constructor(
    private readonly script: Script,
    definitions: DefinitionIndex,
    private readonly values: Values,
  ) {
    const { program } = script;
    for (const id of program.fieldStores.values()) {
      const { kind } = program.place(id);
      if (kind.kind !== "speakerProperty") continue;
      const slots = this.#slots.get(kind.name);
      if (slots === undefined) this.#slots.set(kind.name, new Map([[kind.speaker, id]]));
      else slots.set(kind.speaker, id);
    }
    if (program.speakers.size === 0) return;
    const brought = new Set<string>();
    for (const d of definitions.storeDefs)
      if (d.value !== undefined && d.into !== undefined) {
        const names = this.#keep(d, d.value, d.into);
        if (!this.#isPlain(d.value)) for (const name of names) brought.add(name);
      }
    for (const [name, changes] of this.#changes)
      if (brought.has(name)) changes.sort((a, b) => a.parts.length - b.parts.length);
      else this.#changes.delete(name);
  }

  /** Whether an expression surely gives no speaker and nothing that holds one; `+` may join lists of them. */
  #isPlain(value: PlaceId): boolean {
    const { hasOf, opOf } = this.script.program;
    const isScalar = (at: PlaceId): boolean =>
      hasOf.get(at)?.every(({ type }) => type.kind === "atom" && type.name !== "speaker") === true;
    const operation = opOf.get(value);
    if (operation?.kind !== "operation" || operation.contract.family !== "operator")
      return isScalar(value);
    return joinOperands(operation)?.some(isScalar) ?? true;
  }

  /** Keeps a store at each field on its path, and gives the names of these fields. */
  #keep(d: Definition, value: PlaceId, into: PlaceId): readonly string[] {
    const { program } = this.script;
    const adds = d.kind === "add";
    const parts: PlaceId[] = [];
    const names: string[] = [];
    const keep = (name: string, owner: FieldChange["owner"]): void => {
      const change = { owner, parts: parts.toReversed(), value, adds };
      const changes = this.#changes.get(name);
      if (changes === undefined) this.#changes.set(name, [change]);
      else changes.push(change);
      names.push(name);
    };
    let at = adds ? (program.projOf.get(into)?.owner ?? into) : into;
    for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at)) {
      program.work.charge("momentSteps", 1 + parts.length);
      if (isNamed(step.step.op)) keep(propertyName(step.step.stored), step.owner);
      parts.push(at);
      at = step.owner;
    }
    const read = program.speakerReads.get(at);
    if (read !== undefined && (adds || parts.length > 0)) keep(read.property, read.speaker);
    const { kind } = program.place(d.place);
    if (kind.kind === "speakerProperty") names.push(kind.name);
    return names;
  }

  /** What a field holds where a speaker may be in it; data from outside where none is, for its kinds are asked elsewhere. */
  public read(speaker: string | null, name: string, here: Here): Value {
    const { values } = this;
    const slots = this.#slots.get(name);
    const own = speaker === null ? [...(slots?.values() ?? [])] : [slots?.get(speaker)];
    let held = values.none("a sum of no parts");
    for (const slot of own) if (slot !== undefined) held = values.join(held, here.variable(slot));
    for (const { owner, parts, value, adds } of this.#changes.get(name) ?? []) {
      values.charge();
      if (!this.#sets(owner, speaker, here)) continue;
      const given = here.operand(value);
      const steps = parts.map((part) => this.script.stepOf(part, here.operand));
      if (!this.#passesSpeaker(held, steps))
        held = changed(values, held, steps, (at) =>
          adds ? values.added(at, given, false) : values.join(at, given),
        );
    }
    return !held.unknown && (held.has & HAS_SPEAKER) === 0
      ? values.fromOutside("of a speaker's field that holds no speaker")
      : held;
  }

  /** Whether `steps` lead through a speaker in `held`: what is set there is that speaker's, and `held` stays as it is. */
  #passesSpeaker(held: Value, steps: readonly Step[]): boolean {
    let at = held;
    for (const step of steps) {
      if ((at.has & HAS_SPEAKER) === 0) return false;
      if (isOnly(at, SPEAKER | NULL)) return true;
      at = below(this.values, at, step);
    }
    return false;
  }

  /** Whether a store through `owner` may set a field of `speaker`. */
  // NOT KNOWN (value): data from outside holds no speaker (V30 §37)
  #sets(owner: FieldChange["owner"], speaker: string | null, here: Here): boolean {
    if (owner === null || speaker === null) return true;
    if (typeof owner === "string") return owner === speaker;
    const value = here.operand(owner);
    if (value.unknown) return true;
    if ((namedKinds(value) & SPEAKER) === 0) return false;
    return value.speakers === null || find(value.speakers, this.values.name(speaker)) !== null;
  }

  /** The field `step` of the speakers that `owner` may be, as `read` gives it; `undefined` where it can be none. */
  // NOT KNOWN (owner): what comes beside its speakers is no speaker (V30 §37), and its caller asks for that
  public project(owner: Value, { op, stored }: ResolvedStep, here: Here): Value | undefined {
    if (owner.unknown || (namedKinds(owner) & SPEAKER) === 0 || !isNamed(op)) return undefined;
    const { values } = this;
    const name = propertyName(stored);
    const people =
      owner.speakers === null
        ? [null]
        : [...values.trees.entries(owner.speakers)].map(([id]) => values.nameOf(id));
    return people.reduce(
      (all, speaker) => values.join(all, this.read(speaker, name, here)),
      values.none("a sum of no parts"),
    );
  }
}

interface Destination {
  readonly owner: PlaceId | null;
  readonly mixed: boolean;
  readonly name: string;
  readonly people: readonly string[];
  /** Whether the walk names the speakers; where not, `people` are those with a field of this name. */
  readonly isKnown: boolean;
  readonly targets: readonly Definition[];
}

/** The speakers without a property that a store sets, and whether it can reach no other. */
export interface Lacking {
  readonly speakers: readonly [DeclaredSpeaker, ...DeclaredSpeaker[]];
  readonly all: boolean;
}

/** The last speaker on a store's path owns the rest of that path, even through a copy or a call. */
export class SpeakerFields {
  readonly #places = new Map<string, Map<string, PlaceId>>();
  readonly #fields = new Set<PlaceId>();
  // A later pass may rebuild the definitions of this same program. Its target occurrences keep their ids.
  readonly #destinations = new Map<PlaceId, Destination>();
  readonly #adds = new Set<Expression>();
  /** Where a compound store reads the field it changes: its target is no expression of its own in the flow graph. */
  readonly #readAt = new Map<PlaceId, FlowNode>();
  /** Where `player.copyFrom(playerProfile)` runs. */
  readonly #copies: FlowNode[] = [];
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
    for (const d of definitions.storeDefs) {
      const c =
        d.how === "compound" && d.value !== undefined ? program.opOf.get(d.value) : undefined;
      if (c?.kind === "operation" && c.arguments[0] !== undefined)
        this.#readAt.set(c.arguments[0], d.node);
    }
    if (program.copiesProfile)
      for (const c of program.constraints)
        if (
          c.kind === "speakerStore" &&
          c.property === "gender" &&
          copiedFromProfile(program, c.value)
        ) {
          const node = program.effectNode(c.site);
          if (node !== null) this.#copies.push(node);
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
    return place === undefined ? [] : (this.#writes.get(place) ?? []);
  }

  /** The speakers a store may reach that lack `name`: only `player` takes a property its block does not declare (§37). */
  public lacking(d: Definition, name: string): Lacking | undefined {
    if (SPEAKER_FIELD_DOMAINS.has(name)) return undefined;
    const { kind } = this.program.place(d.place);
    const destination = this.#destinations.get(d.into!);
    const own = kind.kind === "speakerProperty" ? [kind.speaker] : [];
    const people = (
      destination?.isKnown === false ? [...this.program.speakers] : (destination?.people ?? own)
    ).filter((speaker) => speaker !== "*");
    const [first, ...others] = people
      .filter((speaker) => !this.#takes(speaker, name))
      .map((speaker) => ({ speaker, properties: this.#declared(speaker) }));
    return first && { speakers: [first, ...others], all: 1 + others.length === people.length };
  }

  #takes(speaker: string, name: string): boolean {
    return speaker === PLAYER || this.#declares(speaker, name);
  }

  #declares(speaker: string, name: string): boolean {
    return this.#stores(speaker, name).some((store) => store.how === "initializer");
  }

  /** The custom properties that a speaker's block declares. */
  #declared(speaker: string): readonly string[] {
    return [...this.#places.keys()].filter(
      (name) => !SPEAKER_FIELD_DOMAINS.has(name) && this.#declares(speaker, name),
    );
  }

  /** Of the places a store may reach, those of the speakers that have the property; all where none has it. */
  public takers(d: Definition, seen?: (id: PlaceId) => Value | undefined): readonly Definition[] {
    const all = this.destinations(d, seen);
    const destination = this.#destinations.get(d.into!);
    if (destination === undefined || SPEAKER_FIELD_DOMAINS.has(destination.name)) return all;
    const { people, targets, name } = destination;
    const having = all.filter((target) => this.#takes(people[targets.indexOf(target)]!, name));
    return having.length > 0 ? having : all;
  }

  /** Whether every way to a read of a field gives it one. */
  public prepared(read: PlaceId, at: FlowNode | null): boolean {
    const { program } = this;
    const node = at ?? this.#readAt.get(read) ?? null;
    const direct = program.speakerReads.get(read);
    if (direct !== undefined)
      return direct.speaker !== null && this.present(direct.speaker, direct.property, node);
    const projection = program.projOf.get(read);
    if (projection === undefined) return false;
    // (a loop over the entries of a dict projects them at the site of the dict)
    const [own, owner] = [program.place(read).site, program.place(projection.owner).site];
    if (own !== null && owner !== null && siteKey(own) === siteKey(owner))
      return this.prepared(projection.owner, node);
    return this.through(projection.owner, propertyName(projection.step.stored), node);
  }

  /** Presence is separate from the type of a successful read. A name list may be absent from the profile. */
  public present(speaker: string, name: string, node: FlowNode | null): boolean {
    if (name === "alias") return true;
    if (speaker !== PLAYER && !SPEAKER_FIELD_DOMAINS.has(name)) return this.#takes(speaker, name);
    // (a copy of the profile gives the player each of these, V30 §37, and takes away what the profile lacks)
    if (speaker === PLAYER && this.program.copiesProfile && PERSON_FIELDS.has(name))
      return (
        node !== null &&
        this.#copies.some((copy) => copy !== node && this.program.dom.dominates(copy, node))
      );
    return fieldSources(name).some((source) => {
      const stores = this.#stores(speaker, source);
      if (
        source === "gender" &&
        name !== source &&
        !stores.every(({ value }) => {
          const site = value === undefined ? null : this.program.place(value).site;
          const literal = site === null ? undefined : this.program.exprAt(site)?.expression;
          const part =
            literal?.kind === "stringLiteral" && literal.parts.length === 1
              ? literal.parts[0]
              : undefined;
          return part?.kind === "stringText" && (part.value === "male" || part.value === "female");
        })
      )
        return false;
      const place = this.#places.get(source)?.get(speaker);
      if (node !== null && place !== undefined && this.found.heldAt(node, place) !== undefined)
        return true;
      return stores.some(
        (d) =>
          d.how === "initializer" ||
          (node !== null &&
            d.path.length === 0 &&
            d.kind === "whole" &&
            d.node !== node &&
            this.destinations(d).length === 1 &&
            this.program.dom.dominates(d.node, node)),
      );
    });
  }

  /** A direct player field assigned locally on only some ways (§37). Calls and aliases can give it elsewhere. */
  public conditional(name: string, node: FlowNode): boolean {
    if (SPEAKER_FIELD_DOMAINS.has(name) || !this.found.came(node)) return false;
    const stores = this.#stores(PLAYER, name);
    return (
      stores.length > 0 &&
      stores.every(
        (d) =>
          d.node.region === node.region &&
          this.program.place(d.place).kind.kind === "speakerProperty" &&
          !this.#destinations.has(d.into!) &&
          d.kind === "whole" &&
          d.path.length === 0,
      )
    );
  }

  public through(owner: PlaceId, name: string, node: FlowNode | null): boolean {
    const people = this.#alone(owner);
    return people.length > 0 && people.every((speaker) => this.present(speaker, name, node));
  }

  #alone(owner: PlaceId): string[] {
    const value = this.found.seen.get(owner);
    return isExactly(value, SPEAKER) ? this.#people(value) : [];
  }

  #copiedField(value: PlaceId): PlaceId | undefined {
    const place = this.program.occurrenceOf.get(value);
    if (place === undefined) return undefined;
    const from = this.definitions.declOf.get(place)?.value;
    return from !== undefined &&
      this.program.speakerReads.has(from) &&
      this.definitions.byKey.get(keyOf(place, []))?.filter((d) => d.kind === "whole").length === 1
      ? from
      : undefined;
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
        const writes = this.#stores(read.speaker, read.property).filter(
          (d) => d.how !== "initializer",
        );
        const [only] = writes;
        if (
          writes.length === 1 &&
          only?.value !== undefined &&
          only.kind === "whole" &&
          only.path.length === 0 &&
          this.destinations(only).length === 1 &&
          isExactly(this.found.seen.get(only.value), NULL)
        ) {
          const site = this.program.place(value).site;
          const node = site === null ? null : this.program.exprAt(site);
          if (node !== null && this.program.dom.dominates(only.node, node))
            return this.found.values.of(NULL);
        }
      }
      return this.#read(read.speaker === null ? [] : [read.speaker], read.property);
    }
    const projection = this.program.projOf.get(value);
    if (projection === undefined || !isNamed(projection.step.op)) return undefined;
    const people = this.#alone(projection.owner);
    return people.length === 0
      ? undefined
      : this.#read(people, propertyName(projection.step.stored));
  }

  /** Whether `value` reads a field through a speaker's name or through what holds only speakers. */
  public reads(value: PlaceId): boolean {
    if (this.program.speakerReads.has(value)) return true;
    const projection = this.program.projOf.get(value);
    return (
      projection !== undefined &&
      isNamed(projection.step.op) &&
      this.#alone(projection.owner).length > 0
    );
  }

  #read(people: readonly string[], name: string): Value {
    const { values } = this.found;
    const fixed = fixedField(values, name);
    if (fixed !== undefined) return fixed;
    if (people.length === 0) return values.anything;
    const domain = SPEAKER_FIELD_DOMAINS.get(name);
    const outside = values.fromOutside("of a speaker's field that holds no speaker");
    if (domain !== undefined) return this.#left(people, name, domain) ?? outside;
    let refs = null;
    for (const person of people) {
      const place = this.#places.get(name)?.get(person);
      if (place === undefined) return values.anything;
      refs = values.trees.set(refs, values.refTo(place, []), values.none("only the key counts"));
    }
    return values.with(outside, { refs });
  }

  /**
   * The kinds that the stores of a built-in field without a type of its own leave in it (V30 §37): of what is not known,
   * those its setter lets in. Undefined for data from outside in a name or title, whose every shown kind may be another
   * reader's error, for a colour, and for the options in `bubble` and `prose`, which no setter checks inside.
   */
  #left(people: readonly string[], name: string, domain: SpeakerFieldDomain): Value | undefined {
    const takes = (SPEAKER_FIELD_TAKES.get(name) ?? []).reduce(
      (bits, kind) => bits | kindBits(kind),
      0,
    );
    if (domain.kind === "falls back" || (takes & OBJECT) !== 0) return undefined;
    const [own, ...others] = fieldSources(name);
    const joined = name === "displayName";
    let kinds = 0;
    for (const person of people) {
      // (the engine joins a display name of the other fields; the profile's are text)
      if (
        (joined && others.some((key) => this.#stores(person, key).length > 0)) ||
        (person === PLAYER && this.program.copiesProfile && PERSON_FIELDS.has(name))
      )
        kinds |= kindBits("string");
      for (const { value } of (joined ? [own!] : fieldSources(name)).flatMap((key) =>
        this.#stores(person, key),
      )) {
        const given = value === undefined ? undefined : this.found.seen.get(value);
        if (given?.known === true && (given.marks & SUMMED) === 0) kinds |= given.kinds & takes;
        else if (domain.kind === "text field") return undefined;
        else kinds |= takes;
      }
    }
    // (of all the stores: which of them the read finds is not known, so none of the kinds surely comes)
    return kinds === 0 ? undefined : this.found.values.of(kinds, { bare: 0 });
  }

  /** The field that `value` reads, which `reads` says is one. */
  public nameOf(value: PlaceId): string {
    const read = this.program.speakerReads.get(value);
    return read?.property ?? propertyName(this.program.projOf.get(value)!.step.stored);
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
    const states = into.targets.flatMap(({ place }) =>
      (this.#writes.get(place) ?? []).flatMap((write) => {
        if (write.kind !== "whole" || write.path.length > 0 || write.value === undefined) return [];
        const raw = this.found.seen.get(write.value);
        return [isExactly(raw, OBJECT) ? values.hasPart(raw, key) : "not known"];
      }),
    );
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
        if (value.unknown ? this.#places.has(name) : (namedKinds(value) & SPEAKER) !== 0) {
          const mixed = !value.known || (value.kinds & ~(SPEAKER | NULL)) !== 0;
          return this.#bind(
            d,
            after === undefined ? owner : null,
            name,
            this.#people(value),
            d.path.slice(i + 1),
            at,
            mixed,
          );
        }
      }
      at = owner;
    }
    if (direct !== undefined)
      return this.#bind(
        d,
        null,
        direct.property,
        direct.speaker === null ? [] : [direct.speaker],
        d.path,
        d.place,
      );
    return [d];
  }

  #bind(
    d: Definition,
    owner: PlaceId | null,
    name: string,
    known: string[],
    path: readonly string[],
    at: PlaceId,
    mixed = false,
  ) {
    const people = known.length > 0 ? known : [...(this.#places.get(name)?.keys() ?? [])];
    if (people.length === 0) people.push("*");
    const targets = people.map((speaker) => {
      this.program.work.charge("momentSteps");
      // An assignment through an alias can introduce a custom property of player (§37).
      const place = this.#places.get(name)?.get(speaker) ?? this.#keep(speaker, name, at);
      return { ...d, place, path, key: keyOf(place, path) };
    });
    const destination = { owner, name, people, isKnown: known.length > 0, targets, mixed };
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

  public destinations(
    d: Definition,
    seen?: (id: PlaceId) => Value | undefined,
  ): readonly Definition[] {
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

/** Whether a value is known to be of `kinds` alone, whatever call brings it. */
const isExactly = (value: Value | undefined, kinds: number): value is Value =>
  value !== undefined && isOnly(value, kinds) && (value.marks & SUMMED) === 0;

/** Whether a value stored into the player comes with `player.copyFrom(playerProfile)`. */
function copiedFromProfile(program: CoreProgram, value: PlaceId): boolean {
  const { kind } = program.place(value);
  return kind.kind === "value" && kind.node === "copyFrom";
}

const isNamed = (op: StepOp): boolean =>
  op !== "index" && op !== "entry" && op !== "element" && op !== "iteration";
