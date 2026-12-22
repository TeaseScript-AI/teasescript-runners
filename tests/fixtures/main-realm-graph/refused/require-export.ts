declare const require: unknown;

// An export without `from` refers to the local `require`.
export { require, require as astraLoad };
