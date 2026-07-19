import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("hostile category text is rendered literally without innerHTML", async () => {
  const mediaUtils = await import("../public/media-utils.js");
  assert.equal(typeof mediaUtils.appendCategoryButtonContent, "function");

  const created = [];
  const ownerDocument = {
    createElement(tagName) {
      const node = { tagName, className: "", textContent: "" };
      created.push(node);
      return node;
    },
  };
  const button = {
    ownerDocument,
    children: [],
    set innerHTML(_) {
      assert.fail("category rendering must not write innerHTML");
    },
    replaceChildren(...children) {
      this.children = children;
    },
  };
  const hostile = '<img src=x onerror="globalThis.pwned=true">';

  mediaUtils.appendCategoryButtonContent(button, hostile, 7);

  assert.equal(button.children.length, 2);
  assert.equal(button.children[0].textContent, hostile);
  assert.equal(button.children[1].textContent, "7");
  assert.equal(button.children[1].className, "cat-count");
  assert.equal(created.length, 2);

  const appSource = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(appSource, /appendCategoryButtonContent\(btn, cat, count\)/);
  assert.doesNotMatch(appSource, /innerHTML\s*=\s*`[^`]*\$\{cat\}/);
});
