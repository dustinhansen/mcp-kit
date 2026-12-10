import { test } from "node:test";
import assert from "node:assert/strict";
import { semicolonHits, sweepSemicolons } from "#dist/semicolon.js";
import { tree } from "./tree.ts";

const hits = (source: string) => semicolonHits("x.ts", source);

test("the check returns a source's prose semicolons from a tree, and none from a clean one", (t) => {
  const broken = tree(t, {
    "lib/a.ts": 'export const a = "Pick first; then sort.";\n',
    "lib/b.ts": "// Pick first; then sort.\nexport const b = 1;\n",
    "lib/c.ts": "export const c = 1;\n",
  });
  assert.deepEqual(sweepSemicolons({ root: broken, paths: ["lib"] }), [
    'lib/a.ts:1 export const a = "Pick first; then sort.";',
    "lib/b.ts:1 // Pick first; then sort.",
  ]);

  const clean = tree(t, { "lib/a.ts": 'export const a = "Pick first. Then sort.";\nfor (;;) break;\n' });
  assert.deepEqual(sweepSemicolons({ root: clean, paths: ["lib"], mustRead: ["lib/a.ts"] }), []);
});

test("a file the scan loses its place in comes back as a violation", (t) => {
  const root = tree(t, { "lib/a.ts": 'const s = "never closed\nconst t = "a;";\n' });
  assert.deepEqual(sweepSemicolons({ root, paths: ["lib"] }), [
    'lib/a.ts:1 a " literal runs past the line, so the rest of the file went unread',
  ]);
});

test("a semicolon in a string or a comment is caught, and one in code is not", () => {
  for (const line of [
    'describe("Defaults to 3 picks; combine filters.");',
    "describe('Explicit keys only; marking watched records a play.');",
    "const text = `Candidates first; then ${pick}.`;",
    "const text = `${a}; ${b}`;",
    "const text = `first line\nsecond; line`;",
    "const x = y\n/ 2; const s = 'a;';",
    "const v = a++ / 2; const s = 'a;';",
    'const r = a! / b; const s = "a;"; const q = c / d;',
    'const r = o.in / b; const s = "a;"; const q = c / d;',
    'const r = $in / b; const s = "a;"; const q = c / d;',
    "// Pick first; then sort.",
    "/* Pick first; then sort. */",
    "/**\n * Pick first; then sort.\n */",
    "const n = 1; // Pick first; then sort.",
    "const text = `a${ /* pick first; then sort */ x }c`;",
  ]) {
    assert.equal(hits(line).length, 1, line);
  }
  for (const line of [
    'const picks = describe("Defaults to 3 picks. Combine filters.");',
    "for (;;) break;",
    "for (let i = 0; i < 3; i++) total += i;",
    "// Pick first. Then sort.",
    "/**\n * Pick first. Then sort.\n */",
    'const s = "a // b"; const t = 1;',
    "const n = 1; /* one */ const m = 2;",
    'const s = "say \\"hi\\""; const t = 1;',
    "const text = `count: ${items.map((x) => { return x; }).length}`;",
    "const ok = /[\"';]/.test(s); const n = a / b; const m = c / d;",
    "function* g() { yield /re';/; }",
    "const ok = !/[';]/.test(s);",
    "const src = `${/a;/.source}`;",
    'const s = "first \\\r\nsecond";',
  ]) {
    assert.deepEqual(hits(line), [], line);
  }
});

test("a scan that loses its place throws rather than missing what follows", () => {
  assert.throws(() => hits('const s = "never closed\nconst t = "a;";'), /x\.ts:1 a " literal runs past the line/);
  assert.throws(() => hits("const a = 1;\nconst t = `never closed;\n\n"), /x\.ts:2 a ` is never closed/);
  assert.throws(() => hits("const a = 1;\nconst t = `${x\n\n"), /x\.ts:2 a template is never closed/);
  assert.throws(() => hits("`a\n${`b\n${c}`}\n${ d"), /x\.ts:1 a template is never closed/);
});
