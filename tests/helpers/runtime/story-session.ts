import assert from "node:assert/strict";

import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../compile-valid-plan.js";
import { emittedBuild } from "../type-core/emitted-build.js";

/**
 * A session of a script's generated code at the default reading speed, driven by time observations and permanent-button
 * presses, each followed by a run to the next stop.
 */
export class Story {
  readonly #session: GeneratedRuntimeSession;
  readonly events: GeneratedEvent[] = [];

  constructor(
    source: string,
    {
      warnings = [],
      ...options
    }: Pick<
      FreshRuntimeOptions,
      "persistentScriptStorage" | "wallClockMs" | "initialSessionTimeMs"
    > & {
      /** The codes of the warnings the source gives, in compiler order; it gives no other diagnostic. */
      readonly warnings?: readonly string[];
    } = {},
  ) {
    this.#session = createFreshGeneratedSession(
      emittedBuild(compileValidPlan(source, {}, warnings)),
      options,
    );
    this.#run();
  }

  #run(): void {
    this.events.push(...this.#session.run().events);
  }

  /** Observes the scene time `nowMs`. */
  at(nowMs: number): this {
    const observed = this.#session.observeTime(nowMs, []);
    assert.equal(observed.outcome.kind, "observed");
    this.events.push(...observed.events);
    this.#run();
    return this;
  }

  press(buttonId: number): string {
    const pressed = this.#session.pressPermanentButton(buttonId);
    this.events.push(...pressed.events);
    this.#run();
    return pressed.outcome.kind;
  }

  said(): string[] {
    return this.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  }

  get failure() {
    return this.#session.view().failure;
  }
}
