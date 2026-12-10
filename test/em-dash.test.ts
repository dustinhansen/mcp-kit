import { test } from "node:test";
import assert from "node:assert/strict";
import { emDashHits, sweepEmDashes } from "#dist/em-dash.js";
import { tree } from "./tree.ts";

const EM_DASH = "\u2014";

test("the check returns a source's em dashes from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    "lib/a.ts": `export const a = "Bad decade ${EM_DASH} use 1970s";\n`,
    "lib/b.ts": "export const b = 1;\n",
    "README.md": `Prose ${EM_DASH} not a source.\n`,
  });
  assert.deepEqual(sweepEmDashes({ root: broken, paths: ["lib"] }), [`lib/a.ts:1 export const a = "Bad decade ${EM_DASH} use 1970s";`]);
  assert.deepEqual(sweepEmDashes({ root: broken, paths: ["lib"], skip: ["lib/a.ts"] }), []);

  const clean = tree(t, { "lib/a.ts": 'export const a = "Bad decade. Use 1970s";\n' });
  assert.deepEqual(sweepEmDashes({ root: clean, paths: ["lib"], mustRead: ["lib/a.ts"] }), []);
  assert.deepEqual(sweepEmDashes({ root: clean, paths: ["lib"], mustRead: ["index.ts"] }), [
    "index.ts is not among the files the check reads",
  ]);
});

test("an em dash is caught, and the hyphen and en dash are not", () => {
  assert.equal(emDashHits("x.ts", `throw new Error("Bad decade ${EM_DASH} use e.g. 1970s");`).length, 1);
  for (const line of [
    'throw new Error("Bad decade. Use e.g. 1970s");',
    "// Pages run 1-50, then 51-100.",
    "// Seasons 1\u20133.",
  ]) {
    assert.deepEqual(emDashHits("x.ts", line), [], line);
  }
});
