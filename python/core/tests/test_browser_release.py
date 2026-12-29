"""scripts/browser-release.py: the browser CI tests a launcher on, and the pin a release carries."""

import importlib.util
import json
from pathlib import Path

import pytest

SCRIPT = Path(__file__).resolve().parents[3] / 'scripts' / 'browser-release.py'


@pytest.fixture
def script():
    spec = importlib.util.spec_from_file_location('browser_release', SCRIPT)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def release(tag: str) -> dict:
    build = tag[1:].split('-cg.')[0]
    asset = f'camoucat-{build}-lin.x86_64.zip'
    return {'tag_name': tag, 'assets': [{'name': asset, 'browser_download_url': f'https://example.com/{asset}'}]}


@pytest.mark.parametrize('build', ['alpha.2', 'beta.10', '1', '12', 'beta.35-cg.25'])
def test_the_newest_release_is_found_whatever_its_channel(script, monkeypatch, build):
    """Stable tags (`v159.0.1-1`) were skipped, so camoucore was tested on,
    and stamped with, the last prerelease after a stable browser was out."""
    releases = [release(f'v159.0.1-{build}'), release('v159.0.1-alpha.1')]
    monkeypatch.setattr(script, 'github', lambda path: releases)
    found = script.newest_release('camoucat')
    assert (found['version'], found['build']) == ('159.0.1', build.split('-cg.')[0])


def test_a_stable_release_is_stamped(script, monkeypatch, tmp_path):
    monkeypatch.setattr(script, 'package_dir', lambda launcher: tmp_path)
    monkeypatch.setattr(script, 'source_name', lambda launcher: 'Official')
    monkeypatch.setattr(script.pair, 'release_blocker', lambda root, launchers: '')
    path = script.stamp('camoucat', 'example/browser', 'v159.0.1-1')
    assert json.loads(path.read_text()) == {
        'tag': 'v159.0.1-1', 'repo': 'example/browser', 'repo_name': 'Official',
        'version': '159.0.1', 'build': '1',
    }


@pytest.mark.parametrize('tag', ['lib-v0.2.0', 'v0.9.4', 'v159.0.1-', 'v159.0.1-alpha'])
def test_other_tags_are_not_browser_releases(script, tag):
    assert script.TAG_RE.match(tag) is None
