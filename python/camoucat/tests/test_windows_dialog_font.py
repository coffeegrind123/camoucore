"""A Windows identity claims "MS Shell Dlg 2", the dialog font of its form controls.

Every Windows maps the name to Tahoma in its registry, and Firefox asks for it
to draw each button, input and select. The browser draws a mapped name only when
the font list claims it, and no recorded list does: they hold installed
families. Unclaimed, the controls were drawn in the default font, "Button" 36 px
wide where stock Windows measures 39.
"""

import json
from unittest import mock

import pytest

from camoucore.camoucat import utils
from camoucore.camoucat.fingerprints import generate_context_fingerprint

DIALOG_FONT = "MS Shell Dlg 2"


def launch_fonts(**kwargs):
    with mock.patch.object(utils, "installed_verstr", lambda: "159.0.1"), (
        mock.patch.object(utils, "launch_path", lambda **_: "/nonexistent/camoucat")
    ):
        env = utils.launch_options(headless=True, i_know_what_im_doing=True, **kwargs)["env"]
    chunks = sorted((int(k.rsplit("_", 1)[1]), v) for k, v in env.items() if k.startswith("CAMOU_CONFIG_"))
    return json.loads("".join(chunk for _, chunk in chunks))["fonts"]


@pytest.mark.parametrize("options", [{}, {"fonts": ["Arial", "Tahoma"]}, {"fonts": [DIALOG_FONT, "Arial"]}])
def test_a_windows_launch_claims_it_once(options):
    assert launch_fonts(os="windows", **options).count(DIALOG_FONT) == 1


@pytest.mark.parametrize("os_name", ["macos", "linux"])
def test_another_os_does_not(os_name):
    assert DIALOG_FONT not in launch_fonts(os=os_name)


def test_a_context_claims_its_own_os_s():
    assert generate_context_fingerprint(os="windows")["config"]["fonts"].count(DIALOG_FONT) == 1
    assert DIALOG_FONT not in generate_context_fingerprint(os="macos")["config"]["fonts"]
