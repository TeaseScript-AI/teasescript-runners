import { type KnownName, nearestName } from "../../nearest-name.js";
import type { PlanSourceLocation } from "../../plan/model.js";
import type { NamesThere } from "../values/access-rules.js";
import { messageText } from "../values/text-length.js";

/** A name that a test or a read with a default asked for and that was not there (ADR 0021 rule 4.6). */
export interface MissingName {
  /** The package path of the file that asked. */
  readonly path: string;
  /** The line that asked, from 1. */
  readonly line: number;
  readonly name: string;
  /** The name that was there and looks like it (`nearestName`), or `null`. A long name is cut, both so that they differ. */
  readonly near: string | null;
  /** Whether `near` differs from `name` only in its spaces. */
  readonly onlySpaces: boolean;
}

/**
 * For the names kept of each play, those of the list that it last asked about, prepared: a script may ask for many new
 * names of one long list, such as the photos a player has seen.
 */
const lastAsked = new WeakMap<ReadonlyMap<string, MissingName>, KnownName[]>();

/** How many characters before the first difference two long names that begin alike are shown from. */
const LEAD = 20;

const spaceless = (text: string): string => text.replace(/\s+/gu, "");

/** `name` and `near` as a message quotes them (`messageText`), from a little before where they differ if cut alike. */
function shown(name: string, near: string): { readonly name: string; readonly near: string } {
  const cut = { name: messageText(name), near: messageText(near) };
  if (cut.name !== cut.near) return cut;
  let same = 0;
  while (name[same] === near[same]) same += 1;
  const from = (text: string): string =>
    `…${messageText(text.slice(same - LEAD).replace(/^[\uDC00-\uDFFF]/u, ""))}`;
  return { name: from(name), near: from(near) };
}

/**
 * Keeps in `kept`, by the place in the source, that the read at `span` of the file `path` missed `name` where only the
 * names `there` were, if any can look like it. Each read, and so each step of a tested path, is kept once, with the
 * first name it missed, however often it runs.
 */
export function keepMissingName(
  kept: Map<string, MissingName>,
  path: string,
  span: PlanSourceLocation,
  name: string,
  there: NamesThere | undefined,
): void {
  const read = `${span.so}-${span.eo} ${path}`;
  if (kept.has(read)) return;
  let prepared = lastAsked.get(kept);
  if (prepared === undefined) lastAsked.set(kept, (prepared = []));
  const near = (there && nearestName(name, there.keys(), undefined, prepared)) ?? null;
  const names = near === null ? { name: messageText(name), near } : shown(name, near);
  kept.set(
    read,
    Object.freeze({
      path,
      line: span.sl + 1,
      ...names,
      onlySpaces: near !== null && spaceless(name) === spaceless(near),
    }),
  );
}
