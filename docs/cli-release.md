# Releasing the CLI

The [`bktest-release` pipeline](https://buildkite.com/buildkite/bktest-release)
publishes the CLI from a `v3.x.y` or `v3.x.y-rc.N` tag. It builds once and
publishes the same files under both names, `bktest` and `bktec`. The only
things you do by hand are merging two PRs and unblocking the build after each.
Unblocking needs the `test-engine` Buildkite team.

## Check the legacy Go module

`packaging/cli/legacy-manifest` maps CLI files into `test-engine-client`.
New packages under `internal/` are included automatically. Update the manifest
when moving CLI files outside those directories. Keep collectors and repository
configuration out of the export.

CI runs `python3 -B packaging/cli/sync_legacy.py check` against the committed
`HEAD`. It fetches the same pinned export tool as the release, then tests,
installs and runs the generated module without publishing it.

## Release candidate

1. Push the tag on the reviewed `main` commit:

   ```sh
   git tag v3.8.0-rc.1 <main-sha>
   git push origin v3.8.0-rc.1
   ```

2. The build opens a sync PR in `buildkite/test-engine-client` and links to it
   under **Build annotations**. Review and merge it, then unblock the build.
3. The build tags `test-engine-client` and publishes both GitHub prereleases.
   If `CHANGELOG.md` has no section for the exact RC version, the notes link
   to the changelog at the tagged commit.

An RC doesn't publish packages, images, or Homebrew, and doesn't move Latest.

## Stable release

1. Merge a PR that moves the `Unreleased` entries in `CHANGELOG.md` under a
   `## 3.8.0 - YYYY-MM-DD` heading.
2. Push `v3.8.0` on that merge commit. Don't retag an RC.
3. Merge the sync PR and unblock, as for an RC. The build then publishes both
   GitHub releases with notes from that version's changelog section, then
   publishes Files and runs one job per Linux format (DEB and RPM) for both
   architectures. It verifies both formats before opening the formula PR in
   `buildkite/homebrew-buildkite`.
4. Open the formula PR from **Build annotations**, merge it and unblock. The
   build pushes the images to Docker Hub, ECR Public, and Buildkite Packages,
   then moves the image `latest` tags and GitHub Latest in both `bktest` and
   `test-engine-client`.

If the sync or formula PR has no changes, the job says so. Unblock without
merging anything.

## When a job fails

**Try to finish the same version in the original build first.** Retry the
failed job rather than rebuilding. Each publisher checks what already exists
and uploads only what's missing. If the retry fails, check the job log to see
whether recovery requires a different commit.

Once either repository has published a release or any distribution is available,
keep the tag and artifacts immutable, even if the build failed before promoting
Latest. If you need to run `publish.py` manually, use the scripts and changelog
from the original release commit. If the published contents need to change,
use a new patch version or RC number.

### Recover the same version before publication

If the fix requires a new commit, a maintainer may approve reusing the CLI tag
only before publication. For example, the legacy sync PR might fail to compile
because the export omitted a Go package.

1. Confirm that `test-engine-client` has no matching tag, neither repository
   has published a GitHub release or prerelease, and no artifacts reached any
   distribution channel. Check the destinations, not just the build status.
2. Check for downloads or cached copies of `github.com/buildkite/bktest/v3`
   at that version. Use the [Go proxy's `/cached-only` endpoint and public index](https://proxy.golang.org/)
   (`include=all`) so the check itself won't fetch the tag. A cache miss can't
   rule out direct downloads or private mirrors. If the version has been used
   or cached, or you can't establish whether it's safe to reuse, don't move it.
3. With maintainer approval, stop the original build, close any superseded
   sync PR, and push the same tag on the reviewed `main` commit containing the
   fix. Confirm the new tag build uses that commit before continuing.
