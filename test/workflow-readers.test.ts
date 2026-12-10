// A server pins its own workflow's shape with the readers the workflow contract
// parses YAML with, so these import them the way a server does, from the
// package's entry point. A reader dropped from the entry point fails to load
// here.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  blockEntries,
  childBlock,
  jobBlocks,
  stepBlocks,
  usesLines,
  withoutComment,
  type Block,
  type Job,
  type Step,
  type UsesLine,
} from "#dist/index.js";
import { crlf } from "./tree.ts";

const WORKFLOW = `name: CI
on: # every push
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  test:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      # read the code
      contents: read

    steps:
      - run: npm test
  "lint": # quoted, with a note
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      - run: npm run lint
`;

test("childBlock returns a key's inline value, its body and its line, and null for a missing key", () => {
  const on: Block | null = childBlock(WORKFLOW, "on", 0);
  assert.deepEqual(on, { inline: "# every push", body: "  push:\n    branches: [main]", line: 2 });
  assert.equal(childBlock(WORKFLOW, "concurrency", 0), null);
  // A key read at the wrong indent is missing too.
  assert.equal(childBlock(WORKFLOW, "push", 0), null);
});

test("jobBlocks returns each job with its body and header line, and an empty list for no jobs", () => {
  const jobs: Job[] = jobBlocks(WORKFLOW);
  assert.deepEqual(
    jobs.map((job) => [job.name, job.line]),
    [
      ["test", 8],
      ["lint", 17],
    ],
  );
  assert.equal(jobs[1]!.body, "    runs-on: ubuntu-latest\n    timeout-minutes: 5\n    steps:\n      - run: npm run lint\n");
  assert.deepEqual(jobBlocks(crlf(WORKFLOW)), jobs);
  assert.deepEqual(jobBlocks("name: CI\non: push\n"), []);
  assert.deepEqual(jobBlocks("name: CI\njobs:\n"), []);
  assert.deepEqual(jobBlocks("name: CI\njobs:\n# none yet\n"), []);
});

test("blockEntries returns a block's entries without comment lines, an empty list for an empty block and null for a missing one", () => {
  const job = jobBlocks(WORKFLOW)[0]!;
  assert.deepEqual(blockEntries(childBlock(job.body, "permissions", 4)), ["contents: read"]);
  // An inline comment is a comment entry, so it drops too.
  assert.deepEqual(blockEntries(childBlock(WORKFLOW, "on", 0)), ["push:", "branches: [main]"]);
  // A comment after an entry stays on it.
  assert.deepEqual(blockEntries(childBlock("permissions:\n  contents: read # why\n", "permissions", 0)), ["contents: read # why"]);
  assert.deepEqual(blockEntries(childBlock("jobs:\n", "jobs", 0)), []);
  assert.equal(blockEntries(childBlock(job.body, "env", 4)), null);
});

test("withoutComment drops a trailing comment, keeps a quoted #, and returns an empty string for a comment alone", () => {
  assert.equal(withoutComment("ubuntu-latest # the default"), "ubuntu-latest");
  assert.equal(withoutComment('"a # b" # note'), '"a # b"');
  assert.equal(withoutComment(childBlock(WORKFLOW, "on", 0)!.inline), "");
  assert.equal(withoutComment(""), "");
});

const STEPS = `name: Release
on: push
jobs:
  build:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v4
      # set up node
      - name: Test
        run: |
          npm ci
          npm test
  release:
    uses: ./.github/workflows/release.yml
  pages:
    uses: "actions/deploy-pages@v4"
`;

test("stepBlocks returns each step's lines with its - turned into indent, and its first line", () => {
  const steps: Step[] = stepBlocks(jobBlocks(STEPS)[0]!);
  assert.deepEqual(steps, [
    {
      lines: ["        uses: actions/checkout@0123456789abcdef0123456789abcdef01234567 # v4", "      # set up node"],
      line: 8,
    },
    { lines: ["        name: Test", "        run: |", "          npm ci", "          npm test"], line: 10 },
  ]);
  assert.deepEqual(stepBlocks(jobBlocks(crlf(STEPS))[0]!), steps);
});

test("stepBlocks returns an empty list for a job with no steps", () => {
  assert.deepEqual(stepBlocks(jobBlocks(STEPS)[1]!), []);
  assert.deepEqual(stepBlocks(jobBlocks("jobs:\n  empty:\n    steps:\n")[0]!), []);
});

test("usesLines returns every uses: line, a step's or a job's, with its comment and line", () => {
  const uses: UsesLine[] = usesLines(STEPS);
  assert.deepEqual(uses, [
    { value: "actions/checkout@0123456789abcdef0123456789abcdef01234567", comment: "v4", line: 8 },
    { value: "./.github/workflows/release.yml", comment: undefined, line: 15 },
    { value: '"actions/deploy-pages@v4"', comment: undefined, line: 17 },
  ]);
  assert.deepEqual(usesLines(crlf(STEPS)), uses);
  assert.deepEqual(usesLines(WORKFLOW), []);
});

test("usesLines leaves out a line with text after the reference that is not a comment", () => {
  assert.deepEqual(usesLines("      - uses: actions/checkout@v4 extra\n"), []);
  assert.deepEqual(usesLines("      - uses: actions/checkout@v4 #\n"), [{ value: "actions/checkout@v4", comment: undefined, line: 1 }]);
});
