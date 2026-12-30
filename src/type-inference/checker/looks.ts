/**
 * Which kinds of call are worked out: first all that may run, and then what cannot, which gives nothing to the first (ADR
 * 0021 rule 1.11). Code that no kind of call comes to is gone through once more with the values that would come there.
 */
import { Calls, leavesOutSide, reachedFrom } from "./calls.js";
import { addTo } from "./circles.js";
import type { Body, Call, Script, Show, Statement, Step } from "./graph.js";
import type { Kind } from "./kinds.js";
import { Walk } from "./walk.js";

export interface Looks {
  readonly calls: Calls;
  /** The kinds of call that count for a body: those that may run, or, where none does, those that dead code makes. */
  readonly kindsOf: ReadonlyMap<Body, readonly Kind[]>;
  readonly isLive: (body: Body) => boolean;
  /** Whether no kind that counts comes to a step or a line of a body. */
  readonly isDead: (where: Step | Statement, body: Body) => boolean;
  /** The look at the dead lines of a kind, or null where the kinds of its body come to all lines together. */
  readonly deadLookOf: (kind: Kind) => Kind | null;
  /** The kinds of a body that may run which only dead code makes, with the call there that brings each. */
  readonly brought: ReadonlyMap<Kind, Call>;
  /** The kind that stands for a function which no code that may run calls. */
  readonly uncalled: ReadonlyMap<Body, Kind>;
}

export function looksAt(script: Script, charge: (kind: Kind, work: number) => void): Looks {
  const calls = new Calls(script, charge, (all, kind) => new Walk(all, kind));
  const [main] = script.files.map((file) => calls.begin(file, [], false));
  calls.settle();
  const kindsOf = new Map<Body, Kind[]>();
  for (const kind of reachedFrom([main!])) addTo(kindsOf, kind.body, kind);
  const live = new Set(kindsOf.keys());
  calls.places.isClosed = true;

  const uncalled = new Map<Body, Kind>();
  const looks = new Map<Kind, Kind>();
  for (const body of script.bodies) {
    const kinds = kindsOf.get(body) ?? [];
    if (kinds.length === 0 && body.kind === "function")
      uncalled.set(
        body,
        calls.begin(
          body,
          body.parameters.map((own) => (own.fallback === null ? calls.unsaid(own) : null)),
          true,
        ),
      );
    if (kinds.length > 0 && !isWhole(body, kinds))
      for (const kind of kinds) looks.set(kind, calls.lookAtDead(kind));
  }
  calls.settle();

  const brought = new Map<Kind, Call>();
  const isNew = (kind: Kind): boolean =>
    !brought.has(kind) && kindsOf.get(kind.body)?.includes(kind) !== true;
  const next: { readonly kind: Kind; readonly by: Call | null }[] = [];
  const meet = (step: Call | Show, kind: Kind, by: Call | null): void => {
    if (isNew(kind)) next.push({ kind, by: by ?? (step.kind === "call" ? step : null) });
  };
  for (const [kind, look] of looks)
    for (const [step, run] of look.runs)
      if (kindsOf.get(kind.body)!.every(({ came }) => !came.has(step))) meet(step, run, null);
  for (const kind of uncalled.values()) next.push({ kind, by: null });
  for (const { kind, by } of next) {
    if (!isNew(kind)) continue;
    const isBrought = by !== null && live.has(kind.body);
    if (isBrought) brought.set(kind, by);
    else addTo(kindsOf, kind.body, kind);
    for (const [step, run] of kind.runs) meet(step, run, isBrought ? by : null);
  }
  return {
    calls,
    kindsOf,
    isLive: (body) => live.has(body),
    isDead: (where, body) => !kindsOf.get(body)!.some(({ came }) => came.has(where)),
    deadLookOf: (kind) => looks.get(kind) ?? null,
    brought,
    uncalled,
  };
}
/**
 * Whether these kinds of call come to every step of a body together, a default included, and to the end of a function that
 * promises a value and is not left before it on each side of its tests.
 */
function isWhole(body: Body, kinds: readonly Kind[]): boolean {
  if (body.writtenResult !== null && kinds.some(leavesOutSide)) return false;
  return body.steps.every((step) => kinds.some(({ came }) => came.has(step)));
}
