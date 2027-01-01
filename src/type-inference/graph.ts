import type { Expression, Identifier } from "../ast.js";
import type { ScalarValue } from "../static-types.js";
import type { ValueKind } from "../values/value-kinds.js";

export type PlaceId = number;
export type FunctionId = number;
export type HandlerId = number;

/** A source site: the index of its file in the project and the offsets of its span. */
export interface SourceSite {
  readonly file: number;
  readonly start: number;
  readonly end: number;
}

/** Why a value is one the compiler cannot know (ADR 0021 rule 1.7). */
export type DynamicWhy =
  | "storage"
  | "computed key"
  | "host"
  | "json"
  | "unknown member"
  | "unknown callee"
  | "unknown function result"
  /** A written `list`, `set`, `dict`, or `object` says nothing about its parts. */
  | "unwritten parts";

/** A type as the source writes it or as a built-in fixes it: no inference inside. */
export type TypeTerm =
  /** A kind of the registry: `integer`, `string`, `null`, `speaker`, `timer`, ... */
  | {
      readonly kind: "atom";
      readonly name: ValueKind;
      /** The declared speaker whose name the source reads here. */
      readonly speaker?: string;
    }
  | { readonly kind: "never" }
  | { readonly kind: "dynamic"; readonly why: DynamicWhy }
  | { readonly kind: "list" | "set" | "dict"; readonly element: TypeTerm }
  /** `null` properties: the written type `object`, whose properties are unknown. */
  | {
      readonly kind: "object";
      readonly properties: readonly { readonly name: string; readonly type: TypeTerm }[] | null;
    }
  | { readonly kind: "union"; readonly members: readonly TypeTerm[] }
  /** A scalar that only takes these values, as an `askChoice` result. */
  | {
      readonly kind: "restricted";
      readonly name: ValueKind;
      readonly values: readonly ScalarValue[];
    }
  /** The type of another place: a literal's own cell or property. */
  | { readonly kind: "ref"; readonly place: PlaceId };

export type PlaceKind =
  | {
      readonly kind: "binding";
      readonly declared: "let" | "global" | "parameter" | "loop" | "host";
      readonly name: string;
      readonly written: TypeTerm | null;
      /** A `let` or `global` declared as a constant (V30 §12). */
      readonly constant?: true;
    }
  /** The value of one expression occurrence, by the node's kind. */
  | { readonly kind: "value"; readonly node: string }
  /** An element, entry, or property that an occurrence reaches in place (held, not copied), written or read there. */
  | { readonly kind: "target"; readonly node: string }
  /** A literal's own element cell, or a dict literal's own value cell. */
  | { readonly kind: "cell"; readonly owner: PlaceId; readonly step: "element" | "entry" }
  /** A literal's own property. */
  | { readonly kind: "property"; readonly owner: PlaceId; readonly name: string }
  /**
   * A declared speaker's field, one place per speaker and name, which a store through the speaker's name writes;
   * `written` is the field's domain where it is a type (`SPEAKER_FIELD_DOMAINS`), as a written type is a variable's.
   */
  | {
      readonly kind: "speakerProperty";
      readonly speaker: string;
      readonly name: string;
      readonly written: TypeTerm | null;
    }
  /** What a read of `name` through a receiver that may be any of `speakers` gives: their fields' values. */
  | {
      readonly kind: "speakerProperties";
      readonly speakers: readonly string[];
      readonly name: string;
    }
  /** The bound a call must meet: the written type or the default's type; the body's own view is derived. */
  | {
      readonly kind: "parameter";
      readonly fn: FunctionId;
      readonly index: number;
      readonly name: string;
      readonly written: TypeTerm | null;
    }
  | { readonly kind: "result"; readonly fn: FunctionId; readonly written: TypeTerm | null }
  | { readonly kind: "storageKey"; readonly key: string }
  /** One load's own view of its key; `null` for a computed key. */
  | { readonly kind: "loadView"; readonly key: string | null };

export interface Place {
  readonly id: PlaceId;
  readonly site: SourceSite | null;
  /** How a dump names the place: `x`, `f.p0`, `vera.mood`, `key "level"`, `@12`. */
  readonly label: string;
  readonly kind: PlaceKind;
}

export interface FunctionSignature {
  readonly id: FunctionId;
  readonly name: string;
  readonly site: SourceSite;
  readonly global: boolean;
  readonly parameters: readonly PlaceId[];
  readonly result: PlaceId;
}

/** The code a constraint stands in. */
export type RegionRef =
  | { readonly kind: "start" }
  | { readonly kind: "file"; readonly file: number }
  | { readonly kind: "function"; readonly fn: FunctionId }
  | { readonly kind: "handler"; readonly handler: HandlerId };

/** A timer, media, or button block, which runs later with the names visible where it was created. */
export interface HandlerRegion {
  readonly id: HandlerId;
  readonly site: SourceSite;
  readonly created: RegionRef;
  /** The name a media block binds to its own handle, or `null`. */
  readonly selfHandle: string | null;
}

/** What the author sees at a constraint's site, for blame. */
export type Role =
  | "initializer"
  | "assignment"
  | "compound assignment"
  | "element"
  | "elements"
  | "entry"
  | "property"
  | "argument"
  | "named argument"
  | "parameter default"
  | "return"
  | "saved value"
  | "default"
  | "receiver"
  | "operand"
  | "condition"
  | "key"
  | "read"
  | "loop variable"
  | "start value"
  | "call"
  | "load";

export interface Origin {
  readonly site: SourceSite;
  readonly role: Role;
  readonly region: RegionRef;
}

export interface PointRef {
  readonly site: SourceSite;
}

/**
 * What a projection reaches: the elements of a list or set, the values of a dict (`entry`), the element or value that
 * `owner[index]` names as the owner's kind says (`index`), the value a loop over the owner gives (`iteration`: an
 * element, a dict key, or a range number), or a property. A property of a set, a dict, text, a handle, or a date and
 * time value is a member the owner's kind computes, which the member contracts say; only an object's property and a
 * list's element are held in place.
 */
export type ProjectionStep =
  "element" | "entry" | "index" | "iteration" | { readonly property: string };

export type ContractFamily =
  /** A method of the receiver's kind. */
  | "method"
  | "operator"
  | "unary"
  | "comparison"
  | "logic"
  | "typeTest"
  | "interpolation"
  | "unit"
  | "angle"
  | "range"
  | "conversion"
  | "random"
  | "numeric"
  | "clock"
  | "listFunction"
  | "speakerField"
  | "interaction"
  | "say"
  | "showButton"
  | "popup"
  | "timer"
  | "media"
  | "camera"
  | "tagQuery"
  | "capture"
  | "builtin";

export interface ContractRef {
  readonly family: ContractFamily;
  readonly name: string;
}

/**
 * What the source says about an ask beyond its operands' types, collected without reading any type: a choice ask's
 * labels before `:`, which its options return, and the places of a written list's, set's or choice object's buttons;
 * an `askForm`'s fields or dict entries written in place (`FormFieldEvidence`, else `null`) and whether it may be
 * cancelled, or a dict of toggles; whether an `askImage` may be skipped: its `allowSkip:` given and not `false` (V30 §20).
 */
export type SyntaxEvidence =
  | {
      readonly kind: "choice";
      readonly options: readonly ChoiceOptionEvidence[];
      /** It has a `message:`. */
      readonly asked?: true;
    }
  | {
      readonly kind: "form";
      readonly fields: readonly FormFieldEvidence[] | null;
      /** The entries of a dict written in place at `fields:`, each key written as text; else `null`. */
      readonly entries: readonly FormFieldEvidence[] | null;
      /** Whether it may answer `null`: `cancel:` written, or `onTimeout:` written other than as the text `"submit"`. */
      readonly cancellable: boolean;
    }
  | { readonly kind: "toggleDict"; readonly cancellable: boolean }
  | { readonly kind: "image"; readonly skippable: boolean };

/** An `askForm` field written in place, as its source shows it (V30 §20). */
export interface FormFieldSyntax {
  readonly name: string;
  /** Its descriptor's `type:` written as text; `null` where it has none, or one not written as text (`typed`). */
  readonly type: string | null;
  /** Whether its descriptor has `type:`. */
  readonly typed: boolean;
  /** Whether it has `options:` or is a list. */
  readonly options: boolean;
  /** Whether it is a list, its options with no start. */
  readonly list: boolean;
  /** Whether it may answer `null`: its descriptor's `optional:` written, and not as `false`. */
  readonly optional: boolean;
}

/** An `askForm` field written in place, with the place of its value: its start, its descriptor or its options. */
export interface FormFieldEvidence extends FormFieldSyntax {
  readonly value: PlaceId;
}

/** One written element of a choice: the place of its expression, and a written choice object's `value` and `text`. */
export interface ChoiceElementEvidence {
  readonly place: PlaceId;
  readonly object: ChoiceObjectEvidence | null;
}

/** A written choice object, by the places of the expressions it writes. */
export interface ChoiceObjectEvidence {
  readonly value: PlaceId | null;
  readonly text: PlaceId | null;
}

/** A choice ask's option: the kind of its written label, and what its expression is. */
export interface ChoiceOptionEvidence {
  /**
   * The kind of the label written before `:`, which the button returns: a name is text, a literal keeps its kind. That
   * of a dict written in place is its keys', text (V30 §20).
   */
  readonly label: "string" | "integer" | "number" | "boolean" | null;
  readonly content:
    | {
        readonly kind: "list" | "set" | "dict";
        readonly elements: readonly ChoiceElementEvidence[];
      }
    | { readonly kind: "object"; readonly object: ChoiceObjectEvidence }
    | { readonly kind: "other" };
}

/** The shape of a condition the graph records as a `test`: a type test, or a test against `null`. */
export type TestShape =
  | { readonly kind: "type"; readonly type: TypeTerm; readonly negated: boolean }
  | { readonly kind: "null"; readonly negated: boolean };

export type StoreKind =
  | "initializer"
  | "assignment"
  | "compound"
  | "element"
  | "elements"
  | "entry"
  | "property"
  | "parameter default"
  | "loop variable"
  | "start value";

export type NamedPlace = { readonly name: string; readonly value: PlaceId };

/**
 * The access to a speaker's field that starts a path there (V30 §5): `named` where the source writes the speaker's
 * name, which nothing changes; else a value gives the speaker, and the path to it ends there.
 */
export interface SpeakerPath {
  readonly site: SourceSite;
  readonly named: boolean;
}

/**
 * The fields that an access through speakers the analysis names reaches (`speaker-fields/bind.ts`), one object for the
 * accesses of the same speakers to the same property; for a built-in field one for the reads and one for the stores.
 */
export interface ReachedFields {
  /** The speakers it may be. */
  readonly speakers: readonly string[];
  /** Those of them whose blocks do not declare the field. */
  readonly lacking: readonly string[];
  /** The field of each other one; for a read of a built-in field, also the fields it falls back to, as `title`'s. */
  readonly fields: readonly PlaceId[];
  /** The place a read takes its value from; `null` where no one place gives it. */
  readonly binding: PlaceId | null;
  /** The own fields the block of the one speaker it may be declares, where that is not among them. */
  readonly declared: readonly string[];
}

export type Constraint = Origin &
  /** Known evidence about a place: a literal, a fixed built-in result, a written type's own contribution. */
  (
    | { readonly kind: "has"; readonly place: PlaceId; readonly type: TypeTerm }
    /**
     * The value flows into the place as a copy taken where the value stands (ADR 0014). A `call`'s arguments, a
     * `return`'s value and a `fallback`'s operands are copy boundaries too; a `read` and a `project` are not.
     */
    | {
        readonly kind: "store";
        readonly value: PlaceId;
        readonly into: PlaceId;
        readonly how: StoreKind;
        /** One of several places the statement may write, whose value may stay as it was. */
        readonly among?: true;
      }
    /** `into` is the owner's element, entry, or property, reached in place: written there, or read as the place itself. */
    | {
        readonly kind: "project";
        readonly owner: PlaceId;
        readonly step: ProjectionStep;
        readonly into: PlaceId;
        /** It stands in a speaker's block, whose fields are there only once their lines have run (V30 §37). */
        readonly declaring?: true;
      }
    /** A variable read at a point: the occurrence takes the variable's type as narrowed there. */
    | {
        readonly kind: "read";
        readonly binding: PlaceId;
        readonly occurrence: PlaceId;
        /** `null`: what any store leaves in the variable, wherever it stands. */
        readonly point: PointRef | null;
        /** The message whose start, before its operands run, reads the variable: a `speaker` that no `as` names. */
        readonly message?: SourceSite;
      }
    /** A root replacement of a variable's value. */
    | {
        readonly kind: "assign";
        readonly binding: PlaceId;
        readonly value: PlaceId;
        readonly point: PointRef;
      }
    /** A change in place: an element, entry, or property store, or a method that changes its receiver. */
    | { readonly kind: "mutate"; readonly binding: PlaceId; readonly point: PointRef }
    | {
        readonly kind: "test";
        readonly subject: PlaceId;
        readonly shape: TestShape;
        readonly point: PointRef;
      }
    | {
        readonly kind: "operation";
        readonly contract: ContractRef;
        readonly receiver: PlaceId | null;
        readonly arguments: readonly PlaceId[];
        readonly named: readonly NamedPlace[];
        readonly result: PlaceId;
        readonly evidence?: SyntaxEvidence;
      }
    /** A list or dict `get` with a default: the result joins the element with the fallback. */
    | {
        readonly kind: "get";
        readonly receiver: PlaceId;
        readonly key: PlaceId | null;
        readonly fallback: PlaceId;
        readonly result: PlaceId;
      }
    /** `left otherwise right`; both operands are copied where they stand, the right one only when it runs. */
    | {
        readonly kind: "fallback";
        readonly left: PlaceId;
        readonly right: PlaceId;
        readonly result: PlaceId;
      }
    | {
        readonly kind: "call";
        readonly fn: FunctionId;
        readonly arguments: readonly PlaceId[];
        readonly named: readonly NamedPlace[];
        readonly result: PlaceId;
      }
    | { readonly kind: "return"; readonly fn: FunctionId; readonly value: PlaceId | null }
    /** The end of a body, which completes without a value where it is reachable. */
    | { readonly kind: "exit"; readonly fn: FunctionId }
    /**
     * A load: `receiver` is the written type of the variable it starts or is assigned to, which declares the key's type
     * for every load (ADR 0021 §6.1); without one the view takes its default's type.
     */
    | {
        readonly kind: "load";
        readonly key: string | null;
        readonly view: PlaceId;
        readonly receiver: TypeTerm | null;
        readonly fallback: PlaceId | null;
        readonly result: PlaceId;
      }
    | { readonly kind: "save"; readonly key: string | null; readonly value: PlaceId }
    /** `speaker` null: a speaker the compiler cannot tell apart. */
    | {
        readonly kind: "speakerStore";
        readonly speaker: string | null;
        readonly property: string;
        readonly value: PlaceId;
        /** The property access an assignment stores into; absent for a start value and the player profile's copy. */
        readonly target?: SourceSite;
        /** With `reached`, the place that holds the speaker; `null` where the source writes its name. */
        readonly receiver?: PlaceId | null;
        readonly reached?: ReachedFields;
        /** The setter checks `value`, and `reached` holds what it lets through (`FieldBinder.#held`). */
        readonly checked?: true;
      }
    | {
        readonly kind: "speakerRead";
        readonly speaker: string | null;
        readonly property: string;
        readonly occurrence: PlaceId;
        /** A read in the speaker's own block of a property the block declares later or nowhere (V30 §37). */
        readonly later?: true;
        /** The speaker's block declares the property, whose value the analysis does not follow. */
        readonly declared?: true;
        /** With `reached`, the place that holds the speaker; `null` where the source writes its name. */
        readonly receiver?: PlaceId | null;
        readonly reached?: ReachedFields;
      }
    /** A read of an unwritten `let` or `global`. */
    | {
        readonly kind: "knownValue";
        readonly occurrence: PlaceId;
        readonly initializer: SourceSite;
      }
  );

export interface ConstraintGraph {
  readonly files: readonly string[];
  readonly places: readonly Place[];
  readonly functions: readonly FunctionSignature[];
  readonly handlers: readonly HandlerRegion[];
  readonly constraints: readonly Constraint[];
  /** Each read of a switch, with the start its declaration writes (ADR 0021 rule 1.11). */
  readonly switchReads: ReadonlyMap<Identifier, Expression>;
  /** Whether the source reads a speaker, by its name or `speaker`, other than to name a property's receiver. */
  readonly speakerValues: boolean;
  /** The paths that start at a speaker's field, once those are bound. */
  readonly speakerPaths?: readonly SpeakerPath[];
}
