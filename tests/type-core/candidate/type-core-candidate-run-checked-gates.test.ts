import assert from "node:assert/strict";
import test from "node:test";

import { type SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  candidate,
  insideSlice,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";

// #5691, V30 "Valid code": a gate past the syntax screen at a use the runtime checks whatever the plan carries plans,
// with TSV078 at the gate's site, or the core's own diagnostic there standing in, which records the warning's kind and
// gate (ruling 76394), and a wrong value stops the run there; a gate whose check the plan owes stays a refusal. Each
// row's answer is V30's: the warning at the use, the run's error at it.

interface Row {
  readonly name: string;
  readonly source: string;
  /**
   * The warnings' `code@start:end`, with `(kind: gate)` where one records the gate; `null` where the route still
   * refuses the program.
   */
  readonly warnings: readonly string[] | null;
  /** The message of the diagnostic that records the gate, where the row states it. */
  readonly message?: string;
  /** The fix that message gives, where the row states one. */
  readonly fix?: string;
  /** Per host value, the run's failure `CODE@start` or what it says. */
  readonly runs: readonly (readonly [SerializableRuntimeValue, string | readonly string[]])[];
}

const LACKS = "checker lacks a rule";
const ACTS = "creator can act";

const ROWS: readonly Row[] = [
  {
    // (this member or element read: a tested outside dict's keys, #4398)
    name: "a member read of a tested outside dict",
    source: 'if hostValue is dict {\n  say "${hostValue.keys.length}"\n}\nexit\n',
    warnings: [`TSV078@32:46 (${LACKS}: this member or element read)`],
    message:
      "The compiler cannot check here yet that 'hostValue' has 'keys'; it is checked when the script runs.",
    runs: [
      [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, ["1"]],
      [5, []],
    ],
  },
  // (rulings 81629 on #5869 and 81957: beside the checker's own warning at the gate, that warning records it and both
  // checks run; the checker's own error there stands, with no plan)
  {
    name: "a dict key of outside data",
    source: 'let d = dict{ a: 1 }\nlet n = d.get(hostValue, default: 0)\nsay "${n}"\nexit\n',
    warnings: ["TSV043@35:44 (creator can act: this operand)"],
    runs: [
      ["a", ["1"]],
      [5, "TSR062@35"],
    ],
  },
  {
    name: "a dict key of a number",
    source: 'let d = dict{ a: 1 }\nlet n = d.get(1, default: 0)\nsay "${n}"\nexit\n',
    warnings: ["error TSV043@35:36"],
    runs: [],
  },
  {
    // (a `get` of a receiver of no known kind: its index or key checked as it runs, a list's or a dict's)
    name: "a get of outside data",
    source: "let x: integer = hostValue.get(0, default: 0)\nsay x\nexit\n",
    // (the store's and the call's own warnings, and two at the index, one of which records the gate)
    warnings: [
      "TSV041@17:45",
      "TSV043@17:45",
      `TSV043@31:32 (${LACKS}: this operand)`,
      "TSV043@31:32",
    ],
    runs: [
      [{ kind: "list", items: [7] }, ["7"]],
      [{ kind: "dict", entries: [{ key: "a", value: 1 }] }, "TSR062@31"],
    ],
  },
  {
    name: "a member a number does not have",
    source: "let xs = 4\nsay xs.first\nexit\n",
    warnings: ["error TSV043@15:23"],
    runs: [],
  },
  {
    // (a number function's argument beside the checker's own warning, which records the gate: both checks run)
    name: "a member read of an unsettled value at a number function",
    source: 'say "${ceil(([hostValue][0].value))}"\nexit\n',
    warnings: [`TSV043@13:33 (${ACTS}: an argument that its built-in checks)`],
    runs: [
      [{ kind: "object", properties: [{ name: "value", value: 2.5 }] }, ["3"]],
      [{ kind: "object", properties: [{ name: "value", value: "2" }] }, "TSV043@7"],
    ],
  },
  {
    // (this case: a case the subject's kinds show never matches; the run compares, no value to check)
    name: "a case of text on a whole number",
    source:
      'let v = hostValue + 1\nswitch v {\n  case 2 { say "two" }\n  case "a1" { say "text" }\n  default { say "other" }\n}\nexit\n',
    warnings: ["TSV043@8:17", `TSV078@63:67 (${LACKS}: this case)`, "TSV065@70:80"],
    // (proved never to match: the warning says so, where TSV049 is owed, #2720)
    message:
      "This case can never match: 'v' is a number, but \"a1\" is text (string). Use a case value of the same type.",
    runs: [
      [1, ["two"]],
      ["a", "TSR009@8"],
    ],
  },
  {
    // (a calendar unit's amount: whole in days, V30 §35, or the run stops at the unit)
    name: "a calendar unit's amount",
    source: 'let v = ([hostValue][0]) calendar days\nsay "${v}"\nexit\n',
    warnings: [`TSV078@9:23 (${ACTS}: this unit expression)`],
    runs: [
      [2, ["2 calendar days"]],
      [2.5, "TSR009@8"],
    ],
  },
  {
    // (a conversion's value without a `default:`: the warning suggests one, V30 §13)
    name: "toString without a default:",
    source: 'say "${toString([hostValue][0])}"\nexit\n',
    warnings: [`TSV078@16:30 (${ACTS}: an argument that its built-in checks)`],
    fix: "Give a fallback with 'default:' if the value may not convert.",
    runs: [],
  },
  {
    // (beside its `default:`, a value that does not convert gives the default, so V30 §13 asks no warning, a known
    // object too)
    name: "toString beside its default:",
    source: 'say "${toString(hostValue otherwise {a: 1}, default: "d")}"\nexit\n',
    warnings: [],
    runs: [
      ["7", ["7"]],
      [{ kind: "set", items: [1] }, ["d"]],
      [null, ["d"]],
    ],
  },
  // (outside data of a type nothing shows, at an operand its instruction or built-in checks: V30 §13's warning, #5754)
  {
    name: "outside data at an instruction",
    source: "exportText(hostValue)\nexit\n",
    warnings: [`TSV078@11:20 (${ACTS}: an operand its instruction does not take)`],
    message:
      "'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check its type first. 'hostValue' comes from outside the script, so its type is known only when the script runs.",
    runs: [[5, "TSR050@0"]],
  },
  {
    name: "outside data through a parameter",
    source: "function show(v) {\n  exportText(v)\n}\nshow(hostValue)\nexit\n",
    warnings: [`TSV078@32:33 (${ACTS}: an operand its instruction does not take)`],
    runs: [[5, "TSR050@21"]],
  },
  {
    name: "outside data in a cell of a list",
    source: "let r = findImages(all: [hostValue])\nexit\n",
    warnings: [`TSV078@24:35 (${ACTS}: an operand its instruction does not take)`],
    fix: "Keep the value in a new variable only when the script gets to it, and check its type first.",
    runs: [[5, "TSR081@24"]],
  },
  {
    name: "outside data checked at the store of a written type",
    source: "let v: string = hostValue\nexportText(v)\nexit\n",
    warnings: ["TSV041@16:25"],
    runs: [[5, "TSR058@16"]],
  },
  {
    name: "outside data a type test proves",
    source: "if hostValue is string {\n  exportText(hostValue)\n}\nexit\n",
    warnings: [],
    runs: [],
  },
  {
    name: "a list of outside data whose elements a type test proves",
    // (through a variable: a host value's own elements are admitted untested)
    source: "let v = hostValue\nif v is string[] {\n  let r = findImages(all: v)\n}\nexit\n",
    warnings: [],
    runs: [],
  },
  {
    // (whether such a test still holds at the use is not known, #2506: no warning tells the author to write it again)
    name: "outside data that tests in a timer's block prove, and data a test proves of another type",
    source:
      "let v = hostValue\ntimer(duration: 1 s, async: true) {\n  if hostValue is string[] { let r = findImages(all: hostValue) }\n  if hostValue is string { let d = round(hostValue) }\n  if v is integer { let a = round(v) } else if v is not number { return }\n  let c = round(v)\n}\nwait 2 s\nexit\n",
    warnings: [`TSV078@161:170 (${ACTS}: an argument that its built-in checks)`],
    runs: [],
  },
  {
    name: "outside data under tests that hold but count as lost: a store at another index, a second guard after a store (#7993)",
    source:
      "let v = [hostValue, hostValue]\nif v[0] is number {\n  v[1] = hostValue\n  let a = round(v[0])\n}\nlet w = hostValue\nif w is integer { let b = 1 } else if w is not number { exit }\nw = hostValue\nif w is integer { let c = 1 } else if w is not number { exit }\nlet d = round(w)\nexit\n",
    warnings: [],
    runs: [],
  },
  {
    name: "outside data at an operand that cannot run",
    source: "if false {\n  exportText(hostValue)\n}\nexit\n",
    warnings: ["TSV065@13:34"],
    runs: [],
  },
  {
    name: "outside data in the default of a function nobody calls",
    source:
      'function rest(count = round(hostValue)) {\n  say "${count}", instant\n}\nsay "hello", instant\nexit\n',
    warnings: [],
    runs: [],
  },
  {
    name: "outside data in the default of a function that runs",
    source:
      'rest()\nexit\nfunction rest(count = round(hostValue)) {\n  say "${count}", instant\n}\n',
    warnings: [`TSV078@40:49 (${ACTS}: an argument that its built-in checks)`],
    runs: [],
  },
  {
    name: "outside data as the text of fromJson, whose default: takes what is no JSON",
    source: 'say "${fromJson(hostValue, default: 0)}"\nexit\n',
    warnings: [],
    runs: [[5, ["0"]]],
  },
  {
    // (`askBooleans`' prefill stops the run at a `null`, V30 §20: that kind beside its list keeps the gate)
    name: "askBooleans' prefill of a list or null",
    source:
      'let p = [true, false]\nif hostValue == true { p = null }\nlet r = askBooleans("N?", texts: ["A", "B"], prefill: p)\nexit\n',
    warnings: null,
    runs: [],
  },
];

test("a gate at a use the runtime checks plans with a warning there, and a wrong value stops the run at it (#5691)", () => {
  for (const row of ROWS) {
    const result = insideSlice(() => candidate(row.source));
    if (row.warnings === null) {
      assert.equal(result, null, row.name);
      continue;
    }
    assert.notEqual(result, null, row.name);
    assert.deepEqual(
      result!.diagnostics.map(
        (d) =>
          `${d.severity === "warning" ? "" : `${d.severity} `}${d.code}@${d.span.start.offset}:${d.span.end.offset}${d.runCheck === undefined ? "" : ` (${d.runCheck.kind}: ${d.runCheck.gate})`}`,
      ),
      row.warnings,
      row.name,
    );
    if (row.message !== undefined)
      assert.equal(
        result!.diagnostics.find((d) => d.runCheck !== undefined)?.message,
        row.message,
        row.name,
      );
    if (row.fix !== undefined)
      assert.ok(
        result!.diagnostics.find((d) => d.runCheck !== undefined)?.message.includes(row.fix),
        row.name,
      );
    for (const [value, expected] of row.runs) {
      const ran = runWith(result!.plan!, value);
      assert.deepEqual(
        typeof expected === "string" ? ran.failure?.replace(/:\d+$/u, "") : ran.says,
        expected,
        `${row.name} with ${JSON.stringify(value)}`,
      );
    }
  }
});
