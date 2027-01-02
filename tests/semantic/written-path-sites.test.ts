import assert from "node:assert/strict";
import test from "node:test";

import type {
  AssignmentStatement,
  AssignmentTarget,
  MediaKind,
  Program,
  TagQueryExpression,
  TransferTarget,
} from "../../src/ast.js";
import { compileProject } from "../../src/compiler.js";
import { DICT_METHODS } from "../../src/dict-operations.js";
import { handleMethodNames } from "../../src/handle-members.js";
import {
  COMMANDS,
  CORE_RUNTIME_BUILTINS,
  PLATFORM_STANDARD_LIBRARY_PRELUDE,
} from "../../src/language-facts.js";
import { LIST_METHODS } from "../../src/list-methods.js";
import { writtenPathSites } from "../../src/semantic/path-ids.js";
import type { SourceSpan } from "../../src/source.js";
import {
  BUILT_IN_SPEAKER_PROPERTIES,
  GENDER_TERMS,
  SPEAKER_NAME_LISTS,
} from "../../src/speaker-terms.js";
import { TEMPORAL_METHODS } from "../../src/temporal-builtins.js";
import { TEXT_METHODS } from "../../src/text-operations.js";
import { OPERAND_POSITIONS } from "../../src/type-inference/core/slice-syntax/operand-rules.js";

/*
 * Every place where a script can write a text, or a part that holds one, as the syntax tree and the contracts have it. A
 * `*` marks one that takes a path of the package (V30 §29), with an entry in `writtenPathSites` and sources in `PATHS`, a
 * `#` one that takes a tag (V30 §41), with sources in `TAGS`. A place with a new name fails here until it is listed; a
 * known place that comes to mean something else does not.
 */

type Member<T> = T extends null | undefined
  ? never
  : T extends readonly (infer E)[]
    ? Member<E>
    : T;
type Inside<T> = T extends object ? { [K in keyof T]-?: Member<T[K]> }[keyof T] : never;
/** Every object of the syntax tree that `T` leads to. */
type Reached<T, Seen = never> = [T] extends [never]
  ? Seen
  : Reached<Exclude<Extract<Inside<T>, object>, Seen | T>, Seen | T>;
type SyntaxNode = Extract<Reached<Program>, { readonly kind: string }>;
type OfKind<N, K> = N extends { readonly kind: infer Own } ? (K extends Own ? N : never) : never;
/** The fields of `T` with a text or a node of the tree, those of a part without a `kind` of its own behind its name. */
type Places<T, Before extends string = ""> = {
  [K in Exclude<keyof T, "kind"> & string]-?: PlacesAt<Member<T[K]>, `${Before}${K}`>;
}[Exclude<keyof T, "kind"> & string];
type PlacesAt<T, At extends string> = T extends string | { readonly kind: string }
  ? At
  : T extends SourceSpan
    ? never
    : T extends object
      ? Places<T, `${At}.`>
      : never;
type Syntax = { [K in SyntaxNode["kind"]]: Places<OfKind<SyntaxNode, K>> };

type Words<
  S extends string,
  Found extends string = never,
> = S extends `${infer First} ${infer Rest}`
  ? Words<Rest, Found | Unmarked<First>>
  : Found | Unmarked<S>;
type Unmarked<S extends string> = S extends `${"*" | "#"}${infer Place}` ? Place : S;
type Listed<Table> = {
  [K in keyof Table & string]: Table[K] extends string ? `${K}.${Words<Table[K]>}` : never;
}[keyof Table & string];
type Named = { [K in keyof Syntax]: `${K}.${Syntax[K]}` }[keyof Syntax];
/** What only one of the two has; `never` where they are the same. */
type Difference<A, B> = Exclude<A, B> | Exclude<B, A>;

/** The fields of each kind in `src/ast.ts` that hold a text or a node. */
const SYNTAX = {
  program: "statements enums lastingIds.name lastingIds.id",
  speakerDeclaration: "name properties",
  speakerSetterStatement: "speaker",
  value: "value",
  sayStatement: "speaker presentation skipPolicy value pacing",
  showButtonStatement: "speaker label background timeout",
  waitStatement: "duration unit",
  timerStatement: "label duration unit form display handler",
  showImageStatement: "*image",
  showCameraStatement: "placement",
  showPopupStatement: "arguments",
  exportTextStatement: "arguments",
  showPermanentButtonStatement: "background handler text",
  playMediaStatement: "form repeat media *file startAt endAt volume handlers",
  saveStatement: "value key",
  deleteStatement: "key",
  labelStatement: "name",
  gotoStatement: "*target",
  callFileStatement: "*target",
  letStatement: "name typeAnnotation initializer ofEnum.name ofEnum.method",
  globalStatement: "name typeAnnotation initial assignment ofEnum.name ofEnum.method",
  assignmentStatement: "*value target operator",
  ifStatement: "condition thenBlock elseBlock",
  switchStatement: "subject cases defaultBlock",
  repeatStatement: "count body",
  forStatement: "body variable valueVariable iterable",
  whileStatement: "condition body",
  functionDeclaration: "name body parameters returnTypeAnnotation",
  returnStatement: "value",
  expressionStatement: "expression",
  enumDeclaration: "name entries",
  identifier: "name ofEnum.name ofEnum.method",
  speakerProperty: "name *value",
  objectLiteral: "properties",
  numberLiteral: "raw numericType",
  durationLiteral: "unit amount",
  unitExpression: "unit operand",
  angleExpression: "unit operand",
  stringLiteral: "form parts",
  regexLiteral: "source flags",
  listLiteral: "elements",
  setLiteral: "elements",
  dictLiteral: "entries",
  parenthesizedExpression: "expression",
  propertyAccessExpression: "object property",
  indexExpression: "object index",
  callExpression: "speaker presentation arguments callee argumentStyle",
  unaryExpression: "operator operand",
  binaryExpression: "operator left right",
  rangeExpression: "start end",
  interactionExpression:
    "speaker presentation interactionKind question hint prefill options formArguments.name formArguments.value",
  sayExpression: "speaker presentation skipPolicy value pacing",
  showButtonExpression: "speaker label background timeout",
  showPopupExpression: "arguments",
  timerExpression: "label duration unit form display handler",
  playMediaExpression: "form repeat media *file startAt endAt volume handlers",
  showCameraExpression: "placement",
  showPermanentButtonExpression: "background handler text",
  loadExpression: "key defaultValue",
  importTextExpression: "arguments",
  tagQueryExpression: "catalog select steps *from.pattern",
  typeTestExpression: "value type",
  block: "statements",
  positionalArgument: "*value",
  namedArgument: "name #value",
  times: "count",
  compact: "body",
  cues: "cues",
  labelTarget: "label",
  fileTarget: "label *path",
  scriptTarget: "expression",
  namedType: "name",
  listType: "element",
  setType: "element",
  dictType: "element",
  optionalType: "value",
  unionType: "members",
  switchCase: "body values typeTest",
  functionParameter: "name typeAnnotation defaultValue",
  enumEntry: "name data",
  objectProperty: "name value",
  stringText: "value raw",
  stringInterpolation: "expression",
  dictEntry: "value key",
  interactionChoiceOption: "value expression",
  tag: "#name lastingId",
  tagCompare: "#name lastingId operator bound",
  tagList: "#value option",
  at: "body offset",
  beforeEnd: "body offset",
  finish: "body offset",
  switchTypeTest: "type",
} as const;
// (the type check names a field that is missing here, or that is no longer there)
const syntaxIsWhole: [Difference<Named, Listed<typeof SYNTAX>>] extends [never]
  ? true
  : Difference<Named, Listed<typeof SYNTAX>> = true;

/** What an argument, an option or a part means by the name of its function or command (`OPERAND_POSITIONS`). */
const OPERANDS: Readonly<Record<string, string>> = {
  showImageStatement: "*image",
  exportTextStatement: "text title fileName",
  showPopupStatement: "message buttonText",
  showPopupExpression: "message buttonText",
  importTextExpression: "title prefill",
  showPermanentButtonStatement: "text caption background",
  showPermanentButtonExpression: "text caption background",
  waitStatement: "duration amount",
  timerStatement: "display duration amount label",
  timerExpression: "display duration amount label",
  playMediaStatement: "*file repeat startAt endAt volume at beforeEnd",
  playMediaExpression: "*file repeat startAt endAt volume at beforeEnd",
  deleteStatement: "key",
  saveStatement: "key",
  loadExpression: "key",
  showButtonStatement: "label caption background timeout",
  showButtonExpression: "label caption background timeout",
  sayStatement: "presentation.position presentation.align presentation.font pacing",
  sayExpression: "presentation.position presentation.align presentation.font pacing",
  gotoStatement: "*target",
  callFileStatement: "*target",
  interactionExpression: `
    presentation.position presentation.align presentation.font askText.prefill askNumber.prefill
    askInteger.prefill askChoice.prefill askDate.prefill askTime.prefill askDateTime.prefill
    askText.question askText.hint askNumber.question askNumber.hint askInteger.question
    askInteger.hint askDate.question askDate.hint askTime.question askTime.hint
    askDateTime.question askDateTime.hint askPassword.question askPassword.hint askForm.question
    askForm.hint askForm.outro askForm.submit askForm.cancel askForm.timeout askForm.onTimeout
    askForm.optional askForm.text askForm.description askForm.optionText askForm.booleanValue
    askForm.integerValue askForm.numberValue askForm.textValue askForm.dateValue askForm.timeValue
    askForm.datetimeValue askForm.optionValue askForm.optionBackground askChoice.question
    askChoice.option askChoice.only askChoice.element askChoice.label askChoice.labelledElement
    askChoice.text askChoice.returnedText askChoice.value askChoice.background askChoices.prefill`,
  callExpression: `
    toString.value toNumber.value toNumber.default toInteger.value toInteger.default
    toBoolean.value toBoolean.default toDate.value toDate.default toTime.value toTime.default
    toDateTime.value toDateTime.date toDateTime.time toDateTime.default toAbsoluteDateTime.value
    toAbsoluteDateTime.default fromJson.text toRegex.text toRegex.default toJson.files
    fromJson.files fileFromBase64.text askImage.message askImage.hint askImage.allowCamera
    askImage.allowFile askImage.allowSkip askImage.types askImage.mime #takePhoto.tags
    decryptText.text decryptText.password decryptText.key decryptFile.file decryptFile.password
    decryptFile.key round.value round.decimals floor.value ceil.value sqrt.value pow.base
    pow.exponent ln.value sin.angle cos.angle sign.value exp.value log10.value tan.angle
    asin.value acos.value atan.value atan2.y atan2.x toDeg.angle toRad.angle chance.percent
    randomNormal.mean randomNormal.spread randomBeta.alpha randomBeta.beta randomPert.min
    randomPert.mostLikely randomPert.max abs.value mod.value mod.divisor clamp.value clamp.min
    clamp.max toString.default *script.path toBase64.text randomInteger.range fromBase64.text
    fromBase64.default min.value max.value percentile.percentage randomWeighted.weight
    fileToBase64.file hashText.text hashFile.file escapeMarkup.text encryptText.text
    encryptText.password encryptText.publicKey encryptText.timeLock encryptFile.file
    encryptFile.password encryptFile.publicKey encryptFile.timeLock presentation.position
    presentation.align presentation.font`,
  stringLiteral: "interpolation",
  unitExpression: "amount",
  angleExpression: "amount",
  tagQueryExpression: "bound #list",
};

/** The names of the contracts, by what they are, each with the names that the language has now. */
const CONTRACTS: Readonly<Record<string, readonly [listed: string, now: Iterable<string>]>> = {
  commands: [
    `
      save delete switch label *goto *call end global enum load showButton showPopup *showImage
      hideImage hideCamera exportText importText stopAudio timer showCamera showPermanentButton
      *playAudio *playVideo askText askNumber askInteger askDate askTime askDateTime askPassword
      askForm askChoice askChoices choose`,
    Object.keys(COMMANDS),
  ],
  functions: [
    `
      random chance randomInteger randomWeighted randomNormal randomBeta randomPert toString
      toNumber toInteger toBoolean toDate toTime toDateTime toAbsoluteDateTime toRegex toJson
      fromJson toBase64 fromBase64 round floor ceil abs sign sqrt pow mod clamp exp ln log10 sin
      cos tan asin acos atan atan2 toDeg toRad sum average median percentile stddev min max
      linearRegression predict fileFromBase64 fileToBase64 hashText hashFile encryptText
      encryptFile decryptText decryptFile getDate getTime getDateTime getAbsoluteDateTime *script
      escapeMarkup`,
    [...CORE_RUNTIME_BUILTINS, ...PLATFORM_STANDARD_LIBRARY_PRELUDE],
  ],
  "list and set methods": [
    `
      add addAll remove removeAt removeFirst removeLast clear sort shuffle reverse contains
      indexOf lastIndexOf count get join intersection union difference take takeLast toSet toList`,
    Object.keys(LIST_METHODS),
  ],
  "dict methods": ["contains remove clear get", Object.keys(DICT_METHODS)],
  "text methods": [
    `
      contains startsWith endsWith indexOf lastIndexOf count substring split replace matches find
      capture findAll trim trimStart trimEnd uppercase lowercase uppercaseFirst reverse repeat
      padStart padEnd`,
    Object.keys(TEXT_METHODS),
  ],
  "date and time methods": [
    `
      toISO formatDate formatTime formatDateTime toAbsoluteDateTime toDateTime toSeconds
      toMilliseconds`,
    Object.keys(TEMPORAL_METHODS),
  ],
  "handle methods": ["pause resume stop remove", handleMethodNames()],
  "speaker fields": [
    `
      displayName title shortTitle firstName lastName alias gender color font *avatar presentation
      bubble prose defaultSaySkippable`,
    BUILT_IN_SPEAKER_PROPERTIES,
  ],
  "speaker terms": [
    `
      maleFemale manWoman boyGirl heShe himHer hisHer himselfHerself penisVagina cockPussy
      penisClitoris cockClit glansClitoris ballsLabia scrotumVulva foreskinClitoralHood
      chestBreasts nippleBreast hardWet strokeRub strokingRubbing wankRub wankingRubbing
      strokedRubbed wankedRubbed strokerMasturbator`,
    GENDER_TERMS.keys(),
  ],
  "speaker name lists": ["petNames degradingNames lovingNames", SPEAKER_NAME_LISTS],
};

/** The path of a file of the package with its IDs, and the one that a script writes. */
type Pair = readonly [copied: string, right: string];
const SCRIPT: Pair = ["rooms~h2v7d/hall~9c2ex.tease", "rooms/hall.tease"];
const GLOB: Pair = ["rooms~h2v7d/*.tease", "rooms/*.tease"];
const PICTURE: Pair = ["rooms~h2v7d/hall~m4q8t.jpg", "rooms/hall.jpg"];

/** The word that starts each statement with a target. */
const TRANSFERS: Readonly<
  Record<Extract<SyntaxNode, { readonly target: TransferTarget }>["kind"], string>
> = { gotoStatement: "goto", callFileStatement: "call" };
/** How a target of each kind writes a path, `@`, or `null` where it has none. */
const TARGETS: Readonly<Record<TransferTarget["kind"], string | null>> = {
  labelTarget: null,
  fileTarget: "@",
  scriptTarget: "script(@)",
};
/** How each pick limits its files by a path, or `null` where it cannot. */
const QUERIES: Readonly<
  Record<
    `${TagQueryExpression["catalog"]} ${TagQueryExpression["select"]}`,
    readonly string[] | null
  >
> = {
  "scripts random": Object.values(TRANSFERS).map((word) => `${word} tagged "room", from: @`),
  "scripts list": ["say findScripts(from: @).length"],
  "images random": null,
  "images list": null,
};
const SOUNDS: Readonly<Record<MediaKind, readonly [command: string, pair: Pair]>> = {
  audio: ["playAudio", ["rooms~h2v7d/bell~b8d4f.mp3", "rooms/bell.mp3"]],
  video: ["playVideo", ["rooms~h2v7d/walk~d9h5j.mp4", "rooms/walk.mp4"]],
};
/** How a store puts the written text itself into a speaker's field, or `null` where it does not. */
const STORES: Readonly<
  Record<`${AssignmentTarget["kind"]} ${AssignmentStatement["operator"]}`, string | null>
> = {
  "identifier =": null,
  "identifier +=": null,
  "identifier -=": null,
  "propertyAccessExpression =": "WHO.FIELD = @",
  "propertyAccessExpression +=": null,
  "propertyAccessExpression -=": null,
  "indexExpression =": null,
  "indexExpression +=": null,
  "indexExpression -=": null,
};

const words = (listed: string) => listed.split(/\s+/u).filter((word) => word !== "");
const isMarked = (word: string) => word.startsWith("*");
const nameOf = (word: string) => word.replace(/^[*#]/u, "");
const sideOf = (word: string) =>
  isMarked(word) ? "path" : word.startsWith("#") ? "tag" : "neither";
const pictureFields = ["speaker fields", "speaker terms", "speaker name lists"].flatMap((name) =>
  words(CONTRACTS[name]![0]).filter(isMarked).map(nameOf),
);

type Source = readonly [source: string, pair: Pair];
const scriptsAt = (source: string): readonly Source[] => [
  [source, SCRIPT],
  [source, GLOB],
];
const transfersOf = (word: string): readonly Source[] =>
  Object.values(TARGETS).flatMap((form) => {
    if (form === null) return [];
    const source = `${word} ${form}`;
    return form === "@" ? scriptsAt(source) : [[source, SCRIPT] as const];
  });
const soundsAt = (sourceOf: (command: string) => string): readonly Source[] =>
  Object.values(SOUNDS).map(([command, pair]) => [sourceOf(command), pair]);

/** Each marked place of the syntax, with the entry that reads it and sources for it, `@` for the path. */
const PATHS: Readonly<
  Record<string, readonly [entry: keyof typeof writtenPathSites, sources: readonly Source[]]>
> = {
  "gotoStatement.target": ["target", transfersOf(TRANSFERS.gotoStatement)],
  "callFileStatement.target": ["target", transfersOf(TRANSFERS.callFileStatement)],
  "fileTarget.path": ["target", Object.values(TRANSFERS).flatMap(transfersOf)],
  "tagQueryExpression.from.pattern": [
    "from",
    Object.values(QUERIES)
      .flatMap((sources) => sources ?? [])
      .flatMap(scriptsAt),
  ],
  "positionalArgument.value": ["script", [["let next = [script(@)]", SCRIPT]]],
  "showImageStatement.image": ["showImage", [["showImage @", PICTURE]]],
  "playMediaStatement.file": ["play", soundsAt((command) => `${command} @`)],
  "playMediaExpression.file": [
    "play",
    soundsAt((command) => `let playing = ${command}(file: @, async: true)`),
  ],
  "speakerProperty.value": [
    "speakerBlock",
    pictureFields.map((field) => [`speaker guide { ${field}: @ }`, PICTURE]),
  ],
  "assignmentStatement.value": [
    "speakerStore",
    Object.values(STORES).flatMap((form) =>
      form === null
        ? []
        : pictureFields.flatMap((field) =>
            ["guide", "[guide][0]"].map((who): Source => [
              `speaker guide { mood: 1 }\n${form.replace("WHO", who).replace("FIELD", field)}`,
              PICTURE,
            ]),
          ),
    ),
  ],
};
/** Each other marked name, with the place of the syntax where its path stands. */
const STANDS_AT: Readonly<Record<string, string>> = {
  "commands.goto": "gotoStatement.target",
  "commands.call": "callFileStatement.target",
  "callExpression.script.path": "positionalArgument.value",
  "functions.script": "positionalArgument.value",
  "commands.showImage": "showImageStatement.image",
  "commands.playAudio": "playMediaStatement.file",
  "commands.playVideo": "playMediaStatement.file",
  "speaker fields.avatar": "speakerProperty.value",
};

const TAG_LISTS = ["all", "none", "any"].flatMap((option) => [
  `say findImages(${option}: ["bedroom", @]).length`,
  `say findScripts(${option}: (set[@])).length`,
  `showImage tagged "bedroom", ${option}: [(@)]`,
]);
/** Each marked place of the syntax that takes a tag, with sources for it, `@` for the tag. */
const TAGS: Readonly<Record<string, readonly string[]>> = {
  "tag.name": [
    "say findImages(where: @).length",
    "if false { showImage tagged not (@) }",
    'call tagged "room" or @',
    'goto tagged "room" or @',
  ],
  "tagCompare.name": ["say findScripts(where: @ > 3).length", "say findImages(where: (@) != 1)"],
  "tagList.value": TAG_LISTS,
  "namedArgument.value": ["let photo = takePhoto(tags: [@])", "takePhoto(tags: set[(@)])"],
};
/** Each other name marked so, with the place of the syntax where its tag stands. */
const TAG_STANDS_AT: Readonly<Record<string, string>> = {
  "callExpression.takePhoto.tags": "namedArgument.value",
  "tagQueryExpression.list": "tagList.value",
};

test("every place where a script can write a text takes the path of a file, a tag, or is listed as one that takes neither", () => {
  assert.equal(syntaxIsWhole, true);
  const now = Object.fromEntries([
    ...Object.entries(OPERAND_POSITIONS).map(([row, places]) => [row, Object.keys(places).sort()]),
    ...Object.entries(CONTRACTS).map(([name, [, names]]) => [name, [...names].sort()]),
  ]);
  const listed = [
    ...Object.entries(OPERANDS),
    ...Object.entries(CONTRACTS).map(([name, [names]]) => [name, names] as const),
  ];
  assert.deepEqual(
    Object.fromEntries(listed.map(([row, names]) => [row, words(names).map(nameOf).sort()])),
    now,
  );
  const sides = { path: new Set<string>(), tag: new Set<string>(), neither: new Set<string>() };
  for (const [row, names] of [...Object.entries(SYNTAX), ...listed]) {
    const own = words(names);
    assert.equal(new Set(own.map(nameOf)).size, own.length, `${row} has a name twice`);
    for (const word of own) sides[sideOf(word)].add(`${row}.${nameOf(word)}`);
  }
  // (a place that the syntax and the operands both have is on the same side in both)
  const all = Object.values(sides).flatMap((places) => [...places]);
  assert.deepEqual(
    all.filter((place, index) => all.indexOf(place) !== index),
    [],
  );
  assert.deepEqual(
    [...sides.path].sort(),
    [...Object.keys(PATHS), ...Object.keys(STANDS_AT)].sort(),
  );
  for (const place of Object.values(STANDS_AT)) assert.ok(place in PATHS, place);
  assert.deepEqual(
    [...sides.tag].sort(),
    [...Object.keys(TAGS), ...Object.keys(TAG_STANDS_AT)].sort(),
  );
  for (const place of Object.values(TAG_STANDS_AT)) assert.ok(place in TAGS, place);
  const entries = new Set(Object.values(PATHS).map(([entry]) => entry));
  assert.deepEqual([...entries].sort(), Object.keys(writtenPathSites).sort());
});

test("a lasting ID in a path is an error at every place that takes one, and the path without it is not", () => {
  const room = '---\ntags: "room"\n---\nsay "A room."\nend\n';
  const options = {
    images: [{ path: PICTURE[0], keywords: [] }],
    media: Object.values(SOUNDS).map(([, [stored]]) => stored),
  };
  for (const [place, [, sources]] of Object.entries(PATHS)) {
    assert.ok(sources.length > 0, place);
    for (const [source, paths] of sources) {
      const [copied, right] = paths.map((path) => {
        const main = `${source.replace("@", `"${path}"`)}\nexit\n`;
        const files = [
          { path: "main.tease", source: main },
          { path: SCRIPT[0], source: room },
        ];
        return compileProject(files, options)
          .diagnostics.filter((each) => each.path === "main.tease" && each.severity === "error")
          .map(
            ({ code, span: { start, end } }) => `${code} ${main.slice(start.offset, end.offset)}`,
          );
      });
      assert.deepEqual(copied, [`TSV093 "${paths[0]}"`], `${place}: ${source}`);
      assert.deepEqual(right, [], `${place}: ${source}`);
    }
  }
});

test("signs behind the ~ that are no lasting ID are an error at every place that takes a tag, and an ID is not", () => {
  const room = '---\ntags: "room"\n---\nsay "A room."\nexit\n';
  for (const [place, sources] of Object.entries(TAGS))
    for (const source of sources) {
      const [wrong, right] = ["punishment~a7k2", "punishment~a7k2p"].map((tag) => {
        const main = `${source.replace("@", `"${tag}"`)}\nexit\n`;
        const files = [
          { path: "main.tease", source: main },
          { path: "room.tease", source: room },
        ];
        const { diagnostics, plan } = compileProject(files);
        const errors = diagnostics
          .filter(({ severity }) => severity === "error")
          .map(
            ({ code, span: { start, end } }) => `${code} ${main.slice(start.offset, end.offset)}`,
          );
        return { errors, plan: plan !== null };
      });
      assert.deepEqual(
        wrong,
        { errors: ['TSV083 "punishment~a7k2"'], plan: false },
        `${place}: ${source}`,
      );
      assert.deepEqual(right, { errors: [], plan: true }, `${place}: ${source}`);
    }
});
