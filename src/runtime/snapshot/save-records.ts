import type { NativeValue } from "../native/values/native-value.js";
import type { SerializableRuntimeValue } from "../../values/value-shapes.js";
import { readSaveValue, writeSaveValue } from "./save-values.js";

// The records of a save: shared scopes and activations. In life a record is an object with no number, recognised by a
// brand only this module gives. A save numbers each kind of record by its first mention, through one map that every
// referrer uses, so two references to one object get one number and two records with equal contents get two. Reading
// creates one object per saved record, and every referrer that names its number gets that object.

/** A shared scope's record: its bound variables, in the order a save writes them. */
export interface ScopeRecord {
  readonly bindings: Map<string, NativeValue>;
}

/** A file's activation record: its file, its entry place, and its bound variables in the order a save writes them. */
export interface ActivationRecord {
  readonly file: number;
  entry: number;
  readonly bindings: Map<string, NativeValue>;
}

/** A record's bound variable as a save holds it. */
export interface SavedBinding {
  readonly name: string;
  readonly value: SerializableRuntimeValue;
}

export interface SavedScope {
  readonly bindings: readonly SavedBinding[];
}

export interface SavedActivation {
  readonly file: number;
  readonly entry: number;
  readonly bindings: readonly SavedBinding[];
}

const SCOPES = new WeakSet<object>();

export function createScopeRecord(bindings = new Map<string, NativeValue>()): ScopeRecord {
  const record = { bindings };
  SCOPES.add(record);
  return record;
}

export function createActivationRecord(
  file: number,
  entry: number,
  bindings = new Map<string, NativeValue>(),
): ActivationRecord {
  return { file, entry, bindings };
}

export function isScopeRecord(value: unknown): value is ScopeRecord {
  return typeof value === "object" && value !== null && SCOPES.has(value);
}

/**
 * The numbers of one save's records. The writer asks for a record's number at each mention, in the save's key order,
 * and writes the tables once every mention is numbered.
 */
export class SaveRecordNumbering {
  readonly #scopes = new Map<ScopeRecord, number>();
  readonly #activations = new Map<ActivationRecord, number>();

  public scope(record: ScopeRecord): number {
    return numberOf(this.#scopes, record);
  }

  public activation(record: ActivationRecord): number {
    return numberOf(this.#activations, record);
  }

  /** The number of `value` when it is a scope record, otherwise `undefined`. */
  public scopeIndexOf(value: unknown): number | undefined {
    return isScopeRecord(value) ? this.scope(value) : undefined;
  }

  /** The scopes numbered so far, by number. */
  public writeScopes(): SavedScope[] {
    return [...this.#scopes.keys()].map((record) => ({ bindings: writeBindings(record.bindings) }));
  }

  /** The activations numbered so far, by number. */
  public writeActivations(): SavedActivation[] {
    return [...this.#activations.keys()].map((record) => ({
      file: record.file,
      entry: record.entry,
      bindings: writeBindings(record.bindings),
    }));
  }
}

function numberOf<R>(numbers: Map<R, number>, record: R): number {
  let number = numbers.get(record);
  if (number === undefined) {
    number = numbers.size;
    numbers.set(record, number);
  }
  return number;
}

function writeBindings(bindings: ReadonlyMap<string, NativeValue>): SavedBinding[] {
  return [...bindings].map(([name, value]) => ({ name, value: writeSaveValue(value) }));
}

/**
 * The records of a save as `SaveRecordNumbering` wrote them, one object per saved record, by number. Their bindings hold
 * `null` until `readValues` reads their values, which a handle's root may name before.
 */
export class SaveRecordLookup {
  readonly #scopes: readonly ScopeRecord[];
  readonly #activations: readonly ActivationRecord[];
  readonly #values: {
    readonly bindings: Map<string, NativeValue>;
    readonly binding: SavedBinding;
  }[] = [];

  public constructor(activations: unknown, scopes: unknown) {
    // EVIDENCE: the checksum: the writer's tables (`writeActivations`, `writeScopes`).
    this.#activations = (activations as readonly SavedActivation[]).map(
      ({ file, entry, bindings }) => createActivationRecord(file, entry, this.#bindings(bindings)),
    );
    // EVIDENCE: the checksum: as above.
    this.#scopes = (scopes as readonly SavedScope[]).map(({ bindings }) =>
      createScopeRecord(this.#bindings(bindings)),
    );
  }

  /** The scope record numbered `number`. */
  public scope(number: unknown): ScopeRecord {
    // EVIDENCE: the checksum: the writer numbered each record it mentions.
    return this.#scopes[number as number]!;
  }

  /** The activation record numbered `number`. */
  public activation(number: unknown): ActivationRecord {
    // EVIDENCE: the checksum: as above.
    return this.#activations[number as number]!;
  }

  /** Reads every binding's value into its record. */
  public readValues(): void {
    for (const { bindings, binding } of this.#values)
      bindings.set(binding.name, readSaveValue(binding.value));
  }

  #bindings(saved: readonly SavedBinding[]): Map<string, NativeValue> {
    const bindings = new Map<string, NativeValue>();
    for (const binding of saved) {
      bindings.set(binding.name, null);
      this.#values.push({ bindings, binding });
    }
    return bindings;
  }
}
