---
name: writing-changelog-entries
description: Writes and edits entries in bktest's CHANGELOG.md files, for the CLI and the collectors that have one. Use when a change is visible to users, when adding or rewording an Unreleased entry, or when preparing a release's notes.
---

# Writing changelog entries

Write for bktest users, not for reviewers of the pull request. In the CLI's root `CHANGELOG.md`, match the entries before 2.4.0 and the tightened 3.2.0 entries: short, plain, and outcome-focused. In a collector's changelog, keep its existing heading, version, and bullet format, such as a `Vitest:` prefix, and apply the same rules.

- Add entries under `## Unreleased`, adding that heading above the latest release if it's missing. Write one bullet per user-visible change. When several pull requests make up one feature, update that feature's bullet instead of adding another.
- Include only material changes: new features, behavior changes, notable bug fixes, deprecations, and breaking changes. Leave out refactors, test changes, dependency or tooling cleanup, and CI changes.
- Write one or two sentences per bullet that lead with what changed for users, usually with a verb such as Add, Change, Fix, Remove, or Support.
- Say what users can now do or what behaves differently. For a bug fix, briefly say what was wrong before.
- Mention a consequence for existing users only when it changes what they see, such as an environment variable that was ignored and now takes effect. Mention required server support in one short sentence.
- Leave out implementation details, such as API response fields, request contents, retry or lease internals, and every flag, environment variable, and edge case. Name a flag or environment variable only when users need it to use the change, and link to the README or `docs/` for full usage.
- Mark a breaking change with `⚠️ **BREAKING:**` and state the required user action in one sentence. Link to a migration guide if one exists.
- Don't rewrite released entries unless asked.

## Examples

Good entries:

```markdown
- Add support for the Cucumber test runner.
- Fix issue where the run would pass despite errors outside of tests, such as syntax or runtime errors.
- When a selection matches no tests, `bktest run` and `bktest plan` warn and run nothing instead of falling back to the full suite. Error plans still fall back.
- ⚠️ **BREAKING:** `bktest pool run` now requires a pool created once by `bktest pool plan`. Pass it to workers with `--pool-id`; see [Create the pool](./docs/pool-run.md#create-the-pool-with-bktec-pool-plan).
```

Too verbose: two bullets for the pool commands that list exported environment variables, lease timing, signal handling, and fallback rules. That detail belongs in `docs/pool-run.md`. Also too verbose: a bullet that quotes API fields like `selection.applied: true` instead of saying what users see.
