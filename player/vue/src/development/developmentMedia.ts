import { chime } from "../generatedAudio";
import { stageFixtures } from "./stageFixtures";

// The two SVG files of the camera, viewfinder and buttons scenarios.
const files = import.meta.glob<string>("./{playroom,mistress-vera}.svg", {
  query: "?url",
  import: "default",
  eager: true,
});

// Development host resolution for the preview's scenarios. The product Playroom receives this resolution from its
// trusted host; unknown references stay unavailable.
const assets: Readonly<Record<string, string>> = {
  "images/coast.svg": stageFixtures.Landscape.src,
  "images/dusk.svg": stageFixtures.Dusk.src,
  "sounds/chime.wav": chime(1200, 660),
  "images/playroom.svg": files["./playroom.svg"]!,
  "avatars/mistress-vera.svg": files["./mistress-vera.svg"]!,
  "sounds/command-chime.wav": chime(1600, 880),
};

export function resolveDevelopmentAsset(path: string): string | null {
  return assets[path] ?? null;
}
