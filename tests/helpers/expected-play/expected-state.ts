import { isDeepStrictEqual } from "node:util";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { PERSON_FIELDS } from "../../../src/speaker-terms.js";
import type { PlainData } from "../generated-play/record.js";
import type { PlayTrace } from "./trace.js";

// A play's state against the row's statement of it (`trace.ts` gives the trace): the stores a row states at its end, by
// name (`wrongStores`), or the whole state from its start to its end, each store a row does not state being its
// inputs' (`wrongState`).

/**
 * The stores a row states at its play's end, each by name and compared whole: the root activation's variables (main's,
 * or after a `goto` to a file that file's), the globals, each speaker's properties, the script's storage by key and
 * whether it is persistent, and the messages a handle reaches, in id order (`docs/runtime/INTERACTIONS.md`, "Message
 * handles"). A store the row does not state is not compared.
 */
export interface Stores {
  readonly variables?: Readonly<Record<string, unknown>>;
  readonly globals?: Readonly<Record<string, unknown>>;
  readonly speakers?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly storage?: Readonly<Record<string, unknown>>;
  readonly persistent?: boolean;
  readonly messages?: readonly unknown[];
}

/**
 * `value` with each speaker reference in it by its identifier where its `speakerId` is that of the speaker `ids` gives
 * the identifier, the id being the session's as a speaker's own `id` is (`STATE`); any other reference as it is.
 */
function referenced(value: PlainData, ids: () => ReadonlyMap<number, string>): PlainData {
  if (Array.isArray(value)) return value.map((item) => referenced(item, ids));
  if (value === null || typeof value !== "object") return value;
  const { kind, speakerId, identifier, ...rest } = value;
  if (
    kind === "speakerReference" &&
    Object.keys(rest).length === 0 &&
    typeof speakerId === "number" &&
    typeof identifier === "string" &&
    ids().get(speakerId) === identifier
  )
    return { kind, identifier };
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, referenced(item, ids)]),
  );
}

/** `entries` as a record by `key`; a key the store holds twice throws. */
function keyed<T, V>(
  store: string,
  entries: readonly T[],
  key: (entry: T) => string,
  value: (entry: T) => V,
) {
  const record = new Map<string, V>();
  for (const entry of entries) {
    const name = key(entry);
    if (record.has(name)) throw new Error(`${store} holds ${name} twice`);
    record.set(name, value(entry));
  }
  return Object.fromEntries(record);
}

/** A projected entry of a store by name: a binding, a global or a speaker's property. */
interface Named {
  readonly name: string;
  readonly value: PlainData;
}

/** A projected speaker, as `STATE` places it. */
interface Speaker {
  readonly id: number;
  readonly identifier: string;
  readonly properties: readonly Named[];
}

/** A projected state, as `projectRecord` gives it: each store a field. */
type Record_ = { readonly [field: string]: unknown };

/** `data`, a projected state. */
function stateOf(data: PlainData): Record_ {
  // EVIDENCE: invariant: `check` placed each state as `STATE`, an object with its stores, status and failure.
  return data as Record_;
}

/** The person fields in the profile's order: the named ones, the terms, the name lists (`docs/runtime/VALUES-AND-STORAGE.md`). */
const PROFILE_ORDER = [...PERSON_FIELDS];

/**
 * The stores of `state`, each read by name as `Stores` states it, and the profile; `variables`, the root bindings, or
 * `null` where the play has none. Each list `STATE` places is read where it is asked for; a state without it fails by
 * the store's name.
 */
function storesOf(state: Record_, variables: PlainData) {
  const listed = <T>(store: string, field: string): readonly T[] => {
    const list = state[field];
    if (!Array.isArray(list)) throw new Error(`${store}: the state holds no ${field} list`);
    // EVIDENCE: invariant: `check` placed `field` as a list of the entries `STATE` gives it, which `T` names.
    return list as readonly T[];
  };
  let ids: ReadonlyMap<number, string> | undefined;
  const speakerIds = () =>
    (ids ??= new Map(
      listed<Speaker>("speakers", "speakers").map(({ id, identifier }) => [id, identifier]),
    ));
  const byName = (store: string, entries: readonly Named[]) =>
    keyed(
      store,
      entries,
      ({ name }) => name,
      ({ value }) => referenced(value, speakerIds),
    );
  const held: unknown = variables ?? [];
  // EVIDENCE: invariant: `projectRecord` projects the root bindings as a list of `{ name, value }`.
  const bindings = held as readonly Named[];
  const storage = () =>
    listed<{ readonly key: string; readonly value: PlainData }>("storage", "scriptStorage");
  return {
    variables: () => byName("variables", bindings),
    globals: () => byName("globals", listed<Named>("globals", "globals")),
    speakers: () =>
      keyed(
        "speakers",
        listed<Speaker>("speakers", "speakers"),
        ({ identifier }) => identifier,
        ({ identifier, properties }) => byName(`speaker ${identifier}`, properties),
      ),
    storage: () =>
      keyed(
        "storage",
        storage(),
        ({ key }) => key,
        ({ value }) => referenced(value, speakerIds),
      ),
    storageKeys: () => storage().map(({ key }) => key),
    persistent: () => state.scriptStoragePersistent,
    messages: () => listed<PlainData>("messages", "liveMessages"),
    profile: () => byName("profile", listed<Named>("profile", "playerProfile")),
  };
}

/**
 * Where a store `stores` states is not the one at `trace`'s end, a message saying so; else `null`. Only the stated
 * stores are read, and the speakers where a stated store's value holds a speaker reference.
 */
export function wrongStores(trace: PlayTrace, stores: Stores): string | null {
  if (stores.variables !== undefined && trace.variables === null)
    throw new Error("a continued play has no root variables: state them on a plain play");
  // EVIDENCE: invariant: `check` placed `state` as `STATE`, an object with its stores.
  const got = storesOf((trace.operations.at(-1)?.state ?? trace.start) as Record_, trace.variables);
  for (const store of [
    "variables",
    "globals",
    "speakers",
    "storage",
    "persistent",
    "messages",
  ] as const) {
    const wanted = stores[store];
    if (wanted === undefined) continue;
    const value = got[store]();
    if (!isDeepStrictEqual(value, wanted))
      return `${store} ${JSON.stringify(value)}, not ${JSON.stringify(wanted)}`;
  }
  return null;
}

/** How a play ran: as it is, or saved and continued at each stop (`Continuation`), restored or forked. */
export type Way = "plain" | "restored" | "forked";

/**
 * What a row states of its play's state, beside its lines: how it ran, its stores at the end, and, for a play of several
 * operations, its storage after each. A store it does not state is the one its inputs give (`wrongState`).
 */
export interface State extends Stores {
  readonly way: Way;
  readonly profile?: Readonly<Record<string, unknown>>;
  /** The storage by key after each operation, a play of several operations' (`acknowledged`). */
  readonly views?: readonly Readonly<Record<string, unknown>>[];
}

/** A stored list of `items`, as a store holds it. */
export const list = (...items: readonly unknown[]) => ({ kind: "list", items });
/** A stored set of `items`, in its order. */
export const set = (...items: readonly unknown[]) => ({ kind: "set", items });
/** A stored dict of `entries`, each a key and its value, in their order. */
export const dict = (...entries: readonly (readonly [key: string, value: unknown])[]) => ({
  kind: "dict",
  entries: entries.map(([key, value]) => ({ key, value })),
});
/** A stored object of `properties`, in their order. */
export const object = (properties: Readonly<Record<string, unknown>>) => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});
/** A reference to the speaker `identifier`, as a store holds it once read (`referenced`). */
export const speaker = (identifier: string) => ({ kind: "speakerReference", identifier });

/**
 * The storage after each operation of a play of a run, then for each of `completions` its completion and the run after
 * it (`answered`): `start`, changed by each write the host `stored` at its completion, a `null` value deleting its key,
 * never by a `failed` one, nor by a completion of another action, `null` (`docs/runtime/VALUES-AND-STORAGE.md`).
 */
export function acknowledged(
  start: Readonly<Record<string, unknown>>,
  completions: readonly (
    readonly [outcome: "stored" | "failed", key: string, value: unknown] | null
  )[],
): Readonly<Record<string, unknown>>[] {
  const views = [start];
  let view = start;
  for (const completion of completions) {
    if (completion !== null && completion[0] === "stored") {
      const [, key, value] = completion;
      const { [key]: _removed, ...rest } = view;
      view = value === null ? rest : { ...rest, [key]: value };
    }
    views.push(view, view);
  }
  return views;
}

/** Each store of a state, as a row states it. */
interface Whole {
  readonly variables: Readonly<Record<string, unknown>>;
  readonly globals: Readonly<Record<string, unknown>>;
  readonly speakers: Readonly<Record<string, unknown>>;
  readonly storage: Readonly<Record<string, unknown>>;
  readonly persistent: boolean;
  readonly messages: readonly unknown[];
  readonly profile: Readonly<Record<string, unknown>>;
}

/**
 * The stores `fresh` gives a session at its start, which a store a row does not state keeps to its end: no variables,
 * the host's globals in their order, no speakers, the storage, the persistence flag (`false` without one), no messages,
 * and the profile, each name list as a list (`docs/runtime/VALUES-AND-STORAGE.md`).
 */
function inputs(fresh: FreshRuntimeOptions): Whole {
  return {
    variables: {},
    globals: { ...fresh.globals },
    speakers: {},
    storage: Object.fromEntries((fresh.scriptStorage ?? []).map(({ key, value }) => [key, value])),
    persistent: fresh.persistentScriptStorage ?? false,
    messages: [],
    profile: Object.fromEntries(
      Object.entries(fresh.playerProfile ?? {}).map(([name, value]) => [
        name,
        typeof value === "string" ? value : list(...value),
      ]),
    ),
  };
}

/**
 * The ordered stores and their orders: storage by UTF-16 key, globals and each speaker's properties as `wanted` states
 * them, the profile as documented (`PROFILE_ORDER`).
 */
function wrongOrder(got: ReturnType<typeof storesOf>, wanted: Whole): string | null {
  const keys = got.storageKeys();
  if (keys.some((key, at) => at > 0 && !(keys[at - 1]! < key)))
    return `storage in the order ${JSON.stringify(keys)}, not by key`;
  const names = Object.keys(got.globals());
  if (!isDeepStrictEqual(names, Object.keys(wanted.globals)))
    return `globals in the order ${JSON.stringify(names)}, not ${JSON.stringify(Object.keys(wanted.globals))}`;
  for (const [identifier, properties] of Object.entries(got.speakers())) {
    // EVIDENCE: invariant: `wrongWhole` found `got`'s speakers equal to `wanted`'s, each a record of its properties.
    const stated = Object.keys(wanted.speakers[identifier] as Readonly<Record<string, unknown>>);
    if (!isDeepStrictEqual(Object.keys(properties), stated))
      return `speaker ${identifier}'s properties in the order ${JSON.stringify(Object.keys(properties))}, not ${JSON.stringify(stated)}`;
  }
  const profile = Object.keys(got.profile()).map((name) => PROFILE_ORDER.indexOf(name));
  if (profile.some((rank, at) => rank === -1 || (at > 0 && profile[at - 1]! >= rank)))
    return `profile in the order ${JSON.stringify(Object.keys(got.profile()))}, not the documented one`;
  return null;
}

/** Where `got`'s stores are not `wanted`'s, each compared whole and in its order, a message saying so; else `null`. */
function wrongWhole(
  got: ReturnType<typeof storesOf>,
  wanted: Whole,
  stores: readonly (keyof Whole)[],
): string | null {
  for (const store of stores) {
    const value = got[store]();
    if (!isDeepStrictEqual(value, wanted[store]))
      return `${store} ${JSON.stringify(value)}, not ${JSON.stringify(wanted[store])}`;
  }
  return wrongOrder(got, wanted);
}

/**
 * Where `trace` is not the play `state` states, a message saying so; else `null`. Its ending and failure are its last
 * state's; it has root variables exactly on a plain way; its start holds the stores its inputs give; at its end each
 * store is the one `state` states, or else its input's, compared whole and in its documented order; and after each of
 * several operations its storage is `state.views`' and every other store but the variables its end's.
 */
export function wrongState(trace: PlayTrace, state: State): string | null {
  const states = trace.operations.map((each) => stateOf(each.state));
  const last = states.at(-1) ?? stateOf(trace.start);
  const status = last.status === "halted" || last.status === "failed" ? last.status : "running";
  if (trace.ending !== status)
    return `ending ${trace.ending}, where the last state is ${String(last.status)}`;
  // EVIDENCE: invariant: `check` placed `failure` as `null` or an object with its code and message.
  const failure = last.failure as Record_ | null;
  const failed = failure === null ? null : { code: failure.code, message: failure.message };
  if (!isDeepStrictEqual(trace.failure, failed))
    return `failure ${JSON.stringify(trace.failure)}, not the last state's ${JSON.stringify(failed)}`;
  if ((trace.variables === null) !== (state.way !== "plain"))
    return `variables ${JSON.stringify(trace.variables)} on a ${state.way} play`;
  const given = inputs(trace.fresh);
  const start = wrongWhole(storesOf(stateOf(trace.start), null), given, [
    "globals",
    "speakers",
    "storage",
    "persistent",
    "messages",
    "profile",
  ]);
  if (start !== null) return `at the start, ${start}`;
  const wanted: Whole = {
    variables: state.variables ?? given.variables,
    globals: state.globals ?? given.globals,
    speakers: state.speakers ?? given.speakers,
    storage: state.storage ?? given.storage,
    persistent: state.persistent ?? given.persistent,
    messages: state.messages ?? given.messages,
    profile: state.profile ?? given.profile,
  };
  const end = wrongWhole(storesOf(last, trace.variables), wanted, [
    ...(state.way === "plain" ? (["variables"] as const) : []),
    "globals",
    "speakers",
    "storage",
    "persistent",
    "messages",
    "profile",
  ]);
  if (end !== null) return `at the end, ${end}`;
  if (states.length < 2) {
    if (state.views !== undefined)
      throw new Error("a play of one operation states its storage at its end");
    return null;
  }
  if (state.views?.length !== states.length)
    throw new Error(`a play of ${states.length} operations states its storage after each`);
  for (const [at, each] of states.entries()) {
    const after = wrongWhole(storesOf(each, null), { ...wanted, storage: state.views[at]! }, [
      "globals",
      "speakers",
      "storage",
      "persistent",
      "messages",
      "profile",
    ]);
    if (after !== null) return `after operation ${at}, ${after}`;
  }
  return null;
}
