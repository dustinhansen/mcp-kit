# AGENTS.md

mcp-kit is a dev-only package of build checks for MCP server repos, written in
TypeScript and compiled to `dist/`. It also holds
`.github/workflows/server-release.yml`, the release workflow those servers call
from their own `release.yml`. Both live here so a fix lands once instead of in
every repo that runs it. Each check reads the tracked files of the repo using
it, which passes its own paths, skip list and extra word lists. The workflow
runs the release jobs (the tag check, npm, the image and the MCP registry
entry), and servers call it by commit, so it is not in the npm package.

## Commands

```sh
npm test            # build, then run the offline test suite
npm run typecheck   # tsc over the sources, then over the tests
```

Both need no network. The tests build throwaway git trees in the system's temp
directory, so `git` has to be on `PATH`. The emitted-artifact tests also pack
small packages and install them with `npm install --offline`, so `npm` has to
be there too. `npm test` runs the `.ts` test files directly, which needs Node
22.18 or later. The built package runs on any Node 22.

## Rules

- **No runtime dependencies.** `dependencies` stays empty, because every repo
  that installs the kit runs it in CI and should be able to read all of it.
- **A check returns findings and never calls `node:test`.** It returns 1 string
  per violation, naming the file and line, so the repo using it decides how to
  report.
- **Tests use `node:test` and import the compiled `dist/`,** because `dist/` is
  what a repo installs. A test of a check runs it on a small tree that breaks
  its rule and on one that doesn't. No test framework and no mocking library.
- **The kit passes its own checks.** `test/self.test.ts` runs every check that
  applies to this repo, so a check that misfires shows up here before it
  reaches another repo. It leaves out 3 checks, because the kit has nothing for
  them to read. It has no `.env.example` or environment table to compare, and
  its own `release.yml` publishes to npm alone and never calls
  `server-release.yml`. It also has no `server.json` for a `server-json` job to
  validate, so `test/server-release.test.ts` holds `MCP_PUBLISHER` to
  `server-release.yml` instead.
- **Comments explain the code, never its history.** No ticket numbers, past
  versions, migrations or dated "verified" notes, because history goes stale in
  a comment and `git log` already holds it. The narration check fails on the
  common markers.
- **Docs are plain and first person.** A decision says who made it ("I
  rejected X because Y"). The words and phrasings that stay out are listed in
  `src/doc-voice.ts`, which fails on them. A date goes only in a CHANGELOG
  heading (an MCP protocol revision is a name, not a date).
- **A change to `server-release.yml` is tested in 2 places.** In this repo,
  `test/server-release.test.ts` pins its release shape (check names, guards,
  labels, staging, the registry job, and the verify and publish steps'
  scripts) and `test/self.test.ts` runs the workflow contract on it, with an
  allowlist row for each write scope and secret it uses. A change to the shape
  updates that test in the same commit. The workflow only runs when a server
  calls it. So a change is proven on the first release of a server that pins a
  kit version carrying it. The npm, attestation and registry jobs need a public
  one.
