import { test } from "node:test";
import assert from "node:assert/strict";
import { checkEnvExample, envExampleViolations, imageEnv } from "#dist/env-example.js";
import { tree } from "./tree.ts";

// A README table, an example and a Dockerfile that agree, for the cases below.
const README = [
  "# server",
  "",
  "## Environment variables",
  "",
  "| Variable | Required | Purpose |",
  "| --- | --- | --- |",
  "| `UPSTREAM_URL` | yes | upstream base URL |",
  "| `MCP_PATH_SECRET` | http mode | path secret |",
  "| `PORT`, `MCP_HOST` | no | listen port and address |",
  "",
  "## Development",
  "",
].join("\n");
const EXAMPLE = "UPSTREAM_URL=http://<host>:4110\n# Generate with: openssl rand -hex 32\nMCP_PATH_SECRET=<secret>\n# Listen port.\n# PORT=8628\n# MCP_HOST=0.0.0.0\n";
const DOCKERFILE = "FROM node:22-slim\nENV NODE_ENV=production \\\n  MCP_HOST=0.0.0.0 PORT=8628\n";

const files = (readme = README, example = EXAMPLE, dockerfile: string | null = DOCKERFILE) => ({
  readme: { path: "README.md", text: readme },
  example: { path: ".env.example", text: example },
  dockerfile: dockerfile === null ? undefined : { path: "Dockerfile", text: dockerfile },
});

test("the check returns the mismatches from a tree, and none from a clean one", (t) => {
  const broken = tree(t, { "README.md": README, ".env.example": EXAMPLE.replace("# PORT=8628", "# PORT=3000"), Dockerfile: DOCKERFILE });
  assert.deepEqual(checkEnvExample({ root: broken }), [".env.example:5 PORT: 3000 here, 8628 in Dockerfile:2"]);

  const clean = tree(t, { "README.md": README, ".env.example": EXAMPLE, Dockerfile: DOCKERFILE });
  assert.deepEqual(checkEnvExample({ root: clean }), []);

  const noExample = tree(t, { "README.md": README });
  assert.deepEqual(checkEnvExample({ root: noExample }), [".env.example does not exist"]);
  // A Dockerfile the repo names has to exist, so a mistyped path can't turn the comparison off.
  assert.deepEqual(checkEnvExample({ root: clean, dockerfile: "docker/Dockerfile" }), ["docker/Dockerfile does not exist"]);
});

test("a README with no table fails rather than passing with nothing to compare", () => {
  assert.deepEqual(envExampleViolations(files("# server\n")), ['README.md has no variables in a "## Environment variables" table']);
});

test("a variable the README adds and the example lacks is caught", () => {
  const added = README.replace("| `PORT`", "| `LOG_LEVEL` | no | log level |\n| `PORT`");
  assert.deepEqual(envExampleViolations(files(added)), ["README.md:9 LOG_LEVEL: not in .env.example"]);
});

test("a variable the example invents, or lists twice, is caught", () => {
  assert.deepEqual(envExampleViolations(files(README, `${EXAMPLE}# LISTEN_PORT=8628\n# PORT=8628\n`)), [
    ".env.example:8 PORT: listed more than once",
    ".env.example:7 LISTEN_PORT: not in the README.md table",
  ]);
});

test("a required variable commented out, or an optional one set, is caught", () => {
  const swapped = EXAMPLE.replace("MCP_PATH_SECRET=", "# MCP_PATH_SECRET=").replace("# PORT=", "PORT=");
  assert.deepEqual(envExampleViolations(files(README, swapped)), [
    ".env.example:3 MCP_PATH_SECRET: commented out, but README.md marks it required",
    ".env.example:5 PORT: set, but README.md marks it optional",
  ]);
  // A repo whose image runs stdio counts only "yes" as required.
  assert.deepEqual(envExampleViolations(files(README.replace("| no |", "| No |"))), []);
  const stdio = EXAMPLE.replace("MCP_PATH_SECRET=", "# MCP_PATH_SECRET=");
  assert.deepEqual(envExampleViolations(files(README, stdio), { isRequired: (cell) => cell === "yes" }), []);
});

test("a commented value that differs from the image's is caught, and a repo with no Dockerfile skips the comparison", () => {
  const changed = EXAMPLE.replace("# MCP_HOST=0.0.0.0", "# MCP_HOST=127.0.0.1");
  assert.deepEqual(envExampleViolations(files(README, changed)), [".env.example:6 MCP_HOST: 127.0.0.1 here, 0.0.0.0 in Dockerfile:2"]);
  assert.deepEqual(envExampleViolations(files(README, changed, null)), []);
});

test("the Dockerfile's ENV lines are read across continuations, and other instructions are not", () => {
  const env = imageEnv('FROM node\nARG PORT=1\nENV A=1 \\\n  B="2"\nRUN C=3 true\nENV D 4\nenv E=5\n');
  assert.deepEqual([...env], [
    ["A", { line: 3, value: "1" }],
    ["B", { line: 3, value: "2" }],
    ["D", { line: 6, value: "4" }],
    ["E", { line: 7, value: "5" }],
  ]);
});

test("an ENV pair's name starts a word, and a quoted value keeps its spaces", () => {
  const env = imageEnv("ENV A=\"x y\" fooB=1 c=2 C= D='z'G=1 E=\"open\nENV F=1\r\n");
  assert.deepEqual([...env], [
    ["A", { line: 1, value: "x y" }],
    ["D", { line: 1, value: "z" }],
    ["E", { line: 1, value: '"open' }],
    ["F", { line: 2, value: "1" }],
  ]);
});
