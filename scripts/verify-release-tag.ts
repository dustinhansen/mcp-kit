#!/usr/bin/env node
// The release workflow's verify job. A release tag publishes only when it is
// `v` plus package.json's version, and the release's prerelease flag agrees
// with that version, because the flag decides npm's dist-tag. It runs the
// kit's own release-tag check from the built dist/, so build first.
//
//   node scripts/verify-release-tag.ts <tag> <prerelease>
//
// <prerelease> is the release's own flag, "true" or "false".
//
// Exits 1 listing every disagreement, or 0 printing the version.

import { fileURLToPath } from "node:url";
import { checkReleaseTag } from "#dist/index.js";

const [tag = "", prerelease = ""] = process.argv.slice(2);
const violations = checkReleaseTag({ root: fileURLToPath(new URL("..", import.meta.url)), tag, prerelease });
if (violations.length > 0) {
  for (const violation of violations) console.error(`verify: ${violation}`);
  process.exit(1);
}
console.log(`verify: ${tag} matches every version field`);
