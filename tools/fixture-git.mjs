/**
 * `environment` with the host's git setup kept out, for a test's fixture repositories: no `GIT_*` variable, no global,
 * XDG or system configuration, no user or system ignore or attributes file (read by default, with no configuration),
 * commits as `t <t@t>`, messages untranslated (`LANGUAGE=C`, the locale kept). Kept: git's installation templates and
 * the inputs that are not git's setup, such as which `git` is first on `PATH`.
 */
export function gitIsolated(environment) {
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([name]) => !name.startsWith("GIT_"))),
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
  };
}

/**
 * Makes this process's environment `gitIsolated`, so that every git and tool process the test starts inherits it. A
 * test file that does not pass its own environment to each process calls it once, before any git runs.
 */
export function isolateGit() {
  const isolated = gitIsolated(process.env);
  for (const name of Object.keys(process.env)) if (!(name in isolated)) delete process.env[name];
  Object.assign(process.env, isolated);
}
