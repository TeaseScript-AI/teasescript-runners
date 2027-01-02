import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, languageProjectOverview } from "../../src/index.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { playContinued } from "../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";

// A tag with its lasting ID where nothing but a tag can stand (V30 §41). The places stand in
// `written-path-sites.test.ts`.

interface Project {
  /** The tags of `room.tease`, as its header writes them; without them there is no such file. */
  readonly header?: string;
  readonly keywords?: readonly string[];
}

function compiled(main: string, { header, keywords }: Project = {}) {
  const files = [
    { path: "main.tease", source: `${main}\nexit\n` },
    ...(header === undefined
      ? []
      : [{ path: "room.tease", source: `---\ntags: ${header}\n---\nsay "Here"\nexit\n` }]),
  ];
  const images = keywords === undefined ? [] : [{ path: "a.jpg", keywords }];
  const { plan, diagnostics } = compileProject(files, { images });
  // (TSV065: no line goes to the room)
  const told = diagnostics.filter(({ code }) => code !== "TSV065");
  const roomRuns = told.length === diagnostics.length;
  const codes = told.map(({ code, path }) => `${code} ${path}`);
  return { files, images, plan, told, codes, roomRuns };
}

const said = (main: string, project?: Project) => {
  const { plan, codes } = compiled(main, project);
  assert.ok(plan !== null, `${main}: ${codes.join()}`);
  assert.deepEqual(validateInstructionPlan(plan).errors, [], main);
  const { status, events, session } = firstStop(plan);
  return status === "failed" ? [session.view().failure!.code] : saidTexts(events);
};

// [the tag that is asked for, the tag that is there, whether they are the same]
const RELATIONS = [
  ["bedroom~q4r8s", "bedroom", true],
  ["bedroom", "bedroom~q4r8s", true],
  ["bedroom~q4r8s", "bedroom~q4r8s", true],
  ["slaapkamer~q4r8s", "bedroom~q4r8s", true],
  ["bedroom~q4r8s", "kitchen", false],
  ["bedroom", "kitchen~q4r8s", false],
  ["bedroom~q4r8s", "kitchen~w5n3c", false],
] as const;

test("two tags are the same by their IDs, and by their names where one of them has none, when a query is compiled and when it is played", async () => {
  for (const [asked, has, same] of RELATIONS) {
    const keywords = [`${has}: 4`];
    for (const [query, without] of [
      [`where: "${asked}"`, false],
      [`where: "${asked}" > 3`, false],
      [`any: ["other", "${asked}"]`, false],
      [`none: ["${asked}"]`, true],
    ] as const) {
      const found = [String(same === without ? 0 : 1)];
      const context = `${query}, ${has}`;
      assert.deepEqual(said(`say findImages(${query}).length`, { keywords }), found, context);
      const scripts = `say findScripts(from: "room.tease", ${query}).length`;
      assert.deepEqual(said(scripts, { header: keywords[0]! }), found, context);
    }
    // What the compile proves of a pick is what the play does.
    const pick = `showImage tagged "${asked}"`;
    const { plan, codes } = compiled(pick, { keywords });
    assert.equal(codes.includes("TST002 main.tease"), !same, pick);
    assert.equal(
      firstStop(plan!).session.inspectState().state.stageImage,
      same ? "a.jpg" : null,
      pick,
    );
    const call = compiled(`call tagged "${asked}", from: "room.tease"`, { header: keywords[0]! });
    assert.equal(call.roomRuns, same, asked);
  }
  // Saved at a wait before the pick, and restored.
  const { files, images } = compiled(
    'wait 1 s\nsay findImages(where: "bedroom~q4r8s", any: ["old~w5n3c"]).length',
    { keywords: ["bedroom~q4r8s", "new~w5n3c"] },
  );
  const play = await playContinued(files, { images, warnings: ["TST009"] });
  assert.deepEqual(play.said, ["1"]);
});

test("a header takes an ID behind every form of a tag's name, and the plan has the ID beside the name", () => {
  const header =
    '" Bedroom~q4r8s ", corner-time~a7k2p: 4, level-2~k3x9m: -1.5, if~4r8sq: 2,\nversion~w5n3c: 1';
  const { plan, codes } = compiled("say 1", { header });
  assert.deepEqual(codes, ["TSH019 room.tease"]);
  assert.deepEqual(plan!.files[1]!.tags, [
    { name: "bedroom", lastingId: "q4r8s", value: null },
    { name: "corner-time", lastingId: "a7k2p", value: 4 },
    { name: "if", lastingId: "4r8sq", value: 2 },
    { name: "level-2", lastingId: "k3x9m", value: -1.5 },
    { name: "version", lastingId: "w5n3c", value: 1 },
  ]);
  const text = "---\ntags: bedroom~q4r8s: 4\n---\nexit\n";
  const [overview] = languageProjectOverview([{ path: "main.tease", text }]);
  assert.deepEqual(overview!.diagnostics, []);
  assert.deepEqual(overview!.header!.tags, [{ name: "bedroom", lastingId: "q4r8s", value: 4 }]);
});

test("a tag with and without its ID in one script or picture is one tag, with the ID and the number", () => {
  const both = [{ name: "punishment", lastingId: "a7k2p", value: 4 }];
  const { plan, codes } = compiled("say 1", {
    header: '"punishment~a7k2p", punishment: 4',
    keywords: ["punishment: 4", "punishment~a7k2p"],
  });
  assert.deepEqual(codes, ["TSH011 room.tease"]);
  assert.deepEqual([plan!.files[1]!.tags, plan!.images[0]!.tags], [both, both]);
  const two = { header: "punishment~a7k2p: 3, punishment: 4", keywords: ["a~a7k2p: 3", "a: 4"] };
  assert.deepEqual(compiled("say 1", two).codes, ["TST004 a.jpg", "TST004 room.tease"]);
});

test("one name with two IDs is an error, and one ID with two names a warning, which name the other place and are told once", () => {
  const header = '"piano~q4r8s"';
  const messages = (main: string, project: Project) => {
    const { told, plan } = compiled(main, project);
    return { told: told.map(({ path, message }) => `${path}: ${message}`), plan: plan !== null };
  };
  const twoTags =
    "are two tags with one name. If they are one tag, write the same ID at both. If not, give one of them another name.";
  const list = (tag: string) => `if false { say findImages(all: ["${tag}", "${tag}"]).length }`;
  assert.deepEqual(messages(list("piano~w5n3c"), { header }), {
    told: [`room.tease: 'piano~q4r8s' and 'piano~w5n3c' on line 1 of main.tease ${twoTags}`],
    plan: false,
  });
  assert.deepEqual(messages(list("piano~w5n3c"), { keywords: ["piano~q4r8s: 2"] }), {
    told: [`main.tease: 'piano~w5n3c' and 'piano~q4r8s' of the image 'a.jpg' ${twoTags}`],
    plan: false,
  });
  assert.deepEqual(messages("say 1", { keywords: ["piano~q4r8s", "piano~w5n3c"] }).plan, false);
  assert.deepEqual(messages(list("piano~q4r8s"), { header }), { told: [], plan: true });
  assert.deepEqual(messages(list("piano"), { header }), { told: [], plan: true });
  assert.deepEqual(messages(list("organ~q4r8s"), { header }), {
    told: [
      "room.tease: 'piano~q4r8s' has the ID of 'organ~q4r8s' on line 1 of main.tease, so the two count as one tag. Was the tag renamed? Then write one name at both. If 'piano' is another tag, it needs its own ID.",
    ],
    plan: true,
  });
});

test("signs that are no lasting ID are an error in a header, also beside an error of the syntax, and leave a keyword out", () => {
  for (const signs of ["q4r8", "q4r8st", "Q4R8S", "q4r8i", "", "q4r8s~w5n3c"]) {
    const { codes, plan } = compiled("say 1", { header: `"bedroom~${signs}"` });
    assert.deepEqual([codes, plan], [["TSV083 room.tease"], null], signs);
    const keyword = { keywords: [`bedroom~${signs}`] };
    assert.deepEqual(compiled("say 1", keyword).codes, ["TST003 a.jpg"], signs);
    const images = said('say findImages(where: "bedroom").length', keyword);
    assert.deepEqual(images, ["0"], signs);
  }
  const { codes } = compiled("say 1", { header: "bedroom~q4r8: 4, level: high" });
  assert.deepEqual(codes, ["TSH010 room.tease", "TSV083 room.tease"]);
});

test("a tag query understands an ordinary text with an ID, with a warning where its value is known", () => {
  const project = { keywords: ["bedroom~q4r8s"] };
  const pick = "say findImages(all: wanted).length";
  for (const [main, warned] of [
    [`let wanted = ["bedroom~q4r8s"]\n${pick}`, true],
    ['say findImages(all: ["bed" + "room~q4r8s"]).length', true],
    ['function f(tag) { return findImages(all: [tag]).length }\nsay f("bedroom~q4r8s")', false],
    [`let wanted = ["bedroom"]\n${pick}`, false],
    ['say findImages(all: ["bedroom~q4r8s"]).length', false],
  ] as const) {
    assert.deepEqual(compiled(main, project).codes, warned ? ["TST010 main.tease"] : [], main);
    assert.deepEqual(said(main, project), ["1"], main);
  }
  const wrong = 'function f(tag) { return findImages(all: [tag]).length }\nsay f("bedroom~q4r8")';
  assert.deepEqual(said(wrong, project), ["TSR081"]);
});

test("a photo taken in play keeps the name and the number of a tag, and not its ID", () => {
  const source =
    'let level = 2\nlet photo = takePhoto(tags: ["punishment~a7k2p: ${level}", "a~q4r8s"])';
  const { session } = firstStop(compiled(source).plan!);
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "capture");
  assert.deepEqual(action.tags, [
    { name: "a", value: null },
    { name: "punishment", value: 2 },
  ]);
});
