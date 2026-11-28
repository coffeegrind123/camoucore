"""A NewContext shares its browser's process: the core count a page can measure
with workers, and the window an explicit no_viewport leaves the page in."""

import asyncio
from unittest import mock

import orjson
import pytest

from camoucore.camoufox.async_api import AsyncNewContext
from camoucore.camoufox.fingerprints import generate_context_fingerprint, load_presets
from camoucore.camoufox.sync_api import NewContext
from camoucore.camoufox.utils import launch_cores


def _options(config):
    return {"env": {"CAMOU_CONFIG_1": orjson.dumps(config).decode()}}


def test_launch_cores_reads_the_launch_config():
    assert launch_cores(_options({"navigator.hardwareConcurrency": 12})) == 12


@pytest.mark.parametrize("options", [
    {},
    _options({}),
    _options({"navigator.hardwareConcurrency": True}),
    _options({"navigator.hardwareConcurrency": "8"}),
    _options({"navigator.hardwareConcurrency": 0}),
    {"env": {"CAMOU_CONFIG_1": "{not json"}},
    _options([8]),
])
def test_launch_cores_ignores_what_is_no_core_count(options):
    assert launch_cores(options) is None


@pytest.mark.parametrize("os_name", ["windows", "macos", "linux"])
def test_a_context_reports_the_launch_cores(os_name):
    """A page can count cores with workers, so a context reports the launch's
    (fix_hardware_concurrency) on both the preset and the synthetic path."""
    for preset in (None, load_presets()["presets"][os_name][0]):
        fingerprint = generate_context_fingerprint(
            os=os_name if preset is None else None, preset=preset, launch_cores=6
        )
        assert fingerprint["config"]["navigator.hardwareConcurrency"] == 6
        assert "w.setNavigatorHardwareConcurrency(6)" in fingerprint["init_script"]


@pytest.mark.parametrize("cores", [None, mock.MagicMock(), True, 0, "6"])
def test_no_core_count_leaves_the_draw(cores):
    preset = load_presets()["presets"]["windows"][0]
    fingerprint = generate_context_fingerprint(preset=preset, launch_cores=cores)
    assert fingerprint["config"]["navigator.hardwareConcurrency"] == preset["navigator"]["hardwareConcurrency"]


def _browser(cores):
    browser = mock.MagicMock(version="156.0", _camoufox_launch_cores=cores)
    browser._camoufox_host_identity = None
    browser._camoufox_passthrough = False
    return browser


def test_new_context_reports_the_launch_cores():
    browser = _browser(6)
    NewContext(browser, os="windows")
    script = browser.new_context.return_value.add_init_script.call_args.args[0]
    assert "w.setNavigatorHardwareConcurrency(6)" in script

    async_browser = _browser(6)
    async_browser.new_context = mock.AsyncMock()
    async_browser.new_context.return_value.add_init_script = mock.AsyncMock()
    asyncio.run(AsyncNewContext(async_browser, os="linux"))
    script = async_browser.new_context.return_value.add_init_script.call_args.args[0]
    assert "w.setNavigatorHardwareConcurrency(6)" in script


def test_explicit_no_viewport_drops_the_generated_viewport_and_scale_factor():
    """Playwright rejects a device_scale_factor without a viewport, so a caller's
    no_viewport could not be honoured beside a preset with its own scale."""
    preset = next(
        preset
        for preset in load_presets()["presets"]["macos"]
        if preset["screen"].get("devicePixelRatio") == 2
    )

    sync_browser = _browser(None)
    NewContext(sync_browser, preset=preset)
    assert sync_browser.new_context.call_args.kwargs["device_scale_factor"] == 2
    NewContext(sync_browser, preset=preset, no_viewport=True)
    options = sync_browser.new_context.call_args.kwargs
    assert options["no_viewport"] is True
    assert "viewport" not in options
    assert "device_scale_factor" not in options

    async_browser = _browser(None)
    async_browser.new_context = mock.AsyncMock()
    async_browser.new_context.return_value.add_init_script = mock.AsyncMock()
    asyncio.run(AsyncNewContext(async_browser, preset=preset, no_viewport=True))
    options = async_browser.new_context.call_args.kwargs
    assert options["no_viewport"] is True
    assert "viewport" not in options
    assert "device_scale_factor" not in options


def test_a_callers_own_scale_factor_stays_with_no_viewport():
    """Only the identity's values give way; the caller's reach Playwright as given."""
    preset = next(
        preset
        for preset in load_presets()["presets"]["macos"]
        if preset["screen"].get("devicePixelRatio") == 2
    )
    browser = _browser(None)
    NewContext(browser, preset=preset, no_viewport=True, device_scale_factor=1)
    assert browser.new_context.call_args.kwargs["device_scale_factor"] == 1
