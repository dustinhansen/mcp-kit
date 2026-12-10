import { test } from "node:test";
import assert from "node:assert/strict";
import { CI_WORKFLOW, MCP_PUBLISHER, checkPublisherPin } from "#dist/publisher-pin.js";
import { crlf, tree } from "./tree.ts";

const OTHER_URL = MCP_PUBLISHER.url.replace("v1.8.1", "v1.9.0");
const OTHER_SHA = "0".repeat(64);

// A server's ci.yml whose server-json job downloads mcp-publisher and validates
// server.json, with the download step's env lines swappable. The job's header is
// line 7, the download step line 12, its URL: line 14 and its SHA256: line 15.
function ciYml({ url = `URL: ${MCP_PUBLISHER.url}`, sha = `SHA256: ${MCP_PUBLISHER.sha256}`, job = "server-json" } = {}) {
  return [
    "name: ci",
    "",
    "permissions:",
    "  contents: read",
    "",
    "jobs:",
    `  ${job}:`,
    "    runs-on: ubuntu-24.04",
    "    timeout-minutes: 5",
    "    steps:",
    "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1",
    "      - name: Install mcp-publisher",
    "        env:",
    ...[url, sha].filter(Boolean).map((line) => `          ${line}`),
    "        run: |",
    '          curl -fsSL --retry 3 -o "$RUNNER_TEMP/mcp-publisher.tar.gz" "$URL"',
    '          echo "$SHA256  $RUNNER_TEMP/mcp-publisher.tar.gz" | sha256sum --check',
    "      - run: '\"$RUNNER_TEMP/mcp-publisher\" validate server.json'",
    "",
  ].join("\n");
}

function check(t: Parameters<typeof tree>[0], files: Record<string, string>, workflow?: string) {
  return checkPublisherPin({ root: tree(t, files), workflow });
}

test("a server-json job that downloads the kit's mcp-publisher passes", (t) => {
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml() }), []);
});

test("the check fails when the job downloads a different URL", (t) => {
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml({ url: `URL: ${OTHER_URL}` }) }), [
    `${CI_WORKFLOW}:14 job "server-json" downloads ${OTHER_URL}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.url}`,
  ]);
});

test("the check fails when the job checks a different SHA-256", (t) => {
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml({ sha: `SHA256: ${OTHER_SHA}` }) }), [
    `${CI_WORKFLOW}:15 job "server-json" checks mcp-publisher against SHA-256 ${OTHER_SHA}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.sha256}`,
  ]);
});

test("the check fails when the download sets no SHA256", (t) => {
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml({ sha: "" }) }), [
    `${CI_WORKFLOW}:12 job "server-json" downloads mcp-publisher with no env SHA256 to check it against`,
  ]);
});

test("quoted values and trailing comments read as the value", (t) => {
  const url = `URL: "${MCP_PUBLISHER.url}" # v1.8.1`;
  const sha = `SHA256: '${MCP_PUBLISHER.sha256}'`;
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml({ url, sha }) }), []);
});

test("a flow-map env, on one line or several, reads like a block, with its closing brace anywhere", (t) => {
  const block = `        env:\n          URL: ${MCP_PUBLISHER.url}\n          SHA256: ${MCP_PUBLISHER.sha256}\n`;
  const finding = `${CI_WORKFLOW}:13 job "server-json" checks mcp-publisher against SHA-256 ${OTHER_SHA}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.sha256}`;
  const oneLine = ciYml().replace(block, `        env: { URL: ${MCP_PUBLISHER.url}, SHA256: ${OTHER_SHA} }\n`);
  const severalLines = ciYml().replace(block, `        env: {\n          URL: ${MCP_PUBLISHER.url},\n          SHA256: ${OTHER_SHA} }\n`);
  const matching = ciYml().replace(block, `        env: {\n          URL: ${MCP_PUBLISHER.url}, # v1.8.1\n          SHA256: ${MCP_PUBLISHER.sha256} }\n`);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: oneLine }), [finding]);
  const quotedBrace = ciYml().replace(block, `        env: { URL: ${MCP_PUBLISHER.url}, X: "a{b", SHA256: ${OTHER_SHA} }\n`);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: quotedBrace }), [finding]);
  const apostrophe = ciYml().replace(block, `        env: {\n          NOTE: it's here,\n          URL: ${MCP_PUBLISHER.url},\n          SHA256: ${OTHER_SHA} }\n`);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: apostrophe }), [finding]);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: severalLines }), [finding]);
  const braceOwnLine = ciYml().replace(block, `        env: {\n          URL: ${MCP_PUBLISHER.url},\n          SHA256: ${OTHER_SHA}\n        }\n`);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: matching }), []);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: braceOwnLine }), [finding]);
  const expression = ciYml().replace(block, `        env: {\n          URL: ${MCP_PUBLISHER.url},\n          SHA256: \${{ vars.SHA }}\n        }\n`);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: expression }), [
    `${CI_WORKFLOW}:13 job "server-json" checks mcp-publisher against SHA-256 \${{ vars.SHA }}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.sha256}`,
  ]);
});

test("a ci.yml with CRLF line endings reads like an LF one", (t) => {
  assert.deepEqual(check(t, { [CI_WORKFLOW]: crlf(ciYml()) }), []);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: crlf(ciYml({ url: `URL: ${OTHER_URL}` })) }), [
    `${CI_WORKFLOW}:14 job "server-json" downloads ${OTHER_URL}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.url}`,
  ]);
});

test("the check fails when there is no ci.yml, no server-json job, or no mcp-publisher download in it", (t) => {
  assert.deepEqual(check(t, {}), [`there is no ${CI_WORKFLOW}`]);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml({ job: "build" }) }), [`${CI_WORKFLOW} has no job "server-json"`]);
  assert.deepEqual(check(t, { [CI_WORKFLOW]: ciYml({ url: "URL: https://example.com/other.tar.gz" }) }), [
    `${CI_WORKFLOW}:7 job "server-json" has no step whose env URL downloads mcp-publisher`,
  ]);
});

test("the check reads the workflow the repo names", (t) => {
  const workflow = ".github/workflows/validate.yml";
  assert.deepEqual(check(t, { [workflow]: ciYml() }, workflow), []);
});
