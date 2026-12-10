# mcp-kit

Build checks for MCP server repos, as a dev-only npm package, and the release
workflow those servers call. Each check reads the files a repo tracks in git
and returns what breaks its rule, 1 string per violation naming the file and
line. The repo runs the checks from its own tests and decides how to report
them. The [release workflow](#release-workflow) runs a server's release jobs
(the tag check, npm, the container image and the MCP registry entry) from its
own `release.yml`.

The checks come in 3 groups:

- **Prose sweeps** keep docs, comments and strings in one plain voice:
  doc voice, em dashes, semicolons, history narration and TypeScript only.
- **Packaging checks** hold what a repo ships to what its docs and metadata
  say: `.env` blocks, `.env.example`, loopback ports, issue-form labels, the
  release tag and the emitted package.
- **The workflow contract** holds GitHub workflows to pinned actions, job
  timeouts, no `pull_request_target` or `workflow_run` trigger (which runs
  fork-initiated work with the repo's access), a read-only default token, and
  write scopes and secrets only where the repo allows them.

I built the kit for my own MCP servers, so it follows what they need first.
You're welcome to use it, but until 1.0 any release can change a check's rules
or its API. The [CHANGELOG](CHANGELOG.md) says what changed in each one.

The kit has no runtime dependencies, so you can read all of it before it runs
in your CI. It needs Node 22 or later and `git` on `PATH`, and the
emitted-artifact check needs `npm` too.

## Example

Add the kit as a dev dependency:

```sh
npm install --save-dev @dustinhansen/mcp-kit
```

Then add a test that runs a check on your repo, such as `test/docs.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { sweepDocVoice } from "@dustinhansen/mcp-kit";

const root = fileURLToPath(new URL("..", import.meta.url));

test("the docs pass the doc-voice check", () => {
  assert.deepEqual(sweepDocVoice({ root, mustRead: ["README.md"] }), []);
});
```

Run it with `node --test test/docs.test.ts`. Node 22.18 or later runs a `.ts`
test file directly, and the `import` lines need `"type": "module"` in your
package.json. A check reads only the files git tracks, so a new file needs a
`git add` before a check sees it.

When a doc breaks the rule, the test fails and its diff lists every violation.
A README whose third line reads `We leverage the cache.` fails like this:

```text
+ actual - expected

+ [
+   'README.md:3 leverage ("leverag"): We leverage the cache.'
+ ]
- []
```

`mustRead` names files the check has to read. If a path stops matching, such as
after a rename, each file it no longer reads comes back as a violation, so the
test can't pass on an empty tree.

## Reference

Every check returns `string[]`, empty when the repo passes, except
`checkEmittedArtifact`, which returns a promise of one. Most checks also export
the pieces they're built from, listed with each check, for a repo that wants to
run a rule on text or files it has already read.

### Common options

The checks that read files take `SweepOptions`:

- `root`: the repo's root directory, where `git ls-files` runs.
- `paths`: git pathspecs for the files to read. Each check has its own
  default, listed below.
- `skip`: repo-relative paths to leave out, such as a file that lists the
  patterns the check looks for.
- `mustRead`: repo-relative paths the check has to read, as in the example.

### Doc voice

`sweepDocVoice(options: DocVoiceOptions)` reads every tracked Markdown file and
issue form (`DOC_PATHS`) for the phrasings in `TELLS` that mark generated
prose. It also fails on a semicolon anywhere, and on an em dash or a date
anywhere but a CHANGELOG heading. Fenced and inline code are skipped, and a
fence that never closes is a violation. A phrase the hard wrap splits across 2
lines is still caught, on the line it starts.

`DocVoiceOptions` adds to `SweepOptions`:

- `packageJson`: a package.json whose `description` takes the same rules. A
  package.json with no `description` is a violation.
- `serverJson`: an MCP registry server.json whose `description` strings take
  the same rules.
- `envExample`: an env template whose comments take the same rules.
- `protocolRevisions`: dates that name an MCP protocol revision, which pass the
  date rule. Defaults to `MCP_PROTOCOL_REVISIONS`.
- `extraTells`: `Rule`s the repo adds to `TELLS`.

The rest of its exports:

- `voiceHits(path, source, rules?)`: one file's violations.
- `packageDescriptionHits(path, source, rules?)`,
  `serverJsonHits(path, source, rules?)` and
  `envExampleHits(path, source, rules?)`: the violations in one listing.
- `descriptions(value)`: every `description` string in a parsed JSON value,
  with its JSON path.
- `envComments(source)`: an env file's prose comments, with each `#` stripped
  and each commented-out assignment blanked.
- `VoiceRules`: the type holding `protocolRevisions` and `extraTells`.

### Em dashes and semicolons

These read a repo's runtime sources, where tool descriptions and error
messages reach a client's model and its user. `paths` is required, since
every repo lays its sources out its own way.

- `sweepEmDashes(options: EmDashOptions)` returns every line with an em dash,
  comments included.
- `sweepSemicolons(options: SemicolonOptions)` returns every line with a
  semicolon in a string, a template or a comment. A semicolon in code passes.
  A file whose quote or comment never closes comes back as a violation naming
  where the scan lost its place.
- `emDashHits(path, source)` and `semicolonHits(path, source)`: one file's
  violations. `semicolonHits` throws where the scan loses its place.
- `semicolonsInProse(path, source)`: the lines `semicolonHits` reports, as
  `LineHit`s.
- `EmDashOptions` and `SemicolonOptions`: `SweepOptions` with `paths`
  required.

### Narration

`sweepNarration(options: NarrationOptions)` reads every line of the source,
test and workflow files and the Dockerfile (`NARRATION_PATHS`) for the terms in
`TERMS` that mark the code's history: a tracker's ticket id, a word like
"migration", a version name for the code, or my first name. A file that lists
the terms as samples goes in `skip`.

- `NarrationOptions`: `SweepOptions` plus `extraTerms`, `Rule`s the repo adds
  to `TERMS`.
- `narrationHits(path, source, extraTerms?)`: one file's violations, 1 per
  term a line holds.

### TypeScript only

`checkTypeScriptOnly(options: SweepOptions)` returns a violation for each
tracked `.js`, `.mjs` or `.cjs` file. It reads the whole tree unless you pass
`paths`. `javaScriptPaths(paths)` returns the paths among `paths` with one of
those extensions.

### Workflow contract

`checkWorkflowContract(options: WorkflowContractOptions)` reads the tracked
workflow files directly in `.github/workflows` (`WORKFLOWS_DIR`) and runs each
guarantee below on them. A repo with no workflow fails.

- `pinViolations(workflows)`: every `uses:` is pinned to a full commit SHA with
  a comment naming the version, such as `# v7.0.1`. A workflow in the same
  repo (`./.github/workflows/...`) has no SHA to pin.
- `jobKeyViolations(workflows)`: every job declares `timeout-minutes` and
  `runs-on`, except a job that calls a reusable workflow. A workflow with no
  jobs fails.
- `triggerViolations(workflows)`: no workflow triggers on
  `pull_request_target` or `workflow_run`.
- `pullRequestViolations(workflows)`: a `pull_request` trigger has a
  `branches:` filter, and the workflow cancels a superseded run.
- `defaultPermissionViolations(workflows)`: every workflow declares a
  workflow-level `permissions:` block, and it grants no write.
- `writeScopeViolations(workflows, allowlist?, dir?)`: a job grants a write
  scope only where the allowlist names it.
- `secretViolations(workflows, allowlist?, noSecrets?, dir?)`: a job reads a
  secret only where the allowlist names it, and the workflows in `noSecrets`
  read none. The job token counts as a secret.
- `setupNodeCacheViolations(workflows, jobs?, dir?)`: every
  `actions/setup-node` step in the jobs listed in `jobs` sets
  `package-manager-cache: false` under `with:` and has no `cache:` input.
  setup-node turns an npm cache on by itself when `package.json` names a
  `packageManager`, so a job that should install from the lockfile alone can
  gain a cache without any change to the workflow. A named job that isn't
  there, or that runs no setup-node step, fails as stale, like an allowlist
  row.

An allowlist row whose grant or read is gone fails as stale, so a row can't
outlive what it allows.

`WorkflowContractOptions` takes `root` and `mustRead` from `SweepOptions`, plus:

- `dir`: the workflow directory. Defaults to `WORKFLOWS_DIR`.
- `writeAllowlist`: `WriteGrant` rows, `[file, job, scope]`, such as
  `["release.yml", "publish", "id-token"]`. None by default.
- `secretAllowlist`: `SecretGrant` rows, `[file, job, secret]`. None by
  default.
- `noSecrets`: workflow file names that read no secret. Defaults to
  `["ci.yml"]`, and each one has to exist.
- `uncachedJobs`: `UncachedJob` rows, `[file, job]`, such as
  `["release.yml", "npm"]`, for the jobs whose setup-node steps must turn the
  automatic cache off. None by default.

`readWorkflows(root, dir?)` returns the workflows as `Workflow` objects
(`path` and `source`), for calling a single guarantee.

The contract reads YAML with small readers of its own. I chose them over a YAML
parser because the kit takes no runtime dependencies. The kit exports 6 of them,
so a test that pins its own `ci.yml` shape (a check name, or a step that must
not be skipped) reads the file the way the kit does instead of keeping a copy
that drifts:

- `childBlock(source, key, indent)`: the `Block` under a `key:` declared at
  `indent` spaces, with `inline` (the rest of the key's line), `body` and
  `line` (the key's line, 1-based). Null when the key is missing.
- `jobBlocks(source)`: each `Job` under `jobs:`, with `name`, `body` and
  `line` (the header's line). An empty list when there is no `jobs:` key or it
  names no job.
- `blockEntries(block)`: a block's entries as trimmed lines, the inline value
  included, with comment lines dropped. A comment after an entry stays on it,
  for `withoutComment` to drop. Null for a missing block and an empty list for
  an empty one.
- `withoutComment(text)`: a one-line value without its trailing comment. A `#`
  inside a quoted value stays. Text that is all comment returns an empty
  string.
- `stepBlocks(job)`: each `Step` of a `Job`, with `lines` (the step's lines,
  its leading `- ` turned into indent so every key sits at the same indent)
  and `line` (its first line). A comment line inside a step stays in `lines`
  as written. It reads a workflow indented 2 spaces a level, with `steps:` at
  4 spaces and each step's `- ` at 6, as `jobBlocks` does. An empty list when
  the job has no steps, or when they sit at another indent.
- `usesLines(source)`: each `UsesLine` in a workflow (a step's action, or a
  job's call into a reusable workflow), with `value` (the reference as
  written, quotes kept), `comment` (the text after `#`, or undefined when
  there is none or it is empty) and `line`. A line with text after the
  reference that isn't a comment is left out. It reads line by line, so a line
  starting `uses:` inside a `run: |` script counts too. This is the reader the
  pin check sweeps with, so a test that counts the `uses:` lines it expects
  counts what the check sees.

`childBlock`, `jobBlocks`, `blockEntries`, `stepBlocks` and `usesLines` read a
CRLF file like an LF one.

#### Release call

`checkReleaseCall(options: ReleaseCallOptions)` is for a server that calls the
kit's [release workflow](#release-workflow). It reads
`.github/workflows/release.yml` (`RELEASE_WORKFLOW`) and fails unless a job
there calls `SERVER_RELEASE`, the kit's `server-release.yml`. Each job that
calls it has to:

- Pin the call to a full commit SHA with a `# vX.Y.Z` comment, where the
  version is the exact `@dustinhansen/mcp-kit` version in your
  `package.json`. The called verify job runs your installed copy of
  `checkReleaseTag`, so a pin that drifts from the install releases with checks
  you never tested against.
- Declare `needs: ci`, so nothing publishes before your own CI passes.
- Grant exactly `SERVER_RELEASE_SCOPES`, the scopes the workflow's jobs ask for
  between them. GitHub refuses the whole run when a called job asks for more
  than the caller grants, and a scope granted beyond them reaches no job.

`ReleaseCallOptions` takes `root`, and `workflow` for a calling workflow other
than `RELEASE_WORKFLOW`. `ScopeLevel` is a scope's level in
`SERVER_RELEASE_SCOPES`: `none`, `read` or `write`.

#### Publisher pin

`checkPublisherPin(options: PublisherPinOptions)` is for a server whose CI
runs `mcp-publisher validate` on `server.json`. The kit's
[release workflow](#release-workflow) publishes with the `mcp-publisher`
download named in `MCP_PUBLISHER`, an object holding its `url` and `sha256`.
Your validate job has to download the same one, or it can pass a `server.json`
on every pull request that the release then publishes with a different
`mcp-publisher`.

The check reads the `server-json` job (`SERVER_JSON_JOB`) in
`.github/workflows/ci.yml` (`CI_WORKFLOW`) and fails when:

- The workflow or the job isn't there.
- No step in the job sets an `env:` `URL` naming an `mcp-publisher` download.
- A step sets `URL` to an `mcp-publisher` download other than
  `MCP_PUBLISHER.url`.
- That step sets no `SHA256`, or sets it to anything but
  `MCP_PUBLISHER.sha256`.

It reads the download the way the release workflow writes it, with the URL and
checksum in the step's own `env:`:

```yaml
      - name: Install mcp-publisher v1.8.1
        env:
          URL: https://github.com/modelcontextprotocol/registry/releases/download/v1.8.1/mcp-publisher_linux_amd64.tar.gz
          SHA256: a06c9096dcb9727c13555b6be26c7effa707b01f06a4c561ba7a3635443cf2cc
        run: |
          curl -fsSL --retry 3 -o "$RUNNER_TEMP/mcp-publisher.tar.gz" "$URL"
          echo "$SHA256  $RUNNER_TEMP/mcp-publisher.tar.gz" | sha256sum --check
```

A URL set in the job's `env:` or written into the script doesn't count, so the
check fails on it.

When you move your kit pin to a release that moves `MCP_PUBLISHER`, this check
fails until you move your validate download with it.

`PublisherPinOptions` takes `root`, and `workflow` for a workflow other than
`CI_WORKFLOW`. `publisherPinViolations(path, source, job?)` runs the same check
on a workflow's text, naming it `path` in each finding. `job` defaults to
`SERVER_JSON_JOB`.

### .env blocks

`sweepEnvBlocks(options: SweepOptions)` reads Markdown (`ENV_BLOCK_PATHS`) for
fenced blocks made only of `NAME=value` lines and comments, which are `.env`
files the docs tell you to write. Docker reads those lines as written, so an
assignment with `$(` or with a comment after its value is a violation.

- `envBlockLines(path, source)`: the lines of each such block, as `LineHit`s.
- `envBlockHits(path, source)`: one file's violations.

### Loopback ports

`sweepLoopbackPorts(options: SweepOptions)` reads Markdown and YAML
(`LOOPBACK_PORT_PATHS`) for ports published by a `docker run` command or a
compose `ports:` list. A port published on anything but `127.0.0.1` or
`[::1]` is a violation, and so is `-P` or `--publish-all`.

- `publishedPorts(source)`: each published port, as `[line, value]`.
- `loopbackPortHits(path, source)`: one file's violations.

### .env.example

`checkEnvExample(options: EnvExampleOptions)` compares the README's
environment table, `.env.example` and the Dockerfile's `ENV` lines. Every
variable in the table is in the example, set if the table marks it required
and commented out if not. The example lists no variable twice and none the
table lacks. A commented-out value matches the Dockerfile's `ENV` value where
it sets one. A README with no table fails.

`EnvExampleOptions` takes:

- `root`: the repo's root directory.
- `readme`, `example` and `dockerfile`: paths that default to `README.md`,
  `.env.example` and `Dockerfile`. With no Dockerfile at the default path the
  value comparison is skipped, but one you name has to exist.
- `heading`: the heading over the table, without its `## `. Defaults to
  "Environment variables".
- `isRequired(cell)`: whether a row's second column marks the variable
  required. Defaults to anything but "no".

The rest of its exports:

- `envExampleViolations(files, rules?)`: the violations between files you
  have already read, as `EnvFiles`, with the `EnvTableRules` (`heading` and
  `isRequired`).
- `envTableRows(readme, heading?)`: the table's rows, as `EnvTableRow`s.
- `envEntries(example)`: the example's `NAME=value` lines, set or commented,
  as `EnvEntry`s.
- `imageEnv(dockerfile)`: the variables the Dockerfile's `ENV` lines set,
  read across `\` continuations.

### Issue-form labels

`checkIssueFormLabels(options: IssueFormOptions)` reads the issue forms
(`ISSUE_FORM_PATHS`, leaving out `config.yml`). GitHub drops a form's label
that the repository doesn't have, so every label a form names has to be created
by a `gh label create` line in a labels doc, or be a GitHub default
(`GITHUB_DEFAULT_LABELS`) that the doc doesn't delete. A form that names no
labels fails, and so does a repo with forms and no labels doc.

- `IssueFormOptions`: `SweepOptions` plus `labelsDoc`, which defaults to
  `docs/publishing.md`.
- `formLabels(source)`: a form's labels with their lines, read as a flow list,
  a block list or a comma-separated string.
- `labelsAfter(doc, command)`: the labels a doc's `gh label create` or
  `gh label delete` lines name.
- `missingFormLabels(forms, doc)`: the violations for forms you have already
  read, as `IssueForm`s.

### Release tag

`checkReleaseTag(options: ReleaseTagOptions)` is for a release workflow's
verify job. `ReleaseTagOptions` takes `root`, the release's `tag` and its
`prerelease` flag as GitHub gives it ("true" or "false"), and optionally the
`image` name without its tag (`ReleaseTagRules`). The tag has to be `v` plus
semver, and equal to every version field: package.json, both fields of
package-lock.json, and server.json's version, npm package and image tag. The
prerelease flag has to agree with whether the version has a prerelease part.

Where server.json lists an npm package, that package has to be package.json's
`name`, and server.json's name has to match package.json's `mcpName`. Where it
lists an image, the Dockerfile's `REGISTRY_LABEL` label has to match the name
too. Only package.json is required.

- `readReleaseFiles(root)`: the release's files, parsed, as `ReleaseFiles`.
- `releaseTagViolations(tag, prerelease, files, rules?)`: the violations for
  files you have already read.

### Emitted artifact

`checkEmittedArtifact(options: EmittedArtifactOptions)` packs the repo,
installs the tarball into an empty directory and imports the package by name
there, so a file missing from package.json's `files` fails before a release.
Every path package.json's `main`, `types`, `bin` and `exports` name has to be in
the packed package, except a wildcard pattern. It packs the `dist/` already
built and runs no `prepack` script, so build first.

If your release has already packed its tarball, pass it in and the check runs
on the file you publish. By default the installed package runs under the Node
running the check, so a repo that supports several Node versions can pass
each version's binary in turn.

`EmittedArtifactOptions` takes:

- `root`: the repo's root directory. The package's name comes from its
  package.json.
- `tarball`: a tarball already packed, installed in place of packing `root`. A
  relative path resolves against `root`. The entry points come from the
  package.json packed in it, and a tarball whose package name differs from the
  name in root's package.json is a violation.
- `node`: the Node binary the installed package runs under. Defaults to the
  Node running the check. npm itself still runs on whatever Node starts it.
- `offline`: skips the online install that warms npm's cache. A package with
  no dependencies installs with no network at all.
- `run(installed)`: replaces the import by name. It gets an `InstalledPackage`
  (`installDir`, `packageDir`, `name` and `node`), and a run that throws is a
  violation. Start the package with `installed.node` so it runs under the
  binary passed in.
- `npm`: the npm command. Defaults to `npm`.

### Shared plumbing

The checks are built on these, and a repo can use them for a check of its own:

- `trackedFiles(root, paths, skip?)`: the tracked files under `paths`, minus
  `skip`.
- `unread(files, mustRead?)`: a violation for each path in `mustRead` that is
  not among `files`.
- `readTracked(root, path)`: a file's text.
- `matchingLines(path, source, matches)` and `sweepTree(root, files, matches)`:
  the lines a test function flags, as `LineHit`s (`path`, `line` and `text`).
- `hitText(hits)`: each `LineHit` as `path:line text`.
- `fencedBlocks(lines)`: the fenced code blocks in Markdown lines, as
  `FencedBlock`s, and the line of a fence that never closes.
- `Rule`: a `[label, pattern]` pair, the shape of `TELLS` and `TERMS`.

## Release workflow

`.github/workflows/server-release.yml` holds the release jobs an MCP server
runs on a published GitHub release, once its own CI passes. Your server's
`release.yml` keeps its `release` trigger, its concurrency group and its `ci`
job, and calls the workflow for the rest:

```yaml
jobs:
  ci:
    uses: ./.github/workflows/ci.yml

  release:
    needs: ci
    uses: dustinhansen/mcp-kit/.github/workflows/server-release.yml@<commit of the kit's vX.Y.Z tag> # vX.Y.Z
    permissions:
      contents: read
      id-token: write
      packages: write
      attestations: write
    with:
      image: ghcr.io/owner/server
      package-settings-url: https://github.com/users/owner/packages/container/server/settings
```

Pin it to the commit of a kit release tag, with the tag in a comment, the way
the workflow contract wants every action pinned. Pin the same version your
`package.json` installs, because the verify job runs that installed copy of
`checkReleaseTag`. `checkReleaseCall` catches a pin that drifts from your
install, along with a missing `needs: ci` or a scope mismatch (see
[Release call](#release-call)).

The inputs:

| Input | What it is |
| --- | --- |
| `image` | The image name without its tag, such as `ghcr.io/owner/server`. server.json's oci entry has to use it. |
| `package-settings-url` | The image's GHCR package settings page. The registry job names it when GHCR refuses an anonymous pull. |

The jobs, and the scopes each one asks for:

| Job | What it does | Scopes |
| --- | --- | --- |
| `verify` | Runs `checkReleaseTag` on the tag, the prerelease flag and `image` | `contents: read` |
| `npm` | Stages the npm version, under `next` for a prerelease | `contents: read`, `id-token: write` |
| `image-build` | Builds and pushes 1 image per platform, amd64 and arm64, by digest | `contents: read`, `packages: write` |
| `image` | Tags the multi-arch image, moves `:latest` except on a prerelease, and attests it | `contents: read`, `packages: write`, `attestations: write`, `id-token: write` |
| `registry` | Publishes server.json to the MCP registry, except on a prerelease | `contents: read`, `id-token: write` |

A called job can't get more than the calling job grants, so your `release`
job grants the scopes of all 5, as in the example, and each job in the
workflow lowers its token to its own row. The image jobs read the job token to
log in to GHCR, and no job reads any other secret.

Everything runs in your repo's context. The jobs check out your tagged commit
and read your release, and while your repo is private, the `npm` job, the
attestation and the `registry` job are skipped, so a private release publishes
the image alone. Your repo also needs:

- `@dustinhansen/mcp-kit` as a dev dependency, for the verify job.
- A `Dockerfile` and a `server.json` at its root.
- An npm trusted publisher naming your `release.yml`. Under `workflow_call`,
  npm checks the caller's workflow file, not this one.
- A `registry` environment with a required reviewer. The reviewer lets the
  registry job run once the staged npm version is live on npm.

The attestation is signed by this workflow, so verifying it names the kit as
the signer repository:

```sh
gh attestation verify oci://ghcr.io/owner/server:v1.2.0 --owner owner --signer-repo dustinhansen/mcp-kit
```

## Development

```sh
npm install
npm test            # build, then run the offline test suite
npm run typecheck   # tsc over the sources, then over the tests
```

`npm test` runs the `.ts` test files directly, which needs Node 22.18 or later.
The tests build throwaway git trees in the system's temp directory and pack
small packages with `npm`, but need no network. The suite also runs every
check that applies to this repo, so a check that misfires shows up here first.

mcp-kit is developed with AI coding assistants (mostly Claude Code). I merge
every change through a pull request, and the CI workflow's `build` job runs the
type checks and the offline test suite on each one. See
[CONTRIBUTING](CONTRIBUTING.md) for how to work on it.

## Design notes

### Build checks only

The kit holds build checks and no runtime code. We made this decision because
the checks are where copies across servers drift. A check gains a rule each
time a repo finds a new problem, so a fix made in one copy has to be made again
in every other. The runtime code servers share changes much less often. A dev
dependency also changes nothing a server ships, so a server's runtime
dependencies stay its own.

But we're open to sharing runtime code as a second entry point beside the
checks, once the copies start to drift. If you'd use it, please open a
[feature request issue](https://github.com/dustinhansen/mcp-kit/issues/new?template=feature_request.yml)
and tell us what for.

### Findings

A check returns its findings and never calls `node:test`. We made this decision
because the repo running it should decide how to report. You'll see in the
example that one `assert.deepEqual(check(), [])` shows every violation at once,
and a repo on another runner or a plain script can use the same array.
The kit's own tests compare the exact findings, so a change to a check's
wording shows up in review.

`mustRead` follows from returning findings. A check that reads nothing returns
an empty array, which looks the same as a clean repo. Naming the files a check
has to read turns a pathspec that stopped matching into a failure.

### Workflow files

The kit checks the guarantees any workflow should keep, and it also holds the
release jobs each server calls (see [Release workflow](#release-workflow)).

We made this decision because every release fix since the servers moved their
checks into the kit had to be made in both copies of `release.yml`, and one of
those fixes came out different between the 2. I rejected keeping a copy per
server, because a third server on the same release shape would make it 3
copies of every fix.

You pin the workflow to the commit of a kit release tag, as you pin an action.
A change reaches your release only when you move the pin. That release is
where the change gets proven, because the attestation, the anonymous pull and
the registry login only run from a server.

### Where it lives

I keep the kit at `dustinhansen/mcp-kit`, beside the MCP servers we publish,
because a public repo is easier to find under its author's name. The release
call check looks for the workflow at that path and no other. If your
`release.yml` calls a copy of `server-release.yml` somewhere else, such as a
fork, the check reports "has no job that calls" until you point its `uses:`
line at `dustinhansen/mcp-kit`.
