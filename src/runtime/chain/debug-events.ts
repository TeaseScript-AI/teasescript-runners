import {
  beforePlace,
  byFrame,
  callPlaceBefore,
  type DebugPlace,
  eventAddress,
  heldAt,
  type ResumePlace,
} from "../../plan/instruction-places.js";
import type { DebugTable } from "../../plan/generated-table.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { PlanRegion, ResumeRow, ResumeRows } from "../../plan/resume-rows.js";
import type { DebugEventRow } from "../debug/event-holds.js";
import type { ChainFrame } from "./chain.js";
import { runsNothing } from "../scopes/activation-validation.js";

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

/** The roles of a row without `trigger` (#4388), and of one with it, the driver's only: a transfer's destination (#4476). */
const ROLES: readonly Role[] = ["boundary", "await", "entry", "completedCall"];
const CLEANUP_ROLES: readonly Role[] = ["entry", "label", "completedCall"];

/**
 * The event rows of a debug table, each with its place and the row of `rows`, the play's resume rows, that it holds at
 * (`eventRow`): one per role and `resume`. A destination without a row is no fault: an arrival there holds nothing.
 */
export function debugEvents(
  facts: ProgramFacts,
  rows: ResumeRows,
  events: DebugTable["events"],
): DebugEvents {
  const byPlace = new Map<DebugPlace, number>();
  const byResume = new Map<
    ResumePlace,
    { readonly index: number; readonly role: Role; readonly cleanup: boolean }[]
  >();
  const checked = events.map((row, index): DebugEvent => {
    const event = eventRow(facts, rows, row, index);
    const { role } = event;
    const same = byResume.get(event.resume) ?? [];
    if (same.some((other) => other.role === role))
      refuse(index, `repeats the ${role} row at ${event.resume}`);
    byPlace.set(event.place, index);
    byResume.set(event.resume, [...same, { index, role, cleanup: event.trigger !== undefined }]);
    return event;
  });
  return {
    rows: checked,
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

function refuse(index: number, wanted: string): never {
  throw new TypeError(`A generated table's debug.events[${index}] ${wanted}.`);
}

/**
 * Row `index`, `row`: a `ROLES` role at an ordinary row of it; or with `trigger` a `CLEANUP_ROLES` role at a runnable
 * file's entry, a root's label or a file call's continuation (#4387 comment 43798).
 */
function eventRow(
  facts: ProgramFacts,
  rows: ResumeRows,
  { role, resume, trigger }: DebugTable["events"][number],
  index: number,
): DebugEvent {
  const cleanup = trigger !== undefined;
  const roles = cleanup ? CLEANUP_ROLES : ROLES;
  if (!roles.includes(role)) refuse(index, `must have a role of ${roles.join(", ")}`);
  const ordinary = heldAt(rows.places, resume)?.find((candidate) => candidate.role === role);
  if (ordinary === undefined) return refuse(index, `has a resume that is no ${role} place`);
  if (cleanup) {
    const { region } = ordinary;
    const destination =
      role === "completedCall"
        ? rows.places
            .get(callPlaceBefore(ordinary.place))
            ?.some((call) => call.role === "fileCall" && sameRegion(call.region, region)) === true
        : region.kind === "root" &&
          (role === "label" ||
            (ordinary.place === beforePlace(facts.files[region.file]!.entryInstruction) &&
              !runsNothing(facts, region.file)));
    if (!destination)
      refuse(
        index,
        `has a resume that is no ${role === "entry" ? "runnable file's entry" : role === "label" ? "label of a file's root" : "continuation of a file call"}`,
      );
  }
  return {
    role,
    resume: ordinary.place,
    place: eventAddress(facts.sites.length, index),
    ...(cleanup ? { trigger } : {}),
    ordinary,
  };
}

function sameRegion(left: PlanRegion, right: PlanRegion): boolean {
  return left.kind === "root"
    ? right.kind === "root" && left.file === right.file
    : right.kind === "function" && left.functionId === right.functionId;
}
