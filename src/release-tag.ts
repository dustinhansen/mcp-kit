/**
 * The release-tag check, for a release workflow's verify job. A release tag
 * publishes only when it is `v` plus every version field the release ships.
 * npm, the image tag and the MCP registry entry each read a different field,
 * so a tag that disagrees with any of them would publish artifacts under two
 * versions. The version lives in package.json, and every other field has to
 * match it.
 *
 * The release's prerelease flag decides npm's dist-tag, whether the image
 * moves `:latest` and whether the registry entry is published, so it has to
 * agree with the version too: a 0.9.1-rc.1 released as final would become the
 * version every `npx` and `docker pull` gets.
 *
 * Where server.json exists, its registry name also has to match package.json's
 * `mcpName` and the image's `io.modelcontextprotocol.server.name` label, which
 * the registry reads to confirm each package belongs to the entry.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { joinContinuations } from "./sweep.js";

/** The MCP registry's image label. */
export const REGISTRY_LABEL = "io.modelcontextprotocol.server.name";

interface RegistryPackage {
  registryType?: string;
  identifier?: string;
  version?: string;
}

/** The parsed files a release reads. Only package.json is required. */
export interface ReleaseFiles {
  pkg: { name?: string; version?: string; mcpName?: string };
  lock?: { version?: string; packages?: Record<string, { version?: string } | undefined> };
  server?: { name?: string; version?: string; packages?: RegistryPackage[] };
  /** The Dockerfile's text. */
  dockerfile?: string;
}

export interface ReleaseTagRules {
  /** The image name without its tag, such as `ghcr.io/owner/server`. The server.json oci entry has to use it. */
  image?: string;
}

// Every version field, as a label and the value the files hold for it.
function versionFields({ pkg, lock, server }: ReleaseFiles, image?: string): Array<[label: string, value: string | undefined]> {
  const fields: Array<[string, string | undefined]> = [["package.json version", pkg.version]];
  if (lock) {
    fields.push(["package-lock.json version", lock.version]);
    fields.push(['package-lock.json packages[""].version', lock.packages?.[""]?.version]);
  }
  if (server) {
    fields.push(["server.json version", server.version]);
    const npm = server.packages?.find((entry) => entry.registryType === "npm");
    if (npm) fields.push(["server.json npm package version", npm.version]);
    const oci = server.packages?.find((entry) => entry.registryType === "oci");
    if (oci) {
      const prefix = image ? `${image}:v` : undefined;
      const id = oci.identifier ?? "";
      const tag = prefix ? (id.startsWith(prefix) ? id.slice(prefix.length) : id) : /:v([^:/]+)$/.exec(id)?.[1] ?? id;
      fields.push([`server.json image tag (${image ?? "<image>"}:v…)`, tag]);
    }
  }
  return fields;
}

// The registry name each file carries where it should, against server.json's.
function nameViolations({ pkg, server, dockerfile }: ReleaseFiles): string[] {
  if (!server) return [];
  const violations: string[] = [];
  const name = server.name;
  const npm = server.packages?.find((entry) => entry.registryType === "npm");
  if (npm) {
    if (pkg.mcpName !== name) violations.push(`package.json mcpName is "${pkg.mcpName}", not server.json name "${name}"`);
    if (npm.identifier !== pkg.name) {
      violations.push(`server.json npm package identifier is "${npm.identifier}", not package.json name "${pkg.name}"`);
    }
  }
  if (server.packages?.some((entry) => entry.registryType === "oci")) {
    const pattern = new RegExp(`${REGISTRY_LABEL.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}=(?:"([^"]*)"|'([^']*)'|(\\S+))`);
    const found = joinContinuations(dockerfile ?? "")
      .filter(({ text }) => /^\s*LABEL\s/i.test(text))
      .flatMap(({ line, text }) => {
        const m = pattern.exec(text);
        return m ? [{ line, label: m[1] ?? m[2] ?? m[3] }] : [];
      })[0];
    if (dockerfile === undefined) violations.push(`server.json lists an image, but there is no Dockerfile`);
    else if (!found) violations.push(`Dockerfile has no ${REGISTRY_LABEL} label for server.json name "${name}"`);
    else if (found.label !== name) {
      violations.push(`Dockerfile:${found.line} ${REGISTRY_LABEL} label is "${found.label}", not server.json name "${name}"`);
    }
  }
  return violations;
}

/** The violations between a release's tag, its prerelease flag and the files it ships. */
export function releaseTagViolations(tag: string, prerelease: string, files: ReleaseFiles, rules: ReleaseTagRules = {}): string[] {
  const violations: string[] = [];
  if (!/^v\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(tag)) violations.push(`tag "${tag}" is not v<semver>`);
  const version = tag.replace(/^v/, "");
  for (const [label, value] of versionFields(files, rules.image)) {
    if (value !== version) violations.push(`${label} is "${value}", not "${version}" from tag "${tag}"`);
  }
  if (prerelease !== "true" && prerelease !== "false") {
    violations.push(`the release's prerelease flag is "${prerelease}", not "true" or "false"`);
  } else if (version.includes("-") !== (prerelease === "true")) {
    violations.push(
      prerelease === "true"
        ? `the release is marked prerelease but "${version}" has no prerelease part`
        : `"${version}" is a prerelease version but the release is not marked prerelease`,
    );
  }
  return [...violations, ...nameViolations(files)];
}

/** A repo's release files. package.json is required, and the rest are read where they exist. */
export function readReleaseFiles(root: string): ReleaseFiles {
  const at = (name: string) => join(root, name);
  const json = (name: string) => (existsSync(at(name)) ? JSON.parse(readFileSync(at(name), "utf8")) : undefined);
  return {
    pkg: JSON.parse(readFileSync(at("package.json"), "utf8")),
    lock: json("package-lock.json"),
    server: json("server.json"),
    dockerfile: existsSync(at("Dockerfile")) ? readFileSync(at("Dockerfile"), "utf8") : undefined,
  };
}

export interface ReleaseTagOptions extends ReleaseTagRules {
  /** The repo's root directory. */
  root: string;
  /** The tag being released, such as `v1.2.0`. */
  tag: string;
  /** The release's prerelease flag, "true" or "false", as GitHub gives it. */
  prerelease: string;
}

/** Runs the release-tag check on a repo and returns its violations. */
export function checkReleaseTag({ root, tag, prerelease, ...rules }: ReleaseTagOptions): string[] {
  return releaseTagViolations(tag, prerelease, readReleaseFiles(root), rules);
}
