"""Presets in a context: the caller's timezone wins (lang315/camoufox b82aa75c, #803), and
the bundled files load whatever the locale's encoding (2c4b1230, #864)."""

import subprocess
import sys

import pytest

from camoucore.camoucat.fingerprints import generate_context_fingerprint, load_presets


@pytest.mark.parametrize("caller", [{"timezone": "Europe/Paris"}, {"config_overrides": {"timezone": "Europe/Paris"}}])
def test_a_callers_timezone_replaces_the_presets_everywhere(caller):
    presets = load_presets()["presets"]
    preset = {**next(iter(presets.values()))[0], "timezone": "America/New_York"}
    context = generate_context_fingerprint(preset=preset, **caller)
    assert context["context_options"]["timezone_id"] == "Europe/Paris"
    assert "Europe/Paris" in context["init_script"]
    assert "America/New_York" not in context["init_script"]


def test_presets_load_in_an_ascii_locale():
    code = "from camoucore.camoucat.fingerprints import load_presets as p; assert p() and p('152')"
    env = {"LC_ALL": "C", "PYTHONUTF8": "0", "PYTHONCOERCECLOCALE": "0", "PATH": "/usr/bin:/bin"}
    subprocess.run([sys.executable, "-c", code], env=env, check=True)
