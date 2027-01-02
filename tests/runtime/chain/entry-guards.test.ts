import assert from "node:assert/strict";
import { startedPlace } from "../../../src/plan/instruction-places.js";
import { testPlace } from "../../helpers/resume-place.js";
import { inspect } from "node:util";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  frameRegion,
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
  type Region,
} from "../../../src/runtime/chain/build.js";
import type { ChainFrame } from "../../../src/runtime/chain/chain.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { createSourcePosition, createSourceSpan } from "../../../src/source.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import {
  type ExpectedTrace,
  expectedTest,
  fixturePlay,
  play as expectedPlay,
} from "../../helpers/expected-play/expected-play.js";
import { apply, type PlayOperation } from "../../helpers/expected-play/trace.js";
import { PlayHost } from "../../helpers/generated-play/fixtures.js";
import {
  type PlainData,
  projectEvents,
  projectRecord,
} from "../../helpers/generated-play/record.js";
import {
  loadPlanned,
  type PlannedBuild,
  waitingFixture,
  waitingSide,
} from "../../helpers/generated-waiting/waiting-side.js";
import { compareStructures, renderPath } from "../../helpers/runtime-state-comparison.js";
import { FIXTURE_PLAYS } from "./fixture-plays.js";
import type { GeneratedTable } from "../../../src/plan/generated-table.js";

// The three conditions of `src/runtime/entries/README.md`: every entry of the library must be classified, and each
// guarded one must refuse the wrong inputs `wrongInputs` makes of its first call in a region in each listed play (of
// each `declareSpeaker` call), there and once no region runs, or injected where no play gives it a place of another
// region (`UNPLAYED` names those no play calls), with the runtime's own defect, leaving the play as its plain twin's.

const test = expectedTest(import.meta.url);

/**
 * What of an entry's arguments the conditions hold: a table place at `at`; `P` and its constant's `resume`, its await
 * or its re-entry; `P` and each property's place; a resume place with its row; a frame.
 */
type Guard =
  | { readonly kind: "place"; readonly at: 0 | 1 }
  | { readonly kind: "await" }
  | { readonly kind: "reentry" }
  | { readonly kind: "speaker" }
  | { readonly kind: "frame" }
  | { readonly kind: "resume"; readonly row: "await" | "boundary" | null }
  | { readonly kind: "save" }
  | { readonly kind: "fault" }
  | { readonly kind: "none"; readonly reason: string };

const PLACE: Guard = { kind: "place", at: 1 };

/** The function entries a session's library always has. */
type EntryName = Extract<
  {
    [Key in keyof GeneratedLibrary]: GeneratedLibrary[Key] extends Callable ? Key : never;
  }[keyof GeneratedLibrary],
  string
>;

/** `guard` for each of `names`. */
function each<const Name extends EntryName>(
  guard: Guard,
  names: readonly Name[],
): Readonly<Record<Name, Guard>> {
  // EVIDENCE: fixture: `Object.fromEntries` gives each of `names`, and types them as any string.
  return Object.fromEntries(names.map((name) => [name, guard])) as Record<Name, Guard>;
}

/** Each entry's guard: an entry without one fails the type check. */
const GUARDS: Readonly<Record<EntryName, Guard>> & Readonly<Record<string, Guard>> = {
  ...each(PLACE, [
    "acceptDefault",
    "angle",
    "appendField",
    "appendGlobal",
    "appendIndex",
    "appendProperty",
    "appendSlot",
    "assignGlobal",
    "beginCallFile",
    "beginGlobal",
    "binary",
    "builtin",
    "calendarDuration",
    "callFile",
    "contextualSpeaker",
    "copyPlayerProfile",
    "declare",
    "declareGlobal",
    "declareParameter",
    "dict",
    "dictKey",
    "duration",
    "end",
    "exit",
    "fallbackCheck",
    "fixed",
    "forSource",
    "global",
    "gotoFile",
    "gotoLabel",
    "hideCamera",
    "hideImage",
    "host",
    "index",
    "list",
    "method",
    "notBoolean",
    "object",
    "partChecks",
    "playerProfileField",
    "prepareAgain",
    "prepareField",
    "prepareFrom",
    "prepareGlobal",
    "prepareIndex",
    "prepareInteractionSpeaker",
    "prepareProperty",
    "prepareReceiver",
    "prepareSayContextualSpeaker",
    "prepareSaySpeaker",
    "prepareSayText",
    "prepareSlot",
    "prepareValue",
    "property",
    "range",
    "rangeStart",
    "receiver",
    "referenceValue",
    "regex",
    "repeatCount",
    "set",
    "setDefaultSpeaker",
    "showCamera",
    "showImage",
    "showPermanentButton",
    "startTimer",
    "stopAudio",
    "storageDefault",
    "storageLoad",
    "storageLoadedDefault",
    "storeIndex",
    "storeProperty",
    "tagQuery",
    "textPart",
    "timerDisplay",
    "timerLabel",
    "typeCheck",
    "typeTest",
    "unary",
    "unit",
    "unset",
    "unsetStore",
    "validateReceiver",
    "validateTarget",
  ]),
  // The entries whose constant names their own await (`ownAwait`).
  ...each({ kind: "await" }, [
    "capture",
    "interaction",
    "playMedia",
    "say",
    "storageWrite",
    "timer",
    "wait",
  ]),
  // The entries whose constant names their own re-entry.
  fileStore: { kind: "reentry" },
  lock: { kind: "reentry" },
  declareSpeaker: { kind: "speaker" },
  call: { kind: "place", at: 0 },
  await: { kind: "resume", row: "await" },
  due: { kind: "resume", row: "boundary" },
  take: { kind: "resume", row: null },
  releaseHandoff: { kind: "resume", row: null },
  save: { kind: "save" },
  fault: { kind: "fault" },
  load: { kind: "frame" },
  release: {
    kind: "none",
    reason:
      "it names a prepared reference, which it refuses unless the session holds it, and no place",
  },
  copy: { kind: "none", reason: "it copies the value it is given and reads no state" },
  fixedValues: { kind: "none", reason: "it gives functions their library, before any region runs" },
  scope: { kind: "none", reason: "it makes a new empty record and reads no state" },
  debugMode: { kind: "none", reason: "it reads the session's flag and nothing else" },
};

/**
 * The entries no play calls in a region, which only injected calls with an empty constant drive (their `P`); `lock`'s
 * re-entry is not driven.
 */
const UNPLAYED = [
  "angle",
  "appendIndex",
  "appendSlot",
  "calendarDuration",
  "debugMode",
  "fallbackCheck",
  "fixed",
  "fixedValues",
  "lock",
  "notBoolean",
  "partChecks",
  "prepareAgain",
  "prepareFrom",
  "prepareValue",
  "regex",
  "scope",
  "set",
  "storageLoadedDefault",
  "typeTest",
  "unit",
  "unset",
  "unsetStore",
];

/**
 * The guarded entries given no witness (`Wrong.foreign`), with the reason: none today. Any other guarded entry is
 * driven or fails the test.
 */
const UNDRIVEN: Readonly<Record<string, string>> = {};

/** A wrong input's refusal, by condition (`src/runtime/entries/README.md`). */
const REFUSED = {
  region: /which is not of the running frame's region/,
  // Or an entry's own check of its place's instruction, which comes first.
  table: /which its table does not have|which is no instruction's|^(The p|P)lace \d+ is no /,
  ownAwait: /not its own await/,
  ownReentry: /not its own re-entry/,
  row: /which no resume row holds|is no await of the plan|is no boundary of the plan/,
  frame: /a frame other than the running one/,
};

/** Any function, the pattern that picks the library's entries from its members. */
// oxlint-disable-next-line anti-slop/no-unknown-returns -- EVIDENCE: test-only: a type pattern, no function's result.
type Callable = (...args: never[]) => unknown;
/** What any entry gives, as the matrix passes it on unread. */
type EntryResult = ReturnType<Extract<GeneratedLibrary[keyof GeneratedLibrary], Callable>>;
/** An entry of the library as the matrix calls it, with any arguments. */
type AnyEntry = (...args: readonly unknown[]) => EntryResult;

/** The function entries of `rt` by name. */
function entriesOf(rt: GeneratedLibrary): ReadonlyMap<string, AnyEntry> {
  const entries = new Map<string, AnyEntry>();
  for (const [key, value] of Object.entries(rt)) {
    if (typeof value !== "function") continue;
    // EVIDENCE: test-only: an entry, given a call's arguments generated code made or wrong ones it must refuse.
    entries.set(key, value as AnyEntry);
  }
  return entries;
}

/** One wrong call: the entry, the condition, its arguments, the refusal it must meet, and whether a region runs. */
interface Wrong {
  readonly key: string;
  readonly name: string;
  readonly args: readonly unknown[];
  readonly refused: RegExp;
  /** A place or resume place of another region, or `load`'s frame not the running one: each driven entry's witness. */
  readonly foreign?: true;
  /** Made with arguments no call of a play passed it: another region's call's or an empty constant. */
  readonly injected?: true;
  readonly outside?: true;
}

/**
 * Sources the generator writes the module of, by name: a say that may change state (not selective), the only one that
 * keeps the globals before it stages, in two regions and with a list global, which no waiting fixture has.
 */
const SOURCES: Readonly<Record<string, string>> = {
  // A speaker declared after another, whose list a refused declaration must not replace, and a function's region.
  "generated:speakers": [
    "speaker vera {",
    '  names: ["Vera"]',
    "}",
    "function pause {",
    "  wait 1 ms",
    "}",
    "speaker anna {",
    '  names: ["Anna"]',
    "}",
    "pause()",
    "say vera.names.first, instant",
    "exit",
  ].join("\n"),
  "generated:staged-say": [
    "global xs = [1, 2, 3, 4]",
    "xs += []",
    "function show {",
    "  say xs.removeLast()",
    "}",
    "show()",
    "say xs.removeLast()",
    "wait 10 ms",
    "show()",
    "exit",
  ].join("\n"),
};

/**
 * The plays the matrix records calls from: the fixtures' default plays (the waiting fixtures, the block fixtures whose
 * boundary calls `due`, a button fixture) and the generated sources.
 */
const PLAYS: readonly (readonly [string, number, FreshRuntimeOptions])[] = [
  ...FIXTURE_PLAYS,
  ...Object.keys(SOURCES).map((name) => [name, 5, { seed: 7 }] as const),
];

/** The warnings a source's compile gives, by code in compiler order: a speaker's field read is opaque (record F19a). */
const SOURCE_WARNINGS: Readonly<Record<string, readonly string[]>> = {
  "generated:speakers": ["TSV043", "TSV043"],
};

function sourceModule(name: string): {
  readonly plan: InstructionPlan;
  readonly table: GeneratedTable;
  readonly program: string;
} {
  const plan = compileValidPlan(SOURCES[name]!, {}, SOURCE_WARNINGS[name]);
  const { module, table } = generateJavaScript(plan);
  return { plan, table, program: module };
}

/** A play's plan, table and program: a waiting fixture's, or the module the generator writes of a source. */
async function fixtureOf(
  name: string,
): Promise<{
  readonly plan: InstructionPlan;
  readonly table: GeneratedTable;
  readonly program: ProgramFunction<GeneratedLibrary>;
}> {
  const source = SOURCES[name];
  if (source === undefined) return waitingFixture(name);
  const { plan, table, program: module } = sourceModule(name);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: the module's one export is `program(rt)` (`PROGRAM_HEAD`), which gives the program's parts.
  const program = imported.default as ProgramFunction<GeneratedLibrary>;
  return { plan, table, program };
}

const SPAN = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
/** A number past every place and instruction of each fixture. */
const PAST = 2 ** 32 + 1;

/** A new fault, as a region's catch is given one, at the table place `place`. */
const faultAt = (place: number) => new RuntimeFault("TSR050", "wrong kind", SPAN).at(place);

/**
 * The table places like `like` whose region `where` takes: of an instruction of its kind and the instruction's own
 * span as `like` is or not; any place `where` takes for `like` `null`.
 */
function placesLike(
  build: GeneratedBuild<GeneratedLibrary>,
  like: number | null,
  where: (region: number) => boolean,
): number[] {
  const { places, facts } = build;
  /** A place's instruction kind; a transfer's with its mode and whether its destination is computed. */
  const kind = (place: number) => {
    const site = facts.sites[places[place]!.instruction]!;
    return site.kind === "transfer"
      ? `transfer ${site.mode} ${site.destination.kind === "computed" ? "computed" : "named"}`
      : site.kind;
  };
  const own = (place: number) =>
    inspect(places[place]!.span) === inspect(build.instructionSpans[place]);
  return [...build.placeRegions.keys()].filter(
    (place) =>
      where(build.placeRegions[place]!) &&
      (like === null || (kind(place) === kind(like) && own(place) === own(like))),
  );
}

/** The table places of a region other than `region` like `like` (`placesLike`). */
const foreignPlaces = (
  build: GeneratedBuild<GeneratedLibrary>,
  region: number,
  like: number | null,
) => placesLike(build, like, (other) => other !== region);

/** The resume places of a region other than `region` with a row of `role`, or any row. */
function foreignResumes(
  build: GeneratedBuild<GeneratedLibrary>,
  region: number,
  role: "await" | "boundary" | null,
): number[] {
  return [...build.rows.places]
    .filter(
      ([place, rows]) =>
        build.facts.regions[Math.floor(place / 2)] !== region &&
        (role === null || rows.some((row) => row.role === role)),
    )
    .map(([place]) => place);
}

/**
 * The wrong inputs of the conditions for a call of `key` in the region of `frame` with `args`, `null` for a call it does
 * not name a place at (a fault without one). The input of another region is left out where the build has none.
 */
function wrongInputs(
  key: string,
  build: GeneratedBuild<GeneratedLibrary>,
  frame: ChainFrame,
  args: readonly unknown[],
): Wrong[] | null {
  const guard = GUARDS[key]!;
  const region = frameRegion(frame);
  const at = (index: number, value: unknown) => args.map((arg, i) => (i === index ? value : arg));
  const wrong: Wrong[] = [];
  const add = (name: string, given: readonly unknown[], refused: RegExp) =>
    wrong.push({
      key,
      name,
      args: given,
      refused,
      ...(refused === REFUSED.region || (guard.kind === "frame" && refused === REFUSED.frame)
        ? { foreign: true }
        : {}),
    });
  switch (guard.kind) {
    case "none":
      return [];
    case "frame":
      add("another frame", at(0, { ...frame }), REFUSED.frame);
      return wrong;
    case "place":
    case "await":
    case "reentry":
    case "speaker": {
      const index = guard.kind === "place" ? guard.at : 1;
      const place = args[index];
      if (typeof place !== "number") return null;
      const constant: Readonly<Record<string, unknown>> =
        typeof args[0] === "object" && args[0] !== null ? { ...args[0] } : {};
      // The awaits or re-entries a `K.resume` must be one of, and its refusal.
      const [tie, ownTie, what] =
        guard.kind === "reentry"
          ? [build.reentries, REFUSED.ownReentry, "re-entry"]
          : [build.awaits, REFUSED.ownAwait, "await"];
      const resume =
        guard.kind === "await" || guard.kind === "reentry" ? constant.resume : undefined;
      /** Whether a say at `other` stages as the constant says. */
      const stages = (other: number) =>
        typeof constant.selective !== "boolean" || build.saySelective[other] === constant.selective;
      const awaits = (other: number) => tie.has(startedPlace(build.places[other]!.instruction));
      // A place a waiting entry names has its own await.
      const foreign = foreignPlaces(build, region, place).find(
        (other) => (resume === undefined || awaits(other)) && stages(other),
      );
      if (foreign !== undefined) {
        // A constant names the foreign place's own await or re-entry, so that only the region refuses it.
        const given = at(index, foreign);
        if (resume !== undefined)
          given[0] = { ...constant, resume: 2 * build.places[foreign]!.instruction + 1 };
        add("a place of another region", given, REFUSED.region);
      }
      add(
        "a place its table does not have",
        at(index, build.places.length),
        guard.kind === "await" ? /not its own await|which its table does not have/ : REFUSED.table,
      );
      // An instant say names no await.
      if (resume !== undefined) {
        const instruction = build.places[place]!.instruction;
        const other = [...tie.keys()].find((resume) => resume !== 2 * instruction + 1);
        add(
          "its own place, the resume its instruction's place",
          [{ ...constant, resume: 2 * instruction }, ...args.slice(1)],
          ownTie,
        );
        if (other !== undefined)
          add(
            `its own place, the resume another ${what}`,
            [{ ...constant, resume: other }, ...args.slice(1)],
            ownTie,
          );
        add(
          "its own place, no resume",
          [{ ...constant, resume: undefined }, ...args.slice(1)],
          ownTie,
        );
        // A place of its region whose instruction has none, with that instruction's `2i + 1`: only the plan's awaits
        // or re-entries refuse it.
        const awaitless = placesLike(build, place, (other) => other === region).find(
          (other) => !awaits(other) && stages(other),
        );
        if (awaitless !== undefined) {
          const given = at(1, awaitless);
          given[0] = { ...constant, resume: 2 * build.places[awaitless]!.instruction + 1 };
          add(`a place of its region with no ${what}, its 2i + 1`, given, ownTie);
        }
      }
      // A speaker's first property at a place of another region, or one its table does not have.
      const properties = constant.properties;
      if (guard.kind === "speaker" && Array.isArray(properties) && properties.length > 0) {
        const property = (place: number) => [
          {
            ...constant,
            properties: properties.map((each, i) => (i === 0 ? { ...each, place } : each)),
          },
          ...args.slice(1),
        ];
        const away = foreignPlaces(build, region, null)[0];
        if (away !== undefined)
          add("a property's place of another region", property(away), REFUSED.region);
        add(
          "a property's place its table does not have",
          property(build.places.length),
          REFUSED.table,
        );
      }
      return wrong;
    }
    case "resume": {
      const foreign = foreignResumes(build, region, guard.row)[0];
      if (foreign !== undefined)
        add("a resume place of another region", at(0, foreign), REFUSED.region);
      add(
        "a number past every instruction",
        at(0, PAST),
        guard.row === null ? REFUSED.table : REFUSED.row,
      );
      if (guard.row !== null) {
        const role = guard.row;
        const rowless = [...build.facts.regions.keys()]
          .filter((instruction) => build.facts.regions[instruction] === region)
          .flatMap((instruction) => [2 * instruction, 2 * instruction + 1])
          .find(
            (place) =>
              build.rows.places.get(testPlace(place))?.some((row) => row.role === role) !== true,
          );
        if (rowless !== undefined)
          add(`a place of its region with no ${role} row`, at(0, rowless), REFUSED.row);
      }
      return wrong;
    }
    case "save": {
      add("another frame", at(0, { ...frame }), REFUSED.frame);
      const foreign = foreignResumes(build, region, null)[0];
      if (foreign !== undefined)
        add("a resume place of another region", at(1, foreign), REFUSED.region);
      const rowless = [...build.facts.regions.keys()]
        .filter((instruction) => build.facts.regions[instruction] === region)
        .map((instruction) => 2 * instruction + 1)
        .find((place) => !build.rows.places.has(testPlace(place)));
      if (rowless !== undefined)
        add("a place of its region no row holds", at(1, rowless), REFUSED.row);
      add("a number past every instruction", at(1, PAST), REFUSED.row);
      return wrong;
    }
    case "fault": {
      const error = args[0];
      if (!(error instanceof RuntimeFault) || error.place === null) return null;
      add("another frame", [faultAt(error.place), { ...frame }, args[2]], REFUSED.frame);
      const foreign = foreignPlaces(build, region, null)[0];
      if (foreign !== undefined)
        add("a place of another region", at(0, faultAt(foreign)), REFUSED.region);
      add("a place its table does not have", at(0, faultAt(build.places.length)), REFUSED.table);
      return wrong;
    }
  }
}

/** The wrong call of `key` with a call's own `args` made once no region runs: a fault is made anew. */
function outside(key: string, args: readonly unknown[]): Wrong {
  const guard = GUARDS[key]!;
  const error = args[0];
  const given =
    error instanceof RuntimeFault && error.place !== null && guard.kind === "fault"
      ? [faultAt(error.place), ...args.slice(1)]
      : args;
  const frame = guard.kind === "save" || guard.kind === "fault" || guard.kind === "frame";
  return {
    key,
    name: "no region running",
    args: given,
    refused: frame ? REFUSED.frame : REFUSED.region,
    outside: true,
  };
}

/**
 * What a refused call is compared on at once, with every global's and speaker property's value itself: the running
 * frame's slots and position and the pending references' count. Lower frames, activation bindings, references' contents,
 * the call request, the fault records, staged output and the handoff only as a save or the play's records show them.
 */
const written = (frame: ChainFrame, rt: GeneratedLibrary) =>
  inspect({ slots: frame.slots, place: frame.place, pending: rt.pending }, { depth: Infinity });

/** Asserts that `call` throws the runtime's own defect `refused`: a bare `Error`. */
function refuses(call: () => void, refused: RegExp, what: string): void {
  assert.throws(
    call,
    (error: unknown) =>
      error instanceof Error && error.constructor === Error && refused.test(error.message),
    what,
  );
}

/**
 * A play's record after each operation (its projection, as the comparison compared it, and the call stack) and its
 * save, the entries called in a region, and the wrong calls made.
 */
interface Played {
  readonly records: readonly PlainData[];
  readonly saves: readonly string[];
  /** Each entry called in a region: its first such call's arguments and region. */
  readonly called: ReadonlyMap<
    string,
    { readonly args: readonly unknown[]; readonly region: number }
  >;
  readonly made: readonly Wrong[];
  /** How many regions its build has. */
  readonly regions: number;
}

/** Which wrong calls to make at a call of `key` in the region of `frame`, given `args`. */
type Inject = (
  key: string,
  build: GeneratedBuild<GeneratedLibrary>,
  frame: ChainFrame,
  args: readonly unknown[],
) => readonly Wrong[];

/**
 * Plays `operations` on fixture `name` in a build of its own, making first at each entry call in a region the wrong
 * calls `inject` gives: those of a running region there, the others once the operation that made the call ended.
 */
async function play(
  [name, , fresh]: readonly [string, number, FreshRuntimeOptions],
  operations: readonly PlayOperation[],
  inject: Inject = () => [],
): Promise<Played> {
  const fixture = await fixtureOf(name);
  let running: ChainFrame | undefined;
  let build: PlannedBuild | undefined;
  let entries: ReadonlyMap<string, AnyEntry> = new Map();
  const called = new Map<string, { readonly args: readonly unknown[]; readonly region: number }>();
  const made: Wrong[] = [];
  const later: Wrong[] = [];
  const entry = (key: string) => entries.get(key)!;
  const names = [
    ...new Set(
      fixture.plan.instructions.flatMap((instruction) =>
        instruction?.kind === "declareGlobal" ? [instruction.name] : [],
      ),
    ),
  ];
  const speakers = fixture.plan.instructions.flatMap((instruction) =>
    instruction?.kind === "declareSpeaker"
      ? [[instruction.name, instruction.properties.map(({ name }) => name)] as const]
      : [],
  );
  /**
   * Each global's value itself and each speaker property's, read by `global` and `property` at a place of `frame`'s
   * region; `undefined` for one not set.
   */
  const globals = (frame: ChainFrame): EntryResult[] => {
    const own = [...build!.placeRegions.keys()].find(
      (place) => build!.placeRegions[place] === frameRegion(frame),
    );
    if (own === undefined) return [];
    /** `read()`, or `undefined` for what is not set. */
    const set = (read: () => EntryResult) => {
      try {
        return read();
      } catch {
        return undefined;
      }
    };
    const speaker = (name: string, property: string) => () =>
      entry("property")(
        { name: property, object: { place: own, label: name, name, literal: false } },
        own,
        entry("global")({ name }, own),
      );
    return [
      ...names.map((name) => set(() => entry("global")({ name }, own))),
      ...speakers.flatMap(([name, properties]) =>
        properties.map((property) => set(speaker(name, property))),
      ),
    ];
  };
  const program: ProgramFunction<GeneratedLibrary> = (rt) => {
    entries = entriesOf(rt);
    const proxy = new Proxy(rt, {
      get(target, key, receiver) {
        const value = typeof key === "string" ? entries.get(key) : undefined;
        if (typeof key !== "string" || value === undefined)
          // oxlint-disable-next-line anti-slop/no-reflect-get -- EVIDENCE: test-only: a read of no entry passes through.
          return Reflect.get(target, key, receiver);
        return (...args: readonly unknown[]): EntryResult => {
          const frame = running;
          if (frame !== undefined) {
            if (!called.has(key)) called.set(key, { args, region: frameRegion(frame) });
            for (const wrong of inject(key, build!, frame, args)) {
              if (wrong.outside) {
                later.push(wrong);
                continue;
              }
              const what = `${name} ${wrong.key}: ${wrong.name}`;
              const before = written(frame, rt);
              const live = globals(frame);
              refuses(() => entry(wrong.key)(...wrong.args), wrong.refused, what);
              assert.equal(written(frame, rt), before, `${what}: it wrote`);
              const now = globals(frame);
              assert.ok(
                live.every((value, index) => value === now[index]),
                `${what}: a global's value was replaced`,
              );
              made.push(wrong);
            }
          }
          return value(...args);
        };
      },
    });
    const parts = fixture.program(proxy);
    const held =
      (region: Region): Region =>
      (frame) => {
        running = frame;
        try {
          return region(frame);
        } finally {
          running = undefined;
        }
      };
    const each = (regions: Readonly<Record<number, Region>>) =>
      Object.fromEntries(Object.entries(regions).map(([id, region]) => [id, held(region)]));
    return {
      files: parts.files.map(held),
      functions: each(parts.functions),
      ...(parts.blocks === undefined ? {} : { blocks: each(parts.blocks) }),
    };
  };
  build = loadPlanned(fixture.plan, fixture.table, program, { unadmitted: "stop" });
  const session = createFreshGeneratedSession(build, fresh);
  const side = waitingSide(session, build);
  const host = new PlayHost();
  const records: PlainData[] = [];
  const saves: string[] = [];
  for (const operation of operations) {
    const result = apply(side, operation, host);
    for (const wrong of later.splice(0)) {
      const what = `${name} ${wrong.key}: ${wrong.name}`;
      const save = session.exportSave();
      refuses(() => entry(wrong.key)(...wrong.args), wrong.refused, what);
      assert.equal(session.exportSave(), save, `${what}: it wrote`);
      made.push(wrong);
    }
    const { events, outcome, interrupt, state } = projectRecord({
      events: result.events,
      outcome: result.outcome,
      ...side.state(),
    });
    const calls = projectEvents(side.calls?.() ?? []);
    records.push({ events, outcome, interrupt, calls, state });
    saves.push(session.exportSave());
  }
  return { records, saves, called, made, regions: new Set(build.placeRegions).size };
}

/** The frozen play of `fixture`: its shared row's, or a generated source's own row in this file. */
async function frozen(fixture: (typeof PLAYS)[number]): Promise<ExpectedTrace> {
  const [name, answers, fresh] = fixture;
  const source = SOURCES[name];
  if (source === undefined) return fixturePlay(fixture);
  const { plan, table, program } = sourceModule(name);
  return expectedPlay({
    plan,
    source,
    program: { module: program, table },
    fresh,
    record: { answers },
  });
}

/** That `actual` is `expected` with its fields in the same order, as the comparison counted it (`compareStructures`). */
function same(actual: unknown, expected: unknown, what: string): void {
  const compared = compareStructures(actual, expected);
  assert.ok(compared.equal, `${what} at ${renderPath(compared.mismatches[0]?.path ?? [])}`);
}

test("the library's entries are all classified, and each guarded entry refuses the wrong inputs made of the plays' calls or injected, what the matrix compares unchanged", async () => {
  const keys: string[] = [];
  const first = await waitingFixture("call");
  createFreshGeneratedSession(
    loadBuild(first.table, (rt) => {
      keys.push(...entriesOf(rt).keys());
      return first.program(rt);
    }),
    { seed: 7 },
  );
  assert.deepEqual(
    keys.filter((key) => !Object.hasOwn(GUARDS, key)),
    [],
    "entries not classified",
  );
  assert.deepEqual(
    Object.keys(GUARDS).filter((key) => !keys.includes(key)),
    [],
    "classified, no entry",
  );
  // Each listed play as it is, its frozen row's operations, the same records as the row gives, and the entries it
  // calls in a region.
  const plain = new Map<(typeof PLAYS)[number], Played>();
  const operations = new Map<(typeof PLAYS)[number], readonly PlayOperation[]>();
  for (const fixture of PLAYS) {
    const row = await frozen(fixture);
    operations.set(
      fixture,
      row.operations.map((each) => each.operation),
    );
    const played = await play(fixture, operations.get(fixture)!);
    same(
      played.records,
      row.operations.map(({ events, outcome, interrupt, calls, state }) => ({
        events,
        outcome,
        interrupt,
        calls,
        state,
      })),
      `${fixture[0]}: its plain play is not its row's`,
    );
    plain.set(fixture, played);
  }
  assert.deepEqual(
    keys.filter((key) => ![...plain.values()].some(({ called }) => called.has(key))).sort(),
    UNPLAYED,
    "the entries no play calls",
  );
  const driven = new Map<string, Wrong[]>();
  /** Plays `fixture` with `inject`, which must leave its records and saves as its plain twin's. */
  const injected = async (fixture: (typeof PLAYS)[number], inject: Inject) => {
    const played = await play(fixture, operations.get(fixture)!, inject);
    const twin = plain.get(fixture)!;
    same(played.records, twin.records, `${fixture[0]}: the play changed`);
    assert.deepEqual(played.saves, twin.saves, `${fixture[0]}: a save changed`);
    for (const wrong of played.made)
      driven.set(wrong.key, [...(driven.get(wrong.key) ?? []), wrong]);
  };
  const foreign = (key: string) => driven.get(key)?.some((wrong) => wrong.foreign) === true;
  // In each play, each entry at its first call in a region that names a place.
  const byRegions = [...PLAYS].sort((a, b) => plain.get(b)!.regions - plain.get(a)!.regions);
  const guarded = keys.filter((key) => GUARDS[key]!.kind !== "none");
  for (const fixture of PLAYS) {
    const done = new Set<string>();
    await injected(fixture, (called, build, frame, args) => {
      // A speaker's declaration at each call: an earlier speaker's values are live across a later one.
      if (done.has(called) && GUARDS[called]!.kind !== "speaker") return [];
      const wrong = wrongInputs(called, build, frame, args);
      if (wrong === null || wrong.length === 0) return [];
      done.add(called);
      return [...wrong, outside(called, args)];
    });
  }
  // An entry whose calls' builds have no place like theirs in another region: its first call's arguments, the frame
  // the running one, at a call in another region of that build.
  for (const key of guarded.filter((each) => !foreign(each) && !Object.hasOwn(UNDRIVEN, each)))
    for (const fixture of byRegions) {
      const first = plain.get(fixture)!.called.get(key);
      if (first === undefined) continue;
      const guard = GUARDS[key]!;
      let done = false;
      await injected(fixture, (_called, _build, frame) => {
        if (done || frameRegion(frame) === first.region) return [];
        const args = [...first.args];
        if (guard.kind === "save") args[0] = frame;
        if (guard.kind === "fault") {
          const error = args[0];
          if (!(error instanceof RuntimeFault) || error.place === null) return [];
          args.splice(0, 2, faultAt(error.place), frame);
        }
        done = true;
        return [
          {
            key,
            name: "its call's arguments in another region",
            args,
            refused: REFUSED.region,
            foreign: true,
            injected: true,
          },
        ];
      });
      if (foreign(key)) break;
    }
  // An entry no fixture calls in a build of more than one region: a place of another region at a call in a region, and
  // a place of any once no region runs, with an empty constant, as an entry that checks its place first reads them.
  for (const key of guarded.filter((each) => !foreign(each) && !Object.hasOwn(UNDRIVEN, each))) {
    const guard = GUARDS[key]!;
    if (guard.kind !== "place" && guard.kind !== "reentry" && guard.kind !== "speaker") continue;
    for (const fixture of byRegions) {
      if (plain.get(fixture)!.regions < 2) break;
      const at = guard.kind === "place" ? guard.at : 1;
      let done = false;
      await injected(fixture, (_called, build, frame) => {
        if (done) return [];
        const place = foreignPlaces(build, frameRegion(frame), null)[0];
        if (place === undefined) return [];
        done = true;
        const args = at === 0 ? [place, []] : [{}, place];
        return [
          {
            key,
            name: "a place of another region, an empty constant",
            args,
            refused: REFUSED.region,
            foreign: true,
            injected: true,
          },
          {
            key,
            name: "no region running, an empty constant",
            args,
            refused: REFUSED.region,
            outside: true,
            injected: true,
          },
        ];
      });
      break;
    }
  }
  assert.deepEqual(
    guarded.filter((key) => !foreign(key)),
    Object.keys(UNDRIVEN),
    "the entries given no place of another region are the undriven ones",
  );
  const made = [...driven.values()].flat();
  const injections = made.filter((wrong) => wrong.injected).length;
  console.log(
    `entry guards: ${keys.length} entries classified, ${driven.size} driven; wrong calls refused: ${made.length - injections} made of the plays' calls, ${injections} injected`,
  );
});
