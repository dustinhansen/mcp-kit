/**
 * The narration check. Comments and test names explain the code as it is,
 * never how it came to be. This reads every tracked source, test and workflow
 * file for the terms that mark history narration. It reads the literal text,
 * so narration phrased some other way is for review to catch.
 */

import { FIRST_NAME, matchingLines, sweepTree, trackedFiles, unread, withGlobal, type LineHit, type Rule, type SweepOptions } from "./sweep.js";

/** The files the check reads unless the repo passes its own `paths`. */
export const NARRATION_PATHS = ["*.ts", "*.js", "*.mjs", ".github/workflows/*.yml", "Dockerfile"];

// Built from pieces, so this file reads clean to a grep for the terms.
const HOME_LAB = "home" + "lab";

/** The terms every repo is held to. */
export const TERMS: readonly Rule[] = [
  // Any tracker's id: 2 to 6 capitals, a hyphen and digits. Standards and
  // content-rating names share the shape, so those prefixes pass. It is
  // case-sensitive, so a runner label like ubuntu-24.04 passes.
  ["a ticket identifier", /\b(?!(?:ISO|UTF|SHA|RFC|PG)-)[A-Z]{2,6}-\d/],
  // The dustinhansen-homelab GitHub account carries the word, so the account
  // name passes, as in an image or registry name.
  [HOME_LAB, new RegExp(`(?<!dustinhansen-)${HOME_LAB}`, "i")],
  ["migration", /\bmigrat/i],
  ["cut-over", /\bcut-?over\b/i],
  // A version name for the code itself. "API v2" and an action ref's @v1
  // name someone else's version.
  ["v1/v2 as a version name", /(?<![\w./@-])(?<!API )(?<!API \()v[12](?![\w.])/i],
  ["0.9.0 only", /0\.9\.0 only|only for 0\.9\.0/i],
  // The word itself, so "the client launches the server" passes.
  ["launch", /\b(?:pre-?|post-?)?launch\b/i],
  ["a verified note", /\bverified\s+live\b|\bverified(?::|\s+\d{4}-)/i],
  // The word in any case. The dustinhansen account in package and image names
  // has no word break after the first name, so it does not match.
  ["the maintainer's first name", new RegExp(`\\b${FIRST_NAME}\\b`, "i")],
  ["back-compat", /\bback(?:wards?)?[- ]?compat/i],
  // Shouting at the next editor. Case-sensitive, so a plain "do not" or a
  // "critical section" passes.
  ["DO NOT in capitals", /\bDO NOT\b/],
  ["CRITICAL in capitals", /\bCRITICAL\b/],
  // The word on its own, so a futures API or a futureDate passes.
  ["future", /\bfuture\b/i],
];

// One hit per term a line holds.
function finder(terms: readonly Rule[]) {
  const termsIn = (line: string) => terms.filter(([, pattern]) => pattern.test(line));
  const hasTerm = (line: string) => termsIn(line).length > 0;
  const hitText = (hits: LineHit[]) =>
    hits.flatMap(({ path, line, text }) => termsIn(text).map(([term]) => `${path}:${line} ${term}: ${text.trim()}`));
  return { hasTerm, hitText };
}

/**
 * The narration violations in one file's text, one per term a line holds.
 * `extraTerms` are terms the repo adds to TERMS.
 */
export function narrationHits(path: string, source: string, extraTerms: readonly Rule[] = []): string[] {
  const { hasTerm, hitText } = finder([...TERMS, ...withGlobal(extraTerms, false)]);
  return hitText(matchingLines(path, source, hasTerm));
}

export interface NarrationOptions extends SweepOptions {
  /** Terms the repo adds to TERMS, such as a codename. A `g` or `y` flag is dropped. */
  extraTerms?: readonly Rule[];
}

/**
 * Runs the narration check on a repo and returns its violations. A file that
 * lists the terms as samples, such as the repo's own test of this check, goes
 * in `skip`.
 */
export function sweepNarration({ root, paths = NARRATION_PATHS, skip, mustRead, extraTerms = [] }: NarrationOptions): string[] {
  const { hasTerm, hitText } = finder([...TERMS, ...withGlobal(extraTerms, false)]);
  const files = trackedFiles(root, paths, skip);
  return [...unread(files, mustRead), ...hitText(sweepTree(root, files, hasTerm))];
}
