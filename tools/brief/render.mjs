// The text an agent is started with, from its fields only (`brief.mjs`; fields and limits in
// `docs/agents/start-fields.json`). A coordinator starts an agent with this text, unchanged
// (docs/DEVELOPMENT-WORKFLOW.md#briefs).
//
//   node tools/brief/render.mjs FIELDS.json [--answer FILE]
//
// FIELDS.json: { "role", "item": <issue or pull request number>, "branch", "base": <full SHA>, "task",
//   "inScope": [paths], "outOfScope": [paths], "settled": [{ "text", "address" }], "deliver", "evidence",
//   "queueOwner" }. Which address settles what: `SETTLES` in `brief.mjs`, as `--help` prints it. The evidence folder
//   may begin `~/`; the text names it by its absolute path.
// A pull request's first review round and a final review need `--answer`: the file with the builder's own answer to the
// question those reviews ask (`QUESTION`). The text never names it, and it is no field because the reviewer often gets
// FIELDS.json with the evidence folder.
// It prints the text, or each refusal with its reason (exit 1); exit 2 for usage, no token or a forge that does not
// answer. Without the token it renders nothing: a brief names only an item and addresses that resolve.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { forgeFromEnvironment, ForgeError, redactingOutput } from "../issues/forge.mjs";
import { forgeResolver, Unavailable } from "./addresses.mjs";
import {
  check,
  CONFIG_PATH,
  evidenceFolder,
  loadConfig,
  render,
  resolveFields,
  ROOT,
  SETTLES,
} from "./brief.mjs";

const USAGE = "usage: node tools/brief/render.mjs FIELDS.json [--answer FILE]\n";
const HELP =
  `${USAGE}\nFIELDS.json: { "role", "item": <issue or pull request number>, "branch", "base": <full SHA>, "task",\n` +
  `  "inScope": [paths], "outOfScope": [paths], "settled": [{ "text", "address" }], "deliver", "evidence",\n` +
  `  "queueOwner" }; their limits: ${CONFIG_PATH}.\n` +
  `Settled addresses: ${SETTLES}.\n` +
  'The evidence folder may begin "~/"; the brief names it by its absolute path.\n' +
  "A pull request's first review round and a final review need --answer: the file with the builder's own answer to the\n" +
  "question those reviews ask, outside the evidence folder. The brief never names it; a refusal says what to write.\n" +
  "Prints the brief, or each refusal with its reason (exit 1); exit 2 for usage, no token or a forge that does not " +
  "answer.\n";
const NO_TOKEN =
  "the token is needed to resolve the item and the settled entries' addresses on the forge: a brief names only those " +
  "that resolve";
// The question of docs/DEVELOPMENT-WORKFLOW.md, "Build, ask, build again".
const QUESTION =
  "With what you know now, if you had not started yet: what would you build differently, and what would that take " +
  "away? And what would you keep as it is, and what shows that it is good? What would a creator or player miss if we " +
  "left this out, or did it much simpler?";
const ask = (more) =>
  "Before this review starts, the change's builder (a coordinator who starts it asks the builder) answers in a file:\n" +
  `  "${QUESTION}"\n` +
  "  Keep the file where the reviewer does not look: outside the evidence folder and any folder the task names. Post it " +
  `on the pull request once the review stands there.\n  ${more}\n` +
  "  Then: node tools/brief/render.mjs FIELDS.json --answer FILE";
const PROFILE = /^[\s*-]*Profile:\**[ \t]*[^\s*]/mu;

/** Why the review of `fields` cannot start without more of the builder's answer, as problems; none where it can. */
async function answerProblems(answer, fields, { config, resolver, readText }) {
  const first =
    fields.role === "round reviewer" &&
    fields.deliver === "review round comment" &&
    (await resolver.hasRound(fields.item)) === false;
  if (!first && fields.role !== "final reviewer") return [];
  const more = first
    ? 'For a first round the file also has a line "Profile:", with the profile\'s path or why the change needs none.'
    : "A final review asks it again, so the answer to the first round does not do.";
  const refused = (why) => [{ code: "answer", detail: `${why}. ${ask(more)}` }];
  if (answer === undefined) return refused("the builder's answer is missing");
  const file = resolve(answer);
  if (file.startsWith(`${resolve(evidenceFolder(fields.evidence, config))}/`))
    return refused(`${file} is in the evidence folder`);
  let text;
  try {
    text = readText(file);
  } catch (error) {
    return refused(`the builder's answer cannot be read (${error.message})`);
  }
  if (text.trim() === "") return refused(`${file} is empty`);
  if (first && !PROFILE.test(text))
    return refused(`${file} has no line "Profile:" that says something`);
  return [];
}

export async function run({ argv, env, stdout, stderr, fetch, readText }) {
  const out = redactingOutput(stdout, env);
  const err = redactingOutput(stderr, env);
  if (argv.length === 1 && argv[0] === "--help") return (out.write(HELP), 0);
  const [path, option, answer, ...rest] = argv;
  if (
    path === undefined ||
    rest.length > 0 ||
    (option !== undefined && (option !== "--answer" || !answer))
  )
    return (err.write(USAGE), 2);
  let fields;
  try {
    fields = JSON.parse(readText(path));
  } catch (error) {
    err.write(`${path}: ${error.message}\n`);
    return 2;
  }
  const config = loadConfig(ROOT, env.HOME || undefined);
  let problems = check(fields, config);
  let forge;
  try {
    if (problems.length === 0) forge = forgeFromEnvironment(env);
  } catch (error) {
    if (!(error instanceof ForgeError)) throw error;
    return (err.write(`render.mjs: ${error.message}; ${NO_TOKEN}\n`), 2);
  }
  try {
    if (problems.length === 0) {
      const resolver = forgeResolver(forge, fetch, ROOT);
      problems = await resolveFields(fields, resolver);
      problems.push(...(await answerProblems(answer, fields, { config, resolver, readText })));
    }
  } catch (error) {
    if (!(error instanceof Unavailable || error instanceof ForgeError)) throw error;
    err.write(`cannot read the forge: ${error.message}\n`);
    return 2;
  }
  if (problems.length > 0) {
    for (const { code, detail } of problems) err.write(`${code}: ${detail}\n`);
    return 1;
  }
  out.write(`${render(fields, config)}\n`);
  return 0;
}

if (import.meta.main)
  process.exitCode = await run({
    argv: process.argv.slice(2),
    env: process.env,
    stdout: process.stdout,
    stderr: process.stderr,
    fetch: globalThis.fetch,
    readText: (path) => readFileSync(path, "utf8"),
  });
