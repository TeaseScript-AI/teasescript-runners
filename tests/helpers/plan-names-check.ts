import {
  planNames,
  type PlanNames,
  type Variable,
  type VariableScope,
} from "../../src/plan/names.js";
import { PlanControlFlow } from "../../src/plan/control-flow.js";
import type { Instruction, InstructionPlan } from "../../src/plan/model.js";
import { type Construct, planStructure, regionStructure } from "../../src/plan/structure.js";

/*
 * `planNames` against the plan, by clauses: each from O2 on compares what `PlanNames` says with what the plan says, O1
 * `PlanNames` with itself. Each mismatch starts with its clause, and each clause's sentence stands at the code that
 * checks it: O1 `checkIds`, O2 to O4 `checkOwners`, O5 `checkNamesAgainstPlan`, O7 `checkShares`, O8 `checkScopes`.
 */

/** The mismatches of `names` (`planNames(plan)`, unless a test checks the check with another) against `plan`. */
export function checkNamesAgainstPlan(plan: InstructionPlan, names = planNames(plan)): string[] {
  const flow = new PlanControlFlow(plan);
  const owners = checkOwners(plan, names);
  const mismatches = [
    ...checkIds(plan, names),
    ...owners.mismatches,
    ...checkShares(plan, names, flow),
    ...checkScopes(plan, names, owners),
  ];
  // O5: at each name `readsAt` lists, the name against the plan's name of the target's site (O2 to O4 make the target a
  // site's variable); a global's name against the plan's sites' names, which it is never (V30 §12, §14); a `root`
  // target's file, its site's, against the reading instruction's, since each file's top-level variables are its own
  // (V30 §14, §29).
  for (let index = 0; index < plan.instructions.length; index += 1)
    for (const [name, target] of names.readsAt(index)) {
      if ((target.kind === "global" ? target.name : target.variable.name) !== name)
        mismatches.push(`O5 instruction ${index}: '${name}' is read as another name`);
      if (target.kind === "global" && owners.siteNames.has(name))
        mismatches.push(`O5 instruction ${index}: '${name}' is a variable's name, not a global`);
      if (target.kind === "variable" && target.variable.kind === "root") {
        const owner = plan.files[owners.rootFiles.get(target.variable) ?? -1]?.path;
        const reader = plan.files.find(
          (file) => file.startInstruction <= index && index < file.endInstruction,
        )?.path;
        if (owner !== reader)
          mismatches.push(
            `O5 instruction ${index}: '${name}' is ${owner ?? "no file"}'s top-level variable, read in ${reader ?? "no file"}`,
          );
      }
    }
  return mismatches;
}

/**
 * O1: the variables of `PlanNames` (listed, declared, read, shared, a handle) against their own ids and identifiers:
 * each listed once, an id one variable's, the identifier `v<id>`. Both sides are `PlanNames`': this makes the id, from
 * which the generator emits, stand for the object the clauses below compare.
 */
function checkIds(plan: InstructionPlan, names: PlanNames): string[] {
  const mismatches: string[] = [];
  const listed = new Set<Variable>();
  const byId = new Map<number, Variable>();
  for (const variable of names.variables) {
    if (listed.has(variable))
      mismatches.push(`O1 v${variable.id} '${variable.name}' is listed twice`);
    listed.add(variable);
    const earlier = byId.get(variable.id);
    if (earlier !== undefined && earlier !== variable)
      mismatches.push(
        `O1 v${variable.id} is two variables, '${earlier.name}' and '${variable.name}'`,
      );
    byId.set(variable.id, variable);
    if (variable.js !== `v${variable.id}`)
      mismatches.push(`O1 v${variable.id} is written ${variable.js}`);
  }
  const given = (where: string, variable: Variable): void => {
    if (!listed.has(variable))
      mismatches.push(`O1 ${where}: v${variable.id} '${variable.name}' is not listed`);
  };
  for (let index = 0; index < plan.instructions.length; index += 1) {
    for (const variable of names.declaredAt(index)) given(`instruction ${index}`, variable);
    for (const target of names.readsAt(index).values())
      if (target.kind === "variable") given(`instruction ${index}`, target.variable);
  }
  for (const definition of plan.functions) {
    const handle = names.selfHandle(definition.id);
    if (handle !== null) given(`function ${definition.id}`, handle);
    for (const variable of names.sharedBy(definition.id).values())
      given(`function ${definition.id}`, variable);
  }
  return mismatches;
}

/**
 * O7: each block an instruction creates: the plan's captures of that instruction against `sharedBy`, the same names,
 * each the variable the instruction's read of it targets (which `readsAt` must list).
 */
function checkShares(plan: InstructionPlan, names: PlanNames, flow: PlanControlFlow): string[] {
  const mismatches: string[] = [];
  plan.instructions.forEach((instruction, index) => {
    const captures = capturesOf(instruction);
    const reads = names.readsAt(index);
    for (const block of flow.handlersOf(index)) {
      const shared = names.sharedBy(block);
      if (shared.size !== captures.length || captures.some((name) => !shared.has(name)))
        mismatches.push(
          `O7 instruction ${index}: block ${block} shares [${[...shared.keys()].join(", ")}], the plan [${captures.join(", ")}]`,
        );
      for (const name of captures) {
        const read = reads.get(name);
        const variable = shared.get(name);
        if (read === undefined)
          mismatches.push(`O7 instruction ${index}: shared '${name}' is not read`);
        else if (variable !== undefined && (read.kind !== "variable" || read.variable !== variable))
          mismatches.push(
            `O7 instruction ${index}: block ${block} shares '${name}' as v${variable.id}, the read ${read.kind === "variable" ? `v${read.variable.id}` : "a global"}`,
          );
      }
    }
  });
  return mismatches;
}

/**
 * O8: each site's variable's `scope` against the plan's structure: the innermost record-opening construct of
 * `planStructure`'s tree around the site, walked per region (a file's root region, each function and block); a region
 * `planStructure` refuses is a mismatch. Exactly the `root` variables open at a file's start.
 */
function checkScopes(
  plan: InstructionPlan,
  names: PlanNames,
  owners: {
    readonly sites: ReadonlyMap<number, readonly Site[]>;
    readonly handles: ReadonlyMap<number, Site>;
  },
): string[] {
  const mismatches: string[] = [];
  const expected = new Map<number, VariableScope>();
  const regions = [
    ...plan.files.map((file) => ({ start: file.startInstruction, end: file.rootEndInstruction })),
    ...plan.functions.map((definition) => ({
      start: definition.entryInstruction,
      end: definition.endInstruction,
    })),
  ];
  for (const region of regions) {
    const read = regionStructure(plan.instructions, region);
    if ("message" in read) {
      mismatches.push(`O8 region ${region.start}: planStructure refuses it (${read.message})`);
      continue;
    }
    const pending: [Construct, VariableScope][] = read.constructs.map((construct) => [
      construct,
      { kind: "region", at: region.start },
    ]);
    while (pending.length > 0) {
      const [construct, opener] = pending.pop()!;
      const inside = (constructs: readonly Construct[], scope: VariableScope): void => {
        for (const inner of constructs) pending.push([inner, scope]);
      };
      // A region's entry opens a record, as do a `scope` construct (its `enterScope`) and a loop's `loopStart` with its
      // body; an `if`'s ways, a loop's head and a `default` body open none. Each call, loop round and run of a block has
      // its own variables, and a block inside a block shares them (V30 §14, ADR 0024).
      switch (construct.kind) {
        case "run":
          for (let index = construct.from; index < construct.to; index += 1)
            expected.set(index, opener);
          break;
        case "if":
          expected.set(construct.at, opener);
          inside(construct.whenTrue, opener);
          inside(construct.whenFalse ?? [], opener);
          break;
        case "loop": {
          const round: VariableScope = { kind: "loop", at: construct.at };
          inside(construct.head, opener);
          expected.set(construct.at, round);
          inside(construct.body, round);
          break;
        }
        case "default":
          expected.set(construct.at, opener);
          inside(construct.body, opener);
          break;
        case "scope":
          inside(construct.body, { kind: "scope", at: construct.from });
          break;
      }
    }
  }
  const compare = (where: string, variable: Variable, scope: VariableScope | undefined): void => {
    if (scope === undefined)
      mismatches.push(
        `O8 ${where}: v${variable.id} '${variable.name}' is in no region of the plan`,
      );
    else if (variable.scope.kind !== scope.kind || variable.scope.at !== scope.at)
      mismatches.push(
        `O8 ${where}: v${variable.id} '${variable.name}' opens at ${variable.scope.kind} ${variable.scope.at}, the plan ${scope.kind} ${scope.at}`,
      );
  };
  for (const [index, sites] of owners.sites)
    for (const site of sites) compare(`instruction ${index}`, site.variable, expected.get(index));
  // A media handle opens at its block's entry.
  for (const definition of plan.functions) {
    const handle = owners.handles.get(definition.id);
    if (handle !== undefined)
      compare(`function ${definition.id}`, handle.variable, {
        kind: "region",
        at: definition.entryInstruction,
      });
  }
  const fileStarts = new Set(plan.files.map((file) => file.startInstruction));
  for (const variable of names.variables) {
    const atFileStart = variable.scope.kind === "region" && fileStarts.has(variable.scope.at);
    if ((variable.kind === "root") !== atFileStart)
      mismatches.push(
        `O8 v${variable.id} '${variable.name}' is ${variable.kind} and opens at ${variable.scope.kind} ${variable.scope.at}`,
      );
  }
  return mismatches;
}

/** The names the plan says the blocks an instruction creates share with it. */
function capturesOf(instruction: Instruction): readonly string[] {
  return "captures" in instruction ? instruction.captures : [];
}

/** A declaration site's owner as the plan alone gives it: a key, and the variable's name and kind. */
interface Owner {
  readonly key: string;
  readonly name: string;
  readonly kind: Variable["kind"];
}

/** A declaration site as the plan names it, with the variable of `PlanNames` matched to it. */
interface Site {
  readonly name: string;
  readonly variable: Variable;
}

/**
 * O2 to O4: each declaration site's owner from the plan, against the variables `planNames` declares there. Gives the
 * mismatches; the sites' variables by instruction (bound after it runs) and the handles by block; every name a site of
 * the plan has; and each file's top-level variables, by the index of the file whose outer `let` declares it.
 */
function checkOwners(
  plan: InstructionPlan,
  names: PlanNames,
): {
  readonly mismatches: readonly string[];
  readonly sites: ReadonlyMap<number, readonly Site[]>;
  readonly handles: ReadonlyMap<number, Site>;
  readonly siteNames: ReadonlySet<string>;
  readonly rootFiles: ReadonlyMap<Variable, number>;
} {
  const mismatches: string[] = [];
  const rootFiles = new Map<Variable, number>();
  const sites = new Map<number, readonly Site[]>();
  const handles = new Map<number, Site>();
  const siteNames = new Set<string>();
  const outer = outerLets(plan);
  const definitions = new Map(plan.functions.map((definition) => [definition.id, definition]));
  const variableOf = new Map<string, Variable>();
  const ownerOf = new Map<Variable, string>();
  // O2: the plan's declaration sites, each with the plan's name (a `let`; a `for` round's variable and value variable; a
  // parameter's supplied and default bindings; a media block's handle), against the variables `declaredAt` and
  // `selfHandle` give there: as many, in order, of that name. The variable so matched is the site's variable.
  const match = (
    where: string,
    expected: readonly Owner[],
    actual: readonly Variable[],
  ): readonly Site[] => {
    for (const owner of expected) siteNames.add(owner.name);
    if (expected.length !== actual.length) {
      mismatches.push(
        `O2 ${where} declares ${actual.length} variables, the plan ${expected.length}`,
      );
      return [];
    }
    return expected.map((owner, position) => {
      const variable = actual[position]!;
      if (variable.name !== owner.name)
        mismatches.push(
          `O2 ${where}: v${variable.id} is '${variable.name}', the plan '${owner.name}'`,
        );
      // O3: the site's kind against its variable's: a `let` in its file's outer scope (`outerLets`) is `root`, any other
      // `let` `local`, a `for` variable `loop`, a parameter `parameter`, a handle `self`.
      if (variable.kind !== owner.kind)
        mismatches.push(
          `O3 ${where}: v${variable.id} is ${variable.kind} '${variable.name}', the plan ${owner.kind} '${owner.name}'`,
        );
      // O4: the plan's owners against the sites' variables, one to one. A parameter's owner is its function and index, so
      // its supplied and default bindings share one variable and no other parameter does; every other site is its own
      // owner. Every listed variable is a site's (after the walk).
      const earlier = variableOf.get(owner.key);
      if (earlier !== undefined && earlier !== variable)
        mismatches.push(`O4 ${where}: ${owner.key} is v${earlier.id} and v${variable.id}`);
      variableOf.set(owner.key, variable);
      const otherOwner = ownerOf.get(variable);
      if (otherOwner !== undefined && otherOwner !== owner.key)
        mismatches.push(`O4 ${where}: v${variable.id} belongs to ${otherOwner} and ${owner.key}`);
      ownerOf.set(variable, owner.key);
      return { name: owner.name, variable };
    });
  };
  plan.instructions.forEach((instruction, index) => {
    let expected: Owner[] = [];
    const file = outer.get(index);
    switch (instruction.kind) {
      case "declareBinding": {
        expected = [
          {
            key: `let ${index}`,
            name: instruction.name,
            kind: file === undefined ? "local" : "root",
          },
        ];
        break;
      }
      case "loopStart":
        if (instruction.loopKind === "for")
          expected = [
            { key: `for ${index}`, name: instruction.variable, kind: "loop" },
            ...(instruction.valueVariable === undefined
              ? []
              : [
                  {
                    key: `for ${index} value`,
                    name: instruction.valueVariable,
                    kind: "loop" as const,
                  },
                ]),
          ];
        break;
      case "bindSuppliedParameter":
      case "bindDefaultParameter": {
        const parameter = definitions.get(instruction.functionId)?.parameters[
          instruction.parameterIndex
        ];
        expected =
          parameter === undefined
            ? []
            : [
                {
                  key: `parameter ${instruction.functionId} ${instruction.parameterIndex}`,
                  name: parameter.name,
                  kind: "parameter",
                },
              ];
        break;
      }
      // Every other kind declares no variable of PlanNames.
      case "declareGlobal":
      case "declareSpeaker":
      case "setDefaultSpeaker":
      case "copyPlayerProfile":
      case "enterScope":
      case "leaveScope":
      case "prepareReference":
      case "validateAssignmentTarget":
      case "assign":
      case "validateCallReceiver":
      case "evaluate":
      case "jumpIfFalse":
      case "jump":
      case "loopControl":
      case "storeTemporary":
      case "prepareSaySpeaker":
      case "prepareSayContextualSpeaker":
      case "prepareSayText":
      case "prepareInteractionSpeaker":
      case "clearTemporary":
      case "clearTemporaries":
      case "callFunction":
      case "beginFunctionDefaults":
      case "prepareParameterDefault":
      case "enterFunctionBody":
      case "returnValue":
      case "returnVoid":
      case "say":
      case "wait":
      case "startTimer":
      case "showImage":
      case "showCamera":
      case "hideCamera":
      case "showPermanentButton":
      case "storageWrite":
      case "playMedia":
      case "stopAudio":
      case "interaction":
      case "capture":
      case "fileStore":
      case "lock":
      case "goto":
      case "transfer":
      case "end":
      case "exit":
        break;
      default:
        instruction satisfies never;
    }
    const matched = match(`instruction ${index}`, expected, names.declaredAt(index));
    if (matched.length > 0) sites.set(index, matched);
    if (file !== undefined) for (const { variable } of matched) rootFiles.set(variable, file);
  });
  for (const definition of plan.functions) {
    const self = names.selfHandle(definition.id);
    const [handle] = match(
      `function ${definition.id}`,
      definition.selfHandle === null
        ? []
        : [{ key: `self ${definition.id}`, name: definition.selfHandle, kind: "self" }],
      self === null ? [] : [self],
    );
    if (handle !== undefined) handles.set(definition.id, handle);
  }
  for (const variable of names.variables)
    if (!ownerOf.has(variable))
      mismatches.push(`O4 v${variable.id} '${variable.name}' has no declaration site in the plan`);
  return { mismatches, sites, handles, siteNames, rootFiles };
}

/**
 * The `let`s of each file's outer scope, by instruction, with their file: those of the file's root region outside every
 * scope block and loop body of its `planStructure` tree, each of which opens a record of its own (an `if`'s ways and a
 * loop's head do not): `let` has block scope and each loop round its own variables (V30 §14 and §23).
 */
function outerLets(plan: InstructionPlan): Map<number, number> {
  const outer = new Map<number, number>();
  plan.files.forEach((file, fileIndex) => {
    const pending: Construct[] = [
      ...planStructure(plan.instructions, {
        start: file.startInstruction,
        end: file.rootEndInstruction,
      }),
    ];
    while (pending.length > 0) {
      const construct = pending.pop()!;
      switch (construct.kind) {
        case "run":
          for (let index = construct.from; index < construct.to; index += 1)
            if (plan.instructions[index]!.kind === "declareBinding") outer.set(index, fileIndex);
          break;
        case "if":
          for (const inner of construct.whenTrue) pending.push(inner);
          for (const inner of construct.whenFalse ?? []) pending.push(inner);
          break;
        case "loop":
          for (const inner of construct.head) pending.push(inner);
          break;
        case "default":
          for (const inner of construct.body) pending.push(inner);
          break;
        case "scope":
          break;
      }
    }
  });
  return outer;
}
