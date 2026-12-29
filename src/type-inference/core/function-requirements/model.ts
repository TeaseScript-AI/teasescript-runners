// What a function's body requires of each parameter (ADR 0021 rule 1.5: "the compiler works out once, from the body,
// what the function requires of it"): one record per use of a value that depends on the parameter.
import type { Statement } from "../../../ast.js";
import type { Constraint, FunctionId, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import type { Consumption, ProjectView } from "../program.js";
import type { ResolvedStep } from "../projection-steps.js";
import type { OperandRule } from "../slice-syntax/operand-rules.js";

type Operation = Extract<Constraint, { readonly kind: "operation" }>;

/**
 * Why a use restricts nothing, what a record of form `none` stands for: `said`, the value a `say` shows (statement or
 * expression; not its presentation or pacing), which it shows whatever its kind; `equality`, an operand of `==`, `!=`
 * or a `switch` case's comparison, which compare any two values; `type test`, the value a type test tests;
 * `discarded`, an expression statement's value, which nothing reads. It restricts nothing of the value's kind; a
 * resource limit can still fail there, as for a value of any written type (`TSR084` at a shown value's notation).
 */
export const UNRESTRICTED = ["said", "equality", "type test", "discarded"] as const;
type Unrestricted = (typeof UNRESTRICTED)[number];

/** The uses of form `use`: an index, a count, a condition, a dict literal's key (C2, C3, C12). */
export const USES = ["index", "count", "condition", "key"] as const;

interface Use {
  /** The parameter's place. */
  readonly formal: PlaceId;
  /** The value that depends on it at the use: a read of it, of a copy of it, or a value made from it. */
  readonly value: PlaceId;
  /** Where the use is: an operation's or access's span, else the value's own (an operand, a stored, passed or returned value). */
  readonly site: SourceSite;
}

/**
 * One use of a dependent value, by what it requires of the value's kind and what enforces that when the script runs;
 * a resource limit (`docs/RESOURCE-LIMITS.md`) is no such requirement and is in no record. The residual forms
 * (`FORMS`) are uses whose requirement this index does not reduce to one at its own site, which a consumer must refuse
 * rather than treat as no requirement.
 */
export type BodyRequirement = Use &
  (
    | { readonly form: "none"; readonly why: Unrestricted }
    /** An operand of an operation whose instruction checks it where it runs (`operand`: its index or argument name). */
    | {
        readonly form: "operation";
        readonly operation: Operation;
        readonly operand: number | string | "receiver";
      }
    /** The owner of a property, element or iteration: the instruction that reads it checks it. */
    | { readonly form: "access"; readonly access: ProjectView; readonly step: ResolvedStep }
    /** An index, count, condition or key (`USES`). */
    | { readonly form: "use"; readonly what: (typeof USES)[number] }
    /** A command's operand, its instruction's own rule (`OPERAND_POSITIONS`). */
    | {
        readonly form: "command";
        readonly statement: Statement;
        readonly position: string;
        readonly rule: OperandRule;
      }
    /** A store into a place whose written type, or a speaker field's domain, fixes what it takes. */
    | { readonly form: "fixed-store"; readonly into: PlaceId; readonly type: TypeTerm }
    /** An argument of a parameter with a written type: that call's argument check. */
    | { readonly form: "fixed-argument"; readonly parameter: PlaceId; readonly type: TypeTerm }
    /** A returned value of a function with a written result type. */
    | { readonly form: "fixed-return"; readonly fn: FunctionId; readonly type: TypeTerm }
    /** An argument of a parameter without a written type: what that parameter's body requires. */
    | { readonly form: "forwarded"; readonly parameter: PlaceId }
    /** A returned value of a function without a written result type: no requirement of its own. */
    | { readonly form: "result"; readonly fn: FunctionId }
    /**
     * A store into a place without a written type that another store also decides, a dependent value's or one written
     * through a dependent owner: a relation local to each call.
     */
    | { readonly form: "relational"; readonly into: PlaceId }
    /**
     * A store into a parameter: a dependent value stored into one, or any assignment to this parameter (`value` then
     * the assigned value): its later reads are not the argument's alone.
     */
    | { readonly form: "parameter-store"; readonly into: PlaceId }
    /** A read inside a block the function registers, which runs later. */
    | { readonly form: "captured" }
    /** A use this index has no row for (`consumption` `null`: a value nothing in the graph consumes). */
    | { readonly form: "unsupported"; readonly consumption: Consumption | null }
  );

/** The requirements of one parameter: every use of every value that depends on it. */
export interface FormalRequirements {
  readonly fn: FunctionId;
  readonly formal: PlaceId;
  readonly records: readonly BodyRequirement[];
}

/**
 * One parameter's own records (its assignments and its reads' uses, in `FormalRequirements`' order) and what the
 * records of every value beyond its reads hold, without those records: a place several parameters reach is read once.
 */
export interface DirectRequirements {
  readonly fn: FunctionId;
  readonly formal: PlaceId;
  readonly records: readonly BodyRequirement[];
  /** A record beyond its reads whose form is not `none`. */
  readonly open: boolean;
  /** A record beyond its reads that stores into a parameter. */
  readonly storesParameter: boolean;
}

/** Each form, a requirement at its site or the residual a consumer refuses (`BodyRequirement`). */
export const FORMS: Readonly<Record<BodyRequirement["form"], "requirement" | "residual">> = {
  none: "requirement",
  operation: "requirement",
  access: "requirement",
  use: "requirement",
  command: "requirement",
  "fixed-store": "requirement",
  "fixed-argument": "requirement",
  "fixed-return": "requirement",
  forwarded: "requirement",
  result: "requirement",
  relational: "residual",
  "parameter-store": "residual",
  captured: "residual",
  unsupported: "residual",
};
