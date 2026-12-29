/** The build's identity for the engine bridge and the restart report, from `vite.config.ts`; absent where the source runs without that config. */
declare const __PLAYER_BUILD__:
  | {
      readonly commit: string | null;
      readonly dirty: boolean | null;
      readonly mode: string;
      readonly appVersion: string | null;
    }
  | undefined;
