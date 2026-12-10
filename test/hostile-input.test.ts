import { test } from "node:test";
import assert from "node:assert/strict";
import { envComments } from "#dist/doc-voice.js";
import { imageEnv } from "#dist/env-example.js";
import { formLabels } from "#dist/issue-forms.js";
import { publishedPorts } from "#dist/loopback-ports.js";
import {
  defaultPermissionViolations,
  pullRequestViolations,
  secretViolations,
  setupNodeCacheViolations,
  triggerViolations,
} from "#dist/workflow-contract.js";

// A check reads files from the repo running it, so each reader below gets a
// 50,000-character line shaped to make a backtracking pattern retry at every
// position, and has to finish it in well under a second.
const N = 50_000;
const spaces = " ".repeat(N);

function readsQuickly(name: string, read: () => unknown) {
  test(`${name} reads a long hostile line quickly`, () => {
    const start = performance.now();
    read();
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 500, `took ${Math.round(elapsed)} ms`);
  });
}

const workflow = (source: string) => [{ path: ".github/workflows/ci.yml", source }];
const job = (step: string) => `on: push\njobs:\n  test:\n    runs-on: x\n    timeout-minutes: 5\n    steps:\n${step}\n`;

readsQuickly("pullRequestViolations", () =>
  pullRequestViolations(workflow(`on:\n  pull_request:\n    branches: [main]\nconcurrency:\n  cancel-in-progress:${spaces}x\n`)),
);
readsQuickly("defaultPermissionViolations", () =>
  defaultPermissionViolations(workflow(`permissions:\n  contents:${spaces}read x\n`)),
);
readsQuickly("triggerViolations", () => triggerViolations(workflow(`on:${spaces}x\n`)));
readsQuickly("secretViolations", () => secretViolations(workflow(job(`${spaces}x`))));
readsQuickly("setupNodeCacheViolations", () =>
  setupNodeCacheViolations(
    workflow(job(`      - uses: actions/setup-node@x\n        with:\n          node-version:${spaces}x\n`)),
    [["ci.yml", "test"]],
  ),
);
readsQuickly("formLabels on a labels: value", () => formLabels(`labels: a${spaces}x\n`));
readsQuickly("formLabels on a run of quotes", () => formLabels(`labels: ${' "\\'.repeat(N / 3)} # x\n`));
readsQuickly("formLabels on a list item", () => formLabels(`labels:\n-${spaces}a\rb\n- a${spaces}x\n`));
readsQuickly("publishedPorts", () => publishedPorts(`docker run -${"P".repeat(N)}1 image\n`));
readsQuickly("imageEnv on the ENV keyword", () => imageEnv(`ENV${spaces}a\rb\n`));
readsQuickly("imageEnv on a long name", () => imageEnv(`ENV x ${"A".repeat(N)}\n`));
readsQuickly("envComments", () => envComments(`#${spaces}a\rb\n`));
