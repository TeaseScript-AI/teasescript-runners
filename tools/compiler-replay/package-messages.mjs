// What a packages shard of `evidence` ends with (Q-833), and what `evidence-report --by-change` runs in jobs of its own
// (`package-changes.mjs`): the errors and warnings, whole, that each package's compile gives on one tree and not on the
// other. `packages.mjs` records only their hash.
//
//   node tools/compiler-replay.mjs package-messages <packages.jsonl> --root <folder>... --tree <name>=<built tree>...
//     [--memory <MB>] [--timeout <seconds>] [--within <seconds>]
//
// The first tree is the base and the last the head, those between a list's changes in their order, each by its name, and
// the head then by its change's. It reads the shard's records and compiles again only the packages whose compiles' hashes
// of the diagnostics differ between base and head, in one mode for all that recorded the same two hashes, on each tree:
// a process a package, with the heap and time of the shard's own. A package whose research route or analysis alone
// differs gives a creator the same messages, and is left out.
//
// It never costs the shard its result: no process runs past `--within` seconds from the start, which the job counts from
// its own limit, and none has a heap over three quarters of the job's memory (`SX_MEM_MIB`), so that V8 ends it before
// the queue ends the job.
//
// One JSON line each, `{ name, root, runs }`, or `{ name, root, failed }` where its process gave none or there was no
// time left for it, which `evidence-report --by-change` makes again: a run's `modes` that it stands for, `unlike` the
// trees of the two whose diagnostics hash another way than recorded, and `at`: first the base against the head
// (`change` null), then each change of a list that moves something, each `{ change, new, gone, reworded, ended, other
// }` (`told.mjs`; `ended` the two outcomes where they differ, else null, and no message is new or gone beside one that
// has none, `declined` or `threw`; `other` where the messages are the same and the diagnostics are not).
//
// These lines hold the packages' text: they stay in the job's results and in the file `evidence-report` writes.
// Exit 0 when each such package has its line, whatever it says; 2 on a usage error.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { filesOf } from "../../tests/families/packages.mjs";
import { ROOT, Usage } from "./common.mjs";
import { apartIn, told } from "./told.mjs";

const TOOL = path.join(ROOT, "tools", "compiler-replay.mjs");

const LATE = "its job had no time left for it";
/** How the reason of a package that needs a larger heap begins. */
export const HEAP = "it needs a heap over";

/** The runner's own (`packages.mjs`): a run made with others is `unlike` what it recorded. */
const GLOBALS = ["hostValue", "hostOther", "hostInit"];

/** The compiles of a record that differ in their diagnostics, one for each two hashes: `{ mode, modes, recorded }`. */
function runsOf({ modes = [] }) {
  const by = new Map();
  for (const { mode, base, head } of modes) {
    const recorded = [base, head].map(({ compile }) => compile?.diagnostics ?? null);
    if (recorded[0] === recorded[1]) continue;
    const key = recorded.join();
    if (!by.has(key)) by.set(key, { mode, modes: [], recorded });
    by.get(key).modes.push(mode);
  }
  return [...by.values()];
}

async function load(tree) {
  const at = (file) => import(pathToFileURL(path.join(tree, "dist", file)).href);
  const { compileProjectWithBackend: compile } = await at("src/compiler.js");
  const { CORE_BACKEND: backend } = await at("src/type-inference/core/backend.js");
  const { HELD_MODES: modes } = await at("tests/helpers/type-core-held-host.js");
  return { compile, backend, modes };
}

/** A creator's compile on `tree`: how it ended, its messages, and its diagnostics' hash as `packages.mjs` makes it. */
function made(tree, mode, files) {
  const held = tree.modes.find(({ name }) => name === mode);
  try {
    return held.run(() => {
      const { plan, diagnostics } = tree.compile(files, { globals: GLOBALS }, tree.backend);
      const text = JSON.stringify(diagnostics);
      return {
        ended: plan == null ? "errors" : "plan",
        texts: diagnostics.map(told),
        hash: createHash("sha256").update(text).digest("hex").slice(0, 16),
      };
    });
  } catch (error) {
    const ended = error?.name === "CandidateOutsideSlice" ? "declined" : "threw";
    return { ended, texts: null, hash: null };
  }
}

/** What two compiles differ in. */
function between(change, was, is) {
  const silent = [was, is].some(({ texts }) => texts === null);
  const apart = silent ? { new: [], gone: [], reworded: [] } : apartIn(was.texts, is.texts);
  const ended = was.ended === is.ended ? null : [was.ended, is.ended];
  const none = ended === null && Object.values(apart).every((items) => items.length === 0);
  return { change, ...apart, ended, other: none && was.hash !== is.hash };
}

/** The child (`package-messages-compile`): one package, from stdin, compiled on every tree; one line of its runs. */
export async function packageMessagesCompile() {
  const { folder, trees, runs } = JSON.parse(readFileSync(0, "utf8"));
  const files = filesOf(folder);
  const names = trees.map(([name]) => name);
  const loaded = [];
  for (const [, at] of trees) loaded.push(await load(at));
  const lines = runs.map(({ mode, modes, recorded }) => {
    const on = loaded.map((tree) => made(tree, mode, files));
    const [first, last] = [on[0], on.at(-1)];
    const moves = on
      .slice(1)
      .flatMap((is, k) =>
        on.length === 2 || (on[k].hash === is.hash && on[k].ended === is.ended)
          ? []
          : [between(names[k + 1], on[k], is)],
      );
    return {
      modes,
      unlike: ["base", "head"].filter((_, k) => [first, last][k].hash !== recorded[k]),
      at: [between(null, first, last), ...moves],
    };
  });
  process.stdout.write(`${JSON.stringify(lines)}\n`);
  return 0;
}

/** Why a package's process, of `heap` MB, gave no line. */
function failureOf({ error, signal, status, stderr }, heap, late) {
  if (late) return LATE;
  if (/heap out of memory|Reached heap limit/u.test(stderr)) return `${HEAP} ${heap} MB`;
  return `its process ended with ${error?.code ?? signal ?? status}`;
}

/** The step (`package-messages`), its arguments parsed by the entry. */
export function packageMessages({ positional, options }) {
  const { root: roots = [], tree = [], memory = "6500", timeout = "3600", within } = options;
  if (positional.length !== 1 || roots.length === 0 || tree.length < 2)
    throw new Usage("package-messages: give a file of records, a --root and two --tree or more");
  const trees = tree.map((each) => {
    const at = each.indexOf("=");
    return [each.slice(0, at), each.slice(at + 1)];
  });
  const until = Date.now() + Number(within ?? Infinity) * 1000;
  const heap = Math.min(
    Number(memory),
    Math.floor(Number(process.env.SX_MEM_MIB ?? Infinity) * 0.75),
  );
  const records = readFileSync(positional[0], "utf8").split("\n").filter(Boolean);
  for (const { name, root, ...record } of records.map((line) => JSON.parse(line))) {
    const runs = runsOf(record);
    if (runs.length === 0) continue;
    const print = (made) => process.stdout.write(`${JSON.stringify({ name, root, ...made })}\n`);
    const left = Math.floor(until - Date.now());
    if (left <= 0) {
      print({ failed: LATE });
      continue;
    }
    const child = spawnSync(
      process.execPath,
      [`--max-old-space-size=${heap}`, TOOL, "package-messages-compile"],
      {
        input: JSON.stringify({ folder: path.join(roots[root], name), trees, runs }),
        encoding: "utf8",
        timeout: Math.min(Number(timeout) * 1000, left),
        maxBuffer: 1 << 28,
        env: { ...process.env, NODE_OPTIONS: "" },
      },
    );
    const line = child.status === 0 ? child.stdout.split("\n", 1)[0] : "";
    print(
      line === ""
        ? { failed: failureOf(child, heap, Date.now() >= until) }
        : { runs: JSON.parse(line) },
    );
  }
  return 0;
}
