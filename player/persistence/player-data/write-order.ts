/**
 * The data a write changes or selects, read from its checked request as it arrives: the kept session, a saved value's
 * key, the files a keep or saved value names, or the file a stage or release changes. Two writes conflict on the
 * session, value key or operation id, or when one changes a file the other changes or selects (docs/DATA-AND-API.md
 * "The parent's port"). A Clear claims every saved value (`values`); an import is the parent's own transaction.
 */
export interface Claims {
  readonly operationId: string;
  readonly session: boolean;
  readonly values: boolean;
  readonly valueKey: string | null;
  readonly selects: readonly string[];
  readonly file: string | null;
}

export const claims = (
  operationId: string,
  part: Partial<Omit<Claims, "operationId">>,
): Claims => ({
  operationId,
  session: false,
  values: false,
  valueKey: null,
  selects: [],
  file: null,
  ...part,
});

interface Write {
  readonly claims: Claims;
  readonly ended: Promise<void>;
}

const at = (index: ReadonlyMap<string, ReadonlySet<Write>>, key: string): Iterable<Write> =>
  index.get(key) ?? [];

function put(index: Map<string, Set<Write>>, key: string, write: Write) {
  const writes = index.get(key) ?? new Set<Write>();
  index.set(key, writes.add(write));
}

function drop(index: Map<string, Set<Write>>, key: string, write: Write) {
  const writes = index.get(key);
  writes?.delete(write);
  if (writes?.size === 0) index.delete(key);
}

async function endsOf(writes: Iterable<Write>): Promise<void> {
  await Promise.all([...writes].map((write) => write.ended));
}

/**
 * One port's writes not yet ended, indexed by what they claim, so that each arrival and each end costs the claims of
 * its own write and the writes it follows, never the unrelated ones waiting.
 */
export class PendingWrites {
  readonly #all = new Set<Write>();
  readonly #session = new Set<Write>();
  readonly #operations = new Map<string, Set<Write>>();
  readonly #valueKeys = new Map<string, Set<Write>>();
  /** By the file a stage or release changes. */
  readonly #changing = new Map<string, Set<Write>>();
  /** By each file a keep or saved value names. */
  readonly #selecting = new Map<string, Set<Write>>();
  /** The writes that replace every saved value. */
  readonly #wholeValues = new Set<Write>();
  /** The writes to saved values or to which files are visible, which a values read follows. */
  readonly #visibility = new Set<Write>();

  /** The ends of the earlier writes one claiming `claims` conflicts with: design report 75559's 25 cells. */
  before({ operationId, session, values, valueKey, selects, file }: Claims): Promise<void> {
    const found = new Set(at(this.#operations, operationId));
    const add = (writes: Iterable<Write>) => {
      for (const write of writes) found.add(write);
    };
    if (session) add(this.#session);
    if (values || valueKey !== null) add(this.#wholeValues);
    if (values) for (const writes of this.#valueKeys.values()) add(writes);
    if (valueKey !== null) add(at(this.#valueKeys, valueKey));
    if (file !== null) {
      add(at(this.#changing, file));
      add(at(this.#selecting, file));
    }
    for (const reference of selects) add(at(this.#changing, reference));
    return endsOf(found);
  }

  /** Registers a write claiming `claims`; the function it gives ends it. */
  add(claims: Claims): () => void {
    let resolve = () => {};
    const write: Write = { claims, ended: new Promise<void>((done) => (resolve = done)) };
    const { operationId, session, values, valueKey, selects, file } = claims;
    this.#all.add(write);
    put(this.#operations, operationId, write);
    if (session) this.#session.add(write);
    if (values) this.#wholeValues.add(write);
    if (valueKey !== null) put(this.#valueKeys, valueKey, write);
    if (file !== null) put(this.#changing, file, write);
    for (const reference of selects) put(this.#selecting, reference, write);
    if (values || valueKey !== null || file !== null || selects.length > 0)
      this.#visibility.add(write);
    return () => {
      this.#all.delete(write);
      drop(this.#operations, operationId, write);
      this.#session.delete(write);
      this.#wholeValues.delete(write);
      if (valueKey !== null) drop(this.#valueKeys, valueKey, write);
      if (file !== null) drop(this.#changing, file, write);
      for (const reference of selects) drop(this.#selecting, reference, write);
      this.#visibility.delete(write);
      resolve();
    };
  }

  /** The ends a session read follows. */
  session(): Promise<void> {
    return endsOf(this.#session);
  }

  /** The ends a values read follows. */
  visibility(): Promise<void> {
    return endsOf(this.#visibility);
  }

  /** The ends a read of the file `reference` follows. */
  file(reference: string): Promise<void> {
    return endsOf([...at(this.#changing, reference), ...at(this.#selecting, reference)]);
  }

  /** The ends of every write now pending. */
  all(): Promise<void> {
    return endsOf(this.#all);
  }
}
