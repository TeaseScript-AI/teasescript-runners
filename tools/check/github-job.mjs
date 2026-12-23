// Prints what this machine tells a process of itself, to see which of it differs between machines of one kind.
import { readFileSync } from "node:fs";
import { availableParallelism, totalmem } from "node:os";
import { getHeapStatistics } from "node:v8";

const say = (what, value) => console.log(`machine ${what} = ${JSON.stringify(value)}`);
say("memory", totalmem());
say("cores", availableParallelism());
say("heap limit", getHeapStatistics().heap_size_limit);
say("resolv.conf", readFileSync("/etc/resolv.conf", "utf8").split("\n").filter((line) => /^[^#]/u.test(line)));
for (const [name, value] of Object.entries(process.env).sort())
  if (!/TOKEN|SECRET|PASS|KEY/iu.test(name) && !/^(?:GITHUB_|RUNNER_|ACTIONS_)/u.test(name)) say(`env ${name}`, value);
