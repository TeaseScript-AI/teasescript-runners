import type { AssignmentStatement, CallExpression, Expression } from "../../../ast.js";
import {
  constantWriteMessage,
  constantWriteWarning,
  enumWriteMessage,
  type ConstantWrite,
} from "../../../constant-rules.js";
import { changesEntries } from "../../../dict-operations.js";
import { HANDLE_KINDS, isHandleKind, isHandleMethod } from "../../../handle-members.js";
import { hasListMethod } from "../../../list-methods.js";
import { enumUseOf } from "../../../operation-checks.js";
import { hasIdentity } from "../../../values/value-kinds.js";
import type { Answers } from "../answers.js";
import { REASON, type Item } from "../items.js";
import type { StaticDiagnostic } from "../result.js";
import { changedCopies, kindsAt } from "./changed-copies.js";
import { type SliceIndex, unwrap } from "./slice-index.js";

/**
 * V30 §12 (Constants): the writes through a constant into its data. One that certainly reaches ordinary data is an
 * error; one that may reach a speaker or a handle instead is a warning, `checked` when the script runs. A write to the
 * constant's own name is the name pass's. What else is wrong with a write is told beside this, as for a variable.
 */
export interface ConstantWrites {
  readonly diagnostics: readonly StaticDiagnostic[];
  readonly checked: ReadonlyMap<AssignmentStatement | CallExpression, ConstantWrite>;
}

const FOUND = new WeakMap<Answers, ConstantWrites>();

/** A project's files as the sentences name and quote them, by the index a site gives. */
type Files = readonly { readonly path: string; readonly source: string }[];

export function constantWrites(answers: Answers, index: SliceIndex, files: Files): ConstantWrites {
  let found = FOUND.get(answers);
  if (found === undefined) FOUND.set(answers, (found = writesOf(answers, index, files)));
  return found;
}

function writesOf(answers: Answers, index: SliceIndex, files: Files): ConstantWrites {
  const program = answers.program();
  const diagnostics: StaticDiagnostic[] = [];
  const checked = new Map<AssignmentStatement | CallExpression, ConstantWrite>();
  let lost: ReadonlySet<Expression> | undefined;
  for (const [id, sites] of program.writes) {
    const place = program.place(id);
    if (place.kind.kind !== "binding" || place.kind.constant !== true || place.site === null)
      continue;
    const declaration = index.spanAt(place.site);
    for (const site of sites) {
      const written = changeAt(index, site);
      if (written === null) continue;
      const reaches = reached(answers, index, written);
      if (reaches === "none") continue;
      // (a change of a copy, as of a set's member, is lost with it and leaves the constant as it is: TSV067)
      lost ??= new Set(changedCopies(answers, index).errors.map((error) => error.at));
      if (lost.has(written.changed)) continue;
      const at = index.site(unwrap(written.changed));
      const { name } = place.kind;
      const path = pathText(files[at.file]!.source.slice(at.start, at.end), name);
      const told = { kind: "static", code: "TSV004", site: at } as const;
      // (what an enum holds is never a speaker or a handle, so no run has to decide)
      const used = enumUseOf(written.receiver);
      if (used !== undefined) {
        const rule = { rule: "constant-write", message: enumWriteMessage(path, used) } as const;
        diagnostics.push({ ...told, class: "compile-error", at: written.changed, rule });
        continue;
      }
      const write: ConstantWrite = {
        path,
        name,
        line: declaration.start.line + 1,
        file: place.site.file === at.file ? null : files[place.site.file]!.path,
      };
      if (reaches === "data") {
        const rule = { rule: "constant-write", message: constantWriteMessage(write) } as const;
        diagnostics.push({ ...told, class: "compile-error", at: written.changed, rule });
      } else {
        const message = constantWriteWarning(write);
        diagnostics.push({
          ...told,
          class: "warning",
          rule: { rule: "checked-constant-write", message },
        });
        checked.set(written.owner, write);
      }
    }
  }
  return { diagnostics, checked };
}

/** A write into a value: what it changes, the value it reaches it from, and the method that changes it, if any. */
interface Change {
  readonly owner: AssignmentStatement | CallExpression;
  readonly changed: Expression;
  readonly receiver: Expression;
  readonly method: string | null;
}

function changeAt(
  index: SliceIndex,
  site: Parameters<SliceIndex["findStatementAt"]>[0],
): Change | null {
  const statement = index.findStatementAt(site);
  if (statement?.kind === "assignmentStatement") {
    const { target } = statement;
    return target.kind === "identifier"
      ? null
      : { owner: statement, changed: target, receiver: target.object, method: null };
  }
  const found = index.findExpressionAt(site);
  const call = found === undefined ? undefined : unwrap(found);
  if (call?.kind !== "callExpression") return null;
  const callee = unwrap(call.callee);
  if (callee.kind !== "propertyAccessExpression") return null;
  const { object } = callee;
  return { owner: call, changed: object, receiver: object, method: callee.property.name };
}

/**
 * What of a constant a change reaches: `none` of it where a link of its path is a speaker or a handle, whose own
 * everything after it is, or only `null`, where the run stops; where a link may be a speaker or a handle, or has no
 * known kind, the run decides (`unknown`); else its `data`.
 */
function reached(
  answers: Answers,
  index: SliceIndex,
  { receiver, method }: Change,
): "none" | "unknown" | "data" {
  let unknown = false;
  let called = method;
  for (let node = unwrap(receiver); ; node = unwrap(node.object)) {
    const all = kindsAt(answers, index, node) ?? [];
    const kinds = all.filter((item) => item.tag !== "null");
    if (all.length > 0 && kinds.length === 0) return "none";
    // (no kind has the method: that call's own error, and no write)
    if (called !== null && kinds.length > 0 && !kinds.some((item) => hasMethod(item, called!)))
      return "none";
    if (kinds.length > 0 && kinds.every(isReference)) return "none";
    unknown ||=
      kinds.length === 0 ? handleTakes(called) : kinds.some((item) => mayBeReference(item, called));
    called = null;
    if (node.kind !== "propertyAccessExpression" && node.kind !== "indexExpression")
      return unknown ? "unknown" : "data";
  }
}

const isReference = (item: Item): boolean =>
  item.tag !== "unknown" && item.tag !== "empty" && hasIdentity(item.tag);

/**
 * Whether an item may be a speaker or a handle, called with `method` where one changes it. Outside data holds neither:
 * the runtime refuses both in a host value, stored data and JSON (V30 §25).
 */
function mayBeReference(item: Item, method: string | null): boolean {
  if (item.tag === "unknown")
    return (item.reasons & ~(REASON.external | REASON.missing)) !== 0 && handleTakes(method);
  return isReference(item) && (method === null || hasMethod(item, method));
}

/** Whether a value of an item's kind may have `method`, one that changes its receiver (`changesCollection`). */
function hasMethod({ tag }: Item, method: string): boolean {
  if (tag === "list" || tag === "set") return hasListMethod(tag, method);
  if (tag === "dict") return changesEntries(method);
  return tag === "unknown" || (isHandleKind(tag) && isHandleMethod(tag, method));
}

/** Whether some handle has `method`; a speaker's own (`copyFrom`, V30 §37) changes no collection. */
const handleTakes = (method: string | null): boolean =>
  method === null || HANDLE_KINDS.some((kind) => isHandleMethod(kind, method));

/** The longest path a sentence shows; a longer one, or one over lines, is named by its constant. */
const SHOWN_PATH = 60;

const pathText = (text: string, name: string): string =>
  text.length > SHOWN_PATH || text.includes("\n") ? name : text;
