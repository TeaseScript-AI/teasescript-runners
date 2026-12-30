import {
  fieldSources,
  PLAYER,
  SPEAKER_FIELD_DOMAINS,
  SPEAKER_FIELD_TAKES,
  SPEAKER_TEXT_PROPERTIES,
} from "../../../speaker-terms.js";
import type {
  Constraint,
  ConstraintGraph,
  Origin,
  Place,
  PlaceId,
  ReachedFields,
  SourceSite,
  SpeakerPath,
  TypeTerm,
} from "../../graph.js";
import { joinParts, keepText, stepText } from "../budget.js";
import { siteKey } from "../program.js";
import { methodCategory } from "../method-categories.js";
import type { ItemScope } from "../items.js";
import { Retained } from "../retained/retained.js";
import type { Receiver } from "./receiver.js";
import type { SpeakerSet } from "./speaker-set.js";

// A speaker's fields as places (V30 §37): each own field, which only the speaker's block declares, and each built-in
// field. An access whose speakers the analysis names is bound to the fields it reaches, but one through a value in a
// speaker's block and those `Unresolved` holds; whether a way to a read gave the built-in field is the flow check's
// (`speaker-flow.ts`).

type Store = Extract<Constraint, { readonly kind: "store" }>;
type SpeakerStore = Extract<Constraint, { readonly kind: "speakerStore" }>;
type SpeakerRead = Extract<Constraint, { readonly kind: "speakerRead" }>;
/** A property access, as the graph projects it. */
export type Access = Extract<Constraint, { readonly kind: "project" }>;

/** A field and a value the script stores into it. */
export type StartValue = Pick<SpeakerStore, "property" | "value">;

/** The accesses to own fields that the analysis leaves as collected, whose checks the runtime makes. */
export interface Unresolved {
  /**
   * The properties a store writes whose one speaker the analysis cannot tell, or a block from outside data; and
   * `bubble` and `prose` where any store takes outside data, since their setter does not check what is in them.
   */
  readonly written: Set<string>;
  /** The reads through several speakers whose fields have no one type, or that a test names (`readKey`). */
  readonly read: Set<string>;
  /** The stores into built-in fields (`siteKey`) of outside data, which the setter checks (`SPEAKER_FIELD_TAKES`). */
  readonly checked: Set<string>;
}

export function readKey({ id }: SpeakerSet, property: string): string {
  return joinParts(id, property);
}

/** The constraint graph with its speakers' fields bound: `bound`. */
export class FieldBinder {
  /** The start values that read something, whose kinds their literals do not show. */
  public readonly reading: StartValue[] = Retained.array("FieldBinder.reading");
  /** The stores into built-in fields of a value that no literal shows. */
  public readonly builtIn: (StartValue & { readonly site: SourceSite })[] =
    Retained.array("FieldBinder.builtIn");
  /** Whether some read of a built-in field takes its value from several fields. */
  public joins = false;
  /** The names of the built-in fields that some store gives, by speaker. */
  readonly #given = Retained.map<string, Set<string>>("FieldBinder.#given");
  /** Those that the speaker's block gives, which stand from the session's start. */
  readonly #standing = Retained.map<string, Set<string>>("FieldBinder.#standing");
  /** The places whose whole type stands in the source. */
  readonly #plain = Retained.set<PlaceId>("FieldBinder.#plain");
  /** Each own field's start value, by its speaker and name. */
  readonly #declared = Retained.map<string, Map<string, SpeakerStore>>("FieldBinder.#declared");
  /** Each store by the place it writes. */
  readonly #stores = Retained.map<PlaceId, Store>("FieldBinder.#stores");
  /** The places a store or a changing method writes below: `lead.data` in `lead.data.v = 2`. */
  readonly #below = Retained.set<PlaceId>("FieldBinder.#below");
  /** The speakers of each access to bind, by the place it reaches. */
  readonly #accesses = Retained.map<
    PlaceId,
    { readonly access: Access; readonly speakers: SpeakerSet }
  >("FieldBinder.#accesses");
  readonly #places: Place[] = Retained.array("FieldBinder.#places");
  readonly #constraints: Constraint[] = Retained.array("FieldBinder.#constraints");
  readonly #paths: SpeakerPath[] = Retained.array("FieldBinder.#paths");
  /** The fields' places made so far, by their labels. */
  readonly #fields = Retained.map<string, PlaceId>("FieldBinder.#fields");
  readonly #reached = Retained.map<string, ReachedFields>("FieldBinder.#reached");
  readonly #readBuiltIn = Retained.map<string, ReachedFields>("FieldBinder.#readBuiltIn");

  /** `receiverOf` says which speakers an access's receiver holds; `unresolved.written` gains what it cannot tell. */
  public constructor(
    readonly graph: ConstraintGraph,
    readonly receiverOf: (access: Access) => Receiver,
    readonly unresolved: Unresolved,
    readonly scope: ItemScope,
  ) {}

  /** `values`: whether the source reads a speaker as a value, through which it may reach a field it names nowhere else. */
  public bound(values: boolean): ConstraintGraph {
    const { graph } = this;
    const named = graph.constraints.some(
      (c) => c.kind === "speakerRead" || c.kind === "speakerStore",
    );
    if (!named && !values) return graph;
    this.scope.work.charge("indexSteps", 4 * graph.constraints.length + graph.places.length);
    this.#collect();
    for (const c of graph.constraints) this.#leaveOpen(c);
    if (!named && this.#accesses.size === 0) return graph;
    for (const c of graph.constraints) this.#bind(c);
    return {
      ...graph,
      places: this.#places,
      constraints: this.#constraints,
      speakerPaths: this.#paths,
    };
  }

  #collect(): void {
    for (const place of this.graph.places) this.#places.push(place);
    const owners = new Map<PlaceId, PlaceId>();
    // (the collector gives what a value reads just before the store of the value)
    let read: SourceSite | null = null;
    for (const c of this.graph.constraints) {
      if (c.kind === "project") owners.set(c.into, c.owner);
      else if (c.kind === "store") this.#stores.set(c.into, c);
      if (
        c.kind === "speakerStore" &&
        c.speaker !== null &&
        SPEAKER_FIELD_DOMAINS.has(c.property)
      ) {
        note(this.#given, c.speaker, c.property);
        // (a copy of the player profile takes away what the profile lacks)
        if (c.role === "start value" && c.speaker !== PLAYER)
          note(this.#standing, c.speaker, c.property);
      } else if (c.kind === "has" && isPlain(c.type)) this.#plain.add(c.place);
      if (c.kind === "speakerStore" && c.role === "start value" && isOwn(c)) {
        let fields = this.#declared.get(c.speaker);
        if (fields === undefined)
          this.#declared.set(c.speaker, (fields = Retained.map("FieldBinder.#declared[]")));
        fields.set(c.property, c);
        if (read !== null && read.file === c.site.file && read.start >= c.site.start)
          this.reading.push(c);
      } else if (c.kind !== "has" && c.kind !== "store") read = c.site;
    }
    const written = (from: PlaceId | undefined): void => {
      for (let at = from; at !== undefined && !this.#below.has(at); at = owners.get(at)) {
        this.scope.work.charge("indexSteps");
        this.#below.add(at);
      }
    };
    for (const c of this.graph.constraints)
      if (c.kind === "store") written(owners.get(c.into));
      else if (
        c.kind === "operation" &&
        c.receiver !== null &&
        c.contract.family === "method" &&
        methodCategory(c.contract.name)?.receiver !== undefined
      )
        written(c.receiver);
  }

  /** Takes an access whose speakers are named for binding, and leaves the property of any other store unresolved. */
  #leaveOpen(c: Constraint): void {
    const { written } = this.unresolved;
    if (c.kind === "speakerStore" && c.speaker === null) written.add(c.property);
    else if (c.kind === "speakerRead" && c.speaker === null && this.#below.has(c.occurrence))
      written.add(c.property);
    // (in a block, whether a field reached through a value is there yet is the runtime's to say)
    if (c.kind !== "project" || typeof c.step === "string" || c.declaring === true) return;
    // (`random()` is no field: the receiver's kinds judge it, as a method)
    if (c.step.called === true) return;
    const { property } = c.step;
    const below = this.#below.has(c.into);
    const stored = this.#stores.has(c.into);
    const receiver = this.receiverOf(c);
    if (receiver.kind === "none") return;
    if (receiver.kind === "speakers") this.#paths.push({ site: c.site, named: false });
    if (receiver.kind === "speakers" && (receiver.speakers.names.length === 1 || !below)) {
      this.#accesses.set(c.into, { access: c, speakers: receiver.speakers });
      if (stored && SPEAKER_FIELD_DOMAINS.has(property))
        for (const name of receiver.speakers.names) note(this.#given, name, property);
    } else if (below || stored) written.add(property);
  }

  #bind(c: Constraint): void {
    if (c.kind === "speakerRead" || c.kind === "speakerStore") {
      this.#bindNamed(c);
      return;
    }
    const at = c.kind === "project" || c.kind === "store" ? this.#accesses.get(c.into) : undefined;
    const property = at === undefined ? "" : propertyOf(at.access);
    if (
      at === undefined ||
      (c.kind !== "store" && this.#keepsCheck(property)) ||
      (this.#isOpen(property) && at.speakers.names.some((name) => this.#declares(name, property)))
    ) {
      this.#constraints.push(c);
      return;
    }
    const { access, speakers } = at;
    if (c.kind === "store") this.#store(c, property, speakers, access.owner, c.value, access.site);
    else if (this.#stores.get(access.into)?.how === "compound" || !this.#stores.has(access.into))
      this.#read(c, property, speakers, access.owner, access.into);
  }

  /** An access through a speaker's name. */
  #bindNamed(c: SpeakerRead | SpeakerStore): void {
    if (c.kind === "speakerRead") this.#paths.push({ site: c.site, named: true });
    const builtIn = SPEAKER_FIELD_DOMAINS.has(c.property);
    if (
      c.speaker === null ||
      (builtIn
        ? c.kind === "speakerRead" && (c.later === true || this.#keepsCheck(c.property))
        : !isOwn(c))
    ) {
      this.#constraints.push(c);
      return;
    }
    const later = c.kind === "speakerRead" && c.later === true;
    if (!later && this.#isOpen(c.property) && this.#declares(c.speaker, c.property)) {
      this.#constraints.push(c.kind === "speakerRead" ? { ...c, declared: true } : c);
      return;
    }
    const speakers = this.scope.speakers.of([c.speaker]);
    if (c.kind === "speakerRead") this.#read(c, c.property, speakers, null, c.occurrence, later);
    else if (c.target !== undefined) this.#store(c, c.property, speakers, null, c.value, c.target);
    else {
      this.#constraints.push(c);
      this.#constraints.push({
        ...origin(c),
        kind: "store",
        value: this.#held(c, c.property, c.value),
        into: this.#field(c.speaker, c.property),
        how: c.role === "start value" ? "initializer" : "assignment",
      });
    }
  }

  #declares(speaker: string, property: string): boolean {
    return this.#declared.get(speaker)?.has(property) === true;
  }

  #isOpen(property: string): boolean {
    return !SPEAKER_FIELD_DOMAINS.has(property) && this.unresolved.written.has(property);
  }

  #read(
    c: Origin,
    property: string,
    speakers: SpeakerSet,
    receiver: PlaceId | null,
    occurrence: PlaceId,
    later = false,
  ): void {
    const read = {
      ...origin(c),
      role: "read",
      kind: "speakerRead",
      speaker: only(speakers),
      property,
      occurrence,
    } as const;
    if (SPEAKER_FIELD_DOMAINS.has(property))
      this.#constraints.push({
        ...read,
        receiver,
        reached: this.#reachBuiltIn(c, speakers, property),
      });
    else {
      const reached = later ? this.#lacking(c, speakers) : this.#reach(c, speakers, property);
      this.#constraints.push({ ...read, receiver, reached });
    }
  }

  /**
   * Whether a read of the built-in field `property` keeps its check: a field whose value it gives, of more than one kind
   * or with parts, is one of `Unresolved.written`.
   */
  #keepsCheck(property: string): boolean {
    const { written } = this.unresolved;
    if (written.size === 0 || !SPEAKER_FIELD_DOMAINS.has(property)) return false;
    // (the engine joins a display name's parts into text, whatever they hold)
    const sources = property === "displayName" ? [property] : [property, ...standIns(property)];
    return sources.some((source) => {
      const takes = SPEAKER_FIELD_TAKES.get(source);
      return written.has(source) && (takes?.length !== 1 || takes[0] === "list");
    });
  }

  /** What a store of `value` leaves in the built-in field `property`: of outside data, the field's own type, if any. */
  #held(c: Origin, property: string, value: PlaceId): PlaceId {
    const type = this.#plain.has(value) ? null : fieldType(property);
    if (type === null) return value;
    this.builtIn.push({ site: c.site, property, value });
    return this.unresolved.checked.has(siteKey(c.site)) ? this.#typed(c, property, type) : value;
  }

  #typed(c: Origin, label: string, type: TypeTerm): PlaceId {
    const place = this.#place(label, null, { kind: "value", node: "speakerProperty" });
    this.#constraints.push({ ...origin(c), kind: "has", place, type });
    return place;
  }

  /** The fields a read of the built-in field `property` of `speakers` takes its value from, once per set and property. */
  #reachBuiltIn(c: Origin, speakers: SpeakerSet, property: string): ReachedFields {
    const key = readKey(speakers, property);
    let reached = this.#readBuiltIn.get(key);
    if (reached !== undefined) return reached;
    const { names } = speakers;
    this.scope.work.charge("indexSteps", names.length);
    const own = names.map((name) => this.#field(name, property));
    // (a store through a speaker the analysis cannot tell may give any of them)
    const others = names.flatMap((name) =>
      this.#standing.get(name)?.has(property)
        ? []
        : standIns(property)
            .filter(
              (source) => this.#given.get(name)?.has(source) || this.unresolved.written.has(source),
            )
            .map((source) => this.#field(name, source)),
    );
    // (the engine joins the name fields into a display name, always text)
    const text = property === "displayName" && others.length > 0;
    const fields = [...own, ...others];
    this.joins ||= fields.length > 1;
    reached = {
      speakers: names,
      lacking: [],
      fields,
      binding: this.unresolved.read.has(key)
        ? null
        : fields.length === 1
          ? own[0]!
          : this.#joined(c, names, property, text ? own : fields, text ? TEXT : null),
      declared: [],
    };
    this.#readBuiltIn.set(key, reached);
    return reached;
  }

  #store(
    c: Origin,
    property: string,
    speakers: SpeakerSet,
    receiver: PlaceId | null,
    value: PlaceId,
    target: SourceSite,
  ): void {
    const reached = this.#reach(c, speakers, property);
    const held = this.#held(c, property, value);
    reached.fields.forEach((into) =>
      this.#constraints.push({
        ...origin(c),
        kind: "store",
        value: held,
        into,
        how: c.role === "compound assignment" ? "compound" : "assignment",
        ...(reached.fields.length > 1 ? { among: true } : {}),
      }),
    );
    this.scope.work.charge("indexSteps", reached.fields.length);
    this.#constraints.push({
      ...origin(c),
      kind: "speakerStore",
      speaker: only(speakers),
      property,
      value,
      target,
      receiver,
      reached,
      ...(held === value ? {} : { checked: true }),
    });
  }

  #lacking(c: Origin, { names }: SpeakerSet): ReachedFields {
    // (a place nothing is stored into: the read has no value, so nothing beside the error is said of it)
    return {
      speakers: names,
      lacking: names,
      fields: [],
      binding: this.#joined(c, names, "", []),
      declared: this.#ownOf(names),
    };
  }

  #ownOf(names: readonly string[]): readonly string[] {
    if (names.length !== 1) return [];
    const own = [...(this.#declared.get(names[0]!)?.keys() ?? [])];
    this.scope.work.charge("indexSteps", own.length);
    return own;
  }

  /** The fields `property` of `speakers`, once per set and property. */
  #reach(c: Origin, speakers: SpeakerSet, property: string): ReachedFields {
    const key = readKey(speakers, property);
    let reached = this.#reached.get(key);
    if (reached !== undefined) return reached;
    const { names } = speakers;
    this.scope.work.charge("indexSteps", names.length);
    const builtIn = SPEAKER_FIELD_DOMAINS.has(property);
    const having = builtIn ? names : names.filter((name) => this.#declares(name, property));
    const fields = having.map((name) => this.#field(name, property));
    reached = {
      speakers: names,
      lacking: having.length === names.length ? [] : names.filter((name) => !having.includes(name)),
      fields,
      binding:
        builtIn || (fields.length > 1 && this.unresolved.read.has(key))
          ? null
          : fields.length === 1
            ? fields[0]!
            : this.#joined(c, having, property, fields),
      declared: having.length === 0 ? this.#ownOf(names) : [],
    };
    this.#reached.set(key, reached);
    return reached;
  }

  #field(speaker: string, name: string): PlaceId {
    const label = stepText(speaker, name);
    let field = this.#fields.get(label);
    if (field === undefined) {
      // (one of several kinds has what its stores leave, each of outside data in the kinds the setter takes, `#held`)
      const type = fieldType(name);
      const written = type?.kind === "union" ? null : type;
      const site = this.#declared.get(speaker)?.get(name)?.site ?? null;
      field = this.#place(label, site, { kind: "speakerProperty", speaker, name, written });
      keepText(this.scope.work, label.length);
      this.#fields.set(label, field);
    }
    return field;
  }

  /** The place a read takes its value from where several fields give it, each one's stored into it, or `also` a type. */
  #joined(
    c: Origin,
    speakers: readonly string[],
    name: string,
    fields: readonly PlaceId[],
    also: TypeTerm | null = null,
  ): PlaceId {
    const label = stepText(joinParts(...speakers), name);
    const into = this.#place(label, null, { kind: "speakerProperties", speakers, name });
    const values = fields.map((binding) => {
      const occurrence = this.#place(label, null, { kind: "value", node: "speakerProperty" });
      this.#constraints.push({ ...origin(c), kind: "read", binding, occurrence, point: null });
      return occurrence;
    });
    if (also !== null) values.push(this.#typed(c, label, also));
    for (const value of values)
      this.#constraints.push({
        ...origin(c),
        kind: "store",
        value,
        into,
        how: "start value",
        among: true,
      });
    return into;
  }

  #place(label: string, site: SourceSite | null, kind: Place["kind"]): PlaceId {
    this.#places.push({ id: this.#places.length, label, site, kind });
    return this.#places.length - 1;
  }
}

/** An access by name to a property other than a built-in field, which its speaker's block declares; none of `player`. */
function isOwn<C extends SpeakerRead | SpeakerStore>(c: C): c is C & { readonly speaker: string } {
  return c.speaker !== null && c.speaker !== PLAYER && !SPEAKER_FIELD_DOMAINS.has(c.property);
}

const TEXT: TypeTerm = { kind: "atom", name: "string" };

function note(fields: Map<string, Set<string>>, speaker: string, name: string): void {
  let names = fields.get(speaker);
  if (names === undefined) fields.set(speaker, (names = Retained.set("FieldBinder.note")));
  names.add(name);
}

/** Whether `type` holds nothing that a place gives. */
function isPlain(type: TypeTerm): boolean {
  return type.kind === "atom" || (type.kind === "list" && type.element.kind === "atom");
}

/** The fields whose value stands in for `property` where a speaker lacks it; a term's default of `gender` is text. */
function standIns(property: string): readonly string[] {
  return fieldSources(property).filter((source) => source !== property && source !== "gender");
}

/**
 * The type of the built-in field `name`, which its setter checks; `null` for a name or title, which takes every kind text
 * shows (V30 §16), and a colour, which takes any value.
 */
function fieldType(name: string): TypeTerm | null {
  const kinds = SPEAKER_FIELD_TAKES.get(name);
  if (kinds === undefined || SPEAKER_TEXT_PROPERTIES.has(name)) return null;
  const members = kinds.map((kind): TypeTerm =>
    kind === "list" ? { kind: "list", element: TEXT } : { kind: "atom", name: kind },
  );
  return members.length === 1 ? members[0]! : { kind: "union", members };
}

function propertyOf({ step }: Access): string {
  return typeof step === "string" ? "" : step.property;
}

function only({ names }: SpeakerSet): string | null {
  return names.length === 1 ? names[0]! : null;
}

function origin({ site, role, region }: Origin): Origin {
  return { site, role, region };
}
