import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readExtra, requestedPackage } from "./extra.mjs";

/** A folder outside the checkout, with stand-ins for the smoke's own packages `house` and `broken` in `fixtures/`. */
function outside(t) {
  const root = mkdtempSync(join(tmpdir(), "player-smoke-extra-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const name of ["house", "broken"])
    mkdirSync(join(root, "fixtures", name), { recursive: true });
  const write = (path, text) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), text);
    return join(root, path);
  };
  return { root, fixtures: join(root, "fixtures"), write };
}

const MODULE = `export const scenarios = {
  reviewCode: async (context) => context.seen.push("reviewCode"),
  // An async function whose tag says otherwise is still one.
  reviewLost: Object.defineProperty(async (context) => context.seen.push("reviewLost"), Symbol.toStringTag, {
    value: "Function",
  }),
};`;

test("without PLAYER_SMOKE_EXTRA the smoke has no extra scenario or package", async (t) => {
  const { fixtures } = outside(t);
  assert.equal(await readExtra({}, fixtures), null);
  assert.equal(await readExtra({ PLAYER_SMOKE_EXTRA: "" }, fixtures), null);
});

test("reads a module's scenarios in its order and the package folders beside it", async (t) => {
  const { root, fixtures, write } = outside(t);
  const module = write("probe/scenarios.mjs", MODULE);
  mkdirSync(join(root, "packages/review-code"), { recursive: true });
  mkdirSync(join(root, "packages/.hidden"));
  write("packages/notes\\old.txt", "not a package");
  const extra = await readExtra(
    { PLAYER_SMOKE_EXTRA: module, PLAYER_SMOKE_EXTRA_PACKAGES: join(root, "packages") },
    fixtures,
  );
  assert.equal(extra.module, module);
  const seen = [];
  for (const [, run] of extra.scenarios) await run({ seen });
  assert.deepEqual(
    [extra.scenarios.map(([name]) => name), seen],
    [
      ["reviewCode", "reviewLost"],
      ["reviewCode", "reviewLost"],
    ],
  );
  assert.deepEqual(extra.packages, {
    root: join(root, "packages"),
    names: new Set(["review-code"]),
  });
  const alone = await readExtra({ PLAYER_SMOKE_EXTRA: module }, fixtures);
  assert.equal(alone.packages, null);
});

test("refuses, naming the variable and the path, a module or packages folder it cannot use", async (t) => {
  const { root, fixtures, write } = outside(t);
  const module = write("probe/scenarios.mjs", MODULE);
  const exportsOf = (name, text) => ({ PLAYER_SMOKE_EXTRA: write(`probe/${name}.mjs`, text) });
  const packages = (name, make) => {
    const folder = join(root, name);
    mkdirSync(folder);
    make(folder);
    return { PLAYER_SMOKE_EXTRA: module, PLAYER_SMOKE_EXTRA_PACKAGES: folder };
  };
  const cases = [
    [
      exportsOf("throws", 'throw new Error("probe failed");'),
      /^PLAYER_SMOKE_EXTRA: cannot import .*throws\.mjs: probe failed$/u,
    ],
    [
      exportsOf("none", "export const other = {};"),
      /^PLAYER_SMOKE_EXTRA: .*none\.mjs exports no object `scenarios`$/u,
    ],
    [
      exportsOf("list", "export const scenarios = [async () => {}];"),
      /list\.mjs exports no object `scenarios`$/u,
    ],
    [exportsOf("empty", "export const scenarios = {};"), /empty\.mjs names no scenario$/u],
    [
      exportsOf("comma", 'export const scenarios = { "a,b": async () => {} };'),
      /comma\.mjs: the scenario name "a,b"/u,
    ],
    [
      exportsOf(
        "accessor",
        'export const scenarios = { get probe() { throw new Error("no probe"); } };',
      ),
      /^PLAYER_SMOKE_EXTRA: cannot read the scenarios of .*accessor\.mjs: no probe$/u,
    ],
    [
      exportsOf(
        "generator",
        `const probe = async function* () {};
        Object.defineProperty(probe, Symbol.toStringTag, { value: "AsyncFunction" });
        export const scenarios = { probe };`,
      ),
      /generator\.mjs: the scenario probe is not an async function$/u,
    ],
    [
      exportsOf("plain", "export const scenarios = { probe: () => Promise.resolve() };"),
      /plain\.mjs: the scenario probe is not an async function$/u,
    ],
    [
      { PLAYER_SMOKE_EXTRA_PACKAGES: join(root, "packages") },
      /^PLAYER_SMOKE_EXTRA_PACKAGES=.*\/packages needs PLAYER_SMOKE_EXTRA/u,
    ],
    [
      { PLAYER_SMOKE_EXTRA: module, PLAYER_SMOKE_EXTRA_PACKAGES: join(root, "missing") },
      /^PLAYER_SMOKE_EXTRA_PACKAGES: cannot read .*missing: /u,
    ],
    [
      packages("files", (folder) => writeFileSync(join(folder, "main.tease"), "")),
      /^PLAYER_SMOKE_EXTRA_PACKAGES: .*files holds no package folder$/u,
    ],
    [
      packages("linked", (folder) =>
        symlinkSync(join(fixtures, "house"), join(folder, "house-link")),
      ),
      /^PLAYER_SMOKE_EXTRA_PACKAGES: .*linked\/house-link is a link/u,
    ],
    [
      packages("backslash", (folder) => mkdirSync(join(folder, "review\\code"))),
      /^PLAYER_SMOKE_EXTRA_PACKAGES: .*backslash\/review\\code is a link or a name with a backslash/u,
    ],
    [
      packages("shared", (folder) => mkdirSync(join(folder, "house"))),
      /^PLAYER_SMOKE_EXTRA_PACKAGES: house in .*shared also named in the smoke's own packages/u,
    ],
  ];
  for (const [env, message] of cases) await assert.rejects(readExtra(env, fixtures), { message });
});

test("names the first segment of a package request path, decoded as the playground server decodes it", () => {
  assert.deepEqual(
    [
      "/dev-package/review-code/catalog.json?fresh=1",
      "/dev-package/review%20code/files/a.png",
      "/dev-package/review-code",
      "/player/?package=review-code",
      "/dev-package/%E0/catalog.json",
      undefined,
    ].map(requestedPackage),
    ["review-code", "review code", null, null, null, null],
  );
});
