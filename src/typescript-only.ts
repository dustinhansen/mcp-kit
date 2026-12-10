/**
 * The TypeScript-only check. Every tracked source, test and script is
 * TypeScript. A repo whose test run picks up only .test.ts files and whose type
 * check reads only .ts would leave a tracked .js, .mjs or .cjs file unrun and
 * unchecked without failing anything.
 */

import { trackedFiles, unread, type SweepOptions } from "./sweep.js";

/** The paths among `paths` with a JavaScript extension. */
export function javaScriptPaths(paths: readonly string[]): string[] {
  return paths.filter((path) => /\.(?:js|mjs|cjs)$/.test(path));
}

/**
 * Runs the TypeScript-only check on a repo and returns a violation for each
 * tracked JavaScript file. It reads the whole tree unless the repo passes
 * `paths`.
 */
export function checkTypeScriptOnly({ root, paths = [], skip, mustRead }: SweepOptions): string[] {
  const files = trackedFiles(root, paths, skip);
  return [...unread(files, mustRead), ...javaScriptPaths(files).map((path) => `${path} is a tracked JavaScript file`)];
}
