// The part of `three-engines.mjs` that runs in its queue job, in the checkout it plays: the scenarios of a module, each
// in the named engines, which play side by side. That file's header is the contract of both; it starts this one.
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { framedListener, parentListener } from "../../dist/playground/parent-host.js";
import { CannotRun, openEngine } from "../player-gate/lib/engines.mjs";
import { smokeRefusal } from "../test-runner/focused-run-route.mjs";
import { readExtra } from "./extra.mjs";
import { openScreen } from "./real-keys.mjs";
import { packageErrors } from "./script-refusal.mjs";
import { FIXTURE_PACKAGES, startSmokeServer } from "./server.mjs";
import { PLAYS } from "./three-engines.mjs";

const START = "[data-session-start]";
const HOSTED_START =
  '.hallway:not([hidden]) [data-hallway-entry="start"][data-hallway-room="normal"]:not([aria-disabled])';
/** How long the page may take to its Start button, and from there to a hosted room. */
const OPENING_MS = 40_000;
const CLOSING_MS = 5_000;

const pause = (ms) => new Promise((done) => setTimeout(done, ms));

/** `work`'s result, or an error that says `what` had no answer within `ms`. */
export async function within(work, ms, what) {
  let timer;
  const late = new Promise((_, fail) => {
    timer = setTimeout(() => fail(new Error(`${what}: no answer in ${ms / 1000} s`)), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The addresses of one play over `playground`, the smoke server's listener: `serve(first)` gives `first(request,
 * response)` each request before the Playroom's server, which answers those it returns false for, or a promise of it.
 * `broken` rejects with what `first` throws.
 */
export function playAddresses(playground) {
  let first = () => false;
  const servers = [];
  const { promise: broken, reject } = Promise.withResolvers();
  broken.catch(() => {});
  const answer = async (listener, request, response) => {
    try {
      if ((await first(request, response)) || response.destroyed) return;
    } catch (error) {
      reject(error);
      response.destroy();
      return;
    }
    listener(request, response);
  };
  const listen = async (listener) => {
    const server = createServer((request, response) => void answer(listener, request, response));
    servers.push(server);
    await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
    return server.address().port;
  };
  return {
    broken,
    serve(answers) {
      first = answers;
    },
    plain: async () => `http://127.0.0.1:${await listen(playground)}`,
    /** The host's parent page, which frames the Playroom of another origin (`playground/parent-host.ts`). */
    async hosted() {
      const ports = { scheme: "http", frame: 0, parent: 0 };
      ports.frame = await listen(framedListener(playground, ports));
      ports.parent = await listen(parentListener(playground, ports));
      return `http://127.0.0.1:${ports.parent}`;
    },
    close() {
      for (const server of servers) {
        server.closeAllConnections();
        server.close();
      }
    },
  };
}

/** What a scenario gets, for one play in `engine`; `close()` ends what it opened. */
function playOf({ engine, browser, playground, packages, out }) {
  const addresses = playAddresses(playground);
  const opened = [];
  const closing = [];
  const room = async (page) => {
    const frame = page.locator('iframe[data-room="ready"]');
    await frame.waitFor({ timeout: OPENING_MS });
    return (await frame.elementHandle()).contentFrame();
  };
  return {
    broken: addresses.broken,
    given: {
      engine,
      out,
      pause,
      room,
      serve: addresses.serve,
      async open(name, options = {}) {
        const { hosted = false, phone = false, screen = false, before } = options;
        const start = options.start ?? ((button) => (phone ? button.tap() : button.click()));
        const folder = packages?.names.has(name) ? packages.root : FIXTURE_PACKAGES;
        if (!existsSync(join(folder, name)))
          throw new Error(`no package ${name}, in the folder of --packages or the test packages`);
        // (a package with a written build is served as that build)
        if (options.start !== null && !existsSync(join(folder, name, "generated-build.json"))) {
          const errors = await packageErrors(join(folder, name));
          if (errors.length > 0)
            throw new Error(`the package ${name} does not compile: ${errors.join("; ")}`);
        }
        let shownOn = browser;
        let keys;
        if (screen) {
          const display = await openScreen();
          closing.push(display.close);
          shownOn = await openEngine(engine, { env: display.env });
          closing.push(shownOn.close);
          keys = display.press;
        }
        const { page, close } = await shownOn.page({ phone });
        closing.push(close);
        opened.push(page);
        await before?.(page);
        const query = `?package=${encodeURIComponent(name)}`;
        await page.goto(
          hosted
            ? `${await addresses.hosted()}/${query}`
            : `${await addresses.plain()}/player/${query}`,
        );
        const button = page.locator(hosted ? HOSTED_START : START).first();
        if (options.start === null) return { page, room: hosted ? null : page, button, keys };
        await button.waitFor({ timeout: OPENING_MS });
        await start(button);
        return { page, room: hosted ? await room(page) : page, button, keys };
      },
    },
    /** The last page the play opened, or none. */
    page: () => opened.at(-1),
    async close() {
      addresses.close();
      const late = [];
      for (const end of closing.reverse())
        await within(end(), CLOSING_MS, "closing").catch((error) => late.push(error));
      if (late.length > 0) throw late[0];
    },
  };
}

/** An error's words without Playwright's log of the call, on one line. */
function reason(error) {
  const text = error instanceof Error ? error.message : String(error);
  return text
    .split(/\n(?:Call log:|=+ logs =+)/u, 1)[0]
    .replaceAll(/\s+/gu, " ")
    .trim()
    .slice(0, 600);
}

/** Plays `scenarios` in `engine`, `together` at once, and gives `tell` what each answered. */
async function playEngine(engine, { scenarios, together, limitMs, out, tell, ...rest }) {
  let browser = await openEngine(engine);
  tell({ engine, version: browser.version });
  const folder = join(out, engine);
  mkdirSync(folder, { recursive: true });
  const left = [...scenarios];
  const player = async () => {
    for (let next = left.shift(); next !== undefined; next = left.shift()) {
      const [scenario, run] = next;
      if (!browser.connected()) browser = await openEngine(engine);
      const play = playOf({ engine, browser, out: folder, ...rest });
      const began = performance.now();
      const told = { engine, scenario };
      try {
        const work = Promise.race([run(play.given), play.broken]);
        const answer = await within(work, limitMs, "the scenario");
        told.answer = JSON.parse(JSON.stringify(answer ?? null));
      } catch (error) {
        told.stopped = reason(error);
        const path = join(folder, `stopped-${scenario}.png`);
        await within(play.page()?.screenshot({ path }), CLOSING_MS, "a picture").catch(() => {});
      }
      told.seconds = Math.round((performance.now() - began) / 100) / 10;
      tell(told);
      try {
        await play.close();
      } catch {
        // A page that does not close can hold its browser: the scenarios after it get a new one.
        browser = await openEngine(engine);
      }
    }
  };
  await Promise.all(Array.from({ length: together }, player));
}

async function main(argv) {
  if (smokeRefusal() !== undefined) {
    console.error(
      "three-engines: on this host it plays only as a queue job: node tools/player-smoke/three-engines.mjs",
    );
    return 2;
  }
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      out: { type: "string" },
      tree: { type: "string" },
      packages: { type: "string" },
      engines: { type: "string" },
      only: { type: "string" },
      together: { type: "string" },
      limit: { type: "string" },
    },
  });
  const extra = await readExtra(
    { PLAYER_SMOKE_EXTRA: positionals[0], PLAYER_SMOKE_EXTRA_PACKAGES: values.packages },
    FIXTURE_PACKAGES,
  );
  const only = values.only?.split(",");
  const unknown = only?.filter((name) => !extra.scenarios.some(([known]) => known === name)) ?? [];
  if (unknown.length > 0) {
    console.error(`three-engines: ${extra.module} has no scenario ${unknown.join(", ")}`);
    return 2;
  }
  const scenarios = extra.scenarios.filter(([name]) => only?.includes(name) ?? true);
  const engines = values.engines.split(",");
  const out = resolve(values.out);
  const tell = (told) => {
    const line = JSON.stringify({ tree: values.tree, ...told });
    console.log(line);
    appendFileSync(join(out, PLAYS), `${line}\n`);
  };
  tell({ engines, scenarios: scenarios.map(([name]) => name) });
  // Node would end the process, and every play with it.
  for (const event of ["unhandledRejection", "uncaughtException"])
    process.on(event, (error) => tell({ stray: reason(error) }));
  const { server } = await startSmokeServer(undefined, extra.packages);
  const [playground] = server.listeners("request");
  // An engine that does not open leaves the others their plays.
  const ended = await Promise.allSettled(
    engines.map((engine) =>
      playEngine(engine, {
        scenarios,
        together: Number(values.together),
        limitMs: Number(values.limit) * 1000,
        out,
        tell,
        playground,
        packages: extra.packages,
      }),
    ),
  );
  const failed = ended.find(({ status }) => status === "rejected");
  if (failed !== undefined) throw failed.reason;
  return 0;
}

if (import.meta.main) {
  try {
    // A hung page or browser may still hold the process.
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(`three-engines: ${error instanceof Error ? error.message : error}`);
    process.exit(error instanceof CannotRun ? 2 : 1);
  }
}
