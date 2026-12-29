import { headingText, markdownProcessor } from "../repository-checks/markdown.mjs";
import { compact } from "./vue.mjs";

const markdown = markdownProcessor();

export function quotedTexts(source) {
  const tree = markdown.parse(source);
  const texts = new Set();
  function visit(node) {
    if (["strong", "emphasis", "inlineCode"].includes(node.type)) {
      texts.add(compact(headingText(node)));
    }
    if (["paragraph", "heading", "tableCell"].includes(node.type)) {
      const text = headingText(node);
      for (const match of text.matchAll(/"([^"\n]+)"|“([^”]+)”/gu))
        texts.add(compact(match[1] ?? match[2]));
    }
    for (const child of node.children ?? []) visit(child);
  }
  visit(tree);
  return texts;
}
