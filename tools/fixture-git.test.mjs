import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { gitIsolated } from "./fixture-git.mjs";

test("gitIsolated keeps each channel of the host's git setup out of a fixture: each one live alone, none reaching a commit (#2400)", () => {
  const host = mkdtempSync(join(tmpdir(), "fixture-git-host-"));
  try {
    const failing = (path, code) => {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `#!/bin/sh\nexit ${code}\n`);
      chmodSync(path, 0o755);
    };
    failing(join(host, "hooks/pre-commit"), 37);
    failing(join(host, "templates/hooks/pre-commit"), 38);
    const settings = [
      ["core.hooksPath", join(host, "hooks")],
      ["commit.gpgSign", "true"],
      ["gpg.program", "false"],
      ["init.templateDir", join(host, "templates")],
    ];
    const file = join(host, "hostile.gitconfig");
    writeFileSync(
      file,
      settings
        .map(([key, value]) => `[${key.split(".")[0]}]\n\t${key.split(".")[1]} = ${value}\n`)
        .join(""),
    );
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(
        ([name]) => !name.startsWith("GIT_") && !["HOME", "XDG_CONFIG_HOME"].includes(name),
      ),
    );
    // Each channel alone: its variables in a fresh HOME, and the origin `git config --show-origin` names.
    const channels = {
      global: () => [{ GIT_CONFIG_GLOBAL: file }, `file:${file}`],
      system: () => [{ GIT_CONFIG_SYSTEM: file }, `file:${file}`],
      "HOME's file": (home) => {
        writeFileSync(join(home, ".gitconfig"), readFileSync(file));
        return [{}, `file:${join(home, ".gitconfig")}`];
      },
      "XDG's file": (home) => {
        mkdirSync(join(home, "xdg/git"), { recursive: true });
        writeFileSync(join(home, "xdg/git/config"), readFileSync(file));
        return [{ XDG_CONFIG_HOME: join(home, "xdg") }, `file:${join(home, "xdg/git/config")}`];
      },
      "the environment's entries": () => [
        Object.fromEntries([
          ["GIT_CONFIG_COUNT", String(settings.length)],
          ...settings.flatMap(([key, value], n) => [
            [`GIT_CONFIG_KEY_${n}`, key],
            [`GIT_CONFIG_VALUE_${n}`, value],
          ]),
        ]),
        "command line:",
      ],
      "the template variable": () => [{ GIT_TEMPLATE_DIR: join(host, "templates") }, null],
    };
    const git = (env, cwd, ...args) => spawnSync("git", args, { cwd, env, encoding: "utf8" });
    for (const [channel, give] of Object.entries(channels)) {
      const home = mkdtempSync(join(host, "home-"));
      const [variables, origin] = give(home);
      const live = { ...clean, HOME: home, ...variables };
      if (origin === null) {
        git(live, home, "init", "-q", "live");
        assert.ok(existsSync(join(home, "live/.git/hooks/pre-commit")), `${channel}: live`);
      } else
        for (const [key, value] of settings)
          assert.equal(
            git(live, home, "config", "--show-origin", "--get", key).stdout,
            `${origin}\t${value}\n`,
            `${channel}: ${key} live`,
          );
      const isolated = gitIsolated(live);
      const fixture = join(home, "fixture");
      for (const args of [
        ["init", "-q", fixture],
        ["-C", fixture, "commit", "-q", "--allow-empty", "-m", "c"],
      ]) {
        const run = git(isolated, home, ...args);
        assert.equal(run.status, 0, `${channel}: git ${args.join(" ")}: ${run.stderr}`);
      }
      assert.ok(!existsSync(join(fixture, ".git/hooks/pre-commit")), `${channel}: no hook`);
    }
  } finally {
    rmSync(host, { recursive: true, force: true });
  }
});

test("gitIsolated hands git no variable of the host's but its own: no system configuration or attributes, no default ignore or attributes file, a fixed author and untranslated messages", () => {
  const given = gitIsolated({
    GIT_DIR: "/x",
    GIT_CONFIG_SYSTEM: "/x",
    LANGUAGE: "de",
    PATH: "/bin",
  });
  assert.deepEqual(given, {
    PATH: "/bin",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_ATTR_NOSYSTEM: "1",
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "core.excludesFile",
    GIT_CONFIG_VALUE_0: "/dev/null",
    GIT_CONFIG_KEY_1: "core.attributesFile",
    GIT_CONFIG_VALUE_1: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
    LANGUAGE: "C",
  });
});
