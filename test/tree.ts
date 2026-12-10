// A throwaway git repo for a check to run on. Files are staged, not committed,
// which is enough for `git ls-files` to list them.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";

/** The kit's own checkout. */
export const kitRoot = fileURLToPath(new URL("..", import.meta.url));

/** `text` as a checkout with CRLF line endings holds it. */
export const crlf = (text: string) => text.replace(/\r?\n/g, "\r\n");

/** A staged git tree holding `files`, removed when the test ends. */
export function tree(t: TestContext, files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "mcp-kit-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  execFileSync("git", ["add", "-A"], { cwd: root });
  return root;
}
