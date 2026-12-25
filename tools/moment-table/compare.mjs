// What `run.mjs` runs in each of its queue jobs, given to it through `--in`, so that the two built trees need nothing of
// this tool; also by itself, on two built trees:
//
//   node --stack-size=3900 tools/moment-table/compare.mjs BASE_TREE HEAD_TREE ASKED.json I/N > ROWS.jsonl
//
// ASKED.json is `{ run, title, packages, scripts }`: an id of this one comparison, a line that names it, a folder of
// packages or null, and scripts `{ name, files, options }`, the options those of the compile. Beside them it always takes
// the repository's own scripts for the walk, as the head's test helpers hold them. The first line is `{ run, title,
// subjects }`, how many there are in all; then a line for each whose number is I modulo N, `{ at, name, package, ended,
// places, steps, apart, limit, audit }`:
//   ended    how the walk ended on each tree: `table`, `no program` (the compile ends before its type checker),
//            `stopped at <limit>` or `threw <error>`, which both have where something threw after the walks
//   places   how many entries the base's table has
//   apart    `{ count, sorts }`: how many entries differ, and by what became of an answer (`sortOf`, `table.mjs`; `inside`
//            for an entry that no answer tells apart) `{ count, first }`: how many answers, and the first `SHOWN` as text
//   steps    what each walk charged, where both made a table
//   limit    where they charged other steps: what each gives with the fewer of them as its limit, `its table`, `another
//            table`, or how it ended
//   audit    of a package, on the head: `{ found, compared }`, each finding `<rule> <place>`, as `moment-audit.ts` rules
// The row of a package holds its name's hash (`hashOf`), its files' numbers, places, kinds, marks and counts. Of a
// property, of a field that this tool does not know and of an error it says only that there is one, or its class.
// A tree may print what it reads, so packages are read and walked in a process of their own, whose standard output and
// standard error are thrown away and which sends back the row alone; the scripts in another, which prints to the job's
// log. This one reads no package. Not stopped is a walk that itself writes a file or sends on the row's channel.
import { fork } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { hashOf } from "../refusal-count-modes.mjs";
import { folderPackages, readPackage } from "../refusal-count-packages.mjs";
import { Contents, differences, said, tableOf } from "./table.mjs";

/** More steps than any script takes: a walk ends by itself. */
const NO_LIMIT = 1e11;
/** How many answers of a sort are written out for one script. */
const SHOWN = 50;
/** The first argument of a process that answers subjects. */
const ANSWER = "--answer";
/** The sizes at which the growth shapes are compared. */
const SIZES = [3, 27];
/** Where the growth shapes of the type core's tests stand, by file. */
const SHAPES = {
  "work-gates": ["WORK_FAMILIES"],
  narrowing: ["NARROWING_FAMILIES"],
  admission: ["ADMISSION_FAMILIES", "JOIN_REACH_FAMILIES"],
  candidates: ["HOT_CANDIDATE_FAMILIES"],
  inherited: ["INHERITED_FIELD_FAMILIES"],
};

/** What `names` give in the built module `path` of the tree `root`; one that it lacks ends the job. */
async function from(root, path, ...names) {
  const module = await import(pathToFileURL(join(root, "dist", `${path}.js`)).href);
  for (const name of names)
    if (!(name in module)) throw new Error(`${root} has no ${name} in ${path}`);
  return module;
}

async function treeOf(root) {
  const core = "src/type-inference/core";
  return {
    ...(await from(root, "src/compiler", "compileProjectWithBackend")),
    ...(await from(root, `${core}/program`, "CoreProgram")),
    ...(await from(root, `${core}/definitions`, "DefinitionIndex")),
    ...(await from(root, `${core}/moments/moments`, "momentsOf")),
    ...(await from(root, `${core}/moments/values`, "kindsIn")),
  };
}

/** The script with a line that has nothing to do with it before each of its own, as `moments.test.ts` sets it. */
const besideOthers = (script) =>
  `let beside = 1\n${script.replaceAll(/^(?=[a-z])/gm, "beside += 1\n")}`;

/** The repository's own scripts for the walk: its rows, by themselves and beside other lines, the flow corpus, the growth shapes. */
async function repositoryScripts(root) {
  const helpers = "tests/helpers/type-core";
  const { MOMENT_ROWS, ROW_HOST_VALUES } = await from(
    root,
    `${helpers}/moment-rows`,
    "MOMENT_ROWS",
    "ROW_HOST_VALUES",
  );
  const { FLOW_PROGRAMS, HOST_GLOBALS } = await from(
    root,
    `${helpers}/type-core-flow-programs`,
    "FLOW_PROGRAMS",
    "HOST_GLOBALS",
  );
  const { filesOf } = await from(root, `${helpers}/type-core-flow-oracle`, "filesOf");
  const hosts = { globals: Object.keys(ROW_HOST_VALUES) };
  const scripts = MOMENT_ROWS.flatMap(({ script, files = {} }, row) =>
    [
      [`row ${row}`, script],
      [`row ${row} beside other lines`, besideOthers(script)],
    ].map(([name, source]) => ({
      name,
      files: [
        { path: "main.tease", source },
        ...Object.entries(files).map(([path, text]) => ({ path, source: text })),
      ],
      options: hosts,
    })),
  );
  for (const program of FLOW_PROGRAMS)
    scripts.push({
      name: `flow ${program.name}`,
      files: [...filesOf(program)],
      options: { globals: [...HOST_GLOBALS] },
    });
  for (const [file, lists] of Object.entries(SHAPES)) {
    const module = await from(root, `${helpers}/families/${file}`, ...lists);
    for (const { name, program } of lists.flatMap((list) => module[list]))
      for (const size of SIZES)
        scripts.push({
          name: `shape ${name} at ${size}`,
          files: [...program(size)],
          options: { globals: ["hostValue"] },
        });
  }
  return scripts;
}

const HANDED = new Error("handed over");
/** The program of a subject as the compiler hands it to its type checker, or null where the compile ends before. */
function requestOf(tree, { files, options }) {
  let request = null;
  const analyze = (made) => {
    request = made;
    throw HANDED;
  };
  try {
    const { diagnostics } = tree.compileProjectWithBackend(files, options, {
      name: "core",
      analyze,
    });
    // (a compiler that asks for its type checker in another way must not read as a script that does not compile)
    if (!diagnostics.some(({ severity }) => severity === "error"))
      throw new Error("the compile ended well and asked no type checker");
  } catch (error) {
    if (error !== HANDED) throw error;
  }
  return request;
}

/** The walk of `request` on `tree`: its table, what was charged `before` it, and its own `steps`. */
function walked(tree, request, contents) {
  const program = new tree.CoreProgram(request);
  program.index();
  const definitions = new tree.DefinitionIndex(program);
  const before = program.work.total;
  const moments = tree.momentsOf(program, definitions);
  const steps = program.work.total - before;
  return { program, definitions, before, steps, table: tableOf({ program, moments }, contents) };
}

const limited = (request, limit) => ({
  ...request,
  options: { ...request.options, typeAnalysisWorkLimit: limit },
});

/** How a throw of `error` is written; its message only where it may be `told`. */
const threw = (error, told) => `threw ${told ? error : error?.constructor?.name}`;

/** What `made` gives as `{ ended: "table", … }`, or how it ended. */
function endOf(made, told) {
  try {
    const walk = made();
    return walk === null ? { ended: "no program" } : { ended: "table", ...walk };
  } catch (error) {
    if (error?.name === "BudgetExhausted") return { ended: `stopped at ${error.limit}` };
    return { ended: threw(error, told) };
  }
}

/** How a subject's differences and findings are written, a package's without a word of it (the header). */
function wordsFor({ files, package: packaged }, request, kindsIn) {
  const paths = files.map(({ path }) => path).sort();
  const fileText = (index) => {
    const { path } = request.files[index];
    return packaged ? `file ${paths.indexOf(path) + 1}` : path;
  };
  const placeText = ({ site, kind }) => {
    if (site === null) return `no place in the source (${kind.kind})`;
    const lines = request.files[site.file].source.slice(0, site.start).split("\n");
    return `${fileText(site.file)}:${lines.length}:${lines.at(-1).length + 1}`;
  };
  const partText = (field, part) => {
    if (part === undefined) return "none";
    if (field === "kinds") return kindsIn(part).join("|") || "none";
    const counts = ["marks", "length"].includes(field) && typeof part === "number";
    return field === null || typeof part === "object" || (packaged && !counts)
      ? "some"
      : String(part);
  };
  const property = (name) => (packaged ? "a property" : `property ${name}`);
  const stepText = (step) => {
    if (typeof step === "string") return step;
    const { field, key } = step;
    if (field === "parts") return property(key);
    return `${field} ${packaged && typeof key !== "number" ? "at a key" : key}`;
  };
  return {
    /** An answer that differs about a place. */
    answer: ({ when, place }, { path, base, head }) => {
      const steps = path.map((step) => (step === "element" ? step : property(step)));
      return `${[`${when} ${placeText(place)}`, ...steps].join(", ")}: ${base} | ${head}`;
    },
    /** Where the values of a place part that every answer about it leaves alike. */
    inside: ([was, is], contents) => {
      if (was === undefined || is === undefined) {
        const { when, place } = was ?? is;
        const ends = [was, is].map((side) => (side === undefined ? "not in the table" : "there"));
        return `${when} ${placeText(place)}: ${ends.join(" | ")} (${said((was ?? is).ask([]))})`;
      }
      const { steps, field, base, head } = contents.parting(was.content, is.content);
      const names = [...steps.map(stepText), field ?? "there"];
      const where = [`${was.when} ${placeText(was.place)}`, ...names].join(", ");
      return `${where}: ${partText(field, base)} | ${partText(field, head)} (${said(was.ask([]))})`;
    },
    // (`<rule>: <name> at <file>:<line from 0, or the kind of a node without one>`, or `<rule>: <name> at a block`)
    finding: (text) => {
      const [, rule, where] = /^(\w+): .* at (a block|\S+)$/su.exec(text);
      if (where === "a block") return `${rule} ${where}`;
      const [file, at] = where.split(":");
      return `${rule} ${fileText(file)}:${/^\d+$/u.test(at) ? Number(at) + 1 : "no line"}`;
    },
  };
}

/** What became of the answers about the places `apart` (`differences`): by sort, how many and the first of them as text. */
function sorted(apart, contents, words) {
  const sorts = {};
  const add = (sort, text) => {
    sorts[sort] ??= { count: 0, first: [] };
    sorts[sort].count += 1;
    if (sorts[sort].first.length < SHOWN) sorts[sort].first.push(text());
  };
  for (const { sides, answers } of apart) {
    const entry = sides[1] ?? sides[0];
    for (const answer of answers) add(answer.sort, () => words.answer(entry, answer));
    if (answers.length === 0) add("inside", () => words.inside(sides, contents));
  }
  return sorts;
}

/** One subject on both trees: its row, but for its number (the header), where nothing throws after the walks. */
function comparedRow(trees, subject, statesOf, audit) {
  const { name, package: packaged } = subject;
  const contents = new Contents();
  const requests = [];
  const sides = trees.map((tree, side) =>
    endOf(() => {
      requests[side] = requestOf(tree, subject);
      return requests[side] === null ? null : walked(tree, requests[side], contents);
    }, !packaged),
  );
  const row = { name, package: packaged, ended: sides.map(({ ended }) => ended) };
  const [base, head] = sides;
  if (head.table === undefined) return row;
  const words = wordsFor(subject, requests[1], trees[1].kindsIn);
  if (base.table !== undefined) {
    const apart = differences(base.table, head.table, contents);
    row.places = base.table.size;
    row.apart = { count: apart.length, sorts: sorted(apart, contents, words) };
    row.steps = [base.steps, head.steps];
    if (base.steps !== head.steps) {
      const fewest = Math.min(base.steps, head.steps);
      row.limit = trees.map((tree, side) => {
        const { before, table } = sides[side];
        const request = limited(requests[side], before + fewest);
        const again = endOf(() => walked(tree, request, contents), !packaged);
        if (again.table === undefined) return again.ended;
        const same = differences(table, again.table, contents).length === 0;
        return same ? "its table" : "another table";
      });
    }
  }
  if (packaged) {
    const states = statesOf(head.program, head.definitions);
    const { found, compared } = audit(head.program, head.definitions, states);
    row.audit = { found: found.map(words.finding), compared };
  }
  return row;
}

/** One subject on both trees: its row, but for its number (the header). */
function rowOf(trees, subject, statesOf, audit) {
  const { name, package: packaged } = subject;
  try {
    return comparedRow(trees, subject, statesOf, audit);
  } catch (error) {
    const ended = threw(error, !packaged);
    return { name, package: packaged, ended: [ended, ended] };
  }
}

/** In a process of its own: loads the trees and answers each subject it is sent with its row. */
function answer([baseRoot, headRoot]) {
  const loaded = (async () => {
    const trees = [await treeOf(baseRoot), await treeOf(headRoot)];
    const path = "tests/helpers/type-core/moment-audit";
    const { audit, auditedWalk } = await from(headRoot, path, "audit", "auditedWalk");
    return { trees, audit, statesOf: await auditedWalk() };
  })();
  const send = ({ trees, audit, statesOf }, { folder, ...subject }) => {
    // (a package that holds a link is no list)
    const files = folder === undefined ? subject.files : [...readPackage(folder)];
    const options = { ...subject.options, typeAnalysisWorkLimit: NO_LIMIT };
    process.send(rowOf(trees, { ...subject, files, options }, statesOf, audit));
  };
  // (what throws here is caught nowhere, so it ends this process, and the job with it)
  process.on("message", (subject) => void loaded.then((made) => send(made, subject)));
}

/** What answers the subjects of one kind (the header): a function that gives a subject's row, with its `end`. */
function answering(what, roots, output) {
  const child = fork(import.meta.filename, [ANSWER, ...roots], {
    stdio: ["ignore", output, output, "ipc"],
  });
  const ended = once(child, "exit").then(([code, signal]) => {
    throw new Error(`the process that walks the ${what} ended early (${code ?? signal})`);
  });
  const row = async (subject) => {
    child.send(subject);
    const [made] = await Promise.race([once(child, "message"), ended]);
    return made;
  };
  return Object.assign(row, {
    end: () => {
      ended.catch(() => {});
      child.disconnect();
    },
  });
}

/** Writes the rows of the subjects whose number is `own` modulo `shares`. */
async function lead([baseRoot, headRoot, asked, share]) {
  const [own, shares] = share.split("/").map(Number);
  const { run, title, packages, scripts } = JSON.parse(readFileSync(asked, "utf8"));
  const subjects = [
    ...[...(await repositoryScripts(headRoot)), ...scripts].map((script) => ({
      ...script,
      package: false,
    })),
    ...(packages === null ? [] : folderPackages(packages, false, "moment-table")).map(
      ({ name, sent }) => ({ name: hashOf(name), folder: sent.root, options: {}, package: true }),
    ),
  ];
  const say = (row) => process.stdout.write(`${JSON.stringify(row)}\n`);
  say({ run, title, subjects: subjects.length });
  const roots = [baseRoot, headRoot];
  const [ofScripts, ofPackages] = [
    answering("scripts", roots, 2),
    answering("packages", roots, "ignore"),
  ];
  for (const [at, subject] of subjects.entries())
    if (at % shares === own)
      say({ at, ...(await (subject.package ? ofPackages : ofScripts)(subject)) });
  for (const { end } of [ofScripts, ofPackages]) end();
}

if (import.meta.main) {
  const [first, ...rest] = process.argv.slice(2);
  if (first === ANSWER) answer(rest);
  else await lead([first, ...rest]);
}
