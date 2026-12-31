// The page `screens.mjs` writes for one run: each picture that differs from the approved one, as the approved picture,
// the new one and their differences side by side at the pictures' own size, then the new states, the states gone and
// those not pictured. One HTML file with no script from elsewhere; the pictures are addressed relative to it.

/** `text` as HTML text or an attribute's value. */
export const escape = (text) =>
  String(text).replace(
    /[&<>"']/gu,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );

const STYLE = `
body { font: 15px/1.45 system-ui, sans-serif; margin: 16px; color: #1d1d1f; background: #fff; }
h1 { font-size: 20px; margin: 0 0 4px; }
h2 { font-size: 17px; margin: 28px 0 8px; }
p.facts { margin: 0 0 12px; color: #555; }
section.pair { margin: 0 0 32px; }
section.pair h3 { font-size: 15px; margin: 0 0 6px; }
.row { display: flex; flex-wrap: wrap; gap: 12px; align-items: flex-start; }
figure { margin: 0; }
figcaption { font-size: 13px; color: #555; margin: 0 0 4px; }
img { display: block; border: 1px solid #ccc; max-width: none; }
img.flip { cursor: pointer; }
code { font-size: 13px; }
`;

// While pressed, a new picture shows the approved one in its place.
const SCRIPT = `
for (const img of document.querySelectorAll("img.flip")) {
  const now = img.src;
  const show = (src) => () => { img.src = src; };
  img.addEventListener("pointerdown", show(img.dataset.approved));
  for (const end of ["pointerup", "pointerleave", "pointercancel"]) img.addEventListener(end, show(now));
}
`;

/**
 * The page's HTML. `run`: `{ title, facts: [line…], same }`; `pairs`: `{ name, approved, now, diff, count, box }`
 * (picture addresses relative to the page); `added`: `{ name, now }`; `gone`: `{ name, approved }`; `failed`:
 * `{ name, error }`.
 */
export function pairPage(run, { pairs, added, gone, failed }) {
  const figure = (caption, src, extra = "") =>
    `<figure><figcaption>${escape(caption)}</figcaption><img src="${escape(src)}" alt="${escape(caption)}"${extra}></figure>`;
  const parts = [];
  if (pairs.length > 0) {
    parts.push(`<h2>Changed: ${pairs.length}</h2>`);
    for (const pair of pairs)
      parts.push(
        `<section class="pair" id="${escape(pair.name)}"><h3>${escape(pair.name)}</h3><div class="row">` +
          figure("Approved", pair.approved) +
          figure(
            "New (press to see the approved one)",
            pair.now,
            ` class="flip" data-approved="${escape(pair.approved)}"`,
          ) +
          figure(
            pair.count === null
              ? "Differences: not shown, the approved picture is not kept on this host"
              : `Differences: ${pair.count} pixels` +
                  (pair.box
                    ? ` from ${pair.box.left},${pair.box.top} to ${pair.box.right},${pair.box.bottom}`
                    : ""),
            pair.diff,
          ) +
          "</div></section>",
      );
  }
  if (added.length > 0) {
    parts.push(`<h2>New screens, not approved before: ${added.length}</h2>`);
    for (const each of added)
      parts.push(
        `<section class="pair" id="${escape(each.name)}"><h3>${escape(each.name)}</h3>${figure("New", each.now)}</section>`,
      );
  }
  if (gone.length > 0) {
    parts.push(`<h2>Approved screens no longer pictured: ${gone.length}</h2>`);
    for (const each of gone)
      parts.push(
        `<section class="pair" id="${escape(each.name)}"><h3>${escape(each.name)}</h3>${figure("Approved", each.approved)}</section>`,
      );
  }
  if (failed.length > 0) {
    parts.push(`<h2>Not pictured: ${failed.length}</h2><ul>`);
    for (const each of failed)
      parts.push(`<li><code>${escape(each.name)}</code>: ${escape(each.error)}</li>`);
    parts.push("</ul>");
  }
  if (parts.length === 0) parts.push("<h2>Every picture is the approved one.</h2>");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(run.title)}</title><style>${STYLE}</style></head>
<body><h1>${escape(run.title)}</h1>
${run.facts.map((line) => `<p class="facts">${escape(line)}</p>`).join("\n")}
<p class="facts">Unchanged: ${run.same} pictures.</p>
${parts.join("\n")}
<script>${SCRIPT}</script>
</body></html>
`;
}

/** The store's index: the pair pages that landed before the owner saw them (`{ at, pull, address, commit, page }`). */
export function landedPage(rows) {
  const items = rows.map(
    ({ at, pull, address, commit, page }) =>
      `<li>${escape(at)}: <a href="${escape(address)}">#${escape(pull)}</a> landed as <code>${escape(commit.slice(0, 12))}</code>; <a href="${escape(page)}">its pairs</a></li>`,
  );
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Landed screen changes</title><style>${STYLE}</style></head>
<body><h1>Screen changes that landed before the owner saw them, newest first</h1>
<p class="facts">Each page shows the approved pictures and the new ones.</p>
${items.length === 0 ? "<p>None yet.</p>" : `<ul>\n${items.join("\n")}\n</ul>`}
</body></html>
`;
}
