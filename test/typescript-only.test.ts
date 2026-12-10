import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTypeScriptOnly, javaScriptPaths } from "#dist/typescript-only.js";
import { tree } from "./tree.ts";

test("the check returns a tree's JavaScript files, and none from a TypeScript one", (t) => {
  const broken = tree(t, { "index.ts": "export {};\n", "scripts/a.mjs": "export {};\n", "test/b.test.js": "\n" });
  assert.deepEqual(checkTypeScriptOnly({ root: broken }), [
    "scripts/a.mjs is a tracked JavaScript file",
    "test/b.test.js is a tracked JavaScript file",
  ]);
  assert.deepEqual(checkTypeScriptOnly({ root: broken, paths: ["test"] }), ["test/b.test.js is a tracked JavaScript file"]);

  const clean = tree(t, { "index.ts": "export {};\n", "tsconfig.json": "{}\n" });
  assert.deepEqual(checkTypeScriptOnly({ root: clean, mustRead: ["index.ts"] }), []);
});

test("each JavaScript extension is caught, and the look-alikes are not", () => {
  assert.deepEqual(javaScriptPaths(["a.js", "test/b.test.js", "c.mjs", "d.cjs"]), ["a.js", "test/b.test.js", "c.mjs", "d.cjs"]);
  assert.deepEqual(javaScriptPaths(["a.ts", "b.json", "c.jsx.ts", "d.js.map.ts", "tsconfig.json"]), []);
});
