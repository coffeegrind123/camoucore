"""A NewContext shares its browser's process: the core count a page can measure
with workers, and the window an explicit no_viewport leaves the page in."""

import asyncio
import re
from unittest import mock

from camoucore.compact_json import dumps
import pytest

from camoucore.camoucat.async_api import AsyncNewContext
from camoucore.camoucat.fingerprints import OS_KEYS, generate_context_fingerprint, load_presets, screen_floor
from camoucore.camoucat.sync_api import NewContext
from camoucore.camoucat.utils import launch_cores


def _options(config):
    return {"env": {"CAMOU_CONFIG_1": dumps(config)}}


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


# A Windows launch's window, drawn by fpgen on a 3840x2160 screen: 1288x705 at
# 1275,1407 (camoucat-pro-free CI, context-locale-follows). The window is
# process-wide and no context moves it, so a context's screen must hold it
# there: its bottom edge, 2112, plus the taskbar the browser keeps for the
# claimed OS. macOS keeps 76 px, and no recorded macOS screen is 2188 tall.
LOW_WINDOW = {"os": "win", "screen": (3840, 2160), "window": {"x": 1275, "y": 1407, "width": 1288, "height": 705}}
# A window no recorded screen of any OS holds with macOS's taskbar (4000x3076),
# but a Windows one does (4096x3072 holds 3000 + 48).
TALL_WINDOW = {"os": "win", "screen": (4096, 3072), "window": {"x": 0, "y": 0, "width": 4000, "height": 3000}}


def _launched(geometry):
    browser = _browser(None)
    vars(browser._impl_obj)["_camoufox_geometry"] = geometry
    return browser


def _claimed_screen(browser):
    script = browser.new_context.return_value.add_init_script.call_args.args[0]
    match = re.search(r"setScreenDimensions\((\d+), (\d+)[,)]", script)
    return int(match[1]), int(match[2])


def _platform(browser):
    return browser.new_context.call_args.kwargs["user_agent"]


@pytest.mark.parametrize("os_name", ["windows", "linux"])
def test_a_context_draws_a_screen_of_its_os_that_holds_the_window(os_name):
    floor = screen_floor(OS_KEYS[os_name], None, LOW_WINDOW["window"])
    for _ in range(5):
        browser = _launched(LOW_WINDOW)
        NewContext(browser, os=os_name)
        width, height = _claimed_screen(browser)
        assert width >= floor[0] and height >= floor[1], ((width, height), floor)


def test_no_recorded_screen_of_the_os_holds_the_window():
    """fpgen named some other OS's screen in a RestrictiveConstraints; the
    caller is told what it asked for that no real device has."""
    with pytest.raises(ValueError, match=r"macos.*1288x705 at 1275,1407.*2563x2188"):
        NewContext(_launched(LOW_WINDOW), os="macos")
    async_browser = _launched(LOW_WINDOW)
    with pytest.raises(ValueError, match=r"macos.*1288x705 at 1275,1407.*2563x2188"):
        asyncio.run(AsyncNewContext(async_browser, os="macos"))


def test_a_context_of_no_os_claims_one_that_holds_the_window():
    """Without an OS the identity draws among those with a screen that holds
    the window: the bound for every OS at once (macOS's taskbar) matched no
    recorded screen, so fpgen dropped it and the context claimed any screen."""
    for _ in range(5):
        browser = _launched(TALL_WINDOW)
        NewContext(browser)
        assert "Windows" in _platform(browser)
        width, height = _claimed_screen(browser)
        assert width >= 4000 and height >= 3000 + 48, (width, height)


def test_a_context_of_no_os_draws_among_those_that_hold_the_window():
    """Two OSes hold it, so the draw takes a list of them, which fpgen matches
    against the casefolded name ("windows", not "Windows")."""
    for _ in range(5):
        browser = _launched(LOW_WINDOW)
        NewContext(browser)
        user_agent = _platform(browser)
        assert "Macintosh" not in user_agent
        floor = screen_floor("win" if "Windows" in user_agent else "lin", None, LOW_WINDOW["window"])
        width, height = _claimed_screen(browser)
        assert width >= floor[0] and height >= floor[1], ((width, height), floor)


def test_a_context_identity_is_as_coherent_as_a_launch():
    # A context drew its own GPU but skipped the whole-identity repairs a launch
    # applies (coherence.apply), so an Apple Silicon context reported the drawn
    # colour depth of 24 where a relaunch with its identity reports 30.
    for _ in range(20):
        script = generate_context_fingerprint(
            os="macos", webgl_config=("Apple", "Apple M1, or similar"))["init_script"]
        assert "setScreenColorDepth(30)" in script
