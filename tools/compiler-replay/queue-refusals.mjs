// What the stand-in queues of the tests (`test-fixtures.mjs`) refuse of a job, so that a step which writes one of these
// fails its test (#9195). This is not the queue: it catches the five faults below, each a thing that a step of the replay
// decides as it writes a job, and no other. Whether the queue takes the jobs of a new or changed step, only its own check
// says: `sx-job submit-batch --check FILE`, once at READY.
//
// 1. A job of class light for more than ten minutes, the queue's limit for one; the steps write its time in whole minutes.
// 2. `--capped` without `--needs-baseline`, the store it qualifies.
// 3. `--patch` without the `--checkout` of its name.
// 4. A script that reads the tree of a name which no `--commit`, or no `--checkout`, gives.
// 5. A file of `--in` or `--patch` that is not there when the job is submitted.
import { existsSync } from "node:fs";
import { quoted } from "./common.mjs";
import { wordsIn } from "./results.mjs";

/** The jobs of a batch's `lines`, each its words; it throws at a line that `quoted` did not write. */
export const jobsIn = (lines) =>
  lines.map((line) => {
    const words = wordsIn(line);
    if (words.map(quoted).join(" ") !== line) throw new Error(`no line of quoted words: ${line}`);
    return words;
  });

/** The name, "" where it has none, and the value of an option's `NAME=VALUE`; a path may hold a `=` of its own. */
const pairOf = (text) =>
  /^(?:([\w.-]+)=)?([^]*)$/u
    .exec(text)
    .slice(1)
    .map((part) => part ?? "");

/** Which of the five faults the job of `args`, the arguments of `sx-job submit`, has; `null` where it has none. */
export function refusalOf(args) {
  const options = args.slice(0, args.indexOf("--"));
  const all = (option) => options.filter((_, at) => options[at - 1] === option);
  const names = (option) => all(option).map((value) => pairOf(value)[0]);
  if (all("--class").includes("light") && !/^(?:[1-9]|10)m$/u.test(all("--timeout")[0] ?? "1m"))
    return "--class light is for probes of 10 minutes at most";
  if (options.includes("--capped") && !options.includes("--needs-baseline"))
    return "--capped without --needs-baseline";
  const given = { TREE: names("--commit"), CHECKOUT: names("--checkout") };
  if (!names("--patch").every((name) => given.CHECKOUT.includes(name)))
    return "--patch without its --checkout";
  for (const [, kind, name = ""] of args.at(-1).matchAll(/\$\{?SX_(TREE|CHECKOUT)(?:_(\w+))?/gu))
    if (!given[kind].includes(name))
      return `the script reads the ${kind.toLowerCase()} '${name}', which no option gives`;
  const files = [...all("--in"), ...all("--patch")].map((value) => pairOf(value)[1]);
  const absent = files.find((file) => !existsSync(file));
  return absent === undefined ? null : `${absent}: no such file or folder`;
}
