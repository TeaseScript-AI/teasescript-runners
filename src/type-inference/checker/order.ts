/**
 * Which of two goes first: the one comparison for stores, places and kinds of call (ADR 0033, "Which of two goes first"). First
 * the words that a creator expects, by the text. Only two for which those are alike are held against each other by what they are:
 * by the words that keep them apart here, so two that are not the same are never alike. That says nothing of which one is
 * right. It gives the same answer whatever was worked out first.
 */
import { compare } from "./choices.js";
import type { PlaceNode } from "./givers.js";
import type { Body } from "./graph.js";
import type { Kind } from "./kinds.js";
import type { Offer } from "./offers.js";
import type { Notes } from "./record.js";
import type { Tools } from "./tools.js";
import type { Place } from "./types.js";

/** The store that may settle a place. */
export interface PlaceStore {
  readonly place: Place;
  readonly by: Offer;
  /**
   * Whether it is the first that came there before any place was opened, and whether a play brought it then. Now a call can end at
   * a value that is held back, and what stands behind it only looks as if it stood behind a mistake.
   */
  readonly isFirst: boolean;
  readonly wasPlayed: boolean;
}
/** What makes a kind: a call, or a line that shows a block, in one kind of the body where it stands. */
interface Maker {
  readonly file: number;
  readonly at: number;
  /** Null for a kind that begins by itself. */
  readonly from: Kind | null;
}
type Ranks = ReadonlyMap<Kind, number>;

export class Order {
  readonly #tools: Tools;
  readonly #records: readonly ReadonlyMap<Kind, Notes>[];
  readonly #uncalled: ReadonlyMap<Body, Kind>;
  #ranks: Ranks | null = null;

  /** `records` are what one solve found of each kind, and `uncalled` the kinds that stand for the functions which no live code calls. */
  constructor(
    tools: Tools,
    records: readonly ReadonlyMap<Kind, Notes>[],
    uncalled: ReadonlyMap<Body, Kind>,
  ) {
    this.#tools = tools;
    this.#records = records;
    this.#uncalled = uncalled;
  }

  /** Two stores of one place. A store that a play brings goes before the same one past a line where the script stops. */
  readonly stores = (a: Offer, b: Offer): number =>
    compare(a.at, b.at) ||
    compare(a.step?.number ?? -1, b.step?.number ?? -1) ||
    this.kinds(a.by, b.by) ||
    this.#tools.choices.compareWays(a.apart, b.apart) ||
    Number(b.isPlayed) - Number(a.isPlayed);

  /** The stores that may settle two places. */
  readonly places = (a: PlaceStore, b: PlaceStore): number =>
    Number(b.isFirst) - Number(a.isFirst) ||
    Number(b.wasPlayed) - Number(a.wasPlayed) ||
    compare(a.by.inText, b.by.inText) ||
    this.kinds(a.by.by, b.by.by) ||
    compareKeys(this.#keyOf(a.place.node), this.#keyOf(b.place.node)) ||
    this.kinds(a.place.owner, b.place.owner) ||
    this.#tools.choices.compareWays(a.place.apart, b.place.apart);
  /** What has the type: a variable, a written list, a result, each by the text. */
  #keyOf(node: PlaceNode): Key {
    if (node.kind === "variable") return [0, this.#tools.script.variables.indexOf(node)];
    if (node.kind === "list") return [1, node.body.file, node.at, node.number];
    return [2, node.file, startOf(node)];
  }

  /** A kind that this solve did not find goes behind those that it did. */
  readonly kinds = (a: Kind, b: Kind): number => {
    if (a === b) return 0;
    this.#ranks ??= this.#ranked();
    const [first, second] = [this.#ranks.get(a), this.#ranks.get(b)];
    return compare(first ?? Infinity, second ?? Infinity) || this.#byName(a, b);
  };
  /**
   * By what a kind is kept under (`naming.ts`): its body, whether it may run, the call that got it a name of its own or what the
   * calls leave out that share it, or else what it brings, and then the same of the kind in which it stands, all the way in.
   */
  #byName(first: Kind, second: Kind): number {
    let [a, b]: (Kind | null)[] = [first, second];
    while (a && b && a !== b) {
      const order = compareKeys(this.#nameOf(a), this.#nameOf(b));
      if (order !== 0) return order;
      [a, b] = [a, b].map(({ frame, own }) => frame ?? own?.inside ?? null);
    }
    return 0;
  }
  #nameOf({ body, isAside, own, args }: Kind): Key {
    const { showing } = this.#tools;
    const name: Key = [body.file, startOf(body), Number(isAside)];
    if (own === null)
      return [...name, 0, ...args.map((arg) => (arg === null ? "" : showing.spelled(arg)))];
    if (own.call !== null) return [...name, 1, own.call.number];
    return [...name, 2, ...args.map((arg) => Number(arg !== null))];
  }

  /**
   * A number for each kind that something makes, by the text. First by the first place that makes it, and of two that one line
   * makes, where it runs and where it cannot, the one that may run. Then by the kind in which that place stands, one call further
   * out each time. Then by all the places: a function that calls itself is made first by the line inside it, whatever it was
   * called with, and only the calls outside tell its kinds apart.
   */
  #ranked(): Ranks {
    const tools = this.#tools;
    const makers = this.#makers();
    const parts = new Parts([...makers.keys()]);
    const rankOf = ({ from }: Maker, ranks: Ranks): number =>
      from === null ? -1 : (ranks.get(from) ?? Infinity);
    parts.partsOnce((kind) => {
      const { file, at } = makers.get(kind)![0]!;
      return [file, at, Number(kind.isAside)];
    });
    parts.parts((kind, ranks) => {
      const all = makers.get(kind)!;
      tools.looks(all.length, kind);
      const first = all.filter(({ file, at }) => file === all[0]!.file && at === all[0]!.at);
      return [first.reduce((least, own) => Math.min(least, rankOf(own, ranks)), Infinity)];
    });
    parts.parts((kind, ranks) => {
      const all = makers.get(kind)!;
      tools.looks(all.length, kind);
      return all
        .map((own) => [own.file, own.at, rankOf(own, ranks)])
        .sort(compareKeys)
        .flat();
    });
    return parts.ranks;
  }
  /**
   * What makes each kind, in the order of the text. The file begins by itself before all lines, and a function that no live code
   * calls at its name, whatever dead code calls it.
   */
  #makers(): ReadonlyMap<Kind, readonly Maker[]> {
    const all = new Map<Kind, Map<string, Maker>>();
    const makes = (kind: Kind, own: Maker): void => {
      const makers = all.get(kind) ?? new Map<string, Maker>();
      all.set(kind, makers.set(`${own.at}/${own.from?.id}`, own));
    };
    const begins = (kind: Kind): void =>
      makes(kind, { file: kind.body.file, at: startOf(kind.body), from: null });
    for (const kind of this.#uncalled.values()) begins(kind);
    for (const record of this.#records)
      for (const [from, { runs }] of record) {
        if (from.body.kind === "file") begins(from);
        for (const [{ at }, kinds] of runs)
          for (const kind of kinds) makes(kind, { file: from.body.file, at, from });
      }
    return new Map(
      [...all].map(([kind, makers]) => [
        kind,
        [...makers.values()].sort((a, b) => compare(a.file, b.file) || compare(a.at, b.at)),
      ]),
    );
  }
}
/** Where a body stands: the file before all others. */
const startOf = ({ node }: Body): number => node?.span.start.offset ?? -1;

type Key = readonly (number | string)[];
/** The kinds in an order that gets finer: those that nothing told apart so far stand together, under one number. */
class Parts {
  #ranks: Map<Kind, number>;
  /** Those that stand together, by their number, where there is more than one. */
  #together: Map<number, readonly Kind[]>;

  constructor(kinds: readonly Kind[]) {
    this.#ranks = new Map(kinds.map((kind) => [kind, 0]));
    this.#together = new Map(kinds.length > 1 ? [[0, kinds]] : []);
  }
  get ranks(): Ranks {
    return this.#ranks;
  }
  /** Parts those that stand together by a further key. Tells whether that parted any. */
  partsOnce(keyOf: (kind: Kind, ranks: Ranks) => Key): boolean {
    const was = this.#ranks;
    const ranks = new Map(was);
    const together = new Map<number, readonly Kind[]>();
    let isMore = false;
    for (const [rank, kinds] of this.#together) {
      const keys = new Map(kinds.map((kind) => [kind, keyOf(kind, was)]));
      const sorted = [...kinds].sort((a, b) => compareKeys(keys.get(a)!, keys.get(b)!));
      for (let i = 0; i < sorted.length;) {
        let next = i + 1;
        while (
          next < sorted.length &&
          compareKeys(keys.get(sorted[i]!)!, keys.get(sorted[next]!)!) === 0
        )
          next += 1;
        const own = sorted.slice(i, next);
        for (const kind of own) ranks.set(kind, rank + i);
        if (own.length > 1) together.set(rank + i, own);
        isMore ||= own.length < kinds.length;
        i = next;
      }
    }
    this.#ranks = ranks;
    this.#together = together;
    return isMore;
  }
  parts(keyOf: (kind: Kind, ranks: Ranks) => Key): void {
    while (this.partsOnce(keyOf));
  }
}
function compareKeys(a: Key, b: Key): number {
  for (const [i, own] of a.entries()) {
    const other = b[i];
    if (other === undefined) return 1;
    const order = compare(own, other);
    if (order !== 0) return order;
  }
  return a.length - b.length;
}
