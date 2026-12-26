// Where an earlier find can stand in the script as it is now, and whether play is past that. A way that needs an answer
// or a draw it does not know can still say that the find is gone, but only from past there.
import type { Earlier } from "./earlier.js";
import { lineOf, type Script } from "./engine.js";

/** What a line does besides working out a value: a new line can only be the find's own, reworded, if it does the same. */
const DOES: ReadonlySet<string> = new Set([
  "say",
  "prepareSaySpeaker",
  "prepareSayContextualSpeaker",
  "prepareSayText",
  "enterScope",
  "leaveScope",
  "jump",
  "wait",
  "startTimer",
  "showImage",
  "showCamera",
  "hideCamera",
  "playMedia",
  "stopAudio",
  "interaction",
  "prepareInteractionSpeaker",
  "showPermanentButton",
  "capture",
  "storageWrite",
  "fileStore",
  "lock",
]);
const doing = (kind: string): string => (DOES.has(kind) ? kind : "value");

export class Place {
  readonly #script: Script;
  readonly #found: Earlier;
  /** The instructions of each line that says what the find's line did and, where one of those is gone, of each new line. */
  readonly #at = new Set<number>();
  /** From which instructions a run can still come to `#at`. */
  readonly #leads: Uint8Array;

  constructor(script: Script, found: Earlier) {
    const { plan, wording } = script;
    this.#script = script;
    this.#found = found;
    const { line, twins = Infinity, does, added } = found;
    const gone = wording.linesOf(line ?? "").length < twins;
    const same = (kind: string): boolean => typeof does !== "string" || doing(kind) === doing(does);
    plan.instructions.forEach(({ kind }, id) => {
      const text = wording.at(lineOf(script, id));
      if (text === line) this.#at.add(id);
      else if (gone && added.has(text) && same(kind)) this.#at.add(id);
    });
    this.#leads = this.#before();
  }

  #before(): Uint8Array {
    const { flow, plan } = this.#script;
    const count = plan.instructions.length;
    const into = new Map<number, number[]>();
    const link = (from: number, to: number): void => {
      const known = into.get(to);
      if (known === undefined) into.set(to, [from]);
      else known.push(from);
    };
    /** Where the callers of each function, or `null` for another file, go on. */
    const resumes = new Map<number | null, number[]>();
    const waiting = [...this.#at];
    for (let id = 0; id < count; id += 1) {
      let called: number | null = null;
      for (const { edge, target } of flow.successors(id)) {
        if (edge.kind === "call") called = edge.functionId;
        // A computed place can be any, so it counts as one that leads there.
        if (edge.kind === "computed") waiting.push(id);
        if (target === null) continue;
        link(id, target);
        if (edge.kind === "resume") resumes.set(called, [...(resumes.get(called) ?? []), target]);
      }
    }
    for (let id = 0; id < count; id += 1) {
      const { kind } = plan.instructions[id]!;
      const returns = kind === "returnValue" || kind === "returnVoid";
      if (!returns && kind !== "end") continue;
      for (const to of resumes.get(returns ? (flow.functionOf(id)?.id ?? null) : null) ?? [])
        link(id, to);
    }
    const leads = new Uint8Array(count);
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
      if (leads[id] === 1) continue;
      leads[id] = 1;
      waiting.push(...(into.get(id) ?? []));
    }
    return leads;
  }

  /**
   * How it shows that play is past the find where it first needs an answer to `question`, or a draw for `null`; "" where
   * it does not. `trail` is what ran since the last answer.
   */
  passed(trail: readonly number[], question: number | null): string {
    const { plan, wording } = this.#script;
    const { kind, line } = this.#found;
    if (typeof line !== "string") return "";
    if (this.#at.size === 0)
      return "its line is no longer in the script, and no new line can be it";
    if (question !== null && kind === "long") {
      const here = wording.at(lineOf(this.#script, question));
      // A session of days ended at this very question.
      if (here === line && wording.linesOf(here).length === 1)
        return "play is at the question where that session ended, and too soon";
    }
    let could = false;
    for (const id of trail) {
      if (id >= plan.instructions.length) continue;
      if (this.#leads[id] === 1) could = true;
      else if (could)
        return "the way was played to its end, and by the plan no run comes to its line from there";
    }
    return "";
  }
}
