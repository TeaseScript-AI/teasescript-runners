import { PLAYER } from "../../../speaker-terms.js";
import { REASON, type Item } from "../items.js";
import type { SpeakerSet } from "./speaker-set.js";

/**
 * What the receiver of a property access may hold, by its items where it is read (V30 §37): `speakers`, every speaker
 * it may be, where it holds nothing else beside `null`; `open`, where it may hold a speaker the items do not name, a
 * speaker beside another kind, or, for a custom field, `player`; `none`, where it holds no speaker.
 */
export type Receiver =
  | { readonly kind: "speakers"; readonly speakers: SpeakerSet }
  | { readonly kind: "open" }
  | { readonly kind: "none" };

const OPEN: Receiver = Object.freeze({ kind: "open" });
const NONE: Receiver = Object.freeze({ kind: "none" });

/** `builtIn`: of a built-in field, which `player` has as every speaker does. */
export function receiverOf(items: readonly Item[], builtIn = false): Receiver {
  let speaker: Item | undefined;
  let other = false;
  let unknown = false;
  for (const item of items) {
    if (item.tag === "null" || item.tag === "empty") continue;
    if (item.tag === "speaker") speaker = item;
    // (a parameter of several calls, whose items the calls' arguments give beside this reason)
    else if (item.tag === "unknown" && item.reasons === REASON.deferred) continue;
    else {
      other = true;
      // (outside data too: the script can store a speaker into it)
      unknown ||= item.tag === "unknown";
    }
  }
  if (speaker === undefined) return unknown ? OPEN : NONE;
  const { speakers } = speaker;
  return other || speakers === undefined || (!builtIn && speakers.names.includes(PLAYER))
    ? OPEN
    : { kind: "speakers", speakers };
}
