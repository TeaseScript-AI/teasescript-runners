import {
  type CallCheckPlan,
  instructionSourcePath,
  type InstructionPlan,
  type PartStep,
  type PlanSourceLocation,
  type PreparedFormShape,
  type ReaderPlan,
  type StorageTypePlan,
  type TypePlan,
} from "../../src/plan/model.js";
import { readPartStep } from "../../src/plan/part-steps.js";
import { storageKeyPlace } from "../../src/runtime/host-data/script-storage.js";

/** A part check's path as `.name` for a property and `[]` for the elements. */
export function partPathText(path: readonly PartStep[]): string {
  return path
    .map((step) =>
      readPartStep(step, { property: ({ property }) => `.${property}`, elements: () => "[]" }),
    )
    .join("");
}

/**
 * The plan's fields that each hold a check the script runs (`src/plan/model.ts`), wherever they stand; `kindChecks` and
 * the plan's `storageTypes` hold the others.
 */
const CHECK_FIELDS = new Set([
  "typeCheck",
  "indexCheck",
  "fallbackCheck",
  "expected",
  "repair",
  "requireExisting",
  "constantWrite",
  "partChecks",
  "cellCheck",
]);

/** Whether `value` is a plan's source location. */
function isSpan(value: unknown): value is PlanSourceLocation {
  return (
    typeof value === "object" &&
    value !== null &&
    "so" in value &&
    "sl" in value &&
    "eo" in value &&
    typeof value.so === "number" &&
    typeof value.sl === "number" &&
    typeof value.eo === "number"
  );
}

/** A plan node as `kindChecks` reads it: only the members its kind has (`src/plan/model.ts`). */
type KindedNode = Partial<{
  readonly kind: unknown;
  readonly type: TypePlan | null;
  readonly shape: PreparedFormShape;
}>;

/**
 * The checks a plan node holds by its kind: a load's read type, which the stored value must fit (`storedForLoad`) and
 * the default too (`acceptedLoadDefault`); a prepared form's answer types (`formAnswerMismatch`). `null` checks nothing.
 */
function kindChecks(of: KindedNode): [string, unknown][] {
  if (of.kind === "storageLoad" && of.type !== null && of.type !== undefined)
    return [["storageLoad.type", of.type]];
  if (of.kind !== "form") return [];
  if (of.shape?.kind === "object")
    return [
      [
        "form.answers",
        of.shape.answers.map(({ name, type }) => ({ type, place: `askForm field '${name}'` })),
      ],
    ];
  return of.shape?.kind === "dict" && of.shape.answer !== null
    ? [["form.answer", of.shape.answer]]
    : [];
}

/**
 * Each check field of the plan and each check `kindChecks` finds, with the innermost node above it that has a span and
 * the index of the instruction that holds it (`null` outside `plan.instructions`); and the type of each storage key a
 * save must fit (`storageTypes`, `requestStorageWrite`). An explicit stack, so a plan nested deeper than a recursive
 * walk can follow is walked too.
 */
function walkChecks(
  plan: unknown,
  visit: (
    field: string,
    value: unknown,
    span: PlanSourceLocation | null,
    instruction: number | null,
  ) => void,
): void {
  const pending: [unknown, PlanSourceLocation | null, number | null][] = [[plan, null, null]];
  while (pending.length > 0) {
    const [value, span, instruction] = pending.pop()!;
    if (Array.isArray(value)) for (const each of value) pending.push([each, span, instruction]);
    else if (typeof value === "object" && value !== null) {
      const here = "span" in value && isSpan(value.span) ? value.span : span;
      // EVIDENCE: invariant: each object of a plan is a plan node, read by the members its kind has (`KindedNode`).
      for (const [field, each] of kindChecks(value as KindedNode))
        visit(field, each, here, instruction);
      for (const [key, each] of Object.entries(value)) {
        if (CHECK_FIELDS.has(key) && each !== undefined && each !== false)
          visit(key, each, here, instruction);
        if (value === plan && key === "storageTypes" && Array.isArray(each)) {
          // EVIDENCE: invariant: the plan's `storageTypes` is a list of `StorageTypePlan`s (`InstructionPlan`).
          const types = each as StorageTypePlan[];
          const checks = types.map(({ key: stored, type }) => ({
            type,
            place: storageKeyPlace(stored),
          }));
          visit(key, checks, null, null);
        }
        if (value === plan && key === "instructions" && Array.isArray(each))
          each.forEach((child, index) => pending.push([child, here, index]));
        else pending.push([each, here, instruction]);
      }
    }
  }
}

/**
 * The checks a plan runs (#2081), as `walkChecks` finds them: each one once, and each entry of a list of them. Read, from
 * a built tree, by `tools/compiler-replay.mjs` and `tools/compiler-replay/aside.mjs`.
 */
export function planChecks(plan: unknown): number {
  let count = 0;
  walkChecks(plan, (_, each) => {
    count += Array.isArray(each) ? each.length : 1;
  });
  return count;
}

/** One check a plan runs, as `planCheckList` lists it. */
export interface PlanCheck {
  /** The plan's field that holds it (`CHECK_FIELDS`, `kindChecks`' names, `storageTypes`). */
  readonly field: string;
  /** Its instruction's file (`instructionSourcePath`); `null` outside the plan's instructions. */
  readonly path: string | null;
  /** The innermost node above it with a span: its one-based line and its offsets, `null` where none has one. */
  readonly line: number | null;
  readonly offset: number | null;
  readonly end: number | null;
  /** The type it checks (`planText`), where it names one. */
  readonly type?: string;
  /** The receiving place or part as the runtime's message names it, where it has one. */
  readonly place?: string;
  /** A part check's path, as `.name` and `[]` steps. */
  readonly part?: string;
}

/**
 * The checks `planChecks` counts, one entry each (a list one entry an item), in source order: by path,
 * offset, end, field, then the rest. A differential record's plan column (`tests/families/differential.mjs`).
 */
export function planCheckList(plan: InstructionPlan): PlanCheck[] {
  const out: PlanCheck[] = [];
  walkChecks(plan, (field, value, span, instruction) => {
    const at = {
      field,
      path: instruction === null ? null : instructionSourcePath(plan, instruction),
      line: span === null ? null : span.sl + 1,
      offset: span?.so ?? null,
      end: span?.eo ?? null,
    };
    for (const check of Array.isArray(value) ? value : [value]) {
      // (a check field holds `true`, a type plan, a `TypeCheckPlan`, a choice by the call, or a list of them or of
      // `PartCheckPlan`s)
      // EVIDENCE: invariant: each of those forms is read here only by the members it has.
      const described = check as Partial<{
        kind: string;
        byCall: CallCheckPlan["byCall"];
        type: TypePlan;
        place: string;
        path: readonly PartStep[];
      }> | null;
      // EVIDENCE: invariant: of those, only a type plan has a `kind`, and only a choice by the call `byCall`.
      const plain =
        typeof described?.kind === "string" || described?.byCall !== undefined
          ? (check as ReaderPlan | CallCheckPlan)
          : null;
      out.push({
        ...at,
        ...(plain !== null
          ? { type: planText(plain) }
          : described?.type === undefined
            ? {}
            : { type: planText(described.type) }),
        ...(typeof described?.place === "string" ? { place: described.place } : {}),
        ...(Array.isArray(described?.path) ? { part: partPathText(described.path) } : {}),
      });
    }
  });
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return out.sort(
    (a, b) =>
      order(a.path ?? "", b.path ?? "") ||
      (a.offset ?? -1) - (b.offset ?? -1) ||
      (a.end ?? -1) - (b.end ?? -1) ||
      order(a.field, b.field) ||
      order(JSON.stringify(a), JSON.stringify(b)),
  );
}

/** A checked type in full, its unions' members sorted, or each kind of call's: the plan's side of `derivedText`. */
export function planText(type: ReaderPlan | CallCheckPlan | null): string {
  if (type === null) return "any";
  if ("byCall" in type)
    return type.byCall
      .map((group) => {
        const of = "type" in group ? group.type : (group.check?.type ?? null);
        return `[${group.kinds.join(",")}] ${planText(of)}`;
      })
      .join("; ");
  if (type.kind === "union") return type.members.map(planText).sort().join("|");
  if (type.kind === "list" || type.kind === "set" || type.kind === "dict")
    return `${type.kind}<${planText(type.element)}>`;
  if (type.kind === "object")
    return `{${[...type.properties.map(({ name, type: of }) => `${name}: ${planText(of)}`), ...(type.keepExtra === true ? ["..."] : [])].join(", ")}}`;
  return type.kind;
}
