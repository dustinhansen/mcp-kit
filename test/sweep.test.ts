import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fencedBlocks, trackedFiles, withoutTrailingComment } from "#dist/sweep.js";
import { tree } from "./tree.ts";

test("trackedFiles lists only what git tracks, so a file needs a git add before a check reads it", (t) => {
  const root = tree(t, { "README.md": "# Kit\n" });
  writeFileSync(join(root, "NEW.md"), "# New\n");
  assert.deepEqual(trackedFiles(root, ["*.md"]), ["README.md"]);
});

test("fencedBlocks finds each block's body and the fence that never closes", () => {
  const lines = ["Text.", "```sh", "a", "  ~~~", "b", "```", "- item:", "  ````md", "  ```", "  c", "  ````", "Text."];
  const { blocks, fenced, unclosed } = fencedBlocks(lines);
  assert.deepEqual(blocks, [{ body: [2, 3, 4] }, { body: [8, 9] }]);
  assert.deepEqual(fenced, [false, true, true, true, true, true, false, true, true, true, true, false]);
  assert.equal(unclosed, 0);
  assert.equal(fencedBlocks(["Text.", "~~~", "a", "```"]).unclosed, 2);
});

test("withoutTrailingComment leaves a # inside a quoted span alone", () => {
  assert.equal(withoutTrailingComment("a #b"), "a");
  assert.equal(withoutTrailingComment("a#b # note"), "a#b");
  assert.equal(withoutTrailingComment('"a #b" # note'), '"a #b"');
  assert.equal(withoutTrailingComment("key: 'it''s #1' # note"), "key: 'it''s #1'");
  assert.equal(withoutTrailingComment('key: "say \\"hi #1\\"" # note'), 'key: "say \\"hi #1\\""');
  assert.equal(withoutTrailingComment("ports: [\"8080 #x\"] # note"), 'ports: ["8080 #x"]');
  assert.equal(withoutTrailingComment('name: a "b # note'), 'name: a "b');
  assert.equal(withoutTrailingComment("don't # it's"), "don't");
});
