/**
 * Which places of a circle two kinds that come round put in dispute (ADR 0033, "Between two solves one step is taken"). Places
 * that take their kinds from each other bring each other what all of them get, so there two kinds come to places where no store
 * of their own clashes.
 */
import { addTo, partsOf } from "./circles.js";
import { fits } from "./fitting.js";
import { isOfCalls, type Node, type PlaceNode } from "./givers.js";
import type { Step } from "./graph.js";
import type { Offer, Offers } from "./offers.js";
import type { Tools } from "./tools.js";
import type { Place } from "./types.js";
import { isNull, isOpen, ITEM, saysKind, type Value, type Values } from "./values.js";

/** The kinds that a value has so many lists deep. */
export function kindsAt(values: Values, value: Value, level: number): Value {
  let own = value;
  for (let at = 0; at < level; at += 1) own = values.part(own, ITEM);
  return values.known(own);
}
/** The kinds of a value, of which any two numbers are one. */
export const familiesIn = ({ arms }: Value): readonly string[] =>
  arms.flatMap((arm) =>
    isOpen(arm) || !saysKind(arm) ? [] : [arm.kind === "fraction" ? "whole" : arm.kind],
  );

export class Disputes {
  readonly #tools: Tools;
  readonly #settledOf: (place: Place) => Value;
  /** Each node that a circle still goes through, with the first one of that circle. */
  readonly #circles = new Map<Node, Node>();
  /** The circles that go through a call. */
  readonly #ofCalls = new Set<Node>();
  /** What the stores bring to each place of a circle. */
  readonly #offersIn = new Map<
    Node,
    { readonly node: Node; readonly offers: readonly Offer[] }[]
  >();
  readonly #isNews = new Map<Node, Map<number, boolean>>();
  readonly #leadsOut = new Map<Node, boolean>();

  constructor(tools: Tools, settledOf: (place: Place) => Value, offers: Offers) {
    this.#tools = tools;
    this.#settledOf = settledOf;
    for (const [circle, cut] of this.#cutIn(offers)) {
      const own = tools.levels.circlesWithout(circle, cut);
      tools.looks(own.size + cut.size);
      for (const [node, first] of own) {
        this.#circles.set(node, first);
        if (isOfCalls(node)) this.#ofCalls.add(first);
      }
    }
    for (const [place, own] of offers) {
      const circle = this.circleOf(place);
      if (circle !== null) addTo(this.#offersIn, circle, { node: place.node, offers: own });
    }
  }
  circleOf({ node }: Place): Node | null {
    return this.#circles.get(node) ?? null;
  }
  /**
   * A settled place passes nothing new round, so a circle is cut there: where it is settled at each level of its lists, and in
   * every kind of call. A list that only perhaps fits goes in, and what it holds beside that still comes round.
   */
  #cutIn(offers: Offers): ReadonlyMap<number, ReadonlySet<Node>> {
    const { levels, values } = this.#tools;
    const isCut = new Map<number, Map<PlaceNode, boolean>>();
    for (const [place, own] of offers) {
      const circle = levels.circleOf(place.node);
      if (circle === null) continue;
      const nodes = isCut.get(circle) ?? new Map<PlaceNode, boolean>();
      isCut.set(circle, nodes);
      const settled = this.#settledOf(place);
      const passesNothing =
        this.#isSettled(settled) &&
        (values.lists(settled) === values.none ||
          own.every(({ value }) => fits(value, settled) === "always"));
      nodes.set(place.node, passesNothing && nodes.get(place.node) !== false);
    }
    return new Map(
      [...isCut].map(([circle, nodes]) => [
        circle,
        new Set([...nodes].flatMap(([node, is]) => (is ? [node] : []))),
      ]),
    );
  }
  /** (one that was given up is so for good too, and two kinds that meet there were told of there) */
  // DEPTH: a value is at most DEEPEST lists deep.
  #isSettled(type: Value): boolean {
    const { values } = this.#tools;
    if (type.arms.every(isNull)) return false;
    return values.lists(type) === values.none || this.#isSettled(values.part(type, ITEM));
  }
  /**
   * Whether two kinds that come round at a level are news to some place of the circle. They are not where the first store of each
   * place brings them all, and one of those comes from outside the circle: so a union that was there first is no dispute.
   */
  isNews(circle: Node, level: number): boolean {
    const known = this.#isNews.get(circle) ?? new Map<number, boolean>();
    this.#isNews.set(circle, known);
    const isNews =
      known.get(level) ?? !(this.#entersWhole(circle, level) || this.#isLedOut(circle));
    known.set(level, isNews);
    return isNews;
  }
  /** The stores that bring a kind at a level, each with its kinds there. */
  #bringing(
    offers: readonly Offer[],
    level: number,
  ): readonly { readonly offer: Offer; readonly kinds: ReadonlySet<string> }[] {
    this.#tools.looks(offers.length);
    return offers.flatMap((offer) => {
      const kinds = new Set(familiesIn(kindsAt(this.#tools.values, offer.value, level)));
      return kinds.size === 0 ? [] : [{ offer, kinds }];
    });
  }
  #entersWhole(circle: Node, level: number): boolean {
    const all = (this.#offersIn.get(circle) ?? []).map(({ offers }) =>
      this.#bringing(offers, level),
    );
    const firsts = all.flatMap((own) => own.slice(0, 1));
    const { size } = new Set(all.flatMap((own) => own.flatMap(({ kinds }) => [...kinds])));
    return (
      firsts.every(({ kinds }) => kinds.size === size) &&
      firsts.some(({ offer }) => this.#isFromOutside(offer, circle))
    );
  }
  #isFromOutside(offer: Offer, circle: Node): boolean {
    const from = giverOf(offer);
    return from !== null && this.#circles.get(from) !== circle;
  }
  /**
   * The same for a circle through the items of a list, where one place holds at its first level what another holds at its second: no
   * place gets another kind at any level than its first store there brings, and those first stores, followed back, lead out of the circle.
   * It is not asked of a circle with a call in it, where each kind of call shows a part of a parameter or a result.
   */
  #isLedOut(circle: Node): boolean {
    const known = this.#leadsOut.get(circle) ?? (!this.#ofCalls.has(circle) && this.#leads(circle));
    this.#leadsOut.set(circle, known);
    return known;
  }
  #leads(circle: Node): boolean {
    const firsts = new Map<Node, Set<Node>>();
    for (const { node, offers } of this.#offersIn.get(circle) ?? []) {
      const own = firsts.get(node) ?? new Set();
      firsts.set(node, own);
      for (let level = 0; ; level += 1) {
        const [first, ...others] = this.#bringing(offers, level);
        if (first === undefined) break;
        const isOther = (kind: string): boolean => !first.kinds.has(kind);
        if (others.some(({ kinds }) => [...kinds].some(isOther))) return false;
        const giver = giverOf(first.offer);
        if (giver !== null) own.add(giver);
      }
    }
    const { giversOf } = this.#tools.levels;
    const next = (node: Node): readonly Node[] =>
      [...(firsts.get(node) ?? giversOf(node))].filter((to) => this.#circles.get(to) === circle);
    return partsOf([...firsts.keys()], next).every(({ isCircle }) => !isCircle);
  }
}
/** What gives the value of a store; null for an argument, which is what all calls of that kind bring, also one from inside a circle. */
function giverOf({ step }: Offer): Step | null {
  return step?.kind === "store" || step?.kind === "return" ? step.value : step;
}
