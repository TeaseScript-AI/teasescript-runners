import { isRecord } from "../engine-bridge/argument-checks.js";
import type { BridgeRequest } from "../engine-bridge/protocol.js";
import { type RecordedReply, Unavailable } from "../persistence/debug-recording/recording-facts.js";
import { GROUP_KEY_KINDS } from "./debug-variables.js";

/*
 * Identities a restored runner numbers anew, compared as what they name, one to one over a span (#3040 comments 72929,
 * 73832): in `debugView`, each group key's scope or call (`GROUP_KEY_KINDS`), each variable's `scope`, and the request's
 * page and tree keys naming them; `debugTracing`'s trace ID. Every other number is compared exactly.
 */

/** The identity a numbered group key names. */
type Identity = NonNullable<(typeof GROUP_KEY_KINDS)[keyof typeof GROUP_KEY_KINDS]>;
/** Each numbered group key kind, with the identity its number names. */
const NUMBERED = new Map(
  Object.entries(GROUP_KEY_KINDS).flatMap(([kind, identity]): [string, Identity][] =>
    identity === null ? [] : [[kind, identity]],
  ),
);
/** A group key that names an identity: its kind and the identity's number, a canonical numeral. */
const GROUP = new RegExp(`^(${[...NUMBERED.keys()].join("|")}):(0|[1-9]\\d*)$`, "u");
/** A tree key that names a variable of a scope (`debugVariableTree`): the scope's number and the name. */
const TREE = /^variable:(0|[1-9]\d*):(.*)$/su;

/** The identity group key kind `kind`, one `GROUP` matched, names. */
function identityOf(kind: string): Identity {
  const identity = NUMBERED.get(kind);
  if (identity === undefined) throw new Error(`No group key kind ${kind} is numbered.`);
  return identity;
}

/** Identities of one kind over a span: each recorded one and the replay's, one to one, fixed where either first appears. */
export class OneToOne {
  readonly #replayedOf = new Map<number, number>();
  readonly #recordedOf = new Map<number, number>();

  /** Pairs recorded `recorded` with the replay's `replayed`; `false` where either has another partner. */
  pair(recorded: number, replayed: number): boolean {
    const partner = this.#replayedOf.get(recorded);
    const back = this.#recordedOf.get(replayed);
    if (partner === undefined && back === undefined) {
      this.#replayedOf.set(recorded, replayed);
      this.#recordedOf.set(replayed, recorded);
      return true;
    }
    return partner === replayed && back === recorded;
  }

  /** The replay's partner of recorded `recorded`, or `undefined` where none is paired yet. */
  replayedOf(recorded: number): number | undefined {
    return this.#replayedOf.get(recorded);
  }
}

/**
 * A span's identities in `debugView`: its scopes and its calls, each one to one. The producer numbers both from one
 * counter (`src/runtime/chain/variable-previews.ts`), so a number names one kind in each host.
 */
export class Identities {
  readonly scope = new OneToOne();
  readonly call = new OneToOne();
  readonly #kinds = {
    recorded: new Map<number, Identity>(),
    replayed: new Map<number, Identity>(),
  };

  /** Pairs `recorded` with the replay's `replayed` as `identity`; `false` where either has another partner or kind. */
  pair(identity: Identity, recorded: number, replayed: number): boolean {
    const { recorded: recordedKinds, replayed: replayedKinds } = this.#kinds;
    if ((recordedKinds.get(recorded) ?? identity) !== identity) return false;
    if ((replayedKinds.get(replayed) ?? identity) !== identity) return false;
    if (!this[identity].pair(recorded, replayed)) return false;
    recordedKinds.set(recorded, identity);
    replayedKinds.set(replayed, identity);
    return true;
  }
}

/** Ends the span at step row `ordinal` by its outcome. */
const refuse = (ordinal: number, message: string): never => {
  throw new Unavailable("outcome", ordinal, message);
};

/** The groups and variables a `debugView` result lists: its `variables`, read without trusting its shape. */
function groupsOf(result: unknown): readonly Record<string, unknown>[] {
  const groups = isRecord(result) ? result.variables : null;
  return Array.isArray(groups) ? groups.filter(isRecord) : [];
}
const variablesOf = (group: Record<string, unknown>): readonly Record<string, unknown>[] =>
  Array.isArray(group.variables) ? group.variables.filter(isRecord) : [];

/** Each scope and call the recorded `debugView` reply names, by group key or by a variable's scope. */
function identitiesNamed(reply: RecordedReply): Readonly<Record<Identity, ReadonlySet<number>>> {
  const named = { scope: new Set<number>(), call: new Set<number>() };
  if (!reply.ok) return named;
  for (const group of groupsOf(reply.result)) {
    const key = typeof group.key === "string" ? GROUP.exec(group.key) : null;
    if (key !== null && Number.isSafeInteger(Number(key[2])))
      named[identityOf(key[1]!)].add(Number(key[2]));
    for (const variable of variablesOf(group))
      if (Number.isSafeInteger(variable.scope)) named.scope.add(Number(variable.scope));
  }
  return named;
}

/**
 * The envelope of `debugView` request `envelope` as the replay sends it: each page or tree key that names a recorded
 * scope or call names the replay's one paired with it; one that named none in the recorded reply `receipt` names none
 * in the replay either. A key naming one the mapping does not hold yet that the recorded reply named ends the span.
 */
export function translatedRequest(
  envelope: BridgeRequest,
  receipt: RecordedReply,
  identities: Identities,
  ordinal: number,
): BridgeRequest {
  if (envelope.op !== "debugView" || !isRecord(envelope.args) || !isRecord(envelope.args.request))
    return envelope;
  const named = identitiesNamed(receipt);
  const frame = (identity: Identity, recorded: number): string => {
    const replayed = identities[identity].replayedOf(recorded);
    if (replayed !== undefined) return String(replayed);
    if (named[identity].has(recorded))
      return refuse(
        ordinal,
        `The view asks of ${identity} ${recorded}, which the replay has not met yet.`,
      );
    // A number no scope or call has in either host.
    return `none-${recorded}`;
  };
  const { request } = envelope.args;
  // A request the host's check admitted has its keys in records; another is left as it is, for that check to refuse.
  const renamed = (keys: Record<string, unknown>, rename: (key: string) => string) =>
    Object.fromEntries(Object.entries(keys).map(([key, value]) => [rename(key), value]));
  const group = (key: string): string => {
    const match = GROUP.exec(key);
    return match === null || !Number.isSafeInteger(Number(match[2]))
      ? key
      : `${match[1]}:${frame(identityOf(match[1]!), Number(match[2]))}`;
  };
  const tree = (key: string): string => {
    const match = TREE.exec(key);
    return match === null || !Number.isSafeInteger(Number(match[1]))
      ? key
      : `variable:${frame("scope", Number(match[1]))}:${match[2]}`;
  };
  const { variables, trees } = request;
  const pages = isRecord(variables) ? variables.pages : null;
  return {
    ...envelope,
    args: {
      ...envelope.args,
      request: {
        ...request,
        variables:
          isRecord(variables) && isRecord(pages)
            ? { ...variables, pages: renamed(pages, group) }
            : variables,
        trees: isRecord(trees) ? renamed(trees, tree) : trees,
      },
    },
  };
}

/**
 * The replay's `debugView` reply `replayed` in the recorded reply's numbering: each group key and variable scope paired
 * with the one at its place in `recorded`, then written as the recorded one. A pair that gives a scope or call a second
 * partner or kind ends the span; a place of another shape, or a number past the safe integers, is left as it is, for the
 * exact comparison to refuse.
 */
export function alignedReply(
  replayed: RecordedReply,
  recorded: RecordedReply,
  identities: Identities,
  ordinal: number,
): RecordedReply {
  if (!replayed.ok || !recorded.ok) return replayed;
  const theirs = groupsOf(recorded.result);
  const pair = (identity: Identity, from: number, to: number) => {
    if (!identities.pair(identity, from, to))
      refuse(
        ordinal,
        `The ${identity} ${from} of the recording and ${to} of the replay are paired with others.`,
      );
  };
  const result: unknown = replayed.result;
  if (!isRecord(result) || !Array.isArray(result.variables)) return replayed;
  const variables = result.variables.map((group: unknown, index) => {
    const their = theirs[index];
    if (!isRecord(group) || their === undefined) return group;
    const mine = typeof group.key === "string" ? GROUP.exec(group.key) : null;
    const recordedKey = typeof their.key === "string" ? GROUP.exec(their.key) : null;
    let key = group.key;
    if (
      mine !== null &&
      recordedKey !== null &&
      mine[1] === recordedKey[1] &&
      Number.isSafeInteger(Number(mine[2])) &&
      Number.isSafeInteger(Number(recordedKey[2]))
    ) {
      pair(identityOf(mine[1]!), Number(recordedKey[2]), Number(mine[2]));
      key = their.key;
    }
    const theirVariables = variablesOf(their);
    const listed = Array.isArray(group.variables)
      ? group.variables.map((variable: unknown, at) => {
          const recordedVariable = theirVariables[at];
          if (
            !isRecord(variable) ||
            !Number.isSafeInteger(variable.scope) ||
            !Number.isSafeInteger(recordedVariable?.scope)
          )
            return variable;
          pair("scope", Number(recordedVariable!.scope), Number(variable.scope));
          return { ...variable, scope: recordedVariable!.scope };
        })
      : group.variables;
    return { ...group, key, variables: listed };
  });
  return { ...replayed, result: { ...result, variables } };
}

/**
 * The replay's `debugTracing` reply `replayed` in the recorded reply's numbering: its trace's ID paired with the one
 * `recorded` names, then written as it. A pair that gives an ID a second partner ends the span; a `null` or another
 * shape is left as it is, for the exact comparison.
 */
export function alignedTrace(
  replayed: RecordedReply,
  recorded: RecordedReply,
  traces: OneToOne,
  ordinal: number,
): RecordedReply {
  if (!replayed.ok || !recorded.ok || !isRecord(replayed.result) || !isRecord(recorded.result))
    return replayed;
  const mine = replayed.result.traceId;
  const theirs = recorded.result.traceId;
  if (typeof mine !== "number" || typeof theirs !== "number") return replayed;
  if (!traces.pair(theirs, mine))
    refuse(
      ordinal,
      `Trace ${theirs} of the recording and trace ${mine} of the replay are paired with others.`,
    );
  return { ...replayed, result: { ...replayed.result, traceId: theirs } };
}

/**
 * `debugView`'s reply `reply` as the replay compares it (#3040 comments 73340, 73342): without the fields that show
 * the trace, a closed list: its identity, status, selection, `messages`, `image`, and each variable's `record` and
 * `rows`. Every other field stays, each group's key, label and total and each variable's name, scope, value and
 * truncation among them.
 */
export function comparedView(reply: RecordedReply): RecordedReply {
  if (!reply.ok || !isRecord(reply.result)) return reply;
  // Record `value` without the fields `keys` names.
  const without = (value: Record<string, unknown>, ...keys: string[]): Record<string, unknown> =>
    Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key)));
  const view = without(reply.result, "traceId", "status", "selected", "messages", "image");
  const { variables } = view;
  if (!Array.isArray(variables)) return { ...reply, result: view };
  // A place of another shape is left as it is, for the exact comparison to refuse.
  const groups = variables.map((group: unknown) => {
    if (!isRecord(group) || !Array.isArray(group.variables)) return group;
    const listed = group.variables.map((each: unknown) =>
      isRecord(each) ? without(each, "record", "rows") : each,
    );
    return { ...group, variables: listed };
  });
  return { ...reply, result: { ...view, variables: groups } };
}
