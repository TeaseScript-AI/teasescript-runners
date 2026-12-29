// `aside` compiles each route-only area difference and each differing set source through the candidate route
// (`publishedRoute`) on both trees in one queue job as `<prefix>-aside`: a row agrees where the plan's JSON text
// (`jsonText`, without its version) is byte-equal and the route's text is equal once every pattern of the declaration file is removed. The
// declaration file is a JSON list of `{ "pattern": <regular expression source>, "reason": <why its text may differ> }`,
// passed as an argument and never read from elsewhere; the report prints each pattern with its reason. Each row also
// counts both plans' checks (`planChecks`). A row names its part, its place in the replay's plan (`rowPlace`) and its
// mode; the job writes them as a framed record (`frames.mjs`, kind `aside`) of that plan, and refuses (exit 2) before it
// compiles where `jobFault` finds it not the plan's.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  FIRST_RUN_MEM,
  MODES,
  MODE_OF,
  Usage,
  usage,
  casesExport,
  casesFile,
  inTemporaryFolder,
  queue,
} from "./common.mjs";
import { comparedOf } from "../../tests/families/baseline-key.mjs";
import { planRead } from "../../tests/families/coverage.mjs";
import { FRAME, framer } from "../../tests/families/frames.mjs";
import { sourceKey } from "../../tests/families/sources.mjs";
import { corpusRead, unitResolver } from "../../tests/families/units.mjs";
import { report, treesFault } from "./collect.mjs";
import { resultsOf } from "./results.mjs";

/** A declaration file's patterns: each `{ pattern, reason }`, compiled; a malformed one is a usage error. */
export function declarations(text) {
  let list;
  try {
    list = JSON.parse(text);
  } catch (error) {
    throw new Usage(`the declaration file is no JSON: ${error.message}`);
  }
  if (!Array.isArray(list) || list.length === 0)
    throw new Usage("the declaration file is a non-empty JSON list");
  return list.map((entry) => {
    if (
      typeof entry?.pattern !== "string" ||
      typeof entry?.reason !== "string" ||
      entry.reason.trim() === ""
    )
      throw new Usage("each declaration has a `pattern` and a `reason`");
    return { ...entry, regex: new RegExp(entry.pattern, "gu") };
  });
}

/** What `read` gives of a job's input `what`; one it cannot read or parse is a usage error. */
function inputOf(what, read) {
  try {
    return read();
  } catch (error) {
    throw new Usage(`${what} cannot be read: ${error.message}`);
  }
}

const declarationsOf = (file) =>
  declarations(inputOf("the declaration file", () => readFileSync(file, "utf8")));

/** `text` with every declared pattern removed. */
export const setAside = (text, declared) =>
  declared.reduce((t, { regex }) => t.replace(regex, ""), text);

export function aside({ positional: [prefix, base, head], options }) {
  if (head === undefined || options.owner === undefined || options.declare === undefined)
    throw usage("aside");
  const declared = declarationsOf(options.declare);
  const cases = casesFile();
  const r = report(prefix, resultsOf(prefix, options), options.replace);
  const rows = [
    ...r.differences
      .filter((d) => d.routeOnly)
      .map(({ area, place, mode, files, globals }) => ({
        part: area,
        place,
        mode,
        files,
        globals,
      })),
    ...[...new Set(r.set.differences.map((d) => d.place))].map((place) => ({ part: "set", place })),
  ];
  // (`sx-job submit` copies `--in rows.jsonl` before it returns)
  return inTemporaryFolder((folder) => {
    writeFileSync(
      path.join(folder, "rows.jsonl"),
      rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
    );
    writeFileSync(path.join(folder, "stored.json"), JSON.stringify([...r.stored]));
    for (const { pattern, reason } of declared)
      process.stdout.write(`set aside: /${pattern}/ (${reason})\n`);
    for (const id of queue([
      "submit",
      "--name",
      `${prefix}-aside`,
      "--owner",
      options.owner,
      "--campaign",
      `${prefix}-aside`,
      "--commit",
      `base=${base}`,
      "--commit",
      `head=${head}`,
      "--data",
      cases,
      "--mem",
      FIRST_RUN_MEM.aside,
      "--timeout",
      "3h",
      "--in",
      `rows.jsonl=${path.join(folder, "rows.jsonl")}`,
      "--in",
      `declare.json=${options.declare}`,
      "--in",
      `plan.json=${r.planFile}`,
      "--in",
      `stored.json=${path.join(folder, "stored.json")}`,
      "--",
      "bash",
      "-c",
      `${casesExport(cases)}node "$SX_TREE_head/tools/compiler-replay.mjs" aside-run ` +
        '"$SX_TREE_base" "$SX_TREE_head" "$SX_IN/rows.jsonl" "$SX_IN/declare.json" "$SX_IN/plan.json" ' +
        '"$SX_IN/stored.json" "$SX_OUT/aside.jsonl"',
    ]))
      process.stdout.write(`${id}\n`);
    return 0;
  });
}

function jobFault(plan, stored, trees, rows) {
  const set = plan.parts.find(({ part }) => part === "set");
  return (
    treesFault(plan, stored, trees) ??
    (rows.some((row) => row.part === "set") &&
    inputOf("aside-run: the corpus", () => corpusRead().digest) !== set?.comparison.cases
      ? "the corpus is not the plan's"
      : undefined)
  );
}

/** On a queue worker: each row compiled on both built trees (`aside`'s job). */
export async function asideRun({
  positional: [base, head, rows, declare, planFile, storedFile, out],
}) {
  const declared = declarationsOf(declare);
  const planned = planRead(planFile);
  if (planned.refused !== undefined) throw new Usage(planned.refused);
  const asked = inputOf("aside-run: the agenda", () =>
    readFileSync(rows, "utf8")
      .split("\n")
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line)),
  );
  const trees = [comparedOf(base), comparedOf(head)];
  const stored = inputOf(
    "aside-run: stored.json",
    () => new Map(JSON.parse(readFileSync(storedFile, "utf8"))),
  );
  const fault = jobFault(planned.plan, stored, trees, asked);
  if (fault !== undefined) throw new Usage(`aside-run: ${fault}`);
  const load = async (tree) =>
    import(pathToFileURL(path.join(tree, "dist/tests/helpers/type-core-oracles.js")).href);
  const [b, h] = [await load(base), await load(head)];
  const { planChecks } = await import(
    pathToFileURL(path.join(head, "dist/tests/helpers/plan-checks.js")).href
  );
  const unitOf = unitResolver(head);
  const units = [];
  for (const row of asked)
    if (row.part !== "set") {
      if (JSON.parse(row.place)[2] !== sourceKey(row))
        throw new Usage(`aside-run: ${row.place}'s files are not of its place`);
      units.push(row);
    } else {
      const [name, key] = JSON.parse(row.place);
      const { unit } = await unitOf({ set: "corpus", name, key });
      if (unit === undefined) throw new Usage(`aside-run: the corpus holds no ${row.place}`);
      for (const mode of MODES)
        units.push({ ...row, mode, files: unit.files, globals: unit.globals });
    }
  const written = framer("aside", (text) => appendFileSync(out, text), {
    refused: (why) => {
      throw new Usage(why);
    },
  });
  written.header({
    frame: FRAME,
    plan: { digest: planned.digest },
    trees,
    cases: units.some((u) => u.part === "set") ? corpusRead().digest : null,
  });
  let agreed = 0;
  for (const u of units) {
    const route = (o) =>
      o.inMode(MODE_OF[u.mode], () => o.publishedRoute(u.files, u.globals ?? ["hostValue"]));
    const [rb, rh] = [route(b), route(h)];
    const plan = (o, x) =>
      x.plan === "outside" ? "outside" : o.jsonText(x.plan && { ...x.plan, version: undefined });
    const [pb, ph] = [plan(b, rb), plan(h, rh)];
    if (pb === undefined || ph === undefined) throw new Usage(`no JSON text of ${u.place}'s plan`);
    const checks = (x) => (x.plan === "outside" || x.plan === null ? null : planChecks(x.plan));
    const row = {
      part: u.part,
      place: u.place,
      mode: u.mode,
      planEqual: pb === ph,
      textEqual: rb.text === rh.text,
      asideEqual: setAside(rb.text, declared) === setAside(rh.text, declared),
      checks: [checks(rb), checks(rh)],
    };
    if (row.planEqual && row.asideEqual) agreed += 1;
    written.row(row);
  }
  written.close({ rows: units.length, agreed });
  written.end(null);
  return 0;
}
