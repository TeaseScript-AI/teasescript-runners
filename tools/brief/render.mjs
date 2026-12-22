// The text an agent is started with, from its fields only (`brief.mjs`; fields and limits in
// `docs/agents/start-fields.json`). The brief gate (`gate.mjs`) admits a start only with this text, unchanged, as the
// copy of this tool in the gate's tree renders it.
//
//   node tools/brief/render.mjs FIELDS.json
//
// FIELDS.json: { "role", "item": <issue or pull request number>, "branch", "base": <full SHA>, "task",
//   "inScope": [paths], "outOfScope": [paths], "settled": [{ "text", "address" }], "deliver", "evidence",
//   "queueOwner" }. Which address settles what: `SETTLES` in `brief.mjs`, as `--help` prints it. The evidence folder
//   may begin `~/`; the text names it by its absolute path.
// It prints the text, or each refusal with its reason (exit 1); exit 2 for usage, no token or a forge that does not
// answer. Without the token it renders nothing: the gate refuses a brief whose item or address does not resolve.

import { readFileSync } from "node:fs";

import { forgeFromEnvironment, ForgeError, redactingOutput } from "../issues/forge.mjs";
import { forgeResolver, Unavailable } from "./addresses.mjs";
import { check, CONFIG_PATH, loadConfig, render, resolveFields, ROOT, SETTLES } from "./brief.mjs";

const USAGE = "usage: node tools/brief/render.mjs FIELDS.json\n";
const HELP =
  `${USAGE}\nFIELDS.json: { "role", "item": <issue or pull request number>, "branch", "base": <full SHA>, "task",\n` +
  `  "inScope": [paths], "outOfScope": [paths], "settled": [{ "text", "address" }], "deliver", "evidence",\n` +
  `  "queueOwner" }; their limits: ${CONFIG_PATH}.\n` +
  `Settled addresses: ${SETTLES}.\n` +
  'The evidence folder may begin "~/"; the brief names it by its absolute path.\n' +
  "Prints the brief, or each refusal with its reason (exit 1); exit 2 for usage, no token or a forge that does not " +
  "answer.\n";
const NO_TOKEN =
  "the token is needed to resolve the item and the settled entries' addresses on the forge, which the gate requires " +
  "to resolve";

export async function run({ argv, env, stdout, stderr, fetch, readText }) {
  const out = redactingOutput(stdout, env);
  const err = redactingOutput(stderr, env);
  if (argv.length === 1 && argv[0] === "--help") return (out.write(HELP), 0);
  if (argv.length !== 1) return (err.write(USAGE), 2);
  let fields;
  try {
    fields = JSON.parse(readText(argv[0]));
  } catch (error) {
    err.write(`${argv[0]}: ${error.message}\n`);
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
    if (problems.length === 0)
      problems = await resolveFields(fields, forgeResolver(forge, fetch, ROOT));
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
