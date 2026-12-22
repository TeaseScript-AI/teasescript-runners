import type { PlaceId, SourceSite } from "../../graph.js";
import type { Key } from "../definitions.js";
import type { Item } from "../items.js";

// The shapes the consumers' reaches and literal landings are made of.

/**
 * What reaches one level of a path below a key or a value (ADR 0021 rule 1.1): the literals standing there, whose
 * children bring the next level; the whole copies met on the way, this level's included, and the first of them; whether
 * a value on the way is neither a copy nor a literal (`other`: what it brings is unknown); how many values stand at this
 * level itself (`here`: at a property's level, its own contributions); the elements a key's adds bring one step below
 * (`added`); and the levels below, each made once (`below`), from its literals' children indexed by step.
 */
export interface Reach {
  readonly literals: readonly PlaceId[];
  readonly copies: number;
  readonly copy: PlaceId | null;
  readonly other: boolean;
  readonly here: number;
  readonly added: readonly PlaceId[];
  readonly next: Map<string, Reach>;
  children: Map<string, PlaceId[]> | null;
}

/** A level of a place's paths: what reaches it, its key, and the levels below by step. */
export interface KeyReach {
  readonly reach: Reach;
  readonly key: Key;
  readonly next: Map<string, KeyReach>;
}

/**
 * Where a literal lands: the place, the node above (a literal's own landing) and the step below it, the key path
 * made once when first asked, and the nodes below by step, so sibling literals at one step share one node.
 */
export interface Landing {
  readonly id: number;
  readonly place: PlaceId;
  readonly above: Landing | null;
  readonly step: string;
  path: readonly string[] | null;
  readonly below: Map<string, Landing>;
}

/** A mixed literal's question at a landing and a path below it, answered once for every element that asks it. */
export interface LandingQuestion {
  readonly path: readonly string[];
  readonly copiesOnly: boolean;
  first: SourceSite | null | undefined;
  into: string | null;
}

/** A member check's offending kind beside the default one: its item, its `on` words. */
export type Offending = readonly [Item, string];
