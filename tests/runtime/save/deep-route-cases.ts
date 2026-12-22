import type { NativeValue } from "../../../src/runtime/native/values/native-value.js";
import { CheckpointError } from "../../../src/runtime/snapshot/checkpoint-json.js";
import { textSha256 } from "../../../src/runtime/values/sha256.js";
import { readFixtureSave, writeFixtureSave } from "./save-fixture.js";

// Deep values and the two writers, as cases that run in any host: Node (`deep-route.test.ts`) and the Workers of
// Chromium, Firefox and WebKit (`tools/deep-save-route/`). It imports nothing of Node.
//
// The route: a list nested `depth` deep in a slot goes through the whole route (write, read, write again) with the same
// bytes, or is refused with a structured error; a raw error fails.
// The writers: the save's writer is native first, iterative after a caught stack overflow
// (`src/runtime/snapshot/checkpoint-json.ts`). Just under the depth where this host's native writer overflows, the
// native and the iterative writer give the same bytes; just over it, the writer's iterative bytes are the expected ones.
// A host whose native writer does not overflow up to the probe's limit on these records (Node 26 writes a save's
// mutable records without recursing) has no depth over it: there the two writers are compared at the limit.
// The expected text is built from strings, not by either writer.

export type DeepRouteOutcome =
  "same bytes" | "structured refusal" | "raw failure" | "different bytes";

export interface DeepRouteCase {
  readonly name: string;
  readonly outcome: DeepRouteOutcome;
  readonly detail: string;
  /** Milliseconds per step of the case, by step. */
  readonly ms: Readonly<Record<string, number>>;
}

export interface DeepRouteReport {
  /** The least depth of a slot's list at which this host's native `JSON.stringify` overflowed, or null up to the limit. */
  readonly nativeOverflowDepth: number | null;
  readonly cases: readonly DeepRouteCase[];
}

/** Scalars at the writers' edges: numbers, lone surrogates, characters JSON may write either way. */
const EDGE_SCALARS: readonly NativeValue[] = [
  0,
  -0,
  1e21,
  1e-7,
  5e-324,
  1.7976931348623157e308,
  -9007199254740991,
  0.1,
  "\ud800",
  "a\udc00b",
  "\u2028\u2029",
  '\u0000\u001f"\\/',
  "😀",
  true,
  null,
];

/** Runs every case: the route at `depth`, the writers around the overflow depth found up to `probeLimit`. */
export function runDeepRoute(depth: number, probeLimit: number): DeepRouteReport {
  const cases: DeepRouteCase[] = [routeCase(depth)];
  const overflow = nativeOverflowDepth(probeLimit);
  if (overflow === null)
    cases.push(agreementCase("writers at the probe limit", probeLimit, "native"));
  else {
    const margin = Math.max(16, Math.ceil(overflow / 20));
    cases.push(
      agreementCase("writers under the overflow", Math.max(1, overflow - margin), "native"),
    );
    cases.push(agreementCase("writers over the overflow", overflow + margin, "overflow"));
  }
  return { nativeOverflowDepth: overflow, cases };
}

function routeCase(depth: number): DeepRouteCase {
  const name = `route at depth ${depth}`;
  const ms: Record<string, number> = {};
  return attempt(name, ms, () => {
    const expected = expectedText(depth);
    let started = now();
    const text = writeFixtureSave([{ slots: [nested(depth)] }]);
    ms.write = now() - started;
    if (text !== expected)
      return differs(name, ms, "the first write differs from the expected text");
    started = now();
    const [frame] = readFixtureSave(text);
    ms.read = now() - started;
    const value = frame?.slots[0];
    if (depthOf(value) !== depth) return differs(name, ms, "the value read back has another depth");
    started = now();
    const again = writeFixtureSave([{ slots: [value] }]);
    ms.writeAgain = now() - started;
    if (again !== text) return differs(name, ms, "the value read back is written with other bytes");
    return { name, outcome: "same bytes", detail: `${text.length} characters`, ms };
  });
}

function agreementCase(
  name: string,
  depth: number,
  nativeShould: "native" | "overflow",
): DeepRouteCase {
  const ms: Record<string, number> = {};
  return attempt(`${name}: depth ${depth}`, ms, () => {
    const caseName = `${name}: depth ${depth}`;
    const value = nested(depth);
    const nativeWrites = nativeWritesAt(depth);
    if (nativeWrites !== (nativeShould === "native"))
      return differs(
        caseName,
        ms,
        `the native writer ${nativeWrites ? "wrote" : "overflowed"} at this depth`,
      );
    const expected = expectedText(depth);
    let started = now();
    const written = writeFixtureSave([{ slots: [value] }]);
    ms.write = now() - started;
    started = now();
    const iterative = withIterativeWriter(() => writeFixtureSave([{ slots: [value] }]));
    ms.iterative = now() - started;
    if (written !== expected)
      return differs(caseName, ms, "the writer's bytes differ from the expected text");
    if (iterative !== expected)
      return differs(caseName, ms, "the iterative writer's bytes differ from the expected text");
    return {
      name: caseName,
      outcome: "same bytes",
      detail: `the writer ${nativeShould === "native" ? "native" : "after its overflow"} and the iterative writer agree`,
      ms,
    };
  });
}

/** A list `depth` deep whose innermost list holds the edge scalars. */
function nested(depth: number): NativeValue {
  let value: NativeValue = [...EDGE_SCALARS];
  for (let level = 1; level < depth; level += 1) value = [value];
  return value;
}

function depthOf(value: unknown): number {
  let depth = 0;
  let current = value;
  while (Array.isArray(current)) {
    depth += 1;
    current = current.length === 1 && Array.isArray(current[0]) ? current[0] : undefined;
  }
  return depth;
}

/** The save `writeFixtureSave` writes for `nested(depth)`, built from strings. */
function expectedText(depth: number): string {
  const scalars = EDGE_SCALARS.map((scalar) => JSON.stringify(scalar)).join(",");
  const open = '{"kind":"list","items":['.repeat(depth);
  const close = "]}".repeat(depth);
  // The envelope as `save-fixture.ts` writes it, around one frame of one slot, its checksum the text's before it.
  const head = writeFixtureSave([{ slots: [0] }]);
  const [before, after] = head.split('"slots":[0]');
  const covered = `${before}"slots":[${open}${scalars}${close}]${after!.slice(0, after!.indexOf(',"checksum"'))}`;
  return `${covered},"checksum":"sha256:${textSha256(covered)}"}`;
}

/** Whether native `JSON.stringify` writes a save holding the canonical form of `nested(depth)` on this stack. */
function nativeWritesAt(depth: number): boolean {
  return nativeWrites(canonicalNested(depth));
}

/** A canonical list, as `toCanonical` writes one. */
interface CanonicalList {
  readonly kind: "list";
  readonly items: CanonicalList[];
}

function nativeWrites(value: CanonicalList): boolean {
  try {
    JSON.stringify({ format: "", version: 0, code: {}, state: { chain: [{ slots: [value] }] } });
    return true;
  } catch {
    return false;
  }
}

/** The canonical lists `depth` deep, built from the innermost out; `levels[d - 1]` is the one `d` deep. */
function canonicalNested(depth: number, levels: CanonicalList[] = []): CanonicalList {
  let value: CanonicalList = { kind: "list", items: [] };
  levels.push(value);
  for (let level = 1; level < depth; level += 1) {
    value = { kind: "list", items: [value] };
    levels.push(value);
  }
  return value;
}

/** The least depth up to `limit` at which native writing fails, by bisection, or null when it never does. */
function nativeOverflowDepth(limit: number): number | null {
  const levels: CanonicalList[] = [];
  const deepest = canonicalNested(limit, levels);
  if (nativeWrites(deepest)) return null;
  let writes = 1;
  let fails = limit;
  while (fails - writes > 1) {
    const middle = Math.floor((writes + fails) / 2);
    // EVIDENCE: invariant: canonicalNested filled one level for each depth from 1 to limit, and middle is within it.
    if (nativeWrites(levels[middle - 1]!)) writes = middle;
    else fails = middle;
  }
  return fails;
}

/** `write` while `Array.prototype` has a `toJSON`, which makes the save's writer take its iterative path. */
function withIterativeWriter<T>(write: () => T): T {
  Object.defineProperty(Array.prototype, "toJSON", {
    configurable: true,
    writable: true,
    value: () => "hooked",
  });
  try {
    return write();
  } finally {
    Reflect.deleteProperty(Array.prototype, "toJSON");
  }
}

function attempt(
  name: string,
  ms: Record<string, number>,
  run: () => DeepRouteCase,
): DeepRouteCase {
  try {
    return run();
  } catch (error) {
    if (error instanceof CheckpointError)
      return {
        name,
        outcome: "structured refusal",
        detail: `${error.info.code}: ${error.message}`,
        ms,
      };
    const raw = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { name, outcome: "raw failure", detail: raw, ms };
  }
}

function differs(name: string, ms: Record<string, number>, detail: string): DeepRouteCase {
  return { name, outcome: "different bytes", detail, ms };
}

function now(): number {
  return performance.now();
}
