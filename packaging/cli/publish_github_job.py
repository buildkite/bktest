"""Tag the reviewed legacy merge and publish paired GitHub releases."""

import os
from pathlib import Path
import subprocess
import sys

from publish import open_stage, reconcile, validate_ref
from publish_github import GitHubRelease, release_notes
from release_input import approved_input


def main():
    env = os.environ
    if (env.get('CLI_RELEASE_GITHUB_ENABLED') != 'true' or
            (env.get('BUILDKITE_ORGANIZATION_SLUG'), env.get('BUILDKITE_PIPELINE_SLUG'),
             env.get('BUILDKITE_SOURCE'), env.get('BUILDKITE_STEP_KEY')) !=
            ('buildkite', 'bktest-release', 'webhook', 'cli-publish-github')):
        raise ValueError('requires the enabled GitHub publish step on a canonical release tag webhook')
    if not env.get('GH_TOKEN'):
        raise ValueError('the release publishing credential is not available to this job')
    with approved_input(stable=False) as (archive, _, sha, _, tag, _, source), \
            open_stage(Path(archive), sha, tag, source) as stage:
        notes = release_notes(stage.version, stage.source)
        subprocess.run([sys.executable, '-B', 'packaging/cli/sync_legacy.py', 'tag'], check=True)
        legacy = subprocess.check_output(['buildkite-agent', 'meta-data', 'get', 'cli-legacy-source'], text=True).strip()
        validate_ref(tag, source, legacy)
        destinations = tuple(GitHubRelease(repo, legacy, env['GH_TOKEN'], notes)
                             for repo in ('bktest', 'test-engine-client'))
        reconcile(stage, destinations, apply=True)


if __name__ == '__main__':
    main()
