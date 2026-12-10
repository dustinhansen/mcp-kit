import { test } from "node:test";
import assert from "node:assert/strict";
import {
  envExampleHits,
  packageDescriptionHits,
  serverJsonHits,
  sweepDocVoice,
  voiceHits,
} from "#dist/doc-voice.js";
import { tree } from "./tree.ts";

test("the check returns a doc's violations from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    "README.md": "# Kit\n\nThe kit is robust.\n",
    "docs/guide.md": "It pages; the cap is 100.\n",
    ".github/ISSUE_TEMPLATE/bug_report.yml": "name: Bug report\ndescription: Something broke \u2014 tell us.\n",
    "notes.txt": "This was rejected.\n",
  });
  assert.deepEqual(sweepDocVoice({ root: broken }), [
    ".github/ISSUE_TEMPLATE/bug_report.yml:2 an em dash: description: Something broke \u2014 tell us.",
    'README.md:3 robust ("robust"): The kit is robust.',
    "docs/guide.md:1 a semicolon: It pages; the cap is 100.",
  ]);

  const clean = tree(t, { "README.md": "# Kit\n\nThe kit pages 100 at a time.\n", "notes.txt": "This was rejected.\n" });
  assert.deepEqual(sweepDocVoice({ root: clean, mustRead: ["README.md"] }), []);
});

test("the check reads the listings the repo names", (t) => {
  const root = tree(t, {
    "README.md": "# Kit\n",
    "package.json": JSON.stringify({ description: "Checks; for repos.", scripts: { test: "a; b" } }),
    "server.json": JSON.stringify({ packages: [{ environmentVariables: [{ description: "A URL \u2014 with port." }] }] }),
    ".env.example": "# Moreover, set this.\nPORT=1;2\n",
  });
  assert.deepEqual(sweepDocVoice({ root, packageJson: "package.json", serverJson: "server.json", envExample: ".env.example" }), [
    "package.json description:1 a semicolon: Checks; for repos.",
    "server.json packages[0].environmentVariables[0].description:1 an em dash: A URL \u2014 with port.",
    '.env.example:1 a stock connective ("Moreover"): Moreover, set this.',
  ]);
  assert.deepEqual(sweepDocVoice({ root }), []);
});

test("a file the repo says the check must read, and it doesn't, is a violation", (t) => {
  const root = tree(t, { "README.md": "# Kit\n" });
  assert.deepEqual(sweepDocVoice({ root, mustRead: ["README.md", "docs/publishing.md"] }), [
    "docs/publishing.md is not among the files the check reads",
  ]);
});

test("the repo's paths, skip list and protocol revisions replace the defaults", (t) => {
  const root = tree(t, {
    "README.md": "The kit is robust.\n",
    "docs/a.md": "Spec 2024-11-05 applies.\n",
    "docs/b.md": "Moreover, it pages.\n",
  });
  assert.deepEqual(sweepDocVoice({ root, paths: ["docs"], skip: ["docs/b.md"], protocolRevisions: ["2024-11-05"] }), []);
  assert.deepEqual(sweepDocVoice({ root, paths: ["docs"], skip: ["docs/b.md"] }), [
    'docs/a.md:1 a date ("2024-11-05"): Spec 2024-11-05 applies.',
  ]);
});

test("the repo's own tells are caught beside the kit's", (t) => {
  const root = tree(t, { "README.md": "The kit is blazing fast.\nThe kit is robust.\n" });
  assert.deepEqual(sweepDocVoice({ root, extraTells: [["hype", /\bblazing\b/gi]] }), [
    'README.md:1 hype ("blazing"): The kit is blazing fast.',
    'README.md:2 robust ("robust"): The kit is robust.',
  ]);
  assert.deepEqual(voiceHits("README.md", "The kit is blazing fast."), []);
  // A tell without the g flag is read with it, rather than making matchAll throw.
  assert.equal(voiceHits("README.md", "Blazing, blazing fast.", { extraTells: [["hype", /\bblazing\b/i]] }).length, 2);
});

test("a listing's prose fails on a tell, and its scripts and other fields do not", () => {
  const pkg = (description: string) =>
    JSON.stringify({ description, scripts: { test: "npm ci; npm test" }, homepage: "https://example.com/a;b" });
  const server = (description: string) =>
    JSON.stringify({ packages: [{ environmentVariables: [{ name: "PLEX_URL", description, default: "a;b" }] }] });
  assert.deepEqual(packageDescriptionHits("package.json", pkg("MCP server for Plex.")), []);
  assert.deepEqual(serverJsonHits("server.json", server("Plex base URL.")), []);
  assert.deepEqual(envExampleHits(".env.example", "# One.\nX=a;b\n"), []);
  assert.deepEqual(packageDescriptionHits("package.json", pkg("MCP server \u2014 for Plex.")), [
    "package.json description:1 an em dash: MCP server \u2014 for Plex.",
  ]);
  assert.deepEqual(serverJsonHits("server.json", server("Plex base URL \u2014 with port.")), [
    "server.json packages[0].environmentVariables[0].description:1 an em dash: Plex base URL \u2014 with port.",
  ]);
  assert.deepEqual(envExampleHits(".env.example", "X=1\n# Port; inside the container.\n"), [
    ".env.example:2 a semicolon: Port; inside the container.",
  ]);
  assert.deepEqual(envExampleHits(".env.example", "X=1\r\n# Port; inside the container.\r\n"), [
    ".env.example:2 a semicolon: Port; inside the container.",
  ]);
  assert.deepEqual(envExampleHits(".env.example", "# This will ensure\n# that it pages.\n"), [
    '.env.example:1 ensure that ("ensure that"): This will ensure',
  ]);
  assert.deepEqual(envExampleHits(".env.example", "# X=a;b\n#   PORT=1;2\n"), []);
  assert.deepEqual(packageDescriptionHits("package.json", "{}"), ["package.json has no description"]);
  assert.deepEqual(serverJsonHits("server.json", JSON.stringify({ description: "Plex; for agents." })), [
    "server.json description:1 a semicolon: Plex; for agents.",
  ]);
});

test("each tell is caught, and the look-alikes are not", () => {
  // The narration check reads this file and fails on the name, so that
  // sample is assembled.
  const me = ["Dus", "tin"].join("");
  for (const line of [
    "This was rejected because it leaks the token.",
    "Two transports were considered.",
    "It was decided to keep one image.",
    `${me} chose stdio.`,
    "Ask the maintainer first.",
    "The maintainer reviews PRs.",
    "The surface is deliberately small.",
    "A robust retry loop.",
    "Seamless sign-in.",
    "We leverage the SDK.",
    "This ensures that writes name a target.",
    "Ensuring that writes name a target.",
    "Note that the token is secret.",
    "- Note that the token is secret.",
    "It pages. Note that the cap is 100.",
    "> **Note that** the cap is 100.",
    "(Note that the cap is 100.)",
    "It's worth noting the cap.",
    "Importantly, reads are free.",
    "In summary, it works.",
    "At the end of the day, it pages.",
    "Moreover, it pages.",
    "We utilize the cache.",
    "A streamlined setup.",
    "A comprehensive surface.",
    "This is crucial.",
    "It empowers the client.",
    "Let us delve into paging.",
    "Let's dive in.",
    "Feel free to open an issue.",
    "It not only reads but also writes.",
  ]) {
    assert.equal(voiceHits("README.md", line).length, 1, line);
  }
  for (const line of [
    "I rejected a second image because it doubles the release.",
    "ghcr.io/dustinhansen/plex-mcp",
    "The server owner's token.",
    "Writes name their targets.",
    "Support for Node 20 has been dropped.",
    "Each release gets a note that lists changes.",
    "note that lists changes.",
    "It implements MCP protocol revision 2025-11-25.",
    "`addedSince` takes an ISO date such as `2026-01-01`.",
    "Set `robust: true` to retry.",
    "A client may 2 or 3 times retry.",
    "## Unreleased",
  ]) {
    assert.deepEqual(voiceHits("README.md", line), [], line);
  }
});

test("a tell split by the hard wrap is caught once, on the line it starts", () => {
  assert.deepEqual(voiceHits("README.md", "A second image was\nrejected. It doubles the release."), [
    'README.md:1 a passive decision ("was rejected"): A second image was',
  ]);
  assert.equal(voiceHits("README.md", "This will\nensure that it pages.").length, 1);
  assert.equal(voiceHits("README.md", "It pages. Note\nthat the cap is 100.").length, 1);
});

test("a date fails anywhere but a CHANGELOG heading", () => {
  const dated = "2026-01-02";
  assert.deepEqual(voiceHits("CHANGELOG.md", `## 0.9.0 \u2014 ${dated}`), []);
  assert.equal(voiceHits("CHANGELOG.md", `- Fixed on ${dated}.`).length, 1);
  assert.equal(voiceHits("README.md", `## Design notes\n\nI chose this on ${dated}.`).length, 1);
  for (const line of [
    "I chose this on January 2, 2026.",
    "I chose this on 2 Jan 2026.",
    "I chose this in October 2026.",
    "I chose this on 1/2/2026.",
  ]) {
    assert.equal(voiceHits("README.md", line).length, 1, line);
  }
});

test("an em dash fails anywhere but a CHANGELOG heading or code", () => {
  assert.deepEqual(voiceHits("CHANGELOG.md", "## 0.9.0 \u2014 <date>"), []);
  assert.equal(voiceHits("CHANGELOG.md", "- Fixed paging \u2014 the cap was off by one.").length, 1);
  assert.equal(voiceHits("README.md", "## 0.9.0 \u2014 <date>").length, 1);
  assert.equal(voiceHits("README.md", "It pages \u2014 100 at a time.").length, 1);
  assert.deepEqual(voiceHits("README.md", "| `random_pick` | Picks one item \u2014 or several. |"), [
    "README.md:1 an em dash: | `random_pick` | Picks one item \u2014 or several. |",
  ]);
  assert.deepEqual(voiceHits("README.md", "Turn it into `## <version> \u2014 <date>`."), []);
  assert.deepEqual(voiceHits("README.md", "```sh\nnpm run smoke  # live \u2014 needs PLEX_URL\n```"), []);
  assert.deepEqual(voiceHits("README.md", "Pages run 1-50, then seasons 1\u20133."), []);
});

test("a semicolon fails anywhere but code", () => {
  assert.deepEqual(voiceHits("README.md", "It pages; the cap is 100."), ["README.md:1 a semicolon: It pages; the cap is 100."]);
  assert.deepEqual(voiceHits("README.md", "| `random_pick` | Picks one item; or several. |"), [
    "README.md:1 a semicolon: | `random_pick` | Picks one item; or several. |",
  ]);
  assert.equal(voiceHits("CHANGELOG.md", "## 0.9.0; <date>").length, 1);
  assert.deepEqual(voiceHits("README.md", "Run `npm ci; npm test` first."), []);
  assert.deepEqual(voiceHits("README.md", "```sh\nfor p in a b; do echo $p; done\n```"), []);
});

test("an issue form's prose takes the same rules, and its YAML structure passes", () => {
  const form = ".github/ISSUE_TEMPLATE/bug_report.yml";
  assert.deepEqual(voiceHits(form, "      description: It pages \u2014 100 at a time."), [
    `${form}:1 an em dash: description: It pages \u2014 100 at a time.`,
  ]);
  assert.deepEqual(voiceHits(form, "      description: It pages; the cap is 100."), [
    `${form}:1 a semicolon: description: It pages; the cap is 100.`,
  ]);
  assert.deepEqual(voiceHits(form, "      value: |\n        Feel free to open one."), [
    `${form}:2 a stock pleasantry ("Feel free to"): Feel free to open one.`,
  ]);
  assert.deepEqual(
    voiceHits(form, 'name: Bug report\nlabels: ["needs-triage"]\nbody:\n  - type: textarea\n    validations:\n      required: true'),
    [],
  );
});

test("fenced code is skipped, and a fence that never closes fails", () => {
  assert.deepEqual(voiceHits("README.md", "```sh\n# was rejected 2026-01-02\n```"), []);
  assert.deepEqual(voiceHits("README.md", "````md\n```\nNote that.\n````"), []);
  assert.deepEqual(voiceHits("README.md", "~~~\n```\nNote that.\n~~~"), []);
  assert.equal(voiceHits("README.md", "```sh\nx\n```\nNote that it ran.").length, 1);
  assert.deepEqual(voiceHits("README.md", "Text.\n```sh\nx"), ["README.md:2 a code fence that never closes"]);
  assert.deepEqual(voiceHits("docs/publishing.md", "- [ ] Run it:\n\n      ```sh\n      for p in a b; do echo $p; done\n      ```"), []);
});

test("a failure names the file, line and tell", () => {
  assert.deepEqual(voiceHits("docs/docker.md", "First line.\nThis was rejected."), [
    'docs/docker.md:2 a passive decision ("was rejected"): This was rejected.',
  ]);
});
