import type { ProjectImageFile } from "../src/image-catalog.js";
import type { InstructionPlan } from "../src/plan/model.js";
import {
  compareProjectPaths,
  MAIN_FILE_PATH,
  readPackagePath,
  type UnreadablePackageFile,
} from "../src/project-paths.js";
import {
  exampleUrl,
  isPlaygroundExampleName,
  PLAYGROUND_EXAMPLES,
  type PlaygroundExampleName,
} from "./examples.js";
import {
  fetchDevelopmentPackage,
  loadDevelopmentPackage,
  type PackageCatalog,
} from "./package-catalog.js";
import {
  compileWorkspaceProject,
  compileWorkspaceSource,
  decodeWorkspaceSourceBytes,
  type WorkspaceResult,
} from "./workspace/controller.js";

const DRAFT_KEY = "teasescript-playground-draft-v1";
const elements = {
  source: requiredTextarea("source-code"),
  sourceLines: requiredElement("source-lines"),
  diagnostics: requiredElement("diagnostics"),
  instructionPlan: requiredElement("instruction-plan"),
  imagesPanel: requiredElement("images-panel"),
  imageCatalogStatus: requiredElement("image-catalog-status"),
  actionStatus: requiredElement("action-status"),
  loadedExampleName: requiredElement("loaded-example-name"),
  packageFileRow: requiredElement("package-file-row"),
  fileSelect: requiredSelect("file-select"),
  sourceRevision: requiredElement("source-revision"),
  exampleSelect: requiredSelect("example-select"),
  compile: requiredButton("compile"),
  reloadExample: requiredButton("reload-example"),
  importSource: requiredButton("import-source"),
  exportSource: requiredButton("export-source"),
  refreshWorkspace: requiredButton("refresh-workspace"),
  sourceFile: requiredFile("source-file"),
};

let sourceRevision = 0;
/** The source revision last compiled here, with or without a plan; `null` before that or after Refresh. */
let compiledRevision: number | null = null;
/** The images of the server's development package (#572), or `undefined` when it offers none. */
let images: readonly ProjectImageFile[] | undefined;
/** The package of the server's package root that `?package=` opened (#570), or `null` for its single package folder. */
const packageId = new URLSearchParams(window.location.search).get("package");
/**
 * The files of that package by path, `main.tease` first, while the workspace holds it; edits stay in this page. `null`
 * while the workspace holds one source.
 */
let packageFiles: Map<string, string> | null = null;
/** The files and folders of that package that the server could not read, which compiling it reports. */
let unreadableFiles: readonly UnreadablePackageFile[] = [];
/** The paths of its sounds and videos. */
let media: readonly string[] = [];
/** The package file the source editor shows. */
let activePath = MAIN_FILE_PATH;
let plan: InstructionPlan | null = null;
let currentExample: PlaygroundExampleName = "main";
/**
 * The workspace loads begun. One that reads a file or a response applies only if no other began after it, and the page's
 * initial load is skipped once any load has begun or the source was edited, so a slow load never replaces what was
 * chosen meanwhile.
 */
let loads = 0;

for (const [name, example] of Object.entries(PLAYGROUND_EXAMPLES)) {
  const option = document.createElement("option");
  option.value = name;
  option.textContent = example.label;
  elements.exampleSelect.append(option);
}
elements.exampleSelect.value = currentExample;
elements.compile.addEventListener("click", compileCurrentSource);
elements.reloadExample.addEventListener("click", () => {
  void reloadExample();
});
elements.importSource.addEventListener("click", () => {
  elements.sourceFile.click();
});
elements.sourceFile.addEventListener("change", () => {
  void importSource();
});
elements.exportSource.addEventListener("click", exportSource);
elements.refreshWorkspace.addEventListener("click", () => {
  void refreshAutomationWorkspace();
});
elements.exampleSelect.addEventListener("change", () => {
  if (isPlaygroundExampleName(elements.exampleSelect.value)) {
    currentExample = elements.exampleSelect.value;
    void reloadExample();
  }
});
elements.fileSelect.addEventListener("change", () => {
  showPackageFile(elements.fileSelect.value);
});
elements.source.addEventListener("input", () => {
  if (packageFiles !== null) packageFiles.set(activePath, elements.source.value);
  sourceEdited(packageFiles === null);
});
elements.source.addEventListener("scroll", () => {
  elements.sourceLines.scrollTop = elements.source.scrollTop;
});
void (packageId === null ? loadPackageFolder().then(loadInitialSource) : openPackage(packageId));

/** Offers the images of the server's development package folder to tag queries. */
async function loadPackageFolder(): Promise<void> {
  try {
    const catalog = await fetchDevelopmentPackage(null);
    // Without the folder, tag queries search no images.
    if (catalog !== null) showCatalog(catalog, "the server's development package folder");
  } catch (error) {
    elements.imagesPanel.hidden = false;
    elements.imageCatalogStatus.textContent = errorMessage(error);
  }
}

/** Opens a package of the server's package root as the workspace project, at its `main.tease` (#570). */
async function openPackage(id: string): Promise<void> {
  const load = ++loads;
  const label = `Package ${id}`;
  setActionStatus(`Loading ${label}…`);
  let catalog: PackageCatalog;
  try {
    catalog = await loadDevelopmentPackage(id);
  } catch (error) {
    if (load === loads) replaceSource("", errorMessage(error), label, false);
    return;
  }
  if (load !== loads) return;
  showCatalog(catalog, `package ${id}`);
  const files = catalog.sources
    .map(({ path, source }) => ({ path, name: readPackagePath(path).name, source }))
    .sort((left, right) => compareProjectPaths(left.name, right.name));
  replaceSource("", "Package loaded.", label, false);
  packageFiles = new Map(files.map((file) => [file.path, file.source]));
  unreadableFiles = catalog.unreadable;
  media = catalog.media;
  elements.fileSelect.replaceChildren(
    ...files.map((file) => {
      const option = document.createElement("option");
      option.value = file.path;
      option.textContent = file.name;
      return option;
    }),
  );
  elements.packageFileRow.hidden = false;
  showPackageFile(files[0]?.path ?? MAIN_FILE_PATH);
  compileCurrentSource();
}

function showCatalog(catalog: PackageCatalog, source: string): void {
  images = catalog.images;
  elements.imagesPanel.hidden = false;
  elements.imageCatalogStatus.textContent = [
    `${catalog.images.length} images from ${source}.`,
    ...catalog.unreadable.map((file) => file.reason),
  ].join("\n");
}

/** Shows a file of the open package in the source editor; the project and its plan stay as they are. */
function showPackageFile(path: string): void {
  if (packageFiles === null) return;
  activePath = path;
  elements.fileSelect.value = path;
  elements.source.value = packageFiles.get(path) ?? "";
  elements.source.scrollTop = 0;
  renderSourceLines();
}

async function loadInitialSource(): Promise<void> {
  if (loads > 0 || sourceRevision > 0) return;
  const draft = safeStorageGet(DRAFT_KEY);
  if (draft !== null) {
    replaceSource(
      draft,
      "Local draft restored; compile it to create a current plan.",
      "Local draft",
    );
    return;
  }
  await reloadExample();
}

async function reloadExample(): Promise<void> {
  const load = ++loads;
  const example = currentExample;
  setActionStatus(`Loading ${PLAYGROUND_EXAMPLES[example].label}…`);
  try {
    const response = await fetch(exampleUrl(example), { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Example request failed with HTTP ${response.status}.`);
    }
    const text = await response.text();
    if (load !== loads) return;
    replaceSource(text, "Repository example loaded.", PLAYGROUND_EXAMPLES[example].label, false);
    safeStorageRemove(DRAFT_KEY);
    compileCurrentSource();
  } catch (error) {
    if (load === loads) setActionStatus(errorMessage(error));
  }
}

/** Replaces the workspace with one source, which closes an open package. */
function replaceSource(value: string, message: string, label: string, saveDraft = true): void {
  packageFiles = null;
  activePath = MAIN_FILE_PATH;
  elements.packageFileRow.hidden = true;
  elements.source.value = value;
  elements.loadedExampleName.textContent = label;
  sourceEdited(saveDraft);
  setActionStatus(message);
}

function sourceEdited(saveDraft = true): void {
  sourceRevision += 1;
  plan = null;
  compiledRevision = null;
  if (saveDraft) {
    safeStorageSet(DRAFT_KEY, elements.source.value);
  }
  renderState();
  renderSourceLines();
}

function compileCurrentSource(): void {
  try {
    const options = images === undefined ? {} : { images };
    const result =
      packageFiles === null
        ? compileWorkspaceSource(elements.source.value, options)
        : compileWorkspaceProject(
            [...packageFiles].map(([path, source]) => ({ path, source })),
            { ...options, media, unreadableFiles },
          );
    compiledRevision = sourceRevision;
    applyResult(result);
    setActionStatus(result.plan === null ? "Compilation has errors." : "Compiled current source.");
  } catch (error) {
    setActionStatus(errorMessage(error));
  }
}

function applyResult(result: WorkspaceResult): void {
  plan = result.plan;
  renderDiagnostics(result.diagnostics);
  renderState();
}

function planIsCurrent(): boolean {
  return plan !== null && compiledRevision === sourceRevision;
}

async function importSource(): Promise<void> {
  const file = elements.sourceFile.files?.[0];
  elements.sourceFile.value = "";
  if (file === undefined) {
    return;
  }
  if (!file.name.toLowerCase().endsWith(".tease")) {
    setActionStatus("Import requires one .tease file.");
    return;
  }
  const load = ++loads;
  try {
    const text = decodeWorkspaceSourceBytes(await file.arrayBuffer());
    if (load !== loads) return;
    replaceSource(text, "Local file loaded; compile it to create a plan.", file.name);
  } catch (error) {
    if (load === loads) setActionStatus(`Import failed: ${errorMessage(error)}`);
  }
}

function exportSource(): void {
  const name =
    packageFiles === null
      ? "teasescript-workspace.tease"
      : (activePath.split("/").at(-1) ?? activePath);
  const blob = new Blob([elements.source.value], { type: "text/plain;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  URL.revokeObjectURL(link.href);
  setActionStatus(`Source exported as ${name}.`);
}

async function refreshAutomationWorkspace(): Promise<void> {
  const load = ++loads;
  try {
    const response = await fetch("/api/workspace", { cache: "no-store" });
    if (!response.ok) {
      throw new Error(`Automation workspace request failed with HTTP ${response.status}.`);
    }

    /* EVIDENCE: boundary: this same-origin development server returns workspaceView; results are display-only until recompilation. */
    const data = (await response.json()) as {
      source: string;
      resultRevision: number | null;
      result: WorkspaceResult | null;
    };
    if (load !== loads) return;
    replaceSource(
      data.source,
      "Automation source loaded; compile it to create a current plan.",
      "Automation workspace",
    );
    if (data.result !== null) {
      applyResult(data.result);
      compiledRevision = null;
      renderState();
      setActionStatus(
        `Automation result revision ${data.resultRevision ?? "unknown"} is displayed as view-only; compile to make the plan current.`,
      );
    }
  } catch (error) {
    if (load === loads) setActionStatus(errorMessage(error));
  }
}

function renderDiagnostics(
  diagnostics: readonly {
    path: string;
    name: string;
    code: string;
    message: string;
    line: number;
    column: number;
    length: number;
  }[],
): void {
  elements.diagnostics.replaceChildren();
  if (diagnostics.length === 0) {
    const item = document.createElement("li");
    item.className = "diagnostic-ok";
    item.textContent = "No parser or semantic diagnostics.";
    elements.diagnostics.append(item);
    return;
  }

  for (const diagnostic of diagnostics) {
    const button = document.createElement("button");
    button.className = "diagnostic-button";
    button.textContent = `${diagnostic.code} ${diagnostic.name} (${diagnostic.line}:${diagnostic.column}) ${diagnostic.message}`;
    button.addEventListener("click", () => {
      // A diagnostic of another package file opens that file; one of an image has no source position.
      if (packageFiles?.has(diagnostic.path) === true) showPackageFile(diagnostic.path);
      if (diagnostic.path !== activePath) return;
      const start = offsetAt(elements.source.value, diagnostic.line, diagnostic.column);
      elements.source.focus();
      elements.source.setSelectionRange(start, start + Math.max(1, diagnostic.length));
    });
    const item = document.createElement("li");
    item.append(button);
    elements.diagnostics.append(item);
  }
}

function renderState(): void {
  elements.instructionPlan.textContent = prettyJson(plan);
  elements.sourceRevision.textContent = `Source revision ${sourceRevision}; ${
    compiledRevision !== sourceRevision
      ? "plan is stale or uncompiled"
      : planIsCurrent()
        ? `plan revision ${compiledRevision} is current`
        : "compiled with errors, no plan"
  }.`;
}

function renderSourceLines(): void {
  const lineCount = elements.source.value.split("\n").length;
  elements.sourceLines.textContent = Array.from({ length: lineCount }, (_, index) =>
    String(index + 1),
  ).join("\n");
  elements.sourceLines.scrollTop = elements.source.scrollTop;
}

function offsetAt(source: string, line: number, column: number): number {
  const lines = source.split("\n");
  const prefixLength = lines
    .slice(0, line - 1)
    .reduce((total, value) => total + value.length + 1, 0);
  return prefixLength + column - 1;
}
function safeStorageGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    setActionStatus("Local draft persistence is unavailable in this browser.");
    return null;
  }
}

function safeStorageSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    setActionStatus("Local draft could not be saved in this browser.");
  }
}

function safeStorageRemove(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    setActionStatus("Local draft could not be cleared in this browser.");
  }
}
function setActionStatus(message: string): void {
  elements.actionStatus.textContent = message;
}

function prettyJson(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? "null";
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function requiredElement(id: string): HTMLElement {
  const element = document.getElementById(id);
  if (element === null) {
    throw new Error(`Missing playground element #${id}.`);
  }
  return element;
}

function requiredButton(id: string): HTMLButtonElement {
  const element = requiredElement(id);
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error(`Playground element #${id} is not a button.`);
  }
  return element;
}

function requiredSelect(id: string): HTMLSelectElement {
  const element = requiredElement(id);
  if (!(element instanceof HTMLSelectElement)) {
    throw new Error(`Playground element #${id} is not a select.`);
  }
  return element;
}

function requiredTextarea(id: string): HTMLTextAreaElement {
  const element = requiredElement(id);
  if (!(element instanceof HTMLTextAreaElement)) {
    throw new Error(`Playground element #${id} is not a textarea.`);
  }
  return element;
}

function requiredFile(id: string): HTMLInputElement {
  const element = requiredElement(id);
  if (!(element instanceof HTMLInputElement) || element.type !== "file") {
    throw new Error(`Playground element #${id} is not a file input.`);
  }
  return element;
}
