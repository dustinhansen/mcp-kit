import { test } from "node:test";
import assert from "node:assert/strict";
import { checkReleaseCall, SERVER_RELEASE } from "#dist/release-call.js";
import { crlf, tree } from "./tree.ts";

const SHA = "0123456789abcdef0123456789abcdef01234567";
const PATH = ".github/workflows/release.yml";
const CALL = `${SERVER_RELEASE}@${SHA} # v0.4.0`;
const SCOPES = "      contents: read\n      id-token: write\n      packages: write\n      attestations: write\n";

// A server's release.yml whose release job calls the kit's workflow, with the
// job's needs:, uses: and permissions: lines swappable. The release job's
// header is line 17, its uses: line 19 and its permissions: line 20.
function releaseYml({ needs = "    needs: ci\n", uses = CALL, permissions = `    permissions:\n${SCOPES}` } = {}) {
  return [
    "name: release",
    "",
    "on:",
    "  release:",
    "    types: [published]",
    "",
    "permissions:",
    "  contents: read",
    "",
    "concurrency:",
    "  group: release",
    "",
    "jobs:",
    "  ci:",
    "    uses: ./.github/workflows/ci.yml",
    "",
    "  release:",
    `${needs}    uses: ${uses}`,
    `${permissions}    with:`,
    "      image: ghcr.io/owner/server",
    "",
  ].join("\n");
}

const pkg = (spec: string | null = "0.4.0") =>
  `${JSON.stringify({ name: "@owner/server", version: "1.2.0", devDependencies: spec === null ? {} : { "@dustinhansen/mcp-kit": spec } }, null, 2)}\n`;

function check(t: Parameters<typeof tree>[0], files: Record<string, string>, workflow?: string) {
  return checkReleaseCall({ root: tree(t, { "package.json": pkg(), ...files }), workflow });
}

test("a release.yml that calls server-release.yml at the installed version, after ci, with its scopes passes", (t) => {
  assert.deepEqual(check(t, { [PATH]: releaseYml() }), []);
});

test("a release.yml with CRLF line endings reads as its LF form", (t) => {
  assert.deepEqual(check(t, { [PATH]: crlf(releaseYml()) }), []);
  assert.deepEqual(check(t, { [PATH]: crlf(releaseYml({ needs: "" })) }), check(t, { [PATH]: releaseYml({ needs: "" }) }));
});

test("the check fails when there is no release.yml, or no job in it calls server-release.yml", (t) => {
  assert.deepEqual(check(t, {}), [`there is no ${PATH}`]);
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `someone/mcp-kit/.github/workflows/server-release.yml@${SHA} # v0.4.0` }) }), [
    `${PATH} has no job that calls ${SERVER_RELEASE}`,
  ]);
});

test("the call names the kit at dustinhansen/mcp-kit, and the kit's path under another owner fails", (t) => {
  assert.equal(SERVER_RELEASE, "dustinhansen/mcp-kit/.github/workflows/server-release.yml");
  const elsewhere = `another-owner/mcp-kit/.github/workflows/server-release.yml@${SHA} # v0.4.0`;
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: elsewhere }) }), [`${PATH} has no job that calls ${SERVER_RELEASE}`]);
});

test("the check reads the workflow the repo names", (t) => {
  const workflow = ".github/workflows/publish.yml";
  assert.deepEqual(check(t, { [workflow]: releaseYml() }, workflow), []);
  assert.deepEqual(check(t, { [PATH]: releaseYml() }, workflow), [`there is no ${workflow}`]);
});

test("the call is pinned to a full commit SHA with a vX.Y.Z comment", (t) => {
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `${SERVER_RELEASE}@v0.4.0` }) }), [
    `${PATH}:19 job "release" calls server-release.yml at "v0.4.0", not a full commit SHA`,
  ]);
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `${SERVER_RELEASE}@${SHA.slice(0, 12)} # v0.4.0` }) }), [
    `${PATH}:19 job "release" calls server-release.yml at "${SHA.slice(0, 12)}", not a full commit SHA`,
  ]);
  for (const uses of [`${SERVER_RELEASE}@${SHA}`, `${SERVER_RELEASE}@${SHA} #`]) {
    assert.deepEqual(check(t, { [PATH]: releaseYml({ uses }) }), [
      `${PATH}:19 job "release" calls server-release.yml with no trailing "# vX.Y.Z" comment naming the kit version`,
    ]);
  }
  for (const comment of ["v0", "0.4.0", "v0.4.0 (kit)"]) {
    assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `${SERVER_RELEASE}@${SHA} # ${comment}` }) }), [
      `${PATH}:19 job "release" calls server-release.yml with the comment "${comment}", not "vX.Y.Z" naming the kit version`,
    ]);
  }
  // YAML starts a comment only after whitespace, so this SHA runs on into "#".
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `${SERVER_RELEASE}@${SHA}# v0.4.0` }) }), [
    `${PATH}:19 job "release" calls server-release.yml at "${SHA}#", not a full commit SHA`,
  ]);
  // A quoted reference is the same reference.
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `"${SERVER_RELEASE}@${SHA}" # v0.4.0` }) }), []);
});

test("the pinned version is the exact one package.json installs", (t) => {
  const yml = releaseYml();
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `${SERVER_RELEASE}@${SHA} # v0.3.0` }) }), [
    `${PATH}:19 job "release" calls server-release.yml at v0.3.0, but package.json installs @dustinhansen/mcp-kit 0.4.0`,
  ]);
  assert.deepEqual(check(t, { [PATH]: yml, "package.json": pkg("^0.4.0") }), [
    'package.json asks for @dustinhansen/mcp-kit "^0.4.0", not an exact version',
  ]);
  assert.deepEqual(check(t, { [PATH]: yml, "package.json": pkg(null) }), [
    "package.json does not list @dustinhansen/mcp-kit, which the called verify job runs",
  ]);
  assert.deepEqual(check(t, { [PATH]: releaseYml({ uses: `${SERVER_RELEASE}@${SHA} # v0.5.0-rc.1` }), "package.json": pkg("0.5.0-rc.1") }), []);
  assert.deepEqual(checkReleaseCall({ root: tree(t, { [PATH]: yml }) }), ["there is no package.json"]);
  assert.deepEqual(check(t, { [PATH]: yml, "package.json": "{,}\n" }), ["package.json is not valid JSON"]);
  assert.deepEqual(check(t, { [PATH]: yml, "package.json": "null\n" }), ["package.json is not a JSON object"]);
});

test("the calling job needs ci, in any form needs: takes", (t) => {
  // YAML starts a comment only at a # after a space, so ci#x names another job.
  for (const needs of ["", "    needs: build\n", "    needs: [build]\n", "    needs: ci#x\n"]) {
    assert.deepEqual(check(t, { [PATH]: releaseYml({ needs }) }), [
      `${PATH}:17 job "release" does not need ci, so the release can run before the server's own CI passes`,
    ]);
  }
  for (const needs of ["    needs: [build, ci]\n", '    needs: "ci" # why\n', "    needs:\n      - build\n      - ci\n"]) {
    assert.deepEqual(check(t, { [PATH]: releaseYml({ needs }) }), [], needs);
  }
});

test("the calling job grants exactly the scopes server-release.yml's jobs ask for", (t) => {
  const grant = (scopes: string) => releaseYml({ permissions: `    permissions:${scopes}` });
  const at = `${PATH}:20 job "release"`;

  assert.deepEqual(check(t, { [PATH]: grant(`\n${SCOPES.replace("contents: read", "contents: write")}`) }), [
    `${at} grants contents: write, beyond what server-release.yml's jobs ask for`,
  ]);
  assert.deepEqual(check(t, { [PATH]: grant(`\n${SCOPES}      issues: read\n`) }), [
    `${at} grants issues: read, beyond what server-release.yml's jobs ask for`,
  ]);
  assert.deepEqual(check(t, { [PATH]: grant(" write-all\n") }), [
    `${at} grants write-all, beyond what server-release.yml's jobs ask for`,
  ]);
  assert.deepEqual(check(t, { [PATH]: grant(`\n${SCOPES.replace("      packages: write\n", "")}`) }), [
    `${at} grants packages: none, but server-release.yml's jobs ask for packages: write`,
  ]);
  // read-all reads every scope, which is beyond, and reads where a job asks to write.
  assert.deepEqual(check(t, { [PATH]: grant(" read-all\n") }), [
    `${at} grants read-all, beyond what server-release.yml's jobs ask for`,
    `${at} grants attestations: read, but server-release.yml's jobs ask for attestations: write`,
    `${at} grants id-token: read, but server-release.yml's jobs ask for id-token: write`,
    `${at} grants packages: read, but server-release.yml's jobs ask for packages: write`,
  ]);
  assert.deepEqual(check(t, { [PATH]: releaseYml({ permissions: "" }) }), [
    `${PATH}:17 job "release" declares no permissions:, so the called jobs get the workflow-level grant instead of their own`,
  ]);
  assert.deepEqual(check(t, { [PATH]: grant(`\n${SCOPES.replace("contents: read", "contents: admin")}`) }), [
    `${at} grants contents: admin, which is not none, read or write`,
  ]);
  // The flow form, wrapped, with comments, grants the same.
  assert.deepEqual(
    check(t, { [PATH]: grant(" { contents: read, id-token: write, # OIDC\n      packages: write, attestations: write }\n") }),
    [],
  );
});
