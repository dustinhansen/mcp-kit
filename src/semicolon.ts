/**
 * The semicolon check. A server's strings and comments are written in the
 * same voice as its docs, which keeps semicolons out of prose. Tool
 * descriptions and prompts reach every client's model, and comments are what a
 * reader of the code meets first, so this reads both in the sources a repo
 * names. Code is not read, because a semicolon there is TypeScript, not prose.
 */

import { hitText, readTracked, SEMICOLON, trackedFiles, unread, type LineHit, type SweepOptions } from "./sweep.js";

// After one of these, a slash opens a regex literal rather than dividing. A
// `++` or `--` ends an operand, and so does TypeScript's non-null `!` after a
// name or a bracket, so a slash after either divides. A keyword after a dot is
// a property name, and one after a `$` is part of a name, so a slash after
// `o.in` or `$in` divides too.
const BEFORE_REGEX =
  /(?:^|[(,=:[&|?{};*%<>~^]|(?<![\w$)\]])!|(?<!\+)\+|(?<!-)-|(?<![.$])\b(?:return|typeof|yield|await|void|delete|in|of|instanceof|else|do|case|throw|new))\s*$/;

/**
 * The lines of `source` with a semicolon in a string literal or a comment.
 * It scans the whole file, because a template literal or a block comment can
 * span lines. A `${}` inside a template is code, so a semicolon there passes.
 * A quote or regex left open at a line's end, or anything left open at the
 * file's end, throws: the scan has lost its place, and every hit after that
 * point would be missed.
 */
export function semicolonsInProse(path: string, source: string): LineHit[] {
  const lines = source.split("\n");
  const hitLines = new Set<number>();
  // What the scanner is inside, and the line it opened on. Each `${}` records
  // the brace depth it opened at, so the brace that closes it returns to the
  // template, and the line its template opened on.
  type State = "code" | "line-comment" | "block-comment" | "regex" | '"' | "'" | "`";
  let state: State = "code";
  let opened = 0;
  const templates: Array<{ depth: number; opened: number }> = [];
  let depth = 0;
  let line = 0;
  // The tail of the code before this point, with each string or regex
  // standing in as "x", so a slash after an operand reads as division.
  let codeTail = "";
  const lost = (at: number, what: string) => new Error(`${path}:${at + 1} ${what}`);
  // Skips what a backslash escapes, counting a line it continues past.
  const skipEscaped = (i: number) => {
    if (source[i + 1] === "\r" && source[i + 2] === "\n") {
      line++;
      return i + 2;
    }
    if (source[i + 1] === "\n") line++;
    return i + 1;
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];
    if (ch === "\n") {
      if (state === '"' || state === "'" || state === "regex") throw lost(line, `a ${state} literal runs past the line`);
      line++;
      if (state === "line-comment") state = "code";
      if (state === "code") codeTail += ch;
      continue;
    }
    if (ch === SEMICOLON && state !== "code" && state !== "regex") hitLines.add(line);
    switch (state) {
      case "code":
        if (ch === "/" && next === "/") state = "line-comment";
        else if (ch === "/" && next === "*") state = "block-comment";
        else if (ch === "/" && BEFORE_REGEX.test(codeTail)) state = "regex";
        else if (ch === '"' || ch === "'" || ch === "`") state = ch;
        else if (ch === "{") depth++;
        else if (ch === "}") {
          const top = templates[templates.length - 1];
          if (top && top.depth === depth) {
            templates.pop();
            opened = top.opened;
            state = "`";
          } else depth--;
        }
        if (state === "code") codeTail = (codeTail + ch).slice(-40);
        else {
          if (ch !== "}") opened = line;
          if (state !== "line-comment" && state !== "block-comment") codeTail += "x";
        }
        break;
      case "block-comment":
        if (ch === "*" && next === "/") {
          state = "code";
          i++;
        }
        break;
      case "regex":
        if (ch === "\\") i = skipEscaped(i);
        else if (ch === "[") {
          while (i + 1 < source.length && source[i + 1] !== "]" && source[i + 1] !== "\n") {
            if (source[++i] === "\\") i = skipEscaped(i);
          }
        } else if (ch === "/") state = "code";
        break;
      case '"':
      case "'":
        if (ch === "\\") i = skipEscaped(i);
        else if (ch === state) state = "code";
        break;
      case "`":
        if (ch === "\\") i = skipEscaped(i);
        else if (ch === "`") state = "code";
        else if (ch === "$" && next === "{") {
          templates.push({ depth, opened });
          state = "code";
          codeTail = "{";
          i++;
        }
        break;
    }
  }
  if (state === "code" && templates.length > 0) throw lost(templates[0]!.opened, "a template is never closed");
  if (state !== "code" && state !== "line-comment") throw lost(opened, `a ${state} is never closed`);
  return [...hitLines].map((i) => ({ path, line: i + 1, text: lines[i]! }));
}

/** The semicolon violations in one file's text. Throws where `semicolonsInProse` does. */
export function semicolonHits(path: string, source: string): string[] {
  return hitText(semicolonsInProse(path, source));
}

export interface SemicolonOptions extends SweepOptions {
  /** The runtime sources, as git pathspecs. There is no default, since every repo lays them out its own way. */
  paths: readonly string[];
}

/**
 * Runs the semicolon check on a repo and returns its violations. A file the
 * scan loses its place in comes back as a violation naming where, since the
 * rest of that file went unread.
 */
export function sweepSemicolons({ root, paths, skip, mustRead }: SemicolonOptions): string[] {
  const files = trackedFiles(root, paths, skip);
  return [
    ...unread(files, mustRead),
    ...files.flatMap((path) => {
      try {
        return semicolonHits(path, readTracked(root, path));
      } catch (error) {
        return [`${(error as Error).message}, so the rest of the file went unread`];
      }
    }),
  ];
}
