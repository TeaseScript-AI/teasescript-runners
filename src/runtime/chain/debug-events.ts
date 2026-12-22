import {
  beforePlace,
  byFrame,
  callPlaceBefore,
  checkedDebugPlace,
  type DebugPlace,
  heldAt,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import type { InstructionPlan } from "../../plan/model.js";
import type { PlanRegion, ResumeRow, ResumeRows } from "../../plan/resume-rows.js";
import type { DebugEventRow } from "../debug/event-holds.js";
import type { ChainFrame } from "./chain.js";
import { runsNothing } from "../scopes/activation-validation.js";
import { hasKeys, isIndex } from "../snapshot/save-values.js";
import { isPlainRecord } from "../values/plain-data.js";
import type { DebugMarks } from "./debug-marks.js";

/** An event row of a debug table with the ordinary row of its role at its `resume`, which a hold there is read against. */
export interface DebugEvent extends DebugEventRow {
  readonly ordinary: ResumeRow;
}

export interface DebugEvents {
  readonly rows: readonly DebugEvent[];
  /** Each row's index by its `place`. */
  readonly byPlace: ReadonlyMap<DebugPlace, number>;
  /**
   * The index of the one row without `trigger` whose `resume` is `place`; `null` for none, and for two, which hold
   * nowhere.
   */
  at(place: ChainFrame["place"]): number | null;
  /** The index of the row of `role` at `place`, with `trigger` or without; `null` for none (#4476). */
  cleanupAt(role: DebugEventRow["role"], place: ChainFrame["place"]): number | null;
}

type Role = DebugEventRow["role"];

/** The roles of a row without `trigger`, each once: the positive list the reader admits (#4388). */
const ROLES: Readonly<Partial<Record<Role, true>>> = {
  boundary: true,
  await: true,
  entry: true,
  completedCall: true,
};
/** The roles of a row with `trigger`, the driver's only, each once: a transfer's destination (#4476). */
const CLEANUP_ROLES: Readonly<Partial<Record<Role, true>>> = {
  entry: true,
  label: true,
  completedCall: true,
};
const ROW_KEYS = ["role", "resume", "place"];
const CLEANUP_KEYS = ["role", "resume", "place", "trigger"];

/**
 * The event rows of a debug table's `events`, each checked by name (`eventRow`) against the plan, its resume rows `rows`
 * and the marks `marks`; then a negative place no mark, no unit row and no other row has, and one row per role and
 * `resume` over both shapes. Anything else is a `TypeError`. A destination without a row is no fault: an arrival there holds nothing.
 */
export function debugEvents(
  plan: InstructionPlan,
  rows: ResumeRows,
  events: unknown,
  marks: DebugMarks,
): DebugEvents {
  if (!Array.isArray(events))
    throw new TypeError("A generated table's debug events must be a list.");
  const byPlace = new Map<DebugPlace, number>();
  const byResume = new Map<
    ResumePlace,
    { readonly index: number; readonly role: Role; readonly cleanup: boolean }[]
  >();
  // `Array.from` visits a list's holes too, which the row check refuses.
  const checked = Array.from(events, (row: unknown, index): DebugEvent => {
    const named = `A generated table's debug event ${index}`;
    const event = eventRow(plan, rows, row, marks.transferCleanup, named);
    const { role, place } = event;
    const mark = marks.byPlace.get(place);
    if (mark !== undefined) throw new TypeError(`${named}'s place ${place} is mark ${mark}'s.`);
    const unit = marks.unitsByPlace.get(place);
    if (unit !== undefined) throw new TypeError(`${named}'s place ${place} is unit row ${unit}'s.`);
    if (byPlace.has(place))
      throw new TypeError(`${named}'s place ${place} is event ${byPlace.get(place)!}'s too.`);
    const same = byResume.get(event.resume) ?? [];
    if (same.some((other) => other.role === role))
      throw new TypeError(`${named} repeats the ${role} row at ${event.resume}.`);
    byPlace.set(place, index);
    byResume.set(event.resume, [...same, { index, role, cleanup: event.trigger !== undefined }]);
    return event;
  });
  return {
    rows: Object.freeze(checked),
    byPlace,
    at: (place) => {
      const found = byFrame(byResume)
        .get(place)
        ?.filter((row) => !row.cleanup);
      return found?.length === 1 ? found[0]!.index : null;
    },
    cleanupAt: (role, place) =>
      byFrame(byResume)
        .get(place)
        ?.find((row) => row.role === role)?.index ?? null,
  };
}

/**
 * One row, the closed set of #4387 comment 43798, keys in order: `{ role, resume, place }`, a `ROLES` role at an ordinary
 * row of it; or, under `transferCleanup`, that and `trigger: "transferCleanup"`, a `CLEANUP_ROLES` role at an even
 * `resume` that is a runnable file's entry, a root's label or a file call's continuation; a negative whole `place`.
 */
function eventRow(
  plan: InstructionPlan,
  rows: ResumeRows,
  row: unknown,
  transferCleanup: boolean,
  named: string,
): DebugEvent {
  const cleanup = isPlainRecord(row) && hasKeys(row, CLEANUP_KEYS);
  if (cleanup && !transferCleanup)
    throw new TypeError(`${named} has a trigger, which only a debug with transferCleanup admits.`);
  if (!cleanup && !(isPlainRecord(row) && hasKeys(row, ROW_KEYS)))
    throw new TypeError(
      `${named} must be { ${ROW_KEYS.join(", ")} }${transferCleanup ? ` or { ${CLEANUP_KEYS.join(", ")} }` : ""}.`,
    );
  // EVIDENCE: validation: `row` is a plain record of one of the two key lists, checked just above.
  const { role, resume, place, trigger } = row as Record<string, unknown>;
  if (cleanup && trigger !== "transferCleanup")
    throw new TypeError(`${named}'s trigger must be "transferCleanup".`);
  const roles = cleanup ? CLEANUP_ROLES : ROLES;
  if (typeof role !== "string" || !Object.hasOwn(roles, role))
    throw new TypeError(`${named}'s role must be one of ${Object.keys(roles).join(", ")}.`);
  // EVIDENCE: validation: `role` is a key of `ROLES` or `CLEANUP_ROLES`, which list `DebugEventRow`'s roles.
  const known = role as Role;
  if (cleanup && (!isIndex(resume) || resume % 2 !== 0))
    throw new TypeError(`${named}'s resume must be an even whole number from 0.`);
  const ordinary = isIndex(resume)
    ? heldAt(rows.places, resume)?.find((candidate) => candidate.role === known)
    : undefined;
  if (ordinary === undefined)
    throw new TypeError(`${named}'s resume names no ${known} place of the plan.`);
  if (cleanup) {
    const { region } = ordinary;
    const destination =
      known === "completedCall"
        ? rows.places
            .get(callPlaceBefore(ordinary.place))
            ?.some((call) => call.role === "fileCall" && sameRegion(call.region, region)) === true
        : region.kind === "root" &&
          (known === "label" ||
            (ordinary.place === beforePlace(plan.files[region.file]!.entryInstruction) &&
              !runsNothing(plan, region.file)));
    if (!destination)
      throw new TypeError(
        `${named}'s resume is no ${known === "entry" ? "runnable file's entry" : known === "label" ? "label of a file's root" : "continuation of a file call"}.`,
      );
  }
  const negative = checkedDebugPlace(place);
  if (negative === undefined)
    throw new TypeError(`${named}'s place must be a negative whole number.`);
  return Object.freeze({
    role: known,
    resume: ordinary.place,
    place: negative,
    ...(cleanup ? { trigger: "transferCleanup" as const } : {}),
    ordinary,
  });
}

function sameRegion(left: PlanRegion, right: PlanRegion): boolean {
  return left.kind === "root"
    ? right.kind === "root" && left.file === right.file
    : right.kind === "function" && left.functionId === right.functionId;
}
