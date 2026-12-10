// Each guarantee runs on a clean pair of workflows, which passes, and on one
// edit of that pair that breaks it, which must come back as the exact
// violation at the right line. The edit has to find its anchor and change the
// file, so a stale case cannot pass by mutating nothing.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkWorkflowContract,
  defaultPermissionViolations,
  jobKeyViolations,
  pinViolations,
  pullRequestViolations,
  readWorkflows,
  secretViolations,
  setupNodeCacheViolations,
  triggerViolations,
  writeScopeViolations,
  type SecretGrant,
  type UncachedJob,
  type Workflow,
  type WriteGrant,
} from "#dist/workflow-contract.js";
import { crlf, tree } from "./tree.ts";

type Check = (workflows: readonly Workflow[]) => string[];

const CI = ".github/workflows/ci.yml";
const RELEASE = ".github/workflows/release.yml";
const PINNED_CHECKOUT = "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1";
const CHECKOUT = `${PINNED_CHECKOUT} # v7.0.1`;
const NO_VERSION_COMMENT = `"${PINNED_CHECKOUT}" is SHA-pinned but has no trailing "# vN" or "# vN.N.N" comment naming the version`;
const BUILD_HEADER = "  build:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 10\n";
const NPM_TEST = "      - run: npm test\n";
const DEFAULT_TOKEN = "permissions:\n  contents: read\n";
const CANCEL = "  cancel-in-progress: ${{ github.event_name == 'pull_request' }}\n";
const PUBLISH_HEADER = "  publish:\n    runs-on: ubuntu-24.04\n    timeout-minutes: 15\n";
const SETUP_NODE = "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020 # v7.0.0";
const NO_CACHE = "package-manager-cache: false";
const SETUP_NODE_STEP = `      - uses: ${SETUP_NODE}\n        with:\n          node-version: 22\n          ${NO_CACHE}\n`;
const UNCACHED_FINDING = `job "publish" runs setup-node without ${NO_CACHE}`;

const CI_SOURCE = `name: ci

on:
  pull_request:
    branches: [main]
  push:
    branches: [main]
  workflow_dispatch:

${DEFAULT_TOKEN}
concurrency:
  group: ci-\${{ github.ref }}
${CANCEL}
jobs:
${BUILD_HEADER}    steps:
      - uses: ${CHECKOUT}
${NPM_TEST}`;

const RELEASE_SOURCE = `name: release

on:
  release:
    types: [published]

${DEFAULT_TOKEN}
jobs:
  ci:
    uses: ./.github/workflows/ci.yml
${PUBLISH_HEADER}    needs: ci
    permissions:
      contents: read
      packages: write
    steps:
      - uses: ${CHECKOUT}
${SETUP_NODE_STEP}      - run: echo "$TOKEN" | docker login ghcr.io -u x --password-stdin
        env:
          TOKEN: \${{ secrets.GITHUB_TOKEN }}
`;

const WRITE_ALLOWLIST: WriteGrant[] = [["release.yml", "publish", "packages"]];
const SECRET_ALLOWLIST: SecretGrant[] = [["release.yml", "publish", "GITHUB_TOKEN"]];
const UNCACHED_JOBS: UncachedJob[] = [["release.yml", "publish"]];

const writeScopes: Check = (workflows) => writeScopeViolations(workflows, WRITE_ALLOWLIST);
const secrets: Check = (workflows) => secretViolations(workflows, SECRET_ALLOWLIST);
const uncached: Check = (workflows) => setupNodeCacheViolations(workflows, UNCACHED_JOBS);

const clean = (): Workflow[] => [
  { path: CI, source: CI_SOURCE },
  { path: RELEASE, source: RELEASE_SOURCE },
];

/** The workflows as a checkout with CRLF line endings holds them. */
const withCrlf = (workflows: readonly Workflow[]): Workflow[] =>
  workflows.map(({ path, source }) => ({ path, source: crlf(source) }));

/** The clean workflows with the first `from` in `file` replaced by `to`. */
function mutated(from: string, to: string, file = CI): Workflow[] {
  return clean().map((workflow) => {
    if (workflow.path !== file) return workflow;
    assert.ok(workflow.source.includes(from), `anchor not found in ${file}: ${from}`);
    const source = workflow.source.replace(from, () => to);
    assert.notEqual(source, workflow.source, `mutation left ${file} unchanged: ${from}`);
    return { path: file, source };
  });
}

/**
 * A finding as the check words it: `text` after `file:line`, where the line is
 * the first in `source` holding `at`, or after the file alone when `at` is null.
 */
function finding(file: string, source: string, at: string | null, text: string): string {
  if (at === null) return `${file} ${text}`;
  const line = source.split("\n").findIndex((candidate) => candidate.includes(at));
  assert.notEqual(line, -1, `line not found in ${file}: ${at}`);
  return `${file}:${line + 1} ${text}`;
}

test("the clean workflows pass every guarantee", () => {
  for (const check of [
    pinViolations,
    jobKeyViolations,
    triggerViolations,
    pullRequestViolations,
    defaultPermissionViolations,
    writeScopes,
    secrets,
    uncached,
  ]) {
    assert.deepEqual(check(clean()), [], check.name);
    assert.deepEqual(check(withCrlf(clean())), [], `${check.name} with CRLF line endings`);
  }
});

// One weakening of the clean workflows per row: what is replaced, by what, in
// which file, the check that must catch it, and each finding it must report as
// the text that marks its line (null for none) and the words after it.
type Expected = Array<[at: string | null, text: string]>;

const MUTATIONS: Array<[name: string, from: string, to: string, file: string, check: Check, expected: Expected]> = [
  // Pinned actions.
  ["a pin is reverted to a floating tag", CHECKOUT, "actions/checkout@v7", CI, pinViolations, [["actions/checkout@v7", '"actions/checkout@v7" is not pinned to a full commit SHA']]],
  [
    "a pin loses its version comment",
    CHECKOUT,
    PINNED_CHECKOUT,
    CI,
    pinViolations,
    [["actions/checkout@", NO_VERSION_COMMENT]],
  ],
  [
    "a pin's version comment names a major and minor only",
    CHECKOUT,
    `${PINNED_CHECKOUT} # v7.0`,
    CI,
    pinViolations,
    [["actions/checkout@", NO_VERSION_COMMENT]],
  ],
  [
    "a pin's version comment is empty",
    CHECKOUT,
    `${PINNED_CHECKOUT} #`,
    CI,
    pinViolations,
    [["actions/checkout@", NO_VERSION_COMMENT]],
  ],
  [
    "a pin's version sits in a comment on the next line",
    CHECKOUT,
    `${PINNED_CHECKOUT}\n      # v7.0.1`,
    CI,
    pinViolations,
    [["actions/checkout@", NO_VERSION_COMMENT]],
  ],
  [
    "a job calls another repository's workflow by tag",
    BUILD_HEADER,
    `  shared:\n    uses: some-owner/some-repo/.github/workflows/x.yml@v1\n${BUILD_HEADER}`,
    CI,
    pinViolations,
    [["some-owner", '"some-owner/some-repo/.github/workflows/x.yml@v1" is not pinned to a full commit SHA']],
  ],
  [
    "a pin follows a blank line and a comment",
    `      - uses: ${CHECKOUT}\n`,
    `\n      # The checkout.\n\n      - uses: actions/checkout@v7\n`,
    CI,
    pinViolations,
    [["actions/checkout@v7", '"actions/checkout@v7" is not pinned to a full commit SHA']],
  ],

  // timeout-minutes and runs-on.
  ["a job loses its timeout-minutes", BUILD_HEADER, "  build:\n    runs-on: ubuntu-24.04\n", CI, jobKeyViolations, [["  build:", 'job "build" declares no timeout-minutes']]],
  ["a job loses its runs-on", BUILD_HEADER, "  build:\n    timeout-minutes: 10\n", CI, jobKeyViolations, [["  build:", 'job "build" declares no runs-on']]],
  ["a job's timeout-minutes is left empty", "    timeout-minutes: 10\n", "    timeout-minutes: # later\n", CI, jobKeyViolations, [["  build:", 'job "build" declares no timeout-minutes']]],
  ["a workflow loses its jobs", "jobs:\n", "steps:\n", CI, jobKeyViolations, [[null, "declares no jobs"]]],

  // Fork-exposed triggers.
  [
    "the pull_request trigger becomes pull_request_target",
    "  pull_request:\n",
    "  pull_request_target:\n",
    CI,
    triggerViolations,
    [["pull_request_target", "triggers on pull_request_target, which runs fork-initiated work with base-repository access"]],
  ],
  [
    "a workflow_run trigger is added",
    "  workflow_dispatch:\n",
    "  workflow_dispatch:\n  workflow_run:\n    workflows: [other]\n",
    CI,
    triggerViolations,
    [["workflow_run", "triggers on workflow_run, which runs fork-initiated work with base-repository access"]],
  ],
  [
    "a workflow_run trigger follows a quoted # on the same line",
    "on:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\n  workflow_dispatch:\n",
    'on: { push: { branches: ["a #b"] }, workflow_run: { workflows: [other] } }\n',
    CI,
    triggerViolations,
    [["workflow_run", "triggers on workflow_run, which runs fork-initiated work with base-repository access"]],
  ],
  [
    "a flow-form on: lists pull_request after a quoted #",
    "on:\n  pull_request:\n    branches: [main]\n  push:\n    branches: [main]\n  workflow_dispatch:\n",
    'on: { push: { branches: ["a #b"] }, pull_request: {} }\n',
    CI,
    pullRequestViolations,
    [["on:", "triggers on pull_request with no branches: filter"]],
  ],

  // The pull_request filter and its cancellation.
  ["the pull_request trigger loses its branches: filter", "  pull_request:\n    branches: [main]\n", "  pull_request:\n", CI, pullRequestViolations, [["on:", "triggers on pull_request with no branches: filter"]]],
  ["pull_request is listed as a sequence item under on:", "  pull_request:\n    branches: [main]\n", "  - pull_request\n", CI, pullRequestViolations, [["on:", "triggers on pull_request with no branches: filter"]]],
  ["the triggers collapse to the inline form", "on:\n  pull_request:\n    branches: [main]\n", "on: [pull_request]\nx:\n", CI, pullRequestViolations, [["on:", "triggers on pull_request with no branches: filter"]]],
  ["the concurrency block loses cancel-in-progress", CANCEL, "", CI, pullRequestViolations, [["on:", "triggers on pull_request but never cancels a superseded run"]]],
  ["the concurrency block never cancels", CANCEL, "  cancel-in-progress: false\n", CI, pullRequestViolations, [["on:", "triggers on pull_request but never cancels a superseded run"]]],
  [
    "the concurrency block never cancels, behind a comment and quotes",
    CANCEL,
    "  cancel-in-progress: 'false' # for now\n",
    CI,
    pullRequestViolations,
    [["on:", "triggers on pull_request but never cancels a superseded run"]],
  ],

  // The read-only default token.
  ["the workflow-level token is removed", DEFAULT_TOKEN, "", CI, defaultPermissionViolations, [[null, "declares no workflow-level permissions:, so its default token is the repository's"]]],
  ["the workflow-level token becomes a write", DEFAULT_TOKEN, "permissions:\n  contents: write\n", CI, defaultPermissionViolations, [["permissions:", "grants contents: write at workflow level, where only read is allowed"]]],
  ["the workflow-level token becomes write-all", DEFAULT_TOKEN, "permissions: write-all\n", CI, defaultPermissionViolations, [["permissions:", "grants write-all at workflow level, where only read is allowed"]]],

  // The write-scope allowlist, in each shape YAML allows a grant.
  ["a job is granted a write scope", BUILD_HEADER, `${BUILD_HEADER}    permissions:\n      contents: write\n`, CI, writeScopes, [["    permissions:", 'job "build" grants contents: write, which is not on the write-scope allowlist']]],
  [
    "a job is granted a quoted write scope",
    BUILD_HEADER,
    `${BUILD_HEADER}    permissions:\n      "id-token": 'write' # for OIDC\n`,
    CI,
    writeScopes,
    [["    permissions:", 'job "build" grants id-token: write, which is not on the write-scope allowlist']],
  ],
  ["a job is granted write-all", BUILD_HEADER, `${BUILD_HEADER}    permissions: write-all\n`, CI, writeScopes, [["    permissions:", 'job "build" grants write-all, which is not on the write-scope allowlist']]],
  [
    "a job is granted a write scope in a wrapped flow mapping",
    BUILD_HEADER,
    `${BUILD_HEADER}    permissions: { contents: read,\n      packages: write } # the push\n`,
    CI,
    writeScopes,
    [["    permissions:", 'job "build" grants packages: write, which is not on the write-scope allowlist']],
  ],
  [
    "a job is granted a write scope under a comment at the key's indent",
    BUILD_HEADER,
    `${BUILD_HEADER}    permissions:\n    # for the release notes\n      contents: write\n`,
    CI,
    writeScopes,
    [["    permissions:", 'job "build" grants contents: write, which is not on the write-scope allowlist']],
  ],
  [
    "a job whose key carries a comment is granted a write scope",
    BUILD_HEADER,
    `  deploy: # extra\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions:\n      contents: write\n${BUILD_HEADER}`,
    CI,
    writeScopes,
    [["    permissions:", 'job "deploy" grants contents: write, which is not on the write-scope allowlist']],
  ],
  [
    "a job whose key carries a comment and a carriage return is granted a write scope",
    BUILD_HEADER,
    `  deploy: # extra\r\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions:\n      contents: write\n${BUILD_HEADER}`,
    CI,
    writeScopes,
    [["    permissions:", 'job "deploy" grants contents: write, which is not on the write-scope allowlist']],
  ],
  [
    "a job with a quoted key is granted a write scope",
    BUILD_HEADER,
    `  "deploy":\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions:\n      contents: write\n${BUILD_HEADER}`,
    CI,
    writeScopes,
    [["    permissions:", 'job "deploy" grants contents: write, which is not on the write-scope allowlist']],
  ],
  [
    "an allowed grant is gone",
    "    permissions:\n      contents: read\n      packages: write\n",
    "    permissions:\n      contents: read\n",
    RELEASE,
    writeScopes,
    [[null, 'job "publish" does not grant packages: write, so its write-scope allowlist row is stale']],
  ],

  // No secret in the CI workflow.
  ["a step reads a repository secret", NPM_TEST, `${NPM_TEST}        env:\n          TOKEN: \${{ secrets.NPM_TOKEN }}\n`, CI, secrets, [["secrets.NPM_TOKEN", "reads the secret NPM_TOKEN"]]],
  ["a step reads the job token", NPM_TEST, `${NPM_TEST}        env:\n          GH_TOKEN: \${{ secrets.GITHUB_TOKEN }}\n`, CI, secrets, [["secrets.GITHUB_TOKEN", "reads the secret GITHUB_TOKEN"]]],
  ["a step reads the job token through the github context", NPM_TEST, `${NPM_TEST}        env:\n          GH_TOKEN: \${{ github.token }}\n`, CI, secrets, [["github.token", "reads the job token"]]],
  [
    "a step reads the job token in another case and by bracket",
    NPM_TEST,
    `${NPM_TEST}        env:\n          A: \${{ GITHUB.TOKEN }}\n          B: \${{ github['token'] }}\n`,
    CI,
    secrets,
    [
      ["GITHUB.TOKEN", "reads the job token"],
      ["github['token']", "reads the job token"],
    ],
  ],
  ["a step reads a secret in another case", NPM_TEST, `${NPM_TEST}        env:\n          T: \${{ Secrets.NPM_TOKEN }}\n`, CI, secrets, [["Secrets.NPM_TOKEN", "reads the secret NPM_TOKEN"]]],
  ["a secret is read after a quoted #", NPM_TEST, `${NPM_TEST}      - run: echo "a #b" && curl \${{ secrets.T }}\n`, CI, secrets, [["secrets.T", "reads the secret T"]]],
  ["a step reads a secret by bracket access", NPM_TEST, `${NPM_TEST}        env:\n          T: \${{ secrets['NPM_TOKEN'] }}\n`, CI, secrets, [["secrets['NPM_TOKEN']", "reads the secrets context"]]],
  ["a step dumps every secret", NPM_TEST, `${NPM_TEST}        env:\n          ALL: \${{ toJSON(secrets) }}\n`, CI, secrets, [["toJSON(secrets)", "reads the secrets context"]]],
  [
    "a secret is read in an expression split across lines",
    NPM_TEST,
    `${NPM_TEST}        env:\n          T: \${{\n            secrets.NPM_TOKEN }}\n`,
    CI,
    secrets,
    [["T: ${{", "reads the secret NPM_TOKEN"]],
  ],
  [
    "a bare if: reads a secret on a wrapped line",
    NPM_TEST,
    `      - if: github.event_name == 'push' &&\n          secrets.DEPLOY_KEY != ''\n${NPM_TEST}`,
    CI,
    secrets,
    [["- if:", "reads the secret DEPLOY_KEY"]],
  ],
  [
    "a bare if: reads a secret in a block scalar",
    NPM_TEST,
    `      - if: >-\n          # not a comment in a scalar\n          secrets.DEPLOY_KEY != ''\n${NPM_TEST}`,
    CI,
    secrets,
    [["- if:", "reads the secret DEPLOY_KEY"]],
  ],
  [
    "a bare if: on a CRLF line reads a secret",
    NPM_TEST,
    `      - if: secrets.DEPLOY_KEY != ''\r\n${NPM_TEST}`,
    CI,
    secrets,
    [["- if:", "reads the secret DEPLOY_KEY"]],
  ],
  [
    "an if: in an expression reads a secret once",
    NPM_TEST,
    `      - if: \${{ secrets.DEPLOY_KEY != '' }}\n${NPM_TEST}`,
    CI,
    secrets,
    [["- if:", "reads the secret DEPLOY_KEY"]],
  ],
  [
    "a called workflow is handed every secret",
    BUILD_HEADER,
    `  shared:\n    uses: ./.github/workflows/x.yml\n    secrets: inherit\n${BUILD_HEADER}`,
    CI,
    secrets,
    [["secrets: inherit", "hands secrets: to a called workflow"]],
  ],

  // The secret allowlist everywhere else.
  [
    "another job reads a secret",
    "    needs: ci\n",
    "    needs: ci\n    env:\n      NPM: ${{ secrets.NPM_TOKEN }}\n",
    RELEASE,
    secrets,
    [["secrets.NPM_TOKEN", 'job "publish" reads the secret NPM_TOKEN, which is not on the secret allowlist']],
  ],
  [
    "the release hands its called workflow every secret",
    "    uses: ./.github/workflows/ci.yml\n",
    "    uses: ./.github/workflows/ci.yml\n    secrets: inherit\n",
    RELEASE,
    secrets,
    [["secrets: inherit", 'job "ci" hands secrets: to a called workflow']],
  ],
  [
    "a secret is read outside any job",
    DEFAULT_TOKEN,
    `${DEFAULT_TOKEN}env:\n  TOKEN: \${{ secrets.GITHUB_TOKEN }}\n`,
    RELEASE,
    secrets,
    [["  TOKEN: ${{", "reads the secret GITHUB_TOKEN outside a job"]],
  ],
  [
    "a secret is read after the jobs",
    "          TOKEN: ${{ secrets.GITHUB_TOKEN }}\n",
    "          TOKEN: ${{ secrets.GITHUB_TOKEN }}\ndefaults:\n  run:\n    shell: ${{ secrets.EXTRA_TOKEN }}\n",
    RELEASE,
    secrets,
    [["secrets.EXTRA_TOKEN", "reads the secret EXTRA_TOKEN outside a job"]],
  ],
  [
    "an allowed read is gone",
    "          TOKEN: ${{ secrets.GITHUB_TOKEN }}\n",
    "          TOKEN: unused\n",
    RELEASE,
    secrets,
    [[null, 'job "publish" does not read GITHUB_TOKEN, so its secret allowlist row is stale']],
  ],

  // setup-node's automatic npm cache, off in every setup-node step of a named job.
  ["a named job's setup-node drops package-manager-cache: false", `          ${NO_CACHE}\n`, "", RELEASE, uncached, [["actions/setup-node@", UNCACHED_FINDING]]],
  [
    "a named job's setup-node comments out package-manager-cache: false",
    `          ${NO_CACHE}\n`,
    `          # ${NO_CACHE}\n`,
    RELEASE,
    uncached,
    [["actions/setup-node@", UNCACHED_FINDING]],
  ],
  [
    "a named job's setup-node sets package-manager-cache: true",
    `          ${NO_CACHE}\n`,
    "          package-manager-cache: true\n",
    RELEASE,
    uncached,
    [["actions/setup-node@", UNCACHED_FINDING]],
  ],
  [
    "a named job's setup-node moves the setting out of with:",
    `        with:\n          node-version: 22\n          ${NO_CACHE}\n`,
    `        with:\n          node-version: 22\n        env:\n          ${NO_CACHE}\n`,
    RELEASE,
    uncached,
    [["actions/setup-node@", UNCACHED_FINDING]],
  ],
  [
    "a named job gains a second setup-node step, by a quoted ref, without the setting",
    SETUP_NODE_STEP,
    `${SETUP_NODE_STEP}      - name: Node 24\n        uses: "actions/setup-node@820762786026740c76f36085b0efc47a31fe5020" # v7.0.0\n        with:\n          node-version: 24\n`,
    RELEASE,
    uncached,
    [["- name: Node 24", UNCACHED_FINDING]],
  ],
  [
    "a named job's setup-node keeps the setting inside another input's block scalar",
    `          node-version: 22\n          ${NO_CACHE}\n`,
    `          node-version: |\n            22\n            ${NO_CACHE}\n`,
    RELEASE,
    uncached,
    [["actions/setup-node@", UNCACHED_FINDING]],
  ],
  [
    "a named job's setup-node asks for a cache with cache:",
    `          ${NO_CACHE}\n`,
    `          ${NO_CACHE}\n          cache: npm\n`,
    RELEASE,
    uncached,
    [["actions/setup-node@", 'job "publish" runs setup-node with a cache: input']],
  ],
  [
    "a named job is renamed",
    PUBLISH_HEADER,
    PUBLISH_HEADER.replace("publish:", "ship:"),
    RELEASE,
    uncached,
    [[null, 'has no job "publish", so its uncached-job row is stale']],
  ],
  [
    "a named job stops running setup-node",
    SETUP_NODE_STEP,
    "",
    RELEASE,
    uncached,
    [["  publish:", 'job "publish" runs no setup-node step, so its uncached-job row is stale']],
  ],
];

for (const [name, from, to, file, check, expected] of MUTATIONS) {
  test(`fails when ${name}`, () => {
    const workflows = mutated(from, to, file);
    const source = workflows.find((workflow) => workflow.path === file)!.source;
    const findings = expected.map(([at, text]) => finding(file, source, at, text));
    assert.deepEqual(check(workflows), findings);
    assert.deepEqual(check(withCrlf(workflows)), findings, "with CRLF line endings");
  });
}

// The benign cases, so the checks are known to be strict rather than merely
// brittle: read grants in any spelling, an empty block, comments that name what
// they forbid, and a pin's version comment naming only the major version.
test("read grants, empty blocks and comments pass", () => {
  for (const [from, to, check] of [
    [DEFAULT_TOKEN, "permissions: read-all\n", defaultPermissionViolations],
    [DEFAULT_TOKEN, `${DEFAULT_TOKEN}  # never write here\n  actions: read\n`, defaultPermissionViolations],
    [BUILD_HEADER, `${BUILD_HEADER}    permissions: {}\n`, writeScopes],
    [BUILD_HEADER, `${BUILD_HEADER}    permissions: { contents: read, pull-requests: read }\n`, writeScopes],
    [NPM_TEST, `${NPM_TEST}      # no secrets.ANY here, and no pull_request_target\n`, secrets],
    [NPM_TEST, `${NPM_TEST}      # no pull_request_target or workflow_run either\n`, triggerViolations],
    [NPM_TEST, `${NPM_TEST}      - run: npm run check-secrets # github.token stays unread\n`, secrets],
    ["  pull_request:\n    branches: [main]\n", "  pull_request: { branches: [main] }\n", pullRequestViolations],
    [CHECKOUT, "./.github/actions/setup", pinViolations],
    [CHECKOUT, `${PINNED_CHECKOUT} # v7`, pinViolations],
    // A job no row names may cache on purpose.
    [NPM_TEST, `      - uses: ${SETUP_NODE}\n        with:\n          cache: npm\n${NPM_TEST}`, uncached],
  ] satisfies Array<[string, string, Check]>) {
    assert.deepEqual(check(mutated(from, to)), [], to);
  }
  // The setting quoted, capitalized, behind a comment, or in a flow mapping is the same input.
  assert.deepEqual(uncached(mutated(`          ${NO_CACHE}\n`, `          'package-manager-cache': "False" # no cache\n`, RELEASE)), []);
  assert.deepEqual(
    uncached(mutated(`        with:\n          node-version: 22\n          ${NO_CACHE}\n`, `        with: { registry-url: "https://x#y", ${NO_CACHE} }\n`, RELEASE)),
    [],
  );
  // A flow mapping over several lines reads to its closing brace, even one on a line of its own at the key's indent.
  assert.deepEqual(
    uncached(mutated(`        with:\n          node-version: 22\n          ${NO_CACHE}\n`, `        with: {\n          node-version: 22,\n          ${NO_CACHE}\n        }\n`, RELEASE)),
    [],
  );
  // A # inside a quoted value is part of the value, so it hides neither a branches: filter nor the rest of a flow mapping.
  assert.deepEqual(
    pullRequestViolations(mutated("  pull_request:\n    branches: [main]\n", '  pull_request: { types: ["a #b"], branches: [main] }\n')),
    [],
  );
  assert.deepEqual(pullRequestViolations(mutated(CANCEL, "  cancel-in-progress: \"#{x}\"\n")), []);
  assert.deepEqual(
    uncached(mutated(`        with:\n          node-version: 22\n          ${NO_CACHE}\n`, `        with: { node-version: "22 #lts", ${NO_CACHE} }\n`, RELEASE)),
    [],
  );
  // The release's ci job calls a reusable workflow, so it needs no runs-on.
  assert.deepEqual(jobKeyViolations(clean()), []);
});

test("an allowlist row naming a workflow that is not there is stale", () => {
  assert.deepEqual(writeScopeViolations(clean(), [...WRITE_ALLOWLIST, ["deploy.yml", "publish", "id-token"]]), [
    '.github/workflows/deploy.yml job "publish" does not grant id-token: write, so its write-scope allowlist row is stale',
  ]);
  assert.deepEqual(secretViolations(clean(), [...SECRET_ALLOWLIST, ["deploy.yml", "publish", "NPM_TOKEN"]]), [
    '.github/workflows/deploy.yml job "publish" does not read NPM_TOKEN, so its secret allowlist row is stale',
  ]);
});

test("an uncached-job row needs its workflow, and no row means no finding", () => {
  assert.deepEqual(setupNodeCacheViolations(clean(), [["deploy.yml", "publish"]]), [
    '.github/workflows/deploy.yml has no job "publish", so its uncached-job row is stale',
  ]);
  assert.deepEqual(setupNodeCacheViolations(mutated(`          ${NO_CACHE}\n`, "", RELEASE)), []);
});

test("a workflow that reads no secret takes no allowlist row, and has to be there", () => {
  const read = mutated(NPM_TEST, `${NPM_TEST}        env:\n          TOKEN: \${{ secrets.NPM_TOKEN }}\n`);
  assert.deepEqual(secretViolations(read, [...SECRET_ALLOWLIST, ["ci.yml", "build", "NPM_TOKEN"]]), [
    finding(CI, read[0]!.source, "secrets.NPM_TOKEN", "reads the secret NPM_TOKEN"),
    `${CI} reads no secret, so its secret allowlist row for job "build" cannot stand`,
  ]);
  assert.deepEqual(secretViolations(clean(), SECRET_ALLOWLIST, ["checks.yml"]), ["there is no .github/workflows/checks.yml"]);
  assert.deepEqual(secretViolations(clean(), SECRET_ALLOWLIST, []), []);
});

test("the contract reads the tracked workflows directly in the directory", (t) => {
  const root = tree(t, {
    ".github/workflows/ci.yml": CI_SOURCE,
    ".github/workflows/release.yaml": RELEASE_SOURCE,
    ".github/workflows/README.md": "Not a workflow.\n",
    ".github/workflows/nested/x.yml": "GitHub runs no workflow from here.\n",
  });
  const paths = [CI, ".github/workflows/release.yaml"];
  assert.deepEqual(readWorkflows(root).map(({ path }) => path), paths);
  assert.deepEqual(readWorkflows(root, ".github/workflows/").map(({ path }) => path), paths);
});

test("the contract runs every guarantee with the repo's allowlists", (t) => {
  const root = tree(t, { [CI]: CI_SOURCE, [RELEASE]: RELEASE_SOURCE });
  const options = { root, writeAllowlist: WRITE_ALLOWLIST, secretAllowlist: SECRET_ALLOWLIST, uncachedJobs: UNCACHED_JOBS };
  assert.deepEqual(checkWorkflowContract({ ...options, mustRead: [CI, RELEASE] }), []);
  const crlfRoot = tree(t, Object.fromEntries(withCrlf(clean()).map(({ path, source }) => [path, source])));
  assert.deepEqual(checkWorkflowContract({ ...options, root: crlfRoot }), []);
  assert.deepEqual(checkWorkflowContract({ root }), [
    finding(RELEASE, RELEASE_SOURCE, "    permissions:", 'job "publish" grants packages: write, which is not on the write-scope allowlist'),
    finding(RELEASE, RELEASE_SOURCE, "secrets.GITHUB_TOKEN", 'job "publish" reads the secret GITHUB_TOKEN, which is not on the secret allowlist'),
  ]);
  assert.deepEqual(checkWorkflowContract({ ...options, mustRead: [".github/workflows/deploy.yml"] }), [
    ".github/workflows/deploy.yml is not among the files the check reads",
  ]);
  assert.deepEqual(checkWorkflowContract({ ...options, uncachedJobs: [["release.yml", "build"]] }), [
    `${RELEASE} has no job "build", so its uncached-job row is stale`,
  ]);
});

test("a repo with no workflow fails rather than passing on nothing", (t) => {
  const root = tree(t, { "README.md": "No workflows.\n" });
  assert.deepEqual(checkWorkflowContract({ root }), ["there is no workflow in .github/workflows"]);
});
