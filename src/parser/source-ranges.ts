import type { CommandName } from "../language-facts.js";
import type { SourceSpan } from "../source.js";

/**
 * Source offsets of a statement, from its first token to the line break, `}`, or end of file that ended it, or of the
 * inside of a statement block, from after its `{` to its `}` or the end of file.
 */
export interface StatementRange {
  readonly kind: "statement" | "block";
  readonly start: number;
  readonly end: number;
}

/**
 * Source offsets of a command's arguments, from the start of its name to the end of its last argument, and of the `{`
 * of its block of statements, when one follows them.
 */
export interface CommandRange {
  readonly kind: "command";
  readonly start: number;
  readonly end: number;
  readonly block: number | null;
}

/**
 * The place behind a `,` that separates the parts of a command: source offsets from that `,` to the token after it, line
 * breaks between them included.
 */
export interface CommandComma {
  readonly kind: "comma";
  readonly start: number;
  readonly end: number;
  readonly command: CommandName;
  /** The name of the command that takes what is written there. */
  readonly range: SourceSpan;
  /** What may still be written there, in the order of the command's parameters; empty where it takes nothing more. */
  readonly next: readonly string[];
  /** The part of `next` that is a value without a name, or `null` where every one has a name. */
  readonly value: string | null;
}

/** The place behind a `,` after a choice failed: nothing was read there, so nobody knows whose it is (see `CommandComma`). */
export interface UnreadComma {
  readonly kind: "unread";
  readonly start: number;
  readonly end: number;
}

/** A command that ends before the `,` at `start` but would take one of `names`, or any name, written behind it. */
export interface NameTaker {
  readonly kind: "nameTaker";
  readonly start: number;
  readonly names: readonly string[] | "any";
}

/**
 * The statement ranges from `from` up to `to` in `list`, which only grows. A parser that reuses a part lists its
 * segment rather than a copy of its ranges, so a part nested in others is not copied into each of them.
 */
export interface Segment<T> {
  readonly list: readonly (T | Segment<T>)[];
  readonly from: number;
  readonly to: number;
}

export type RangeEntry = StatementRange | CommandRange | CommandComma | UnreadComma | NameTaker;

export type RangeSegment = Segment<RangeEntry>;

/**
 * What `entries` lists (`Parser.statementRanges`), with that of each part taken over (see `Parser.parseOnce`), read once
 * without recursion.
 */
export function rangesIn(entries: RangeSegment["list"]): {
  readonly statements: readonly StatementRange[];
  readonly commands: readonly CommandRange[];
  readonly commas: ReadonlyMap<number, CommandComma | UnreadComma>;
} {
  const statements: StatementRange[] = [];
  const commands: CommandRange[] = [];
  const commas = new Map<number, CommandComma>();
  const unread: UnreadComma[] = [];
  const takers: NameTaker[] = [];
  const pending: RangeSegment[] = [{ list: entries, from: 0, to: entries.length }];
  for (let segment = pending.pop(); segment !== undefined; segment = pending.pop()) {
    for (let index = segment.from; index < segment.to; index += 1) {
      const entry = segment.list[index]!;
      if ("list" in entry) pending.push(entry);
      else if (entry.kind === "command") commands.push(entry);
      else if (entry.kind === "comma") commas.set(entry.start, entry);
      else if (entry.kind === "unread") unread.push(entry);
      else if (entry.kind === "nameTaker") takers.push(entry);
      else statements.push(entry);
    }
  }
  for (const { start, names } of takers) {
    const comma = commas.get(start);
    if (comma === undefined) continue;
    const next = comma.next.filter(
      (part) => part === comma.value || (names !== "any" && !names.includes(part)),
    );
    commas.set(start, Object.freeze({ ...comma, next }));
  }
  // A command that did read what stands before a `,` knows it, whatever another one skipped there.
  const all = new Map<number, CommandComma | UnreadComma>(commas);
  for (const comma of unread) if (!commas.has(comma.start)) all.set(comma.start, comma);
  return { statements, commands, commas: all };
}
