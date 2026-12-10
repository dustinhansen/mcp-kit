/**
 * The publisher-pin check, for a server whose CI validates `server.json` with
 * `mcp-publisher`. The kit's `server-release.yml` publishes with the download
 * `MCP_PUBLISHER` names, so a server's validate job has to download the same
 * one. A validate pin that drifts from the publish pin passes a `server.json`
 * on every pull request that the release then publishes with a different
 * schema, or the reverse.
 *
 * A download step is read the way `server-release.yml` writes one: the step's
 * `env:` sets `URL` to the release asset and `SHA256` to its checksum, and its
 * script fetches `$URL` and checks it against `$SHA256`.
 */

import { posix } from "node:path";
import { readTracked, trackedFiles } from "./sweep.js";
import { childBlock, flowMapEntries, jobBlocks, stepBlocks, unquote, WORKFLOWS_DIR, withoutComment, type Step } from "./workflow-contract.js";

/**
 * The `mcp-publisher` download `server-release.yml`'s registry job publishes
 * with. The kit's own tests hold this to the workflow file.
 */
export const MCP_PUBLISHER: Readonly<{ url: string; sha256: string }> = Object.freeze({
  url: "https://github.com/modelcontextprotocol/registry/releases/download/v1.8.1/mcp-publisher_linux_amd64.tar.gz",
  sha256: "a06c9096dcb9727c13555b6be26c7effa707b01f06a4c561ba7a3635443cf2cc",
});

/** The workflow that validates `server.json`, relative to the repo's root. */
export const CI_WORKFLOW = posix.join(WORKFLOWS_DIR, "ci.yml");

/** The job in `CI_WORKFLOW` that validates `server.json`. */
export const SERVER_JSON_JOB = "server-json";

/** One `env:` entry of a step, with its line in the workflow. */
interface EnvValue {
  value: string;
  line: number;
}

/**
 * A step's `env:` entries, keyed by name. A block entry sits exactly 2 spaces
 * under `env:`, so a line inside a multi-line value is not read as an entry. A
 * flow map, on one line or several, gives each entry the `env:` key's line.
 */
function stepEnv(step: Step): Map<string, EnvValue> {
  const env = new Map<string, EnvValue>();
  const block = childBlock(step.lines.join("\n"), "env", 8);
  if (block === null) return env;
  const keyLine = step.line + block.line - 1;
  if (block.inline.startsWith("{")) {
    for (const pair of flowMapEntries(step.lines, block) ?? []) {
      const entry = /^["']?([\w-]+)["']?\s*:\s*(.*)$/.exec(pair);
      if (entry) env.set(entry[1]!, { value: unquote(entry[2]!), line: keyLine });
    }
    return env;
  }
  block.body.split("\n").forEach((line, i) => {
    const entry = /^ {10}["']?([\w-]+)["']?\s*:\s*(.*)$/.exec(line);
    if (entry) env.set(entry[1]!, { value: unquote(withoutComment(entry[2]!)), line: keyLine + 1 + i });
  });
  return env;
}

/**
 * The violations in one workflow's `job`: it has to have a step whose `env:`
 * sets `URL` to an `mcp-publisher` download, and each such step has to set
 * `URL` and `SHA256` to `MCP_PUBLISHER`'s. `path` names the workflow in each
 * finding.
 */
export function publisherPinViolations(path: string, source: string, job: string = SERVER_JSON_JOB): string[] {
  const found = jobBlocks(source).find((candidate) => candidate.name === job);
  if (found === undefined) return [`${path} has no job "${job}"`];

  const downloads = stepBlocks(found)
    .map((step) => ({ step, env: stepEnv(step) }))
    .filter(({ env }) => env.get("URL")?.value.includes("mcp-publisher"));
  if (downloads.length === 0) {
    return [`${path}:${found.line} job "${job}" has no step whose env URL downloads mcp-publisher`];
  }

  const violations: string[] = [];
  for (const { step, env } of downloads) {
    const url = env.get("URL")!;
    if (url.value !== MCP_PUBLISHER.url) {
      violations.push(`${path}:${url.line} job "${job}" downloads ${url.value}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.url}`);
    }
    const sha = env.get("SHA256");
    if (sha === undefined) {
      violations.push(`${path}:${step.line} job "${job}" downloads mcp-publisher with no env SHA256 to check it against`);
    } else if (sha.value !== MCP_PUBLISHER.sha256) {
      violations.push(`${path}:${sha.line} job "${job}" checks mcp-publisher against SHA-256 ${sha.value}, but MCP_PUBLISHER pins ${MCP_PUBLISHER.sha256}`);
    }
  }
  return violations;
}

export interface PublisherPinOptions {
  /** The repo's root directory. */
  root: string;
  /** The workflow that validates `server.json`, relative to `root`. Defaults to `CI_WORKFLOW`. */
  workflow?: string;
}

/**
 * Runs the publisher-pin check on a repo and returns its violations. The
 * workflow has to be tracked and hold a `SERVER_JSON_JOB` job.
 */
export function checkPublisherPin({ root, workflow = CI_WORKFLOW }: PublisherPinOptions): string[] {
  if (trackedFiles(root, [workflow]).length === 0) return [`there is no ${workflow}`];
  return publisherPinViolations(workflow, readTracked(root, workflow));
}
