/**
 * The plumbing the checks share: which tracked files a check reads, and which
 * of their lines it flags. Each check keeps only its own default paths, its
 * own test for a line and the way it words a hit.
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** What every check takes from the repo that runs it. */
export interface SweepOptions {
  /** The repo's root directory, where `git ls-files` runs. */
  root: string;
  /** Git pathspecs for the files to read. Each check has its own default. */
  paths?: readonly string[];
  /** Repo-relative paths to leave out, such as a file that lists the patterns. */
  skip?: readonly string[];
  /**
   * Repo-relative paths the check must read. One it doesn't read comes back as
   * a violation, so a pathspec that stops matching fails instead of passing on
   * an empty tree.
   */
  mustRead?: readonly string[];
}

// Escaped, so the files that look for these characters hold none of their own.
export const EM_DASH = "\u2014";
export const SEMICOLON = "\u003b";

// Built from pieces, so the narration check reads the files that hold it clean.
export const FIRST_NAME = "Dus" + "tin";

/** A pattern a check looks for, with the label a hit carries. */
export type Rule = [label: string, pattern: RegExp];

/**
 * `rules` with each pattern's flags set the way a check reads it: with `g`
 * for a check that collects every match, without `g` or `y` for one that only
 * tests a line, so no pattern carries a `lastIndex` from one line to the next.
 */
export function withGlobal(rules: readonly Rule[], global: boolean): Rule[] {
  return rules.map(([label, pattern]) => {
    const flags = pattern.flags.replace(/[gy]/g, "") + (global ? "g" : "");
    return [label, new RegExp(pattern.source, flags)];
  });
}

/** A line a check flagged. `line` is 1-based and `text` is the line as written. */
export interface LineHit {
  path: string;
  line: number;
  text: string;
}

/** The tracked files under `paths` (git pathspecs), minus any in `skip`. */
export function trackedFiles(root: string, paths: readonly string[], skip: readonly string[] = []): string[] {
  return execFileSync("git", ["ls-files", "-z", "--", ...paths], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((path) => path !== "" && !skip.includes(path));
}

/** A violation for each path in `mustRead` that is not among `files`. */
export function unread(files: readonly string[], mustRead: readonly string[] = []): string[] {
  return mustRead.filter((path) => !files.includes(path)).map((path) => `${path} is not among the files the check reads`);
}

/**
 * A YAML or shell line without its trailing comment: everything from the first
 * `#` that follows whitespace is cut, along with that whitespace. A `#` inside a
 * word, as in `a#b`, starts no comment, and neither does one inside a quoted
 * span, as in `"a #b"`. A quote opens a span only where a value could start (the
 * line's start, or after whitespace or one of `[{,:`) and only when the same
 * quote character appears again later in the line, so the apostrophe in
 * `don't # note` and the stray quote in `a "b # note` leave the comment in
 * place. The scan doesn't tell a quote in the middle of a plain value from one
 * that opens a quoted value, and the later character may be an escaped or
 * doubled one, so in `key: a "b\" # note` the span never closes and the
 * comment stays. A doubled `''` inside single quotes and a backslash-escaped
 * character inside double quotes stay inside the span, as YAML reads them. It
 * scans rather than using a regex, because `\s+#.*$` backtracks over a long
 * run of spaces.
 */
export function withoutTrailingComment(text: string): string {
  const last = { '"': text.lastIndexOf('"'), "'": text.lastIndexOf("'") };
  let quote = "";
  for (let at = 0; at < text.length; at += 1) {
    const char = text[at]!;
    const before = at === 0 ? " " : text[at - 1]!;
    if (quote === '"') {
      if (char === "\\") at += 1;
      else if (char === '"') quote = "";
    } else if (quote === "'") {
      if (char === "'" && text[at + 1] === "'") at += 1;
      else if (char === "'") quote = "";
    } else if (char === "#" && at > 0 && /\s/.test(before)) {
      return text.slice(0, at).trimEnd();
    } else if ((char === '"' || char === "'") && last[char] > at && /[\s[{,:]/.test(before)) {
      quote = char;
    }
  }
  return text;
}

/**
 * The logical lines of a Dockerfile or shell text: a line ending in a
 * backslash is joined with the next, and each joined line keeps the 1-based
 * number of the line it starts on.
 */
export function joinContinuations(source: string): Array<{ line: number; text: string }> {
  const lines = source.split("\n");
  const joined: Array<{ line: number; text: string }> = [];
  for (let i = 0; i < lines.length; i += 1) {
    const start = i;
    let text = lines[i]!;
    while (/\\\s*$/.test(text) && i + 1 < lines.length) text = `${text.replace(/\\\s*$/, " ")}${lines[++i]}`;
    joined.push({ line: start + 1, text });
  }
  return joined;
}

/** The file at `path` under `root`, as text. */
export function readTracked(root: string, path: string): string {
  return readFileSync(join(root, path), "utf8");
}

/** Each hit as `path:line text`, the line trimmed. */
export function hitText(hits: readonly LineHit[]): string[] {
  return hits.map(({ path, line, text }) => `${path}:${line} ${text.trim()}`);
}

/** The lines of `source` that `matches` flags, labelled with `path`. */
export function matchingLines(path: string, source: string, matches: (line: string) => boolean): LineHit[] {
  return source
    .split("\n")
    .flatMap((text, i) => (matches(text) ? [{ path, line: i + 1, text }] : []));
}

/** The lines `matches` flags across `files`, read from `root`. */
export function sweepTree(root: string, files: readonly string[], matches: (line: string) => boolean): LineHit[] {
  return files.flatMap((path) => matchingLines(path, readTracked(root, path), matches));
}

// Any indent, so a fence nested under a list item counts too.
const FENCE = /^\s*(`{3,}|~{3,})/;

/** One fenced code block: its body's 0-based line indexes, fences excluded. */
export interface FencedBlock {
  body: number[];
}

/**
 * The fenced code blocks in `lines`. `fenced[i]` is true for every line that
 * is a fence or inside one, and `unclosed` is the 1-based line of a fence that
 * never closes (0 when every fence closes). A fence closes only on a bare
 * marker of its own kind at least as long as the one that opened it.
 */
export function fencedBlocks(lines: readonly string[]): { blocks: FencedBlock[]; fenced: boolean[]; unclosed: number } {
  const blocks: FencedBlock[] = [];
  const fenced: boolean[] = [];
  let fence = "";
  let opened = 0;
  lines.forEach((line, i) => {
    const marker = FENCE.exec(line)?.[1];
    if (!fence) {
      fenced.push(Boolean(marker));
      if (marker) {
        fence = marker;
        opened = i + 1;
        blocks.push({ body: [] });
      }
      return;
    }
    fenced.push(true);
    if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = "";
    else blocks[blocks.length - 1]!.body.push(i);
  });
  return { blocks, fenced, unclosed: fence ? opened : 0 };
}
