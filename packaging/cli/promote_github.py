"""Move GitHub Latest in both repositories after verifying the paired release."""

import json
import os
from pathlib import Path
import re
import subprocess

from publish import open_stage
from publish_github import GitHubRelease, release_notes
from release_input import approved_input


def check_latest(current, tag):
    def version(ref):
        if not re.fullmatch(r'v[0-9]+\.[0-9]+\.[0-9]+', ref):
            raise ValueError(f'cannot compare GitHub Latest tag {ref!r}')
        return tuple(map(int, ref[1:].split('.')))

    if version(current) > version(tag):
        raise ValueError(f'GitHub Latest is already newer: {current}')


def promote_latest(stage, destinations):
    pending = []
    for destination in destinations:
        release, missing = destination.inspect(stage)
        if not release or release['draft'] or missing:
            raise ValueError(f'{destination.name}: versioned release not complete')
        current = destination.get('/releases/latest')
        if current['id'] != release['id']:
            check_latest(current['tag_name'], f'v{stage.version}')
            pending.append((destination, release['id']))

    for destination, release_id in pending:
        with destination.request(f'{destination.api}{destination.prefix}/releases/{release_id}',
                                 method='PATCH', data=json.dumps({'make_latest': 'true'}).encode(),
                                 headers={'Content-Type': 'application/json'}):
            pass
        if destination.get('/releases/latest')['id'] != release_id:
            raise ValueError(f'{destination.name}: GitHub Latest differs after promotion')


def main():
    with approved_input() as (archive, _, sha, _, tag, _, source):
        legacy = subprocess.check_output(['buildkite-agent', 'meta-data', 'get', 'cli-legacy-source'], text=True).strip()
        token = os.environ['GH_TOKEN']
        with open_stage(Path(archive), sha, tag, source) as stage:
            notes = release_notes(stage.version, stage.source)
            destinations = (GitHubRelease(repo, legacy, token, notes) for repo in ('bktest', 'test-engine-client'))
            promote_latest(stage, destinations)


if __name__ == '__main__':
    main()
