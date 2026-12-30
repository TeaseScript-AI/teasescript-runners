/** Which call brings a fault into a function that is right for another one (ADR 0021 rule 1.11). */
import { addTo } from "./circles.js";
import type { Body, Call } from "./graph.js";
import { compareCalls, type Kind } from "./kinds.js";
import type { Looks } from "./looks.js";

/** One call in one kind of the body where it stands, and the kind that it makes. */
interface Site {
  readonly call: Call;
  readonly from: Kind;
  readonly target: Kind;
}

export class Blame {
  readonly #sites = new Map<Body, Site[]>();

  constructor({ kindsOf, isLive }: Looks) {
    for (const [body, kinds] of kindsOf)
      if (isLive(body))
        for (const from of kinds)
          for (const [step, target] of from.runs)
            if (step.kind === "call") addTo(this.#sites, step.callee, { call: step, from, target });
  }
  /**
   * Null where the function is wrong for every call. A line that makes both the right and the wrong kind only hands on
   * what came into its own function.
   */
  callOf(kinds: readonly Kind[]): Call | null {
    const seen = new Set<Kind>();
    let found: Call | null = null;
    for (let next = kinds; ;) {
      const wrong = new Set(next.map(functionOf));
      const [first] = wrong;
      if (first === undefined || seen.has(first)) return found;
      seen.add(first);
      const sites = this.#sites.get(first.body) ?? [];
      const isWrong = ({ target }: Site): boolean => wrong.has(target);
      const calls = sites.filter(({ target }) => target === first).map(({ call }) => call);
      if (calls.length === 0 || sites.every(isWrong)) return found;
      const call = calls.reduce((a, b) => (b.at < a.at ? b : a));
      const ofCall = sites.filter((site) => site.call === call);
      found = call;
      if (ofCall.every(isWrong)) return found;
      next = ofCall
        .filter(isWrong)
        .map(({ from }) => from)
        .sort(compareCalls);
    }
  }
}
/** The function or file whose line shows a block, through the blocks around it. */
function functionOf(kind: Kind): Kind {
  let own = kind;
  while (own.frame !== null) own = own.frame;
  return own;
}
