/**
 * The doc-voice check. Public docs are written in one plain first-person
 * voice. This reads every tracked Markdown file, and the issue forms a
 * reporter reads, for the phrasings that mark generated prose, for semicolons,
 * and for em dashes and dates, which belong in CHANGELOG headings only. A form
 * is read line by line like any doc, keys and all, so its structure passes
 * only while no key or comment trips a rule.
 *
 * Fenced and inline code are skipped. Each line is read with the next one
 * joined on, so a phrase the hard wrap splits is still caught. It reads the
 * literal text, so a tell phrased some other way is for review to catch.
 *
 * The npm and registry listings, and the comments a self-hoster reads in
 * .env.example, take the same rules when the repo names them. Only their prose
 * is read: the description strings of the 2 JSON files, parsed, and the env
 * file's comments. A raw package.json line can be a script, where a semicolon
 * is shell, and server.json lines carry URLs and example values.
 */

import { EM_DASH, fencedBlocks, FIRST_NAME, readTracked, SEMICOLON, trackedFiles, unread, withGlobal, type Rule, type SweepOptions } from "./sweep.js";

/** The files the check reads unless the repo passes its own `paths`. */
export const DOC_PATHS = ["*.md", ".github/ISSUE_TEMPLATE/*.yml", ".github/ISSUE_TEMPLATE/*.yaml"];

/**
 * MCP protocol revisions are named by date. They identify a spec, not when
 * something happened in the repo, so they pass the date rule.
 */
export const MCP_PROTOCOL_REVISIONS = ["2025-11-25", "2026-07-28"];

/** The tells every repo is held to. A pattern needs the `g` flag. */
export const TELLS: readonly Rule[] = [
  ["a passive decision", /\b(?:was|were|been)\s+(?:rejected|considered|chosen|decided)\b|\bit was decided\b/gi],
  // Case-sensitive, so the dustinhansen account in package and image names
  // does not match.
  ["a third-person reference to me", new RegExp(`\\b${FIRST_NAME}\\b|\\b[Tt]he maintainer\\b`, "g")],
  ["deliberate", /\bdeliberate/gi],
  ["robust", /\brobust/gi],
  ["seamless", /\bseamless/gi],
  ["leverage", /\bleverag/gi],
  ["ensure that", /\bensur(?:e|es|ed|ing)\s+that\b/gi],
  // A sentence that opens with it, so "a release note that lists changes"
  // passes, even when the wrap puts "note" at the start of a line.
  ["note that", /(?<=^\s*(?:>\s*)*(?:[-*+]\s+|\d+[.)]\s+)?[(*_]*|[.!?:]\s+[(*_]*)Note\s+that\b/g],
  ["it's worth noting", /\bit[’']?s\s+worth\s+noting\b/gi],
  ["importantly", /\bimportantly\b/gi],
  ["a summing-up opener", /\bin\s+(?:summary|conclusion)\b|\bat\s+the\s+end\s+of\s+the\s+day\b/gi],
  ["a stock connective", /\b(?:moreover|furthermore|additionally)\b/gi],
  ["utilize", /\butiliz/gi],
  ["streamline", /\bstreamlin/gi],
  ["comprehensive", /\bcomprehensive/gi],
  ["an inflated word", /\b(?:crucial|pivotal|impactful|game-changing|meticulous|holistic|synergy|tapestry|nuanced|empower|foster)/gi],
  ["delve", /\bdelv(?:e|es|ing)\b/gi],
  ["a stock pleasantry", /\b(?:dive\s+in|hope\s+this\s+helps|happy\s+to\s+help|feel\s+free\s+to|don[’']?t\s+hesitate)\b/gi],
  ["not only ... but also", /\bnot\s+only\b.*\bbut\s+also\b/gi],
];

// Capitalized only, so the verb "may" is not a month.
const MONTH =
  "(?:January|February|March|April|May|June|July|August|September|October|November|December" +
  "|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept|Sep|Oct|Nov|Dec)\\.?(?![a-z])";

const DATES = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}\/\d{1,2}\/\d{4}\b/g,
  new RegExp(`\\b${MONTH}\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, "g"),
  new RegExp(`\\b${MONTH},?\\s+\\d{4}\\b`, "g"),
];

// The file's lines with fenced code blanked out and inline code spans
// replaced by a space, plus the line of a fence that never closes.
function proseLines(lines: string[]) {
  const { fenced, unclosed } = fencedBlocks(lines);
  const prose = lines.map((line, i) => (fenced[i] ? "" : line.replace(/`[^`]*`/g, " ")));
  return { prose, unclosed };
}

// Matches of `pattern` that start on this line, reading on into the next.
function startingHere(pattern: RegExp, line: string, next: string) {
  return [...`${line} ${next}`.matchAll(pattern)]
    .filter((m) => m.index < line.length)
    .map((m) => m[0].replace(/\s+/g, " "));
}

/** The word lists a repo can pass to the doc-voice check. */
export interface VoiceRules {
  /** Dates that name a spec rather than an event. Defaults to MCP_PROTOCOL_REVISIONS. */
  protocolRevisions?: readonly string[];
  /** Tells the repo adds to TELLS. Each is read with the `g` flag, whatever flags it carries. */
  extraTells?: readonly Rule[];
}

/**
 * The doc-voice violations in one file's text. `path` labels each hit, and a
 * path ending in CHANGELOG.md lets its headings carry an em dash and a date.
 */
export function voiceHits(path: string, source: string, rules: VoiceRules = {}): string[] {
  const { protocolRevisions = MCP_PROTOCOL_REVISIONS, extraTells = [] } = rules;
  const tells = [...TELLS, ...withGlobal(extraTells, true)];
  const isChangelog = path === "CHANGELOG.md" || path.endsWith("/CHANGELOG.md");
  const lines = source.split("\n");
  const { prose, unclosed } = proseLines(lines);
  const hits: string[] = [];
  prose.forEach((text, i) => {
    if (!text) return;
    const at = `${path}:${i + 1}`;
    const next = prose[i + 1] ?? "";
    const original = lines[i]!.trim();
    for (const [tell, pattern] of tells) {
      for (const match of startingHere(pattern, text, next)) hits.push(`${at} ${tell} ("${match}"): ${original}`);
    }
    if (text.includes(SEMICOLON)) hits.push(`${at} a semicolon: ${original}`);
    if (isChangelog && /^#{1,6}\s/.test(text)) return;
    if (text.includes(EM_DASH)) hits.push(`${at} an em dash: ${original}`);
    const dates = new Set(DATES.flatMap((pattern) => startingHere(pattern, text, next)));
    for (const date of dates) {
      if (!protocolRevisions.includes(date)) hits.push(`${at} a date ("${date}"): ${original}`);
    }
  });
  if (unclosed) hits.push(`${path}:${unclosed} a code fence that never closes`);
  return hits;
}

/**
 * Every `description` string under `value`, keyed by its JSON path, so a new
 * field in server.json is read without a change here.
 */
export function descriptions(value: unknown, at = ""): Array<[path: string, text: string]> {
  if (Array.isArray(value)) return value.flatMap((item, i) => descriptions(item, `${at}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, item]): Array<[string, string]> => {
    const path = at ? `${at}.${key}` : key;
    return key === "description" && typeof item === "string" ? [[path, item]] : descriptions(item, path);
  });
}

/**
 * The prose comments of an env file with their `#` stripped, so a phrase the
 * wrap splits still joins up. A commented-out assignment is a value, not
 * prose, and every other line is blanked so a hit keeps its line number.
 */
export function envComments(source: string): string {
  return source
    .split("\n")
    .map((line) => {
      const hash = /^\s*#/.exec(line);
      const comment = hash ? line.slice(hash[0].length).trimStart() : undefined;
      return comment === undefined || /^[A-Z][A-Z0-9_]*=/.test(comment) ? "" : comment;
    })
    .join("\n");
}

/** The violations in a package.json's `description`, or one saying it has none. */
export function packageDescriptionHits(path: string, source: string, rules?: VoiceRules): string[] {
  const { description } = JSON.parse(source) as { description?: unknown };
  return typeof description === "string"
    ? voiceHits(`${path} description`, description, rules)
    : [`${path} has no description`];
}

/** The violations in every `description` string of an MCP registry server.json. */
export function serverJsonHits(path: string, source: string, rules?: VoiceRules): string[] {
  return descriptions(JSON.parse(source)).flatMap(([at, text]) => voiceHits(`${path} ${at}`, text, rules));
}

/** The violations in an env file's prose comments. */
export function envExampleHits(path: string, source: string, rules?: VoiceRules): string[] {
  return voiceHits(path, envComments(source), rules);
}

export interface DocVoiceOptions extends SweepOptions, VoiceRules {
  /** The package.json whose `description` is the npm listing. */
  packageJson?: string;
  /** The MCP registry server.json whose `description` strings are its listing. */
  serverJson?: string;
  /** The env template whose comments a self-hoster reads. */
  envExample?: string;
}

/** Runs the doc-voice check on a repo and returns its violations. */
export function sweepDocVoice(options: DocVoiceOptions): string[] {
  const { root, paths = DOC_PATHS, skip, mustRead, packageJson, serverJson, envExample, ...rules } = options;
  const files = trackedFiles(root, paths, skip);
  return [
    ...unread(files, mustRead),
    ...files.flatMap((path) => voiceHits(path, readTracked(root, path), rules)),
    ...(packageJson ? packageDescriptionHits(packageJson, readTracked(root, packageJson), rules) : []),
    ...(serverJson ? serverJsonHits(serverJson, readTracked(root, serverJson), rules) : []),
    ...(envExample ? envExampleHits(envExample, readTracked(root, envExample), rules) : []),
  ];
}
