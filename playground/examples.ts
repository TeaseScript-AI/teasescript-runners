export const PLAYGROUND_EXAMPLES = Object.freeze({
  basic: Object.freeze({ label: "Basic introduction", file: "basic.tease" }),
  main: Object.freeze({ label: "Runtime introduction", file: "main.tease" }),
  "control-flow": Object.freeze({
    label: "Control flow and deterministic random",
    file: "control-flow.tease",
  }),
  functions: Object.freeze({
    label: "Functions and serializable call frames",
    file: "functions.tease",
  }),
});

export type PlaygroundExampleName = keyof typeof PLAYGROUND_EXAMPLES;

export function isPlaygroundExampleName(value: string): value is PlaygroundExampleName {
  return Object.hasOwn(PLAYGROUND_EXAMPLES, value);
}

export function exampleUrl(name: PlaygroundExampleName): string {
  return `/examples/playground/${PLAYGROUND_EXAMPLES[name].file}`;
}
