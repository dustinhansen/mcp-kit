/**
 * The release-call check, for a server whose `release.yml` calls the kit's
 * release workflow. The call has to name the kit's `server-release.yml`, pinned
 * to a commit with the kit version in a comment, and that version has to be the
 * one package.json installs, because the called verify job runs the installed
 * copy of `checkReleaseTag`. A pin and an install that drift apart would release
 * with checks the server never tested against.
 *
 * The calling job also has to wait for the server's own CI and grant exactly the
 * scopes the called jobs ask for. GitHub refuses the whole run when a called job
 * asks for more than the caller grants, and anything granted beyond that reaches
 * no job and only widens the token.
 */

import { posix } from "node:path";
import { readTracked, trackedFiles } from "./sweep.js";
import { blockEntries, childBlock, jobBlocks, scopeGrants, unquote, WORKFLOWS_DIR, withoutComment, type Job } from "./workflow-contract.js";

/** The kit's release workflow, as a `uses:` names it before the `@`. */
export const SERVER_RELEASE = "dustinhansen/mcp-kit/.github/workflows/server-release.yml";

/** The workflow that calls the kit's release workflow, relative to the repo's root. */
export const RELEASE_WORKFLOW = posix.join(WORKFLOWS_DIR, "release.yml");

/** The kit's package name, as a server's package.json lists it. */
const KIT_PACKAGE = "@dustinhansen/mcp-kit";

/** A token scope's level, from lowest to highest. */
export type ScopeLevel = "none" | "read" | "write";

/**
 * The scopes `server-release.yml`'s jobs ask for between them, each at the
 * highest level any job asks for it. The kit's own tests hold this to the
 * workflow file.
 */
export const SERVER_RELEASE_SCOPES: Readonly<Record<string, ScopeLevel>> = {
  attestations: "write",
  contents: "read",
  "id-token": "write",
  packages: "write",
};

const RANK: Record<string, number | undefined> = { none: 0, read: 1, write: 2 };

const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;

/**
 * A job-level `uses:` as the reference and its trailing comment. YAML starts a
 * comment only at a `#` after whitespace, so `@<sha>#x` is all reference.
 */
function parseUses(inline: string): { ref: string; comment?: string } {
  const match = /^(\S+)(?:\s+#\s*(.*?))?\s*$/.exec(inline);
  return { ref: unquote(match?.[1] ?? inline.split(/\s/)[0]!), comment: match?.[2] };
}

/** The jobs a job's `needs:` names, inline, as a flow list or as a block list. */
function needsOf(job: Job): string[] {
  const entries = blockEntries(childBlock(job.body, "needs", 4)) ?? [];
  return entries
    .map(withoutComment)
    .join(",")
    .replace(/[[\]]/g, "")
    .split(",")
    .map((name) => unquote(name.replace(/^-\s*/, "").trim()))
    .filter(Boolean);
}

/** The violations in one job that calls `server-release.yml`. */
function callViolations(path: string, job: Job, kitVersion: string | undefined): string[] {
  const violations: string[] = [];
  const at = (line: number) => `${path}:${line} job "${job.name}"`;

  const uses = childBlock(job.body, "uses", 4)!;
  const usesLine = job.line + uses.line;
  const { ref, comment } = parseUses(uses.inline);
  const sha = ref.split("@")[1] ?? "";
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    violations.push(`${at(usesLine)} calls server-release.yml at "${sha}", not a full commit SHA`);
  } else if (!comment) {
    violations.push(`${at(usesLine)} calls server-release.yml with no trailing "# vX.Y.Z" comment naming the kit version`);
  } else if (!comment.startsWith("v") || !VERSION.test(comment.slice(1))) {
    violations.push(`${at(usesLine)} calls server-release.yml with the comment "${comment}", not "vX.Y.Z" naming the kit version`);
  } else if (kitVersion !== undefined && comment !== `v${kitVersion}`) {
    violations.push(`${at(usesLine)} calls server-release.yml at ${comment}, but package.json installs ${KIT_PACKAGE} ${kitVersion}`);
  }

  if (!needsOf(job).includes("ci")) {
    violations.push(`${at(job.line)} does not need ci, so the release can run before the server's own CI passes`);
  }

  const block = childBlock(job.body, "permissions", 4);
  if (block === null) {
    violations.push(`${at(job.line)} declares no permissions:, so the called jobs get the workflow-level grant instead of their own`);
    return violations;
  }
  const grants = scopeGrants(block);
  const permissionsLine = job.line + block.line;
  for (const [scope, level] of grants) {
    const blanket = scope === "read-all" || scope === "write-all";
    const asked = blanket ? "none" : SERVER_RELEASE_SCOPES[scope] ?? "none";
    if (RANK[level] === undefined) {
      violations.push(`${at(permissionsLine)} grants ${scope}: ${level}, which is not none, read or write`);
    } else if (RANK[level]! > RANK[asked]!) {
      violations.push(`${at(permissionsLine)} grants ${blanket ? scope : `${scope}: ${level}`}, beyond what server-release.yml's jobs ask for`);
    }
  }
  const blanketLevel = grants.get("write-all") ?? grants.get("read-all") ?? "none";
  for (const [scope, asked] of Object.entries(SERVER_RELEASE_SCOPES)) {
    const level = grants.get(scope) ?? blanketLevel;
    if (RANK[level] !== undefined && RANK[level]! < RANK[asked]!) {
      violations.push(`${at(permissionsLine)} grants ${scope}: ${level}, but server-release.yml's jobs ask for ${scope}: ${asked}`);
    }
  }
  return violations;
}

/** The kit version package.json lists, or a violation saying why there is none to compare. */
function kitVersionOf(root: string): { version?: string; violation?: string } {
  if (trackedFiles(root, ["package.json"]).length === 0) return { violation: "there is no package.json" };
  let pkg: Record<string, Record<string, string> | undefined>;
  try {
    pkg = JSON.parse(readTracked(root, "package.json"));
  } catch {
    return { violation: "package.json is not valid JSON" };
  }
  if (typeof pkg !== "object" || pkg === null || Array.isArray(pkg)) return { violation: "package.json is not a JSON object" };
  const spec = pkg.devDependencies?.[KIT_PACKAGE] ?? pkg.dependencies?.[KIT_PACKAGE];
  if (spec === undefined) return { violation: `package.json does not list ${KIT_PACKAGE}, which the called verify job runs` };
  if (!VERSION.test(spec)) return { violation: `package.json asks for ${KIT_PACKAGE} "${spec}", not an exact version` };
  return { version: spec };
}

export interface ReleaseCallOptions {
  /** The repo's root directory. */
  root: string;
  /** The workflow that calls `server-release.yml`, relative to `root`. Defaults to `RELEASE_WORKFLOW`. */
  workflow?: string;
}

/**
 * Runs the release-call check on a repo and returns its violations. The
 * workflow has to be tracked, and at least one of its jobs has to call
 * `server-release.yml`. Every job that calls it is checked.
 */
export function checkReleaseCall({ root, workflow = RELEASE_WORKFLOW }: ReleaseCallOptions): string[] {
  if (trackedFiles(root, [workflow]).length === 0) return [`there is no ${workflow}`];
  const calls = jobBlocks(readTracked(root, workflow)).filter((job) => {
    const uses = childBlock(job.body, "uses", 4);
    return uses !== null && parseUses(uses.inline).ref.split("@")[0] === SERVER_RELEASE;
  });
  if (calls.length === 0) return [`${workflow} has no job that calls ${SERVER_RELEASE}`];
  const { version, violation } = kitVersionOf(root);
  return [...(violation ? [violation] : []), ...calls.flatMap((job) => callViolations(workflow, job, version))];
}
