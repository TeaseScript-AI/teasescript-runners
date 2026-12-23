// Runs the recorder's own test alone, and prints which checked forms of libc's calls this machine's libraries take.
import { execFileSync, spawnSync } from "node:child_process";

const says = (command, ...given) =>
  execFileSync(command, given, { encoding: "utf8", maxBuffer: 2 ** 28 }).split("\n");
const libraries = says("ldd", process.execPath).flatMap(
  (line) => /=> (\S+\/lib\S*)/u.exec(line)?.[1] ?? [],
);
for (const path of [process.execPath, ...libraries]) {
  const taken = says("nm", "-D", path)
    .flatMap((line) => /^ +U ([^@\s]+)/u.exec(line)?.[1] ?? [])
    .filter((name) => /_chk$|^__open.*_2$/u.test(name));
  console.log(`checked forms ${path}: ${taken.join(" ") || "none"}`);
}
console.log(says("cc", "--version")[0]);
const run = spawnSync(
  process.execPath,
  ["--test", "--test-reporter=spec", "tools/test-runner/inputs/record.test.mjs", "tools/test-runner/inputs/leave-out.test.mjs"],
  { stdio: "inherit" },
);
process.exitCode = run.status ?? 3;
