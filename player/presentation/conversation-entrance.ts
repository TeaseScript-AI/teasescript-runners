/**
 * The length of an entrance into the conversation and of the glide that makes room for it (`conversation-motion.ts`),
 * and so how long an interaction's controls take to come in (`useFreshPress.ts`). A module of its own, without syntax
 * Node cannot strip, so that the smoke, pictures and gate tools read it from source without a build.
 */
export const CONVERSATION_ENTRANCE_MS = 200;
