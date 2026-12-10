// The kit holds itself to its own checks, the way a server using it would.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkEmittedArtifact,
  checkIssueFormLabels,
  checkReleaseTag,
  checkTypeScriptOnly,
  checkWorkflowContract,
  sweepDocVoice,
  sweepEmDashes,
  sweepEnvBlocks,
  sweepLoopbackPorts,
  sweepNarration,
  sweepSemicolons,
} from "#dist/index.js";
import { kitRoot as root } from "./tree.ts";

const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };

// The public docs and both issue forms, so a pathspec that stops matching one fails.
const DOCS = ["README.md", "AGENTS.md", "CONTRIBUTING.md", "SECURITY.md", "CHANGELOG.md", "docs/publishing.md"];
const FORMS = [".github/ISSUE_TEMPLATE/bug_report.yml", ".github/ISSUE_TEMPLATE/feature_request.yml"];

test("the kit's docs, issue forms and npm listing pass the doc-voice check", () => {
  assert.deepEqual(sweepDocVoice({ root, mustRead: [...DOCS, ...FORMS], packageJson: "package.json" }), []);
});

test("every label the kit's issue forms name is created in docs/publishing.md or is a GitHub default", () => {
  assert.deepEqual(checkIssueFormLabels({ root, mustRead: FORMS }), []);
});

test("the kit's sources have no em dash", () => {
  assert.deepEqual(sweepEmDashes({ root, paths: ["src"], mustRead: ["src/index.ts", "src/sweep.ts"] }), []);
});

test("the kit's sources have no semicolon in a string or a comment", () => {
  assert.deepEqual(sweepSemicolons({ root, paths: ["src"], mustRead: ["src/index.ts", "src/semicolon.ts"] }), []);
});

test("no source, test or workflow file in the kit narrates history", () => {
  // These 2 files list the terms the check looks for.
  const skip = ["src/narration.ts", "test/narration.test.ts"];
  assert.deepEqual(
    sweepNarration({ root, skip, mustRead: ["src/index.ts", "test/self.test.ts", ".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/server-release.yml", "scripts/verify-release-tag.ts"] }),
    [],
  );
});

test("no tracked file in the kit is JavaScript", () => {
  assert.deepEqual(checkTypeScriptOnly({ root, mustRead: ["src/index.ts", "test/self.test.ts"] }), []);
});

test("the kit's workflows hold to the workflow contract, with write scopes only in the publishing jobs", () => {
  assert.deepEqual(
    checkWorkflowContract({
      root,
      writeAllowlist: [
        // Trusted publishing exchanges the job's OIDC token for npm's, and
        // provenance signs with it. That is the only write the kit's own
        // release needs.
        ["release.yml", "npm", "id-token"],
        // The release jobs servers call. npm and the registry log in through
        // OIDC, each image job pushes to GHCR, and the image job signs its
        // attestation with an OIDC token.
        ["server-release.yml", "npm", "id-token"],
        ["server-release.yml", "image-build", "packages"],
        ["server-release.yml", "image", "packages"],
        ["server-release.yml", "image", "attestations"],
        ["server-release.yml", "image", "id-token"],
        ["server-release.yml", "registry", "id-token"],
      ],
      // The GHCR logins read the job token, and nothing else reads a secret.
      secretAllowlist: [
        ["server-release.yml", "image-build", "GITHUB_TOKEN"],
        ["server-release.yml", "image", "GITHUB_TOKEN"],
      ],
      // Each verify and npm job installs from the lockfile alone, so none may
      // pick up setup-node's automatic npm cache.
      uncachedJobs: [
        ["release.yml", "verify"],
        ["release.yml", "npm"],
        ["server-release.yml", "verify"],
        ["server-release.yml", "npm"],
      ],
      mustRead: [".github/workflows/ci.yml", ".github/workflows/release.yml", ".github/workflows/server-release.yml"],
    }),
    [],
  );
});

test("the kit's docs have no broken .env block and publish no port beyond loopback", () => {
  assert.deepEqual(sweepEnvBlocks({ root, mustRead: DOCS }), []);
  assert.deepEqual(sweepLoopbackPorts({ root, mustRead: ["README.md", ".github/workflows/ci.yml"] }), []);
});

test("a release of package.json's version passes the release-tag check, with no server.json and no image", () => {
  assert.deepEqual(checkReleaseTag({ root, tag: `v${version}`, prerelease: String(version.includes("-")) }), []);
});

test("the release workflow's verify step refuses a tag or prerelease flag that disagrees with package.json", () => {
  const verify = (tag: string, prerelease = "false") =>
    spawnSync(process.execPath, ["scripts/verify-release-tag.ts", tag, prerelease], { cwd: root, encoding: "utf8" });

  const good = verify(`v${version}`);
  assert.equal(good.status, 0, good.stderr);

  const bad = verify("v99.0.0");
  assert.equal(bad.status, 1);
  assert.ok(bad.stderr.includes(`package.json version is "${version}", not "99.0.0"`), bad.stderr);

  // The flag decides npm's dist-tag, so a final version released as a prerelease is refused too.
  const flag = verify(`v${version}`, "true");
  assert.equal(flag.status, 1);
  assert.ok(flag.stderr.includes("marked prerelease"), flag.stderr);
});

test("the kit's npm package holds dist/, the README and the LICENSE, and nothing else", () => {
  // --ignore-scripts skips prepack: npm test has just built dist/.
  const [pack] = JSON.parse(
    execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], { cwd: root, encoding: "utf8" }),
  ) as Array<{ files: Array<{ path: string }> }>;
  const outside = pack!.files
    .map(({ path }) => path)
    .filter((path) => !path.startsWith("dist/") && !["package.json", "README.md", "LICENSE"].includes(path));
  assert.deepEqual(outside, []);
  assert.ok(pack!.files.some(({ path }) => path === "dist/index.js"));
});

test("the kit packs, installs from the tarball into an empty directory and imports by name", async () => {
  // The kit has no dependencies, so the install needs nothing beyond the tarball.
  assert.deepEqual(await checkEmittedArtifact({ root, offline: true }), []);
});
