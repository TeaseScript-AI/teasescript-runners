import assert from "node:assert/strict";
import { test } from "node:test";

import { ForgeError, forgeFromEnvironment } from "./forge.mjs";

test("forgeFromEnvironment reads this process's environment when given none, and names FORGEJO_TOKEN when no token is found", (t) => {
  const saved = { FORGEJO_TOKEN: process.env.FORGEJO_TOKEN, HOME: process.env.HOME };
  t.after(() => {
    for (const [name, value] of Object.entries(saved))
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
  });
  process.env.FORGEJO_TOKEN = "a-token";
  assert.equal(forgeFromEnvironment().token, "a-token");
  // (a fresh object: the token is read once per environment object)
  assert.throws(
    () => forgeFromEnvironment({}),
    (error) => error instanceof ForgeError && error.message.startsWith("FORGEJO_TOKEN is not set"),
  );
});
