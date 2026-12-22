import { defineRule } from "@oxlint/plugins";

import type { ESTree, SourceCode } from "@oxlint/plugins";

type TypeAssertion = ESTree.TSAsExpression | ESTree.TSTypeAssertion;

const commentOwnerKinds = new Set([
  "DoWhileStatement",
  "ExpressionStatement",
  "ForInStatement",
  "ForOfStatement",
  "ForStatement",
  "IfStatement",
  "Property",
  "PropertyDefinition",
  "ReturnStatement",
  "SwitchStatement",
  "ThrowStatement",
  "TryStatement",
  "VariableDeclaration",
  "WhileStatement",
  "WithStatement",
]);

function isConstAssertion(node: TypeAssertion): boolean {
  return (
    node.typeAnnotation.type === "TSTypeReference" &&
    node.typeAnnotation.typeName.type === "Identifier" &&
    node.typeAnnotation.typeName.name === "const"
  );
}

const evidenceMarker = /(?:^|[^\p{L}\p{N}_])EVIDENCE\s*:/u;

const lastLetterOrDigit = /[\p{L}\p{N}](?=[^\p{L}\p{N}]*$)/u;

// A letter or digit after the colon makes an explanation: it may start with code or a quote, and an empty or
// punctuation-only one such as `...` is rejected. A marker has one exactly when it ends before the comment's last letter
// or digit, so one search of the text before that finds it, without scanning after every marker.
function hasExplanation(text: string): boolean {
  const last = lastLetterOrDigit.exec(text);
  return last !== null && evidenceMarker.test(text.slice(0, last.index));
}

function hasEvidenceImmediatelyBefore(sourceCode: SourceCode, owner: ESTree.Node): boolean {
  return sourceCode
    .getCommentsBefore(owner)
    .some(
      (comment) =>
        comment.end <= owner.start &&
        sourceCode.text.slice(comment.end, owner.start).trim().length === 0 &&
        hasExplanation(comment.value),
    );
}

function immediateCommentOwner(node: TypeAssertion): ESTree.Node | null {
  let current: ESTree.Node | null = node.parent;
  while (current !== null && current.type !== "Program") {
    if (commentOwnerKinds.has(current.type)) return current;
    if (
      current.type === "ArrowFunctionExpression" ||
      current.type === "FunctionDeclaration" ||
      current.type === "FunctionExpression"
    ) {
      return null;
    }
    current = current.parent;
  }
  return null;
}

function hasEvidenceComment(sourceCode: SourceCode, node: TypeAssertion): boolean {
  if (hasEvidenceImmediatelyBefore(sourceCode, node)) return true;
  const owner = immediateCommentOwner(node);
  if (owner === null) return false;
  if (hasEvidenceImmediatelyBefore(sourceCode, owner)) return true;
  const exportDeclaration = owner.parent;
  return (
    exportDeclaration !== null &&
    exportDeclaration.type === "ExportNamedDeclaration" &&
    exportDeclaration.declaration === owner &&
    hasEvidenceImmediatelyBefore(sourceCode, exportDeclaration)
  );
}

/** Require every non-const type assertion to state the invariant TypeScript cannot express. */
export const requireSafetyCommentForTypeAssertionRule = defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Require attached EVIDENCE for every TypeScript type assertion except const assertions.",
    },
    messages: {
      missingSafetyComment:
        "This type assertion has no attached `EVIDENCE:` explanation. State the factual evidence immediately before the assertion or its containing statement.",
    },
    schema: [],
  },
  createOnce(context) {
    const checkAssertion = (node: TypeAssertion) => {
      if (isConstAssertion(node) || hasEvidenceComment(context.sourceCode, node)) return;
      context.report({ node, messageId: "missingSafetyComment" });
    };

    return { TSAsExpression: checkAssertion, TSTypeAssertion: checkAssertion };
  },
});
