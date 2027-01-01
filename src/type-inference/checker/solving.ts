/**
 * The order of the work (ADR 0033, "Between two solves one step is taken"). A solve goes through the script as a play goes, and
 * where that stops somewhere once more past each stop. When no step has anything to do any more, the types of the code that may
 * run are fixed, and the same goes on with the code that cannot, which gives nothing back.
 */
import { Asking } from "./asking.js";
import { type Choice, Choosing, type GivenUp, type Site } from "./choosing.js";
import type { Body, Script } from "./graph.js";
import type { Kind } from "./kinds.js";
import { Naming } from "./naming.js";
import type { Record, Solved } from "./offers.js";
import { type Found, type Goes, Pass, type Setting } from "./pass.js";
import type { Notes } from "./record.js";
import { type Of, Settling } from "./settling.js";
import { Tools } from "./tools.js";
import type { Listener } from "./tracing.js";
import { Types } from "./types.js";

export interface Answer extends Solved {
  readonly tools: Tools;
  readonly types: Types;
  readonly asking: Asking;
  readonly file: Kind;
  /** The whole script once more, with the code that cannot run; nothing where all of it may. */
  readonly dead: Record;
  /** The places that were given up, of those into which something still goes. */
  readonly lost: readonly GivenUp[];
  /** All that was chosen on the way, and how many solves it took, whatever they had to go through again. */
  readonly chosen: readonly Choice[];
  readonly solves: number;
}

export function solve(
  script: Script,
  charge: Tools["charge"],
  listener: Listener | null = null,
): Answer {
  const tools = new Tools(script, charge, listener);
  listener?.begins(tools);
  const choosing = new Choosing(tools.values, listener);
  const naming = new Naming(choosing);
  const file = naming.of(script.files[0]!, null, [], false);
  const types = new Types(tools, choosing, () => file);
  const settling = new Settling(tools, types, choosing, listener);
  const asking = new Asking(tools.facts);
  const setting: Setting = { tools, types, naming, choosing, asking, file };
  let solves = 0;

  /**
   * One pass, again as long as some call makes another kind than it did in it: a call that `before` has none of
   * changes nothing of what that pass found. Null where calls come to share a start, since that may change what they all find.
   * While a place is open calls keep their kinds, since they bring less than they do.
   */
  const goes = (how: Goes, uncalled: readonly Kind[], before: Record | null): Found | null => {
    for (;;) {
      listener?.passes(how, solves, choosing);
      const found = new Pass(how, setting).work(uncalled);
      listener?.passed(found);
      const { record, tooMany } = found;
      if (
        choosing.does(
          [...tooMany].map(([of, starts]) => ({ kind: "calls share a start", of, starts })),
        )
      )
        return null;
      if (choosing.open.size > 0) return found;
      const isNew = ({ from, step }: Site): boolean =>
        before?.get(from)?.brought.has(step) !== true;
      if (!naming.parts(record, how === "through dead code", isNew)) return found;
    }
  };
  /** Solves until no step has anything to do any more, and fixes the types. */
  const rest = (once: () => Solved | null, of: Of): Solved => {
    for (;;) {
      solves += 1;
      const solved = once();
      if (solved === null || settling.next(solved, of)) continue;
      settling.finish(solved, of);
      return solved;
    }
  };

  const live = rest(() => {
    const played = goes("as it plays", [], null);
    if (played === null) return null;
    // (a call has its kind by what a play brings, before anything goes past a stop)
    const passed = played.hasStopped ? goes("past its stops", [], played.record) : played;
    return passed === null
      ? null
      : { played: played.record, passed: passed.record, uncalled: new Map() };
  }, "live code");

  const uncalled = uncalledIn(script, live.passed, naming, types);
  const nothing: Record = new Map();
  const isWhole =
    uncalled.size === 0 && [...live.passed].every(([kind, notes]) => isWholeIn(kind, notes));
  const dead = isWhole
    ? nothing
    : rest(() => {
        const passed = goes("through dead code", [...uncalled.values()], null);
        return passed === null ? null : { played: nothing, passed: passed.record, uncalled };
      }, "dead code").passed;

  const lost = choosing.givenUp.filter(({ place }) => settling.offered.has(place));
  return {
    ...live,
    tools,
    types,
    asking,
    file,
    dead,
    uncalled,
    lost,
    chosen: choosing.done,
    solves,
  };
}

/** Whether ways come to every line of a body in a kind. */
const isWholeIn = ({ body }: Kind, { came }: Notes): boolean =>
  body.steps.every((step) => came.has(step));
function uncalledIn(
  script: Script,
  live: Record,
  naming: Naming,
  types: Types,
): ReadonlyMap<Body, Kind> {
  const called = new Set([...live.keys()].map(({ body }) => body));
  return new Map(
    script.bodies
      .filter((body) => body.kind === "function" && !called.has(body))
      .map((body) => {
        const args = body.parameters.map((own) =>
          own.fallback === null ? types.unsaid(own) : null,
        );
        return [body, naming.of(body, null, args, true)];
      }),
  );
}
