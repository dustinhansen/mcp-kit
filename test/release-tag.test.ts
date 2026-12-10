import { test } from "node:test";
import assert from "node:assert/strict";
import { checkReleaseTag, releaseTagViolations, type ReleaseFiles } from "#dist/release-tag.js";
import { tree } from "./tree.ts";

const IMAGE = "ghcr.io/owner/server";
const NAME = "io.github.owner/server";

// A server's release files at `version`, with every field in agreement.
function serverFiles(version = "1.2.0"): ReleaseFiles {
  return {
    pkg: { name: "@owner/server", version, mcpName: NAME },
    lock: { version, packages: { "": { version } } },
    server: {
      name: NAME,
      version,
      packages: [
        { registryType: "npm", identifier: "@owner/server", version },
        { registryType: "oci", identifier: `${IMAGE}:v${version}` },
      ],
    },
    dockerfile: `FROM node:22-slim\nLABEL io.modelcontextprotocol.server.name="${NAME}"\n`,
  };
}

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

test("the check returns a tag's disagreements from a tree, and none from a clean one", (t) => {
  const { pkg, lock, server, dockerfile } = serverFiles();
  const root = tree(t, {
    "package.json": json(pkg),
    "package-lock.json": json(lock),
    "server.json": json(server),
    Dockerfile: dockerfile!,
  });
  assert.deepEqual(checkReleaseTag({ root, tag: "v1.2.0", prerelease: "false", image: IMAGE }), []);
  assert.deepEqual(checkReleaseTag({ root, tag: "v1.3.0", prerelease: "false", image: IMAGE }), [
    'package.json version is "1.2.0", not "1.3.0" from tag "v1.3.0"',
    'package-lock.json version is "1.2.0", not "1.3.0" from tag "v1.3.0"',
    'package-lock.json packages[""].version is "1.2.0", not "1.3.0" from tag "v1.3.0"',
    'server.json version is "1.2.0", not "1.3.0" from tag "v1.3.0"',
    'server.json npm package version is "1.2.0", not "1.3.0" from tag "v1.3.0"',
    'server.json image tag (ghcr.io/owner/server:v…) is "1.2.0", not "1.3.0" from tag "v1.3.0"',
  ]);
});

test("a package with no server.json and no image passes on package.json alone", (t) => {
  const root = tree(t, { "package.json": json({ name: "@owner/kit", version: "0.3.0" }) });
  assert.deepEqual(checkReleaseTag({ root, tag: "v0.3.0", prerelease: "false" }), []);
  assert.deepEqual(checkReleaseTag({ root, tag: "v0.3.1", prerelease: "false" }), [
    'package.json version is "0.3.0", not "0.3.1" from tag "v0.3.1"',
  ]);
});

test("each version field is compared on its own", () => {
  const edits: Array<[label: string, edit: (f: ReleaseFiles) => void]> = [
    ["package.json version", (f) => (f.pkg.version = "0.0.1")],
    ["package-lock.json version", (f) => (f.lock!.version = "0.0.1")],
    ['package-lock.json packages[""].version', (f) => (f.lock!.packages![""]!.version = "0.0.1")],
    ["server.json version", (f) => (f.server!.version = "0.0.1")],
    ["server.json npm package version", (f) => (f.server!.packages![0]!.version = "0.0.1")],
    [`server.json image tag (${IMAGE}:v…)`, (f) => (f.server!.packages![1]!.identifier = `${IMAGE}:v0.0.1`)],
  ];
  for (const [label, edit] of edits) {
    const changed = serverFiles();
    edit(changed);
    assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed, { image: IMAGE }), [`${label} is "0.0.1", not "1.2.0" from tag "v1.2.0"`]);
  }
});

test("an image under another name is reported whole, and with no image named the tag after :v is read", () => {
  const changed = serverFiles();
  changed.server!.packages![1]!.identifier = "ghcr.io/someone/server:v1.2.0";
  assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed, { image: IMAGE }), [
    `server.json image tag (${IMAGE}:v…) is "ghcr.io/someone/server:v1.2.0", not "1.2.0" from tag "v1.2.0"`,
  ]);
  assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed), []);
});

test("the registry name has to match package.json's mcpName and the image label", () => {
  const changed = serverFiles();
  changed.pkg.mcpName = "io.github.owner/other";
  changed.dockerfile = 'FROM node\nLABEL io.modelcontextprotocol.server.name="io.github.owner/other"\n';
  assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed, { image: IMAGE }), [
    `package.json mcpName is "io.github.owner/other", not server.json name "${NAME}"`,
    `Dockerfile:2 io.modelcontextprotocol.server.name label is "io.github.owner/other", not server.json name "${NAME}"`,
  ]);
  // A label on a continued LABEL line is read, with the line its instruction starts on.
  changed.pkg.mcpName = NAME;
  changed.dockerfile = 'FROM node\nLABEL org.opencontainers.image.title=server \\\n  io.modelcontextprotocol.server.name="io.github.owner/other"\n';
  assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed, { image: IMAGE }), [
    `Dockerfile:2 io.modelcontextprotocol.server.name label is "io.github.owner/other", not server.json name "${NAME}"`,
  ]);
  changed.dockerfile = `FROM node\nLABEL io.modelcontextprotocol.server.name='${NAME}'\n`;
  assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed, { image: IMAGE }), []);
  changed.dockerfile = "FROM node\n";
  assert.ok(releaseTagViolations("v1.2.0", "false", changed).includes(
    `Dockerfile has no io.modelcontextprotocol.server.name label for server.json name "${NAME}"`,
  ));
});

test("server.json's npm package has to be package.json's package", () => {
  const changed = serverFiles();
  changed.pkg.name = "@owner/other";
  const npm = changed.server!.packages!.find((entry) => entry.registryType === "npm")!;
  assert.deepEqual(releaseTagViolations("v1.2.0", "false", changed, { image: IMAGE }), [
    `server.json npm package identifier is "${npm.identifier}", not package.json name "@owner/other"`,
  ]);
});

test("a tag that is not v<semver> fails", () => {
  assert.deepEqual(releaseTagViolations("1.2.0", "false", serverFiles()).slice(0, 1), ['tag "1.2.0" is not v<semver>']);
});

test("the prerelease flag has to agree with the version", () => {
  const rc = serverFiles("1.0.0-rc.1");
  const final = serverFiles("1.0.0");
  assert.deepEqual(releaseTagViolations("v1.0.0-rc.1", "true", rc), []);
  assert.deepEqual(releaseTagViolations("v1.0.0-rc.1", "false", rc), ['"1.0.0-rc.1" is a prerelease version but the release is not marked prerelease']);
  assert.deepEqual(releaseTagViolations("v1.0.0", "false", final), []);
  assert.deepEqual(releaseTagViolations("v1.0.0", "true", final), ['the release is marked prerelease but "1.0.0" has no prerelease part']);
  assert.deepEqual(releaseTagViolations("v1.0.0", "", final), [`the release's prerelease flag is "", not "true" or "false"`]);
});
