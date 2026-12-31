import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test, { type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { gunzipSync, gzipSync } from "node:zlib";

import { PackageFolder } from "../../playground/package-folder.js";
import { preparePublications } from "../../playground/prepare-publications.js";
import { PublicationStore, type RunningBuild } from "../../playground/publication-store.js";
import { catalogKey, PublishedTeases } from "../../playground/published-script.js";
import { createPlaygroundServer } from "../../playground/server.js";
import { closeAfter, get, listening, onFreePort, writableCopy } from "./http-fixture.js";

// Publications prepared before a server needs them (#9544): a server gives only what its own build made of the package
// as it is now, and compiles any other.

const LAUNCH = fileURLToPath(new URL("../../playground/launch.js", import.meta.url));
const packages = fileURLToPath(new URL("../../../tests/fixtures/packages/", import.meta.url));
const run = promisify(execFile);

async function temporary(context: TestContext): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), "teasescript-publications-"));
  context.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
}

test("a server gives what its build prepared, the same as it compiles, and compiles a package that changed since, one whose file is damaged or another's, and all once its build has no name", async (context) => {
  const root = await temporary(context);
  const folder = await temporary(context);
  const ids = ["house", "porch", "broken"];
  for (const id of ids) await writableCopy(join(packages, id), join(root, id));
  let build: ReturnType<RunningBuild> = { name: "this" };
  await preparePublications(root, folder, [], () => build);
  const store = new PublicationStore(folder, () => build);
  for (const id of ids) {
    const catalog = await new PackageFolder(join(root, id)).scan();
    const compiled = new PublishedTeases().of(id, catalog);
    for (const form of ["release", "debug"] as const)
      assert.deepEqual(await store.read(id, catalogKey(catalog), form), await compiled(form));
  }

  const served = async (publications: { publications?: string }) => {
    const server: Server = createPlaygroundServer({
      packagesRoot: root,
      ...publications,
      build: () => build,
    });
    closeAfter(context, server);
    const { body } = await get(await listening(server), "/dev-package/house/manifest.json", {
      "accept-encoding": "gzip",
    });
    return gunzipSync(body).toString("utf8");
  };
  const compiled = await served({});
  // A manifest that no compile gives shows where an answer comes from.
  const key = catalogKey(await new PackageFolder(join(root, "house")).scan());
  const kept = (await store.read("house", key, "release"))!;
  const marked = { ...kept, files: new Map([["manifest.json", gzipSync("from the store")]]) };
  const part = join(folder, "this");
  await rm(part, { recursive: true });
  await store.write("house", key, "release", marked);
  const [own] = await readdir(part);
  assert.equal(await served({ publications: folder }), "from the store");
  assert.equal(await store.read("porch", key, "release"), null, "another package's name");

  const main = join(root, "house/main.tease");
  const source = await readFile(main, "utf8");
  await writeFile(main, source.replace('"Leave"', '"Go"'));
  const changed = await served({ publications: folder });
  assert.notEqual(changed, compiled);
  assert.equal(changed, await served({}));
  await writeFile(main, source);

  build = { reason: "a module loaded late" };
  assert.equal(await served({ publications: folder }), compiled, "without a name");
  await assert.rejects(store.write("house", key, "release", marked), /a module loaded late/u);
  build = { name: "this" };

  // Whole files that were written, each laid in the place of the marked one.
  const place = join(part, own!);
  const elsewhere = new PublicationStore(folder, () => ({ name: "other" }));
  await elsewhere.write("house", key, "release", marked);
  await store.write("porch", key, "release", marked);
  await store.write("house", key, "debug", marked);
  await store.write("house", "another content", "release", marked);
  const wrong = (await readdir(part))
    .filter((file) => file !== own)
    .map((file) => join(part, file));
  assert.equal(wrong.length, 3);
  for (const file of [join(folder, "other", own!), ...wrong]) {
    await copyFile(file, place);
    assert.equal(await served({ publications: folder }), compiled, "in another's place");
  }
  await store.write("house", key, "release", marked);
  await writeFile(place, (await readFile(place)).subarray(0, -8));
  assert.equal(await served({ publications: folder }), compiled, "damaged");
});

test("a server started by launch.js answers from what launch.js --prepare made", async (context) => {
  const folder = await temporary(context);
  const env = { ...process.env, NODE_OPTIONS: "" };
  const refused = run(process.execPath, ["--no-warnings", LAUNCH, "--prepare", folder, folder], {
    env,
  });
  await assert.rejects(refused, { code: 1 }, "a build without a name, with nothing to prepare");
  await run(process.execPath, [LAUNCH, "--prepare", packages, folder, "porch"], { env });
  const [name] = await readdir(folder);
  const store = new PublicationStore(folder, () => ({ name: name! }));
  const key = catalogKey(await new PackageFolder(join(packages, "porch")).scan());
  const kept = (await store.read("porch", key, "release"))!;
  const files = new Map([["manifest.json", gzipSync("from the store")]]);
  await store.write("porch", key, "release", { ...kept, files });
  await onFreePort(async (port) => {
    const server = spawn(process.execPath, [LAUNCH], {
      env: {
        ...env,
        HOST: "127.0.0.1",
        PORT: String(port),
        PLAYGROUND_PACKAGES: packages,
        PLAYGROUND_PUBLICATIONS: folder,
      },
    });
    context.after(() => server.kill());
    let said = "";
    server.stderr.setEncoding("utf8").on("data", (text: string) => (said += text));
    await new Promise<void>((resolve, reject) => {
      server.stdout.setEncoding("utf8").on("data", (text: string) => {
        if (text.includes("Hosted Playroom")) resolve();
      });
      server.once("close", () =>
        reject(
          Object.assign(new Error(said), said.includes("EADDRINUSE") && { code: "EADDRINUSE" }),
        ),
      );
    });
    const answer = await fetch(`http://127.0.0.1:${port}/dev-package/porch/manifest.json`);
    assert.equal(await answer.text(), "from the store", said);
  });
});

/** A build that `launch.js` starts: two versions of a library, each by its own link, a setting, and a server that tells its name. */
const BUILD: Readonly<Record<string, string>> = {
  "dist/package.json": '{ "type": "module" }',
  "dist/first/index.js": "export default 1;",
  "dist/second/index.js": "export default 2;",
  "dist/playground/setting.json": '{ "limit": 3 }',
  // It replaces its own file where the case asks it to.
  "dist/playground/module.js":
    'import { writeFileSync } from "node:fs"; if (process.env.REPLACED) writeFileSync(new URL(import.meta.url), "");',
  "dist/playground/late.js": "export default 1;",
  "dist/playground/old.cjs": "module.exports = 1;",
  "dist/playground/server.js": `
    import "one"; import "two"; import "./module.js";
    import setting from "./setting.json" with { type: "json" };
    export async function startPlaygroundServer({ build }) {
      if (process.env.LATE) await import("./late.js");
      process.stdout.write(JSON.stringify(build()));
    }`,
  "dist/tool.js": "",
  "dist/program.js": 'import "./playground/launch.js";',
};

test("a build's name holds each file that Node loaded for it and what each import resolved to, and an observed failure leaves no name", async (context) => {
  const named = async ({
    files = {},
    links = ["dist/first", "dist/second"],
    env = {},
    program = ["dist/playground/launch.js"],
  }: {
    files?: Record<string, string>;
    links?: readonly string[];
    env?: Record<string, string>;
    program?: readonly string[];
  }): Promise<{ readonly name?: string; readonly reason?: string }> => {
    const root = await temporary(context);
    for (const [path, text] of Object.entries({ ...BUILD, ...files })) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), text);
    }
    await copyFile(LAUNCH, join(root, "dist/playground/launch.js"));
    await mkdir(join(root, "node_modules"));
    for (const [at, link] of ["one", "two"].entries())
      await symlink(join(root, links[at]!), join(root, "node_modules", link));
    const { stdout } = await run(process.execPath, [...program], {
      cwd: root,
      env: { ...process.env, NODE_OPTIONS: "", PLAYGROUND_PUBLICATIONS: "any", ...env },
    });
    return JSON.parse(stdout);
  };
  const server = BUILD["dist/playground/server.js"]!;
  const [own, ...answers] = await Promise.all([
    named({}),
    // The same build, in a folder of its own each time.
    named({ env: { REPLACED: "1" } }),
    named({ env: { NODE_OPTIONS: "--max-old-space-size=512" } }),
    // Others.
    named({ files: { "dist/first/index.js": "export default 3;" } }),
    named({ files: { "dist/playground/setting.json": '{ "limit": 4 }' } }),
    named({ links: ["dist/second", "dist/first"] }),
    // None.
    named({ env: { LATE: "1" } }),
    named({ files: { "dist/playground/server.js": `import "./old.cjs";${server}` } }),
    // (Node's `require` goes on as without the entry)
    named({
      files: {
        "dist/playground/server.js": `import { createRequire } from "node:module";
          const { limit } = createRequire(import.meta.url)("./setting.json");
          if (limit !== 3) throw new Error("not Node's answer");${server}`,
      },
    }),
    named({
      files: { "dist/playground/server.js": `await import("three").catch(() => {});${server}` },
    }),
    named({ program: ["--import", "./dist/tool.js", "dist/playground/launch.js"] }),
    named({ env: { NODE_OPTIONS: "--import ./dist/tool.js" } }),
    named({ program: ["dist/program.js"] }),
  ]);
  assert.ok(own.name);
  assert.deepEqual(answers.slice(0, 2), [own, own]);
  const others = answers.slice(2, 5).map(({ name }) => name);
  assert.equal(new Set([own.name, undefined, ...others]).size, 5);
  const reasons = [
    /late\.js/u,
    /old\.cjs/u,
    /setting\.json/u,
    /three/u,
    /started with/u,
    /NODE_OPTIONS/u,
    /program/u,
  ];
  assert.equal(answers.length, 5 + reasons.length);
  for (const [at, reason] of reasons.entries()) assert.match(answers[5 + at]!.reason!, reason);
});
