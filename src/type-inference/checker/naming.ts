/**
 * Which kind a call makes: that of what it brings (ADR 0033 decision 1). A call makes one kind in each kind of the body where
 * it stands. When what it brings changes the kind does, and a call that would come back to a kind that it left gets one of its
 * own, for good. So a call changes its kind only so often, without a limit on their number.
 *
 * This only says which kind it is to be: `choosing.ts` keeps it.
 */
import type { Choice, Choosing, Site } from "./choosing.js";
import type { Body } from "./graph.js";
import type { Kind } from "./kinds.js";
import type { Notes } from "./record.js";

type Args = Kind["args"];

export class Naming {
  readonly #choosing: Choosing;
  readonly #named = new Map<Body, Map<string, Kind>>();
  /** For a kind of its own: the one inside which the calls of a function that would come back share a kind. */
  readonly #within = new Map<Kind, Kind>();
  #count = 0;

  constructor(choosing: Choosing) {
    this.#choosing = choosing;
  }

  /** The kind of a call that brings this, or of a block in the kind whose line shows it. */
  of(body: Body, frame: Kind | null, args: Args, isAside: boolean): Kind {
    const name = `${isAside ? "aside" : ""}/${frame?.id ?? ""}/${args.map((arg) => arg?.id ?? "").join()}`;
    return this.#kindOf(name, { body, frame, args, isAside, own: null });
  }
  #kindOf(name: string, own: Omit<Kind, "id">): Kind {
    let named = this.#named.get(own.body);
    if (named === undefined) this.#named.set(own.body, (named = new Map()));
    let kind = named.get(name);
    if (kind === undefined) named.set(name, (kind = { id: (this.#count += 1), ...own }));
    return kind;
  }

  /**
   * Gives each call that a finished pass found the kind of all that it brought there; `isNew` leaves out those that were asked
   * already. Tells whether a call ran another kind in that pass than it makes now, and so whether one more solve comes.
   */
  parts(
    record: ReadonlyMap<Kind, Notes>,
    isAside: boolean,
    isNew: (site: Site) => boolean,
  ): boolean {
    const step: Choice[] = [];
    let isOther = false;
    for (const [from, notes] of record)
      for (const [call, args] of isAside ? notes.broughtAside : notes.brought) {
        const site: Site = { from, step: call, isAside };
        if (!isNew(site)) continue;
        const choice = this.#choice(site, args);
        if (choice !== null) step.push(choice);
        const makes = choice?.makes ?? this.#choosing.madeAt(site)!.kind;
        const ran = [...(notes.runs.get(call) ?? [])].filter((kind) => kind.isAside === isAside);
        isOther ||= ran.some((kind) => kind !== makes);
      }
    this.#choosing.does(step);
    return isOther;
  }
  #choice(site: Site, args: Args): Extract<Choice, { kind: "a call makes a kind" }> | null {
    const { from, step, isAside } = site;
    const was = this.#choosing.madeAt(site);
    const makes = this.of(step.callee, null, args, isAside);
    if (was !== null && (was.isOwn || was.kind === makes)) return null;
    if (was?.left.has(makes) !== true)
      return { kind: "a call makes a kind", site, makes, isOwn: false };
    // (inside a kind of its own the calls of one function that would come back share one kind, where they leave out the same)
    const around = this.#within.get(from);
    const name =
      around === undefined
        ? `own/${from.id}/${step.number}`
        : `within/${around.id}/${args.map((arg) => Number(arg === null)).join()}`;
    const own = this.#kindOf(name, {
      body: step.callee,
      frame: null,
      args,
      isAside,
      own: { call: around === undefined ? step : null, inside: around ?? from },
    });
    this.#within.set(own, around ?? own);
    return { kind: "a call makes a kind", site, makes: own, isOwn: true };
  }
}
