# Changelog

Until 1.0, any release can change a check's rules or its API. I list here each
change that can fail a repo that passed before, each new check or option a repo
can start using, and each fix that stops a false finding.

## 0.8.0 — 2026-12-09

- I moved the kit's repository to `dustinhansen/mcp-kit`. The release call
  check now looks for
  `dustinhansen/mcp-kit/.github/workflows/server-release.yml`, so a server
  that installs this version has to move its `release.yml`'s `uses:` line to
  the new path too. Until it does, the check fails with "has no job that
  calls".
- I unpublished every version from 0.1.0 through 0.7.0 from npm by mistake,
  and npm won't take any of them again. A repo pinned to one of them fails
  `npm ci` until it moves to this release.

## 0.7.0 — 2026-12-09

- I exported 2 more workflow readers, `stepBlocks` and `usesLines`, with their
  `Step` and `UsesLine` types. `usesLines` is the reader the pin check sweeps
  with, so a server test that pins the `uses:` lines it expects checks the
  same lines the kit's check reads.

## 0.6.0 — 2026-12-08

- I exported the workflow contract's YAML readers, `childBlock`, `jobBlocks`,
  `blockEntries` and `withoutComment`, with their `Block` and `Job` types. A
  server that pins its own workflow's shape can read it the way the kit does,
  rather than keeping a copy that misses the kit's fixes.
- I fixed the workflow contract and the release call check so they read a
  workflow with CRLF line endings like an LF one. Before, a repo checked out
  with `core.autocrlf` on had every workflow read as declaring no jobs, and
  any `on:` or `permissions:` written as a block read as missing. So the
  contract reported false findings and missed real ones, and the release call
  check found no job calling `server-release.yml`.

## 0.5.0 — 2026-12-08

- I added `MCP_PUBLISHER`, the URL and SHA-256 of the `mcp-publisher` download
  `server-release.yml` publishes with, and `checkPublisherPin`, which fails
  when a server's `ci.yml` `server-json` job validates `server.json` with a
  different download.
- I fixed the setup-node cache check so it reads a `with:` flow map whose
  closing `}` sits on a line of its own. It used to stop before the brace, so
  it read no inputs and reported a missing `package-manager-cache: false`.
- I changed `server-release.yml`'s `registry` job so it fails at once when the
  MCP registry already holds the version, with 1 error line naming it. It used
  to retry that refusal for about 8 minutes before failing. I kept it a
  failure rather than a pass, so a re-run that published nothing never reads
  green. Every other publish failure still retries while npm catches up.
- I rewrote the 13 patterns CodeQL flagged as slow on a long line, such as
  `\s+#.*$` over a run of spaces with no `#` after it, so the checks no longer
  backtrack on them. That changed a few readings:
  - The pin check reads a `uses:` line that ends in an empty `#` and fails it
    for having no version comment. It used to skip the line. A version in a
    comment on the next line no longer counts as the pin's version.
  - The secret check reports a secret read in `if: ${{ }}` once, not twice.
  - The `.env.example` check reads a Dockerfile `ENV` pair only where the name
    follows whitespace or starts the line, so `fooBAR=1` no longer sets `BAR`.
  - These checks read a file with CRLF line endings like an LF one. Before, the
    `.env.example` check skipped its `ENV` lines, the doc voice check its
    `.env.example` comments, the issue form check its block-list labels and
    the secret check a bare `if:`.
- I fixed the issue form check so it treats a comment right after `labels:`
  (as in `labels: # set below`) as a comment. It used to take the comment for
  the form's only label, so it reported that label as missing and never read
  the block list under the key.
- I fixed the comment reading so a `#` inside a quoted value no longer starts a
  comment. The issue form check used to read the label `"a #b"` as `a`, report
  it as never created, and never check `a #b`. The loopback port check's
  compose `ports:` lists and the workflow contract's reading of `permissions:`
  had the same bug, and they now read a quoted value whole too.
- I fixed the workflow contract's other comment readers the same way. A `#`
  inside a quoted value used to cut the `on:` and `pull_request:` lines, the
  `cancel-in-progress:` value and a setup-node step's `with:` inputs. So the
  check reported `pull_request: { types: ["a #b"], branches: [main] }` as
  having no `branches:` filter, and a flow-form `with:` holding `"22 #lts"` as
  missing `package-manager-cache: false`. The fork-trigger check missed a
  `workflow_run` or `pull_request_target` that came after a quoted `#` on the
  same line, and now fails the workflow for it. A `#` with no space before
  it, as in `a#b`, no longer starts a comment in the `on:`, `pull_request:`
  and `cancel-in-progress:` readings, the fork-trigger check or the release
  call check's `needs:`, so `needs: ci#x` now fails for not naming `ci`.

## 0.4.0 — 2026-12-08

- `.github/workflows/server-release.yml`, the release jobs a server calls from
  its own `release.yml` with `workflow_call`: the tag check, npm, the
  multi-arch image and the MCP registry entry. It takes the `image` and
  `package-settings-url` inputs. The README's "Release workflow" section says
  how to call it and which scopes the calling job grants. A server that keeps
  its own release jobs sees no change.
- `checkReleaseCall`, for a server whose `release.yml` calls
  `server-release.yml`. It checks that the call is pinned to a commit with a
  `# vX.Y.Z` comment matching the `@dustinhansen/mcp-kit` version in
  package.json, that the calling job declares `needs: ci`, and that it grants
  exactly `SERVER_RELEASE_SCOPES`.

## 0.3.0 — 2026-12-08

- The workflow contract takes `uncachedJobs`, `[file, job]` rows naming the
  jobs whose `actions/setup-node` steps must set
  `package-manager-cache: false` and pass no `cache:` input.
  `setupNodeCacheViolations` runs the same check on its own. A repo that
  passes no rows sees no change.

## 0.2.0 — 2026-12-08

- The emitted-artifact check takes `tarball`, a tarball already packed, and
  `node`, the Node binary the installed package runs under. `InstalledPackage`
  gains `node`. A repo that passes neither sees no change.

## 0.1.0 — 2026-12-08

The first version, with these checks:

- The prose sweeps: doc voice, em dashes, semicolons, history narration and
  TypeScript only.
- The packaging checks: `.env` blocks, `.env.example`, loopback ports,
  issue-form labels, the release tag and the emitted package.
- The workflow contract: pinned actions, job timeouts, no
  `pull_request_target` or `workflow_run` trigger, a read-only default token,
  and allowlisted write scopes and secrets.
