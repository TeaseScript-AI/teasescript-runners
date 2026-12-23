import baseTest from "node:test";

import { skipping } from "../helpers/core-refusals.js";
import { holdsPart } from "./generator-version-parts.js";

const test = skipping(baseTest, import.meta.url);

test("the generator gives part 1 of 3 of the version check's set what the record holds, under GENERATOR_VERSION", () =>
  holdsPart(1));
