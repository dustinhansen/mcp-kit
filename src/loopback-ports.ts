/**
 * The loopback-ports check. A server's image listens on every interface inside
 * the container, so where an example publishes the port decides who can reach
 * the endpoint. A `-p 8628:8628` copied from a doc exposes the server to the
 * whole network, so every `docker run` and compose example a repo ships
 * publishes on 127.0.0.1 (or `[::1]`, its IPv6 form).
 *
 * It reads `docker run`, `docker container run` and `docker compose run`
 * commands, joined across `\` continuations, for -p in any short-flag form
 * (`-p 8628:8628`, `-p8628:8628`, `-dp 8628:8628`), --publish, and -P or
 * --publish-all, which binds every exposed port on every interface and so is
 * always flagged. It reads compose `ports:` lists in block or flow form. A
 * long-form compose entry (`- target: 8628`) is flagged too, because the short
 * form is the one this check can read.
 */

import { readTracked, trackedFiles, unread, withoutTrailingComment, type SweepOptions } from "./sweep.js";

const LOOPBACK = /^["']?(?:127\.0\.0\.1|\[::1\]):/;

/** The files the check reads unless the repo passes its own `paths`. */
export const LOOPBACK_PORT_PATHS = ["*.md", "*.yml", "*.yaml"];

// The ports one docker run command publishes, from its whitespace-split words.
function runFlagPorts(words: readonly string[]): string[] {
  const ports: string[] = [];
  for (let w = 0; w < words.length; w += 1) {
    const word = words[w]!;
    // A shell comment ends the command.
    if (word.startsWith("#")) break;
    const long = /^--publish(?:=(.*))?$/.exec(word);
    // A cluster of single-letter flags ending in p, with the value attached or
    // in the next word: -p, -p8628:8628, -dp, -itp. The value starts after the
    // cluster's last p.
    const p = (/^-[A-Za-z]*/.exec(word)?.[0] ?? "").lastIndexOf("p");
    if (/^--publish-all(?:=|$)/.test(word) || (/^-[A-Za-z]+$/.test(word) && word.includes("P"))) ports.push(word);
    else if (long) ports.push(long[1] ?? words[++w] ?? "");
    else if (p !== -1) ports.push(word.slice(p + 1).replace(/^=/, "") || (words[++w] ?? ""));
  }
  return ports;
}

const withoutComment = (line: string) => withoutTrailingComment(line).trim();

/**
 * Each port `source` publishes, as its 1-based line and the value as written,
 * from docker run commands and compose `ports:` lists. A continued command is
 * reported at the line it starts on.
 */
export function publishedPorts(source: string): Array<[line: number, value: string]> {
  const lines = source.split("\n");
  const found: Array<[number, string]> = [];

  for (let i = 0; i < lines.length; i += 1) {
    if (!/\bdocker\s+(?:container\s+|compose\s+)?run\b/.test(lines[i]!)) continue;
    let command = lines[i]!;
    let end = i;
    while (/\\\s*$/.test(lines[end]!) && end + 1 < lines.length) {
      end += 1;
      command = `${command.replace(/\\\s*$/, " ")}${lines[end]}`;
    }
    const words = command.slice(command.search(/\bdocker\s/)).split(/\s+/);
    for (const port of runFlagPorts(words)) found.push([i + 1, port]);
    i = end;
  }

  lines.forEach((line, i) => {
    const key = /^(\s*)ports:\s*(.*)$/.exec(line);
    if (!key) return;
    let inline = withoutComment(key[2]!);
    if (inline.startsWith("[")) {
      // A flow list can run over several lines until its closing bracket.
      for (let j = i + 1; !inline.includes("]") && j < lines.length; j += 1) inline += ` ${withoutComment(lines[j]!)}`;
      for (const value of inline.replace(/^\[|\].*$/g, "").split(",")) {
        if (value.trim()) found.push([i + 1, value.trim()]);
      }
      return;
    }
    const indent = key[1]!.length;
    for (let j = i + 1; j < lines.length; j += 1) {
      const next = lines[j]!;
      if (next.trim() === "" || /^\s*#/.test(next)) continue;
      const itemIndent = /^(\s*)/.exec(next)![1]!.length;
      if (itemIndent < indent || (itemIndent === indent && !next.trimStart().startsWith("-"))) break;
      const item = /^\s*-\s*(.*)$/.exec(next);
      if (item) found.push([j + 1, withoutComment(item[1]!)]);
    }
  });

  return found.sort(([a], [b]) => a - b);
}

/** The ports in one file's text published beyond loopback, as violations. */
export function loopbackPortHits(path: string, source: string): string[] {
  return publishedPorts(source)
    .filter(([, value]) => !LOOPBACK.test(value))
    .map(([line, value]) => `${path}:${line} publishes ${value}, not 127.0.0.1:<port>`);
}

/** Runs the loopback-ports check on a repo's tracked docs and YAML and returns its violations. */
export function sweepLoopbackPorts({ root, paths = LOOPBACK_PORT_PATHS, skip, mustRead }: SweepOptions): string[] {
  const files = trackedFiles(root, paths, skip);
  return [...unread(files, mustRead), ...files.flatMap((path) => loopbackPortHits(path, readTracked(root, path)))];
}
