// The armed test's own control: a check or a warning the checker gives, taken away as a checker does that forgets it.
import { nameOf, NO_FAULT } from "./look.mjs";

/**
 * What each `forgets`: the check or the warning on `line` (from 1), or a kind, of every read (added reads move the
 * lines). `shows` is what the armed test must then say, and only then.
 */
const PLANTED = [
  {
    what: "the check of a shared variable's store under an 'if' in a function",
    source: `global kept = 1
function keep(value) {
  if flag {
    kept = value
  }
}
keep(hostValue)
exit
`,
    line: 4,
    forgets: "check",
    shows: "store 4",
  },
  {
    what: "the null a branch stores",
    source: `let kept = 1
if flag {
  kept = null
}
say "\${kept}", instant
exit
`,
    forgets: "null",
    shows: "read 3 kept",
  },
  {
    what: "the check of a store in a function's timer",
    source: `let kept = 1
function later(value) {
  timer async hidden 1 ms {
    kept = value
  }
}
later(hostValue)
wait 5 ms
exit
`,
    line: 4,
    forgets: "check",
    shows: "store 4",
  },
  {
    what: "the warning of a fallback of outside data",
    source: `let whole: integer = hostValue otherwise 1
say "\${whole}", instant
exit
`,
    line: 1,
    forgets: "warning",
    shows: "untold 1",
  },
];

const startsOn = (line) => (site) => site.span?.start.line === line - 1;

/** The analysis with what a planted fault forgets taken out. */
function forgetting({ line, forgets }) {
  const here = startsOn(line);
  const without = (checks) => checks && new Map([...checks].filter(([site]) => !here(site)));
  if (forgets !== "check" && forgets !== "warning")
    return {
      ...NO_FAULT,
      answers: (answers) => ({
        graph: answers.graph,
        storedPlace: (node) => answers.storedPlace(node),
        admittedType: (id, path) => answers.admittedType(id, path),
        at: (node) => {
          const { items = [] } = answers.at(node) ?? {};
          return { items: items.filter(({ tag }) => tag !== forgets) };
        },
      }),
    };
  const outcomeOf = (outcome) => {
    const { checked } = outcome;
    const { runtimeChecks, coreChecks, diagnostics } = checked;
    const left =
      forgets === "warning"
        ? { diagnostics: diagnostics.map((list) => list.filter((each) => !here(each))) }
        : {
            runtimeChecks: without(runtimeChecks),
            coreChecks: coreChecks && {
              ...coreChecks,
              partChecks: without(coreChecks.partChecks),
              chosenChecks: without(coreChecks.chosenChecks),
            },
          };
    return { ...outcome, checked: { ...checked, ...left } };
  };
  return { ...NO_FAULT, outcome: outcomeOf };
}

/** What is wrong with the test itself, by the planted faults over `look`: a fault it does not see, or sees unplanted. */
export function unseenFaults(look, plant = forgetting) {
  const wrong = [];
  for (const planted of PLANTED) {
    const files = [{ path: "main.tease", source: planted.source }];
    const inputs = { globals: { hostValue: "red", flag: true } };
    const shown = (options) => {
      const { finds, missed } = look(files, inputs, options);
      return [...missed, ...finds.map(nameOf)];
    };
    const whole = shown({});
    if (whole.length > 0) wrong.push(`${planted.what}: with it there, ${whole.join(", ")}`);
    const without = shown({ fault: plant(planted) });
    if (!without.includes(planted.shows))
      wrong.push(`${planted.what}: forgotten and NOT SEEN (${without.join(", ") || "nothing"})`);
  }
  return wrong;
}
