// A T3 thread as the gate reads it from T3's own database (`$T3CODE_HOME/userdata/statev2.sqlite`, read only): the
// issues and pull requests its title names, the pull requests linked to it on the forge's repository, and whether a run
// of it is under way. T3's schema is not this repository's: a database that is missing, locked or shaped otherwise
// reads as no thread, and the gate then checks what it can without one.

import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const DATABASE = ["userdata", "statev2.sqlite"];
const BUSY_MS = 2_000;
const NUMBER = /#([1-9][0-9]*)\b/gu;
const THREAD = `SELECT title, payload_json FROM orchestration_v2_projection_threads
  WHERE thread_id = ? AND deleted_at IS NULL`;
// A run under way: T3's unfinished run statuses but `queued`, which has not started.
const RUNNING = `SELECT 1 FROM orchestration_v2_projection_runs
  WHERE thread_id = ? AND status IN ('preparing', 'starting', 'running', 'waiting') LIMIT 1`;

// The numbers of the linked pull requests whose address is under `pulls` (the repository's, ending in `/pulls/`).
const pullsOf = (payload, pulls) => {
  let linked;
  try {
    linked = JSON.parse(payload).pullRequests;
  } catch {
    return [];
  }
  return Array.isArray(linked)
    ? linked
        .filter((pull) => String(pull?.url).toLowerCase() === `${pulls}${pull?.number}`)
        .map((pull) => pull.number)
        .filter(Number.isSafeInteger)
    : [];
};

/**
 * `{ items, running }` of thread `id` in the T3 database under `home`, for the repository at `repositoryUrl`: `items`,
 * the numbers its title names and those of its pull requests linked there; `running`, whether a run of it is under
 * way. Undefined when the database has no such thread or cannot be read.
 */
export function t3Thread(home, id, repositoryUrl) {
  if (!home || typeof id !== "string") return undefined;
  let database;
  try {
    database = new DatabaseSync(join(home, ...DATABASE), { readOnly: true, timeout: BUSY_MS });
    const thread = database.prepare(THREAD).get(id);
    if (thread === undefined) return undefined;
    const titled = [...String(thread.title).matchAll(NUMBER)].map((match) => Number(match[1]));
    const linked = pullsOf(thread.payload_json, `${repositoryUrl.toLowerCase()}/pulls/`);
    const items = [...new Set([...titled, ...linked])];
    return { items, running: database.prepare(RUNNING).get(id) !== undefined };
  } catch {
    return undefined;
  } finally {
    database?.close();
  }
}
