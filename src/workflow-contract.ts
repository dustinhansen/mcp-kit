/**
 * The workflow contract. It holds a repo's GitHub workflows to the guarantees
 * that apply to any workflow, read from the raw YAML rather than a parser, so it
 * needs no dependency. A floating action tag, a job with no timeout, a trigger
 * that hands fork code the base repository's context, or a token broader than
 * it needs changes nothing visible until it is misused, so the pull request
 * that brings one in is the only reliable place to catch it.
 *
 * Each guarantee is a function that takes the workflows and returns its
 * violations. The repo passes its own allowlists for the write scopes and
 * secrets its jobs need, and a row with nothing left to allow fails too, so an
 * allowlist cannot outlive the grant it names. It names the jobs that must run
 * setup-node with its automatic cache off the same way, and a row whose job is
 * gone fails.
 */

import { posix } from "node:path";
import { readTracked, trackedFiles, unread, withoutTrailingComment, type SweepOptions } from "./sweep.js";

/** Where GitHub reads a repo's workflows from. */
export const WORKFLOWS_DIR = ".github/workflows";

/** One workflow file: its repo-relative path and its raw source. */
export interface Workflow {
  path: string;
  source: string;
}

/** A job-level write grant a repo allows: workflow file name, job key and scope. */
export type WriteGrant = [file: string, job: string, scope: string];

/** A secret read a repo allows: workflow file name, job key and secret name. */
export type SecretGrant = [file: string, job: string, secret: string];

/** A job that must run setup-node with its automatic cache off: workflow file name and job key. */
export type UncachedJob = [file: string, job: string];

/** A `key:` block. `line` is the key's own line, 1-based within the text searched. */
export interface Block {
  inline: string;
  body: string;
  line: number;
}

/** A job's step, as `stepBlocks` returns it. `line` is its first line in the workflow. */
export interface Step {
  lines: string[];
  line: number;
}

/** A job under `jobs:`. `line` is its header's line in the workflow. */
export interface Job {
  name: string;
  body: string;
  line: number;
}

interface SecretRead {
  label: string;
  secret?: string;
  line: number;
}

/** The file name allowlist rows use for a workflow. */
const fileName = (workflow: Workflow) => posix.basename(workflow.path);

/** `path:line`, or the path alone for a finding about something missing. */
const where = (workflow: Workflow, line?: number) => (line === undefined ? workflow.path : `${workflow.path}:${line}`);

/**
 * `text` as lines, with a CRLF ending read as LF. A checkout with Git's
 * `core.autocrlf` on holds its workflows with CRLF endings, and a `\r` left on a
 * line would stop a key like `jobs:` from matching. Every reader here splits
 * through this, and the blocks they return are joined with `\n` alone.
 */
const splitLines = (text: string) => text.split(/\r?\n/);

/** The 1-based line of the character at `index` in `source`. */
const lineAt = (source: string, index: number) => splitLines(source.slice(0, index)).length;

const indentOf = (line: string) => line.length - line.trimStart().length;

/**
 * The lines directly under a `key:` declared at `indent` spaces, up to the next
 * line whose own indent is no deeper. A blank line or a comment does not end
 * the block, since YAML lets either sit anywhere inside one, and a comment at
 * the key's own indent would otherwise hide the grant below it. `inline` is
 * whatever follows the key on its own line. Null when no line declares the key
 * at that indent. A key with nothing under it returns a block whose `body` holds
 * only blank and comment lines, or is empty.
 */
export function childBlock(source: string, key: string, indent: number): Block | null {
  const prefix = " ".repeat(indent);
  const lines = splitLines(source);
  const at = lines.findIndex((line) => line === `${prefix}${key}:` || line.startsWith(`${prefix}${key}: `));
  if (at === -1) return null;

  const body: string[] = [];
  for (const line of lines.slice(at + 1)) {
    if (line.trim() !== "" && !line.trim().startsWith("#") && indentOf(line) <= indent) break;
    body.push(line);
  }
  return { inline: lines[at]!.slice(prefix.length + key.length + 1).trim(), body: body.join("\n"), line: at + 1 };
}

/**
 * Each job under `jobs:`, as its key and the raw text of its own block. A
 * quoted key or a trailing comment on the header is still a header. Without
 * that, `deploy: # why` folds into the job above and its grants are never read.
 * An empty list when the workflow has no top-level `jobs:` key, or when the
 * block under it names no job.
 */
export function jobBlocks(source: string): Job[] {
  const jobsBlock = childBlock(source, "jobs", 0);
  if (jobsBlock === null) return [];

  const jobs: Array<{ name: string; lines: string[]; line: number }> = [];
  splitLines(jobsBlock.body).forEach((line, i) => {
    const header = /^ {2}["']?([A-Za-z0-9_-]+)["']?:(?:\s*|\s+#[\s\S]*)$/.exec(line);
    if (header) jobs.push({ name: header[1]!, lines: [], line: jobsBlock.line + 1 + i });
    else jobs[jobs.length - 1]?.lines.push(line);
  });
  return jobs.map((job) => ({ name: job.name, body: job.lines.join("\n"), line: job.line }));
}

/** The line in the workflow of a block found in `job`'s body. */
const inJob = (job: Job, block: Block) => job.line + block.line;

/**
 * A `key:` block's entries as trimmed lines, the inline form included, with
 * comment lines dropped. Null when the key is absent, which callers tell apart
 * from an empty block, whose entries are an empty list.
 */
export function blockEntries(block: Block | null): string[] | null {
  if (block === null) return null;
  return [block.inline, ...splitLines(block.body).map((line) => line.trim())].filter(
    (entry) => entry !== "" && !entry.startsWith("#"),
  );
}

/**
 * The entries of a flow map that opens on `block`'s key line, as trimmed
 * `key: value` text with comments dropped. `lines` is the text `block` was
 * found in. The map runs to the brace that closes it, which can sit on a line
 * of its own at the key's indent, past where the block ends. A `${{ }}`
 * expression inside it balances out, and a brace in a quoted value doesn't
 * count. Null when the map never closes.
 */
export function flowMapEntries(lines: readonly string[], block: Block): string[] | null {
  // Braces open minus braces closed, outside quoted text. A quote opens only
  // where a value starts, after `{`, `,` or `:`, as YAML reads one. A backslash
  // escapes the next character inside double quotes, and '' is a quote inside
  // single ones.
  const depth = (text: string) => {
    let open = 0;
    let quote = "";
    let previous = "{";
    for (let i = 0; i < text.length; i++) {
      const char = text[i]!;
      if (quote === '"' && char === "\\") i++;
      else if (quote !== "") {
        if (char !== quote) continue;
        if (quote === "'" && text[i + 1] === "'") i++;
        else quote = "";
      } else if ((char === '"' || char === "'") && "{,:".includes(previous)) quote = char;
      else if (char === "{") open++;
      else if (char === "}") open--;
      if (quote === "" && char.trim() !== "") previous = char;
    }
    return open;
  };
  const parts = [withoutComment(block.inline)];
  for (const line of lines.slice(block.line)) {
    if (depth(parts.join(" ")) <= 0) break;
    parts.push(withoutComment(line));
  }
  const flow = /^\{(.*)\}$/.exec(parts.filter(Boolean).join(" "));
  return flow ? flow[1]!.split(",").map((entry) => entry.trim()).filter(Boolean) : null;
}

/** A YAML scalar without the quotes around it. */
export const unquote = (text: string) => text.replace(/^["']|["']$/g, "");

/**
 * A one-line value without its comment, read as `withoutTrailingComment` reads
 * one, so a `#` inside a quoted value or a word stays in the value. The leading
 * space lets a `#` that opens the text start a comment too, as in the `inline`
 * of `on: # note`, which the shared helper leaves alone at a line's start.
 * Text that is all comment, such as the `inline` of a key with nothing after
 * it but a note, returns an empty string.
 */
export function withoutComment(text: string): string {
  return withoutTrailingComment(` ${text}`).trim();
}

/** A `uses:` line, as `usesLines` returns it. `line` is its line in the workflow. */
export interface UsesLine {
  value: string;
  comment: string | undefined;
  line: number;
}

/**
 * Every `uses:` line in a workflow, wherever it sits: a step's action, or a
 * job's call into a reusable workflow (no leading `-`). `value` is the
 * reference before any trailing comment, quotes kept, and `comment` is what
 * follows `#`, or undefined when there is none or it is empty. A line with
 * text after the reference that is not a comment is not read as a reference,
 * so it is left out.
 */
export function usesLines(source: string): UsesLine[] {
  const found: UsesLine[] = [];
  splitLines(source).forEach((text, at) => {
    const uses = /^\s*(?:-\s*)?uses:\s*(\S+)/.exec(text);
    if (!uses) return;
    // \S+ stops at whitespace, so anything after the reference is a comment or not one.
    const rest = text.slice(uses[0].length).trim();
    if (rest !== "" && !rest.startsWith("#")) return;
    found.push({ value: uses[1]!, comment: rest.slice(1).trim() || undefined, line: at + 1 });
  });
  return found;
}

/**
 * owner/repo@<sha>, or owner/repo/<path to a reusable workflow>@<sha>, with the
 * version the SHA resolves to in a trailing comment. A reusable workflow in the
 * same repository (`./.github/workflows/x.yml`) has no SHA to pin.
 */
const SHA_PINNED = /^[\w.-]+\/[\w.-]+(\/[\w./-]+)?@[0-9a-f]{40}$/;
const VERSION_COMMENT = /^v\d+(\.\d+\.\d+)?$/;

/**
 * Every `uses:` pinned to a full commit SHA, with a trailing comment naming the
 * version as a major (`# v7`) or a full version (`# v7.0.1`).
 */
export function pinViolations(workflows: readonly Workflow[]): string[] {
  const violations: string[] = [];
  for (const workflow of workflows) {
    for (const { value, comment, line } of usesLines(workflow.source)) {
      if (value.startsWith("./")) continue;
      if (!SHA_PINNED.test(value)) {
        violations.push(`${where(workflow, line)} "${value}" is not pinned to a full commit SHA`);
      } else if (!comment || !VERSION_COMMENT.test(comment)) {
        violations.push(`${where(workflow, line)} "${value}" is SHA-pinned but has no trailing "# vN" or "# vN.N.N" comment naming the version`);
      }
    }
  }
  return violations;
}

/**
 * Every job declares `timeout-minutes` and `runs-on`. A job with no timeout runs
 * for GitHub's six-hour default when it hangs, and one with no runs-on is a
 * workflow GitHub refuses to run. A job that calls a reusable workflow
 * (`uses:` at job level) is exempt, since GitHub rejects both keys there and
 * the called workflow owns them. A workflow with no jobs fails too, so the
 * check cannot pass on a file it read nothing from.
 */
export function jobKeyViolations(workflows: readonly Workflow[]): string[] {
  const violations: string[] = [];
  for (const workflow of workflows) {
    const jobs = jobBlocks(workflow.source);
    if (jobs.length === 0) violations.push(`${where(workflow)} declares no jobs`);
    for (const job of jobs) {
      if (/^ {4}uses:/m.test(job.body)) continue;
      for (const key of ["timeout-minutes", "runs-on"]) {
        if (!new RegExp(`^ {4}${key}:[ \\t]*[^\\s#]`, "m").test(job.body)) {
          violations.push(`${where(workflow, job.line)} job "${job.name}" declares no ${key}`);
        }
      }
    }
  }
  return violations;
}

// Triggers that run fork-initiated work with the base repository's token and
// secrets. Each line is read without its comment first, so a quoted `#` before
// the trigger cannot hide it.
const FORK_EXPOSED_TRIGGER = /\b(pull_request_target|workflow_run)\b/;

/** No workflow triggers on `pull_request_target` or `workflow_run`. */
export function triggerViolations(workflows: readonly Workflow[]): string[] {
  return workflows.flatMap((workflow) => {
    const lines = splitLines(workflow.source).map(withoutComment);
    const at = lines.findIndex((line) => FORK_EXPOSED_TRIGGER.test(line));
    if (at === -1) return [];
    const trigger = FORK_EXPOSED_TRIGGER.exec(lines[at]!)!;
    return [`${where(workflow, at + 1)} triggers on ${trigger[1]}, which runs fork-initiated work with base-repository access`];
  });
}

/**
 * Every `pull_request` trigger is filtered to branches and cancels a superseded
 * run. With no `branches:` filter it runs on a pull request into any branch,
 * and a workflow that never cancels queues a redundant run behind every push to
 * the pull request's branch. The list forms (`on: pull_request`,
 * `on: [pull_request, push]`, or `- pull_request` under `on:`) can carry no
 * filter, so they count as an unfiltered trigger. Both findings point at the
 * `on:` line.
 */
export function pullRequestViolations(workflows: readonly Workflow[]): string[] {
  const violations: string[] = [];
  for (const workflow of workflows) {
    const on = childBlock(workflow.source, "on", 0);
    if (on === null) continue;
    const listed =
      /\bpull_request\b/.test(withoutComment(on.inline)) || /^ {2}- *["']?pull_request["']?\s*(#.*)?$/m.test(on.body);
    const pullRequest = childBlock(on.body, "pull_request", 2);
    if (!listed && pullRequest === null) continue;
    const filtered =
      pullRequest !== null &&
      (/^ {4}branches:/m.test(pullRequest.body) || /\bbranches\s*:/.test(withoutComment(pullRequest.inline)));
    if (listed || !filtered) violations.push(`${where(workflow, on.line)} triggers on pull_request with no branches: filter`);
    const cancel = childBlock(workflow.source, "concurrency", 0)?.body.match(/^ {2}cancel-in-progress:(.*)$/m);
    const value = cancel ? withoutComment(cancel[1]!).replace(/^["']|["']$/g, "") : "";
    if (value === "" || value === "false") {
      violations.push(`${where(workflow, on.line)} triggers on pull_request but never cancels a superseded run`);
    }
  }
  return violations;
}

/**
 * The scopes a `permissions:` block grants, each with the level it names
 * (`none`, `read` or `write`, or whatever else is written there). The inline
 * forms count too: `read-all` and `write-all` come back under their own names,
 * and a flow mapping (`{ contents: write }`) is the same grant in braces, on one
 * line or wrapped. Trailing comments go first, so one after the closing brace
 * cannot hide it. An absent block grants nothing of its own.
 */
export function scopeGrants(block: Block | null): Map<string, string> {
  const entries = (blockEntries(block) ?? []).map(withoutTrailingComment);
  const flow = /^\{(.*)\}$/.exec(entries.join(" "));
  const grants = new Map<string, string>();
  for (const pair of flow ? flow[1]!.split(",") : entries) {
    const text = pair.trim();
    const blanket = /^["']?(read|write)-all["']?$/.exec(text);
    if (blanket) grants.set(`${blanket[1]}-all`, blanket[1]!);
    const grant = /^["']?([\w-]+)["']?\s*:\s*["']?([\w-]+)["']?$/.exec(text);
    if (grant) grants.set(grant[1]!, grant[2]!);
  }
  return grants;
}

/** The scopes a `permissions:` block grants write, `write-all` included. */
const writeScopes = (block: Block | null) =>
  [...scopeGrants(block)].filter(([, level]) => level === "write").map(([scope]) => scope);

const scopeLabel = (scope: string) => (scope === "write-all" ? "write-all" : `${scope}: write`);

/**
 * Every workflow declares its default token, and that default is read-only. A
 * workflow with no `permissions:` block gets whatever the repository setting
 * says, which can be write, and a write default reaches every job, including
 * ones added later without anyone deciding they need it.
 */
export function defaultPermissionViolations(workflows: readonly Workflow[]): string[] {
  const violations: string[] = [];
  for (const workflow of workflows) {
    const block = childBlock(workflow.source, "permissions", 0);
    if (block === null) {
      violations.push(`${where(workflow)} declares no workflow-level permissions:, so its default token is the repository's`);
      continue;
    }
    for (const scope of writeScopes(block)) {
      violations.push(`${where(workflow, block.line)} grants ${scopeLabel(scope)} at workflow level, where only read is allowed`);
    }
  }
  return violations;
}

const rowKey = (...parts: string[]) => parts.join(" › ");

/** A violation, worded by `stale`, for each row of `allowlist` that `seen` never matched. */
function staleRows<Row extends [string, string, string]>(
  allowlist: readonly Row[],
  seen: ReadonlySet<string>,
  stale: (row: Row) => string,
): string[] {
  return allowlist.filter((row) => !seen.has(rowKey(...row))).map(stale);
}

/**
 * A job grants a write scope only where `allowlist` names it. Adding a row is
 * the review, since it is the diff that shows a job gaining a write token. A
 * row whose job no longer grants the scope fails as stale, and so does one
 * naming a workflow that is not there.
 */
export function writeScopeViolations(
  workflows: readonly Workflow[],
  allowlist: readonly WriteGrant[] = [],
  dir = WORKFLOWS_DIR,
): string[] {
  const allowed = new Set(allowlist.map((row) => rowKey(...row)));
  const granted = new Set<string>();
  const violations: string[] = [];
  for (const workflow of workflows) {
    for (const job of jobBlocks(workflow.source)) {
      const block = childBlock(job.body, "permissions", 4);
      for (const scope of writeScopes(block)) {
        const key = rowKey(fileName(workflow), job.name, scope);
        granted.add(key);
        if (!allowed.has(key)) {
          violations.push(
            `${where(workflow, inJob(job, block!))} job "${job.name}" grants ${scopeLabel(scope)}, which is not on the write-scope allowlist`,
          );
        }
      }
    }
  }
  return [
    ...violations,
    ...staleRows(allowlist, granted, ([file, job, scope]) =>
      `${posix.join(dir, file)} job "${job}" does not grant ${scopeLabel(scope)}, so its write-scope allowlist row is stale`,
    ),
  ];
}

/** Every `${{ }}` in `text`, found by scanning so an unclosed one cannot make it backtrack. */
function expressionsIn(text: string): Array<{ text: string; line: number }> {
  const found: Array<{ text: string; line: number }> = [];
  for (let open = text.indexOf("${{"); open !== -1; open = text.indexOf("${{", open)) {
    const close = text.indexOf("}}", open + 3);
    if (close === -1) break;
    found.push({ text: text.slice(open + 3, close), line: lineAt(text, open) });
    open = close + 2;
  }
  return found;
}

/**
 * Each secret read in `text`, with its 1-based line there: a named secret, the
 * whole secrets context, the job token, or a `secrets:` key, which hands a
 * called workflow secrets without any expression. Contexts are read only
 * inside an expression (a `${{ }}`, or the bare form an `if:` takes) and are
 * case-insensitive there, so every expression is searched for the secrets
 * context in any spelling (dot, bracket, `toJSON(secrets)`) and for
 * `github.token` or `github['token']`, which is the same value as
 * `secrets.GITHUB_TOKEN`. A `${{ }}` may span lines, and a bare `if:` runs on
 * over the lines indented deeper than its key, as a block scalar or a wrapped
 * plain scalar does. A whole-line comment is not code, so it is blanked, which
 * keeps every other line where it was.
 */
function secretReads(text: string): SecretRead[] {
  const lines = splitLines(text).map((line) => (/^\s*#/.test(line) ? "" : line));
  const code = lines.join("\n");
  const expressions = expressionsIn(code);
  const reads: SecretRead[] = [];
  lines.forEach((line, at) => {
    if (/^\s*(?:-\s*)?["']?secrets["']?\s*:/.test(line)) reads.push({ label: "hands secrets: to a called workflow", line: at + 1 });
    const bareIf = /^(\s*(?:-\s*)?)if:/.exec(line);
    const condition = bareIf ? line.slice(bareIf[0].length).trim() : "";
    // An if: written as an expression is already among the expressions.
    if (!bareIf || condition.startsWith("${{")) return;
    const value = [condition];
    for (const next of lines.slice(at + 1)) {
      if (next.trim() !== "" && indentOf(next) <= bareIf[1]!.length) break;
      value.push(next);
    }
    expressions.push({ text: value.join("\n"), line: at + 1 });
  });
  for (const expression of expressions) {
    for (const [, member] of expression.text.matchAll(/\bsecrets\b(?:\s*\.\s*([A-Za-z0-9_]+))?/gi)) {
      reads.push(
        member
          ? { label: `reads the secret ${member}`, secret: member, line: expression.line }
          : { label: "reads the secrets context", line: expression.line },
      );
    }
    if (/\bgithub\s*(\.\s*token\b|\[\s*["']token["']\s*\])/i.test(expression.text)) {
      reads.push({ label: "reads the job token", secret: "GITHUB_TOKEN", line: expression.line });
    }
  }
  return reads.sort((a, b) => a.line - b.line);
}

/**
 * Everything in a workflow but its `jobs:` block, which is where a top-level
 * `env:`, `defaults:` or any key after `jobs:` sits. The jobs are blanked
 * rather than cut, so every other line keeps its number.
 */
function outsideJobs(source: string): string {
  const lines = splitLines(source);
  const at = lines.findIndex((line) => /^jobs:/.test(line));
  if (at === -1) return source;
  let end = at + 1;
  while (end < lines.length && (lines[end]!.trim() === "" || /^[\s#]/.test(lines[end]!))) end += 1;
  return lines.map((line, i) => (i >= at && i < end ? "" : line)).join("\n");
}

/**
 * Secrets are read only where `allowlist` names them, and the workflows in
 * `noSecrets` read none at all. A CI workflow runs on a fork's pull request,
 * which gets no repository secrets, and publishes nothing, so it has no use for
 * one. The job token counts as a secret, read as `secrets.GITHUB_TOKEN` or
 * `github.token`. A read outside a job, of the whole secrets context, or
 * through a `secrets:` key can take no row. A row whose read is gone is stale,
 * a row naming a `noSecrets` workflow can never stand, and a `noSecrets`
 * workflow that is not there fails, so the guarantee cannot lapse with a
 * renamed file.
 */
export function secretViolations(
  workflows: readonly Workflow[],
  allowlist: readonly SecretGrant[] = [],
  noSecrets: readonly string[] = ["ci.yml"],
  dir = WORKFLOWS_DIR,
): string[] {
  const names = workflows.map(fileName);
  const violations = noSecrets.filter((file) => !names.includes(file)).map((file) => `there is no ${posix.join(dir, file)}`);
  const allowed = new Set(allowlist.map((row) => rowKey(...row)));
  const read = new Set<string>();
  for (const workflow of workflows) {
    const name = fileName(workflow);
    if (noSecrets.includes(name)) {
      violations.push(...secretReads(workflow.source).map(({ label, line }) => `${where(workflow, line)} ${label}`));
      continue;
    }
    violations.push(
      ...secretReads(outsideJobs(workflow.source)).map(({ label, line }) => `${where(workflow, line)} ${label} outside a job`),
    );
    for (const job of jobBlocks(workflow.source)) {
      for (const { label, secret, line } of secretReads(job.body)) {
        const at = where(workflow, job.line + line);
        if (secret === undefined) {
          violations.push(`${at} job "${job.name}" ${label}`);
          continue;
        }
        read.add(rowKey(name, job.name, secret));
        if (!allowed.has(rowKey(name, job.name, secret))) {
          violations.push(`${at} job "${job.name}" ${label}, which is not on the secret allowlist`);
        }
      }
    }
  }
  return [
    ...violations,
    ...staleRows(allowlist, read, ([file, job, secret]) =>
      noSecrets.includes(file)
        ? `${posix.join(dir, file)} reads no secret, so its secret allowlist row for job "${job}" cannot stand`
        : `${posix.join(dir, file)} job "${job}" does not read ${secret}, so its secret allowlist row is stale`,
    ),
  ];
}

/**
 * A job's steps, each as its lines with the leading `- ` turned into indent, so
 * the step's first key sits at the same indent as the rest. `line` is the
 * step's first line in the workflow.
 */
export function stepBlocks(job: Job): Step[] {
  const block = childBlock(job.body, "steps", 4);
  if (block === null) return [];
  const steps: Step[] = [];
  splitLines(block.body).forEach((line, i) => {
    if (/^ {6}- /.test(line)) steps.push({ lines: [line.replace(/^( {6})- /, "$1  ")], line: inJob(job, block) + 1 + i });
    else steps[steps.length - 1]?.lines.push(line);
  });
  return steps;
}

const SETUP_NODE = /^ {8}uses:\s*["']?actions\/setup-node@/;
const NO_CACHE = "package-manager-cache: false";

/**
 * A step's `with:` inputs as `key: value` text, in block or flow form. A block
 * entry sits exactly 2 spaces under `with:`, so a line inside a multi-line value
 * is not read as an input. Comment lines are dropped, and a trailing comment
 * needs a space before its `#`, as YAML has it.
 */
function stepInputs(step: string[]): string[] {
  const block = childBlock(step.join("\n"), "with", 8);
  if (block === null) return [];
  if (block.inline.startsWith("{")) {
    return flowMapEntries(step, block) ?? [];
  }
  return splitLines(block.body)
    .filter((line) => /^ {10}[^\s#]/.test(line))
    .map(withoutComment);
}

/** An input's value when `inputs` sets `key`, unquoted, or undefined. */
function inputValue(inputs: readonly string[], key: string): string | undefined {
  for (const entry of inputs) {
    const match = /^["']?([\w-]+)["']?\s*:\s*(.*)$/.exec(entry);
    if (match?.[1] === key) return match[2]!.replace(/^["']|["']$/g, "");
  }
  return undefined;
}

/**
 * Every setup-node step in the jobs `jobs` names sets
 * `package-manager-cache: false`. setup-node turns an npm cache on by itself
 * when package.json names a `packageManager`, at the top level or under
 * `devEngines`, so a job that installs from the lockfile alone (a release job,
 * say) can pick one up from a package.json edit that never touches the
 * workflow. A named job's step that asks for a cache with `cache:` fails too,
 * since that input caches whatever `package-manager-cache` says. A row whose
 * workflow or job is not there fails as stale, and so does one whose job runs
 * no setup-node step, so a renamed job cannot leave the check matching nothing.
 */
export function setupNodeCacheViolations(
  workflows: readonly Workflow[],
  jobs: readonly UncachedJob[] = [],
  dir = WORKFLOWS_DIR,
): string[] {
  const violations: string[] = [];
  for (const [file, name] of jobs) {
    const workflow = workflows.find((candidate) => fileName(candidate) === file);
    const job = workflow && jobBlocks(workflow.source).find((candidate) => candidate.name === name);
    if (workflow === undefined || job === undefined) {
      violations.push(`${posix.join(dir, file)} has no job "${name}", so its uncached-job row is stale`);
      continue;
    }
    const setupNode = stepBlocks(job).filter((step) => step.lines.some((line) => SETUP_NODE.test(line)));
    if (setupNode.length === 0) {
      violations.push(`${where(workflow, job.line)} job "${name}" runs no setup-node step, so its uncached-job row is stale`);
    }
    for (const step of setupNode) {
      const inputs = stepInputs(step.lines);
      if (inputValue(inputs, "package-manager-cache")?.toLowerCase() !== "false") {
        violations.push(`${where(workflow, step.line)} job "${name}" runs setup-node without ${NO_CACHE}`);
      }
      if (inputValue(inputs, "cache")) {
        violations.push(`${where(workflow, step.line)} job "${name}" runs setup-node with a cache: input`);
      }
    }
  }
  return violations;
}

/** `dir` with no trailing slash, as `git ls-files` prints its paths. */
const normalDir = (dir: string) => posix.normalize(dir).replace(/\/$/, "");

/** The tracked workflow files directly in `dir` under `root`, sorted by path. */
export function readWorkflows(root: string, dir = WORKFLOWS_DIR): Workflow[] {
  const base = normalDir(dir);
  return trackedFiles(root, [base])
    .filter((path) => posix.dirname(path) === base && /\.ya?ml$/.test(path))
    .sort()
    .map((path) => ({ path, source: readTracked(root, path) }));
}

export interface WorkflowContractOptions extends Pick<SweepOptions, "root" | "mustRead"> {
  /** The directory holding the workflows, relative to `root`. */
  dir?: string;
  /** The job-level write grants the repo allows. None by default. */
  writeAllowlist?: readonly WriteGrant[];
  /** The secret reads the repo allows. None by default. */
  secretAllowlist?: readonly SecretGrant[];
  /** The workflow files that read no secret at all, by file name. `ci.yml` by default. */
  noSecrets?: readonly string[];
  /** The jobs whose setup-node steps must turn the automatic npm cache off. None by default. */
  uncachedJobs?: readonly UncachedJob[];
}

/**
 * Runs every guarantee of the workflow contract on a repo and returns the
 * violations. A repo with no workflow at all fails, since every guarantee would
 * hold over nothing.
 */
export function checkWorkflowContract({
  root,
  dir = WORKFLOWS_DIR,
  writeAllowlist,
  secretAllowlist,
  noSecrets,
  uncachedJobs,
  mustRead,
}: WorkflowContractOptions): string[] {
  const workflows = readWorkflows(root, dir);
  if (workflows.length === 0) return [`there is no workflow in ${dir}`];
  const base = normalDir(dir);
  return [
    ...unread(
      workflows.map(({ path }) => path),
      mustRead,
    ),
    ...pinViolations(workflows),
    ...jobKeyViolations(workflows),
    ...triggerViolations(workflows),
    ...pullRequestViolations(workflows),
    ...defaultPermissionViolations(workflows),
    ...writeScopeViolations(workflows, writeAllowlist, base),
    ...secretViolations(workflows, secretAllowlist, noSecrets, base),
    ...setupNodeCacheViolations(workflows, uncachedJobs, base),
  ];
}
