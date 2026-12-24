import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { notPlayed, playroomBuild, readsRecordings, recordingRefused } from "./changed-build.mjs";

test("the build's identity is read from its bundle as the minifier writes it, and a bundle without one is refused (#5998)", async (context) => {
  const assets = await mkdtemp(join(tmpdir(), "changed-build-"));
  context.after(() => rm(assets, { recursive: true, force: true }));
  const commit = "2bdef86054b41f376751a307b5dad4c463ea7966";
  await writeFile(join(assets, "worker.css"), `{commit:\`${commit}\`,dirty:!1,`);
  assert.throws(() => playroomBuild(assets), /carries no build identity/u);
  const identity = (dirty) =>
    `var a={commit:\`${commit}\`,dirty:${dirty},mode:\`production\`,appVersion:\`0.0.0\`}.dirty;`;
  await writeFile(join(assets, "index.js"), identity("!0"));
  await writeFile(join(assets, "engine-host.js"), identity("!0").repeat(2));
  const build = playroomBuild(assets);
  assert.deepEqual(build, { commit, dirty: true });
  assert.equal(readsRecordings(build), false);
  await writeFile(join(assets, "engine-host.js"), identity("!1"));
  assert.throws(() => playroomBuild(assets), /2 build identities/u);
});

test("on a locally changed build, a refused recording is kept as not played, and one that is read instead fails the scenario (#5998, #7911)", async (context) => {
  context.mock.method(console, "log", () => {});
  const changed = { commit: "2bdef86054b41f376751a307b5dad4c463ea7966", dirty: true };
  await recordingRefused("debugRewind", "the rewind", changed, {
    press: async () => {},
    refused: async () => "its words",
    played: async () => false,
  });
  assert.deepEqual(notPlayed, ["debugRewind (the rewind)"]);
  assert.equal(console.log.mock.callCount(), 1);
  let presses = 0;
  await assert.rejects(
    recordingRefused("hostedRewind", "the framed rewind", changed, {
      press: async () => (presses += 1),
      refused: async () => null,
      played: async () => presses > 0,
    }),
    /hostedRewind: the framed rewind played on a locally changed build/u,
  );
  assert.equal(console.log.mock.callCount(), 1);
  assert.equal(notPlayed.length, 1);
});
