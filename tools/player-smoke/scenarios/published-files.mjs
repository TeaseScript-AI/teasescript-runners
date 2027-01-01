// The Playroom browser smoke's publication whose files are not what its manifest names, or not there (#6047): each
// damaged table is refused before any of the Tease runs, and a stop names its place without the source file.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parentListener } from "../../../dist/playground/parent-host.js";
import { publishedFile } from "../../../dist/player/publication/publish-build.js";
import {
  assertEqual,
  evaluate,
  navigate,
  physicalClick,
  setViewport,
  value,
  visible,
  waitFor,
} from "../driver.mjs";
import { openDebug } from "./debug-steps.mjs";
import { releaseServer } from "./releases.mjs";

const ID = "published-files";
const START = "[data-session-start]";
const OTHER_CODE = "The generated table is of other code than its manifest names.";
const SCRIPT = {
  "main.tease": `function draws(n: integer = randomInteger(1..=3), m: integer = randomInteger(1..=4)): integer { return n + m }
function counted {
  let n = 1
  timer async 1 s { n += 1 }
  let k = 2
  say "\${n} \${k}", instant
}
let drawn = draws()
say "Under way \${drawn}.", instant
counted()
call "rooms/hall.tease"
call "rooms/hall.tease"
let doors = ["hall"]
let door = askChoice ["Open"]
say doors[doors.length + 5], instant
exit
`,
  "rooms/hall.tease": 'say "In the hall.", instant\nend\n',
  "unused.tease": 'say "Never.", instant\nend\n',
};

/** Damage a build load does not see (197524 on #6047), each on a table as its publication made it. */
const DAMAGES = {
  "a function's slots reversed": ({ facts }) =>
    facts.files[0].functions.find(({ slots }) => slots.length > 1).slots.reverse(),
  "place 0 again at the end": ({ places }) => places.push(places[0]),
  "a file left out": (table) => {
    table.facts.files.pop();
    table.spanLines.pop();
    const end = table.facts.files
      .flatMap((file) => [file, ...file.functions])
      .reduce((sum, { sites }) => sum + sites.length, 0);
    table.places = table.places.filter(
      (place) => (typeof place === "number" ? place : place.instruction) < end,
    );
  },
};
const DEBUG_DAMAGES = {
  "debug.marks reversed": ({ debug }) => debug.marks.reverse(),
  "debug.units reversed": ({ debug }) => debug.units.reverse(),
  "debug.events reversed": ({ debug }) => debug.events.reverse(),
};

export async function publishedFilesScenario(cdp) {
  const root = await mkdtemp(join(tmpdir(), "published-files-"));
  await mkdir(join(root, ID, "rooms"), { recursive: true });
  for (const [path, text] of Object.entries(SCRIPT)) await writeFile(join(root, ID, path), text);
  const { server, origin, answers } = await releaseServer(root, ID);
  const [playroom] = server.listeners("request");
  const ports = { scheme: "http", frame: server.address().port, parent: 0 };
  const parent = createServer(parentListener(playroom, ports));
  await new Promise((resolve) => parent.listen(0, "127.0.0.1", resolve));
  try {
    await setViewport(cdp, 1440, 900);
    const read = async (name) => (await fetch(`${origin}/dev-package/${ID}/${name}`)).json();
    const address = `${origin}/player/?package=${ID}`;
    const { build } = await read("manifest.json");
    const { build: debug } = await read("debug-manifest.json");
    /** Serves `table` with each of `damages` in turn, and opens the Tease with each. */
    const served = async ({ name }, damages, open) => {
      const right = await read(name);
      for (const [what, damage] of Object.entries(damages)) {
        const table = structuredClone(right);
        damage(table);
        if (JSON.stringify(table) === JSON.stringify(right))
          throw new Error(`Not damaged: ${what}`);
        answers.set(name, table);
        await open(`'${name}' is not the file its manifest names.`, what);
      }
      answers.clear();
    };
    /** Serves, under `manifest`, a table (`ending`) of another generator with its right hash, and opens the Tease. */
    const servedOther = async (manifest, ending, open) => {
      const said = await read(manifest);
      const table = await read(said.build.table.name);
      const other = { ...table, generator: table.generator + 1 };
      const file = publishedFile("other", ending, JSON.stringify(other));
      answers.set(manifest, { ...said, build: { ...said.build, table: file } });
      answers.set(file.name, other);
      await open(OTHER_CODE, "a table of other code");
      answers.clear();
    };

    const atStart = async (reason, what) => {
      await navigate(cdp, address);
      await refused(cdp, reason, `At the start, ${what}`);
    };
    // The parent page reads the manifest alone: its hallway offers Start, whose room refuses the table.
    const inParent = async (_reason, what) => {
      const start = '.hallway:not([hidden]) [data-hallway-entry="start"]:not([aria-disabled])';
      await navigate(cdp, `http://127.0.0.1:${parent.address().port}/?package=${ID}`);
      await waitFor(cdp, visible(start), 15_000, `In the parent page, ${what}: no Start`);
      await physicalClick(cdp, start);
      await waitFor(
        cdp,
        `document.querySelector('.tab-message')?.dataset.tabView === 'failed'`,
        15_000,
        `In the parent page, ${what}: the room opened`,
      );
    };
    const inDebug = async (reason, what) => {
      await navigate(cdp, address);
      await waitFor(cdp, visible(START), 15_000, "No Start");
      await openDebug(cdp);
      await waitFor(
        cdp,
        `document.querySelector('[data-debug-panel]')?.textContent.includes(${JSON.stringify(reason)}) && document.querySelector('[data-debug-steps-action="step"]') === null`,
        15_000,
        `In Debug, ${what}: not refused`,
      );
    };
    await served(build.table, DAMAGES, atStart);
    await served(
      build.table,
      { "place 0 again at the end": DAMAGES["place 0 again at the end"] },
      inParent,
    );
    for (const open of [atStart, inParent]) await servedOther("manifest.json", "table.json", open);
    await served(debug.table, DEBUG_DAMAGES, inDebug);
    await servedOther("debug-manifest.json", "debug.table.json", inDebug);

    // The source file is asked for as the dialog opens: unanswered, the dialog is the same without the line.
    const LINE = "say doors[doors.length + 5], instant";
    const texts = [];
    for (const line of [true, false]) {
      if (!line) answers.set(build.source.name, null);
      await navigate(cdp, address);
      await waitFor(cdp, visible(START), 15_000, "No Start");
      await physicalClick(cdp, START);
      const open = `[...document.querySelectorAll('button')].find((button) => button.textContent.trim() === 'Open')`;
      await waitFor(cdp, `!!${open}`, 15_000, "No question");
      await evaluate(cdp, `${open}.click()`);
      await waitFor(
        cdp,
        "!!document.querySelector('[data-session-error-dialog]')",
        8_000,
        "No stop",
      );
      await waitFor(
        cdp,
        `performance.getEntriesByType('resource').some(({ name }) => name.endsWith(${JSON.stringify(build.source.name)}))`,
        8_000,
        "The dialog did not ask for the source file",
      );
      const details = "[data-session-error-dialog] button[aria-expanded]";
      const shown = "document.querySelector('[data-session-error-source]')?.textContent ?? null";
      await physicalClick(cdp, details);
      await waitFor(
        cdp,
        `document.querySelector('[data-session-error-dialog]').textContent.includes('main.tease, line 15')`,
        8_000,
        "The dialog does not say where the Tease stopped",
      );
      // A line that came while the details were open shows the next time.
      for (let tries = 0; line && tries < 5 && (await value(cdp, shown)) === null; tries += 1)
        for (const _ of ["close", "open"]) await physicalClick(cdp, details);
      assertEqual(
        await value(cdp, shown),
        line ? LINE : null,
        `The dialog's line, the source file ${line ? "" : "not "}served`,
      );
      texts.push(
        await value(cdp, "document.querySelector('[data-session-error-dialog]').textContent"),
      );
    }
    assertEqual(texts[1], texts[0].replace(LINE, ""), "The dialog without its line");
  } finally {
    parent.closeAllConnections();
    await new Promise((resolve) => parent.close(resolve));
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

/** The page says that the Tease cannot be opened, for `reason`, and offers no Start. */
async function refused(cdp, reason, what) {
  await waitFor(
    cdp,
    `document.body.textContent.includes("This Tease can't be opened") && document.querySelector('${START}') === null`,
    15_000,
    `${what}: not refused`,
  );
  const toggle = "[data-problem-technical-toggle]";
  if (await value(cdp, `!!document.querySelector('${toggle}')`)) await physicalClick(cdp, toggle);
  await waitFor(
    cdp,
    `document.body.textContent.includes(${JSON.stringify(reason)})`,
    8_000,
    `${what}: another reason`,
  );
}
