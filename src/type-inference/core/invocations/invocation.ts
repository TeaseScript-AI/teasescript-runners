import type { PlaceId } from "../../graph.js";
import type { AnalysisInput } from "../region/input.js";
import { Retained } from "../retained/retained.js";
import type { CallSite } from "./call-site.js";

/**
 * A pass's invocations, by each call's value: the pass's readers of a call's result ask here for the place it is read
 * from, its callee's result place, shared by all its calls.
 */
export class Invocations {
  public constructor(private readonly program: AnalysisInput) {
    Retained.owner(this, "Invocations");
  }

  /** The call site of a call's value, or `undefined` for any other value. */
  public site(value: PlaceId): CallSite | undefined {
    return this.program.callSites.get(value);
  }

  public resultPlace(site: CallSite): PlaceId {
    return site.result();
  }

  /** The place a call's value is answered from: refused for a value that is no call's result. */
  public resultOf(value: PlaceId): PlaceId {
    const site = this.site(value);
    if (site === undefined) throw new Error(`The value ${value} is no call's result.`);
    return this.resultPlace(site);
  }
}
