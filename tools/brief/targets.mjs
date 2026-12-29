// A message's target as the T3 thread it reaches. `t3_thread_send` names the thread; a `SendMessage` names a session's
// socket (`uds:/run/user/N/cc-socks/PID.sock`), a session's name (with or without a ` [ref]`), or `main`, its own
// lead. A session is read through `<sessions>/<pid>.json`'s `name` and `/proc/PID/environ`'s `T3CODE_THREAD_ID`.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const SOCKET = /^uds:\/run\/user\/[0-9]+\/cc-socks\/([0-9]+)\.sock$/u;
const REF = /^(.*\S) \[[^\]]+\]$/u;

const threadOfPid = (pid) => {
  try {
    const line = readFileSync(`/proc/${pid}/environ`, "utf8")
      .split("\0")
      .find((entry) => entry.startsWith("T3CODE_THREAD_ID="));
    return line?.slice("T3CODE_THREAD_ID=".length);
  } catch {
    return undefined;
  }
};

// The live sessions whose name is `name`.
const pidsNamed = (name, sessions) => {
  let files;
  try {
    files = readdirSync(sessions).filter((file) => file.endsWith(".json"));
  } catch {
    return [];
  }
  return files.flatMap((file) => {
    try {
      const session = JSON.parse(readFileSync(join(sessions, file), "utf8"));
      return session.name === name &&
        Number.isSafeInteger(session.pid) &&
        existsSync(`/proc/${session.pid}`)
        ? [session.pid]
        : [];
    } catch {
      return [];
    }
  });
};

/**
 * The T3 thread `target` reaches from the session of thread `sender`, or `target` itself when it names no one live
 * session (none, or several of one name): a target the gate then knows no start of.
 */
export function threadOfTarget(target, { sender, sessions }) {
  if (typeof target !== "string") return target;
  if (target === "main") return sender ?? target;
  const socket = SOCKET.exec(target)?.[1];
  if (socket !== undefined) return threadOfPid(socket) ?? target;
  const name = REF.exec(target)?.[1] ?? target;
  const pids = pidsNamed(name, sessions);
  return (pids.length === 1 && threadOfPid(pids[0])) || target;
}
