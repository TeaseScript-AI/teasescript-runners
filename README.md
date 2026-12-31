# TeaseScript platform

Browser-first platform and deterministic scripting language for interactive teases, BDSM scenes, persistent personalities, and broader roleplay packages.

Start with [`README-FIRST.md`](README-FIRST.md).

## Current implementation

The repository contains the parser/core language, semantic validation, a versioned serializable instruction runtime,
explicit loop and call frames, checkpoint save/restore, deterministic control flow and random built-ins, user-defined
functions, source-order/checkpoint hardening, a standalone browser playground, and the production-direction Vue Playroom
foundation. The Playroom uses Tailwind CSS 4 and repository-owned shadcn-vue/Reka primitives, and its conversation
scrolls on the browser's native scroller, while keeping engine and shared domain contracts framework-independent.

The current internal instruction-plan, runtime-snapshot, and checkpoint format revisions are documented in [`docs/runtime/FORMATS.md`](docs/runtime/FORMATS.md#format-evolution). Non-current revisions are rejected. The wider V30 language and complete static type checking remain out of scope.

## Development

The exact Node.js version declared in `.nvmrc` is required. Activate it with any suitable mechanism. When NVM is available, `nvm use` is one optional method; missing NVM, or NVM not seeing a version activated by `actions/setup-node`, a container, or another version manager, is not itself a failure. pnpm installs the dependencies, at the version `package.json`'s `packageManager` names. Confirm the effective environment before installing dependencies:

```shell
node --version
pnpm --version
pnpm install --frozen-lockfile
pnpm run check
git diff --check
```

## Standalone development playground

```shell
pnpm install --frozen-lockfile
pnpm run playground
```

The development server builds TypeScript first and listens at `http://127.0.0.1:4173/` by default. To expose it deliberately through an LXC or LAN interface:

```shell
HOST=0.0.0.0 PORT=4173 pnpm run playground
```

Binding to `0.0.0.0` exposes this development server to every network that can reach the container. The playground is not production-ready and is not a public Node backend; Laravel remains the only eventual public backend.

Browsers allow the Playroom's camera only in a secure context: HTTPS, or `localhost` on the same machine. To use the
camera from another machine of the local network, serve HTTPS with a self-signed development certificate:

```shell
HOST=0.0.0.0 PORT=4173 PLAYGROUND_TLS_NAMES=agents.home.arpa pnpm run playground:https
```

The certificate covers `localhost`, this machine's host name, and the comma-separated `PLAYGROUND_TLS_NAMES`. It is made
with the system's `openssl` and kept in `.playground-tls/` (ignored by Git), and made again when those names change or
it is about to expire. The browser warns about a new certificate once; accept the warning to continue. It proves nothing
about the server and is for development only.

The page offers fixed repository examples for core behavior, control flow, active-loop checkpoints, and functions. Saved checkpoints are namespaced by example and checkpoint format version.

To try image tags (#572) with your own images, point the server at a package folder; it is read again on each page
load:

```shell
PLAYGROUND_PACKAGE=/path/to/package pnpm run playground
```

Each JPEG, PNG, WebP, GIF, TIFF, or SVG file below it becomes a package image, by its path relative to the folder,
tagged with the XMP keywords of its sidecar named after the whole file (`room.jpg.xmp`) or else of its embedded XMP.
Compilation then searches these images for `showImage tagged` and `findImages`, and a Stage image panel shows the
picked image. This temporary development folder serves every image in it to anyone who can reach the server; Laravel
stores uploaded images and their tags later.

To open whole packages (#570), point the server instead at a folder whose direct subfolders are packages; the two
settings cannot be combined:

```shell
PLAYGROUND_PACKAGES=/path/to/packages pnpm run playground
```

Open a package by its folder name: `/player/?package=<name>` plays it, and `/?package=<name>` opens it in the
playground. A tab that opens the first is sent to the hallway, with Start, Continue and Exit, which the server gives a
port of its own: the one after `PORT`, or `PARENT_PORT`. With HTTPS the browser warns once for that port too.
The hallway needs a secure context, as the camera does: over plain HTTP from another machine the link plays the package
without it.
`/player/?package=<name>&direct` plays the package without the hallway, on a page that keeps its own sessions. All the
package's `.tease` files compile as one project that starts at `main.tease`, with its images as above; a
package that does not compile lists each diagnostic with its file and line. A file or folder the server cannot read, and
an image whose tags it cannot read, is a diagnostic of that compilation too. Edits in the playground stay in the page.
Hidden folders and links are not packages. A package's images and its MP3, WAV, Ogg, MP4, and WebM files are served only
from that package, and the Playroom plays its audio; browser video playback is not implemented yet.
The first visitor of a package waits while the server compiles it. A host can
[prepare the publications before](docs/runtime/HOST-INTEGRATION.md#prepared-publications) and start the server with
`node dist/playground/launch.js`, which reads them.

The playground compiles a source and shows its diagnostics and plan; the Playroom plays it.

The POC uses pinned development dependencies for the TypeScript compiler, agent codemods, and Node.js types.
[`package.json`](package.json) and [`pnpm-lock.yaml`](pnpm-lock.yaml) own their exact package identities and versions.

The build and typecheck scripts use the public `tsc` command. None of these development dependencies is a runtime
package exposed to TeaseScript content.

## Documentation

- [`CURRENT-DESIGN.md`](CURRENT-DESIGN.md)
- [`PHASE-STATUS.md`](PHASE-STATUS.md)
- [`docs/README.md`](docs/README.md)
- [`docs/specifications/accepted-syntaxes-v30.md`](docs/specifications/accepted-syntaxes-v30.md)
- [`docs/decisions/README.md`](docs/decisions/README.md)
