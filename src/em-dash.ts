/**
 * The em-dash check. A server's strings are written in the same voice as its
 * docs. Tool descriptions reach every client's model and error messages reach
 * its user, so this reads the sources a repo names for the em dash, which the
 * doc-voice check catches only in Markdown. Comments are read too, because a
 * file is easier to keep clean whole than line by line.
 */

import { EM_DASH, hitText, matchingLines, sweepTree, trackedFiles, unread, type SweepOptions } from "./sweep.js";

const hasEmDash = (line: string) => line.includes(EM_DASH);

/** The em-dash violations in one file's text. */
export function emDashHits(path: string, source: string): string[] {
  return hitText(matchingLines(path, source, hasEmDash));
}

export interface EmDashOptions extends SweepOptions {
  /** The runtime sources, as git pathspecs. There is no default, since every repo lays them out its own way. */
  paths: readonly string[];
}

/** Runs the em-dash check on a repo and returns its violations. */
export function sweepEmDashes({ root, paths, skip, mustRead }: EmDashOptions): string[] {
  const files = trackedFiles(root, paths, skip);
  return [...unread(files, mustRead), ...hitText(sweepTree(root, files, hasEmDash))];
}
