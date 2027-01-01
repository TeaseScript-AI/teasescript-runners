// A job of `compare-plays.ts`: plays its part of the units, each on the base, on the head and on the base again.
//   node compare-plays-job.js PACKS SET OUT BASE_CHECKOUT HEAD_CHECKOUT WATCH SEEDS SECONDS ROUNDS PER_JOB PART
// PACKS hold `SET/HASH`. WATCH is what the base plays without, or `-`. OUT/units/HASH-SEED-ROUND.json is a `Unit`; the
// autoplayer's own reports lie beside it in OUT/plays.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { commandOf, type Ended, isReport, kindsOf, outcomeOf, PLAY_SECONDS } from "./both-sets.js";
import { faultOf, type Found } from "./earlier.js";
import { faultOfPlace, packagesIn, putIn, unpack } from "./new-teases.js";
import type { KindPlace, Report } from "./report.js";
import { publish } from "./runs.js";
import { nameOf, type TimedUnit, unitsOf } from "./timed-units.js";

/** How long each play goes on before the next one of its unit does. */
const TURN_MS = 100;
/**
 * The clocks of a play here: the time of its own code. A watch with a share of the time must not see the turns of the
 * other plays pass, and on a worker short of memory a play was charged up to a minute more for the same steps.
 */
const CLOCKS = `data:text/javascript,${encodeURIComponent(`
  const { cpuUsage, threadCpuUsage } = process;
  process.cpuUsage = () => ({ user: cpuUsage.call(process).user, system: 0 });
  performance.now = () => threadCpuUsage.call(process).user / 1000;
`)}`;

export interface Play extends Pick<Report, "steps" | "curve" | "watches"> {
  readonly reachable: number;
  readonly finds: readonly (Pick<Found, "code" | "at" | "message" | "way" | "replayed"> & {
    readonly kind: Found["kind"] | "kinds";
    /** What GOD had put in from outside, by `putIn`, where only such a play showed it. */
    readonly after?: string;
    /** `faultOf`, by which two plays have the same find. */
    readonly fault: string;
  })[];
  /** The places that take whatever comes from outside, which is no fault. */
  readonly outside: readonly string[];
  /** The names that the script asked for and that this play never held, which is no fault either. */
  readonly names: readonly string[];
}

/** A place that held several kinds, as a find; its way is the last one that the report has for a kind. */
function findOf({ id, about, place, written, seen }: KindPlace): Play["finds"][number] {
  const kinds = seen.map(({ kind, at, changed }) => {
    const after = changed === null ? "" : ` after ${putIn(changed)}`;
    return `${kind} ${at ?? "stood there"}${after}`;
  });
  return {
    kind: "kinds",
    code: about,
    at: seen[0]!.at,
    message: `${place}${written === null ? "" : `, written as ${written}`}: ${kinds.join(", ")}`,
    way: seen.findLast(({ way }) => way !== null)?.way ?? [],
    replayed: false,
    fault: faultOfPlace(id),
  };
}

export type Side = "base" | "head" | "again";
/**
 * `refused`: it does not compile. `unplayed`: it does, and the other side does not. `failed`: a play did not end well.
 * `skipped`: not played, since the play before the timed ones failed on a side.
 */
type Told = Play | "refused" | "unplayed" | "failed" | "skipped";

/** One package with one seed; its three plays are compared with each other and with nothing else. */
export interface Unit extends TimedUnit {
  readonly plays: Readonly<Record<Side, Told>>;
}

/** Runs Node with each of the `commands`, one at a time for `TURN_MS` in turn, so that all meet the same load. */
async function inTurn(commands: readonly (readonly string[])[]): Promise<Ended[]> {
  const running = commands.map((command) => {
    const child = spawn(process.execPath, ["--import", CLOCKS, ...command], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.kill("SIGSTOP");
    const [stdout, stderr]: [Buffer[], Buffer[]] = [[], []];
    child.stdout.on("data", (data: Buffer) => stdout.push(data));
    child.stderr.on("data", (data: Buffer) => stderr.push(data));
    const each = { child, left: PLAY_SECONDS * 1000, live: true };
    const ended = new Promise<Ended>((done) => {
      child.on("exit", () => (each.live = false));
      child.on("close", (status, signal) => {
        const [out, error] = [stdout, stderr].map((parts) => Buffer.concat(parts).toString());
        done({ stdout: out!, stderr: error!, status, signal });
      });
    });
    return { each, ended };
  });
  while (running.some(({ each }) => each.live))
    for (const { each } of running) {
      if (!each.live) continue;
      if (each.left <= 0) each.child.kill("SIGKILL");
      each.child.kill("SIGCONT");
      await sleep(TURN_MS);
      each.left -= TURN_MS;
      if (each.live) each.child.kill("SIGSTOP");
    }
  return Promise.all(running.map(({ ended }) => ended));
}

function playOf(report: Report): Play {
  const { steps, curve, watches, instructions, findings, names } = report;
  const finds = findings.map((found) => {
    const { kind, code, at, changed, message, way, replayed } = found;
    const after = changed && { after: putIn(changed) };
    return { kind, code, at, message, way, replayed, ...after, fault: faultOf(found) };
  });
  const places = kindsOf(report);
  const isOutside = ({ about }: KindPlace): boolean => about === "outside";
  return {
    steps,
    curve,
    watches,
    reachable: instructions.reachable,
    finds: [...finds, ...places.filter((each) => !isOutside(each)).map(findOf)],
    outside: places.filter(isOutside).map(({ id }) => id),
    names: (names?.never ?? []).map(({ holder, name }) => `${holder} ${name}`),
  };
}

/** What is told of a unit of which nothing is timed, by what the play before gave on each side; else null. */
function untimed(first: Told, second: Told): Unit["plays"] | null {
  const failed = first === "failed" || second === "failed";
  if (!failed && first !== "refused" && second !== "refused") return null;
  const toldOf = (told: Told): Told =>
    typeof told === "string" ? told : failed ? "skipped" : "unplayed";
  const base = toldOf(first);
  return { base, head: toldOf(second), again: failed ? "skipped" : base };
}

export async function playUnit(
  { hash, seed, round }: TimedUnit,
  packages: string,
  out: string,
  checkouts: Readonly<Record<"base" | "head", string>>,
  watch: string | null,
  options: readonly string[],
): Promise<Unit> {
  const path = join(packages, hash);
  const played = async (
    sides: readonly Side[],
    name: string,
    given: readonly string[],
  ): Promise<Told[]> => {
    const plays = sides.map((side) => {
      const to = join(out, "plays", `${name}-${side}-${seed}-${round}`);
      const off = side !== "head" && watch !== null ? ["--off", watch] : [];
      const checkout = checkouts[side === "head" ? "head" : "base"];
      return { to, command: commandOf(checkout, path, to, [...options, ...off, ...given]) };
    });
    const ended = await inTurn(plays.map(({ command }) => command));
    return ended.map((each, index) => {
      const outcome = outcomeOf(path, plays[index]!.to, each);
      if (isReport(outcome)) return playOf(outcome);
      return outcome === null ? "failed" : "refused";
    });
  };
  // The first play of a package compiles it too, which would make that side look slower.
  const [first] = await played(["base"], "compile", ["--steps", "1"]);
  const [second] = await played(["head"], "compile", ["--steps", "1"]);
  for (const [side, told, wanted] of [
    ["base", first!, false],
    ["head", second!, true],
  ] as const)
    if (watch !== null && typeof told !== "string")
      if (told.watches.some(({ name }) => name === watch) !== wanted)
        throw new Error(`The ${side} has ${wanted ? "no" : "a"} watch "${watch}".`);
  const without = untimed(first!, second!);
  if (without !== null) return { hash, seed, round, plays: without };
  const [base, head, again] = await played(["base", "head", "again"], "play", [
    "--seed",
    String(seed),
  ]);
  return { hash, seed, round, plays: { base: base!, head: head!, again: again! } };
}

if (import.meta.main) {
  const [packs, set, out, base, head, watch, seeds, seconds, rounds, perJob, part] =
    process.argv.slice(2);
  const scratch = process.env.SX_SCRATCH ?? out!;
  const options = ["--seconds", seconds!, "--cache", join(scratch, "cache")];
  const checkouts = { base: base!, head: head! };
  const off = watch === "-" ? null : watch!;
  const from = Number(part) * Number(perJob);
  const each = seeds!.split(",").map(Number);
  const units = unitsOf(packagesIn(packs!), each, Number(rounds)).slice(
    from,
    from + Number(perJob),
  );
  const packages = join(scratch, "packages");
  const hashes = units.map(({ hash }) => hash);
  unpack(packs!, hashes, packages);
  for (const unit of units)
    publish(
      out!,
      "units",
      nameOf(unit),
      await playUnit(unit, join(packages, set!), out!, checkouts, off, options),
    );
}
