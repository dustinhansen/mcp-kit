// Each case packs a tiny package with no dependencies and installs it with
// --offline, so no case reads the network. The Node binary cases stand in a
// shell script for the other Node, so they need a POSIX shell.

import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkEmittedArtifact } from "#dist/emitted-artifact.js";
import { tree } from "./tree.ts";

const pkg = (files: string[]) =>
  JSON.stringify({ name: "@kit-test/pkg", version: "1.0.0", type: "module", exports: { ".": "./dist/index.js" }, files });

test("a package whose entry point is left out of files is caught, and one that ships it passes", async (t) => {
  const broken = tree(t, { "package.json": pkg(["lib"]), "dist/index.js": "export const a = 1;\n", "lib/b.js": "export {};\n" });
  assert.deepEqual(await checkEmittedArtifact({ root: broken, offline: true }), [
    'package.json exports["."] names ./dist/index.js, which the packed package lacks',
  ]);

  const clean = tree(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  assert.deepEqual(await checkEmittedArtifact({ root: clean, offline: true }), []);
});

test("main, types and bin are checked, a wildcard export is not, and the pack runs no prepack script", async (t) => {
  const entries = (files: string[]) =>
    JSON.stringify({
      name: "@kit-test/pkg",
      version: "1.0.0",
      type: "module",
      main: "./lib/main.js",
      types: "./dist/index.d.ts",
      bin: { pkg: "./bin/pkg.js" },
      exports: { ".": "./dist/index.js", "./*": "./dist/*.js" },
      files,
      scripts: { prepack: "exit 1" },
    });
  const sources = { "lib/main.js": "export {};\n", "dist/index.js": "export const a = 1;\n", "dist/index.d.ts": "export declare const a: number;\n", "bin/pkg.js": "export {};\n" };
  // npm packs a bin file whatever files says, so the broken tree has none to pack.
  const { "bin/pkg.js": _bin, ...withoutBin } = sources;
  const broken = tree(t, { "package.json": entries(["dist/index.js"]), ...withoutBin });
  assert.deepEqual(await checkEmittedArtifact({ root: broken, offline: true }), [
    "package.json main names ./lib/main.js, which the packed package lacks",
    "package.json types names ./dist/index.d.ts, which the packed package lacks",
    'package.json bin["pkg"] names ./bin/pkg.js, which the packed package lacks',
  ]);

  const clean = tree(t, { "package.json": entries(["dist", "bin", "lib"]), ...sources });
  assert.deepEqual(await checkEmittedArtifact({ root: clean, offline: true }), []);
});

test("a package with no name is caught before anything is packed", async (t) => {
  const root = tree(t, { "package.json": JSON.stringify({ version: "1.0.0" }) });
  assert.deepEqual(await checkEmittedArtifact({ root, offline: true }), ["package.json has no name, so the packed package can't be installed by one"]);
});

test("a package that fails to import by name is caught", async (t) => {
  const root = tree(t, { "package.json": pkg(["dist"]), "dist/index.js": 'import "./missing.js";\n' });
  const [violation, ...rest] = await checkEmittedArtifact({ root, offline: true });
  assert.deepEqual(rest, []);
  assert.match(violation!, /^the packed package fails: .*ERR_MODULE_NOT_FOUND/s);
});

test("a repo's own run gets the installed package, and a run that throws is caught", async (t) => {
  const root = tree(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  let read = "";
  const passed = await checkEmittedArtifact({
    root,
    offline: true,
    run: ({ packageDir, name }) => {
      assert.equal(name, "@kit-test/pkg");
      read = readFileSync(join(packageDir, "dist/index.js"), "utf8");
    },
  });
  assert.deepEqual(passed, []);
  assert.equal(read, "export const a = 1;\n");

  const failed = await checkEmittedArtifact({ root, offline: true, run: () => assert.fail("the server did not start") });
  assert.deepEqual(failed, ["the packed package fails: the server did not start"]);
});

// A packed tarball of `files`, as a release step would hand one over.
function packed(t: TestContext, files: Record<string, string>): string {
  const out = mkdtempSync(join(tmpdir(), "mcp-kit-packed-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const root = tree(t, files);
  const [{ filename }] = JSON.parse(
    execFileSync("npm", ["pack", "--ignore-scripts", "--json", "--pack-destination", out], { cwd: root, encoding: "utf8" }),
  ) as [{ filename: string }];
  return join(out, filename);
}

test("a tarball passed in is installed in place of packing root", async (t) => {
  // root ships its entry point, so only the tarball can fail the check.
  const root = tree(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  const broken = packed(t, { "package.json": pkg(["lib"]), "dist/index.js": "export const a = 1;\n", "lib/b.js": "export {};\n" });
  assert.deepEqual(await checkEmittedArtifact({ root, tarball: broken, offline: true }), [
    'package.json exports["."] names ./dist/index.js, which the packed package lacks',
  ]);

  // And root lacks dist/, so only the tarball can pass it.
  const bare = tree(t, { "package.json": pkg(["dist"]) });
  const clean = packed(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  assert.deepEqual(await checkEmittedArtifact({ root: bare, tarball: clean, offline: true }), []);
});

test("a tarball holding a different package than root's is caught", async (t) => {
  const root = tree(t, { "package.json": pkg(["dist"]) });
  const other = packed(t, {
    "package.json": JSON.stringify({ name: "@kit-test/other", version: "1.0.0", type: "module", exports: { ".": "./dist/index.js" }, files: ["dist"] }),
    "dist/index.js": "export const a = 1;\n",
  });
  assert.deepEqual(await checkEmittedArtifact({ root, tarball: other, offline: true }), [
    "the tarball does not install @kit-test/pkg, the name root's package.json gives",
  ]);
});

test("with a tarball, the entry points come from the package.json packed in it", async (t) => {
  // root names an entry point the tarball ships, and the tarball's own
  // package.json names one it lacks.
  const root = tree(t, { "package.json": pkg(["dist"]) });
  const drifted = packed(t, {
    "package.json": JSON.stringify({ name: "@kit-test/pkg", version: "1.0.1", type: "module", exports: { ".": "./dist/index.js", "./extra": "./dist/extra.js" }, files: ["dist"] }),
    "dist/index.js": "export const a = 1;\n",
  });
  assert.deepEqual(await checkEmittedArtifact({ root, tarball: drifted, offline: true }), [
    'package.json exports["./extra"] names ./dist/extra.js, which the packed package lacks',
  ]);
});

test("a tarball path that names no file is caught, and a relative one resolves against root", async (t) => {
  const root = tree(t, { "package.json": pkg(["dist"]) });
  const [violation, ...rest] = await checkEmittedArtifact({ root, tarball: "no-such.tgz", offline: true });
  assert.deepEqual(rest, []);
  assert.match(violation!, /^the packed package fails: npm install /);

  const clean = packed(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  copyFileSync(clean, join(root, "pkg.tgz"));
  assert.deepEqual(await checkEmittedArtifact({ root, tarball: "pkg.tgz", offline: true }), []);
});

// A stand-in for another Node binary: a script that leaves a mark and hands
// its arguments to the Node running the tests, or one that always fails.
function nodeBinary(t: TestContext, works: boolean): { path: string; mark: string } {
  const dir = mkdtempSync(join(tmpdir(), "mcp-kit-node-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "node");
  const mark = join(dir, "ran");
  const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;
  const body = works ? `touch ${quote(mark)}\nexec ${quote(process.execPath)} "$@"` : 'echo "not a node" >&2\nexit 1';
  writeFileSync(path, `#!/bin/sh\n${body}\n`);
  chmodSync(path, 0o755);
  return { path, mark };
}

test("the default run imports the package under the Node binary passed in", async (t) => {
  const root = tree(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  const node = nodeBinary(t, true);
  assert.deepEqual(await checkEmittedArtifact({ root, offline: true, node: node.path }), []);
  assert.ok(existsSync(node.mark), "the import ran under the binary passed in");

  const broken = nodeBinary(t, false);
  const [violation, ...rest] = await checkEmittedArtifact({ root, offline: true, node: broken.path });
  assert.deepEqual(rest, []);
  assert.match(violation!, /^the packed package fails: .*not a node/s);
});

test("a repo's own run gets the Node binary, which defaults to the running one", async (t) => {
  const root = tree(t, { "package.json": pkg(["dist"]), "dist/index.js": "export const a = 1;\n" });
  const seen: string[] = [];
  const run = ({ node }: { node: string }) => void seen.push(node);
  assert.deepEqual(await checkEmittedArtifact({ root, offline: true, run }), []);
  assert.deepEqual(await checkEmittedArtifact({ root, offline: true, node: "/opt/node24/bin/node", run }), []);
  assert.deepEqual(seen, [process.execPath, "/opt/node24/bin/node"]);
});
