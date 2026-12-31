import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { writePng } from "./png.mjs";
import { sheetPage, sheetsOf } from "./sheet.mjs";

const TEMP = mkdtempSync(join(tmpdir(), "sheet-"));
after(() => rmSync(TEMP, { recursive: true, force: true }));

const version = (label, width, ...names) => ({
  label,
  pictures: new Map(names.map((name) => [name, { bytes: Buffer.from(name), width, height: 100 }])),
});

test("each screen gives a sheet of every version's states in the order asked, in one row where they fit", () => {
  // `Phone-dark` is a state of the screen Phone, not the screen Phone-dark.
  const names = ["Phone-dark-closed", "Phone-dark-ten", "Phone-dark-three", "Phone-dark"];
  const versions = [version("Built", 360, ...names), version("Prototype", 360, ...names)];
  const states = [
    ["closed", "Closed"],
    ["three", "Strictness, 3 options"],
  ];
  const [sheet, ...others] = sheetsOf(versions, { states, only: ["Phone-dark"] });
  assert.deepEqual(others, []);
  assert.equal(sheet.screen, "Phone-dark");
  assert.equal(sheet.columns, 6);
  assert.deepEqual(
    sheet.cells.map(({ title }) => title),
    ["Built", "Prototype"].flatMap((label) =>
      ["Closed", "Strictness, 3 options", "ten"].map((state) => `${label} · ${state}`),
    ),
  );
  assert.equal(sheet.cells[0].note, "Phone dark, 360 × 100");
  const wide = versions.map(({ label }) => version(label, 820, ...names.slice(0, 3)));
  assert.equal(sheetsOf(wide)[0].columns, 3);
});

test("a picture one version lacks is named in its place, and a crop past a picture is refused", () => {
  const versions = [
    version("Built", 820, "Tablet-a", "Tablet-b"),
    version("<Old>", 820, "Tablet-a"),
  ];
  const crop = { x: 20, y: 40, width: 800, height: 60 };
  const [sheet] = sheetsOf(versions, { crops: [["Tab", crop]] });
  assert.deepEqual(
    sheet.cells.map(({ note }) => note),
    [
      "Tablet, part of 820 × 100",
      "Tablet, part of 820 × 100",
      "Tablet, part of 820 × 100",
      "No Tablet-b.png in <Old>",
    ],
  );
  const page = sheetPage(sheet);
  assert.equal(page.match(/<img /gu).length, 3);
  assert.match(page, /No Tablet-b\.png in &lt;Old&gt;/u);
  assert.throws(
    () => sheetsOf(versions, { crops: [["Tablet", { ...crop, y: 41 }]] }),
    /the crop of Tablet reaches past Tablet-a\.png, 820 × 100/u,
  );
});

test("the command refuses what it cannot make a sheet of, each with its reason and exit 2", () => {
  const folder = (name, ...files) => {
    const path = join(TEMP, name);
    mkdirSync(path);
    const png = writePng({ width: 1, height: 1, rgba: Buffer.alloc(4) });
    for (const file of files) writeFileSync(join(path, file), png);
    return path;
  };
  const good = folder("good", "Phone-closed.png");
  const { SX_OUT: _out, PLAYWRIGHT_PACKAGE: _playwright, ...env } = process.env;
  for (const [args, reason] of [
    [[`A=${good}`], "give at least two versions, each LABEL=FOLDER"],
    [[`A=${good}`, good], `a version is not NAME=VALUE: ${good}`],
    [[`A=${folder("empty")}`, `B=${folder("bare")}`], "no PNG file in any version"],
    [[`A=${good}`, `B=${folder("odd", "closed.png")}`], "closed.png is not named SCREEN-STATE.png"],
    [
      [`A=${good}`, `B=${folder("blank", "Phone-.png")}`],
      "Phone-.png is not named SCREEN-STATE.png",
    ],
    [
      [`A=${good}`, `B=${good}`, "--crop", "Phone=1,2,3"],
      "a crop is X,Y,W,H in whole pixels, not 1,2,3",
    ],
    [[`A=${good}`, `B=${good}`, "--only", "Desk"], "no screen's name starts with Desk"],
    [[`A=${good}`, `B=${good}`], "no PLAYWRIGHT_PACKAGE"],
  ]) {
    const run = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "sheet.mjs"), ...args, "--out", join(TEMP, "out")],
      { encoding: "utf8", env },
    );
    assert.deepEqual([run.stderr, run.status], [`sheet: ${reason}\n`, 2]);
  }
});
