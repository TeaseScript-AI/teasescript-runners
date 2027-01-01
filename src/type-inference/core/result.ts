import type { StoredCalendarDuration } from "../../duration.js";
import type { ChoiceAsk } from "../../ask-options.js";
import type { Expression, FunctionDeclaration, FunctionParameter, Statement } from "../../ast.js";
import type { HandleKind } from "../../handle-members.js";
import type { ConversionName } from "../../language-facts.js";
import type { TypePlan } from "../../plan/model.js";
import type { StartValueOwner, StartValueUse } from "../../start-value-rules.js";
import type { ValueKind } from "../../values/value-kinds.js";
import type { PlaceId, SourceSite, TypeTerm } from "../graph.js";
import type { LiteralCellSubject } from "./messages/literal-cells.js";
import {
  firstContext,
  ownContext,
  type ContextWord,
  type Item,
  type ItemTag,
  type Writer,
} from "./items.js";
import { propertyName, propertyStep } from "./program.js";

/**
 * The transfer a whole store at a function's boundary is (V30 §§11, 17), recorded where its binding is made: the
 * receiving function, the parameter or result it stores into, and the value as written; read by its kind (#4016).
 */
export type Transfer =
  | {
      readonly kind: "positional" | "named" | "default";
      readonly fn: FunctionDeclaration;
      readonly place: PlaceId;
      readonly parameter: FunctionParameter;
      readonly value: Expression;
    }
  | {
      readonly kind: "returned";
      readonly fn: FunctionDeclaration;
      readonly place: PlaceId;
      readonly value: Expression;
    }
  | { readonly kind: "bare" | "end"; readonly fn: FunctionDeclaration; readonly place: PlaceId };

const TRANSFER = Symbol("transfer");

/** A site with its transfer's record. */
interface TransferSite extends SourceSite {
  readonly [TRANSFER]: Transfer;
}

/** A copy of `site` that carries `transfer` (the definitions' `transferSite`), which the published diagnostics keep. */
export function withTransfer(site: SourceSite, transfer: Transfer): SourceSite {
  const made: TransferSite = {
    file: site.file,
    start: site.start,
    end: site.end,
    [TRANSFER]: transfer,
  };
  return made;
}

/** The transfer a definition's site was made for, else `undefined`. */
export function transferOf(site: SourceSite): Transfer | undefined {
  // EVIDENCE: invariant: only `withTransfer` puts `TRANSFER` on a site, and always a `Transfer`.
  return TRANSFER in site ? (site as TransferSite)[TRANSFER] : undefined;
}

// The core's record of its result (`coreRecord`) is JSON-safe data and holds no sentence.

/** An error, a warning with a runtime check, or a warning the runtime owes nothing for (`StaticDiagnostic`). */
export type DiagnosticClass = "compile-error" | "warning-runtime-check" | "warning";

/**
 * The consumer a diagnostic belongs to: a store into a typed place (and a fallback, C10), a member or element
 * selection, a count or index, an operand (C3, C4, C11, C12).
 */
export type DiagnosticKind = "written-target" | "member-read" | "integer-use" | "operator";

export type ObligationKind =
  "copy-type" | "null-check" | "operand" | "integer-check" | "empty-check";

/**
 * The worst diagnostic's class, or `valid` without one: an error, then a warning with a runtime check, then a warning
 * without one.
 */
export type CoreOutcome = "valid" | "compile-error" | "warning-runtime-check" | "warning";

/**
 * A kind an obligation requires: a value kind; `unknown`, any value the runtime can represent (a boundary check with no
 * other contract, C9); or `non-null`, a member's receiver (C5).
 */
export type RequiredKind = ValueKind | "unknown" | "non-null";

export interface Obligation {
  readonly kind: ObligationKind;
  /** What the check reads: a key path (`targetName`), or the offending operand's or the operation's text. */
  readonly target: string;
  /** The kinds the target must have: the destination's own, never widened by the offending value (C1, C9). */
  readonly against: readonly RequiredKind[];
  /** What the check does, in words. */
  readonly on: string;
  readonly site: SourceSite;
  /** Whether it validates external data where it came in (C9, the reason `external-data`). */
  readonly boundary: boolean;
}

export interface Provenance {
  /**
   * The one writer that explains the offending kind, when it has one (F28): a store that brought the item last, the
   * earliest in the source where several did (`mergeItems`), not where that kind first came from.
   */
  readonly writers: readonly Writer[];
  readonly context: ContextWord;
  /** What the context word's sentence names, where the core knows it at the warning (`messages.ts`, D1). */
  readonly detail: ContextDetail;
}

/**
 * What a context word's sentence names beside the warned expression's own text (D1), each where the warning's own site
 * shows it, else `null`: whether the value comes from outside the script (`unknown`, a word warnings without another
 * one carry too), the function the expression is in (`call`), the label its line is entered at (`label`), the block it
 * is in (`handler`), the place a later store decides and that store (`later`), and the receiver it reads a member of
 * (`member`, `missing`, `unmodelled`).
 */
export interface ContextDetail {
  /**
   * Whether the word is the warned read's own: only then do the details below name what the read itself depends on;
   * else the word came with a value from another line (a copy, a projection, a call) and its sentence speaks of that
   * value's origin.
   */
  readonly direct: boolean;
  /** `unknown`: the value comes from outside the script (host data, a typeless `load` or `fromJson`, F19). */
  readonly outside: boolean;
  readonly callable: string | null;
  readonly label: string | null;
  readonly handler: "button" | "timer" | "media" | null;
  readonly later: {
    readonly place: string;
    readonly kinds: readonly ItemTag[];
    readonly decider: SourceSite;
  } | null;
  readonly receiver: {
    readonly text: string;
    readonly kinds: readonly ItemTag[];
    readonly member: string;
  } | null;
}

/** A count or an index (C2): what uses it. */
export type CountUse =
  | "repeat"
  | "play"
  | "range"
  | "randomInteger"
  | "index"
  | "get"
  | "removeAt"
  | "take"
  | "takeLast"
  | "round";

/**
 * A written source's requirement at one depth of its fallback, as the fallback rule decided it (r4-484): whether `null`
 * fits there, the source's written part, the written type the value lands in there and whether its union exception
 * holds (ADR 0021 rule 7.3), and the depth above.
 */
export interface FallbackRequirement {
  readonly takesNull: boolean;
  readonly part: TypeTerm;
  readonly receiving: TypeTerm | null;
  readonly holds: boolean;
  readonly above: FallbackRequirement | null;
}

/**
 * The rule a diagnostic's consumer applies, with what its sentence names, in the source's own text (D2: the
 * target names stay in the obligation).
 */
export type DiagnosticRule =
  /** C1, C7, A8, A9: a store, an argument or a return into `into`, of a written or a decided type. */
  | {
      readonly rule: "store";
      readonly into: string;
      readonly type: readonly ItemTag[];
      readonly written: boolean;
      /** A copy decided the type without its strictness (V30 §12): the sentence names what it copies, as for `written`. */
      readonly copied?: true;
      /** The store that decided the type (A2), where none is written. */
      readonly decider: SourceSite | null;
      /** A2's deferred field (ADR 0021 rule 1.1): the copy or store that brought the value of another kind. */
      readonly brought: SourceSite | null;
      /** The route's refusal of the store's check, where the analysis judges the check unable to stand in (#1749). */
      readonly refused?: string;
      /** A copy of a written union whose member the compiler cannot see: the union's kinds, which a fix declares (V30 §12). */
      readonly union?: readonly ItemTag[];
      /** A copy typed as its value: its written type's kinds at its own level, which a fix declares (V30 §12). */
      readonly open?: readonly ItemTag[];
      /** The variable, parameter or function result the place is or lies in, which a fix declares (rule 1.1). */
      readonly root: StoreRoot | null;
      /** The steps from the root to the place: a property, or the collection an element or a dict value is in. */
      readonly steps: readonly StoreStep[];
      /** A store into a handle's own property, worded as the handle's own check words it (V30 §22, §27, §37). */
      readonly handleStore?: HandleStoreSubject;
    }
  /**
   * C10: a fallback (`otherwise`) or a default against the kinds of the value it stands in for, and the variable or
   * parameter that value lands in directly, whose written union may hold both (ADR 0021 rule 7.3).
   */
  | {
      readonly rule: "fallback";
      readonly fallback: boolean;
      readonly type: readonly ItemTag[];
      readonly root: StoreRoot | null;
      /** A written source's requirement at this depth (r4-484); none for an inferred value. */
      readonly requirement?: FallbackRequirement;
      /** The read forms the source's resolution took, operand first (`READ_FORMS`, `fallbackSource`). */
      readonly forms: readonly string[];
    }
  /** `widened`: the store that makes the read place a `number` (ADR 0021 rule 1.2); `widenedFile`, its other file. */
  | {
      readonly rule: "count";
      readonly use: CountUse;
      readonly widened?: SourceSite;
      readonly widenedFile?: string;
    }
  /**
   * C3: a condition (`operator` null), or an operand of `and`, `or`, `not`; `holds`, every kind of a value that may be
   * null, the null and an unknown among them.
   */
  | {
      readonly rule: "boolean";
      readonly operator: string | null;
      readonly holds?: readonly ItemTag[];
    }
  /**
   * C4: an operand of an operator, with the kinds it takes there, or the operation where no operand alone offends; the
   * operation's operands, which a fix rewrites (a date and time through a conversion), and where the operation offends as
   * a whole the kinds of its operands there (`pair`, one per operand).
   */
  | {
      readonly rule: "operator";
      readonly operator: string;
      readonly operand: boolean;
      readonly domain: readonly ItemTag[];
      readonly operands: readonly SourceSite[];
      readonly pair: readonly ItemTag[];
      /** An error's list operand of `+`: its elements' type's kinds, which a fix's list must hold. */
      readonly elements?: readonly ItemTag[];
      /** An error's other operand's kinds, where the two could stand in the other order: none in a compound assignment. */
      readonly beside?: readonly ItemTag[];
      /**
       * An error that one operand's own kinds prove, which no row takes on its side (#4455): whether the operation is a
       * compound assignment's, whose error stands at its value (TSV041).
       */
      readonly proved?: { readonly assignment: boolean };
    }
  /**
   * C11: a value `${...}` shows, or an element of a list it shows; an object's first property, a fix shows instead;
   * `elements`, a set's elements' and a dict's values' kinds, which a fix may join only where `${...}` shows each
   * (V30 §16, #1268); `list`, a list's error: empty, of only kinds `${...}` cannot show, or of those beside kinds it
   * shows or an unknown no written type names, which the candidate route refuses (#5107).
   */
  | {
      readonly rule: "shown";
      readonly element: boolean;
      readonly property: string | null;
      readonly elements: readonly ItemTag[];
      readonly list?: "empty" | "unshown" | "partly";
    }
  /** C12: a dict key. */
  | { readonly rule: "key" }
  /**
   * A store through a speaker's name into its built-in `field` (V30 §37, `SPEAKER_FIELD_DOMAINS`): a name or title
   * shows its value as text (`takes` "text"; `list`, an error's first kind is a list; `known`, the error is of known
   * values that it cannot show, not a value it may not show), a name list takes a list of text (`takes` "text list";
   * `list`, the error is of its elements' kinds), another field takes `takes`;
   * `refused`, the reason the slice refuses the store with, where it does (`refusedStore`).
   */
  | {
      readonly rule: "speakerField";
      readonly field: string;
      readonly takes: "text" | "text list" | readonly ItemTag[];
      readonly list: boolean;
      readonly known: boolean;
      readonly refused: string | null;
    }
  /**
   * C13: an argument of a built-in method, `parameter` of `callee`, with the kinds it takes there (its contract's, on
   * every kind its receiver may be) and what its contract calls them (`takes`), which a fix converts to.
   */
  | {
      readonly rule: "argument";
      readonly callee: string;
      readonly parameter: string;
      readonly domain: readonly ItemTag[];
      readonly takes:
        "text" | "regex" | "textOrRegex" | "integer" | "boolean" | "list" | "collection";
      /** As `count`'s. */
      readonly widened?: SourceSite;
      readonly widenedFile?: string;
    }
  /**
   * C13: the elements of `receiver` that `callee` reads, `join` each one `${...}` shows, `sort` of one
   * ordered type (`orderedFamily`); `families`, the ordered types they may hold where they mix them. `field`: the
   * property that a `sort` by a field reads of each element instead (V30 §16).
   */
  | {
      readonly rule: "elements";
      readonly callee: "join" | "sort";
      readonly receiver: string;
      readonly families: readonly ItemTag[];
      readonly field?: SortedField;
    }
  /**
   * C13: a value `toJson` cannot write (`VALUE_KINDS`' `json`), its argument's own or one it holds below it
   * (`nested`), in a value of one kind (`holder`), which the runtime's sentence names.
   */
  | { readonly rule: "json"; readonly holder: ItemTag | null; readonly nested: boolean }
  /**
   * TSV029 (V30 §19): what a button returns, a choice value (`value`), an option of a choice ask (`option`), its only
   * option (`only`, V30 §20), an element of a list or set option (`element`), an entry of a dict option (`entry`) or a
   * dict behind a value and its `:` (`labelled`).
   */
  | {
      readonly rule: "choice";
      readonly part: "value" | "option" | "only" | "element" | "entry" | "labelled";
      /** The ask of an only option. */
      readonly ask?: ChoiceAsk;
      /** The ask of an only option has a `message:`. */
      readonly asked?: true;
      /** The kinds of an only option's elements, where it may be a list of them. */
      readonly elements?: readonly ItemTag[];
      /**
       * A choice object the options hold: the property its button returns (`value`, else `text`), and whether the object
       * is an element of the option (`within`); the sentence names that property, never its holder.
       */
      readonly member?: "value" | "text";
      readonly within?: boolean;
      /** The part is missing, from the object or from a read before it: the route refuses the button (#8484). */
      readonly missing?: true;
    }
  /**
   * C13: the iterable of a `for`, with a key and a value variable (`entries`) or one; `nullFrom`, the value that made it
   * null, where it is; `leavesOutUnknown` where the value may also be of an unknown type, which a warning of a known one
   * does not say (#8079).
   */
  | {
      readonly rule: "iterable";
      readonly entries: boolean;
      readonly nullFrom?: SourceSite;
      readonly leavesOutUnknown?: true;
    }
  /** C5a–c, F19a, ADR 1.5: a member of `receiver` (`.n`, `.add()`, `[...]`) at a read, a call or a store. */
  | {
      readonly rule: "member";
      readonly receiver: string;
      readonly member: string;
      readonly use: "read" | "call" | "store";
      /** Whether the read is a step on a tested path: a receiver without the member stops only by its type. */
      readonly tested?: true;
      /** The speakers `receiver` may be whose blocks do not declare the property, where it may be only speakers. */
      readonly lacking?: readonly string[];
      /** A list's `join` read: its elements' type's kinds, which decide whether a fix's call is valid. */
      readonly elements?: readonly ItemTag[];
      /** The one kind of handle a receiver holds that has no such method or property: its code and its sentence. */
      readonly handle?: HandleKind;
      /** The kinds of handle that have the property `handle` lacks and that a type test of `receiver` may still find. */
      readonly tests?: readonly HandleKind[];
      /** Where they are one kind with the method that does not take the call's arguments: its contract's sentence. */
      readonly arguments?: string;
      /** A null receiver's error: the value a store made it null with, where one did. */
      readonly nullFrom?: SourceSite;
    }
  /**
   * C5c, ADR 1.4: a property no source of `receiver` has: a read's at the read; a store's at the object that lacks it,
   * `store` the store through the member.
   */
  | {
      readonly rule: "absent";
      readonly receiver: string;
      readonly property: string;
      readonly store: SourceSite | null;
      /** The properties the receiver's objects have, which a read's sentence names (ADR 1.8). */
      readonly properties: readonly string[];
      /** The speakers `receiver` may be, where none of their blocks declares the property (V30 §37). */
      readonly speakers?: readonly string[];
    }
  /** C6: an element selection (`.first`, `.removeLast()`, `${...}`) of `collection`. */
  | { readonly rule: "selection"; readonly collection: string; readonly member: string }
  /**
   * An operand that the run checks itself, of the kinds it takes there: of the route's table (`runCheckedPosition`), or
   * with `warned`, one outside it whose possible `null` only warns.
   */
  | {
      readonly rule: "run-checked";
      readonly domain: readonly ItemTag[];
      readonly warned?: NullWarned;
    }
  /**
   * ADR 0021 1.3, A8: a literal's elements, at `path` below them (key steps), of one type: the earliest element's; or a
   * run of joins' (`operator`, `+`, `+=` or `union()`), the earliest operand's elements (#1272).
   */
  | {
      readonly rule: "mixed";
      readonly collection: "list" | "set" | "dict";
      /** The enum whose entries' data the list is, where no script wrote one (V30 §15). */
      readonly ofEnum?: string;
      /** The values stand in the data of an enum, where no type can be written. */
      readonly inEnum?: true;
      readonly path: readonly string[];
      /** The earliest element's own kinds there (a whole number as such). */
      readonly type: readonly ItemTag[];
      /**
       * The variable whose start value the literal is, which a fix declares; `null` for any other literal. For a join,
       * the variable or parameter whose start value or default the joined collection is.
       */
      readonly root: StoreRoot | null;
      readonly operator?: "+" | "+=" | "union()";
      /** A join tree's result's collection, which a declaration of it writes; `null` where it is not one known. */
      readonly joined?: "list" | "set" | null;
      /**
       * A join's elements at each collection level from its elements down to `path`, every kind its operands bring there
       * (`null` and numbers kept): the type a fix writes; `null` below a property.
       */
      readonly levels?: readonly (readonly ItemTag[])[] | null;
      /**
       * Whether each collection layer strictly between the elements (or `path`'s last property) and the leaf may hold
       * `null`, the earliest element's (`type`) and the other's (`kinds`), outermost first: the sentence's written
       * types (#1765); absent where none may.
       */
      readonly optional?: { readonly type: readonly boolean[]; readonly kinds: readonly boolean[] };
      /**
       * #1762, #1825: each side's `path` as its sentence writes it, a dict's layer its `entry` step and a set's its
       * `member` step, a sentence's word that no path, check or key holds: the earliest element's (`type`) and the
       * other's (`kinds`); absent where both are `path`.
       */
      readonly shown?: MixedSteps;
      /** The options of an `askForm` field written in place (V30 §20): the field itself, or its descriptor's `options:`. */
      readonly options?: "field" | "descriptor";
    }
  /**
   * V30 §19: a choice ask (`ask`) whose buttons return values of more than one type (the diagnostic's kinds), stored in
   * `into`, whose type would be inferred (#1352): its root, which a fix declares, the steps below it, the types `into`
   * takes (the union to declare), and whether a collection root holds null too.
   */
  | {
      readonly rule: "mixed-choice";
      readonly ask: ChoiceAsk;
      readonly into: string;
      readonly root: StoreRoot | null;
      readonly steps: readonly StoreStep[];
      readonly type: readonly ItemTag[];
      readonly optional?: true;
      /** In a warning: the other buttons' types, where a dict that may be empty gives the text, by its key. */
      readonly besideKey?: readonly ItemTag[];
    };

/**
 * What the place a diagnosed value lands in takes, read from the constraint that consumes it
 * (`CoreProgram.consumersOf`): its kinds (`null`, any value: a place nothing restricts, or one nothing reads; none, where
 * no kind is proved), and how a value binds there (`whole`, as an operand of an operator, or as a member's receiver). A
 * value nothing consumes (a bare `say`) takes the shown kinds; a value an operator or a member consumes, only kinds whose
 * result the operator's or member's own site takes in turn. Every fact is stated, `unproved` where no fact proves it,
 * which gives words.
 */
export interface SiteExpectation {
  readonly takes: readonly ItemTag[] | null;
  readonly binds: "whole" | "operand" | "receiver";
  /** A collection's elements' kinds there (`null`, any). */
  readonly elements: readonly ItemTag[] | null | "unproved";
  /**
   * Whether the value divides, as a divisor or through an operation, a member or a literal that gives one, where a zero
   * stops the run.
   */
  readonly divides: boolean | "unproved";
}

/**
 * Whether every value a diagnosed expression reads is there when the script runs (#1296): an
 * element read by its index or a dict's value by its key may be absent, which no fact proves.
 */
export type Presence = true | "unproved";

/**
 * A store's root (`DiagnosticRule` `store`): how it is declared, its name, and its declaration, which a fix rewrites. A
 * speaker's field has its speaker as root, and the field as its first step.
 */
export interface StoreRoot {
  readonly kind: "let" | "global" | "parameter" | "result" | "speaker";
  readonly name: string;
  /** The declaration as written: a variable's `let` or `global` statement, a parameter with its type and default. */
  readonly site: SourceSite | null;
}

/** An operand whose possible `null` only warns: an end of a range, which takes a number, or a `load`'s key, text. */
export type NullWarned = "range" | "key";

/** A variable or parameter with its own written type (#2289): its name, its declaration as written, its type. */
export interface DeclaredBinding {
  readonly name: string;
  readonly site: SourceSite;
  readonly type: readonly ItemTag[];
}

/** #1762: each side's steps of a mixed rule as its sentence writes them (`shown`). */
export interface MixedSteps {
  readonly type: readonly string[];
  readonly kinds: readonly string[];
}

/** A step below a store's root: a property by its name, or the collection whose element or dict value comes next. */
export type StoreStep =
  { readonly property: string } | { readonly collection: "list" | "set" | "dict" };

/**
 * A written type that V30 §13 does not allow: a union that holds a whole list, set or dict beside a type that is neither
 * `null`, a scalar type nor a whole collection (`written.ts`). It is the written type's own error, so no consumer owns
 * it.
 */
export interface WrittenTypeError {
  readonly class: "compile-error";
  readonly kind: "written-type";
  readonly code: CoreCode;
  /** The whole written type. */
  readonly site: SourceSite;
  /** The offending union, the first in source order. */
  readonly union: SourceSite;
  /** The type V30 suggests in the union's place (`(integer | string)[]` for `integer | string[]`), or `null`. */
  readonly suggestion: string | null;
}

/**
 * A check that owes the runtime nothing (#1072): a known value outside the domain its use
 * takes, which the runtime would reject as it does, or a fact no run can change. An error, or a warning with no runtime
 * check (`warning`); never an obligation. Its rule names what its sentence says. An error names the code it is a fault
 * of (`at`), which its site may stand inside: a word or a pattern is no expression.
 */
export type StaticDiagnostic = StaticError | StaticWarning;

interface StaticError {
  readonly class: "compile-error";
  readonly kind: "static";
  readonly code: CoreCode;
  readonly site: SourceSite;
  /** `undefined` where the source the analysis read holds no such code: it then counts as code that may run. */
  readonly at: Expression | Statement | undefined;
  readonly rule: StaticErrorRule;
}

interface StaticWarning {
  readonly class: "warning";
  readonly kind: "static";
  readonly code: CoreCode;
  readonly site: SourceSite;
  readonly rule: StaticWarningRule;
}

type StaticWarningRule = Extract<
  StaticRule,
  {
    readonly rule:
      | "literal-cell"
      | "empty-range"
      | "answer-comparison"
      | "unused-fallback"
      | "empty-prefill"
      | "empty-pick"
      | "possible-button"
      | "checked-constant-write";
  }
>;
export type StaticErrorRule = Exclude<StaticRule, StaticWarningRule>;

/** The rule of a `StaticDiagnostic`, with the facts its sentence names. */
export type StaticRule =
  /**
   * V30 §12, ADR 0022 rule 6.4: a start value's random selection, `random()` of a value the analysis proves a list or set
   * or a value it proves a list shown in `${…}` (#5939): the name pass's sentence (`startValueMessage`).
   */
  | { readonly rule: "start-value"; readonly owner: StartValueOwner; readonly use: StartValueUse }
  /**
   * An argument of a built-in, `takePhoto`, `askImage` or an ask each of whose kinds fails at its position
   * (`check-result/operand-errors.ts`, #3971), an operation on known durations the runtime refuses
   * (`known-durations.ts`, #4914), a regex no search can use (`known-regexes.ts`, #8090) or a known value a handle's own
   * property refuses (`handle-values.ts`): the code and sentence of its check.
   */
  | { readonly rule: "operand"; readonly code: CoreCode; readonly message: string }
  /**
   * V30 §8 (#1701): a text method's argument domain (`TextDomain`) broken by known values, the receiver's text where it
   * reads its length: the runtime's sentence.
   */
  | { readonly rule: "text-argument"; readonly message: string }
  /**
   * V30 §16, §40: an element's selection whose receiver's known value is empty, or a key a dict literal certainly lacks
   * (`element-read-checks.ts`): today's checker's sentence.
   */
  | { readonly rule: "element-read"; readonly message: string }
  /** V30 §16 (#2590): a change of a value no variable holds, lost with it: its sentence. */
  | { readonly rule: "changed-copy"; readonly message: string }
  /** V30 §12: a write into a constant's data (`constantWrites`). */
  | { readonly rule: "constant-write"; readonly message: string }
  /** V30 §12: a write through a constant that the run checks, as it may reach a speaker or a handle instead. */
  | { readonly rule: "checked-constant-write"; readonly message: string }
  /** V30 §12 (#5758): a literal's cell whose value may be of another kind than its literal holds there (`literalCellMessage`). */
  | ({ readonly rule: "literal-cell" } & LiteralCellSubject)
  /** A `repeat` count whose known value is no whole number of at least 0 (`loop-rules.ts`). */
  | { readonly rule: "repeat-count"; readonly value: number }
  /** V30 §16: a `removeAt` position whose known value is negative, a position no list has: today's sentence. */
  | { readonly rule: "negative-index"; readonly value: number; readonly list: string | null }
  /**
   * A known length a wait, a timer, a say's pacing or a show button's timeout cannot have, or a wait's or timer's range
   * of units that gives none (`check-result/lengths.ts`): today's checker's code and sentence.
   */
  | { readonly rule: "length"; readonly code: "TSV010" | "TSV011"; readonly message: string }
  /** A known value a play's option cannot have (`check-result/media-values.ts`): today's checker's sentence. */
  | { readonly rule: "media"; readonly message: string }
  /** V30 §41: a script query's `from:` pattern that is no package path or glob (`check-result/query-from.ts`). */
  | { readonly rule: "from-path"; readonly pattern: string; readonly problem: string }
  /**
   * V30 §41: a script query's `from:` pattern that names no file of the project, or only files of declarations: a
   * list's, or the one a `goto tagged` or `call tagged` picks from (`check-result/query-from.ts`).
   */
  | {
      readonly rule: "from-list" | "from-transfer";
      readonly pattern: string;
      readonly reason: "no file" | "declarations only";
    }
  /** V30 §41: a `showImage tagged` no package image can match (`check-result/tag-picks.ts`). */
  | { readonly rule: "empty-pick" }
  /** V30 §20, §40: what is wrong with a button of a dict that may not be there when the choice opens. */
  | { readonly rule: "possible-button"; readonly message: string }
  /** V30 §40: a dict literal's key whose written text an earlier key of the literal also writes. */
  | { readonly rule: "dict-key"; readonly key: string }
  /** A conversion of known text it cannot convert, without a `default:` (V30 §13, #1105, #4749). */
  | { readonly rule: "conversion"; readonly conversion: ConversionName; readonly text: string }
  /**
   * ADR 0026 §5 (#1072): a date or a local date and time moved by a known calendar duration
   * with an exact offset, `+` or `-`, compound or not, beside the operation's own operand check (F16).
   */
  | {
      readonly rule: "calendar-offset";
      readonly target: "date" | "datetime";
      readonly duration: StoredCalendarDuration;
    }
  /**
   * V30 §6: a range written with number literals that holds no number: its bounds as written, an ordinary warning. `use`
   * is what reads it in place: a `for` loop (`loop`), `toList()` (`list`), `randomInteger` (`draw`), or `null` for
   * anything else.
   */
  | {
      readonly rule: "empty-range";
      readonly use: "loop" | "list" | "draw" | null;
      readonly start: string;
      readonly end: string;
      readonly inclusive: boolean;
    }
  /** V30 §19: an answer compared with a value that no button returns (`answerComparisons`), an ordinary warning. */
  | { readonly rule: "answer-comparison"; readonly message: string }
  /**
   * V30 §18 (#1072): the fallbacks of a chain of `otherwise` from its first link whose left side is never `null`, which
   * never run: that side and each fallback as code (`null` where a message cannot show it), and for an element read by
   * index there, the collection's kind and its parts as code, so the warning names `get` with a `default:`.
   */
  | {
      readonly rule: "unused-fallback";
      readonly subject: string | null;
      readonly fallbacks: readonly (string | null)[];
      readonly read: {
        readonly kind: "list" | "dict" | null;
        readonly object: string | null;
        readonly index: string | null;
      } | null;
    }
  /**
   * V30 §20 (owner, 2026-11-29, #4794): a literal `null` or blank text start (`emptyLiteralPrefills`), the `option` of
   * the call or form field `name`, an ordinary warning: the field opens empty, which stops the script where the form
   * `submits` by itself.
   */
  | {
      readonly rule: "empty-prefill";
      readonly name: string;
      readonly option: "prefill" | "value";
      readonly empty: "null" | "blank text";
      readonly submits: boolean;
    }
  /**
   * ADR 0021 rule 6.2, "two loads that declare different types are an error that names both": a load's declared type
   * (`declared`), and the earlier load's (`earlier`, at `at`, of the file `path` where that is another one).
   */
  | ({ readonly rule: "storage-declared"; readonly declared: TypePlan } & StorageEarlier)
  /** ADR 0021 rule 6.2: "without a declared type for the key, `default: null` is an error that names the fix". */
  | { readonly rule: "storage-null-default"; readonly key: string }
  /**
   * ADR 0021 rule 6.3, "the later load in source order … is an error that names the earlier one": the later load's type
   * without `null` (`loaded`), the earlier's, and the properties they differ in, where a property decides; `suggest`:
   * their union, or with `differences` the one written type of them all, accepts every load's type.
   */
  | ({
      readonly rule: "storage-agreement";
      readonly loaded: TypePlan;
      readonly differences: readonly ReaderDifference[];
      readonly suggest: boolean;
    } & StorageEarlier)
  /**
   * V30 §25: "a default whose type is known to hold a speaker, camera view, permanent button, or timer, media, or message
   * handle is a compile error (`TSV043`)": the first such kind the default's type holds (`kind`).
   */
  | { readonly rule: "storage-session-default"; readonly kind: ValueKind }
  /**
   * ADR 0021 rule 6.4: "A saved value of known type fits the type of every load of its key, or the save is an error that
   * names the load it does not fit": the saved value's kinds that do not fit (`saved`, `null` where no plan describes
   * them), the key's type and the load it is (`earlier`, `at`), whether that load declares it (`declared`), and whether
   * the union of the key's and the saved type accepts every load's type (`suggest`).
   */
  | ({
      readonly rule: "storage-save";
      readonly saved: TypePlan | null;
      readonly declared: boolean;
      readonly suggest: boolean;
    } & StorageEarlier)
  /** V30 §25: handles and speaker references "cannot be saved, including when nested inside lists or objects (`TSV043`)". */
  | { readonly rule: "storage-session-save"; readonly kind: ValueKind };

/**
 * The property `name` that a `sort` reads of each element, and what an element is not or has not for it: an `object`,
 * or the `property`, beside `properties`, those a message may suggest; `null` where the property's value is judged.
 */
export interface SortedField {
  readonly name: string;
  readonly lacks: "object" | "property" | null;
  readonly properties: readonly string[];
}

/** What a load of a storage key reads at a property: a type, any (`"any"`), or its default lacks it (`"absent"`). */
export type ReaderPart = TypePlan | "any" | "absent";

/** A property, by its steps from the stored value, that two loads of a key read differently. */
export interface ReaderDifference {
  readonly path: readonly string[];
  readonly earlier: ReaderPart;
  readonly loaded: ReaderPart;
}

/** The earlier load of a storage key a storage rule's error names: its key, type, site, and file where another one. */
export interface StorageEarlier {
  readonly key: string;
  readonly earlier: TypePlan;
  readonly at: SourceSite;
  readonly path: string | null;
}

/** The property a judged store into a handle sets: a handle kind it reaches, its name, and its receiver as written. */
export interface HandleStoreSubject {
  readonly kind: HandleKind;
  readonly name: string;
  readonly receiver: string;
}

/** The registry codes the core's diagnostics carry (D3: a rule's one code, with both severities where it warns). */
export type CoreCode =
  | "TSC008"
  | "TSV004"
  | "TSV007"
  | "TSV010"
  | "TSV011"
  | "TSV012"
  | "TSV020"
  | "TSV029"
  | "TSV034"
  | "TSV035"
  | "TSV036"
  | "TSV037"
  | "TSV038"
  | "TSV039"
  | "TSV040"
  | "TSV041"
  | "TSV042"
  | "TSV043"
  | "TSV044"
  | "TSV045"
  | "TSV046"
  | "TSV050"
  | "TSV055"
  | "TSV059"
  | "TSV062"
  | "TSV064"
  | "TSV067"
  | "TSV075"
  | "TST002"
  | "TST004"
  | "TST005"
  | "TST006";

/**
 * N10's payload of the route rule's error (N3, N10; AD-1, #1073): the rule, the writer whose value
 * brings the offending kind to the use by a route without a check, and the tests that route lacks, in the order the
 * message offers them.
 */
export interface RequiredCheck {
  readonly rule: "N3";
  /**
   * The writer, or `null` where the unchecked route starts at a block's body, which inherits no check (ADR 0021 rule
   * 5.5), with no store of its own before the use: then `block` names the statement registering that body.
   */
  readonly writer: SourceSite | null;
  /** The writer's file's path where it is not the use's file (its line is named in that file), else `null`. */
  readonly writerFile: string | null;
  /** The statement registering the block whose body the route starts in, exactly where `writer` is `null`. */
  readonly block: SourceSite | null;
  /**
   * The declaration (a `let`, a `global` or a parameter) whose written type lets the route's `null` in at the writer
   * (#2888), with its file's path where it is not the use's file; else `null`.
   */
  readonly written: { readonly site: SourceSite; readonly file: string | null } | null;
  readonly missingTests: readonly string[];
  /** The read the tests name, in the source's text (not recorded). */
  readonly subject: string;
  /** The warning the route rule's error stands in for: its kinds that fit and its provenance, which its fix reads. */
  readonly fits: readonly ItemTag[];
  readonly provenance: Provenance;
}

/**
 * An error, or a warning with its explanation and its one obligation, each a consumer's with its rule's code, the rule
 * and the offending kinds (an error's every kind; a warning's explaining item's); a written type's error, which no
 * consumer owns (`WrittenTypeError`).
 */
export type CoreDiagnostic =
  | {
      readonly class: "compile-error";
      readonly kind: DiagnosticKind;
      readonly code: CoreCode;
      readonly site: SourceSite;
      readonly rule: DiagnosticRule;
      readonly kinds: readonly ItemTag[];
      /** A member's or an operation's error: what the place its value lands in takes, which a fix's code must fit. */
      readonly expects?: SiteExpectation;
      /** Whether the values it names are there when the script runs (`unproved` where it does not say). */
      readonly present?: Presence;
      /** N10: the required check a route to the use lacks (AD-1), where the error is the route rule's. */
      readonly requiredCheck?: RequiredCheck;
      /** The route rule's error: what a new variable keeping its subject declares, as the warning's (`keeps`). */
      readonly keeps?: readonly ItemTag[] | "unproved";
    }
  | WrittenTypeError
  | {
      readonly class: "warning-runtime-check";
      readonly kind: DiagnosticKind;
      readonly code: CoreCode;
      readonly site: SourceSite;
      readonly rule: DiagnosticRule;
      readonly kinds: readonly ItemTag[];
      readonly provenance: Provenance;
      readonly obligation: Obligation;
      /**
       * The value's other known kinds that the rule takes: what a type test narrows it to (ADR 0021 rule 3.5) and what
       * a fallback stands in for (rule 1.9). None where every known kind offends, which takes the error's fix.
       */
      readonly fits: readonly ItemTag[];
      /** A null value's operation or member: what the place its value lands in takes, which a fallback must fit. */
      readonly expects?: SiteExpectation;
      /** Whether the values it names are there when the script runs (`unproved` where it does not say). */
      readonly present?: Presence;
      /**
       * The value's other known kinds that the site's other diagnostics of the rule report, each a problem of its own:
       * beside them a fix of this kind alone, such as a fallback for null, leaves the use invalid (#1268).
       */
      readonly besides: readonly ItemTag[];
      /**
       * What a new variable keeping the warned value declares (`keptTypes`): a mixed `askChoice` answer's types (V30
       * §19, #1352); `unproved` where the value is not found, so no kept form is proved; absent for a plain `let`, which
       * a warning whose facts were asked (`present`) proves.
       */
      readonly keeps?: readonly ItemTag[] | "unproved";
    };

/** A diagnostic the core reports: the analysis's own (`CoreDiagnostic`), or a check's that owes the runtime nothing. */
export type CheckedDiagnostic = CoreDiagnostic | StaticDiagnostic;

/**
 * A selection's empty-check (C6, rule `selection`): the read checks emptiness itself when the script runs (TSR018,
 * TSR019), a check of a value that V30 §13 gives no warning for where the maker can write nothing that lets the
 * compiler check it now; the route publishes it nowhere, and it owes the plan nothing (#4145).
 */
export function readChecksItself(diagnostic: CheckedDiagnostic): boolean {
  return "rule" in diagnostic && diagnostic.rule.rule === "selection";
}

/**
 * The warning of a written range that nothing reads in place (`empty-range`): its literals alone give it, so it needs no
 * answer of the analysis, and a fix that quotes the range compiles as the range does.
 */
export function ofWrittenRange(diagnostic: CheckedDiagnostic): boolean {
  return (
    diagnostic.kind === "static" &&
    diagnostic.rule.rule === "empty-range" &&
    diagnostic.rule.use === null
  );
}

/**
 * The warning of a possible `null` at a range's end or as a `load`'s key (`NullWarned`): the run checks the read, and it
 * still only warns in the start value, fallback or comparison a fix quotes it into. As the range written in a `for` or a
 * `randomInteger`, it is an error (V30 §6).
 */
export function ofPossibleNull(diagnostic: CheckedDiagnostic): boolean {
  return (
    "rule" in diagnostic &&
    diagnostic.rule.rule === "run-checked" &&
    diagnostic.rule.warned !== undefined
  );
}

export interface CoreResult {
  readonly outcome: CoreOutcome;
  readonly diagnostics: readonly CheckedDiagnostic[];
  /**
   * The checks no shown diagnostic owns: the boundary checks (C9), then the obligations of the warnings a stop moved to
   * the runtime.
   */
  readonly checks: readonly Obligation[];
}

/** The outcome of these diagnostics: the worst class among them, or `valid`. */
export function outcomeOf(diagnostics: readonly CheckedDiagnostic[]): CoreOutcome {
  for (const outcome of ["compile-error", "warning-runtime-check", "warning"] as const)
    if (diagnostics.some((diagnostic) => diagnostic.class === outcome)) return outcome;
  return "valid";
}

/**
 * The context word of a warning about `item`: A7's `later` for a copy checked against a later decider, whatever
 * word its item carries; else an unknown's reasons' word (`reasonContext`); any other item's own word, a null's
 * ingress word, or `unknown`.
 */
export function contextOf(item: Item): ContextWord {
  if (item.context === "later") return "later";
  return ownContext(item) ?? item.word ?? "unknown";
}

/**
 * The item that explains an obligation several items owe (F28): of the unknowns the one whose word comes first,
 * since the reasons' words come before any condition's; without an unknown, the first item.
 */
export function explainingItem(items: readonly Item[]): Item | undefined {
  const unknowns = items.filter((item) => item.tag === "unknown");
  if (unknowns.length === 0) return items[0];
  return unknowns.reduce((first, item) =>
    firstContext(contextOf(first), contextOf(item)) === contextOf(first) ? first : item,
  );
}

export interface OffendingKind {
  /** The item that explains the kind. */
  readonly item: Item;
  /** The kinds it stands for: its own, or each kind the rows of one unknown operand gave. */
  readonly kinds: readonly ItemTag[];
}

/**
 * The offending kinds of these items, one per kind in the order of its first item, since each owes its own diagnostic
 * and obligation: every unknown is one kind, explained by `explainingItem`, and the items that the operator rows
 * of one unknown operand gave are one kind too.
 */
export function offendingKinds(items: readonly Item[]): OffendingKind[] {
  const unknown = explainingItem(items.filter((item) => item.tag === "unknown"));
  const groups = new Map<string, { item: Item; kinds: ItemTag[] }>();
  for (const item of items) {
    const key = item.fan === undefined ? item.tag : `fan ${item.fan}`;
    const group = groups.get(key);
    if (group === undefined)
      groups.set(key, {
        item: item.tag === "unknown" && unknown !== undefined ? unknown : item,
        kinds: [item.tag],
      });
    else if (!group.kinds.includes(item.tag)) group.kinds.push(item.tag);
  }
  return [...groups.values()];
}

/** A warning's provenance (F28): the writer of the item that explains it, its context word and the word's detail. */
export function provenanceOf(item: Item, detail: ContextDetail): Provenance {
  return { writers: item.writer === null ? [] : [item.writer], context: contextOf(item), detail };
}

/**
 * The step a selection or index adds to a target: `entry`, a dict's value, when the receiver is a dict on
 * every run; else `element`, which every list or set element, `first`, `last`, `random()`, `get` and `[i]` is.
 */
export function elementStep(receiver: readonly ItemTag[]): "element" | "entry" {
  const kinds = receiver.filter((tag) => tag !== "empty");
  return kinds.length > 0 && kinds.every((tag) => tag === "dict") ? "entry" : "element";
}

/**
 * A store's steps as a key has them, for a question to the analysis: every collection's value by `element`, a dict's
 * too, whose `entry` is a message's word (`wordedPath`).
 */
export function keySteps(steps: readonly StoreStep[]): string[] {
  return steps.map((step) => ("property" in step ? propertyStep(step.property) : "element"));
}

/**
 * A path for a message's words (`pathPhrase`, V30 §12): each `element` step below a level that is a dict on every run
 * it has a value spelled `entry` (`elementStep`; a `null` level has none), so it reads "a value of"; `kinds` gives a
 * level's kinds by the steps above it, `null` where none decides it.
 */
export function wordedPath(
  path: readonly string[],
  kinds: (above: readonly string[]) => readonly ItemTag[] | null,
): readonly string[] {
  return path.map((step, index) => {
    if (step !== "element") return step;
    const level = kinds(path.slice(0, index));
    return level === null ? step : elementStep(level.filter((tag) => tag !== "null"));
  });
}

/**
 * A key path as an obligation's target: the place's label from the collector (`state`, `use.data`,
 * `packet.result`) and its steps, as `state.party.element.hp`.
 */
export function targetName(label: string, steps: readonly string[]): string {
  return [label, ...steps.map(propertyName)].join(".");
}

/** A site in a record: its file's path and its span's offsets. */
export interface RecordSite {
  readonly file: string;
  readonly offset: number;
  readonly end: number;
}

export interface RecordObligation {
  readonly kind: ObligationKind;
  readonly target: string;
  readonly against: readonly RequiredKind[];
  readonly on: string;
  readonly site: RecordSite;
  readonly boundary?: true;
  readonly reason?: "external-data";
}

export interface RecordDiagnostic {
  readonly class: DiagnosticClass;
  readonly kind: CheckedDiagnostic["kind"];
  readonly site: RecordSite;
  /** A warning's explanation: writer tokens `kind@file:offset`, `more` always `false` (F28). */
  readonly provenance?: {
    readonly writers: readonly string[];
    readonly more: false;
    readonly context: ContextWord;
  };
  readonly obligation?: RecordObligation;
  /** A written type's error: its offending union and V30's suggestion (`WrittenTypeError`). */
  readonly union?: RecordSite;
  readonly suggestion?: string | null;
  /** The copy that brought a copied property's rejected kind (ADR 0021 rule 1.1). */
  readonly related?: RecordSite;
  /** N10's payload of the route rule's error (`RequiredCheck`). */
  readonly requiredCheck?: {
    readonly rule: string;
    /** `null` where the route starts at a block's body with no store of its own (`block` then names the block). */
    readonly writer: RecordSite | null;
    readonly block?: RecordSite;
    readonly missingTests: readonly string[];
  };
}

/**
 * A result as JSON-safe data: sites by file path, writers as tokens, and `runtimeChecks` holding every warning's
 * obligation, one per warning, and every other check once.
 */
export interface CoreRecord {
  readonly outcome: CoreOutcome;
  readonly diagnostics: readonly RecordDiagnostic[];
  readonly runtimeChecks: readonly RecordObligation[];
}

/**
 * The published checks: in source order of their sites, at one site the warnings' obligations in the
 * order of their diagnostics, then the other checks in their own order; the core's record keeps the same order
 * (`coreRecord`).
 */
export function checksBySite(
  owned: readonly Obligation[],
  others: readonly Obligation[],
): Obligation[] {
  // (the sort is stable: at one site the warnings' obligations stay first, each list in its order)
  return [...owned, ...others].sort(
    (a, b) => a.site.file - b.site.file || a.site.start - b.site.start || a.site.end - b.site.end,
  );
}

/** `result` as a record, with `paths` the project's file paths by file index. */
export function coreRecord(result: CoreResult, paths: readonly string[]): CoreRecord {
  const path = (file: number): string => {
    const found = paths[file];
    if (found === undefined) throw new RangeError(`The project has no file ${file}.`);
    return found;
  };
  const site = (at: SourceSite): RecordSite => ({
    file: path(at.file),
    offset: at.start,
    end: at.end,
  });
  const obligation = (check: Obligation): RecordObligation => ({
    kind: check.kind,
    target: check.target,
    against: [...check.against],
    on: check.on,
    site: site(check.site),
    ...(check.boundary ? { boundary: true, reason: "external-data" } : {}),
  });
  const diagnostics = result.diagnostics.map((diagnostic): RecordDiagnostic =>
    diagnostic.kind === "static"
      ? { class: diagnostic.class, kind: diagnostic.kind, site: site(diagnostic.site) }
      : diagnostic.class === "compile-error"
        ? {
            class: diagnostic.class,
            kind: diagnostic.kind,
            site: site(diagnostic.site),
            ...(diagnostic.kind === "written-type"
              ? { union: site(diagnostic.union), suggestion: diagnostic.suggestion }
              : diagnostic.rule.rule === "store" && diagnostic.rule.brought !== null
                ? { related: site(diagnostic.rule.brought) }
                : {}),
            ...(diagnostic.kind !== "written-type" && diagnostic.requiredCheck !== undefined
              ? {
                  requiredCheck: {
                    rule: diagnostic.requiredCheck.rule,
                    writer:
                      diagnostic.requiredCheck.writer === null
                        ? null
                        : site(diagnostic.requiredCheck.writer),
                    ...(diagnostic.requiredCheck.block === null
                      ? {}
                      : { block: site(diagnostic.requiredCheck.block) }),
                    missingTests: [...diagnostic.requiredCheck.missingTests],
                  },
                }
              : {}),
          }
        : {
            class: diagnostic.class,
            kind: diagnostic.kind,
            site: site(diagnostic.site),
            provenance: {
              writers: diagnostic.provenance.writers.map(
                (writer) => `${writer.kind}@${path(writer.file)}:${writer.start}`,
              ),
              more: false,
              context: diagnostic.provenance.context,
            },
            obligation: obligation(diagnostic.obligation),
          },
  );
  // each diagnostic's obligation, also where two read alike (a diagnostic per obligation), then every other check once,
  // in the answers' order (`checksBySite`)
  const owned = result.diagnostics.flatMap((diagnostic) =>
    diagnostic.class === "warning-runtime-check" ? [diagnostic.obligation] : [],
  );
  const listed = new Set(owned.map((check) => JSON.stringify(obligation(check))));
  const others: Obligation[] = [];
  for (const check of result.checks) {
    const key = JSON.stringify(obligation(check));
    if (listed.has(key)) continue;
    listed.add(key);
    others.push(check);
  }
  const runtimeChecks = checksBySite(owned, others).map(obligation);
  return { outcome: result.outcome, diagnostics, runtimeChecks };
}
