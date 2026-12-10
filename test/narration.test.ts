// The kit's own run of the narration check skips this file, but a plain grep
// of the tree for the exact phrases should still come back empty, so the
// samples are reworded or assembled from pieces.

import { test } from "node:test";
import assert from "node:assert/strict";
import { narrationHits, sweepNarration } from "#dist/narration.js";
import { tree } from "./tree.ts";

const HOME_LAB = "home" + "lab";
const FIRST_NAME = "Dus" + "tin";

test("the check returns a file's narration from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    "index.ts": `// Fixed in ${"ABC"}-123.\nexport const a = 1;\n`,
    ".github/workflows/ci.yml": `# Kept for ${"back"}-compat.\n`,
    "README.md": `Fixed in ${"ABC"}-123.\n`,
  });
  assert.deepEqual(sweepNarration({ root: broken }), [
    `.github/workflows/ci.yml:1 back-compat: # Kept for ${"back"}-compat.`,
    `index.ts:1 a ticket identifier: // Fixed in ${"ABC"}-123.`,
  ]);
  assert.deepEqual(sweepNarration({ root: broken, skip: ["index.ts", ".github/workflows/ci.yml"] }), []);

  const clean = tree(t, { "index.ts": "// Pages 100 at a time.\nexport const a = 1;\n" });
  assert.deepEqual(sweepNarration({ root: clean, mustRead: ["index.ts"] }), []);
});

test("the repo's own terms are caught beside the kit's", (t) => {
  const root = tree(t, { "index.ts": `// Ported from Project Falcon.\n` });
  assert.deepEqual(sweepNarration({ root, extraTerms: [["a codename", /\bFalcon\b/]] }), [
    `index.ts:1 a codename: // Ported from Project Falcon.`,
  ]);
  assert.deepEqual(narrationHits("x.ts", "// Ported from Falcon."), []);
  assert.equal(narrationHits("x.ts", "// Ported from Falcon.", [["a codename", /\bFalcon\b/]]).length, 1);
  // A g flag would carry lastIndex from one line to the next and drop hits.
  assert.equal(narrationHits("x.ts", "// Falcon one\n// Falcon two\n// Falcon three", [["a codename", /Falcon/g]]).length, 3);
});

test("each term is caught, and the look-alikes are not", () => {
  for (const line of [
    `// Fixed in ${"ABC"}-123.`,
    `// Mirrors the ${HOME_LAB} config.`,
    `// Pulled from the someone-${HOME_LAB} account.`,
    `// The ${"migration"} may change this.`,
    "// Emitted by the cut-over.",
    "// Koito MCP v2 server.",
    "// the v1 gap",
    "// This row is 0.9.0 only.",
    `// Exists only for ${"0.9.0"}.`,
    "// Removed after launch.",
    "// Fixed pre-launch.",
    `// Something ${FIRST_NAME} has not signed off.`,
    `userInfo: user("${FIRST_NAME.toLowerCase()}"),`,
    `// Paging (${"verified"} live) needs both headers.`,
    "// Verified: Koito ignores it.",
    "// Verified 2026-07-07.",
    `// Kept for ${"back"}-compat.`,
    `// ${"Backwards"} compatible with the old shape.`,
    `// The first version stays for ${"back"}compat.`,
    `// ${"DO"} NOT merge these helpers.`,
    `// ${"CRITICAL"}: paging needs both headers.`,
    `// The ${"future"} runtime's boundary.`,
    `// Until a ${"Future"} release.`,
  ]) {
    assert.equal(narrationHits("x.ts", line).length, 1, line);
  }
  for (const line of [
    "/** Koito API v2 client. */",
    "/** Koito account API (v2). */",
    'const url = "/api/v2";',
    "uses: some-owner/some-repo/.github/workflows/x.yml@v1",
    `const IMAGE = "ghcr.io/dustinhansen-${HOME_LAB}/notes-mcp";`,
    'const PACKAGE = "@dustinhansen/notes-mcp";',
    "assert.equal(tag, \"v1.0.0-rc.1\");",
    "// stdio: the client launches the server as a child process.",
    "// Returns the verified token.",
    "// Falls back to compact output.",
    "// Do not merge these helpers: the operators differ.",
    "// Runs inside a critical section.",
    "const futureDate = Date.now() + 1;",
    "// Resolves the futures in order.",
    "// Timestamps are ISO-8601.",
    "// Decodes UTF-8, and counts UTF-16 units.",
    "// The SHA-256 of the download.",
    "// Dates as RFC-7231 allows.",
    'contentRating: "PG-13",',
    "runs-on: ubuntu-24.04",
  ]) {
    assert.deepEqual(narrationHits("x.ts", line), [], line);
  }
});
