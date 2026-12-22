import { parseArgs } from "node:util";
import { textDiff } from "./player-texts/diff.mjs";
import { inventory } from "./player-texts/inventory.mjs";
import { mergeCommit } from "./player-texts/merge.mjs";
import { writePins } from "./player-texts/pins.mjs";
import { termProblems } from "./player-texts/terms.mjs";

const HELP = `Usage:
  node tools/player-texts.mjs list [--at REF] [--json]
  node tools/player-texts.mjs check [--against REF] [--explain-inputs --json]
  node tools/player-texts.mjs check --write-pins
  node tools/player-texts.mjs diff BASE HEAD [--json]

Run from the repository root. Player and Debug text is read from the worktree
or the named commits. A commit predating the slot table uses the worktree table.
The overview lists source locations, Vue guards, mounts and quoted UI documents.
The diff groups text changes by component. Use --json for structured output.
check --write-pins writes the originSites changes the check's failures name into
player/text-slots.json, when every failure names one, then checks again.
check --against REF checks the commit git merge REF would make on HEAD, read from
git without a checkout, so uncommitted changes take no part; the verdict is the
one that merge and a check would give. It refuses (exit 2) a merge with conflicts,
and one whose text tool or package files differ from this checkout's, which it
runs with.
`;

function report(problems, label = "") {
  for (const {
    file,
    line,
    slot,
    expression,
    unresolved,
    origin,
    diagnostic,
    operand,
    opaque,
    pin,
  } of problems) {
    if (diagnostic) {
      process.stderr.write(`${label}${file}:${line}: ${diagnostic} ${expression}\n`);
      continue;
    }
    const where = `${origin.file}:${origin.line}`;
    process.stderr.write(
      `${label}${file}:${line} ${slot}: ${expression} has ${opaque ? "unclassified opaque text source" : operand ? "unrecognised text operand" : "unrecognised text source"} ${unresolved} (${where})${pin ? pinText(pin) : ""}\n`,
    );
  }
}

/**
 * What a declared field whose site an edit moved needs in player/text-slots.json's originSites, as [source site,
 * fields, receiving site]: the entry to add, and the entries of its fields the run reached nowhere, which it replaces.
 */
function pinText({ site, fields, receivingSite, unreached }) {
  return (
    `; its declaration stands, its site is not pinned: in player/text-slots.json's originSites, add ` +
    `${JSON.stringify([site, fields, receivingSite])} and remove ${JSON.stringify(unreached)}`
  );
}

function residualSummary(snapshot, label) {
  if (!snapshot.residuals.length) return;
  const groups = new Map();
  for (const residual of snapshot.residuals) {
    const key = JSON.stringify([residual.site, residual.fields, residual.issue]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(residual);
  }
  for (const group of groups.values()) {
    const [{ origin, owner, expression, fields, issue, operations, callback }] = group;
    const selected = [expression, ...fields].join(".");
    const operation =
      callback?.name ??
      operations
        ?.map(({ name, argument }) =>
          argument === undefined ? name : `${name}(${JSON.stringify(argument)})`,
        )
        .join(", ");
    const destinations = [
      ...new Set(group.map(({ destination, at }) => `${destination}:${at.line}`)),
    ].join(", ");
    process.stderr.write(
      `${label}${origin.file}:${origin.line}: unchecked opaque text ${owner}:${selected}${operation ? ` [${operation}]` : ""} -> ${destinations} (#${issue})\n`,
    );
  }
  process.stderr.write(`${label}${snapshot.residuals.length} unchecked opaque text projections\n`);
}

function showEntry(entry) {
  return [
    entry.audience,
    entry.component,
    entry.slot,
    `${entry.file}:${entry.line}`,
    `${entry.at.file}:${entry.at.line}`,
    [...entry.guards, ...(entry.sourceGuards ?? [])].join(" && ") || "unguarded",
    entry.mounts.map((mount) => showMount(mount, true)).join("; ") || "entry or mount not resolved",
    entry.quotedBy.join(", ") || "quoted by none",
    entry.text,
    entry.source ?? "",
    entry.destination ?? "",
  ].join("\t");
}

function showMount({ component, file, tag, name, line, guards }, showLine) {
  return [
    component,
    tag && name ? `<${tag} ${name}>` : tag ? `<${tag}>` : "",
    `(${file}${showLine ? `:${line}` : ""})`,
    guards.length ? `if ${guards.join(" && ")}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

function placement(entry) {
  const context = entry.mounts.map((mount) => showMount(mount, false));
  const guards = [...entry.guards, ...(entry.sourceGuards ?? [])];
  if (guards.length) context.unshift(`if ${guards.join(" && ")}`);
  return context.join(" in ");
}

function showDiff(groups) {
  for (const group of groups) {
    console.log(`## ${group.component}`);
    const item = (entry) => {
      const where = placement(entry);
      return `[${entry.audience}, ${entry.slot}] ${entry.text} (${entry.file}:${entry.line})${where ? ` · ${where}` : ""}`;
    };
    for (const entry of group.added) console.log(`+ ${item(entry)}`);
    for (const { before, after } of group.changed)
      console.log(`~ ${item(before)} → ${item(after)}`);
    for (const entry of group.removed) console.log(`- ${item(entry)}`);
  }
}

function run() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      at: { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" },
      against: { type: "string" },
      "explain-inputs": { type: "boolean" },
      "write-pins": { type: "boolean" },
    },
  });
  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const [command, base, head] = positionals;
  const root = process.cwd();
  const write = values["write-pins"];
  const { against } = values;
  if (
    (command === "list" || command === "check") &&
    positionals.length === 1 &&
    (command === "list"
      ? !values["explain-inputs"] && !write && against === undefined
      : !values.at &&
        !!values.json === !!values["explain-inputs"] &&
        !(write && (values.json || against !== undefined)))
  ) {
    const options = { includeDocs: command === "list", explain: values["explain-inputs"] };
    const merge = against === undefined ? undefined : mergeCommit(root, against);
    const ref = merge?.commit ?? values.at;
    // One result decides the pins written, the report, the JSON and the exit status.
    const failures = (result) =>
      command === "check" ? [...result.problems, ...termProblems(result.entries)] : result.problems;
    let result = inventory(root, ref, options);
    let problems = failures(result);
    const pins = problems.map(({ pin }) => pin);
    const writable = write && pins.length > 0 && pins.every(Boolean);
    if (writable) {
      const { added, removed } = writePins(root, pins);
      console.log(`Wrote player/text-slots.json's originSites: ${added} added, ${removed} removed`);
      result = inventory(root, values.at, options);
      problems = failures(result);
    }
    const { entries, files, table } = result;
    const unpinned = problems.filter(({ pin }) => !pin).length;
    // First, ahead of the failures: a caller that shows only a failure's first lines (check-changed) still names it.
    if (command === "check" && !write && problems.some(({ pin }) => pin))
      process.stderr.write(
        `node tools/player-texts.mjs check --write-pins writes the originSites changes named below${merge ? " after the merge" : ""}${unpinned ? ` once ${unpinned === 1 ? "the other failure is" : `the other ${unpinned} failures are`} fixed` : ""}\n`,
      );
    report(problems);
    residualSummary(result, "");
    if (command === "check" && write && !writable && problems.some(({ pin }) => pin))
      process.stderr.write(
        `not written: ${unpinned} of ${problems.length} failures name no originSites change\n`,
      );
    if (command === "list" && problems.length)
      process.stderr.write(
        `partial text list: ${values.at ?? "worktree"} has ${problems.length} unresolved inputs\n`,
      );
    if (table === "worktree fallback")
      process.stderr.write(`text slots at ${values.at ?? against}: ${table}\n`);
    if (command === "check") {
      if (values.json) console.log(JSON.stringify({ ...result, problems }, null, 2));
      else if (!problems.length)
        console.log(
          `Player texts${merge ? ` of HEAD ${merge.head.slice(0, 10)} merged with ${against} ${merge.other.slice(0, 10)}` : ""}: ${entries.length} entries checked across ${files} source files, ${result.residuals.length} unchecked opaque projections`,
        );
    } else if (values.json) {
      console.log(JSON.stringify({ entries, problems, residuals: result.residuals }, null, 2));
    } else {
      console.log(
        "Audience\tComponent\tSlot\tSource\tRendered at\tGuards\tMounted in\tQuoted by\tText\tDynamic source\tProducer destination",
      );
      for (const entry of entries) console.log(showEntry(entry));
    }
    return Number(problems.length > 0);
  }
  if (
    command === "diff" &&
    positionals.length === 3 &&
    !values.at &&
    against === undefined &&
    !values["explain-inputs"] &&
    !write
  ) {
    const before = inventory(root, base);
    const after = inventory(root, head);
    const groups = textDiff(before.entries, after.entries);
    for (const [ref, snapshot] of [
      [base, before],
      [head, after],
    ]) {
      report(snapshot.problems, `${ref} `);
      residualSummary(snapshot, `${ref} `);
      if (snapshot.table === "worktree fallback")
        process.stderr.write(`text slots at ${ref}: ${snapshot.table}\n`);
      if (snapshot.problems.length)
        process.stderr.write(
          `partial text diff: ${ref} has ${snapshot.problems.length} unresolved inputs\n`,
        );
    }
    if (values.json) console.log(JSON.stringify(groups, null, 2));
    else showDiff(groups);
    return Number(before.problems.length + after.problems.length > 0);
  }
  process.stderr.write(HELP);
  return 2;
}

try {
  process.exitCode = run();
} catch (error) {
  process.stderr.write(`player-texts: ${error.message}\n`);
  process.exitCode = 2;
}
