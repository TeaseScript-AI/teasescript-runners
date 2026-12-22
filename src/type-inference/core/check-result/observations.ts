import type { PlaceId, TypeTerm } from "../../graph.js";
import type { Answers } from "../answers.js";
import { typeKinds } from "../contract/terms.js";
import { onStack } from "../explicit-stack.js";
import { immediateRequirements } from "../function-requirements/derive.js";
import { SCALAR_NAMES } from "../written.js";

/** Lists of scalars have one observable shape per remaining list depth, irrespective of the selected scalar. */
export function scalarDepth(term: TypeTerm): number | null {
  let depth = 0;
  while (term.kind === "list") {
    depth++;
    term = term.element;
  }
  const kinds = typeKinds(term);
  return kinds.length > 0 && kinds.every((kind) => kind === "null" || SCALAR_NAMES.has(kind))
    ? depth
    : null;
}

interface Use {
  readonly value: PlaceId;
  readonly depth: number;
}

interface Frame extends Use {
  next?: Use[];
}

/**
 * ADR 0021 1.3, 1.5, 3.5. A forwarded union needs no inferred union if every use only observes it.
 * The closed list is reads, positional forwarding, scalar interpolation, ==, list length, indexing and a uniform
 * return of a parameter or its indexed value. Follow every caller of such a result. A write, cycle or other use
 * keeps the gate. Each binding and expression is visited once per remaining list depth.
 */
export class Observations {
  readonly #seen = new Map<number, Map<PlaceId, boolean>>();
  readonly #requirement;
  readonly #changed = new Set<PlaceId>();
  /** Per function, the parameter and index depth every return selects, else null. */
  readonly #returns = new Map<number, { root: PlaceId; depth: number } | null>();

  constructor(private readonly answers: Answers) {
    const program = answers.program();
    this.#requirement = immediateRequirements(program);
    answers.messageWork(program.constraints.length);
    for (const c of program.constraints) {
      if (c.kind === "assign" || c.kind === "mutate") this.#changed.add(c.binding);
      if (c.kind !== "return") continue;
      const source = c.value === null ? null : this.#projection(c.value);
      const previous = this.#returns.get(c.fn);
      this.#returns.set(
        c.fn,
        previous === undefined ||
          (previous?.root === source?.root && previous?.depth === source?.depth)
          ? source
          : null,
      );
    }
  }

  #projection(id: PlaceId): { root: PlaceId; depth: number } | null {
    const program = this.answers.program();
    let depth = 0;
    for (let step = program.projOf.get(id); step !== undefined; step = program.projOf.get(id)) {
      this.answers.messageWork(1);
      if (step.step.op !== "index") return null;
      depth++;
      id = step.owner;
    }
    const root = program.occurrenceOf.get(id);
    if (root === undefined || program.place(root).kind.kind !== "parameter") return null;
    return { root, depth };
  }

  only(value: PlaceId, depth: number): boolean {
    const frames: Frame[] = [{ value, depth }];
    return onStack<Frame, boolean>(frames, (frame, below) => {
      this.answers.messageWork(1);
      let seen = this.#seen.get(frame.depth);
      if (seen === undefined) this.#seen.set(frame.depth, (seen = new Map()));
      if (below === false) return false;
      if (frame.next === undefined) {
        const known = seen.get(frame.value);
        if (known !== undefined) return known;
        seen.set(frame.value, false);
        const next = this.#uses(frame);
        if (next === null) return false;
        frame.next = next;
      }
      const next = frame.next.pop();
      if (next !== undefined) {
        frames.push(next);
        return null;
      }
      seen.set(frame.value, true);
      return true;
    });
  }

  #uses({ value, depth }: Use): Use[] | null {
    const program = this.answers.program();
    const { kind } = program.place(value);
    const binding = kind.kind === "parameter" || kind.kind === "result";
    if (binding && (kind.written !== null || this.#changed.has(value))) return null;
    const uses: Use[] = [];
    const consumers = program.consumersOf.get(value);
    if (consumers === undefined) return null;
    for (const consumer of consumers) {
      this.answers.messageWork(1);
      if (binding) {
        if (consumer.kind !== "read") return null;
        uses.push({ value: consumer.occurrence, depth });
        continue;
      }
      const record = this.#requirement(value, consumer);
      switch (record?.form) {
        case "operation":
          if (depth !== 0 || record.operation.contract.family !== "interpolation") return null;
          break;
        case "none":
          if (
            record.why !== "equality" ||
            consumer.kind !== "operand" ||
            consumer.operation.contract.name !== "=="
          )
            return null;
          break;
        case "access":
          if (depth === 0) return null;
          if (record.step.op === "length") break;
          if (record.step.op !== "index") return null;
          uses.push({ value: record.access.into, depth: depth - 1 });
          break;
        case "forwarded":
          if (consumer.kind !== "argument" || typeof consumer.parameter !== "number") return null;
          uses.push({ value: record.parameter, depth });
          break;
        case "result": {
          const fn = program.functionRegion(record.fn);
          if (!this.#returns.get(record.fn) || fn === undefined || program.live(fn.void))
            return null;
          uses.push({ value: program.functionOf(record.fn).result, depth });
          break;
        }
        default:
          return null;
      }
    }
    return uses;
  }
}
