// What the compiler of a planted tree makes of one script's plan once its nodes are twins, beside the plan as compiled
// (`run.mjs show`, whose header says what it prints). It reads the tree's TypeScript with no build, so that an answer
// changed there by hand shows at once.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { sourceModules } from "../probe/syntax.mjs";
import { plantedTwins } from "./plant.mjs";
import { counted, engineOf, everyNode, planted } from "./play.mjs";

/** The lines apart of two texts, or the error alone where one is an error; `null` where they are equal. */
function linesApart(own, twin) {
  if (own === twin) return null;
  if (own.startsWith("!") || twin.startsWith("!"))
    return [own, twin].filter((side) => side.startsWith("!")).join("\n");
  const folder = mkdtempSync(path.join(tmpdir(), "kind-twins-show-"));
  try {
    writeFileSync(path.join(folder, "own"), `${own}\n`);
    writeFileSync(path.join(folder, "twin"), `${twin}\n`);
    const { stdout } = spawnSync("git", ["diff", "--no-index", "--no-color", "own", "twin"], {
      cwd: folder,
      encoding: "utf8",
      maxBuffer: 1 << 28,
    });
    return stdout.slice(stdout.indexOf("@@")).trimEnd();
  } finally {
    rmSync(folder, { recursive: true });
  }
}

const indented = (text) =>
  text.startsWith("!") ? text : JSON.stringify(JSON.parse(text), null, 1);

/** A module's text and its table, below it, with each constant and each entry of the table on lines of its own. */
function spread(code) {
  if (code.startsWith("!")) return code;
  const end = code.lastIndexOf("\n");
  const module = code
    .slice(0, end)
    .replace(/^const K = JSON\.parse\((".*")\);$/mu, (_line, constants) =>
      JSON.parse(JSON.parse(constants))
        .map((constant, at) => `K[${at}] = ${JSON.stringify(constant)}`)
        .join("\n"),
    );
  return `${module}\n${indented(code.slice(end + 1))}`;
}

/** What `run.mjs show` prints of `script` in the planted `tree`, and its exit status. */
export async function show(tree, script) {
  if (!existsSync(script)) return { lines: [`there is no ${script}`], status: 2 };
  const found = plantedTwins(tree);
  if (found === null)
    return { lines: [`${tree} holds no planting that ended: plant it, clean, first`], status: 2 };
  const { family, twins } = found;
  const load = sourceModules(tree);
  const at = (file) => load(path.posix.relative("src", file.replace(/\.js$/u, "")));
  const { compileSource } = await at("src/compiler.js");
  const { plan, diagnostics } = compileSource(readFileSync(script, "utf8"));
  if (plan === null)
    return {
      lines: [
        `${script} gives no plan:`,
        ...diagnostics.map(({ code, message, span }) => {
          const { line, column } = span.start;
          return `  ${line + 1}:${column + 1} ${code} ${message}`;
        }),
      ],
      status: 2,
    };
  const engine = await engineOf(at);
  const made = {
    facts: (one) => indented(engine.facts(one)),
    held: (one) => indented(engine.held(one)),
    release: (one) => spread(engine.code(one)),
    debug: (one) => spread(engine.code(one, { form: "debug" })),
    counted: (one) => spread(engine.code(one, { form: "counted" })),
  };
  const lines = [];
  let nodes = 0;
  let differs = false;
  for (const twin of twins) {
    const { pick, met } = counted(everyNode(family, [twin])(plan), null);
    const copy = planted(plan, family, pick);
    if (met() === 0) continue;
    nodes += met();
    lines.push(`${twin.as}: ${met()} of ${script}`);
    engine.adoptMark(copy, plan);
    for (const [name, make] of Object.entries(made)) {
      const apart = linesApart(make(plan), make(copy));
      if (apart !== null) differs = true;
      lines.push(apart === null ? `  ${name}: equal` : `  ${name}: differs\n${apart}`);
    }
  }
  if (nodes === 0)
    return {
      lines: [`${script} has no ${twins.map(({ of }) => of).join(" or ")} in its plan`],
      status: 2,
    };
  return { lines, status: differs ? 1 : 0 };
}
