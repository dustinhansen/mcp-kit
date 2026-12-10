/**
 * The .env-block check. A fenced block made only of `NAME=value` lines and
 * comments is a `.env` the docs tell you to write. Docker reads it as plain
 * lines: `--env-file` runs no command substitution and keeps a trailing comment
 * as part of the value, so `$(` or a `#` after a value on the same line puts
 * that text in the variable.
 */

import { fencedBlocks, hitText, readTracked, trackedFiles, unread, type LineHit, type SweepOptions } from "./sweep.js";

const ASSIGNMENT = /^[A-Z][A-Z0-9_]*=/;

/** The files the check reads unless the repo passes its own `paths`. */
export const ENV_BLOCK_PATHS = ["*.md"];

/**
 * The lines of each fenced block whose non-blank lines are all assignments or
 * comments, with at least one assignment. Lines are trimmed, so a block
 * indented under a list item counts too.
 */
export function envBlockLines(path: string, source: string): LineHit[] {
  const lines = source.split("\n");
  return fencedBlocks(lines).blocks.flatMap(({ body }) => {
    const hits = body.map((i) => ({ path, line: i + 1, text: lines[i]!.trim() })).filter((hit) => hit.text !== "");
    const isEnv =
      hits.some((hit) => ASSIGNMENT.test(hit.text)) &&
      hits.every((hit) => ASSIGNMENT.test(hit.text) || hit.text.startsWith("#"));
    return isEnv ? hits : [];
  });
}

// An assignment Docker would read differently from how it looks: one that runs
// a command, or carries a comment after its value. A `#` with no space before
// it is part of the value to both compose and `--env-file`.
function breaksEnvFile(hit: LineHit): boolean {
  return ASSIGNMENT.test(hit.text) && (hit.text.includes("$(") || /\s#/.test(hit.text));
}

/** The .env-block violations in one Markdown file's text. */
export function envBlockHits(path: string, source: string): string[] {
  return hitText(envBlockLines(path, source).filter(breaksEnvFile));
}

/** Runs the .env-block check on a repo's tracked Markdown and returns its violations. */
export function sweepEnvBlocks({ root, paths = ENV_BLOCK_PATHS, skip, mustRead }: SweepOptions): string[] {
  const files = trackedFiles(root, paths, skip);
  return [...unread(files, mustRead), ...files.flatMap((path) => envBlockHits(path, readTracked(root, path)))];
}
