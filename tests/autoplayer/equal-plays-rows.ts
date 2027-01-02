import type { Pair } from "../../autoplayer/equal-plays-job.js";

const sound: Pair = { base: "played", head: "played", fields: {}, first: [] };
const failed = (kind: "ended" | "overran" | "cut", why: string): Pair => ({
  ...sound,
  head: "failed",
  failures: { head: { kind, why } },
});
type What = "equal" | "differs" | "exit" | "over" | "cut" | "none";
/** What a job can bring for a pair; `none`: it leaves no output, and plays nothing more. */
export const OUTCOMES: Readonly<Record<What, Pair | null>> = {
  equal: sound,
  differs: { ...sound, fields: { steps: 1 }, first: [{ path: "steps", base: "1", head: "2" }] },
  exit: failed("ended", "exit 1"),
  over: failed("overran", "over its time"),
  cut: failed("cut", "its job ended"),
  none: null,
};
type Some = Readonly<Partial<Record<"w" | "x" | "y" | "z", readonly What[]>>>;

/** One case of which pairs a call plays again; `name` holds its row in the evidence of #9838. */
export interface Row {
  readonly name: string;
  /** What the pairs had before the call, and the jobs of an earlier call that are still open. */
  readonly had?: Some;
  readonly open?: string;
  /** What each turn of a pair brings, the last of them again and again; `equal` where nothing is named. */
  readonly brings: Some;
  /** So many shared jobs for four pairs; 1 unless named. */
  readonly jobs?: 2;
  /** The wait of the first round runs out. */
  readonly runsOut?: true;
  /** The jobs that the call queues: `|` stands between jobs, `/` between rounds. */
  readonly queues: string;
  /** What it tells of each pair that is not equal; `old` for a failure from before the call. */
  readonly tells: string;
}

const before = ["none", "exit", "over"] as const;
/** The same case for a pair `x` that had nothing, an exit, or a play over its time, which starts alone. */
const each = (
  name: string,
  x: readonly What[],
  tells: string,
  rest = "",
  brings: Some = {},
): Row[] =>
  before.map((had) => ({
    name: `${name}, had ${had}`,
    ...(had !== "none" && { had: { x: [had] } }),
    brings: { ...brings, x },
    queues: `${had === "over" ? "x | w y z" : "w x y z"}${had === "over" ? "" : rest}`,
    tells,
  }));

export const ROWS: readonly Row[] = [
  ...each("a: a sound result", ["differs"], "x different"),
  ...each("b: an exit", ["exit"], "x exit"),
  ...each("c: over its time", ["over"], "x over"),
  ...each(
    "d, f: cut in a shared job, the others behind it",
    ["cut", "differs"],
    "x different",
    " / x | y z",
  ).slice(0, 2),
  ...each("e, j: cut each time", ["cut"], "x cut", " / x | y z"),
  {
    name: "d: cut at the last pair of a job",
    brings: { z: ["cut", "differs"] },
    queues: "w x y z / z",
    tells: "z different",
  },
  {
    name: "f: old failures behind a cut",
    had: { w: ["exit"], x: ["exit"], y: ["exit"], z: ["exit"] },
    brings: { w: ["cut", "equal"], x: ["differs"], y: ["differs"], z: ["exit"] },
    queues: "w x y z / w | x y z",
    tells: "x different, y different, z exit",
  },
  {
    name: "g: no output of one job, while another brings something",
    had: { z: ["exit"] },
    brings: { y: ["none", "differs"], z: ["differs"] },
    jobs: 2,
    queues: "w x | y z / y z",
    tells: "y different, z different",
  },
  {
    name: "g: no output of a job of its own",
    had: { x: ["over"] },
    brings: { x: ["none"] },
    queues: "x | w y z",
    tells: "x old over",
  },
  {
    name: "h: no output of any job",
    had: { x: ["exit"], y: ["over"] },
    brings: { w: ["none"], y: ["none"] },
    queues: "y | w x z",
    tells: "w missing, x old exit, y old over, z missing",
  },
  {
    name: "i: each shared job is cut at its first pair",
    brings: { w: ["cut", "differs"], y: ["cut", "differs"] },
    jobs: 2,
    queues: "w x | y z / w | y | x z",
    tells: "w different, y different",
  },
  {
    name: "k: the wait runs out",
    had: { x: ["exit"] },
    brings: { w: ["none"] },
    runsOut: true,
    queues: "w x y z",
    tells: "w missing, x old exit, y missing, z missing",
  },
  {
    name: "l: jobs of an earlier call bring all",
    had: { x: ["exit"] },
    open: "w x y z",
    brings: { x: ["differs"], z: ["exit"] },
    queues: "",
    tells: "x different, z exit",
  },
  {
    name: "m: a cut in a job of an earlier call, old failures behind it",
    had: { y: ["exit"], z: ["exit"] },
    open: "w x y z",
    brings: { x: ["cut", "equal"], y: ["differs"] },
    queues: "x | y z",
    tells: "y different",
  },
  {
    name: "n: jobs of an earlier call without some of the pairs",
    had: { z: ["exit"] },
    open: "w x",
    brings: { z: ["differs"] },
    queues: "y z",
    tells: "z different",
  },
  {
    name: "p: a second call, after one that left a failure",
    had: { w: ["equal"], x: ["cut", "cut"], y: ["differs"], z: ["exit"] },
    brings: { x: ["over"], z: ["differs"] },
    queues: "x | z",
    tells: "x over, y different, z different",
  },
];
