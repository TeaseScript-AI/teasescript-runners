import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import ts from "typescript";

// #3222: an algorithm keeps its memos in its own file, keyed by their owner. The closed list below names each public
// instance field (a property or parameter property) and accessor of `Admission` and `Contract`, with its reason. Names
// compare by their text; a member of any other kind than a method, constructor, static block or empty `;`, or with a
// computed name, fails; a property added at run time (`Object.assign(this, …)`) is not seen.

const RECEIVING = "a view of the pass's receiving domain";

const PUBLIC: Readonly<
  Record<
    string,
    {
      readonly class: string;
      readonly fields: Readonly<Record<string, string>>;
      readonly accessors: Readonly<Record<string, string>>;
    }
  >
> = {
  "admission.ts": {
    class: "Admission",
    fields: {
      pass: "the pass it belongs to, read through it across the core",
      host: "how admission runs its solver demands, read by the decider test's fresh admission",
      cycling:
        "the stores a rejection cycle changes: `consumers/stores/stores.ts`, and the decider test's fresh admission",
      decided: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      newlyRejected: "shared by `admission/literals/join.ts`, `answers.ts`, `consumers.ts`",
      refused: "`admission.ts` and `consumers/stores/enclosing.ts`",
      boundaries: "shared by `admission/boundaries.ts`, `answers.ts`",
      readChecks:
        "shared by `admission/boundaries.ts`, `answers.ts`, `consumers.ts`, `consumers/stores/stores.ts`",
      unprovedOutside: "shared by `admission/decision.ts`, `answers.ts`",
      cycleStores: "shared by `admission/groups.ts`, `answers.ts`",
      retaken: "shared by `admission/decision.ts`, `admission/groups.ts`, `consumers.ts`",
      nullable: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      permitsNull: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      inheritsWrittenKeys: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      unrestricted: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      deciderSites: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      deciderCaches:
        "shared by `admission/transfers/regions.ts`, `admission/transfers/written-decider.ts`",
      deciding:
        "shared by `admission/decision.ts`, `admission/literals/cell.ts`, `admission/scan.ts`, `tests/helpers/type-core/written/type-core-written-decider.ts`",
      forgetsAtStart: "`admission.ts` and `admission/transfers/written-decider.ts`",
      summary: "the written-decider summary's epoch, which #2801's removal deletes",
      summaryEpochs:
        "shared by `admission/transfers/written-decider.ts`, `tests/type-core/written/type-core-written-decider.test.ts`",
      summaryStates:
        "shared by `admission/transfers/written-decider.ts`, `tests/type-core/written/type-core-written-decider.test.ts`",
      members:
        "shared by `admission/classes.ts`, `admission/decision.ts`, `admission/eligibility.ts`, `admission/holders.ts`, `inherited/inherited.ts`",
      aliases:
        "shared by `admission/classes.ts`, `admission/decision.ts`, `admission/eligibility.ts`",
      demands:
        "shared by `admission/eligibility.ts`, `tests/type-core/sharing/type-core-sharing-reads.test.ts`",
      representative:
        "shared by `admission/classes.ts`, `admission/decision.ts`, `admission/eligibility.ts`",
      pending:
        "`admission/boundaries.ts`' pending stores, left to #2801 with that file's rollback bookkeeping (plan 0 of #2797)",
      readSeen:
        "`admission/boundaries.ts`' bookkeeping, kept here as `pending` is (plan 0 of #2797)",
      hostSeen:
        "`admission/boundaries.ts`' bookkeeping, kept here as `pending` is (plan 0 of #2797)",
      resolved:
        "`admission/boundaries.ts`' bookkeeping, kept here as `pending` is (plan 0 of #2797)",
      groupList: "shared by `admission/eligibility.ts`, `admission/groups.ts`",
      attempted: "shared by `admission/admitted.ts`, `admission/decision.ts`",
      budgetUndecided: "shared by `admission/decision.ts` and `Admission.budgetUndecidedAt`",
      literalLandings: "`admission.ts` and `admission/admitted.ts`",
      cellMemo: "the cell answers' epoch, which #2801's removal deletes",
      atCopies: "shared by `admission/groups.ts`, `admission/held.ts`",
      provedLandings: "shared by `admission/groups.ts`, `admission/decision.ts`",
      groupMeetings: "shared by `admission/groups.ts`, `admission/held.ts`",
      liveStores: "shared by `admission/held.ts`, `admission/own.ts`",
      deadOnly: "shared by `admission/own.ts`, `admission/touches.ts`",
      rejections: "shared by `admission/literals/join.ts`, `consumers/stores/stores.ts`",
    },
    accessors: {
      copyLandingKeys: RECEIVING,
      writtenCopyLandings: RECEIVING,
      copies: RECEIVING,
      inheritingCopyLandings: RECEIVING,
      inheriting: RECEIVING,
      inheritedOwn: RECEIVING,
      inheritedValueTyped: RECEIVING,
      reach: RECEIVING,
      termLevels: RECEIVING,
      landedFrontiers: RECEIVING,
      landingHops: RECEIVING,
      frontiers: RECEIVING,
      scanHops: RECEIVING,
      inherits: RECEIVING,
      landedPaths: RECEIVING,
      listings: RECEIVING,
      pendingListings: RECEIVING,
      forest: RECEIVING,
      copyIndexes: RECEIVING,
      cycleLandings: RECEIVING,
      cycleMembers: RECEIVING,
      seedIndex: RECEIVING,
      liveCopies: RECEIVING,
      dirty: "a trie over `#rejectedKeys` and the copy landings, read by `admission/decision.ts`",
      stored:
        "a trie over the stores, read by `admission/scan.ts` and `consumers/stores/enclosing.ts`",
      work: "the program's work, read across the core",
    },
  },
  "contract.ts": {
    class: "Contract",
    fields: {
      pass: "the pass it belongs to, read through it across the core",
      facts:
        "shared by `admission/decision.ts`, `answers.ts`, `contract/literal-index.ts`, `contract/marks.ts`, `contract/prefix-index/layers.ts`, `contract/prefix-index/stores.ts`, `contract/prefix-index/summaries.ts`, `contract/prefix-index/tries.ts`, `contract/selections.ts`, `tests/type-core/contract/type-core-contract.test.ts`",
      supportIds: "shared by `answers.ts`, `contract/prefix-index/tries.ts`",
      prefix: "`contract.ts` and `contract/prefix-index/stores.ts`",
      discovering: "shared by `contract/identity.ts`, `contract/prefix-index/stores.ts`",
      keys: "`contract.ts` and `contract/identity.ts`",
      identities: "`contract.ts` and `contract/identity.ts`",
      holders:
        "shared by `contract/identity.ts`, `contract/marks.ts`, `tests/type-core/contract/type-core-pushed-reads.test.ts`",
      literals: "`contract.ts` and `contract/literal-index.ts`",
      indexing: "shared by `contract/identity.ts`, `contract/literal-index.ts`",
      pathParents:
        "shared by `admission/walk.ts`, `contract/key-ids.ts`, `contract/levels.ts`, `contract/literal-index.ts`, `contract/marks.ts`, `contract/prefix-index/summaries.ts`, `inherited/inherited.ts`, `tests/type-core/contract/type-core-contract.test.ts`, `tests/type-core/contract/type-core-key-ids.test.ts`",
      pathDepths:
        "shared by `admission/landings/landed.ts`, `admission/walk.ts`, `contract/key-ids.ts`, `contract/levels.ts`, `contract/literal-index.ts`, `contract/marks.ts`, `inherited/inherited.ts`, `tests/type-core/contract/type-core-pushed-reads.test.ts`",
      pathLastSteps:
        "shared by `admission/walk.ts`, `contract/key-ids.ts`, `contract/literal-index.ts`, `contract/marks.ts`, `inherited/inherited.ts`, `tests/type-core/contract/type-core-key-ids.test.ts`",
      pathChildren:
        "the path arena's child column, whose reads `tests/helpers/type-core/type-core-made.ts` counts by name",
      pathFirstSteps: "shared by `contract/key-ids.ts`, `contract/literal-index.ts`, `values.ts`",
      pathMembers:
        "shared by `admission/structure.ts`, `contract/key-ids.ts`, `contract/literal-index.ts`, `property-names.ts`",
      pathProperties: "shared by `contract/literal-index.ts`, `values.ts`",
      pathPositions: "shared by `contract/literal-index.ts`, `contract/positions.ts`",
      pathFacts:
        "shared by `contract/key-ids.ts`, `tests/type-core/contract/type-core-contract.test.ts`, `tests/type-core/contract/type-core-key-ids.test.ts`",
      keyTexts:
        "shared by `contract/key-ids.ts`, `tests/type-core/contract/type-core-key-ids.test.ts`",
      signatures: "`contract.ts` and `contract/literal-index.ts`",
      othersBelowOf:
        "shared by `contract/class-groups.ts`, `contract/gather.ts`, `contract/objects.ts`, `tests/type-core/contract/type-core-objects.test.ts`",
      plusIndex:
        "shared by `indexes/plus-index.ts`, `tests/type-core/type-core-plus-index.test.ts`",
      structures: "`contract.ts` and `contract/identity.ts`",
      markedStructures: "shared by `contract/identity.ts`, `contract/levels.ts`",
      propertyIndexes:
        "shared by `contract/levels.ts`, `tests/type-core/contract/type-core-contract.test.ts`",
      overCopy: "shared by `contract/key-contract.ts`, `contract/literal-items.ts`",
      targetsDecide: "`contract.ts` and `answers.ts`",
      occurrences: "`contract.ts` and `contract/positions.ts`",
      building: "shared by `contract/lanes.ts`, `contract/marks.ts`",
      chains:
        "shared by `contract/positions.ts`, `tests/type-core/contract/type-core-pushed-reads.test.ts`",
    },
    accessors: {
      stoppedCount: "read by `answers.ts`, `contract/frontier/nodes.ts`, `property-names.ts`",
      anyStopped:
        "read by `admission/decision.ts`, `answers.ts`, `consumers.ts`, `contract/frontier/nodes.ts`, `consumers/stores/enclosing.ts`",
      stoppedPlaces: "read by `contract/frontier/nodes.ts`",
      work: "the program's work, read across the core",
    },
  },
};

function publicMembers(
  file: string,
  name: string,
): { fields: string[]; accessors: string[]; unjudged: string[] } {
  const path = join(process.cwd(), "src/type-inference/core", file);
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const hidden = (node: ts.HasModifiers): boolean =>
    (ts.getModifiers(node) ?? []).some((modifier) =>
      [
        ts.SyntaxKind.StaticKeyword,
        ts.SyntaxKind.PrivateKeyword,
        ts.SyntaxKind.ProtectedKeyword,
      ].includes(modifier.kind),
    );
  const text = (node: ts.PropertyName | ts.BindingName): string | null =>
    ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)
      ? node.text
      : null;
  const found: { fields: string[]; accessors: string[]; unjudged: string[] } = {
    fields: [],
    accessors: [],
    unjudged: [],
  };
  const add = (list: string[], member: ts.Node, named: ts.PropertyName | ts.BindingName): void => {
    if (ts.isPrivateIdentifier(named)) return;
    const known = text(named);
    if (known === null) found.unjudged.push(member.getText(source));
    else list.push(known);
  };
  for (const statement of source.statements)
    if (ts.isClassDeclaration(statement) && statement.name?.text === name)
      for (const member of statement.members) {
        if (ts.isPropertyDeclaration(member)) {
          if (!hidden(member)) add(found.fields, member, member.name);
        } else if (ts.isGetAccessor(member) || ts.isSetAccessor(member)) {
          if (!hidden(member) && !found.accessors.includes(text(member.name) ?? ""))
            add(found.accessors, member, member.name);
        } else if (ts.isConstructorDeclaration(member)) {
          for (const parameter of member.parameters)
            if (ts.isParameterPropertyDeclaration(parameter, member) && !hidden(parameter))
              add(found.fields, parameter, parameter.name);
        } else if (
          !ts.isMethodDeclaration(member) &&
          !ts.isClassStaticBlockDeclaration(member) &&
          !ts.isSemicolonClassElement(member)
        )
          found.unjudged.push(member.getText(source));
      }
  return found;
}

test("every public instance field and accessor of Admission and Contract is on the closed list (#3222)", () => {
  for (const [file, { class: name, fields, accessors }] of Object.entries(PUBLIC)) {
    const found = publicMembers(file, name);
    assert.ok(found.fields.length > 0, `${file}: no class ${name}`);
    assert.deepEqual(found.unjudged, [], `${name}: a member this test does not judge`);
    assert.deepEqual(
      found.fields.filter((field) => !Object.hasOwn(fields, field)),
      [],
      `${name}: public, not on the list (a memo of one file belongs in that file)`,
    );
    assert.deepEqual(
      found.accessors.filter((accessor) => !Object.hasOwn(accessors, accessor)),
      [],
      `${name}: a public accessor, not on the list`,
    );
  }
});
