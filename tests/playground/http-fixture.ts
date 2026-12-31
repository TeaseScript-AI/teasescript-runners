import { chmod, cp, readdir, stat } from "node:fs/promises";
import { createServer, request, type Server } from "node:http";
import type { Server as HttpsServer } from "node:https";
import { join } from "node:path";
import type { TestContext } from "node:test";

/**
 * A copy of a fixture folder the test may edit: every copied folder and file writable by its owner. `cp` keeps the
 * source's modes, and a worker's tree (`sx-tree`) is read-only by design, so a plain copy of it is read-only too and
 * the test's own edits and its cleanup fail there.
 */
export async function writableCopy(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true });
  for (const entry of [
    to,
    ...(await readdir(to, { recursive: true })).map((name) => join(to, name)),
  ]) {
    const { mode } = await stat(entry);
    await chmod(entry, mode | 0o200);
  }
}

/**
 * The server closed when the test ends, on a bounded wait (its connections ended, then at most 5 s), and never what
 * keeps the test file running: it is unreferenced from the start, so a failure ends the file, whatever hook failed.
 */
export function closeAfter(context: TestContext, server: Server | HttpsServer): void {
  server.unref();
  context.after(
    () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 5_000);
        timer.unref();
        server.closeAllConnections();
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
      }),
  );
}

/** `server`, listening on a free port of 127.0.0.1. */
export async function listening(server: Server): Promise<Server> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  return server;
}

/** `use` with a port that was free, again with another where a process took it, or the one after it, meanwhile. */
export async function onFreePort<T>(use: (port: number) => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries += 1) {
    const probe = await listening(createServer());
    const port = portOf(probe);
    await new Promise((resolve) => probe.close(resolve));
    try {
      return await use(port);
    } catch (error) {
      const cause = error instanceof Error && error.cause !== undefined ? error.cause : error;
      const inUse = cause instanceof Error && "code" in cause && cause.code === "EADDRINUSE";
      if (!inUse || tries === 5) throw error;
    }
  }
}

function portOf(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("Expected a port.");
  return address.port;
}

/**
 * A GET of `path` from `server` with `headers`: the status, the content encoding and type, and the body, whose first
 * bytes call `begun`.
 */
export function get(
  server: Server,
  path: string,
  headers: Record<string, string> = {},
  begun: () => void = () => {},
): Promise<{ status: number; encoding: string | undefined; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      { host: "127.0.0.1", port: portOf(server), path, headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.once("data", begun);
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            encoding: response.headers["content-encoding"],
            contentType: String(response.headers["content-type"] ?? ""),
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
}
