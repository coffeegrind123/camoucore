import importlib.util as _importlib_util
from pathlib import Path as _Path

import pytest as _pytest

# This suite tests this checkout, so camoucore must be installed from it,
# editable (`pip install -e python`): another install would pass or fail for
# code that is not this commit's, here and in every interpreter a test starts.
_PYTHON = _Path(__file__).resolve().parents[2]
for _name, _part in (('camoucore', 'core'), ('camoucore.camoucat', 'camoucat')):
    _spec = _importlib_util.find_spec(_name)
    _where = _Path(_spec.origin).resolve().parent if _spec and _spec.origin else None
    if _where != _PYTHON / _part / 'src':
        raise _pytest.UsageError(
            f'{_name} imports from {_where}, not {_PYTHON / _part / "src"}: run `pip install -e {_PYTHON}` first'
        )

from pathlib import Path

import pytest

# A byte-for-byte copy of the camoucat-pro-free browser's properties.json
# (coffeegrind123/camoucat-pro-free, browser/settings/properties.json, as of its
# commit 6d6892ede95b5997be5aed345b6e3b8995249d0a). Refresh it from there when
# the browser adds or removes a key: the launcher may write only keys this
# browser reads, which strict mode checks. typescript/camoufox's fixture
# bundle (typescript/camoucat/tests/fixtures/launch/bundle) carries the same file.
SETTINGS = Path(__file__).resolve().parent / 'data'


@pytest.fixture(autouse=True)
def host_probe_cache(monkeypatch, tmp_path):
    """The host probe saves its readings for later processes
    (host_rendering.PROBE_CACHE_ENV); a test's readings go to its own
    directory, never the user's cache or another test's."""
    from camoucore.camoucat.host_rendering import PROBE_CACHE_ENV

    monkeypatch.setenv(PROBE_CACHE_ENV, str(tmp_path / 'host-probe-cache'))


@pytest.fixture(autouse=True)
def no_host_gpu_probe(monkeypatch):
    """launch_options launches the browser to read the host's GPU when an
    identity claims the host's OS. This suite has no browser, and its results
    must not depend on the machine running it, so the host reads as having no
    WebGL, and its limits filter nothing. Tests of the probe's consumers patch it themselves."""
    from camoucore.camoucat import utils

    monkeypatch.setattr(utils, 'host_gpu', lambda *args: None)
    monkeypatch.setattr(utils, 'host_webgl', lambda *args: None)


@pytest.fixture(autouse=True)
def properties_of_this_checkout(monkeypatch):
    """launch_options reads properties.json from the installed build. This
    suite runs without a browser, so it reads the snapshot in tests/data; the
    integration tests read the released browser's own."""
    from camoucore.camoucat import utils

    load = utils._load_properties
    monkeypatch.setattr(
        utils, '_load_properties', lambda path=None: load(path or SETTINGS / 'camoucat-bin')
    )


@pytest.fixture(autouse=True)
def strict_config(monkeypatch):
    """Every launch in this suite validates strictly against the snapshot, so a
    writer for a key the browser does not read fails here, not only in the
    integration job. A test of the lenient default unsets it."""
    monkeypatch.setenv('CAMOUCAT_STRICT_CONFIG', '1')


@pytest.fixture(autouse=True)
def no_user_defaults(monkeypatch, tmp_path):
    """Launches in this suite read the packaged defaults alone, not the
    defaults file of whoever runs it. The tests of that file set their own."""
    monkeypatch.setenv('CAMOUCAT_DEFAULTS', str(tmp_path / 'no-user-defaults.json'))
