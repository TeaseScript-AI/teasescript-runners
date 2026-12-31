import type { Meter as Told } from "../src/compiler/javascript/meter.js";
import type { NativeValue } from "../src/runtime/native/values/native-value.js";
import type { KindsWatch } from "./kinds-watch.js";
import type { ValueWatch } from "./value-watch.js";

/** The last stretch of a run that never waits, long enough to go round its loop. */
const TAIL = 100_000;

/**
 * What ran, as the counted program tells it. One meter serves every session of a script, since each fork adds to one
 * picture. `trail` lists what ran since `clear`, each once: `i` for instruction `i`, `count + 2 * i` for its condition's
 * true way and `count + 2 * i + 1` for its false way. What goes into a variable it passes on to the watch on kinds, and
 * what an expression leaves to the watch on values.
 */
export class Meter implements Told {
  readonly trail: number[] = [];
  /** Falls by one per instruction and per way; below zero the run is ended with `spent`: it never waits. */
  fuel = Infinity;
  readonly spent = new Error("The run used its fuel.");
  /** The instruction that runs. */
  running = 0;
  /** Where the loop starts that used the fuel up. */
  stoppedAt = 0;
  #epoch = 1;
  readonly #last: Uint32Array;
  /** By the same numbers, the epoch in which each last ran a second time. */
  readonly #again: Uint32Array;
  readonly #count: number;
  /** The instructions that a run can jump back to, and how often each ran in the last stretch. */
  readonly #heads: readonly number[];
  readonly #tail: Uint32Array;
  readonly #kinds: KindsWatch;
  /** The watch on values, or `null`: set by the world that plays. */
  values: ValueWatch | null = null;

  constructor(count: number, heads: readonly number[], kinds: KindsWatch) {
    this.#count = count;
    this.#kinds = kinds;
    this.#last = new Uint32Array(count * 3);
    this.#again = new Uint32Array(count * 3);
    this.#heads = heads;
    this.#tail = new Uint32Array(count * 3);
  }

  clear(): void {
    this.trail.length = 0;
    this.#epoch += 1;
  }

  /** Whether `instruction` ran more than once since `clear`, so that the session got past it at least once. */
  ranAgain(instruction: number): boolean {
    return this.#again[instruction] === this.#epoch;
  }

  at(instruction: number): void {
    this.#tell(instruction, instruction);
  }

  way(instruction: number, holds: boolean): void {
    this.#tell(this.#count + 2 * instruction + (holds ? 0 : 1), instruction);
  }

  write(instruction: number, old: unknown, value: unknown, nth?: number): void {
    // EVIDENCE: what a variable of a program holds is a native value, or `undefined` before it begins.
    const [before, now] = [old as NativeValue | undefined, value as NativeValue];
    if (this.#kinds.on) this.#kinds.write(instruction, before, now, nth);
  }

  value(look: number, value: unknown): void {
    // EVIDENCE: what an expression of a program leaves is a native value.
    this.values?.value(look, value as NativeValue);
  }

  #tell(id: number, instruction: number): void {
    this.running = instruction;
    if (this.#last[id] !== this.#epoch) {
      this.#last[id] = this.#epoch;
      this.trail.push(id);
    } else this.#again[id] = this.#epoch;
    this.fuel -= 1;
    if (this.fuel < TAIL) this.#end(id, instruction);
  }

  #end(id: number, instruction: number): void {
    if (this.fuel === TAIL - 1) this.#tail.fill(0);
    this.#tail[id]! += 1;
    if (this.fuel >= 0) return;
    // Loops inside it come round more often, so it is the one that came round least.
    let least = Infinity;
    this.stoppedAt = instruction;
    for (const head of this.#heads) {
      const runs = this.#tail[head]!;
      if (runs < 2 || runs >= least) continue;
      least = runs;
      this.stoppedAt = head;
    }
    throw this.spent;
  }
}
