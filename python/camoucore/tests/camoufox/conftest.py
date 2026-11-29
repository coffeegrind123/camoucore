from pathlib import Path

import pytest

# A byte-for-byte copy of the camoufox-free browser's properties.json
# (coffeegrind123/camoufox-free, browser/settings/properties.json, as of its
# commit 6d6892ede95b5997be5aed345b6e3b8995249d0a). Refresh it from there when
# the browser adds or removes a key: the launcher may write only keys this
# browser reads, which strict mode checks. typescript/camoucore's fixture
# bundle (tests/camoufox/fixtures/launch/bundle) carries the same file.
SETTINGS = Path(__file__).resolve().parent / 'data'


@pytest.fixture(autouse=True)
def no_host_gpu_probe(monkeypatch):
    """launch_options launches the browser to read the host's GPU when an
    identity claims the host's OS. This suite has no browser, and its results
    must not depend on the machine running it, so the host reads as having no
    WebGL. Tests of the probe's consumers patch it themselves."""
    from camoucore.camoufox import utils

    monkeypatch.setattr(utils, 'host_gpu', lambda *args: None)


@pytest.fixture(autouse=True)
def properties_of_this_checkout(monkeypatch):
    """launch_options reads properties.json from the installed build. This
    suite runs without a browser, so it reads the snapshot in tests/data; the
    integration tests read the released browser's own."""
    from camoucore.camoufox import utils

    load = utils._load_properties
    monkeypatch.setattr(
        utils, '_load_properties', lambda path=None: load(path or SETTINGS / 'camoufox-bin')
    )


@pytest.fixture(autouse=True)
def strict_config(monkeypatch):
    """Every launch in this suite validates strictly against the snapshot, so a
    writer for a key the browser does not read fails here, not only in the
    integration job. A test of the lenient default unsets it."""
    monkeypatch.setenv('CAMOUFOX_STRICT_CONFIG', '1')


@pytest.fixture(autouse=True)
def no_user_defaults(monkeypatch, tmp_path):
    """Launches in this suite read the packaged defaults alone, not the
    defaults file of whoever runs it. The tests of that file set their own."""
    monkeypatch.setenv('CAMOUFOX_DEFAULTS', str(tmp_path / 'no-user-defaults.json'))
