// One measurement of a built tree for the baseline (`baseline.mjs`): the page-timed pass (`pass.mjs`) under
// `phone-run.mjs`, read back as `{ failure, browser, battery, kinds }`, and `loaded`, what a player's browser loads from
// the tree, hashed: sha256 over each file of its `dist/player-app` but source maps (path and content) and its generated
// build of the fixture, by the manifest its server gives, which holds the hash of each file of it. The build writes its commit into the bundle and names each
// chunk by its content's hash, so the commit and those names' hashes are left out first: `loaded` moves with what the
// code does, not with each commit.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { charging, FLOOR_LEVEL } from "../phone-battery.mjs";
import { PACKAGE, startPageTimedServer } from "./serve.mjs";

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
// A chunk's name, `<name>-<8 characters of its content's hash>.<ext>`, and the text files that name chunks.
const CHUNK = /-[\w-]{8}(\.[a-z]+)$/u;
const TEXT = /\.(js|css|html|json)$/u;

/** What a player's browser loads from the built checkout `tree` at `commit`, hashed as the header says. */
export async function loadedHash(tree, commit) {
  const app = join(tree, "dist/player-app");
  const files = readdirSync(app, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.endsWith(".map"))
    .map((entry) => join(entry.parentPath, entry.name));
  // Longest first, so that no name is replaced inside a longer one.
  const names = [...new Set(files.map((file) => basename(file)))]
    .filter((name) => CHUNK.test(name))
    .sort((a, b) => b.length - a.length);
  const plain = (text) =>
    names
      .reduce((each, name) => each.replaceAll(name, name.replace(CHUNK, "$1")), text)
      .replaceAll(commit, "COMMIT");
  const lines = files.map((file) => {
    const path = plain(relative(app, file));
    return `${path}\0${sha256(TEXT.test(file) ? plain(readFileSync(file, "utf8")) : readFileSync(file))}`;
  });
  const server = await startPageTimedServer(tree, () => {});
  try {
    const reply = await fetch(
      `http://127.0.0.1:${server.address().port}/dev-package/${PACKAGE}/manifest.json`,
    );
    if (!reply.ok)
      throw new Error(
        `the tree's server gave ${reply.status} for the fixture's build: ${await reply.text()}`,
      );
    lines.push(`manifest.json\0${sha256(Buffer.from(await reply.arrayBuffer()))}`);
  } finally {
    server.close();
  }
  return `sha256:${sha256(lines.sort().join("\n"))}`;
}

/** A line of `battery.txt` (`phone-battery.mjs`' `batteryLine`) as `{ charging, level, temperature }` (°C); null where absent. */
function batteryOf(text, when) {
  const line = text.split("\n").find((each) => each.startsWith(`${when}: `));
  if (line === undefined) return null;
  const field = (name) => Number(new RegExp(`${name}: (\\d+)`, "u").exec(line)?.[1]);
  return {
    charging: charging({ status: field("status") }),
    level: field("level"),
    temperature: field("temperature") / 10,
  };
}

/**
 * The measurement in the `phone-run.mjs` folder `dir`, which ran `pass.mjs` and exited with `status`: its failure where
 * the run stopped (3, 4 and 5 are `phone-run.mjs`' own), ran out of time or the pass failed. Throws where the pass ended
 * without its `pass.json`, or where the run failed and `pass.json` says it played: the tool's own fault.
 */
export function readMeasurement(dir, status) {
  const read = (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "");
  const battery = read("battery.txt");
  const base = {
    browser: /versionName=(\S+)/u.exec(read("phone.txt"))?.[1] ?? null,
    battery: { before: batteryOf(battery, "before"), after: batteryOf(battery, "after") },
    kinds: null,
  };
  const failed = (reason, detail) => ({ failure: { reason, detail }, ...base });
  if (status === 3)
    return failed("phone-unreachable", read("connect.err").trim() || "connect.sh found no phone");
  if (status === 4)
    return failed(
      "battery-low",
      `${base.battery.before?.level} % before the run, under ${FLOOR_LEVEL} %`,
    );
  if (status === 5)
    return failed("battery-unread", "dumpsys battery could not be read before the run");
  if (/^probe ended after/mu.test(read("probe.log")))
    return failed("out-of-time", "the pass ran out of its 10 minutes");
  if (!existsSync(join(dir, "pass.json")))
    throw new Error(
      `the pass in ${dir} ended (${status}) without pass.json; its probe.log says why`,
    );
  const pass = JSON.parse(read("pass.json"));
  if (status !== 0 && pass.failure === null)
    throw new Error(`the run in ${dir} ended with ${status}, yet its pass.json says it played`);
  return { failure: pass.failure, ...base, kinds: pass.kinds };
}

/** One measurement of the built checkout `tree` into `dir` under `phone-run.mjs`, its progress on standard error. */
export function measure(tree, dir) {
  const here = import.meta.dirname;
  const run = spawnSync(
    process.execPath,
    [
      join(here, "../phone-run.mjs"),
      dir,
      "--minutes",
      "10",
      "--",
      process.execPath,
      join(here, "pass.mjs"),
      tree,
    ],
    { stdio: ["ignore", 2, "inherit"] },
  );
  if (run.status === 2 || run.status === null)
    throw new Error(`phone-run.mjs ended with ${run.status ?? run.signal}`);
  return readMeasurement(dir, run.status);
}
