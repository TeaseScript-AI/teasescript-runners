/** This build's identity for the engine bridge and the restart report; every field is `null` where it is unknown, such as in tests. */
export const playerBuildIdentity = {
  commit: typeof __PLAYER_BUILD__ === "undefined" ? null : __PLAYER_BUILD__.commit,
  dirty: typeof __PLAYER_BUILD__ === "undefined" ? null : __PLAYER_BUILD__.dirty,
  mode: typeof __PLAYER_BUILD__ === "undefined" ? null : __PLAYER_BUILD__.mode,
  appVersion: typeof __PLAYER_BUILD__ === "undefined" ? null : __PLAYER_BUILD__.appVersion,
};

/** How a report the player copies names `build`: "Build: 1.2.0 0123456789ab (production)", or "Build: unknown". */
export function buildLine(build: typeof playerBuildIdentity): string {
  const version = [
    build.appVersion,
    build.commit === null ? null : `${build.commit.slice(0, 12)}${build.dirty === true ? "+" : ""}`,
    build.mode === null ? null : `(${build.mode})`,
  ].filter((part) => part !== null);
  return `Build: ${version.length === 0 ? "unknown" : version.join(" ")}`;
}
