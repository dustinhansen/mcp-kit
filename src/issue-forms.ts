/**
 * The issue-form label check. An issue form's `labels:` only takes effect when
 * the repository already has each label, and GitHub drops a missing one without
 * saying so. So every label a form names is either one GitHub creates in a new
 * repository and the repo's settings doc leaves alone, or one that doc creates
 * with `gh label create`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readTracked, trackedFiles, unread, withoutTrailingComment, type SweepOptions } from "./sweep.js";

/**
 * The labels every new repository starts with. GitHub has added to this list
 * over time, so a newer default missing here fails the check rather than
 * slipping through it.
 */
export const GITHUB_DEFAULT_LABELS: readonly string[] = [
  "accessibility", "bug", "documentation", "duplicate", "enhancement",
  "good first issue", "help wanted", "invalid", "question", "wontfix",
];

/** The files the check reads unless the repo passes its own `paths`. */
export const ISSUE_FORM_PATHS = [".github/ISSUE_TEMPLATE/*.yml", ".github/ISSUE_TEMPLATE/*.yaml"];

const unquote = (label: string) => label.trim().replace(/^["']|["']$/g, "");

/**
 * The labels a form names, with the 1-based line of each, from a top-level
 * `labels:` key as a flow list, a block list or a comma-separated string.
 * `null` when the form has no such key.
 */
export function formLabels(source: string): Array<[line: number, label: string]> | null {
  const lines = source.split("\n");
  const at = lines.findIndex((line) => /^labels:/.test(line));
  if (at < 0) return null;
  // The comment comes off the whole line, because once `labels:` and the
  // spaces after it are gone, a comment right after the key has no whitespace
  // in front of its `#` and reads as the value.
  const value = withoutTrailingComment(lines[at]!).replace(/^labels:\s*/, "").trim();
  if (value.startsWith("[")) {
    return value.replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean).map((label) => [at + 1, label]);
  }
  if (value) return unquote(value).split(",").map((label) => label.trim()).filter(Boolean).map((label) => [at + 1, label]);
  const found: Array<[number, string]> = [];
  for (let i = at + 1; i < lines.length; i += 1) {
    const item = /^\s*-/.exec(lines[i]!);
    if (item) found.push([i + 1, unquote(withoutTrailingComment(lines[i]!.slice(item[0].length).trimStart()))]);
    else if (lines[i]!.trim() !== "" && !/^\s*#/.test(lines[i]!)) break;
  }
  return found;
}

// The `gh label` flags that take a value, so the word after one is not the name.
const VALUE_FLAGS = new Set(["-c", "--color", "-d", "--description", "-R", "--repo"]);

/**
 * The labels the `gh label create` or `gh label delete` lines in a doc name:
 * each line's first argument that is not a flag or a flag's value, as a bare
 * word or a quoted phrase.
 */
export function labelsAfter(doc: string, command: "create" | "delete"): Set<string> {
  const names = new Set<string>();
  for (const m of doc.matchAll(new RegExp(`^\\s*gh label ${command}\\s+(.*)$`, "gm"))) {
    const words = [...m[1]!.matchAll(/"[^"]*"|'[^']*'|\S+/g)].map((w) => w[0]);
    for (let i = 0; i < words.length; i += 1) {
      const word = words[i]!;
      if (VALUE_FLAGS.has(word)) i += 1;
      else if (!word.startsWith("-")) {
        names.add(unquote(word));
        break;
      }
    }
  }
  return names;
}

/** One form's text with the path that labels its violations. */
export interface IssueForm {
  path: string;
  source: string;
}

/**
 * Each form label the repository won't have: not a GitHub default the doc
 * leaves alone, and not one the doc creates. A form that names no labels is a
 * violation too, since every form these repos ship labels its issue for
 * triage, and a `labels:` shape the check can't parse reads as none.
 */
export function missingFormLabels(forms: readonly IssueForm[], doc: { path: string; text: string }): string[] {
  const created = labelsAfter(doc.text, "create");
  const deleted = labelsAfter(doc.text, "delete");
  const exists = (label: string) => created.has(label) || (GITHUB_DEFAULT_LABELS.includes(label) && !deleted.has(label));
  return forms.flatMap(({ path, source }) => {
    const labels = formLabels(source);
    if (labels === null || labels.length === 0) return [`${path} names no labels`];
    return labels
      .filter(([, label]) => !exists(label))
      .map(([line, label]) => `${path}:${line} ${label}: not created in ${doc.path}, and not a GitHub default it keeps`);
  });
}

export interface IssueFormOptions extends SweepOptions {
  /**
   * The doc whose `gh label create` and `gh label delete` lines set the repo's
   * labels. Defaults to "docs/publishing.md", and has to exist once the repo
   * has a form.
   */
  labelsDoc?: string;
}

/** Runs the issue-form label check on a repo and returns its violations. */
export function checkIssueFormLabels(options: IssueFormOptions): string[] {
  const { root, paths = ISSUE_FORM_PATHS, skip, mustRead, labelsDoc = "docs/publishing.md" } = options;
  // config.yml sets up the chooser and is not a form.
  const files = trackedFiles(root, paths, skip).filter((path) => !/(?:^|\/)config\.ya?ml$/.test(path));
  const forms = files.map((path) => ({ path, source: readTracked(root, path) }));
  const docPath = join(root, labelsDoc);
  if (forms.length > 0 && !existsSync(docPath)) return [...unread(files, mustRead), `${labelsDoc} does not exist`];
  const doc = { path: labelsDoc, text: forms.length > 0 ? readFileSync(docPath, "utf8") : "" };
  return [...unread(files, mustRead), ...missingFormLabels(forms, doc)];
}
