// The README is the kit's contract, so these hold it to the code: its example
// runs against the packed kit, and its reference names every export.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkEmittedArtifact } from "#dist/index.js";
import { kitRoot as root } from "./tree.ts";

const readme = readFileSync(join(root, "README.md"), "utf8");

/** The text under `## <heading>`, up to the next `## ` heading. */
function section(heading: string): string {
  const start = readme.indexOf(`\n## ${heading}\n`);
  assert.notEqual(start, -1, `no "## ${heading}" in README.md`);
  const end = readme.indexOf("\n## ", start + 1);
  return readme.slice(start, end === -1 ? undefined : end);
}

/** The body of the first fence of `kind` in the `## <heading>` section. */
function fence(heading: string, kind: string): string {
  const body = new RegExp("^```" + kind + "\\n([\\s\\S]*?)^```$", "m").exec(section(heading))?.[1];
  assert.ok(body, `no \`\`\`${kind} block under "## ${heading}" in README.md`);
  return body;
}

test("the README's example fails on a doc that breaks the check, with the output the README shows, and passes a clean one", async () => {
  const example = fence("Example", "ts");
  const shown = fence("Example", "text")
    .split("\n")
    // Each finding, as the diff quotes it, without the diff's + and indent.
    .filter((line) => line.includes("'"))
    .map((line) => line.slice(line.indexOf("'")).trim());
  assert.notEqual(shown.length, 0, "the README's sample output names no violation");

  const findings = await checkEmittedArtifact({
    root,
    offline: true,
    // An empty repo with the packed kit installed, holding the example as its test file.
    run: ({ installDir }) => {
      const git = (...args: string[]) => execFileSync("git", args, { cwd: installDir });
      // Without NODE_TEST_CONTEXT, which would make the child report to this run
      // instead of running its own file.
      const env = { ...process.env, NODE_TEST_CONTEXT: undefined };
      const nodeTest = () =>
        spawnSync(process.execPath, ["--test", "test/docs.test.ts"], { cwd: installDir, encoding: "utf8", env });
      git("init", "-q");
      // The README asks for an ES module package, so the example's imports load.
      writeFileSync(join(installDir, "package.json"), JSON.stringify({ type: "module" }));
      mkdirSync(join(installDir, "test"));
      writeFileSync(join(installDir, "test", "docs.test.ts"), example);
      writeFileSync(join(installDir, "README.md"), "# Demo\n\nWe leverage the cache.\n");
      git("add", "README.md", "test/docs.test.ts");

      const broken = nodeTest();
      assert.equal(broken.status, 1, broken.stdout + broken.stderr);
      for (const line of shown) assert.ok(broken.stdout.includes(line), `missing from the output: ${line}\n${broken.stdout}`);

      writeFileSync(join(installDir, "README.md"), "# Demo\n\nWe cache it.\n");
      git("add", "README.md");
      const clean = nodeTest();
      assert.equal(clean.status, 0, clean.stdout + clean.stderr);
    },
  });
  assert.deepEqual(findings, []);
});

test("every name the kit exports is in the README's reference", () => {
  const index = readFileSync(join(root, "src", "index.ts"), "utf8");
  const names = [...index.matchAll(/export (?:type )?\{([^}]*)\}/g)].flatMap((m) =>
    m[1]!.split(",").map((name) => name.trim()).filter(Boolean),
  );
  assert.ok(names.length > 0, "src/index.ts exports nothing the test can read");
  // Every export is in a list, so the names above are all of them.
  assert.deepEqual(index.match(/^export (?!(?:type )?\{).*$/gm), null);
  const reference = section("Reference");
  const missing = names.filter((name) => !new RegExp("`" + name + "[`(]").test(reference));
  assert.deepEqual(missing, []);
});
