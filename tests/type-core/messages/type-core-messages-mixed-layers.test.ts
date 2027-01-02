// A mixed element's type names its set and dict layers as sets and dicts.

import assert from "node:assert/strict";
import test from "node:test";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { coreMessage, messageSource } from "../../../src/type-inference/core/messages.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import { reported, main } from "../../helpers/type-core/type-core-messages-setup.js";

/**
 * #1825: a mixed error names each set layer of its elements' type as a set: directly, inside a dict and around one,
 * inside a list, in a join, below a property, a written copy and a nullable one, and each side by its own values where
 * a set and a list meet (in both orders; the second error there is #2007's, not pinned). A nested list and a dict of
 * lists stay as they were. In four modes.
 */
test("a mixed element's type names its set layers as sets (#1825)", () => {
  const ONE = "A list holds one type. Use values of one type in it.";
  const cases: readonly (readonly [source: string, message: string])[] = [
    [
      'let xs=[set[[1]],set[["x"]]]\nexit\n',
      `This list mixes a set (set[list[integer]]) and a set (set[list[string]]). ${ONE}`,
    ],
    [
      'let xs=[dict {k:set[[1]]},dict {k:set[["x"]]}]\nexit\n',
      `This list mixes a dict (dict[string, set[list[integer]]]) and a dict (dict[string, set[list[string]]]). ${ONE}`,
    ],
    [
      'let xs=[set[dict {k:1}],set[dict {k:"x"}]]\nexit\n',
      `This list mixes a set (set[dict[string, integer]]) and a set (set[dict[string, string]]). ${ONE}`,
    ],
    [
      'let xs=[[set[1]],[set["x"]]]\nexit\n',
      `This list mixes a list (list[set[integer]]) and a list (list[set[string]]). ${ONE}`,
    ],
    [
      'let xs=[set[[1]]]+[set[["x"]]]\nexit\n',
      "'+' would mix a set (set[list[integer]]) and a set (set[list[string]]). A list holds one type. To allow both, put the type of the list before '=' in the declaration, " +
        "as in ': list[set[list[integer | string]]]'.",
    ],
    [
      'let xs=[set[1]]+[set["x"]]\nexit\n',
      "'+' would mix a set (set[integer]) and a set (set[string]). A list holds one type. To allow both, put the type of the list before '=' in the declaration, " +
        "as in ': list[set[integer | string]]'.",
    ],
    [
      'let xs=[{f:set[[1]]},{f:set[["x"]]}]\nexit\n',
      "This list mixes objects whose property 'f' holds a set (set[list[integer]]) in one and a set (set[list[string]]) in " +
        "another. A list holds one type. Give 'f' one type in every element.",
    ],
    [
      'let a:set[list[integer]]=set[[1]]\nlet b:set[list[string]]=set[["x"]]\nlet xs=[a,b]\nexit\n',
      `This list mixes a set (set[list[integer]]) and a set (set[list[string]]). ${ONE}`,
    ],
    [
      'let n:set[list[integer]?]=set[[1]]\nlet xs=[n,set[["x"]]]\nexit\n',
      `This list mixes a set (set[list[integer]?]) and a set (set[list[string]]). ${ONE}`,
    ],
    [
      'let xs=[set[[1]],[["x"]]]\nexit\n',
      `This list mixes a set (set[list[integer]]) and a list (list[list[string]]). ${ONE}`,
    ],
    [
      'let xs=[[["x"]],set[[1]]]\nexit\n',
      `This list mixes a list (list[list[string]]) and a set (set[list[integer]]). ${ONE}`,
    ],
    // (an `otherwise` names the set its operand gives, its fallback only where the operand may be null)
    [
      'let a:list[list[integer]]=[[1]]\nlet xs=[(a otherwise set[[2]]),set[["x"]]]\nexit\n',
      `This list mixes a list (list[list[integer]]) and a set (set[list[string]]). ${ONE}`,
    ],
    [
      'let a:set[list[integer]]=set[[1]]\nlet xs=[(a otherwise [[2]]),[["x"]]]\nexit\n',
      `This list mixes a set (set[list[integer]]) and a list (list[list[string]]). ${ONE}`,
    ],
    [
      'let a:set[list[integer]]=set[[1]]\nlet xs=[{p:(a otherwise [[2]])},{p:set[["x"]]}]\nexit\n',
      "This list mixes objects whose property 'p' holds a set (set[list[integer]]) in one and a set (set[list[string]]) in " +
        "another. A list holds one type. Give 'p' one type in every element.",
    ],
    // (controls: a nested list and a dict of lists)
    [
      'let xs=[[[1]],[["x"]]]\nexit\n',
      `This list mixes a list (list[list[integer]]) and a list (list[list[string]]). ${ONE}`,
    ],
    [
      'let xs=[dict {k:[1]},dict {k:["x"]}]\nexit\n',
      `This list mixes a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
    ],
  ];
  for (const mode of MODES)
    for (const [source, message] of cases) {
      const request = coreRequest(main(source));
      assert.ok(request !== null);
      const diagnostics = inMode(mode, () => analyseCore(request).diagnostics);
      const text = messageSource([source], diagnostics);
      const found = diagnostics.filter(
        (each) => each.code === "TSV044" && coreMessage(each, text) === message,
      );
      assert.equal(found.length, 1, `${JSON.stringify(mode)} ${source}: ${message}`);
      // (a set's `member` is the sentence's word alone: never a step of the rule's path, which rejects and checks)
      const paths = diagnostics.flatMap((each) =>
        "rule" in each && each.rule.rule === "mixed" ? [each.rule.path] : [],
      );
      assert.ok(
        paths.length > 0 && paths.every((path) => !path.includes("member")),
        `${JSON.stringify(mode)} ${source}: ${JSON.stringify(paths)}`,
      );
    }
});

/**
 * #1825: a growing join's every sentence names its set layers as sets: the set walk's answers are kept apart from the
 * dict walk's, which a later join over the same operands would otherwise read (#2017). Every TSV044's
 * description is checked; their count is not pinned (the checker reports the first join only). In four modes.
 */
test("a growing join names its set layers as sets in every sentence (#1825)", () => {
  for (const [source, sides] of [
    [
      'let a=[set[1]]\nlet b=[set["x"]]\nlet xs=a+b+b\nexit\n',
      "a set (set[integer]) and a set (set[string])",
    ],
    [
      'let a=[set[[1]]]\nlet b=[set[["x"]]]\nlet xs=a+b+b\nexit\n',
      "a set (set[list[integer]]) and a set (set[list[string]])",
    ],
  ] as const)
    for (const mode of MODES) {
      const sentences = inMode(mode, () => reported(main(source)))
        .filter((each) => each.code === "TSV044")
        .map((each) => each.message.split(". ")[0]!);
      assert.ok(sentences.length > 0, `${JSON.stringify(mode)} ${source}`);
      for (const sentence of sentences)
        assert.equal(sentence, `'+' would mix ${sides}`, `${JSON.stringify(mode)} ${source}`);
    }
});

const ONE = "A list holds one type. Use values of one type in it.";
const cases: readonly (readonly [source: string, message: string])[] = [
  [
    'let a:dict[string, list[integer?]]=dict {}\nlet xs=[a,dict {k: ["x"]}]\nexit\n',
    `This list mixes a dict (dict[string, list[integer?]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  // (a written copy that may be null: a dict still)
  [
    'let a:dict[string, list[integer]]?=dict {}\nlet xs=[a,dict {k: ["x"]}]\nexit\n',
    `This list mixes a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  // (an `otherwise` whose dict fallback never runs is its operand, a list, both orders; #1814)
  [
    'let xs=[([[1]] otherwise dict {k:[2]}),[["x"]]]\nexit\n',
    `This list mixes a list (list[list[integer]]) and a list (list[list[string]]). ${ONE}`,
  ],
  [
    'let xs=[[["x"]],([[1]] otherwise dict {k:[2]})]\nexit\n',
    `This list mixes a list (list[list[string]]) and a list (list[list[integer]]). ${ONE}`,
  ],
  // (nor an operand proved null: the fallback is the value; #1814)
  [
    'let a:dict[string, list[integer]]?=null\nlet xs=[(a otherwise [[1]]),[["x"]]]\nexit\n',
    `This list mixes a list (list[list[integer]]) and a list (list[list[string]]). ${ONE}`,
  ],
  [
    'let a:dict[string, list[integer]]?=null\nlet xs=[[["x"]],(a otherwise [[1]])]\nexit\n',
    `This list mixes a list (list[list[string]]) and a list (list[list[integer]]). ${ONE}`,
  ],
  // (nor below its own level: the dict a proved-null operand's written type has deeper is not followed either, both
  // orders, below a property, through a join; #1814)
  [
    'let a:list[dict[string, integer]]?=null\nlet xs=[(a otherwise [[1]]),[["x"]]]\nexit\n',
    `This list mixes a list (list[list[integer]]) and a list (list[list[string]]). ${ONE}`,
  ],
  [
    'let a:list[dict[string, integer]]?=null\nlet xs=[[["x"]],(a otherwise [[1]])]\nexit\n',
    `This list mixes a list (list[list[string]]) and a list (list[list[integer]]). ${ONE}`,
  ],
  [
    'let a:dict[string, dict[string, list[integer]]]?=null\nlet xs=[{f:(a otherwise [[[1]]])},{f:[[["x"]]]}]\nexit\n',
    "This list mixes objects whose property 'f' holds a list (list[list[list[integer]]]) in one and a list (list[list[list[string]]]) in " +
      "another. A list holds one type. Give 'f' one type in every element.",
  ],
  [
    'let a=null\nlet xs=[(a otherwise [[[1]]])]+[[[["x"]]]]\nexit\n',
    "'+' would mix a list (list[list[list[integer]]]) and a list (list[list[list[string]]]). A list holds one type. To allow both, put the type of the list before '=' in the declaration, " +
      "as in ': list[list[list[list[integer | string]]]]'.",
  ],
  [
    'let xs=[dict {k: [1]},dict {k: ["x"]}]\nexit\n',
    `This list mixes a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  [
    'let a:dict[string, list[integer]]=dict {}\nlet xs=[[a],[dict {k: ["x"]}]]\nexit\n',
    `This list mixes a list (list[dict[string, list[integer]]]) and a list (list[dict[string, list[string]]]). ${ONE}`,
  ],
  [
    'let xs=[dict {k: dict {j: [1]}},dict {k: dict {j: ["x"]}}]\nexit\n',
    `This list mixes a dict (dict[string, dict[string, list[integer]]]) and a dict (dict[string, dict[string, list[string]]]). ${ONE}`,
  ],
  [
    'let xs=[{f: dict {k: [1]}},{f: dict {k: ["x"]}}]\nexit\n',
    "This list mixes objects whose property 'f' holds a dict (dict[string, list[integer]]) in one and a dict (dict[string, list[string]]) in " +
      "another. A list holds one type. Give 'f' one type in every element.",
  ],
  // (a list and a dict at one path: each side by its own values, #1814)
  [
    'let xs=[[[1]],dict {k:["x"]}]\nexit\n',
    `This list mixes a list (list[list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  [
    'let xs=[dict {k:[1]},[["x"]]]\nexit\n',
    `This list mixes a dict (dict[string, list[integer]]) and a list (list[list[string]]). ${ONE}`,
  ],
  [
    'let a:list[list[integer]]=[[1]]\nlet xs=[a,dict {k:["x"]}]\nexit\n',
    `This list mixes a list (list[list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  [
    'let xs=[{f:[[1]]},{f:dict {k:["x"]}}]\nexit\n',
    "This list mixes objects whose property 'f' holds a list (list[list[integer]]) in one and a dict (dict[string, list[string]]) in " +
      "another. A list holds one type. Give 'f' one type in every element.",
  ],
  // (a host-assigned written dict carried through `otherwise`: its written dict, through the carrier, also below a
  // property and through an intermediate copy; #1814)
  [
    'let a:dict[string, list[integer]]?=null\na=hostValue\nlet xs=[(a otherwise dict {}),dict {k:["x"]}]\nexit\n',
    `This list mixes a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  [
    'let a:dict[string, list[integer]]?=null\na=hostValue\nlet xs=[{f:(a otherwise dict {})},{f:dict {k:["x"]}}]\nexit\n',
    "This list mixes objects whose property 'f' holds a dict (dict[string, list[integer]]) in one and a dict (dict[string, list[string]]) in " +
      "another. A list holds one type. Give 'f' one type in every element.",
  ],
  [
    'let a:dict[string, list[integer]]?=null\na=hostValue\nlet b=a otherwise dict {}\nlet xs=[b,dict {k:["x"]}]\nexit\n',
    `This list mixes a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). ${ONE}`,
  ],
  [
    'let a:dict[string, list[integer]]?=null\na=hostValue\nlet xs=[a otherwise dict {k:[1]}]+[dict {k:["x"]}]\nexit\n',
    "'+' would mix a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). A list holds one type. Use values of one " +
      "type in both lists.",
  ],
  // (a host-assigned written dict through a default, its own read: a `load`'s, on either side and below a property,
  // and a `get`'s; #1814)
  [
    'let a:dict[string, list[integer]]=dict {k:[1]}\na=hostValue\nlet xs=[load("key",default:a)]+[dict {k:["x"]}]\nexit\n',
    "'+' would mix a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). A list holds one type. Use values of one " +
      "type in both lists.",
  ],
  [
    'let a:dict[string, list[integer]]=dict {k:[1]}\na=hostValue\nlet xs=[dict {k:["x"]}]+[load("key",default:a)]\nexit\n',
    "'+' would mix a dict (dict[string, list[string]]) and a dict (dict[string, list[integer]]). A list holds one type. Use values of one " +
      "type in both lists.",
  ],
  [
    'let a:dict[string, list[integer]]=dict {k:[1]}\na=hostValue\nlet xs=[{f:load("key",default:a)}]+[{f:dict {k:["x"]}}]\nexit\n',
    "'+' would mix objects whose property 'f' holds a dict (dict[string, list[integer]]) in one and a dict (dict[string, list[string]]) in " +
      "another. A list holds one type. Give 'f' one type in every element.",
  ],
  [
    'let a:dict[string, list[integer]]=dict {k:[1]}\na=hostValue\nlet xs=[[].get(0,default:a)]+[dict {k:["x"]}]\nexit\n',
    "'+' would mix a dict (dict[string, list[integer]]) and a dict (dict[string, list[string]]). A list holds one type. Use values of one " +
      "type in both lists.",
  ],
  // (a list of dicts at the leaf: a list, as before)
  [
    'let xs=[[dict {k: 1}],[dict {k: "x"}]]\nexit\n',
    `This list mixes a list (list[dict[string, integer]]) and a list (list[dict[string, string]]). ${ONE}`,
  ],
];

/**
 * #1762: a mixed error names a dict layer of its elements' type as a dict, as the current checker's first sentence does:
 * a written copy's (one that may be null too), a literal's, below a list, below a property, two deep, and a join's;
 * each side by its own values where a list and a dict meet. In four modes.
 */
test("a mixed element's type names its dict layers as dicts (#1762)", () => {
  for (const mode of MODES)
    for (const [source, message] of cases) {
      const found = inMode(mode, () => reported(main(source))).filter(
        (each) => each.code === "TSV044" && each.message === message,
      );
      assert.equal(found.length, 1, `${JSON.stringify(mode)} ${source}: ${message}`);
    }
  // (a dict copy that may hold null there: a dict; the element's own null is #1753's, so only the type's text)
  for (const mode of MODES) {
    const [mixed] = inMode(mode, () =>
      reported(
        main(
          'let a:dict[string, list[integer]]?=dict {}\na=hostValue\nlet xs=[a,dict {k: ["x"]}]\nexit\n',
        ),
      ),
    ).filter((each) => each.code === "TSV044");
    assert.match(
      mixed?.message ?? "",
      /^This list mixes a dict \(dict\[string, list\[integer\]\]\)/u,
      JSON.stringify(mode),
    );
  }
  // (a join's, its fix as the join's)
  for (const mode of MODES) {
    const [mixed] = inMode(mode, () =>
      reported(main('let xs=[dict {k: [1]}]+[dict {k: ["x"]}]\nexit\n')),
    ).filter((each) => each.code === "TSV044");
    assert.match(
      mixed?.message ?? "",
      /^'\+' would mix a dict \(dict\[string, list\[integer\]\]\) and a dict \(dict\[string, list\[string\]\]\)\. /u,
      JSON.stringify(mode),
    );
  }
});
