import { test } from "node:test";
import assert from "node:assert/strict";
import { envBlockHits, sweepEnvBlocks } from "#dist/env-blocks.js";
import { tree } from "./tree.ts";

test("the check returns a doc's broken .env lines from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    "README.md": "```sh\nKEY=value   # a comment\nSECRET=$(openssl rand -hex 32)\n```\n",
    "src/a.ts": "// KEY=value # not Markdown\n",
  });
  assert.deepEqual(sweepEnvBlocks({ root: broken }), [
    "README.md:2 KEY=value   # a comment",
    "README.md:3 SECRET=$(openssl rand -hex 32)",
  ]);

  const clean = tree(t, { "README.md": "```sh\n# Generate with: openssl rand -hex 32\nSECRET=<secret>\nPORT=8628\n```\n" });
  assert.deepEqual(sweepEnvBlocks({ root: clean, mustRead: ["README.md"] }), []);
  assert.deepEqual(sweepEnvBlocks({ root: clean, mustRead: ["docs/docker.md"] }), [
    "docs/docker.md is not among the files the check reads",
  ]);
});

test("a shell block that also runs commands is not a .env block", () => {
  assert.deepEqual(envBlockHits("x.md", "```sh\nVERSION=$(node -p 1)\ngit tag v$VERSION\n```\n"), []);
});

test("a # with no space before it is part of the value, and passes", () => {
  assert.deepEqual(envBlockHits("x.md", "```\nCOLOR=#ff0000\n```\n"), []);
});

test("a .env block indented under a list item is read, and a fence quoted inside a longer one is not", () => {
  const doc = "1. Write it:\n\n   ```\n   SECRET=$(openssl rand -hex 32)\n   ```\n\n````md\n```sh\nA=1 # x\n```\n````\n";
  assert.deepEqual(envBlockHits("x.md", doc), ["x.md:4 SECRET=$(openssl rand -hex 32)"]);
});
