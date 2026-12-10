/**
 * The emitted-artifact check. A repo's tests run against its checkout, where
 * every file is present, so a file left out of package.json's `files` passes
 * them and breaks only the published package. This packs the repo, installs
 * the tarball into an empty directory and runs it there, so the gap shows
 * before a release.
 *
 * It packs the `dist/` the caller already built: npm runs no `prepack` script.
 * The install is `--offline` into an empty directory, after an online install
 * into another one to warm npm's cache. With no lockfile, the tarball's own
 * dependency ranges can resolve versions the repo's `npm ci` never fetched, so
 * a cold offline install would fail on a cache miss. The second install
 * resolving from the warm cache alone shows the tarball installs the same way
 * twice.
 *
 * A release can hand over a tarball it already packed, and the check installs
 * that one, so what it runs is the file that gets published. The package's
 * name still comes from root's package.json, but its entry points come from
 * the package.json inside the tarball, since that is the one a consumer reads.
 * The run uses the Node running the check unless it is given another binary,
 * so a repo that supports several Node versions runs it under each.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** The installed copy of the package, for a repo's own `run`. */
export interface InstalledPackage {
  /** The directory the tarball was installed into. */
  installDir: string;
  /** The package's own directory under `node_modules`. */
  packageDir: string;
  /** The package's name. */
  name: string;
  /** The Node binary the package runs under. */
  node: string;
}

export interface EmittedArtifactOptions {
  /**
   * The repo's root directory, holding package.json and the built files. With
   * a `tarball`, only the package's name is read from it.
   */
  root: string;
  /**
   * A tarball already packed from root, installed in place of packing root.
   * A relative path resolves against `root`.
   */
  tarball?: string;
  /**
   * The Node binary the installed package runs under. Defaults to the one
   * running the check. npm itself still runs on whatever `npm` finds.
   */
  node?: string;
  /**
   * Skips the online install that warms npm's cache. A package with no
   * dependencies needs nothing from the cache, so it installs with no network
   * at all.
   */
  offline?: boolean;
  /**
   * Runs the installed package and throws when it fails. It replaces the
   * default run, which imports the package by name from the install
   * directory. A server, whose entry point starts the server, passes its own.
   */
  run?: (installed: InstalledPackage) => void | Promise<void>;
  /** The npm command. Defaults to "npm". */
  npm?: string;
}

// The quiet flags every npm call takes, so a run reads no registry for advice.
const QUIET = ["--no-audit", "--no-fund", "--no-update-notifier"];

function command(file: string, args: readonly string[], cwd: string): string {
  const result = spawnSync(file, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 120_000 });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${file} ${args.join(" ")} exited ${result.status}: ${(result.stderr || result.stdout).trim()}`);
  }
  return result.stdout;
}

// Each file path package.json points a consumer at, with the field that names it.
function entryPoints(pkg: Record<string, unknown>): Array<[field: string, path: string]> {
  const found: Array<[string, string]> = [];
  const walk = (field: string, value: unknown) => {
    if (typeof value === "string") {
      if (!value.includes("*")) found.push([field, value]);
    } else if (value && typeof value === "object") {
      for (const [key, inner] of Object.entries(value)) walk(`${field}[${JSON.stringify(key)}]`, inner);
    }
  };
  for (const field of ["main", "types", "bin", "exports"]) walk(field, pkg[field]);
  return found;
}

// Packs root into `dir` and returns the tarball's path.
function pack(npm: string, root: string, dir: string): string {
  const packed = command(npm, ["pack", "--ignore-scripts", "--json", "--pack-destination", dir, ...QUIET], root);
  const [{ filename }] = JSON.parse(packed) as [{ filename: string }];
  return join(dir, filename);
}

// The default run: the package imported by name, as a consumer would.
function importByName({ installDir, name, node }: InstalledPackage): void {
  command(node, ["--input-type=module", "--eval", `await import(${JSON.stringify(name)})`], installDir);
}

/**
 * Runs the emitted-artifact check on a repo and returns its violations: a
 * pack or install that fails, an entry point package.json names that the
 * packed package lacks, and a run that throws.
 */
export async function checkEmittedArtifact({
  root,
  tarball,
  node = process.execPath,
  offline = false,
  run = importByName,
  npm = "npm",
}: EmittedArtifactOptions): Promise<string[]> {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as Record<string, unknown>;
  if (typeof pkg.name !== "string") return ["package.json has no name, so the packed package can't be installed by one"];
  const name = pkg.name;
  const work = mkdtempSync(join(tmpdir(), "mcp-kit-artifact-"));
  try {
    const file = tarball === undefined ? pack(npm, root, work) : resolve(root, tarball);
    const installDir = join(work, "install");
    const installArgs = ["install", "--omit=dev", "--ignore-scripts", "--no-package-lock", "--no-save", ...QUIET];
    if (!offline) command(npm, [...installArgs, "--prefix", join(work, "warm"), file], work);
    command(npm, [...installArgs, "--offline", "--prefix", installDir, file], work);
    const installed = { installDir, packageDir: join(installDir, "node_modules", ...name.split("/")), name, node };
    let shipped = pkg;
    if (tarball !== undefined) {
      const installedJson = join(installed.packageDir, "package.json");
      if (!existsSync(installedJson)) return [`the tarball does not install ${name}, the name root's package.json gives`];
      shipped = JSON.parse(readFileSync(installedJson, "utf8")) as Record<string, unknown>;
    }

    const missing = entryPoints(shipped)
      .filter(([, path]) => !existsSync(join(installed.packageDir, path)))
      .map(([field, path]) => `package.json ${field} names ${path}, which the packed package lacks`);
    if (missing.length > 0) return missing;
    await run(installed);
    return [];
  } catch (error) {
    return [`the packed package fails: ${(error as Error).message}`];
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
