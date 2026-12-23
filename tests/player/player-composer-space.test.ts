import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";
import vm from "node:vm";
import ts from "typescript";
import { computed, ref } from "vue";

import { playerKeys } from "../../player/vue/src/interaction/playerKeys.js";
import { answerSpace } from "../../player/vue/src/interaction/answerSpace.js";

/*
 * Space in the composer while a skippable pacing gate shows (docs/ui/playroom-ui/ANSWER-AND-USE-DIALOGS.md: Space with the empty
 * focused composer may settle the gate; the composer otherwise keeps its own behavior), on the composer's own key
 * handler (`player/vue/src/interaction/Composer.vue`), its props and field given by the test.
 */

const COMPOSER = "player/vue/src/interaction/Composer.vue";

/** The composer's own script, without its imports, as JavaScript. */
const script = (() => {
  const source = readFileSync(resolve(process.cwd(), COMPOSER), "utf8");
  const setup = source
    .split('<script setup lang="ts" generic="Request">')[1]!
    .split("</script>")[0]!;
  const ast = ts.createSourceFile("composer.ts", setup, ts.ScriptTarget.Latest, true);
  const body = ts.factory.updateSourceFile(
    ast,
    ast.statements.filter((node) => !ts.isImportDeclaration(node)),
  );
  return ts.transpileModule(ts.createPrinter().printFile(body), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
})();

/** What the composer's key handler reads of a key press. */
type KeyPress =
  "key" | "keyCode" | "isComposing" | "repeat" | "shiftKey" | "timeStamp" | "preventDefault";

class TextareaElement {
  constructor(
    readonly selectionStart: number,
    readonly selectionEnd: number,
  ) {}
}

/** Space pressed in the composer showing `text`, the caret at its end, while a skippable pacing gate shows. */
function spaceWith(text: string) {
  const emitted: string[] = [];
  const context = vm.createContext({
    computed,
    ref,
    // The composer's own defaults, with the field's text and the props the Playroom gives it while a skippable gate
    // shows and nothing is asked (`RuntimeInteraction.vue`): `pacing`, and `inertSpace`, Space taking no other action.
    withDefaults: (_props: unknown, defaults: Readonly<Record<string, unknown>>) => ({
      ...defaults,
      value: text,
      pacing: true,
      inertSpace: true,
    }),
    defineProps: () => ({}),
    defineEmits: () => (name: string) => emitted.push(name),
    defineExpose: () => {},
    onMounted: () => {},
    onUnmounted: () => {},
    watch: () => {},
    useId: () => "id",
    useTextareaAutosize: () => ({ triggerResize: () => {} }),
    useResizeObserver: () => {},
    useEventListener: () => {},
    usePlayerConditions: () => ({}),
    playerKeys,
    answerSpace,
    HTMLTextAreaElement: TextareaElement,
  });
  vm.runInContext(`${script}\nglobalThis.composer = { handleKeydown, textarea };`, context);
  // EVIDENCE: fixture: the script above defines these two, which the line before exposes.
  const composer = context.composer as {
    handleKeydown(event: Pick<KeyboardEvent, KeyPress>): void;
    textarea: { value: unknown };
  };
  composer.textarea.value = { $el: new TextareaElement(text.length, text.length) };
  let prevented = false;
  composer.handleKeydown({
    key: " ",
    keyCode: 32,
    isComposing: false,
    repeat: false,
    shiftKey: false,
    timeStamp: 1,
    preventDefault: () => (prevented = true),
  });
  return { emitted, prevented };
}

test("the empty composer cancels Space and requests a pacing skip", () => {
  assert.deepEqual(spaceWith(""), { emitted: ["skip"], prevented: true });
});

test("the composer holding a draft leaves Space uncanceled and requests no pacing skip", () => {
  assert.deepEqual(spaceWith("Mis"), { emitted: [], prevented: false });
});
