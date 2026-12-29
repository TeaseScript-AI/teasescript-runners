// The compiler decides nothing by the words of its own messages (#7231, #8077): each script keeps its plan, codes and
// places when the messages are reworded (`tests/helpers/type-core/rewording/rewording.ts`).

import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";

import { childTest } from "../../helpers/child-bound.js";
import {
  COMPILES,
  differences,
  published,
  type Published,
  type Variant,
} from "../../helpers/type-core/rewording/rewording.js";
import { SCRIPTS } from "../../helpers/type-core/rewording/scripts.js";

const compiles: readonly (readonly Variant[])[] = COMPILES;
let asBuilt: Promise<readonly Published[]> | undefined;

for (const variants of compiles)
  childTest(
    `with the compiler's messages reworded (${variants.join(", ")}) every script keeps its plan, codes and places, but as listed (#7231, #8077)`,
    async () => {
      const built = await (asBuilt ??= published([], SCRIPTS));
      const reworded = await published(variants, SCRIPTS);
      const strays = SCRIPTS.map((script, i) => ({
        script,
        built: built[i]!,
        differs: differences(built[i]!, reworded[i]!),
        // (two variants of one compile can make the same difference)
        listed: [...new Set(variants.flatMap((variant) => script.held?.[variant] ?? []))],
      })).filter(({ differs, listed }) => !isDeepStrictEqual(differs, listed));
      if (strays.length === 0) return;
      const alone: Partial<Record<Variant, readonly (readonly string[])[]>> = {};
      for (const variant of variants) {
        const again = await published(
          [variant],
          strays.map(({ script }) => script),
        );
        alone[variant] = strays.map((stray, i) => differences(stray.built, again[i]!));
      }
      const shown = strays
        .slice(0, 5)
        .map(({ script, differs, listed }, i) => ({
          files: script.files,
          differs,
          listed,
          alone: Object.fromEntries(variants.map((variant) => [variant, alone[variant]![i]])),
        }));
      assert.fail(
        `${strays.length} scripts, of which the first ${shown.length} follow: a decision reads a message's words, a ` +
          "check's label or an object's identity: carry the fact in a field; a listed script that no longer differs " +
          "loses its `held` entry (tests/helpers/type-core/rewording/scripts.ts). `alone` is each variant by itself.\n" +
          JSON.stringify(shown, null, 2),
      );
    },
    2 + variants.length,
  );
