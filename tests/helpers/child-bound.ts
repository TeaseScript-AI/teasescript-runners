import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

const tools = new URL("../../../tools/", import.meta.url);
const support = new URL("runner-test-support.mjs", tools).href;
const inFlight = new URL("test-runner/test-in-flight.mjs", tools).href;
// EVIDENCE: validation: tools/runner-test-support.mjs exports BOUND_SECONDS, a number of seconds, checked below.
const { BOUND_SECONDS: seconds } = (await import(support)) as { readonly BOUND_SECONDS: unknown };
// EVIDENCE: validation: tools/test-runner/test-in-flight.mjs exports TEST_LIMIT_MS, milliseconds, checked below.
const { TEST_LIMIT_MS: testLimit } = (await import(inFlight)) as {
  readonly TEST_LIMIT_MS: unknown;
};
if (typeof seconds !== "number") throw new Error(`${support} exports no BOUND_SECONDS`);
if (typeof testLimit !== "number") throw new Error(`${inFlight} exports no TEST_LIMIT_MS`);
const runnerLimit = testLimit;

/** A test child's limit: the shared `BOUND_SECONDS` #4806 gave the tools' children, in milliseconds (#4813). */
export const CHILD_BOUND_MS = seconds * 1000;

/**
 * `node:test`'s test of `name`, for one that awaits `children` children in turn: its `timeout` is the runner's own limit
 * for its work and each child's bound, so that the runner ends no test before its children have (#4813). Imported as
 * `test`, it keeps the formatter's layout of `node:test`'s calls, a count of children included.
 */
export function childTest(name: string, body: () => Promise<void>, children = 1): void {
  // (the runner reports how the test ends; the promise `test` returns fulfils either way)
  void test(name, { timeout: runnerLimit + children * CHILD_BOUND_MS }, body);
}

/**
 * A child's end as `spawnSync` gives it: past `CHILD_BOUND_MS`, or past `maxBuffer` bytes of its two outputs together,
 * `error`'s code is `ETIMEDOUT` or `ENOBUFS` and the child is sent `SIGKILL`. `status` and `signal` are how it ended, an
 * exit of its own before the kill included, and each output keeps what was read before the end.
 */
export interface ChildEnd {
  readonly error: Error | undefined;
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * `node args` with `input` on its standard input, awaited, so that the test runner sees each test begin and end while
 * children run: it stops a file that reports neither for 15 minutes, as tests in a row of synchronous children do on a
 * loaded worker (#4813). A test that awaits it is a `childTest`.
 */
export function nodeChild(
  args: readonly string[],
  { input, maxBuffer }: { readonly input?: string; readonly maxBuffer: number },
): Promise<ChildEnd> {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { stdio: "pipe" });
    let error: Error | undefined;
    const cut = (code: string, message: string): void => {
      if (error !== undefined) return;
      error = Object.assign(new Error(`${message} (${code})`), { code });
      child.kill("SIGKILL");
    };
    const timer = setTimeout(
      () => cut("ETIMEDOUT", `the child passed ${CHILD_BOUND_MS} ms`),
      CHILD_BOUND_MS,
    );
    let size = 0;
    const output = (name: "stdout" | "stderr"): Buffer[] => {
      const chunks: Buffer[] = [];
      child[name].on("data", (chunk: Buffer) => {
        chunks.push(chunk);
        size += chunk.length;
        if (size > maxBuffer)
          cut("ENOBUFS", `the child's output passed ${maxBuffer} bytes at its ${name}`);
      });
      return chunks;
    };
    const stdout = output("stdout");
    const stderr = output("stderr");
    child.on("error", (failure) => (error ??= failure));
    child.on("close", (status, signal) => {
      clearTimeout(timer);
      const text = (chunks: Buffer[]): string => Buffer.concat(chunks).toString("utf8");
      done({ error, status, signal, stdout: text(stdout), stderr: text(stderr) });
    });
    // (a child that ends before it reads its input closes the pipe under the write)
    child.stdin.on("error", () => undefined);
    child.stdin.end(input ?? "");
  });
}

/** `url` as a module text for `childAnswer` writes it after `from`. */
export const importable = (url: URL): string => JSON.stringify(url.href);

/**
 * What the module text `script` prints in a child, run by `node args` with `input` on its standard input, such as
 * `--stack-size=100` for a tenth of Node's own stack; a child that fails fails the test with its error.
 */
export async function childAnswer(
  args: readonly string[],
  script: string,
  input = "",
): Promise<string> {
  const child = await nodeChild([...args, "--input-type=module", "--eval", script], {
    input,
    maxBuffer: 64 * 1024,
  });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, `${child.signal ?? ""} ${child.stderr.slice(-2_000)}`);
  return child.stdout.trim();
}
