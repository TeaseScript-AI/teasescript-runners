import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { ts } from "ts-morph";
import { parse as parseSfc, type SFCTemplateBlock } from "vue/compiler-sfc";

/*
 * long-comment -- the check's contract: what it reads, refuses and lets pass unread, which its tables cannot show
 *
 * The owner's rule that a dialog's buttons stand in `DialogActions.vue` (docs/ui/PLAYROOM-UI.md "Follow the approved
 * Playroom screens"). The check catches a button written the way the Playroom writes one, in the templates under
 * player/vue/src. It is no proof that a dialog shows no other button: the UI design review, which holds every screen's
 * pictures against the rule, guards what passes unread here.
 *
 * It reads each `DialogContent`, through the Playroom's own components and their slots, where each shows; every branch
 * of a condition, all a slot is given and its fallback count as shown. A button is a `Button`, a `<button>`, an input
 * with a button's `type`, a `role="button"`, or a trigger without a plain `as-child`. It belongs in the default slot of
 * `DialogActions`, unless it is an icon `Button` or named in `OUTSIDE` or `KNOWN`.
 *
 * It reports "the check cannot read this form" for cases such as a renamed component, a `<dialog>` or Reka's own
 * `DialogContent`. Outside a dialog it holds a bound `role`, and a component chosen at run time that is given elements,
 * against `READ`. In a dialog it also rejects forms such as a bound input `type`, a `role` or `type` handed to one of
 * the Playroom's own components, a spread on a `<div>`, `v-html`, or `@click` on a plain `<span>`; the exceptions
 * below apply.
 *
 * It lets pass unread:
 * - a control made by a bound listener or property (`:onClick`, `:innerHTML`) or an attribute in capitals (`TYPE`);
 * - what is given to a part it lets stand: the attributes of `DialogContent`, `DialogActions`, a button and a part in
 *   `CONTROLS`, all that is inside a button or such a part, and what stands in the row;
 * - a new use of a form in a file that `READ` names for it;
 * - what a script adds, a spread outside a dialog, what the shared parts hold themselves (a dialog's own X), where
 *   `DialogActions` stands in its dialog, and a sheet, menu or popover, which is no dialog.
 */

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const SOURCE = join(ROOT, "player/vue/src");
const DOCUMENT = join(ROOT, "docs/ui/PLAYROOM-UI.md");
const ACTIONS = "components/DialogActions.vue";
const SHARED = "components/ui/";
const CONTENT = "components/ui/dialog/DialogContent.vue";
const UNREAD = "the check cannot read this form";

const SETTINGS = "Playroom Settings' Export…, Import… and Clear";

/** The buttons that stand outside the row, by file and button, with the document's words that name each. */
const OUTSIDE: Readonly<Record<string, string>> = {
  "interaction/ImportTextDialog.vue data-import-text-paste":
    "the Import text dialog's four buttons",
  "interaction/ImportTextDialog.vue data-import-text-load": "the Import text dialog's four buttons",
  "interaction/ImportTextDialog.vue data-import-text-cancel":
    "the Import text dialog's four buttons",
  "interaction/ImportTextDialog.vue data-import-text-import":
    "the Import text dialog's four buttons",
  "interaction/LockDialog.vue data-unlock-age-copy": "Unlock's Copy and Download beside its key",
  "interaction/LockDialog.vue data-unlock-age-download":
    "Unlock's Copy and Download beside its key",
  "interaction/LockDialog.vue data-unlock-retry": "Unlock's Try again",
  "shell/SavedDataExport.vue data-export-all": "Export's Select all and Select none",
  "shell/SavedDataExport.vue data-export-none": "Export's Select all and Select none",
  "shell/SavedDataImport.vue data-import-choose": "Import's Choose file…",
  "debug/random/RandomDrawPicker.vue data-random-draw-outcome": "the Random draw dialog's outcomes",
  "shell/PlayerToolsShell.vue data-export-saved-data": SETTINGS,
  "shell/PlayerToolsShell.vue data-import-saved-data": SETTINGS,
  "shell/PlayerToolsShell.vue data-clear-saved-data": SETTINGS,
  "shell/SavedDataExport.vue data-export-saved-data": SETTINGS,
  "shell/SavedDataImport.vue data-import-saved-data": SETTINGS,
};

/** The buttons outside the row that the document does not allow, each under the issue that settles it. */
const KNOWN: Readonly<Record<string, string>> = {
  "start-and-end/SessionEndDialog.vue data-session-end-send": "#8962",
};

/** Forms outside a dialog that a person has read, by file and form, with what they show: no dialog. */
const READ: Readonly<Record<string, string>> = {
  "shell/PlayerToolsShell.vue <component>": "the tools' sheet or sidebar",
  "transcript/Transcript.vue <article> role": "a list item, or none",
  "transcript/TranscriptMarkup.vue <component>": "a quote or a paragraph, and a list",
};

/** The elements a dialog may hold that are no button; a field takes a press itself. */
const ELEMENTS = new Set(
  "br code div em fieldset form h2 h3 img label legend li mark ol p path pre section span strong svg template ul wbr".split(
    " ",
  ),
);
const FIELDS = new Set(["input", "option", "select", "textarea"]);
const ROLES = new Set(["alert", "group", "region", "separator", "status"]);
const BUTTON_TYPES = new Set(["button", "image", "reset", "submit"]);
const DIRECTIVES = new Set("bind else else-if for if model on show slot".split(" "));
const PRESS = /^(?:click|dblclick|(?:mouse|pointer)(?:down|up)|touch(?:start|end))$/u;
/** Vue's own components, which show what they are given; none stands in a dialog. */
const BUILT_IN = new Set(["KeepAlive", "Suspense", "Teleport", "Transition", "TransitionGroup"]);
/** What a script builds elements with; `*` is all of Vue under one name. */
const RENDERERS = new Set(["*", "cloneVNode", "createVNode", "defineComponent", "h", "render"]);

/** Shared parts that are a control by their form: they unfold, switch, choose or take text. */
const CONTROLS = new Set([
  "Checkbox",
  "CollapsibleDisclosure",
  "CollapsibleTrigger",
  "RadioGroupItem",
  "Switch",
  "TabsTrigger",
  "Textarea",
  "Toggle",
]);
/** Shared parts that are no button and show what they are given. */
const CONTAINERS = new Set([
  "Alert",
  "AlertDescription",
  "Badge",
  "Collapsible",
  "CollapsibleContent",
  "Dialog",
  "DialogDescription",
  "DialogHeader",
  "DialogTitle",
  "RadioGroupRoot",
  "ScrollArea",
  "Tabs",
  "TabsContent",
  "TabsList",
  "Tooltip",
  "TooltipContent",
]);
/** Shared parts that are a button themselves, or with `as-child` make one of what they are given. */
const TRIGGERS = new Set(["DialogClose", "DialogTrigger", "TooltipTrigger"]);

type Parent = NonNullable<SFCTemplateBlock["ast"]>;
type Element = Extract<Parent["children"][number], { readonly tag: string }>;

const elements = (parent: Pick<Parent, "children">): Element[] =>
  parent.children.filter((node): node is Element => "tag" in node);

/** A static attribute's value, "" for one without; `null` where it is bound, `undefined` where it is absent. */
function attribute(element: Element, name: string): string | null | undefined {
  let value: string | undefined;
  for (const prop of element.props) {
    if (!("modifiers" in prop)) {
      if (prop.name === name) value = prop.value?.content ?? "";
    } else if (prop.name === "bind" && argument(prop) === name) return null;
  }
  return value;
}

type Directive = Extract<Element["props"][number], { readonly modifiers: unknown }>;

/** A directive's argument, `null` where it is computed, `undefined` where there is none. */
function argument({ arg }: Directive): string | null | undefined {
  if (!arg) return undefined;
  return "isStatic" in arg && arg.isStatic ? arg.content : null;
}

/** What names a button in its file: its first own `data-` attribute, else its label, else its text. */
function buttonName(element: Element): string {
  for (const prop of element.props)
    if (!("modifiers" in prop) && /^data-(?!slot$|button$|variant$)/u.test(prop.name))
      return prop.value?.content ? `${prop.name}="${prop.value.content}"` : prop.name;
  const label = attribute(element, "aria-label");
  return label ? label : element.loc.source.replace(/<[^>]*>|\s+/gu, " ").trim();
}

/** What a tag is: an element, a component of Vue's own, one named at run time, a shared or package part, or our own. */
type Part =
  | { readonly kind: "element" | "built-in" | "computed" }
  | { readonly kind: "shared" | "package"; readonly from: string; readonly name: string }
  | { readonly kind: "own"; readonly file: string };

interface Component {
  readonly template: Pick<Parent, "children">;
  readonly imports: ReadonlyMap<string, Part>;
}

/** A template as one mount shows it: its file, what its slots are given, and the mounts it is in, each with its place. */
interface Mount {
  readonly file: string;
  readonly slots: ReadonlyMap<string, { readonly given: readonly Element[]; readonly by: Mount }>;
  readonly within: readonly string[];
}

/** Where an element shows: outside any dialog, in a dialog, or in a dialog's button row. */
type Place = "page" | "dialog" | "row";

/** A slot whose name only the running page knows, which every outlet may show. */
const ANY_SLOT = "*";

const isDialogContent = (part: Part) =>
  (part.kind === "shared" || part.kind === "package") && part.name.includes("DialogContent");

/** The Playroom's `.vue` files, by path under its source folder. */
function playroomFiles(): Map<string, string> {
  return new Map(
    readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".vue"))
      .map((file) => [file, readFileSync(join(SOURCE, file), "utf8")]),
  );
}

/** What `name`, imported by `file` from `module`, is; `name` is "default" for a default import. */
function imported(file: string, module: string, name: string): Part {
  if (!module.startsWith("@/") && !module.startsWith("."))
    return { kind: "package", from: module, name };
  const path = module.startsWith("@/") ? join(module.slice(2)) : join(dirname(file), module);
  if (path === ACTIONS || !path.startsWith(SHARED)) return { kind: "own", file: path };
  return { kind: "shared", from: path, name: name === "default" ? basename(path, ".vue") : name };
}

/** What each slot of `element`'s component is given. */
function slotsGiven(element: Element, by: Mount): Mount["slots"] {
  const slotOf = (node: Element) => {
    const slot = node.props.find(
      (prop): prop is Directive => "modifiers" in prop && prop.name === "slot",
    );
    const name = slot && argument(slot);
    return name === null ? ANY_SLOT : name;
  };
  const slots = new Map<string, { given: Element[]; by: Mount }>();
  for (const child of elements(element)) {
    const name = slotOf(child) ?? slotOf(element) ?? "default";
    const entry = slots.get(name) ?? { given: [], by };
    entry.given.push(child);
    slots.set(name, entry);
  }
  return slots;
}

/** The buttons that `files` show in a dialog outside its row, and the forms of `READ` they use, each by file. */
function readDialogs(files: ReadonlyMap<string, string>) {
  const parsed = new Map<string, Component>();
  const component = (file: string): Component => {
    const known = parsed.get(file);
    if (known) return known;
    const { descriptor, errors } = parseSfc(files.get(file)!, { filename: file });
    assert.deepEqual(errors, [], file);
    assert.ok(descriptor.template?.ast, `${file}: ${UNREAD} (no template)`);
    const imports = new Map<string, Part>();
    for (const block of [descriptor.script, descriptor.scriptSetup]) {
      const script = ts.createSourceFile("script.ts", block?.content ?? "", ts.ScriptTarget.Latest);
      for (const statement of script.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
          continue;
        const module = statement.moduleSpecifier.text;
        const { name, namedBindings } = statement.importClause ?? {};
        if (name) imports.set(name.text, imported(file, module, "default"));
        if (namedBindings && ts.isNamespaceImport(namedBindings))
          imports.set(namedBindings.name.text, imported(file, module, "*"));
        if (namedBindings && ts.isNamedImports(namedBindings))
          for (const binding of namedBindings.elements)
            imports.set(
              binding.name.text,
              imported(file, module, (binding.propertyName ?? binding.name).text),
            );
      }
    }
    const result = { template: descriptor.template.ast, imports };
    parsed.set(file, result);
    return result;
  };
  /** Whether a script makes elements itself, which its template does not show. */
  const renders = (file: string) =>
    [...component(file).imports.values()].some(
      (part) => part.kind === "package" && part.from === "vue" && RENDERERS.has(part.name),
    );
  const ownName = (part: Part) =>
    part.kind === "own" ? basename(part.file, ".vue") : "name" in part ? part.name : undefined;
  /** What `element` is, `undefined` for a component not used under its own name from its own file. */
  const partOf = ({ tag, tagType }: Element, file: string): Part | undefined => {
    // Vue's parser has told a component (1) from an element.
    if (tagType !== 1) return { kind: "element" };
    if (tag === "component") return { kind: "computed" };
    const part = component(file).imports.get(tag);
    if (!part && BUILT_IN.has(tag)) return { kind: "built-in" };
    if (!part) return tag === basename(file, ".vue") ? { kind: "own", file } : undefined;
    if (ownName(part) !== tag) return undefined;
    return part.kind !== "own" || part.file === ACTIONS || files.has(part.file) ? part : undefined;
  };

  /** Each button found, by its place in the source, since many files show one component. */
  const found = new Map<string, string>();
  const read = new Set<string>();

  function visitAll(shown: readonly Element[], mount: Mount, place: Place) {
    for (const element of shown) visit(element, mount, place);
  }

  /** Whether `element` in a dialog is a button, whose place the rule decides. */
  function isButton(element: Element, part: Part): boolean {
    const name = ownName(part);
    const field = part.kind === "element" ? element.tag === "input" : name === "Input";
    const type = field ? attribute(element, "type") : undefined;
    return (
      attribute(element, "role")?.trim().toLowerCase() === "button" ||
      BUTTON_TYPES.has(type?.trim().toLowerCase() ?? "") ||
      (part.kind === "element" && element.tag === "button") ||
      (part.kind !== "own" && name === "Button") ||
      (part.kind !== "own" && TRIGGERS.has(name ?? "") && attribute(element, "as-child") !== "")
    );
  }

  /** Why the check cannot tell what `element` in a dialog is or does, `undefined` where it can. */
  function unreadIn(element: Element, part: Part): string | undefined {
    const name = ownName(part) ?? element.tag;
    const field = part.kind === "element" ? FIELDS.has(name) : name === "Input";
    if (part.kind === "computed" || part.kind === "built-in")
      return "a component named at run time";
    if (part.kind === "element" && !field && !ELEMENTS.has(name)) return "no element of ELEMENTS";
    if (part.kind === "own" && renders(part.file)) return "its script makes elements";
    const icon = part.kind === "package" && part.from === "@lucide/vue";
    if (part.kind === "package" && !icon && part.from !== "reka-ui")
      return "another package's part";
    if (part.kind === "shared" || part.kind === "package")
      if (!field && !icon && !TRIGGERS.has(name) && !CONTAINERS.has(name))
        return "a shared part without a kind";
    const role = attribute(element, "role");
    if (role === null || (role !== undefined && !ROLES.has(role))) return "its role";
    if (part.kind === "own" && role !== undefined) return "a role handed to a component";
    if (field && attribute(element, "type") === null) return "a bound type";
    if (part.kind === "own" && attribute(element, "type") !== undefined)
      return "a type handed to a component";
    if (attribute(element, "as") !== undefined) return "as";
    for (const prop of element.props) {
      if (!("modifiers" in prop)) continue;
      if (!DIRECTIVES.has(prop.name)) return `v-${prop.name}`;
      if (prop.name !== "bind" && prop.name !== "on") continue;
      const arg = argument(prop);
      if (!arg) return `v-${prop.name} without a written name`;
      const pressed =
        PRESS.test(arg) || (arg.startsWith("key") && attribute(element, "tabindex") !== undefined);
      if (prop.name === "on" && pressed && !field && role !== "separator")
        return `@${arg} on what is no button`;
    }
    return undefined;
  }

  function visit(element: Element, mount: Mount, place: Place) {
    const { file, slots, within } = mount;
    const at = `${file}:${element.loc.start.offset}`;
    const refuse = (why: string) =>
      assert.fail(`${file}:${element.loc.start.line} <${element.tag}>: ${UNREAD} (${why})`);
    const readByHand = (form: string, why: string) => {
      const name = `${file} <${element.tag}>${form}`;
      if (READ[name] === undefined || place !== "page") return refuse(why);
      read.add(name);
    };
    const children = elements(element);
    if (element.tag === "slot") {
      const name = attribute(element, "name");
      const names = name === null ? [...slots.keys()] : [name ?? "default", ANY_SLOT];
      for (const { given, by } of names.flatMap((slot) => slots.get(slot) ?? []))
        visitAll(given, by, place);
      return visitAll(children, mount, place);
    }
    const part = partOf(element, file) ?? refuse("no component under its own name");
    const role = attribute(element, "role");
    if (part.kind === "shared" && part.from === CONTENT) return visitAll(children, mount, "dialog");
    if (
      (part.kind === "element" && element.tag === "dialog") ||
      role?.toLowerCase().includes("dialog") ||
      isDialogContent(part)
    )
      refuse("a dialog without DialogContent.vue");
    if (part.kind === "shared" && part.from.startsWith(`${SHARED}dialog/`))
      if (!CONTAINERS.has(part.name) && !TRIGGERS.has(part.name)) refuse("a new dialog part");
    if (part.kind === "own" && part.file === ACTIONS) {
      for (const [slot, { given }] of slotsGiven(element, mount))
        visitAll(given, mount, slot === "default" ? "row" : "dialog");
      return;
    }
    if (place === "dialog") {
      if (isButton(element, part)) {
        const icon = part.kind === "shared" && attribute(element, "size")?.startsWith("icon");
        if (!icon) found.set(at, `${file} ${buttonName(element)}`);
        return;
      }
      const known = part.kind === "shared" || (part.kind === "package" && part.from === "reka-ui");
      if (known && CONTROLS.has(part.name)) return;
      const why = unreadIn(element, part);
      if (why !== undefined) refuse(why);
    } else {
      if (role === null) readByHand(" role", "a bound role can make it a dialog");
      if (part.kind === "computed" && children.length > 0)
        readByHand("", "a component named at run time can be a dialog");
    }
    if (part.kind !== "own") return visitAll(children, mount, place);
    // A component can show itself: each round can move what one slot is given to another, and no round shows more.
    const step = `${at} ${place}`;
    const given = slotsGiven(element, mount);
    if (within.filter((outer) => outer === step).length > given.size) return;
    visitAll(
      elements(component(part.file).template),
      { file: part.file, slots: given, within: [...within, step] },
      place,
    );
  }

  for (const file of files.keys()) {
    if (file.startsWith(SHARED)) {
      if (!/\/(?:dialog|sheet)\//u.test(file))
        assert.ok(!files.get(file)!.includes("Dialog"), `${file}: ${UNREAD} (a new dialog part)`);
      continue;
    }
    const { template, imports } = component(file);
    const written = files.get(file)!;
    for (const [name, part] of imports)
      if (isDialogContent(part)) {
        assert.ok(written.includes(`<${name}`), `${file}: ${UNREAD} (no <${name}> for its import)`);
        assert.ok(!renders(file), `${file}: ${UNREAD} (its script makes elements)`);
      }
    visitAll(elements(template), { file, slots: new Map(), within: [] }, "page");
  }
  return { outside: [...found.values()].sort(), read: [...read].sort() };
}

test("a dialog's buttons stand in its button row, but those PLAYROOM-UI.md names", () => {
  const { outside, read } = readDialogs(playroomFiles());
  assert.deepEqual(read, Object.keys(READ).sort(), "a row of READ names a form that is gone");
  assert.deepEqual(
    outside,
    [...Object.keys(OUTSIDE), ...Object.keys(KNOWN)].sort(),
    "Put a dialog's button in DialogActions.vue; an exception is first a line in docs/ui/PLAYROOM-UI.md",
  );
  const rule = /^A dialog's buttons stand in [^]*?\n\n/mu.exec(readFileSync(DOCUMENT, "utf8"))?.[0];
  const words = rule?.replace(/\s+/gu, " ") ?? "";
  assert.deepEqual(
    Object.values(OUTSIDE).filter((name) => !words.includes(name)),
    [],
    "docs/ui/PLAYROOM-UI.md does not name these exceptions",
  );
});

const BUTTON = 'import { Button } from "@/components/ui/button";';
const DIALOG = `import Dialog from "@/components/ui/dialog/Dialog.vue";
import DialogContent from "@/components/ui/dialog/DialogContent.vue";
import DialogActions from "@/components/DialogActions.vue";`;
const vue = (script: string, template: string) =>
  `<script setup lang="ts">\n${script}\n</script>\n<template>${template}</template>`;
const dialog = (script: string, body: string) =>
  vue(`${DIALOG}\n${script}`, `<Dialog><DialogContent>${body}</DialogContent></Dialog>`);
const PART = 'import Part from "./Part.vue";';
const CARD = 'import Card from "@/components/ui/card/Card.vue";';

test("the check finds a button halfway a dialog (#8962's prototype), through a component or a slot", () => {
  const files = new Map([
    ["stop/CopyReport.vue", vue(BUTTON, "<Button data-copy-report>Copy report</Button>")],
    [
      "stop/SessionErrorDialog.vue",
      dialog(
        `import CopyReport from "./CopyReport.vue";\n${BUTTON}`,
        `<div class="flex"><CopyReport /><Button disabled>Send report</Button></div>
        <DialogActions>
          <template #status><Button>Retry</Button></template>
          <Button>Close</Button>
        </DialogActions>`,
      ),
    ],
    [
      "wrap/ReportDialog.vue",
      dialog(
        BUTTON,
        `<slot /><slot name="note"><Button>Reload</Button></slot>
        <DialogActions><slot name="actions" /></DialogActions>`,
      ),
    ],
    [
      "wrap/Report.vue",
      vue(
        `import ReportDialog from "./ReportDialog.vue";\n${BUTTON}`,
        `<ReportDialog>
          <Button v-if="failed">Copy log</Button>
          <template v-if="busy" #note><p>Sending…</p></template>
          <template #actions><Button>Close</Button></template>
        </ReportDialog>`,
      ),
    ],
  ]);
  assert.deepEqual(readDialogs(files).outside, [
    "stop/CopyReport.vue data-copy-report",
    "stop/SessionErrorDialog.vue Retry",
    "stop/SessionErrorDialog.vue Send report",
    "wrap/Report.vue Copy log",
    "wrap/ReportDialog.vue Reload",
  ]);
});

test("each form the check refuses fails with its reason", () => {
  const content = '"@/components/ui/dialog/DialogContent.vue"';
  const name = "no component under its own name";
  const noContent = "a dialog without DialogContent.vue";
  // Each form with the reason it is refused for, so that no other fault passes for it.
  const forms: readonly (readonly [why: string, template: string])[] = [
    [name, vue(`import Modal from ${content};`, "<Modal>x</Modal>")],
    ["no <dialogContent>", vue(`import dialogContent from ${content};`, "<dialog-content />")],
    [name, vue('import * as Reka from "reka-ui";', "<Reka.DialogContent />")],
    [noContent, vue('import { DialogContent } from "reka-ui";', "<DialogContent />")],
    [noContent, vue("", "<dialog>x</dialog>")],
    [noContent, vue("", '<div role="alertdialog">x</div>')],
    [
      noContent,
      vue(
        'import AlertDialogContent from "@/components/ui/alert-dialog/AlertDialogContent.vue";',
        "<AlertDialogContent>x</AlertDialogContent>",
      ),
    ],
    ["a component named at run time", vue("", '<component :is="shown"><p>x</p></component>')],
    ["a component named at run time", dialog("", '<component :is="shown" />')],
    ["another package's part", dialog('import { Switch } from "other-ui";', "<Switch />")],
    ["a shared part without a kind", dialog(CARD, "<Card>x</Card>")],
    ["no element of ELEMENTS", dialog("", '<a href="#">Send</a>')],
    ["its role", dialog("", '<div :role="role" />')],
    ["a role handed to a component", dialog(PART, '<Part role="status" />')],
    ["a bound type", dialog("", '<input :type="type" />')],
    ["a type handed to a component", dialog(PART, '<Part type="submit" />')],
    ["as)", dialog(PART, '<Part as="button" />')],
    ["v-bind without a written name", dialog("", '<div v-bind="attributes" />')],
    ["v-html", dialog("", '<div v-html="markup" />')],
    ["@click on what is no button", dialog("", '<div @click="send">Send</div>')],
    ["@click on what is no button", dialog(PART, '<Part @click="send" />')],
    ["its script makes elements", dialog('import Made from "./Made.vue";', "<Made />")],
  ];
  for (const [why, template] of forms) {
    const files = new Map([
      ["Form.vue", template],
      ["Part.vue", vue("", "<div />")],
      ["Made.vue", vue('import { h } from "vue";', "<div />")],
    ]);
    assert.throws(
      () => readDialogs(files),
      (error: Error) => error.message.includes(`the check cannot read this form (${why}`),
      template,
    );
  }
});
