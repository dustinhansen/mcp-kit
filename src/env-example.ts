/**
 * The .env.example check. `.env.example` is the template a Docker user copies
 * to `.env`, so it names every variable the README's environment table lists.
 * The ones the table marks required are set to placeholders, and every other
 * one is a commented line with the value the image runs with: the Dockerfile's
 * ENV value where it sets one, and otherwise a value that does what leaving the
 * variable unset does. So uncommenting a line changes nothing in the container.
 * The check compares the README, the example and the Dockerfile's ENV lines.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { joinContinuations } from "./sweep.js";

/** One row of the README's table: the variables its first column names and its "required" cell. */
export interface EnvTableRow {
  line: number;
  names: string[];
  required: string;
}

/** One `NAME=value` line in `.env.example`, set or commented out. */
export interface EnvEntry {
  line: number;
  name: string;
  value: string;
  commented: boolean;
}

/** How the check reads the README's table. */
export interface EnvTableRules {
  /** The heading over the table, without its `## `. Defaults to "Environment variables". */
  heading?: string;
  /**
   * Whether a row's "required" cell (the second column, trimmed) means the
   * image needs the variable set. Defaults to any value but "no" in any case,
   * which counts a variable required in http mode, as the image runs it.
   */
  isRequired?: (cell: string) => boolean;
}

const NAME = /`([A-Z][A-Z0-9_]*)`/g;
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The rows of the table under `## <heading>`, past its header and separator
 * rows. A row's first column can name more than one variable.
 */
export function envTableRows(readme: string, heading = "Environment variables"): EnvTableRow[] {
  const lines = readme.split("\n");
  const start = lines.findIndex((line) => new RegExp(`^## ${escape(heading)}\\s*$`).test(line));
  if (start < 0) return [];
  const rows: EnvTableRow[] = [];
  let seen = 0;
  for (let i = start + 1; i < lines.length && !/^## /.test(lines[i]!); i += 1) {
    if (!lines[i]!.startsWith("|")) continue;
    seen += 1;
    if (seen <= 2) continue;
    const cells = lines[i]!.split("|");
    rows.push({ line: i + 1, names: [...(cells[1] ?? "").matchAll(NAME)].map((m) => m[1]!), required: (cells[2] ?? "").trim() });
  }
  return rows;
}

/** Each `NAME=value` line in an example file. Comment lines that hold no assignment are prose. */
export function envEntries(example: string): EnvEntry[] {
  return example.split("\n").flatMap((text, i) => {
    const m = /^(#[ \t]*)?([A-Z][A-Z0-9_]*)=(.*)$/.exec(text);
    return m ? [{ line: i + 1, name: m[2]!, value: m[3]!.trim(), commented: Boolean(m[1]) }] : [];
  });
}

/**
 * The `NAME=value` pairs of an `ENV` line, where each name starts a word and a
 * value is one word or a quoted string, quotes kept. It walks the words rather
 * than matching a regex anywhere in the line, because a name pattern free to
 * start at any letter backtracks over a long run of capitals.
 */
function envPairs(args: string): Array<[name: string, value: string]> {
  const pairs: Array<[string, string]> = [];
  let at = 0;
  while (at < args.length) {
    if (/\s/.test(args[at]!)) {
      at += 1;
      continue;
    }
    let end = at;
    while (end < args.length && !/\s/.test(args[end]!)) end += 1;
    const word = args.slice(at, end);
    const eq = at + word.indexOf("=");
    if (eq < at || !/^[A-Z][A-Z0-9_]*$/.test(args.slice(at, eq))) {
      at = end;
      continue;
    }
    const quote = args[eq + 1];
    const close = quote === '"' || quote === "'" ? args.indexOf(quote, eq + 2) : -1;
    const stop = close === -1 ? end : close + 1;
    if (stop > eq + 1) pairs.push([args.slice(at, eq), args.slice(eq + 1, stop)]);
    // A name glued to the closing quote does not start a word, so skip to the next one.
    for (at = stop; at < args.length && !/\s/.test(args[at]!); at += 1);
  }
  return pairs;
}

/**
 * The variables a Dockerfile's ENV instructions set, with the line each
 * instruction starts on. A line continued with a backslash is read as one, and
 * a quoted value is read without its quotes.
 */
export function imageEnv(dockerfile: string): Map<string, { line: number; value: string }> {
  const env = new Map<string, { line: number; value: string }>();
  for (const { line, text } of joinContinuations(dockerfile)) {
    const keyword = /^\s*ENV\s/i.exec(text);
    if (!keyword) continue;
    const args = text.slice(keyword[0].length);
    // The older `ENV NAME value` form sets one variable to the rest of the line.
    const legacy = /^([A-Z][A-Z0-9_]*)\s+([^=\s].*)$/.exec(args.trim());
    const pairs = legacy ? [[legacy[1]!, legacy[2]!.trim()]] : envPairs(args);
    for (const [name, value] of pairs) env.set(name!, { line, value: value!.replace(/^(["'])(.*)\1$/, "$2") });
  }
  return env;
}

/** The files the check compares, as text, and the paths that label its violations. */
export interface EnvFiles {
  readme: { path: string; text: string };
  example: { path: string; text: string };
  /** Absent for a repo with no Dockerfile, which skips the value comparison. */
  dockerfile?: { path: string; text: string };
}

/** The violations between a README table, an example file and a Dockerfile. */
export function envExampleViolations({ readme, example, dockerfile }: EnvFiles, rules: EnvTableRules = {}): string[] {
  const { heading = "Environment variables", isRequired = (cell: string) => cell.toLowerCase() !== "no" } = rules;
  const rows = envTableRows(readme.text, heading);
  const tableNames = rows.flatMap((row) => row.names);
  if (tableNames.length === 0) return [`${readme.path} has no variables in a "## ${heading}" table`];

  const violations: string[] = [];
  const entries = envEntries(example.text);
  const byName = new Map<string, EnvEntry>();
  for (const entry of entries) {
    if (byName.has(entry.name)) violations.push(`${example.path}:${entry.line} ${entry.name}: listed more than once`);
    else byName.set(entry.name, entry);
  }

  for (const row of rows) {
    for (const name of row.names) {
      const entry = byName.get(name);
      const required = isRequired(row.required);
      if (!entry) violations.push(`${readme.path}:${row.line} ${name}: not in ${example.path}`);
      else if (required && entry.commented) {
        violations.push(`${example.path}:${entry.line} ${name}: commented out, but ${readme.path} marks it required`);
      } else if (!required && !entry.commented) {
        violations.push(`${example.path}:${entry.line} ${name}: set, but ${readme.path} marks it optional`);
      }
    }
  }
  const table = new Set(tableNames);
  for (const entry of byName.values()) {
    if (!table.has(entry.name)) violations.push(`${example.path}:${entry.line} ${entry.name}: not in the ${readme.path} table`);
  }

  if (dockerfile) {
    const env = imageEnv(dockerfile.text);
    for (const entry of byName.values()) {
      const image = env.get(entry.name);
      if (entry.commented && image && image.value !== entry.value) {
        violations.push(
          `${example.path}:${entry.line} ${entry.name}: ${entry.value} here, ${image.value} in ${dockerfile.path}:${image.line}`,
        );
      }
    }
  }
  return violations;
}

/** Where the check finds a repo's files. */
export interface EnvExampleOptions extends EnvTableRules {
  /** The repo's root directory. */
  root: string;
  /** Defaults to "README.md". */
  readme?: string;
  /** Defaults to ".env.example". */
  example?: string;
  /**
   * Defaults to "Dockerfile", and the value comparison is skipped when that
   * file doesn't exist. A path the repo names has to exist.
   */
  dockerfile?: string;
}

/** Runs the .env.example check on a repo and returns its violations. */
export function checkEnvExample(options: EnvExampleOptions): string[] {
  const { root, readme = "README.md", example = ".env.example", dockerfile = "Dockerfile", ...rules } = options;
  const required = options.dockerfile === undefined ? [readme, example] : [readme, example, dockerfile];
  const missing = required.filter((path) => !existsSync(join(root, path)));
  if (missing.length > 0) return missing.map((path) => `${path} does not exist`);
  const read = (path: string) => ({ path, text: readFileSync(join(root, path), "utf8") });
  return envExampleViolations(
    { readme: read(readme), example: read(example), dockerfile: existsSync(join(root, dockerfile)) ? read(dockerfile) : undefined },
    rules,
  );
}
