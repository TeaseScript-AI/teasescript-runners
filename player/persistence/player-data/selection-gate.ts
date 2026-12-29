import type { Entry, Refusal } from "./contract.js";

/**
 * What a frame lifetime may do to its Tease's kept selection (91351 on #5853, clause 3): for Start and Restart, until
 * their first keep commits, protect the selection the hallway offered at `revision`; else own the one at `revision`.
 */
export type SelectionAuthority =
  | { readonly kind: "protected"; readonly revision: number }
  | { readonly kind: "owned"; readonly revision: number };

/** A Continue owns the selection it restores; Start and Restart protect the one they replace. */
export const authorityOf = (entry: Entry, kept: number): SelectionAuthority => ({
  kind: entry === "continue" ? "owned" : "protected",
  revision: kept,
});

/** A write of the selection: a full keep from its first event, an append, or a discard. */
export type SelectionWrite = "start" | "append" | "discard";

/**
 * The one decision whether a lifetime, `begun` or not, may make `write` under `authority`, decided once the writes
 * before it settled: the kept revision its transaction must find, or its refusal. Before the begin, nothing is written;
 * a protected selection takes only a full keep, so that a capture's or a Stop's discard and an append leave it.
 */
export function admitWrite(
  begun: boolean,
  authority: SelectionAuthority,
  write: SelectionWrite,
): number | Refusal {
  if (!begun) return "declined";
  if (authority.kind === "protected" && write !== "start") return "stale";
  return authority.revision;
}

/** The authority once a write committed at `keptRevision`; a receipt sent again moves nothing back. */
export const afterCommit = (
  authority: SelectionAuthority,
  keptRevision: number,
): SelectionAuthority =>
  keptRevision > authority.revision ? { kind: "owned", revision: keptRevision } : authority;
