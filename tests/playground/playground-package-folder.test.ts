import assert from "node:assert/strict";
import files, {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  utimes,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import baseTest from "node:test";
import { fileURLToPath } from "node:url";

import { compilePlayerProject } from "../../player/runtime/compile-project.js";
import { closeAfter, get, listening, writableCopy } from "./http-fixture.js";
import { PackageFolder } from "../../playground/package-folder.js";
import { createPlaygroundServer } from "../../playground/server.js";
import { readImageXmpKeywords } from "../../src/xmp-keywords.js";
import {
  compileWorkspaceProject,
  compileWorkspaceSource,
} from "../../playground/workspace/controller.js";
import { generatedStart } from "../helpers/player/generated-builds.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const fixtures = fileURLToPath(new URL("../../../tests/fixtures/xmp/", import.meta.url));
// house: two files, an image, and a sound; garden: its own image; broken: does not compile.
const packages = fileURLToPath(new URL("../../../tests/fixtures/packages/", import.meta.url));
const keywords = ["bedroom", "Tom & Jerry <3", "Café", "punishment: 4"];

test("the development package folder offers its images with their XMP keywords, and only those files", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-images-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "rooms"));
  await mkdir(join(root, ".cache"));
  await copyFile(join(fixtures, "keywords.jpg"), join(root, "rooms/bedroom.jpg"));
  // A sidecar named after the whole file holds the tags of an image without its own.
  await copyFile(join(fixtures, "no-xmp.png"), join(root, "rooms/bath.png"));
  await copyFile(join(fixtures, "keywords.jpg.xmp"), join(root, "rooms/bath.png.xmp"));
  await copyFile(join(fixtures, "no-xmp.gif"), join(root, "plain.gif"));
  await copyFile(join(fixtures, "compressed-xmp.png"), join(root, "packed.png"));
  await writeFile(join(root, "rooms/attic.avif"), "an AVIF image");
  await copyFile(join(fixtures, "keywords.jpg"), join(root, ".cache/hidden.jpg"));
  await copyFile(join(fixtures, "keywords.jpg"), join(root, "star*.jpg"));
  await writeFile(join(root, "notes.txt"), "not an image");

  const server = await listening(createPlaygroundServer({ packageRoot: root }));
  closeAfter(context, server);

  const catalog = await get(server, "/dev-package/catalog.json");
  assert.equal(catalog.status, 200);
  const body = JSON.parse(catalog.body.toString("utf8"));
  const packed = "The PNG stores its XMP compressed. Save the tags in a sidecar file instead.";
  assert.deepEqual(body.images, [
    { path: "packed.png", keywords: [], tagsProblem: packed },
    { path: "plain.gif", keywords: [] },
    {
      path: "rooms/attic.avif",
      keywords: [],
      tagsProblem:
        "The file is not a JPEG, PNG, WebP, GIF, or TIFF image. Save its tags in a sidecar file instead.",
    },
    { path: "rooms/bath.png", keywords },
    { path: "rooms/bedroom.jpg", keywords },
  ]);
  assert.deepEqual(body.unreadable, [
    {
      path: "star*.jpg",
      reason:
        "The name of 'star*.jpg' cannot be used in a package: '*' is only allowed in a glob. Rename the file.",
    },
  ]);

  const image = await get(server, "/dev-package/files/rooms/bedroom.jpg");
  assert.equal(image.status, 200);
  assert.equal(image.contentType, "image/jpeg");
  assert.deepEqual(image.body, await readFile(join(fixtures, "keywords.jpg")));
  assert.equal(
    (await get(server, "/dev-package/files/rooms/attic.avif")).contentType,
    "image/avif",
  );
  assert.equal((await get(server, "/dev-package/files/rooms/bath.png.xmp")).status, 404);
  assert.equal((await get(server, "/dev-package/files/notes.txt")).status, 404);
  assert.equal((await get(server, "/dev-package/files/%2E%2E/escape.jpg")).status, 400);

  // The playground compiles with the catalog, so tag queries search these images, and an image whose tags cannot be
  // read is a warning.
  const compiled = compileWorkspaceSource('showImage tagged "bedroom", "punishment" >= 4\nexit', {
    images: body.images,
  });
  assert.deepEqual(
    compiled.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    [
      ["packed.png", "TST007"],
      ["rooms/attic.avif", "TST007"],
      ["rooms/bath.png", "TST003"],
      ["rooms/bedroom.jpg", "TST003"],
    ],
  );
  assert.equal(
    compiled.diagnostics[0]!.message,
    `The tags of 'packed.png' could not be read, so 'findImages' and 'showImage tagged' do not find 'packed.png' by its tags. ${packed}`,
  );
});

test("an image keeps its keywords however far into the file they stand", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-images-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const jpeg = await readFile(join(fixtures, "keywords.jpg"));
  const png = await readFile(join(fixtures, "keywords.png"));
  // A comment of the most bytes a JPEG segment holds, and a private PNG chunk of 300 KB, each before the XMP.
  const comment = Buffer.concat([Buffer.from([0xff, 0xfe, 0xff, 0xff]), Buffer.alloc(0xfffd)]);
  const chunk = Buffer.alloc(12 + 300 * 1024);
  chunk.writeUInt32BE(300 * 1024);
  chunk.write("teSt", 4);
  const far = {
    "far.jpg": Buffer.concat([jpeg.subarray(0, 2), comment, jpeg.subarray(2)]),
    "far.png": Buffer.concat([png.subarray(0, 33), chunk, png.subarray(33)]),
  };
  for (const [path, bytes] of Object.entries(far)) await writeFile(join(root, path), bytes);
  // The sparse file is 2 GiB, beyond Node's whole-file read limit: the answer comes from the start alone.
  await writeFile(join(root, "vast.jpg"), jpeg);
  await truncate(join(root, "vast.jpg"), 2 ** 31);
  assert.deepEqual(
    (await new PackageFolder(root).scan()).images,
    [...Object.keys(far), "vast.jpg"].map((path) => ({ path, keywords })),
  );
});

test("a photo that is replaced while the folder is read has the keywords of either file", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-images-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "room.jpg"), await readFile(join(fixtures, "no-xmp.jpg")));
  await writeFile(join(root, ".saved"), await readFile(join(fixtures, "keywords.jpg")));
  // As a photo tool saves tags: a larger file takes the place of the one whose size was just asked for.
  const ask = files.stat;
  const saved = context.mock.method(files, "stat", async (path: string) => {
    const information = await ask(path);
    await rename(join(root, ".saved"), path);
    return information;
  });
  syncBuiltinESMExports();
  context.after(() => {
    saved.mock.restore();
    syncBuiltinESMExports();
  });
  assert.deepEqual((await new PackageFolder(root).scan()).images, [{ path: "room.jpg", keywords }]);
  assert.equal(saved.mock.callCount(), 1);
});

test("a photo that is still being saved is not called damaged, and one that stays damaged is", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-images-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "room.webp");
  const whole = await readFile(join(fixtures, "keywords.webp"));
  await writeFile(path, whole.subarray(0, whole.length / 2));
  const { ctimeMs: changed } = await stat(path);
  let now = changed + 1_000;
  context.mock.method(Date, "now", () => now);
  // The save began just after the scan asked for the file's times.
  const ask = files.stat;
  const earlier = [changed - 60_000];
  const asked = context.mock.method(files, "stat", async (file: string) => {
    const information = await ask(file);
    information.ctimeMs = earlier.pop() ?? information.ctimeMs;
    return information;
  });
  syncBuiltinESMExports();
  context.after(() => {
    asked.mock.restore();
    syncBuiltinESMExports();
  });
  const folder = new PackageFolder(root);
  const images = async () => (await folder.scan()).images;
  const called = (tagsProblem: string) => [{ path: "room.webp", keywords: [], tagsProblem }];
  const changing = called(
    "'room.webp' changed a moment ago and may not be complete yet. When it is, open the package in a new tab to keep your edits here.",
  );
  assert.deepEqual(await images(), changing);
  assert.deepEqual(await images(), changing);
  const damaged = called(
    "The WebP has a malformed or truncated chunk. Save the tags of 'room.webp' again with your photo tool.",
  );
  now = changed + 60_000;
  assert.deepEqual(await images(), damaged);
  // A file server's clock runs ahead.
  now = changed - 60_000;
  assert.deepEqual((await new PackageFolder(root).scan()).images, damaged);
  await writeFile(path, whole);
  assert.deepEqual(await images(), [{ path: "room.webp", keywords }]);
});

test("an image cut off after its signature has the answer of the whole image, or is called invalid", async () => {
  // `PackageFolder` relies on this where it reads no more of an image than its start.
  const images = ["jpg", "png", "webp", "gif", "tif"].map((format) => `no-xmp.${format}`);
  images.push("keywords.jpg", "exiv2-keywords.jpg", "keywords.png", "compressed-xmp.png");
  images.push("keywords.webp", "keywords.gif");
  images.push("keywords-little-endian.tif", "keywords-big-endian.tif");
  for (const name of images) {
    const bytes = await readFile(join(fixtures, name));
    const whole = readImageXmpKeywords(bytes);
    for (let length = 12; length < bytes.length; length += 1) {
      const start = readImageXmpKeywords(bytes.subarray(0, length));
      if (start.kind !== "invalid") assert.deepEqual(start, whole, `${name}, ${length} bytes`);
    }
  }
});

test("the catalog follows edits that keep a file's size and time, and skips what it cannot read", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-images-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await copyFile(join(fixtures, "no-xmp.png"), join(root, "room.png"));
  const sidecar = join(root, "room.png.xmp");
  const original = await readFile(join(fixtures, "keywords.jpg.xmp"), "utf8");
  await writeFile(sidecar, original);
  // A whole-second time, which the file system stores exactly, as an editor that preserves timestamps restores it.
  const time = 1_700_000_000;
  await utimes(sidecar, time, time);
  const server = await listening(createPlaygroundServer({ packageRoot: root }));
  closeAfter(context, server);
  const catalog = async () =>
    JSON.parse((await get(server, "/dev-package/catalog.json")).body.toString("utf8"));
  assert.deepEqual((await catalog()).images, [{ path: "room.png", keywords }]);

  // The same length and modification time; only the change time and content differ.
  const before = await stat(sidecar);
  await writeFile(sidecar, original.replace("bedroom", "kitchen"));
  await utimes(sidecar, time, time);
  const after = await stat(sidecar);
  assert.deepEqual([after.size, after.mtimeMs], [before.size, before.mtimeMs]);
  assert.deepEqual((await catalog()).images, [
    { path: "room.png", keywords: ["kitchen", ...keywords.slice(1)] },
  ]);

  // A file the server may not read is reported, and the others stay available; an image whose sidecar it may not read
  // stays without tags. (Root reads every file.)
  if (process.getuid?.() !== 0) {
    await copyFile(join(fixtures, "no-xmp.jpg"), join(root, "locked.jpg"));
    await chmod(join(root, "locked.jpg"), 0o000);
    await chmod(sidecar, 0o000);
    const listed = await catalog();
    assert.deepEqual(listed.images, [
      {
        path: "room.png",
        keywords: [],
        tagsProblem:
          "'room.png.xmp' cannot be opened (EACCES). Check that the permissions of 'room.png.xmp' allow reading the file.",
      },
    ]);
    assert.deepEqual(listed.unreadable, [
      {
        path: "locked.jpg",
        reason:
          "'locked.jpg' cannot be opened (EACCES). Check that the permissions of 'locked.jpg' allow reading the file.",
      },
    ]);
  }

  const missing = await listening(createPlaygroundServer({ packageRoot: join(root, "absent") }));
  closeAfter(context, missing);
  const response = await get(missing, "/dev-package/catalog.json");
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body.toString("utf8")), {
    images: [],
    media: [],
    sources: [],
    unreadable: [
      {
        path: ".",
        folder: true,
        reason:
          "The package folder cannot be opened (ENOENT). Check that the package folder exists and that its permissions allow reading the folder.",
      },
    ],
  });
});

test("the package folder serves only what its catalog lists: no hidden files or links", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-images-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, ".private"));
  await copyFile(join(fixtures, "keywords.jpg"), join(root, "room.jpg"));
  await copyFile(join(fixtures, "keywords.jpg"), join(root, ".private/hidden.jpg"));
  await symlink(join(root, "room.jpg"), join(root, "inside-link.jpg"));
  const server = await listening(createPlaygroundServer({ packageRoot: root }));
  closeAfter(context, server);
  assert.equal((await get(server, "/dev-package/files/room.jpg")).status, 200);
  assert.equal((await get(server, "/dev-package/files/.private/hidden.jpg")).status, 404);
  assert.equal((await get(server, "/dev-package/files/inside-link.jpg")).status, 404);
});

test("a root of packages offers each direct subfolder as a package, with only its own files", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-packages-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writableCopy(packages, root);
  await mkdir(join(root, ".hidden"));
  await writeFile(join(root, ".hidden/main.tease"), "exit\n");
  await symlink(join(root, "house"), join(root, "linked"));
  await writeFile(join(root, "loose.tease"), "exit\n");
  // A link to the root itself still works.
  const rootLink = `${root}-link`;
  await symlink(root, rootLink);
  context.after(() => rm(rootLink, { force: true }));
  const server = await listening(createPlaygroundServer({ packagesRoot: rootLink }));
  closeAfter(context, server);
  const catalog = async (id: string) =>
    JSON.parse((await get(server, `/dev-package/${id}/catalog.json`)).body.toString("utf8"));

  const house = await catalog("house");
  assert.deepEqual(house, {
    images: [{ path: "images/hall.svg", keywords: [] }],
    media: ["sounds/chime.wav"],
    sources: [
      {
        path: "helpers.tease",
        source: await readFile(join(packages, "house/helpers.tease"), "utf8"),
      },
      { path: "main.tease", source: await readFile(join(packages, "house/main.tease"), "utf8") },
    ],
    unreadable: [],
  });
  const image = await get(server, "/dev-package/house/files/images/hall.svg");
  assert.equal(image.status, 200);
  assert.equal(image.contentType, "image/svg+xml");
  assert.deepEqual(image.body, await readFile(join(packages, "house/images/hall.svg")));
  assert.equal((await get(server, "/dev-package/garden/files/images/garden.svg")).status, 200);
  const sound = await get(server, "/dev-package/house/files/sounds/chime.wav");
  assert.equal(sound.status, 200);
  assert.equal(sound.contentType, "audio/wav");
  assert.deepEqual(sound.body, await readFile(join(packages, "house/sounds/chime.wav")));
  // A package's media come only from that package, and its scripts are not served as files.
  assert.equal((await get(server, "/dev-package/house/files/images/garden.svg")).status, 404);
  assert.equal((await get(server, "/dev-package/garden/files/sounds/chime.wav")).status, 404);
  assert.equal(
    (await get(server, "/dev-package/house/files/%2E%2E/garden/images/garden.svg")).status,
    400,
  );
  assert.equal((await get(server, "/dev-package/house/files/main.tease")).status, 404);
  // A package is a direct subfolder by its name: not hidden, not a link, not a file, not absent.
  for (const path of [
    "/dev-package/.hidden/catalog.json",
    "/dev-package/linked/catalog.json",
    "/dev-package/linked/files/images/hall.svg",
    "/dev-package/loose.tease/catalog.json",
    "/dev-package/absent/catalog.json",
    "/dev-package/catalog.json",
    "/dev-package/house%2Fimages/catalog.json",
  ]) {
    assert.equal((await get(server, path)).status, 404, path);
  }
  assert.equal((await get(server, "/dev-package/%2E%2E/catalog.json")).status, 400);

  // Both hosts compile a package as one project; the Playroom's session starts at main.tease.
  const project = { files: house.sources, images: house.images };
  assert.notEqual(compileWorkspaceProject(project.files, { images: project.images }).plan, null);
  const { session } = await generatedStart(project);
  assert.deepEqual(
    session.transcriptEntries.map((entry) => entry.text),
    ["Welcome to the house, guest."],
  );

  // A package that does not compile reports each diagnostic with its file.
  const broken = await catalog("broken");
  const failed = compileWorkspaceProject(broken.sources, { images: broken.images });
  assert.equal(failed.plan, null);
  assert.deepEqual(
    failed.diagnostics.map(({ path, line, column, code }) => ({ path, line, column, code })),
    [{ path: "rooms/cellar.tease", line: 3, column: 9, code: "TSV002" }],
  );
  assert.deepEqual(compilePlayerProject({ files: broken.sources }).diagnostics, [
    {
      path: "rooms/cellar.tease",
      line: 3,
      column: 9,
      severity: "error",
      code: "TSV002",
      message: "Unknown variable 'candle'.",
    },
  ]);
});

test("a package's files are listed in their own order, however long each takes to read", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-packages-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "a.tease"), "// long\n".repeat(1_000_000));
  await writeFile(join(root, "b.tease"), "exit\n");
  assert.deepEqual(
    (await new PackageFolder(root).scan()).sources.map(({ path }) => path),
    ["a.tease", "b.tease"],
  );
});

test("a package lists every .tease file it can read, and compiling it reports the others", async (context) => {
  const root = await mkdtemp(join(tmpdir(), "teasescript-packages-"));
  context.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "odd/notes"), { recursive: true });
  await writeFile(join(root, "odd/main.tease"), "exit\n");
  await writeFile(join(root, "odd/latin1.tease"), Buffer.from([0x73, 0x61, 0x79, 0x20, 0xe9]));
  await writeFile(join(root, "odd/notes/Upper.TEASE"), "exit\n");
  const server = await listening(createPlaygroundServer({ packagesRoot: root }));
  closeAfter(context, server);
  const catalog = async () =>
    JSON.parse((await get(server, "/dev-package/odd/catalog.json")).body.toString("utf8"));

  const listed = await catalog();
  assert.deepEqual(
    listed.sources.map((file: { path: string }) => file.path),
    ["main.tease", "notes/Upper.TEASE"],
  );
  const latin1 =
    "The text of 'latin1.tease' uses a character encoding the Playroom cannot read. Save the file as UTF-8 in your text editor.";
  assert.deepEqual(listed.unreadable, [{ path: "latin1.tease", reason: latin1 }]);
  // The scanner does not judge package paths; compiling the project does. A file it could not read is a warning where
  // nothing names it, also when the rest compiles, and says that it never runs where no code that can run uses it
  // (#595).
  assert.deepEqual(
    compileWorkspaceProject(listed.sources, { unreadableFiles: listed.unreadable }).diagnostics.map(
      ({ path, code }) => [path, code],
    ),
    [
      ["notes/Upper.TEASE", "TSC009"],
      ["latin1.tease", "TSC011"],
    ],
  );
  const project = (main: string) => ({
    files: [{ path: "main.tease", source: main }],
    unreadableFiles: listed.unreadable,
  });
  const unused = (path: string, reason: string) =>
    `The code of '${path}' never runs, because no 'goto' or 'call' that can run starts the file. Remove the file, or start the file with a 'goto' or 'call' once the Playroom can read the file. ${reason}`;
  const clean = compilePlayerProject(project("exit"));
  assert.notEqual(clean.plan, null);
  assert.deepEqual(clean.diagnostics, [
    {
      path: "latin1.tease",
      line: 1,
      column: 1,
      severity: "warning",
      code: "TSV065",
      message: unused("latin1.tease", latin1),
    },
  ]);
  // Where a path or glob written out names it, the file is an error there, and the script cannot start.
  for (const main of ['goto "latin1.tease"', 'call "*.tease"\nexit']) {
    const failed = compilePlayerProject(project(main));
    assert.equal(failed.plan, null, main);
    assert.deepEqual(
      failed.diagnostics.map(({ path, line, column, severity, code, message }) => [
        path,
        line,
        column,
        severity,
        code,
        message,
      ]),
      [["main.tease", 1, main.indexOf('"') + 1, "error", "TSC011", latin1]],
      main,
    );
  }

  if (process.getuid?.() !== 0) {
    await writeFile(join(root, "odd/locked.tease"), "exit\n");
    await chmod(join(root, "odd/locked.tease"), 0o000);
    // A folder, though its name looks like a file's.
    const lockedFolder = join(root, "odd/rooms/locked.tease");
    await mkdir(lockedFolder, { recursive: true });
    await writeFile(join(lockedFolder, "b.tease"), "end\n");
    await chmod(lockedFolder, 0o000);
    // Removing the package needs the folder readable again.
    let locked;
    try {
      locked = await catalog();
    } finally {
      await chmod(lockedFolder, 0o700);
    }
    const folder =
      "The folder 'rooms/locked.tease' cannot be opened (EACCES). Check that the permissions of 'rooms/locked.tease' allow reading the folder.";
    assert.deepEqual(locked.unreadable, [
      { path: "rooms/locked.tease", folder: true, reason: folder },
      { path: "latin1.tease", reason: latin1 },
      {
        path: "locked.tease",
        reason:
          "'locked.tease' cannot be opened (EACCES). Check that the permissions of 'locked.tease' allow reading the file.",
      },
    ]);
    // A glob that may pick a file in that folder cannot leave it out silently; one that cannot reach into it picks as
    // before.
    const compiled = (main: string) =>
      compilePlayerProject({
        files: [
          { path: "main.tease", source: main },
          { path: "rooms/open.tease", source: 'say "open"\nend' },
        ],
        unreadableFiles: locked.unreadable,
      });
    // Where the script has an error, which code can run is not known.
    const warnings = [
      ["latin1.tease", "warning", "TSC011", latin1],
      ["locked.tease", "warning", "TSC011", locked.unreadable[2].reason],
    ];
    const reached = compiled('call "rooms/*/*.tease"\nexit');
    assert.equal(reached.plan, null);
    assert.deepEqual(
      reached.diagnostics.map(({ path, severity, code, message }) => [
        path,
        severity,
        code,
        message,
      ]),
      [...warnings, ["main.tease", "error", "TSC011", folder]],
    );
    const beside = compiled('call "rooms/*.tease"\nexit');
    assert.notEqual(beside.plan, null);
    assert.deepEqual(
      beside.diagnostics.map(({ path, severity, code, message }) => [
        path,
        severity,
        code,
        message,
      ]),
      [
        [
          "rooms/locked.tease",
          "warning",
          "TSV065",
          `No code that can run uses a file in the folder 'rooms/locked.tease'. Remove the folder, or use the files of 'rooms/locked.tease' once the Playroom can read the folder. ${folder}`,
        ],
        ["latin1.tease", "warning", "TSV065", unused("latin1.tease", latin1)],
        ["locked.tease", "warning", "TSV065", unused("locked.tease", locked.unreadable[2].reason)],
      ],
    );
  }
});

test("a playground serves one package folder or a root of packages, not both", () => {
  assert.throws(
    () => createPlaygroundServer({ packageRoot: packages, packagesRoot: packages }),
    /either one package folder or a root of packages/u,
  );
});

test("without a development package folder, its routes are absent", async (context) => {
  const server = await listening(createPlaygroundServer());
  closeAfter(context, server);
  assert.equal((await get(server, "/dev-package/catalog.json")).status, 404);
  assert.equal((await get(server, "/dev-package/files/room.jpg")).status, 404);
});
