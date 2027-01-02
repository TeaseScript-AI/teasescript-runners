// What a brief's addresses resolve to: an issue or pull request by number or by its address, a forge comment by its
// address (a pull request review's own comment address among them), and an accepted decision record in the tree the
// tool runs from. A forge that answers 404 resolves nothing;
// one that does not answer, or answers otherwise, throws an `Unavailable`, which the gate counts apart from a refusal.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { commentsAndReviews, forgeList, forgeRequest, repositoryUrl } from "../issues/forge.mjs";
import { COMMENT, DECISION, ITEM } from "./brief.mjs";

export class Unavailable extends Error {}

// The first lines of a record, where its `**Status:**` line stands.
const STATUS = /^\*\*Status:\*\* Accepted\b/mu;
const STATUS_LINES = 10;
// A pull request's closing or referring line for an issue (DEVELOPMENT-WORKFLOW.md, Normal flow).
const referenceTo = (item) =>
  new RegExp(`\\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?)\\s+#${item}\\b`, "iu");

/** The resolver of `brief.mjs`'s `resolveFields` and of the gate's rulings, over `forge` and the tree at `root`. */
export function forgeResolver(forge, fetch, root) {
  const get = async (path) => {
    try {
      return (await forgeRequest(forge, fetch, "GET", path)).data;
    } catch (error) {
      if (error.status === 404) return undefined;
      throw new Unavailable(error.message);
    }
  };
  const list = async (path, valid) => {
    try {
      return await forgeList(forge, fetch, path, valid);
    } catch (error) {
      if (error.status === 404) return undefined;
      throw new Unavailable(error.message);
    }
  };
  const prefix = `${repositoryUrl(forge)}/`;
  return {
    /** Whether issue or pull request `number` exists. */
    item: async (number) => (await get(`/issues/${number}`)) !== undefined,
    /** Whether `address` is the forge's own address of an issue or pull request of its repository. */
    async itemAt(address) {
      const parts = ITEM.exec(address);
      if (parts === null || !address.startsWith(prefix)) return false;
      return (await get(`/issues/${parts[1]}`))?.html_url === address;
    },
    /** `{ item }`, the number the comment at `address` is on, when the forge's own address of it is `address`. */
    async comment(address) {
      const parts = COMMENT.exec(address);
      if (parts === null || !address.startsWith(prefix)) return undefined;
      const comment = await get(`/issues/comments/${parts[2]}`);
      if (comment?.html_url === address) return { item: Number(parts[1]) };
      // A review has a comment's address that `/issues/comments` does not answer (Forgejo: 204, no body), so a round
      // posted as a review is found among its pull request's reviews
      if (!address.includes("/pulls/")) return undefined;
      const reviews = await list(
        `/pulls/${parts[1]}/reviews`,
        (review) => typeof review === "object" && review !== null,
      );
      return reviews?.some((review) => review.html_url === address)
        ? { item: Number(parts[1]) }
        : undefined;
    },
    /** Whether `path` is a decision record whose status is Accepted. */
    decision(path) {
      if (!DECISION.test(path)) return false;
      let text;
      try {
        text = readFileSync(join(root, path), "utf8");
      } catch {
        return false;
      }
      return STATUS.test(text.split("\n", STATUS_LINES).join("\n"));
    },
    /** Whether pull request `number` has a review round's comment, or review, yet; `undefined` for an issue. */
    async hasRound(number) {
      if (!(await get(`/issues/${number}`))?.pull_request) return undefined;
      const comments = (await get(`/issues/${number}/comments`)) ?? [];
      const posted = await commentsAndReviews(forge, fetch, number, comments, true);
      return posted.some(({ body }) => /^Review round\b/u.test(body));
    },
    /** Whether `number` is a pull request whose title or body refers to issue `item`. */
    async refersTo(number, item) {
      const pull = await get(`/issues/${number}`);
      if (!pull?.pull_request) return false;
      return referenceTo(item).test(`${pull.title ?? ""}\n${pull.body ?? ""}`);
    },
  };
}
