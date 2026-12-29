// The packages of a folder, as `refusal-count.mjs`, `analysis-sites.mjs` and `form-count.mjs` take them with
// `--packages DIR` (their headers), and the child process each package runs in under a deadline of its own CPU time
// (`forked`).
import { fork } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

/** The usage error of the tool named `tool`: the message, named by the tool, and exit 2. */
export const usageOf = (tool) => (message) => {
  console.error(`${tool}: ${message}`);
  process.exit(2);
};

/** A package in a message: its name with `--names`, else none, as a name is a creator's title. */
export const which = (name, withNames) =>
  withNames ? JSON.stringify(name) : "a package (--names names it)";

/**
 * The project of the package folder `root`, each `.tease` file in it as `{ path, source }` sorted by path, or
 * `{ link }`, the path of the first link in it, which no package holds. A package's child reads it so, in its deadline.
 */
export function readPackage(root) {
  const tree = readdirSync(root, { recursive: true, withFileTypes: true });
  const link = tree.find((entry) => entry.isSymbolicLink());
  if (link !== undefined) return { link: relative(root, join(link.parentPath, link.name)) };
  return tree
    .filter((entry) => entry.isFile() && entry.name.endsWith(".tease"))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .sort()
    .map((path) => ({ path, source: readFileSync(join(root, path), "utf8") }));
}

/** The usage error of the tool `tool` for the package `name` at `root`, which holds the link `link`. */
export const linkRefused = (name, root, link, withNames, tool) =>
  usageOf(tool)(
    `${which(name, withNames)} of ${dirname(root)} holds a symbolic link${withNames ? `, ${link}` : ""}: link the package's folder, not a file or folder in it`,
  );

/**
 * The packages of a folder, sorted by name, each `{ name, files, sent }`: a folder of it, or a link to one; `files()`
 * reads its project, and `sent` is what its child reads it from. A link to anything else or no package is a usage
 * error of the tool `tool` before any package is read, and a package that holds a link one where it is read.
 */
export function folderPackages(folder, withNames, tool) {
  const usage = usageOf(tool);
  let entries;
  try {
    entries = readdirSync(folder, { withFileTypes: true });
  } catch {
    usage(`cannot read ${folder}`);
  }
  const names = [];
  for (const entry of entries) {
    if (entry.isDirectory()) names.push(entry.name);
    else if (entry.isSymbolicLink()) {
      let target = null;
      try {
        target = statSync(join(folder, entry.name));
      } catch {
        // (a broken link: refused below)
      }
      if (target?.isDirectory() !== true)
        usage(
          `${folder}: ${which(entry.name, withNames)} is a symbolic link to ${target === null ? "nothing" : "no folder"}: a package is a folder or a link to one`,
        );
      names.push(entry.name);
    }
  }
  if (names.length === 0) usage(`${folder} holds no package`);
  return names.sort().map((name) => {
    const root = join(folder, name);
    const files = () => {
      let read;
      try {
        read = readPackage(root);
      } catch {
        usage(`cannot read a package of ${folder}`);
      }
      if (!Array.isArray(read)) linkRefused(name, root, read.link, withNames, tool);
      return read;
    };
    return { name, files, sent: { name, root } };
  });
}

/** How often `forked` reads its child's CPU time, and how long a child past its deadline may use none (an idle hang). */
const POLL_MS = 100;
const IDLE_MS = 10_000;
/** Linux's clock ticks a second in `/proc/<pid>/stat` (USER_HZ). */
const TICKS = 100;

/** The CPU seconds the process `pid` has used, user and system, from `/proc`; `undefined` where it cannot be read. */
export function cpuSecondsOf(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    // (the fields after the command's closing parenthesis, from the state, field 3: utime is field 14, stime 15)
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    const ticks = Number(fields[11]) + Number(fields[12]);
    return Number.isFinite(ticks) ? ticks / TICKS : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The tool `file` as a child with `args`, sent `sent` (a name in no argument: any text) once its deadline runs,
 * each message handed to `heard`: how it ended, `deadline` or `exit <code>`. The deadline (ms) is of its CPU time,
 * read every `POLL_MS` (one ending before a read finds it past ends as it did); past it in wall time, one idle for
 * `IDLE_MS` is cut too. Without `/proc`, a timer cuts it at the deadline in wall time.
 */
export function forked(file, args, sent, deadline, heard) {
  return new Promise((done) => {
    const child = fork(file, args, { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    let late = false;
    const cut = () => {
      late = true;
      child.kill("SIGKILL");
    };
    const timer =
      cpuSecondsOf("self") === undefined
        ? setTimeout(cut, deadline)
        : cpuWatch(child, deadline, cut);
    // (a child that has ended before it reads it ends as it did)
    child.send(sent, () => {});
    child.on("message", heard);
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      clearInterval(timer);
      done(late ? "deadline" : `exit ${code ?? signal}`);
    });
  });
}

/** `forked`'s watch of `child`'s CPU time: `cut` once it reaches `deadline` ms, or past it in wall time while idle. */
function cpuWatch(child, deadline, cut) {
  const started = Date.now();
  let used = 0;
  let gained = started;
  return setInterval(() => {
    const now = Date.now();
    const cpu = cpuSecondsOf(child.pid);
    if (cpu !== undefined && cpu > used) [used, gained] = [cpu, now];
    if (used * 1000 >= deadline || (now - started >= deadline && now - gained >= IDLE_MS)) cut();
  }, POLL_MS);
}
