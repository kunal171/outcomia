// How to use: every page is reachable, linked and illustrated with files that exist.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { loadTypeScript } from "./support/typescript.mjs";
const g = loadTypeScript(new URL("../lib/guide.ts", import.meta.url));
const pub = new URL("../public/", import.meta.url);

test("slugs and section ids are unique and URL safe", () => {
  const slugs = g.GUIDE.map((p) => p.slug);
  assert.equal(new Set(slugs).size, slugs.length);
  for (const page of g.GUIDE) {
    assert.match(page.slug, /^[a-z0-9-]+$/);
    const ids = page.sections.map((s) => s.id);
    assert.equal(new Set(ids).size, ids.length, page.slug);
    for (const id of ids) assert.match(id, /^[a-z0-9-]+$/);
  }
});

test("every image exists and has alt text", () => {
  for (const page of g.GUIDE)
    for (const section of page.sections)
      for (const block of section.blocks)
        if (block.kind === "image") {
          assert.ok(block.alt.trim(), `${page.slug}: alt`);
          assert.ok(
            existsSync(new URL(block.src.replace(/^\//, ""), pub)),
            `${page.slug}: ${block.src}`,
          );
        }
});

test("internal links point at guide pages", () => {
  for (const page of g.GUIDE)
    for (const section of page.sections)
      for (const block of section.blocks)
        if (block.kind === "link" && block.href.startsWith("/guide/"))
          assert.ok(g.guidePage(block.href.slice(7)), block.href);
});

test("neighbours follow reading order", () => {
  const first = g.GUIDE[0].slug;
  const last = g.GUIDE.at(-1).slug;
  assert.equal(g.guideNeighbours(first).previous, null);
  assert.equal(g.guideNeighbours(first).next.slug, g.GUIDE[1].slug);
  assert.equal(g.guideNeighbours(last).next, null);
});

test("bold runs and search", () => {
  assert.deepEqual(
    [...g.inline("Buy **YES** now")].map((p) => ({ ...p })),
    [
      { text: "Buy ", bold: false },
      { text: "YES", bold: true },
      { text: " now", bold: false },
    ],
  );
  assert.equal(g.searchGuide("").length, g.GUIDE.length);
  assert.ok(g.searchGuide("bond dispute").some((p) => p.slug === "resolution"));
  assert.equal(g.searchGuide("zzzz qqqq").length, 0);
});
