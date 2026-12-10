# Publishing checklist

This is how I cut a release, top to bottom. A release is a GitHub release I
publish by hand. `.github/workflows/release.yml` reacts to it: it runs CI
against the tag, checks the tag against `package.json`, and stages the npm
version for me to approve. Nothing publishes from `main` or from a pull
request, and the kit ships no image and no registry entry.

Versions here are written as `<version>` (for example `0.2.0`, or
`0.2.0-rc.1` for a release candidate) and tags as `v<version>`. Once the bump
has merged, read the version from `package.json` on `main` rather than typing
it:

```sh
git switch main && git pull --ff-only
VERSION=$(node -p "require('./package.json').version")
```

The commands below assume `VERSION` is set this way.

## Choosing the version

Before 1.0, a release that changes what a check reports or what a check's
options mean takes a minor bump, because a repo running the kit in CI can go
red on it. A new check or a new option takes a minor bump too, since that's how
you can tell there's something new to use. A fix that only stops a false
finding is a patch. An RC is only for a release whose publishing path is
unproven, because an RC tests how a version reaches people, and CI already
tests the code.

## A release from the private repository

A release cut while the repository is private publishes nothing. The `npm` job
reads `github.event.repository.private` and skips itself, while `ci` and
`verify` run as they do for a public release. Once the repository is public,
the same `release.yml` runs every job with no change.

I skip npm because it can't work from a private repository. `package.json`
sets `publishConfig.provenance`, so npm refuses a publish without provenance,
and npm generates no provenance from a private repository. I made the
condition read the visibility itself rather than a manual input or a
repository variable, because a switch can drift from the real visibility.

## Every release

### 1. Bump the version in a PR, then merge it

- [ ] `npm version <version> --no-git-tag-version` edits `package.json` and
      `package-lock.json` together. Those 2 files hold the only copies of the
      version, and the release-tag check reads both.
- [ ] Turn `## Unreleased` in `CHANGELOG.md` into `## <version> — <date>`.
- [ ] `npm test`.
- [ ] `gitleaks git .` reports no leaks. Push protection checks each push as
      it arrives, and this checks the whole history before a release.
- [ ] Open the PR, let CI go green, and merge it.

### 2. Cut the GitHub release

- [ ] Publish the release `v$VERSION` on `main`'s head. Pass `--prerelease`
      for a release candidate:

      ```sh
      gh release create "v$VERSION" --target main --title "v$VERSION" --notes "See CHANGELOG.md"
      ```

      The prerelease flag has to agree with the version: `release.yml` refuses
      a `-rc` version released as final, and a final version marked as a
      prerelease.

### 3. Watch `release.yml`

- [ ] Give GitHub a few seconds to queue the run, then watch it:

      ```sh
      gh run watch "$(gh run list --workflow release.yml --event release --branch "v$VERSION" --limit 1 --json databaseId --jq '.[0].databaseId')"
      ```

      A release run carries its tag as its branch, so `--branch` picks this
      release's run and never the one before it. If GitHub hasn't queued the
      run yet, the list is empty and `gh run watch` fails with an HTTP 404
      rather than showing an older release, so run it again.

      The run's jobs go in this order: `ci` (the pull request checks, against
      the tag), `verify` (the tag against `package.json`), then `npm`, which
      stages the version under the `latest` dist-tag for a final release and
      `next` for a prerelease.

### 4. Approve the npm version

- [ ] Once the `npm` job is green and `npm stage list` shows
      `status: staged` for the version, approve it. npm asks for 2FA:

      ```sh
      npm stage list @dustinhansen/mcp-kit
      npm stage approve <stage-id>
      ```

      Or open the package's **Staged Packages** tab on npmjs.com and approve
      it there. Check the version and the dist-tag in the list before
      approving, because the tag can't be changed once the version is staged.
      `npm stage download <stage-id>` fetches the tarball to look inside it
      first.

      Right after the job goes green, the version can still read
      `status: validating` while npm runs its automated review. An approve
      then fails with `E409`, "can't be approved yet because automated review
      hasn't finished". Nothing is broken, so run `npm stage list` again until
      it reads `staged`. On `0.1.0` that took about 2 minutes, and the same
      approve then went through.

## Verifying

Run these once the staged version is approved. They check the package people
actually install, which catches a broken publish that CI can't see.
`--prefer-online` makes npm ask the registry instead of its local cache, which
can still hold the package's metadata from before the approve.

- [ ] npm provenance, from an empty directory:

      ```sh
      cd "$(mktemp -d)" && npm init -y > /dev/null
      npm install --prefer-online --save-dev "@dustinhansen/mcp-kit@$VERSION" && npm audit signatures
      ```

      It reports verified registry signatures and verified attestations. The
      package page on npmjs.com shows the provenance badge for the version.

      Right after the approve, the audit can fail with `E404` on the
      version's `/-/npm/v1/attestations/` URL, because the attestation can
      show up a little after the version goes live. Wait a minute and run
      `npm audit signatures` again. On `0.4.0` the URL returned 200 about a
      minute after the 404, and the audit then passed. This is not the `E404`
      under "The `npm` job failed" in Recovery. Don't re-run the release,
      because npm already holds the version and a re-run would fail. To tell the
      delay from missing provenance, read the version's metadata:

      ```sh
      npm view --prefer-online "@dustinhansen/mcp-kit@$VERSION" dist.attestations
      ```

      With provenance, it names that same URL and a `provenance` entry whose
      `predicateType` is `https://slsa.dev/provenance/v1`. Without it, it
      prints nothing.
- [ ] The installed package imports by name, in that same directory:

      ```sh
      node --input-type=module -e "import * as kit from '@dustinhansen/mcp-kit'; console.log(Object.keys(kit).length)"
      ```

      It prints the number of exports rather than an error.
- [ ] The dist-tag points where it should:

      ```sh
      npm view --prefer-online @dustinhansen/mcp-kit dist-tags
      ```

      `latest` is `$VERSION` after a final release, and `next` is `$VERSION`
      after a prerelease.

## Recovery

- **`npm stage approve` fails with `E409`.** The version is still
  `validating`. Wait for `status: staged`, as in step 4, and approve again.
- **The `npm` job failed.** First check whether npm holds the version, staged
  or live:

  ```sh
  npm stage list @dustinhansen/mcp-kit
  npm view --prefer-online "@dustinhansen/mcp-kit@<version>" version
  ```

  If both show nothing (the list has no entry for the version, and `npm view`
  fails with `E404`), the job failed before npm held the version, so re-run
  the failed jobs and approve the staged version as in step 4:

  ```sh
  gh run rerun <run-id> --failed
  ```

  A known transient cause is `TLOG_CREATE_ENTRY_ERROR` (409) from
  `npm stage publish`. The provenance write to the transparency log landed,
  its reply was lost, and npm's retry collided with its own entry, so npm
  never staged the version and a re-run stages it with provenance.

  If either command shows the version, npm holds it and a re-run would fail.
  When it is only staged, check it as in step 4. If it's right, approve it. If
  it's wrong, follow "A staged version is wrong" below. When it is live,
  check it as in Verifying. If only the dist-tag is wrong, move it, since
  deprecating the version would not move the tag. npm asks for 2FA:

  ```sh
  npm dist-tag add "@dustinhansen/mcp-kit@<version>" <right-tag>
  ```

  A release candidate that took `latest` also needs `latest` pointed back at
  the last final release with the same command.
- **A staged version is wrong**, such as the wrong dist-tag or a broken
  build. Reject it before anyone approves it. npm asks for 2FA:

  ```sh
  npm stage reject <stage-id>
  ```

  Nothing was ever live, so no one installed it. Once the fix is on `main`,
  stage it as a new patch release through this checklist. Re-running the
  `npm` job would only stage the same build under the same tag again, since a
  re-run replays the original release event.
- **A bad version reached npm.** Deprecate it, never unpublish it:

  ```sh
  npm deprecate "@dustinhansen/mcp-kit@<bad-version>" "Broken: <why>. Use <fixed-version>."
  ```

  An unpublished version number can never be used again, and any pinned
  install still points at it. A deprecation warns everyone who installs it
  while leaving their lockfiles working. Then ship the fix as a new patch
  release through this checklist.

## Repository settings

These are the settings `dustinhansen/mcp-kit` runs with. Settings
drift silently, so each comes with the command that applies it, and a bare list
would leave re-checking to memory. Where no API exists, I give the UI path
instead.

The `PATCH` and `PUT` calls can be repeated safely. The 2 ruleset `POST` calls
create a new ruleset each time, so list the existing ones first. To re-check a
setting, `GET` the same path: `gh api repos/dustinhansen/mcp-kit` shows
every field the `PATCH` calls set.

### Settings that need a public repository

GitHub's free plan refuses these on a private repository, so I apply them once
it is public and before I cut a release from it:

- Ruleset on `main` and the release tags ruleset: `403`, "Upgrade to GitHub
  Pro or make this repository public".
- Fork PR contributor approval: `422`, not allowed for private repositories.
- Private vulnerability reporting, secret scanning with push protection, and
  CodeQL default setup: refused while the repository is private.

The npm package settings need the package to exist on npm. `npm trust` refuses
a package that doesn't, so the `npm` job can't stage the package's very first
version through OIDC. The package has to be on npm, and its trusted
publisher set up, before the first release goes through this workflow. "First
version", under npm package below, says how the package's first version got
onto npm.

The About homepage is the package's npm page, so it waits for the package too.

### After a repository transfer

A transfer keeps most of these settings, but not all. When I transferred the
repo to `dustinhansen`, it came out with the `main` ruleset's bypass actor
removed, secret scanning and push protection off, and CodeQL default setup off.
So after a transfer, re-apply those 3 with the commands below, and `GET` every
other setting here to check it against this page. The npm trusted publisher
names the repository too, and it has to be replaced (see Trusted Publisher
under npm package).

### After recreating the repository

I deleted this repository and recreated it under the same name once, to drop
the history from before it went public. The recreated repository starts from a
single commit, `baf9a37`, with the same tree as the old 0.8.0 commit,
`1044068`. Recreating costs more than a transfer, so read this before doing it
again.

**Settings:** A recreated repository starts from GitHub's defaults, so apply
every section below again with its commands, Features and the UI-only settings
included, and `GET` each one to check it. I exported the old settings first,
but my export missed 5 of them, and all 5 came back off. Immutable releases is
under Releases and tags. Private vulnerability reporting, Dependabot alerts,
automated security fixes and CodeQL default setup are under Security. 4 of the
5 aren't in the `gh api repos/dustinhansen/mcp-kit` response at all, and
automated security fixes shows up there only as `dependabot_security_updates`
in its `security_and_analysis` block.

**The 0.8.0 tag:** 0.8.0 has no git tag and no GitHub release in the recreated
repository, because GitHub won't create a tag that an immutable release used,
even in a new repository with the old one's name. Pushing `v0.8.0` failed with
`GH013`, "creations being restricted". npm still holds 0.8.0, and its
provenance names `1044068`, which the recreated repository doesn't have. Its
source is the same tree as `baf9a37`. The next release takes a new version,
since npm won't take 0.8.0 again either.

**Server pins:** A recreate gives every commit a new SHA. Each server calls
`server-release.yml` by commit SHA, so every server's `uses:` line has to move
to a commit in the recreated repository before its next release. A pin to a
commit that no longer exists can't load the workflow. Since there's no
`v0.8.0` tag to find the commit by, I moved the servers on 0.8.0 to
`baf9a37`, with the comment `# v0.8.0`.

**Trusted publisher:** npm's trusted publisher names the repository by owner
and name, and it still read Valid after the recreate. Only a release proves it,
because the first release from a recreated repository is the first publish
through it. Watch that release's `npm` job in step 3. If the job can't stage
through OIDC, recreate the trusted publisher (see Trusted Publisher under npm
package).

**Releases rebuilt by hand:** `release.yml` runs on every published release.
An old release whose tag GitHub still takes, one that was never immutable, can
be published again in a recreated repository. Turn Actions off before you do,
so the workflow doesn't try to stage a version npm already holds:

```sh
gh api -X PUT repos/dustinhansen/mcp-kit/actions/permissions -F enabled=false
```

Then turn it back on with the commands under Actions.

### Ruleset on `main`

The CI check is required, and the branch must be up to date with `main`.
History is linear, and force-push and deletion are blocked. No approvals and no
signed commits are required. Repository admins may bypass the ruleset, but
only through a pull request, never with a direct push.

The required check is `build`, the one job in `ci.yml`. `15368` is the GitHub
Actions app, so only a workflow run can satisfy it.

```sh
gh api -X POST repos/dustinhansen/mcp-kit/rulesets --input - <<'EOF'
{
  "name": "main",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [
    { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }
  ],
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    { "type": "required_linear_history" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "required_reviewers": [],
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false,
        "require_extra_approval_for_unattributed_changes": false,
        "allowed_merge_methods": ["squash"]
      }
    },
    {
      "type": "required_status_checks",
      "parameters": {
        "strict_required_status_checks_policy": true,
        "do_not_enforce_on_create": false,
        "required_status_checks": [
          { "context": "build", "integration_id": 15368 }
        ]
      }
    }
  ]
}
EOF
```

Check it with `gh api repos/dustinhansen/mcp-kit/rulesets`. To change
an existing ruleset, send the same body with `-X PUT` to
`repos/dustinhansen/mcp-kit/rulesets/<id>`. A `PUT` can keep the live
value of a rule parameter the body leaves out, so the body names every
parameter of the `pull_request` rule, defaults included.

### Merges

Squash only, with the PR title and body as the commit. Auto-merge is off,
merged branches are deleted, and "Always suggest updating pull request
branches" is on.

```sh
gh api -X PATCH repos/dustinhansen/mcp-kit \
  -F allow_squash_merge=true -F allow_merge_commit=false -F allow_rebase_merge=false \
  -f squash_merge_commit_title=PR_TITLE -f squash_merge_commit_message=PR_BODY \
  -F allow_auto_merge=false -F delete_branch_on_merge=true -F allow_update_branch=true
```

Squash-only keeps one commit per PR on `main`, each carrying its `(#N)` link
back to the PR. I rejected rebase merge because it drops that link, and one
wrong click lands a branch's fixup commits on `main`.

### Releases and tags

Immutable releases on, and a ruleset that stops any `v*` tag from being moved
or deleted.

```sh
gh api -X PUT repos/dustinhansen/mcp-kit/immutable-releases

gh api -X POST repos/dustinhansen/mcp-kit/rulesets --input - <<'EOF'
{
  "name": "release tags",
  "target": "tag",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["refs/tags/v*"], "exclude": [] } },
  "rules": [ { "type": "update" }, { "type": "deletion" } ]
}
EOF
```

npm provenance names the commit a tag pointed at when the package was built.
Immutable releases and the tag ruleset keep that true: once `v<version>` is
published, its tag cannot be moved, so the source a version claims is the
source it was built from.

### Actions

The workflow `GITHUB_TOKEN` is read-only and cannot approve pull requests.
Every action must be pinned to a full-length commit SHA, and allowed actions
stay "all". A fork PR from a first-time contributor waits for approval before
it runs.

```sh
gh api -X PUT repos/dustinhansen/mcp-kit/actions/permissions \
  -F enabled=true -f allowed_actions=all -F sha_pinning_required=true
gh api -X PUT repos/dustinhansen/mcp-kit/actions/permissions/workflow \
  -f default_workflow_permissions=read -F can_approve_pull_request_reviews=false
gh api -X PUT repos/dustinhansen/mcp-kit/actions/permissions/fork-pr-contributor-approval \
  -f approval_policy=first_time_contributors
```

I left allowed actions at "all" because SHA pinning makes it safe enough: an
action can only run at the exact commit a workflow names, which cannot change
under it after the workflow is reviewed. The kit's own workflow contract
enforces the pinning as well, in `test/self.test.ts`.

### npm package

The trusted publisher lets `release.yml` stage a version and nothing more.
It and the publishing-access setting are on the package's Settings page on
npmjs.com (npmjs.com/package/@dustinhansen/mcp-kit, then **Settings**) under
**Trusted Publisher** and **Publishing access**, and both have an npm CLI
command. `npm trust` needs an npm login on an account with 2FA turned on.

**First version:** I published the package's first version by hand, so the
trusted publisher had a package to attach to. It is `0.0.0-placeholder`, built
from `main` in a throwaway worktree with only the version changed, and
published from my laptop with 2FA:

```sh
git worktree add --detach /tmp/mcp-kit-stage origin/main
cd /tmp/mcp-kit-stage && npm ci
npm version 0.0.0-placeholder --no-git-tag-version
npm publish --provenance=false --tag stage
```

`--provenance=false` overrides `publishConfig.provenance` because npm can only
generate provenance in a supported CI and refuses the publish anywhere else
while that setting is on. So the placeholder has no provenance, and `0.1.0`,
the first release through `release.yml`, was the first version with it. I
rejected publishing `0.1.0` by hand because the first version people install
would then have no provenance. I ruled out an npm token too, since the trusted
publisher exists so that no token is needed.

`--tag stage` did not keep the placeholder off `latest`. As the only real
version, it took both `latest` and `stage`. Approving `0.1.0` moved `latest`
off it, and then `npm dist-tag rm @dustinhansen/mcp-kit stage` (npm asks for
2FA) removed the other tag, so the dist-tag check under Verifying listed only
`latest`.

I first tried the name `0.0.0-stage`, and npm refused it with a 403, "You
cannot publish using the version", and created nothing. When I then published
`0.0.0-placeholder`, npm created the package with a 2-file stub of its own as
`0.0.0-stage` (`"stub": true` in its package.json, and a README calling it a
temporary holding version). `npm view` answered 404 for about 2 minutes, and
then `0.0.0-placeholder` showed up beside the stub. I think npm holds a new
package's first version for review and keeps the name with that stub
meanwhile, and that it reserves `0.0.0-stage` for the stub, which would explain
the 403 before any stub existed. npm doesn't document either. So pick another
placeholder name, and read a 404 straight after the publish as that hold, not a
failed publish.

The package has had to be created this way twice, the second time after I
unpublished it by mistake (see Trusted Publisher below). I published
`0.0.0-republish` minutes after the unpublish, and npm took it, although its
docs say a package unpublished in full can't take a new version for 24 hours.
It went the same way as the first: the stub first, then the placeholder a few
minutes later. A version number can't be used twice on npm, so `0.0.0-stage`,
`0.0.0-placeholder` and `0.0.0-republish` are all taken, and a third
placeholder needs a new name. The tags work as above too: the first release
through `release.yml` after a republish moves `latest` off the placeholder, and
`npm dist-tag rm @dustinhansen/mcp-kit stage` removes the other tag.

**Trusted Publisher:** GitHub Actions, repository
`dustinhansen/mcp-kit`, workflow `release.yml`, no environment name.
The only allowed action is `npm stage publish`. "Allow `npm publish`" and
"Allow `npm dist-tag`" are unchecked.

```sh
npm trust github @dustinhansen/mcp-kit \
  --repo dustinhansen/mcp-kit --file release.yml --allow-stage-publish
npm trust list @dustinhansen/mcp-kit
```

`npm trust github` fails while the package already has a trusted publisher, so
run `npm trust list` first. `--allow-publish` is off unless you pass it. There
is no flag for "Allow `npm dist-tag`", so check on the Settings page that it is
unchecked.

"Allow `npm publish`" is the setting the staged release depends on. With it
checked, `release.yml` could publish a version directly and skip my approval in
step 4. The trusted publisher has an Edit button, but it can't change the
provider, repository or workflow, and a package holds only one trusted
publisher. So changing any of those means `npm trust revoke --id <id>` (the id
is in `npm trust list`) and creating it again. **When you recreate the trusted
publisher, make sure "Allow `npm publish`" is unchecked**, and read it back
afterwards. A new trusted publisher reads "Pending validation" until a release
publishes through it. When I recreated this one, npm set that first publish a
deadline about 48 hours out.

**On the Settings page, the trusted publisher's Delete and the package's Delete
are 2 different buttons.** The trusted publisher's sits beside its Edit. The
package's sits under "Delete package" further down the same page, and it
unpublishes every version. I clicked the package's by mistake, so 0.1.0 through
0.7.0 are gone and npm won't take those numbers again. `npm trust revoke` from
the CLI can't hit the wrong one, so use it rather than the page.

I left the environment name empty because the `npm` job runs outside one.
npm's own approval is the gate, so it needs no GitHub reviewer.

**Publishing access:** "Require two-factor authentication and disallow bypass
2fa tokens (recommended)".

```sh
npm access set mfa=publish @dustinhansen/mcp-kit
```

`mfa=publish` sets that option. Trusted publishing goes through OIDC, not a
token, so this setting doesn't block the `npm` job.

### Security

Private vulnerability reporting is on, and so is secret scanning with push
protection. Dependabot alerts and security updates are on, and version updates
are off. CodeQL runs its default setup for `javascript-typescript` and
`actions`, and is not a required check.

```sh
gh api -X PUT repos/dustinhansen/mcp-kit/private-vulnerability-reporting
gh api -X PATCH repos/dustinhansen/mcp-kit --input - <<'EOF'
{
  "security_and_analysis": {
    "secret_scanning": { "status": "enabled" },
    "secret_scanning_push_protection": { "status": "enabled" }
  }
}
EOF
gh api -X PUT repos/dustinhansen/mcp-kit/vulnerability-alerts
gh api -X PUT repos/dustinhansen/mcp-kit/automated-security-fixes
gh api -X PATCH repos/dustinhansen/mcp-kit/code-scanning/default-setup \
  -f state=configured -f 'languages[]=javascript-typescript' -f 'languages[]=actions'
```

Dependabot version updates stay off by having no `.github/dependabot.yml`.
There is no setting for them. I kept CodeQL out of the `main` ruleset so a
slow or flaky analysis cannot block a merge. Its alerts still show under
Security.

### Features

Issues on. Wiki, projects and discussions off.

```sh
gh repo edit dustinhansen/mcp-kit \
  --enable-issues --enable-wiki=false --enable-discussions=false
gh api -X PATCH repos/dustinhansen/mcp-kit -F has_projects=false
gh api repos/dustinhansen/mcp-kit --jq '{has_issues,has_wiki,has_projects,has_discussions}'
```

Projects go through the REST API because I've seen
`gh repo edit --enable-projects=false` report success and leave `has_projects`
true. The last command reads the result back: issues true and the other 3
false.

The sidebar has no API. On the repository's home page, the gear beside
**About**, then "Include in the home page": Releases and Packages checked,
Deployments unchecked. Pinning the repository on my profile has no API
either: github.com/dustinhansen, then "Customize your pins", then check
`dustinhansen/mcp-kit`.

### Labels

`needs-triage` marks an issue nobody has looked at yet. GitHub's other
defaults go, except `duplicate` and `wontfix`, which say how an issue closed.

```sh
gh label create needs-triage --repo dustinhansen/mcp-kit --force \
  --color d4c5f9 --description "Nobody has looked at this yet"
for label in accessibility bug documentation enhancement "good first issue" "help wanted" invalid question; do
  gh label delete "$label" --repo dustinhansen/mcp-kit --yes
done
```

`--force` updates the label if it already exists, so the create is safe to
rerun. A delete of a label that is already gone prints `HTTP 404` and changes
nothing. Afterwards `gh label list --repo dustinhansen/mcp-kit` shows
`needs-triage`, `duplicate` and `wontfix`.

### About

The description is `package.json`'s `description`, read by the command below.
Nothing else keeps them in sync, so run it again whenever that field changes.

```sh
gh api -X PATCH repos/dustinhansen/mcp-kit \
  -f description="$(node -p "require('./package.json').description")" \
  -f homepage=https://www.npmjs.com/package/@dustinhansen/mcp-kit
gh api -X PUT repos/dustinhansen/mcp-kit/topics \
  -f 'names[]=mcp' -f 'names[]=model-context-protocol' -f 'names[]=ci' -f 'names[]=lint'
```
