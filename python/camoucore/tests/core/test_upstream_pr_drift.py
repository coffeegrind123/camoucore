"""scripts/upstream_pr_drift.py: which lines of a diff count as content."""

import importlib.util
from pathlib import Path

_PATH = Path(__file__).resolve().parents[4] / 'scripts' / 'upstream_pr_drift.py'
_SPEC = importlib.util.spec_from_file_location('upstream_pr_drift', _PATH)
drift = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(drift)


def test_checks_against_this_repositorys_upstream():
    assert drift.UPSTREAM == 'CamouBrowser/camoucore'
    assert (drift.REPO_ROOT / 'AGENTS.md').is_file()


def test_comments_and_short_lines_are_not_content():
    diff = ('+++ b/python/camoucore/src/camoucore/ip.py\n'
            '+    return f"{self.scheme}://{userinfo}{self.host}:{self.port}"\n'
            '+# a comment that is long enough to count otherwise\n'
            '+short line\n')
    assert drift.content_lines(diff) == ['return f"{self.scheme}://{userinfo}{self.host}:{self.port}"']


def test_share_of_an_empty_diff_is_complete():
    assert drift.share([], set()) == 100
    assert drift.share(['a line long enough to count', 'another line long enough'], {'a line long enough to count'}) == 50
