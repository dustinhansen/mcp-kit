# Contributing

## How this project is maintained

mcp-kit is a one-person project. I built it for my own MCP servers and
published it because the checks may be useful in other repos. I maintain it on
a best-effort basis: I triage issues and pull requests by hand when I have time,
and I make no promise about how quickly that happens.

The checks follow what my servers need first. A rule that would fail on them,
or an option they would never pass, is a hard sell even when it is a good idea
for your repo. If you need a check to work differently and can't wait on me,
fork it. The license allows it.

## Reporting a bug

Open an issue using the bug report form. It asks for the kit version, your
Node and npm versions, the check and the options you passed, and the finding
you got, because nearly every bug turns on one of those. A check that flags a
line it shouldn't, or misses one it should, is a bug. The smallest file that
shows it is the most useful thing you can include.

**Security issues don't go here.** See [SECURITY.md](SECURITY.md) for the
private reporting path.

## Pull requests

Open an issue first, using the bug report or feature request form, before you
write a fix or a new check. That way we agree on the problem and the shape of
the change before you spend the time. I review pull requests on the same
best-effort basis as issues.

AI-assisted pull requests are welcome, as long as you've read and tested what
you're submitting. My own changes are built with AI help too, and I hold them
to the same bar.

Before you start, know these 3 rules:

- **No runtime dependencies.** `dependencies` stays empty, because every repo
  that installs the kit runs it in CI and should be able to read all of it.
- **A check returns findings and never calls `node:test`.** It returns 1
  string per violation, naming the file and line. The README's Design notes
  say why.
- **The kit passes its own checks.** `test/self.test.ts` runs every check
  that applies to this repo, so a change that makes a check misfire fails here
  first.

## Working on the code

Requires Node 22.18 or later, the first 22.x that runs `.ts` files without a
flag, plus `git` and `npm` on `PATH`. The published package runs on any Node 22.

```sh
npm install
npm test            # build, then run the offline test suite
npm run typecheck   # tsc over the sources, then over the tests
```

Each check is one file in `src/` with a test file of the same name in `test/`.
Tests use `node:test` and `node:assert/strict` with no test framework, and they
import the compiled `dist/`, because that is what a repo installs. A test of a
check runs it on a small git tree that breaks its rule and on one that doesn't.
`test/tree.ts` builds those trees. Follow whatever the nearest existing test
file does.

There is no linter or formatter, so match the style of the file you're editing.
Comments explain the code as it is, never its history, and the narration check
fails on the common markers. The reasoning behind the bigger decisions is in
the README's [Design notes](README.md#design-notes).
