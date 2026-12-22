import type { Meter as Told } from "../src/compiler/javascript/meter.js";

/**
 * What ran, as the counted program tells it. One meter serves every session of a script, since each fork adds to one
 * picture. `trail` lists what ran since `clear`, each once: `i` for instruction `i`, `count + 2 * i` for its condition's
 * true way and `count + 2 * i + 1` for its false way.
 */
export class Meter implements Told {
  readonly trail: number[] = [];
  /** Falls by one per instruction and per way; below zero the run is ended with `spent`: it never waits. */
  fuel = Infinity;
  readonly spent = new Error("The run used its fuel.");
  stoppedAt = 0;
  #epoch = 1;
  readonly #last: Uint32Array;
  readonly #count: number;

  constructor(count: number) {
    this.#count = count;
    this.#last = new Uint32Array(count * 3);
  }

  clear(): void {
    this.trail.length = 0;
    this.#epoch += 1;
  }

  at(instruction: number): void {
    this.#tell(instruction, instruction);
  }

  way(instruction: number, holds: boolean): void {
    this.#tell(this.#count + 2 * instruction + (holds ? 0 : 1), instruction);
  }

  #tell(id: number, instruction: number): void {
    if (this.#last[id] !== this.#epoch) {
      this.#last[id] = this.#epoch;
      this.trail.push(id);
    }
    this.fuel -= 1;
    if (this.fuel < 0) {
      this.stoppedAt = instruction;
      throw this.spent;
    }
  }
}
