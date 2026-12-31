// The Playroom's browser smoke: the technical playground and the Playroom in headless Chromium, over the test packages
// (`tests/fixtures/packages/`); `pnpm run test:player:browser` builds and runs it, and after `pnpm run build:tree`,
// `node tools/player-browser-smoke.mjs` runs it alone, refusing a stale Playroom build. Without Chromium it prints SKIP.
// On the LXC, where no queue job runs, it exits 2 at once, naming the queue command
// (`player-smoke/queue-only.mjs`, before the smoke's own modules, `player-smoke/browser-smoke.mjs`, load).
// What it covers: docs/testing/VERIFY-PLAYROOM-AND-BRIDGE.md.
//
// Its browser is a desktop's, with a mouse that hovers; a page loaded in a window narrower than 600 px is on a phone,
// with touch (`setViewport`). The scenarios that place the conversation or a dialog play again at other screen
// densities, each named after its scenario and its density in percent, as in smartFollowAt150
// (`player-smoke/machine.mjs`).
//
// PLAYER_SMOKE_ONLY=photoColour,camera runs only the scenarios it names (each scenario's name without "Scenario"; the
// technical playground's steps are `playground`), in the smoke's order, with the ones they need; an unknown name fails
// and lists the known ones. Unset, every scenario runs but those `player-smoke/core-refusals.mjs` leaves out while a
// script they play gets `TSC014`; the PASS line then counts the scenarios that played and names those left out by issue
// (that file's header). A selection of which none played fails, naming them.
//
// A run goes on past a failing scenario: it prints "player-browser-smoke: FAIL <name>: <the error's first line>",
// records that page, starts the next scenario in a fresh tab with every other tab closed, and ends non-zero naming each
// failed scenario (`player-smoke/scenario-run.mjs`). What a failed scenario left in the profile or the smoke's server
// stays, so a later failure can be its consequence. PLAYER_SMOKE_STOP_AT_FIRST=1, for a builder working on one
// scenario, stops the run at its first failure with that error; any value but 1 or nothing is refused.
//
// PLAYER_SMOKE_TIMES=n plays the one scenario PLAYER_SMOKE_ONLY names n times, each in a fresh browser with a fresh profile
// and server, one after another, prints the count after each, and ends with each failure's text and how many plays
// failed (`player-smoke/repeat.mjs`); it exits 1 where one did. A play that gives no result for the scenario, such as a
// browser that did not start, ends the run there, as a failure. It takes no PLAYER_SMOKE_PART or
// PLAYER_SMOKE_STOP_AT_FIRST. Many plays go faster over several queue jobs:
//   sx-job submit --shards 8 … --checkout SHA -- bash -c 'cd "$SX_CHECKOUT" && echo {i1}/{n} &&
//   PLAYER_SMOKE_ONLY=scriptStorage PLAYER_SMOKE_TIMES=8 node tools/player-browser-smoke.mjs'
//
// Where the served Playroom was built from a tree with local changes, a scenario of Debug's recordings stops early
// (`player-smoke/changed-build.mjs`). A run with one of those and no failure prints NOT PLAYED, naming them, in place of
// PASS and exits 77 (#7911).
//
// PLAYER_SMOKE_PART=i/n runs part i of n, from 1, of what the run would play; the n parts together hold each scenario
// once. In a queue job a part records what it played in `smoke-part.json`. `player-smoke/queue-smoke.mjs` queues every
// part of a commit and judges the whole.
//
// PLAYER_SMOKE_EXTRA=<module> adds the scenarios of a module, outside the checkout or in it, after the smoke's own. Its
// export `scenarios` is an object of scenarios by name, each name a letter followed by letters and digits. A scenario
// is an async function that is no generator, as Node classifies it; anything else, a bound or proxied function
// included, is refused, and `async (context) => f(context)` wraps it. Each is called as
// `run({ cdp, origin, debugPort, profile, driver, clips })`, where `driver` is `tools/player-smoke/driver.mjs`'s exports
// and `clips` the recordings' `{ recordClip, pairClips }` (`player-smoke/clips/`), so that the module needs no path into
// the checkout; a value it resolves to other than `undefined` is printed as a line
// "player-browser-smoke: <name> returned <its JSON>". PLAYER_SMOKE_ONLY selects them as it selects the smoke's own.
// Such a scenario can also be a probe of compiled modules: `origin` serves them, `<origin>/smoke/` being an empty page
// to import them in and start Workers from (`player-smoke/server.mjs`), and `driver.openTab(debugPort, url)` opens
// another page of the origin.
// PLAYER_SMOKE_EXTRA_PACKAGES=<folder>, beside it, serves each folder in that folder whose name does not begin with "."
// as a package on the smoke's origin beside the test packages (`/player/?package=<name>`); its files and hidden entries
// are left alone. Relative paths are read from the working directory. Before it looks for Chromium, the smoke refuses,
// naming the variable and the path: a module that cannot be imported, exports no such object or holds a scenario of
// another kind; a packages folder that cannot be read, serves no package, or holds a visible link, a visible folder
// whose name has a backslash (the playground serves neither) or a folder named as a test package; and
// PLAYER_SMOKE_EXTRA_PACKAGES without PLAYER_SMOKE_EXTRA. A scenario named as one of the smoke's own fails once the
// browser is up, as an unknown PLAYER_SMOKE_ONLY name does.
//
// A run that stops keeps a screenshot, the DOM, the visible state and the last console lines of each page the stop ends
// on, with the scenario, the error and each scenario's seconds in `stop.json`, and names their folder: a queue job's
// results where `SX_OUT` is set (`tools/player-smoke/stop-record.mjs`). A run that went on past failures records each
// failed scenario's page, and `stop.json` lists them with their errors in `failed`, its `scenario` null.
import "./player-smoke/queue-only.mjs";
import { fileURLToPath } from "node:url";

const { playOnce, playTimes, repeatOption } = await import("./player-smoke/repeat.mjs");
const repeat = repeatOption(process.env);
if (repeat === null) await import("./player-smoke/browser-smoke.mjs");
else if (!playTimes(repeat, () => playOnce(fileURLToPath(import.meta.url), process.env)))
  process.exitCode = 1;
