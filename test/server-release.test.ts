// The shape of server-release.yml, the release jobs a server calls: the check
// names, the prerelease guards, the private-repository skips, the OCI labels,
// npm staging and the registry job's environment and anonymous pull check. The
// workflow runs only from a server's release, so these read its raw YAML and
// match literal lines, and run the verify and publish steps' scripts. The
// workflow contract (pins, timeouts, write scopes and secrets) runs on it in
// self.test.ts.
//
// Each sweep is asserted empty over the real file and shown to fail on an edit
// of it, so a sweep that has quietly stopped matching anything cannot pass for
// one that holds.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { MCP_PUBLISHER, publisherPinViolations } from "#dist/publisher-pin.js";
import { SERVER_RELEASE_SCOPES } from "#dist/release-call.js";
import { kitRoot, tree } from "./tree.ts";

const FILE = "server-release.yml";
// A checkout with core.autocrlf on holds the file with CRLF endings, and the
// readers below split on "\n" alone.
const source = readFileSync(join(kitRoot, ".github", "workflows", FILE), "utf8").replace(/\r\n/g, "\n");

type Block = { inline: string; body: string };
type Sweep = (source: string) => string[];

// The lines directly under a `key:` declared at `indent` spaces, up to the next
// line whose own indent is no deeper. Blank and comment lines stay in the block.
function childBlock(text: string, key: string, indent: number): Block | null {
  const prefix = " ".repeat(indent);
  const lines = text.split("\n");
  const at = lines.findIndex((line) => line === `${prefix}${key}:` || line.startsWith(`${prefix}${key}: `));
  if (at === -1) return null;
  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== "" && !line.trim().startsWith("#") && line.match(/^ */)![0].length <= indent) break;
    body.push(line);
  }
  return { inline: lines[at].slice(prefix.length + key.length + 1).trim(), body: body.join("\n") };
}

// Each job under `jobs:`, as its key and the raw text of its block.
function jobBlocks(text: string) {
  const jobsBlock = childBlock(text, "jobs", 0);
  if (jobsBlock === null) return [];
  const jobs: Array<{ name: string; lines: string[] }> = [];
  for (const line of jobsBlock.body.split("\n")) {
    const header = /^ {2}["']?([A-Za-z0-9_-]+)["']?:(?:\s+#.*)?\s*$/.exec(line);
    if (header) jobs.push({ name: header[1], lines: [] });
    else jobs.at(-1)?.lines.push(line);
  }
  return jobs.map((job) => ({ name: job.name, body: job.lines.join("\n") }));
}

// A block's entries as trimmed lines, the inline form included, without
// comment lines. Null when the key is absent.
function blockEntries(block: Block | null) {
  if (block === null) return null;
  return [block.inline, ...block.body.split("\n").map((line) => line.trim())].filter(
    (entry) => entry !== "" && !entry.startsWith("#"),
  );
}

const withoutComment = (text: string) => text.replace(/\s*#.*$/, "").trim();

// A job's lines split into its steps, each starting at a `- ` six spaces in,
// and whatever sits outside them (runs-on, env, permissions).
function jobSegments(jobBody: string) {
  const outside: string[] = [];
  const steps: string[][] = [];
  let step: string[] | null = null;
  for (const line of jobBody.split("\n")) {
    if (/^ {6}- /.test(line)) {
      step = [line];
      steps.push(step);
    } else if (step && (line.trim() === "" || line.trim().startsWith("#") || /^ {7,}/.test(line))) {
      step.push(line);
    } else {
      step = null;
      outside.push(line);
    }
  }
  return { outside, steps };
}

// A step's lines with its leading `- ` turned into indent, so the first key
// reads like every other key in the step.
const stepLines = (lines: string[]) => lines.map((line) => line.replace(/^( *)- /, "$1  "));
const guardLine = (indent: number, guard: string) => `${" ".repeat(indent)}${guard}`;
const carriesGuard = (lines: string[], indent: number, guards: string[]) =>
  guards.some((guard) => stepLines(lines).includes(guardLine(indent, guard)));
const code = (lines: string[]) => lines.map(withoutComment).join("\n");

function job(text: string, name: string) {
  return jobBlocks(text).find((candidate) => candidate.name === name) ?? null;
}

// The job's `needs:`, in list or inline form.
function needsOf(body: string) {
  return (blockEntries(childBlock(body, "needs", 4)) ?? [])
    .flatMap((entry) => withoutComment(entry).replace(/^\[|\]$/g, "").split(","))
    .map((entry) => entry.trim().replace(/^-\s*/, "").replace(/^["']|["']$/g, ""))
    .filter(Boolean);
}

// The workflow runs only when another workflow calls it, with the image and
// the package settings page as required string inputs, and it reads the image
// from its input alone. It sets no concurrency group: github.workflow is the
// caller's name in a called workflow, so the caller's group is the one that
// holds.
const INPUTS = ["image", "package-settings-url"];
const IMAGE_ENV = "IMAGE: ${{ inputs.image }}";

function triggerViolations(text: string) {
  const violations: string[] = [];
  const top = childBlock(text, "on", 0);
  const topKeys = top ? [...top.body.matchAll(/^ {2}([\w-]+):/gm)].map((match) => match[1]) : [];
  if (top?.inline || topKeys.join(",") !== "workflow_call") {
    violations.push(`${FILE} triggers on [${[top?.inline, ...topKeys].filter(Boolean).join(", ")}] rather than workflow_call alone`);
  }
  const inputs = top && childBlock(top.body, "inputs", 4);
  for (const name of INPUTS) {
    const input = inputs && childBlock(inputs.body, name, 6);
    const entries = blockEntries(input ?? null) ?? [];
    if (!input) violations.push(`${FILE} takes no ${name} input`);
    else if (!entries.includes("required: true") || !entries.includes("type: string")) {
      violations.push(`${FILE} input ${name} is not a required string`);
    }
  }
  if (!blockEntries(childBlock(text, "env", 0))?.includes(IMAGE_ENV)) violations.push(`${FILE}'s env does not set ${IMAGE_ENV}`);
  if (childBlock(text, "concurrency", 0) !== null) violations.push(`${FILE} sets a concurrency group of its own`);
  return violations;
}

// The check names a caller's run shows under its calling job: the job key,
// plus the value in parentheses for a one-axis matrix. A renamed job or a
// dropped matrix leg changes what a server's release reports. Each job also
// needs the one before it, so nothing publishes before verify passes.
const CHECK_NAMES = ["verify", "npm", "image-build (linux/amd64)", "image-build (linux/arm64)", "image", "registry"];
const NEEDS: Record<string, string[]> = {
  verify: [],
  npm: ["verify"],
  "image-build": ["verify"],
  image: ["image-build"],
  registry: ["npm", "image"],
};

function checkNameViolations(text: string) {
  const violations: string[] = [];
  const names: string[] = [];
  for (const { name, body } of jobBlocks(text)) {
    if (/^ {4}["']?name["']?[ \t]*:/m.test(body)) violations.push(`${FILE} job "${name}" sets name:, which renames its check`);
    const expected = NEEDS[name];
    if (expected && needsOf(body).sort().join(",") !== [...expected].sort().join(",")) {
      violations.push(`${FILE} job "${name}" needs [${needsOf(body).join(", ")}] rather than [${expected.join(", ")}]`);
    }
    const matrix = blockEntries(childBlock(body, "matrix", 6));
    if (matrix === null) {
      names.push(name);
      continue;
    }
    const axis = matrix.length === 1 ? /^[\w-]+:\s*\[(.*)\]$/.exec(matrix[0]) : null;
    if (!axis) {
      violations.push(`${FILE} job "${name}" has a matrix that is not one inline list, so its check names are not pinned here`);
      continue;
    }
    for (const value of axis[1].split(",")) names.push(`${name} (${value.trim()})`);
  }
  if (names.join("\n") !== CHECK_NAMES.join("\n")) {
    violations.push(`${FILE}'s checks are [${names.join(", ")}] rather than [${CHECK_NAMES.join(", ")}]`);
  }
  return violations;
}

// A prerelease is not yet a version for everyone, so nothing that reaches
// everyone who does not ask for a version may carry one: npm's latest
// dist-tag, the image's :latest tag and the MCP registry entry. Each step or
// job that names :latest, and the registry job, carries exactly this guard
// (the registry job's line adds the visibility guard to it). npm publishes
// under the one expression that picks next for a prerelease.
const PRERELEASE_GUARD = "if: ${{ !github.event.release.prerelease }}";
const PRIVATE_GUARD = "if: ${{ !github.event.repository.private }}";
const REGISTRY_IF = "if: ${{ !github.event.release.prerelease && !github.event.repository.private }}";
const NPM_DIST_TAG = "          DIST_TAG: ${{ github.event.release.prerelease && 'next' || 'latest' }}";
const NPM_PUBLISH = '        run: npm stage publish --tag "$DIST_TAG"';
const namesLatest = (lines: string[]) => lines.some((line) => !/^\s*#/.test(line) && line.includes(":latest"));

function prereleaseViolations(text: string) {
  const violations: string[] = [];
  const jobs = jobBlocks(text);
  let appliesLatest = false;
  if (namesLatest(text.slice(0, text.indexOf("\njobs:")).split("\n"))) violations.push(`${FILE} names :latest outside a job`);
  for (const { name, body } of jobs) {
    const { outside, steps } = jobSegments(body);
    const jobGuarded = carriesGuard(outside, 4, [PRERELEASE_GUARD, REGISTRY_IF]);
    if (name === "registry" && !jobGuarded) violations.push(`${FILE} job "registry" is not skipped on a prerelease`);
    const lines = body.split("\n");
    if (name === "npm" && !(lines.includes(NPM_DIST_TAG) && lines.includes(NPM_PUBLISH))) {
      violations.push(`${FILE} job "npm" does not publish a prerelease under next`);
    }
    if (steps.some((step) => carriesGuard(step, 8, [PRERELEASE_GUARD]) && step.some((line) => /^ {8}run: .*:latest/.test(line)))) {
      appliesLatest = true;
    }
    if (jobGuarded) continue;
    if (namesLatest(outside) || steps.some((step) => namesLatest(step) && !carriesGuard(step, 8, [PRERELEASE_GUARD]))) {
      violations.push(`${FILE} job "${name}" can apply :latest on a prerelease`);
    }
  }
  if (!appliesLatest) violations.push(`${FILE} has no guarded step that applies :latest`);
  return violations;
}

// npm generates no provenance from a private repository, and the registry
// environment can have no reviewer there, so a release from a private
// repository publishes the image alone. The npm and registry jobs each carry
// their own visibility guard, and the image job's attestation step carries one,
// because GitHub's free plan has no artifact attestations for a private
// repository. Nothing else reads the visibility, so the checks and the image
// still run on a private release.
const VISIBILITY_GUARDS: Record<string, string> = { npm: PRIVATE_GUARD, registry: REGISTRY_IF };
const ATTEST = "actions/attest-build-provenance";
const READS_VISIBILITY = /\bgithub\.event\.repository\.(?:private|visibility)\b/;

function visibilityViolations(text: string) {
  const violations: string[] = [];
  const jobs = jobBlocks(text);
  const outsideJobs = text.slice(0, text.indexOf("\njobs:")).split("\n");
  if (outsideJobs.some((line) => READS_VISIBILITY.test(withoutComment(line)))) {
    violations.push(`${FILE} reads the repository's visibility outside a job`);
  }
  for (const [name, guard] of Object.entries(VISIBILITY_GUARDS)) {
    const found = jobs.find((candidate) => candidate.name === name);
    if (!found) violations.push(`${FILE} has no ${name} job`);
    else if (!carriesGuard(jobSegments(found.body).outside, 4, [guard])) {
      violations.push(`${FILE} job "${name}" is not skipped while the repository is private`);
    }
  }
  for (const { name, body } of jobs) {
    if (Object.hasOwn(VISIBILITY_GUARDS, name)) continue;
    let lines = body.split("\n");
    if (name === "image") {
      const { outside, steps } = jobSegments(body);
      const attests = steps.filter((step) => step.some((line) => withoutComment(line).includes(`uses: ${ATTEST}@`)));
      if (attests.length === 0) violations.push(`${FILE} job "image" has no ${ATTEST} step`);
      if (attests.some((step) => !carriesGuard(step, 8, [PRIVATE_GUARD]))) {
        violations.push(`${FILE} job "image" runs ${ATTEST} while the repository is private`);
      }
      const allowed = guardLine(8, PRIVATE_GUARD);
      lines = [...outside, ...steps.flatMap((step) => (attests.includes(step) ? stepLines(step).filter((line) => line !== allowed) : step))];
    }
    if (lines.some((line) => READS_VISIBILITY.test(withoutComment(line)))) {
      violations.push(`${FILE} job "${name}" reads the repository's visibility`);
    }
  }
  return violations;
}

// Each platform image carries metadata-action's OCI labels, so `docker inspect`
// on a running container names the commit and version it was built from. The
// semver rule is the only source of org.opencontainers.image.version.
const META_ID = "        id: meta";
const META_VERSION = "          tags: type=semver,pattern={{version}}";
const BUILD_LABELS = "          labels: ${{ steps.meta.outputs.labels }}";

function labelViolations(text: string) {
  const found = job(text, "image-build");
  if (!found) return [`${FILE} has no image-build job`];
  const { steps } = jobSegments(found.body);
  const usesAction = (step: string[], action: string) => stepLines(step).some((line) => line.startsWith(`        uses: ${action}@`));
  const violations: string[] = [];
  const metaAt = steps.findIndex((step) => usesAction(step, "docker/metadata-action"));
  if (metaAt === -1) violations.push(`${FILE} job "image-build" has no docker/metadata-action step`);
  else {
    const lines = stepLines(steps[metaAt]);
    if (!lines.includes(META_ID)) violations.push(`${FILE} job "image-build"'s metadata-action step is not id: meta`);
    if (!lines.includes(META_VERSION)) violations.push(`${FILE} job "image-build" gives the image no version label`);
  }
  const builds = steps.flatMap((step, at) => (usesAction(step, "docker/build-push-action") ? [{ step, at }] : []));
  if (builds.length === 0) violations.push(`${FILE} job "image-build" has no docker/build-push-action step`);
  if (builds.some(({ step }) => !step.includes(BUILD_LABELS))) {
    violations.push(`${FILE} job "image-build" builds an image without metadata-action's OCI labels`);
  }
  // A step's outputs are empty to the steps before it.
  if (metaAt !== -1 && builds.some(({ at }) => at < metaAt)) {
    violations.push(`${FILE} job "image-build" builds before metadata-action computes the labels`);
  }
  return violations;
}

// The registry validates server.json against both packages, and mcp-publisher
// never retries a refusal. So the registry job runs in the registry
// environment, whose reviewer holds it until the staged npm version is
// approved, and checks the image can be pulled anonymously before it
// publishes. The check stays anonymous, as the registry is, so the job logs in
// to no container registry.
const PUBLIC_PULL = "docker buildx imagetools inspect";
const PUBLISH = '"$RUNNER_TEMP/mcp-publisher" publish';

function registryViolations(text: string) {
  const found = job(text, "registry");
  if (!found) return [`${FILE} has no registry job`];
  const violations: string[] = [];
  const environment = childBlock(found.body, "environment", 4);
  if (environment === null || withoutComment(environment.inline) !== "registry") {
    violations.push(`${FILE} job "registry" does not wait on the registry environment`);
  }
  const { steps } = jobSegments(found.body);
  const pullAt = steps.findIndex((step) => code(step).includes(PUBLIC_PULL));
  const publishAt = steps.findIndex((step) => code(step).includes(PUBLISH));
  if (pullAt === -1) violations.push(`${FILE} job "registry" never checks the image is publicly pullable`);
  if (publishAt === -1) violations.push(`${FILE} job "registry" never runs mcp-publisher publish`);
  if (pullAt !== -1 && publishAt !== -1 && pullAt > publishAt) {
    violations.push(`${FILE} job "registry" publishes before checking the image is publicly pullable`);
  }
  if (steps.some((step) => /docker\/login-action@|docker login/.test(code(step)))) {
    violations.push(`${FILE} job "registry" logs in to a container registry, which the anonymous pull check rules out`);
  }
  return violations;
}

// npm takes a version from this workflow only as staged, and it goes live once
// someone with publish rights approves it with 2FA. So the npm job runs npm
// stage publish and no plain npm publish appears anywhere in the file.
const STAGE_PUBLISH = "npm stage publish";

function stagingViolations(text: string) {
  const violations: string[] = [];
  const npm = job(text, "npm");
  if (!npm) violations.push(`${FILE} has no npm job`);
  else if (!code(npm.body.split("\n")).includes(STAGE_PUBLISH)) violations.push(`${FILE} job "npm" never runs ${STAGE_PUBLISH}`);
  for (const { name, body } of jobBlocks(text)) {
    if (/\bnpm publish\b/.test(code(body.split("\n")))) violations.push(`${FILE} job "${name}" runs a plain npm publish`);
  }
  return violations;
}

// The verify job installs from the lockfile with no install scripts, then runs
// the kit's checkReleaseTag on the tag, the prerelease flag and the image
// input. The check step is matched line for line, and a test below runs its
// script.
const VERIFY_INSTALL = "      - run: npm ci --ignore-scripts";
const VERIFY_CHECK = [
  "      - env:",
  "          TAG: ${{ github.ref_name }}",
  "          PRERELEASE: ${{ github.event.release.prerelease }}",
  "        run: |",
  "          node --input-type=module --eval '",
  '            import { checkReleaseTag } from "@dustinhansen/mcp-kit"',
  "            const { TAG: tag, PRERELEASE: prerelease, IMAGE: image } = process.env",
  "            const violations = image",
  "              ? checkReleaseTag({ root: process.cwd(), tag, prerelease, image })",
  '              : ["IMAGE is empty, so the image tag would go unchecked"]',
  "            for (const violation of violations) console.error(`verify: ${violation}`)",
  "            if (violations.length > 0) process.exit(1)",
  "            console.log(`verify: ${tag} matches every version field`)",
  "          '",
].join("\n");

function verifyViolations(text: string) {
  const found = job(text, "verify");
  if (!found) return [`${FILE} has no verify job`];
  const { outside, steps } = jobSegments(found.body);
  const trimmed = steps.map((step) => {
    const lines = [...step];
    while (lines.length > 0 && (lines.at(-1)!.trim() === "" || lines.at(-1)!.trim().startsWith("#"))) lines.pop();
    return lines.join("\n");
  });
  const violations: string[] = [];
  // A job-level env could replace the workflow's IMAGE for the check.
  if (outside.some((line) => /^ {4}["']?env["']?\s*:/.test(line))) violations.push(`${FILE} job "verify" sets its own env`);
  const install = trimmed.indexOf(VERIFY_INSTALL);
  const check = trimmed.indexOf(VERIFY_CHECK);
  if (install === -1) violations.push(`${FILE} job "verify" does not run npm ci --ignore-scripts`);
  if (check === -1) violations.push(`${FILE} job "verify" does not run the pinned checkReleaseTag step`);
  if (install !== -1 && check !== -1 && install > check) violations.push(`${FILE} job "verify" installs its dependencies after the check`);
  return violations;
}

// The scopes the jobs ask for between them, each at the highest level any job
// asks for it. The workflow-level block counts only while some job has no block
// of its own, since that job is the only one it reaches. checkReleaseCall holds a caller's grant to
// SERVER_RELEASE_SCOPES, so the two have to agree, or a server's release would
// grant too little to start or more than any job uses.
const RANK: Record<string, number> = { none: 0, read: 1, write: 2 };

function scopeViolations(text: string) {
  const violations: string[] = [];
  const asked: Record<string, string> = {};
  const jobs = jobBlocks(text).map(({ name, body }) => ({ where: `${FILE} job "${name}"`, entries: blockEntries(childBlock(body, "permissions", 4)) }));
  const inherits = jobs.some(({ entries }) => entries === null);
  const blocks = [...(inherits ? [{ where: FILE, entries: blockEntries(childBlock(text, "permissions", 0)) }] : []), ...jobs];
  for (const { where, entries } of blocks) {
    for (const entry of entries ?? []) {
      const grant = /^([\w-]+):\s*(none|read|write)$/.exec(withoutComment(entry));
      if (!grant) {
        violations.push(`${where} has the permissions entry "${entry}", which is not one scope and its level`);
        continue;
      }
      if ((RANK[grant[2]] ?? 0) > (RANK[asked[grant[1]]] ?? -1)) asked[grant[1]] = grant[2];
    }
  }
  const listed = (scopes: Record<string, string>) =>
    Object.entries(scopes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([scope, level]) => `${scope}: ${level}`)
      .join(", ");
  if (listed(asked) !== listed(SERVER_RELEASE_SCOPES)) {
    violations.push(`${FILE}'s jobs ask for [${listed(asked)}] rather than SERVER_RELEASE_SCOPES [${listed(SERVER_RELEASE_SCOPES)}]`);
  }
  return violations;
}

// The registry job's mcp-publisher download, held to MCP_PUBLISHER. A server's
// checkPublisherPin compares its own validate download with that export, so the
// export has to be the download this workflow publishes with.
const publisherViolations: Sweep = (text) => publisherPinViolations(FILE, text, "registry");

const SWEEPS: Record<string, Sweep> = {
  publisher: publisherViolations,
  scopes: scopeViolations,
  trigger: triggerViolations,
  checkNames: checkNameViolations,
  prerelease: prereleaseViolations,
  visibility: visibilityViolations,
  labels: labelViolations,
  registry: registryViolations,
  staging: stagingViolations,
  verify: verifyViolations,
};

test("server-release.yml runs on workflow_call alone, with required image and package-settings-url inputs and no concurrency group", () => {
  assert.deepEqual(triggerViolations(source), []);
});

test("server-release.yml reports the pinned check names, each job needing the one before it", () => {
  assert.deepEqual(checkNameViolations(source), []);
});

test("server-release.yml applies :latest and lists the registry entry only off a prerelease", () => {
  assert.deepEqual(prereleaseViolations(source), []);
});

test("server-release.yml skips npm, the registry entry and the image attestation while the repository is private, and nothing else", () => {
  assert.deepEqual(visibilityViolations(source), []);
});

test("server-release.yml builds each platform image with metadata-action's OCI labels and a version", () => {
  assert.deepEqual(labelViolations(source), []);
});

test("server-release.yml holds the registry job for its environment and an anonymous pull of the image", () => {
  assert.deepEqual(registryViolations(source), []);
});

test("server-release.yml stages the npm version", () => {
  assert.deepEqual(stagingViolations(source), []);
});

test("server-release.yml's verify job installs from the lockfile and runs the kit's checkReleaseTag", () => {
  assert.deepEqual(verifyViolations(source), []);
});

test("server-release.yml's jobs ask for the scopes SERVER_RELEASE_SCOPES names, which checkReleaseCall holds a caller to", () => {
  assert.deepEqual(scopeViolations(source), []);
});

test("server-release.yml's registry job downloads the mcp-publisher MCP_PUBLISHER names", () => {
  assert.deepEqual(publisherViolations(source), []);
});

// Each edit must change the file, and the named sweep must then report exactly
// the expected violations.
const lineOf = (text: string) => source.slice(0, source.indexOf(text)).split("\n").length;
const OTHER_URL = MCP_PUBLISHER.url.replace("v1.8.1", "v1.9.0");
const OTHER_SHA = "0".repeat(64);

const MUTATIONS: Array<[name: string, from: string, to: string, sweep: keyof typeof SWEEPS, expected: string[]]> = [
  [
    "the registry job downloads a different mcp-publisher",
    `URL: ${MCP_PUBLISHER.url}`,
    `URL: ${OTHER_URL}`,
    "publisher",
    [`${FILE}:${lineOf(`URL: ${MCP_PUBLISHER.url}`)} job "registry" downloads ${OTHER_URL}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.url}`],
  ],
  [
    "the registry job checks mcp-publisher against a different SHA-256",
    `SHA256: ${MCP_PUBLISHER.sha256}`,
    `SHA256: ${OTHER_SHA}`,
    "publisher",
    [`${FILE}:${lineOf(`SHA256: ${MCP_PUBLISHER.sha256}`)} job "registry" checks mcp-publisher against SHA-256 ${OTHER_SHA}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.sha256}`],
  ],
  [
    "the only job asking to write attestations asks to read them",
    "      attestations: write\n",
    "      attestations: read\n",
    "scopes",
    [
      `${FILE}'s jobs ask for [attestations: read, contents: read, id-token: write, packages: write] rather than SERVER_RELEASE_SCOPES [attestations: write, contents: read, id-token: write, packages: write]`,
    ],
  ],
  [
    "a job asks for a scope SERVER_RELEASE_SCOPES does not name",
    "      id-token: write\n    environment: registry\n",
    "      id-token: write\n      issues: write\n    environment: registry\n",
    "scopes",
    [
      `${FILE}'s jobs ask for [attestations: write, contents: read, id-token: write, issues: write, packages: write] rather than SERVER_RELEASE_SCOPES [attestations: write, contents: read, id-token: write, packages: write]`,
    ],
  ],
  [
    "the workflow also runs on a release",
    "on:\n  workflow_call:\n",
    "on:\n  release:\n    types: [published]\n  workflow_call:\n",
    "trigger",
    [`${FILE} triggers on [release, workflow_call] rather than workflow_call alone`],
  ],
  [
    "the image input is optional",
    "      image:\n        description: The image name without its tag, such as ghcr.io/owner/server. server.json's oci entry has to use it.\n        required: true\n",
    "      image:\n        description: The image name without its tag, such as ghcr.io/owner/server. server.json's oci entry has to use it.\n        required: false\n",
    "trigger",
    [`${FILE} input image is not a required string`],
  ],
  [
    "the workflow sets its own concurrency group",
    "env:\n  IMAGE:",
    "concurrency:\n  group: release-${{ github.ref }}\n\nenv:\n  IMAGE:",
    "trigger",
    [`${FILE} sets a concurrency group of its own`],
  ],
  [
    "the image comes from somewhere other than the input",
    "  IMAGE: ${{ inputs.image }}",
    "  IMAGE: ghcr.io/owner/server",
    "trigger",
    [`${FILE}'s env does not set ${IMAGE_ENV}`],
  ],
  [
    "a job renames its check",
    "  image:\n    needs: image-build\n",
    "  image:\n    name: Image\n    needs: image-build\n",
    "checkNames",
    [`${FILE} job "image" sets name:, which renames its check`],
  ],
  [
    "the arm64 leg is dropped",
    "        platform: [linux/amd64, linux/arm64]",
    "        platform: [linux/amd64]",
    "checkNames",
    [`${FILE}'s checks are [verify, npm, image-build (linux/amd64), image, registry] rather than [${CHECK_NAMES.join(", ")}]`],
  ],
  [
    "npm no longer waits on verify",
    "  npm:\n    needs: verify\n",
    "  npm:\n",
    "checkNames",
    [`${FILE} job "npm" needs [] rather than [verify]`],
  ],
  [
    ":latest moves on a prerelease",
    "      - name: Move :latest to this release\n        if: ${{ !github.event.release.prerelease }}\n",
    "      - name: Move :latest to this release\n",
    "prerelease",
    [`${FILE} job "image" can apply :latest on a prerelease`, `${FILE} has no guarded step that applies :latest`],
  ],
  [
    "npm publishes a prerelease under latest",
    "${{ github.event.release.prerelease && 'next' || 'latest' }}",
    "latest",
    "prerelease",
    [`${FILE} job "npm" does not publish a prerelease under next`],
  ],
  [
    "the registry job keeps only its visibility guard",
    `    ${REGISTRY_IF}\n`,
    `    ${PRIVATE_GUARD}\n`,
    "prerelease",
    [`${FILE} job "registry" is not skipped on a prerelease`],
  ],
  [
    "npm runs from a private repository",
    `  npm:\n    needs: verify\n    ${PRIVATE_GUARD}\n`,
    "  npm:\n    needs: verify\n",
    "visibility",
    [`${FILE} job "npm" is not skipped while the repository is private`],
  ],
  [
    "the attestation runs from a private repository",
    `        ${PRIVATE_GUARD}\n        with:\n          subject-name:`,
    "        with:\n          subject-name:",
    "visibility",
    [`${FILE} job "image" runs ${ATTEST} while the repository is private`],
  ],
  [
    "the image build is skipped while the repository is private",
    "  image-build:\n    needs: verify\n",
    `  image-build:\n    needs: verify\n    ${PRIVATE_GUARD}\n`,
    "visibility",
    [`${FILE} job "image-build" reads the repository's visibility`],
  ],
  [
    "the whole workflow reads the visibility",
    "env:\n  IMAGE: ${{ inputs.image }}\n",
    "env:\n  IMAGE: ${{ inputs.image }}\n  PRIVATE: ${{ github.event.repository.private }}\n",
    "visibility",
    [`${FILE} reads the repository's visibility outside a job`],
  ],
  [
    "the image gets no OCI labels",
    BUILD_LABELS + "\n",
    "",
    "labels",
    [`${FILE} job "image-build" builds an image without metadata-action's OCI labels`],
  ],
  [
    "the image gets no version label",
    META_VERSION + "\n",
    "",
    "labels",
    [`${FILE} job "image-build" gives the image no version label`],
  ],
  [
    "the registry job runs outside its environment",
    "    environment: registry\n",
    "",
    "registry",
    [`${FILE} job "registry" does not wait on the registry environment`],
  ],
  [
    "the registry job never checks the anonymous pull",
    "            docker buildx imagetools inspect \"$IMAGE:$TAG\" > /dev/null\n",
    "            true\n",
    "registry",
    [`${FILE} job "registry" never checks the image is publicly pullable`],
  ],
  [
    "the registry job logs in to GHCR",
    "      - name: Install mcp-publisher v1.8.1\n",
    "      - uses: docker/login-action@dbcb813823bdd20940b903addbd779551569679f # v4.6.0\n      - name: Install mcp-publisher v1.8.1\n",
    "registry",
    [`${FILE} job "registry" logs in to a container registry, which the anonymous pull check rules out`],
  ],
  [
    "npm publishes straight to latest",
    'run: npm stage publish --tag "$DIST_TAG"',
    'run: npm publish --tag "$DIST_TAG"',
    "staging",
    [`${FILE} job "npm" never runs ${STAGE_PUBLISH}`, `${FILE} job "npm" runs a plain npm publish`],
  ],
  [
    "the verify install runs package scripts",
    VERIFY_INSTALL + "\n",
    "      - run: npm ci\n",
    "verify",
    [`${FILE} job "verify" does not run npm ci --ignore-scripts`],
  ],
  [
    "the verify check leaves the image out",
    "checkReleaseTag({ root: process.cwd(), tag, prerelease, image })",
    "checkReleaseTag({ root: process.cwd(), tag, prerelease })",
    "verify",
    [`${FILE} job "verify" does not run the pinned checkReleaseTag step`],
  ],
  [
    "the verify job sets its own IMAGE",
    "  verify:\n    runs-on: ubuntu-24.04\n",
    "  verify:\n    runs-on: ubuntu-24.04\n    env:\n      IMAGE: ghcr.io/owner/other\n",
    "verify",
    [`${FILE} job "verify" sets its own env`],
  ],
];

for (const [name, from, to, sweep, expected] of MUTATIONS) {
  test(`fails when ${name}`, () => {
    assert.ok(source.includes(from), `the anchor for "${name}" is not in ${FILE}`);
    const mutated = source.replace(from, to);
    assert.notEqual(mutated, source);
    assert.deepEqual(SWEEPS[sweep](mutated), expected);
  });
}

// The check step's script as the runner gets it: the `run: |` block with the
// block's own indent removed.
function verifyScript() {
  return runScript(VERIFY_CHECK.split("\n"), 0);
}

// The `run: |` block of the step starting at line `from`, as the runner gets
// it: every line up to the step's end, with the block's own indent removed.
function runScript(lines: string[], from: number) {
  const run = lines.indexOf("        run: |", from);
  assert.notEqual(run, -1, "the step has no run: | block");
  const body: string[] = [];
  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== "" && !line.startsWith(" ".repeat(10))) break;
    body.push(line.slice(10));
  }
  return body.join("\n");
}

const IMAGE = "ghcr.io/owner/server";
const NAME = "io.github.owner/server";
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

test("the verify step passes a server's tag and refuses a tag, flag or image that disagrees", (t) => {
  const version = "1.2.0";
  const root = tree(t, {
    "package.json": json({ name: "@owner/server", version, mcpName: NAME }),
    "package-lock.json": json({ version, packages: { "": { version } } }),
    "server.json": json({
      name: NAME,
      version,
      packages: [
        { registryType: "npm", identifier: "@owner/server", version },
        { registryType: "oci", identifier: `${IMAGE}:v${version}` },
      ],
    }),
    Dockerfile: `FROM node:22-slim\nLABEL io.modelcontextprotocol.server.name="${NAME}"\n`,
  });
  // The server's dev dependency on the kit, as npm ci would install it.
  mkdirSync(join(root, "node_modules", "@dustinhansen"), { recursive: true });
  symlinkSync(kitRoot, join(root, "node_modules", "@dustinhansen", "mcp-kit"), "dir");

  // Run the way the runner runs it, with bash's -eo pipefail, the node running
  // this suite first on PATH and the workflow's IMAGE from the input.
  const run = (env: { TAG: string; PRERELEASE: string; IMAGE?: string }) => {
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", verifyScript()], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ""}`, IMAGE, ...env },
    });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  };

  assert.deepEqual(run({ TAG: `v${version}`, PRERELEASE: "false" }), {
    code: 0,
    stdout: `verify: v${version} matches every version field\n`,
    stderr: "",
  });
  const refusals: Array<[env: { TAG: string; PRERELEASE: string; IMAGE?: string }, expected: string]> = [
    [{ TAG: "v1.3.0", PRERELEASE: "false" }, 'verify: package.json version is "1.2.0", not "1.3.0"'],
    [{ TAG: `v${version}`, PRERELEASE: "true" }, `verify: the release is marked prerelease but "${version}" has no prerelease part`],
    [{ TAG: `v${version}`, PRERELEASE: "false", IMAGE: "ghcr.io/owner/other" }, "server.json image tag"],
    [{ TAG: `v${version}`, PRERELEASE: "false", IMAGE: "" }, "verify: IMAGE is empty"],
  ];
  for (const [env, expected] of refusals) {
    const result = run(env);
    assert.equal(result.code, 1, JSON.stringify(env));
    assert.ok(result.stderr.includes(expected), `${JSON.stringify(env)}: ${result.stderr}`);
  }
});

// The registry step's script as the runner gets it, read from the file rather
// than pinned, so the test runs whatever the workflow ships.
function publishScript() {
  const lines = source.split("\n");
  const name = lines.findIndex((line) => line.startsWith("      - name: Publish server.json"));
  assert.notEqual(name, -1, `${FILE} has no "Publish server.json" step`);
  return runScript(lines, name);
}

// A stand-in for mcp-publisher. login always works. publish answers with the
// registry's duplicate-version refusal, or with a different failure until the
// attempt named by SUCCEED_ON, and counts its calls.
const FAKE_PUBLISHER = `#!/usr/bin/env bash
[ "$1" = login ] && exit 0
echo x >> "$RUNNER_TEMP/publishes"
n=$(wc -l < "$RUNNER_TEMP/publishes")
if [ "$MODE" = duplicate ]; then
  echo 'Error: publish failed: server returned status 400: {"title":"Bad Request","status":400,"detail":"Failed to publish server","errors":[{"message":"invalid version: cannot publish duplicate version: io.github.owner/server@1.2.0 already exists"}]}' >&2
  exit 1
fi
if [ "$n" -ge "\${SUCCEED_ON:-99}" ]; then echo published; exit 0; fi
echo 'Error: publish failed: server returned status 400: npm package @owner/server@1.2.0 not found' >&2
exit 1
`;

test("the registry step stops on a version the registry already holds and retries anything else", (t) => {
  const run = (env: { MODE: string; SUCCEED_ON?: string }) => {
    const temp = tree(t, { "mcp-publisher": FAKE_PUBLISHER });
    chmodSync(join(temp, "mcp-publisher"), 0o755);
    // GitHub's default shell for a run step on Linux is bash -e.
    const result = spawnSync("bash", ["-e", "-c", publishScript()], {
      cwd: temp,
      encoding: "utf8",
      env: { ...process.env, RUNNER_TEMP: temp, BACKOFF: "0 0 0", ...env },
    });
    const publishes = readFileSync(join(temp, "publishes"), "utf8").split("\n").filter(Boolean).length;
    return { code: result.status, publishes, stdout: result.stdout };
  };

  const duplicate = run({ MODE: "duplicate" });
  assert.equal(duplicate.code, 1);
  assert.equal(duplicate.publishes, 1);
  assert.ok(
    duplicate.stdout.includes("::error::The MCP registry already holds io.github.owner/server@1.2.0,"),
    duplicate.stdout,
  );
  assert.ok(!duplicate.stdout.includes("retrying in"), duplicate.stdout);

  const propagating = run({ MODE: "missing" });
  assert.equal(propagating.code, 1);
  assert.equal(propagating.publishes, 4);
  assert.equal(propagating.stdout.match(/publish failed; retrying in 0s/g)?.length, 3);

  const late = run({ MODE: "missing", SUCCEED_ON: "3" });
  assert.equal(late.code, 0);
  assert.equal(late.publishes, 3);
  assert.ok(late.stdout.endsWith("published\n"), late.stdout);
});
