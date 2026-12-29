"""
Launch-level guards for the display clamp in launch_options().

Run with:
    cd python && python -m pytest tests/test_launch_geometry.py -v
"""

import json
import os
from contextlib import contextmanager
from unittest import mock

import pytest
from camoucore.camoucat.fingerprints import Screen

from camoucore.camoucat import utils

# What get_screen_cons() reports under the Xvfb that headless='virtual' starts:
# virtdisplay.py sizes it "1x1x24", and launch_options mutates os.environ's
# DISPLAY, so the parent process enumerates that stub as its only monitor.
XVFB_STUB = Screen(max_width=1, max_height=1)


@contextmanager
def host(screen_cons):
    """Run launch_options() against a stubbed host, without touching the disk.

    has_display() is stubbed alongside get_screen_cons() because launch_options
    guards the one with the other:

        screen_cons = screen or (get_screen_cons(headless) if has_display(env) else None)

    Stubbing only get_screen_cons left the result depending on the *ambient*
    display: with DISPLAY set the stub was consulted and the clamp ran, and
    without it screen_cons came back None and the clamp was skipped, so all
    fifteen TestHeadfulFitsOnDisplay draws failed. That passed on every
    developer machine and failed the first time the suite ran on a headless CI
    runner.
    """
    with mock.patch.object(utils, "get_screen_cons", lambda headless: screen_cons), (
        mock.patch.object(utils, "has_display", lambda env: True)
    ), mock.patch.object(utils, "installed_verstr", lambda: "150.0.2"), (
        mock.patch.object(utils, "launch_path", lambda **kwargs: "/nonexistent/camoucat")
    ):
        yield


def config_of(options):
    """Reassemble the chunked CAMOU_CONFIG_<n> env vars into a dict."""
    env = options["env"]
    chunks = sorted(
        (int(k.rsplit("_", 1)[1]), v) for k, v in env.items() if k.startswith("CAMOU_CONFIG_")
    )
    return json.loads("".join(chunk for _, chunk in chunks))


def launch(**kwargs):
    kwargs.setdefault("os", "windows")
    kwargs.setdefault("i_know_what_im_doing", True)
    return config_of(utils.launch_options(**kwargs))


class TestVirtualDisplayIsNotAScreen:
    """headless='virtual' arrives here as headless=False (async_api rewrites it),
    so the headful gate alone would clamp the fingerprint to the 1x1 Xvfb."""

    def test_fingerprint_is_not_shrunk_to_the_xvfb(self):
        with host(XVFB_STUB):
            config = launch(headless=False, virtual_display=":99")

        assert config["screen.width"] > 1
        assert config["screen.height"] > 1
        assert config["window.outerWidth"] > 1

    def test_screen_dimensions_stay_valid(self):
        """Clamping to 1x1 drives availHeight negative once the taskbar is
        subtracted, which validate_config rejects as a uint."""
        with host(XVFB_STUB):
            config = launch(headless=False, virtual_display=":99")

        for key, value in config.items():
            if key.startswith("screen.") or key.startswith("window.outer"):
                assert value >= 0, f"{key} is negative: {value}"


# A 1920x1080 panel at 150% Windows scaling, in CSS pixels
SCALED_DISPLAY = Screen(max_width=1280, max_height=720)

# Config key -> the display bound it must respect
BOUNDED_BY = {
    "screen.width": "max_width",
    "screen.height": "max_height",
    "window.outerWidth": "max_width",
    "window.outerHeight": "max_height",
}


class TestHeadfulFitsOnDisplay:
    """The generator drops a screen constraint it cannot satisfy, so assert the
    outcome rather than trusting the constraint to have been honoured."""

    @pytest.mark.parametrize("attempt", range(15))
    def test_generated_geometry_never_exceeds_the_display(self, attempt):
        with host(SCALED_DISPLAY):
            config = launch(headless=False)

        # With the claimed OS's window frame (a Windows or macOS identity on
        # this host), the real window holds the content area, the outer size
        # less that frame: a maximized Windows window reports borders that hang
        # off the screen, as stock does.
        frame = {"window.outerWidth": ("Left", "Right"), "window.outerHeight": ("Top", "Bottom")}
        for key, bound in BOUNDED_BY.items():
            limit = getattr(SCALED_DISPLAY, bound)
            size = config[key] - sum(config.get(f"window.frame{side}", 0) for side in frame.get(key, ()))
            assert size <= limit, f"{key}={config[key]} holds {size}, exceeds {limit}"

    def test_geometry_stays_internally_consistent(self):
        with host(SCALED_DISPLAY):
            config = launch(headless=False)

        assert config["screen.availWidth"] <= config["screen.width"]
        assert config["screen.availHeight"] < config["screen.height"]  # taskbar
        # The content area fits the available area. The whole window does too,
        # unless it is a maximized Windows window, whose borders hang off the
        # screen's edges (a negative screenX/Y), as stock's do.
        frame = {side: config.get(f"window.frame{side}", 0) for side in ("Left", "Top", "Right", "Bottom")}
        width = config["window.outerWidth"] - frame["Left"] - frame["Right"]
        height = config["window.outerHeight"] - frame["Top"] - frame["Bottom"]
        assert width <= config["screen.availWidth"]
        assert height <= config["screen.availHeight"]
        if config.get("window.screenX", 0) >= 0 and config.get("window.screenY", 0) >= 0:
            assert config["window.outerWidth"] <= config["screen.availWidth"]
            assert config["window.outerHeight"] <= config["screen.availHeight"]

    def test_unprobeable_display_is_not_clamped(self):
        """A host we cannot measure must not silently shrink the fingerprint."""
        with host(None), mock.patch.object(utils, "clamp_screen_to_display") as clamp:
            launch(headless=False)

        clamp.assert_not_called()

class TestViewportOperationsDoNotDeadlock:
    """The window's inner dimensions must stay real.

    Playwright's setViewportSize resizes the window and then waits for the page
    to report the size it asked for. A spoofed innerWidth/innerHeight never
    changes, so that wait never ends -- the same trap no_viewport exists for
    (#666), reached through an explicit call instead.

    Mapping fpgen's real inner dimensions hung a patch guard that sets the
    viewport size for the full 600s CI timeout.
    """

    def test_inner_dimensions_are_never_spoofed(self):
        for os_name in ("linux", "windows", "macos"):
            for _ in range(5):
                config = launch(os=os_name)
                assert "window.innerWidth" not in config, os_name
                assert "window.innerHeight" not in config, os_name


def _zoomed_windows_fingerprint(dpr):
    """fpgen's 1920x1080 monitor recorded at a 110% browser zoom: every CSS size
    shrunk by the zoom folded into the ratio."""
    from camoucore.camoucat.fingerprints import generate_fingerprint

    fp = generate_fingerprint(os="windows")
    fp["screen"].update(width=1760, height=990, availWidth=1760, availHeight=946, availLeft=0, availTop=0)
    fp["window"].update(devicePixelRatio=dpr, outerWidth=1760, outerHeight=953, screenX=-7, screenY=-7)
    return fp


def test_a_zoomed_fpgen_ratio_claims_the_display_it_was_recorded_on():
    # fpgen.yml leaves the ratio unmapped, so the page saw 1 while the screen
    # kept the zoomed 1760x990: a 1760x990 monitor that, rendered at 1 on the
    # real 1920x1080 one, made a fullscreen window 1920x1080 against
    # screen.width 1760 (cg.13 on WSLg). A ratio no display offers is a zoom,
    # so it is repaired to the display's scale with the geometry rescaled.
    with host(Screen(max_width=1920, max_height=1080)):
        config = config_of(utils.launch_options(
            headless=True, os="windows", fingerprint=_zoomed_windows_fingerprint(1.0909090909090908),
            i_know_what_im_doing=True))
    assert config["window.devicePixelRatio"] == 1
    assert (config["screen.width"], config["screen.height"]) == (1920, 1080)
    assert config["screen.availHeight"] == 1032


def _macbook_fingerprint():
    """A MacBook's 1512x982, which fpgen records at devicePixelRatio 2 only."""
    from camoucore.camoucat.fingerprints import generate_fingerprint

    fp = generate_fingerprint(os="macos")
    fp["screen"].update(width=1512, height=982, availWidth=1512, availHeight=906, availLeft=0, availTop=25)
    fp["window"].update(devicePixelRatio=2, outerWidth=1512, outerHeight=906, screenX=0, screenY=25)
    return fp


def test_a_real_display_scale_is_the_identity_s():
    # 1.25 is a scale Windows offers, so the draw is a display at that scale:
    # the page reports it and renders at it, whatever this host's scale is.
    with host(Screen(max_width=2560, max_height=1440)):
        opts = utils.launch_options(
            headless=True, os="windows", fingerprint=_zoomed_windows_fingerprint(1.25),
            i_know_what_im_doing=True)
    config = config_of(opts)
    assert config["window.devicePixelRatio"] == 1.25
    assert opts["firefox_user_prefs"]["layout.css.devPixelsPerPx"] == "1.25"
    assert config["screen.width"] == 1760


def test_a_macbook_screen_reports_its_retina_scale():
    # The ratio was left unmapped, so a page read the host's scale: 1 in
    # headless, beside a screen only a Retina panel has.
    with host(None):
        opts = utils.launch_options(headless=True, os="macos", fingerprint=_macbook_fingerprint(),
                                    i_know_what_im_doing=True)
    config = config_of(opts)
    assert config["window.devicePixelRatio"] == 2
    assert opts["firefox_user_prefs"]["layout.css.devPixelsPerPx"] == "2"
    assert (config["screen.width"], config["screen.height"]) == (1512, 982)


def test_a_caller_s_render_scale_outranks_a_real_drawn_scale():
    # The page renders at the caller's scale, so it may not report another.
    with host(None):
        opts = utils.launch_options(headless=True, os="macos", fingerprint=_macbook_fingerprint(),
                                    firefox_user_prefs={"layout.css.devPixelsPerPx": "1"}, i_know_what_im_doing=True)
    assert config_of(opts).get("window.devicePixelRatio") in (None, 1)
    assert opts["firefox_user_prefs"]["layout.css.devPixelsPerPx"] == "1"


@pytest.mark.parametrize("os_name", ["macos", "windows", "linux"])
def test_a_headful_identity_fits_the_monitor_at_its_own_scale(os_name):
    """A 1512x982 screen at 2 needs 3024x1964 pixels. On a 1920x1080 monitor
    the clamp would halve the monitor to 960x540, a screen no Mac has, so a
    display that fits at its scale is drawn instead."""
    monitor = Screen(max_width=1920, max_height=1080)
    with host(monitor), mock.patch.object(utils, "OS_NAME", "lin"):
        for _ in range(12):
            config = launch(os=os_name, headless=False)
            ratio = config.get("window.devicePixelRatio", 1)
            size = config["screen.width"], config["screen.height"]
            assert size[0] * ratio <= 1921 and size[1] * ratio <= 1081, (size, ratio)
            assert size[0] >= 1088, (size, ratio)


def test_a_zoomed_fpgen_ratio_follows_the_caller_s_render_scale():
    # A caller who sets layout.css.devPixelsPerPx decides the scale the page
    # renders at. The zoom repair moved 1.818 (175% with a zoom folded in) to
    # 1.75 regardless, so the page reported devicePixelRatio 1.75 while
    # matchMedia('(resolution: 1dppx)') matched: a pairing no Firefox has
    # (font-fallback-windows.py, pinned to 1, failed on such a draw). The
    # repair now targets the caller's scale, rescaling the geometry to it.
    drawn = 1.8181818181818181
    with host(Screen(max_width=3840, max_height=2160)):
        opts = utils.launch_options(
            headless=True, os="windows", fingerprint=_zoomed_windows_fingerprint(drawn),
            firefox_user_prefs={"layout.css.devPixelsPerPx": "1"}, i_know_what_im_doing=True)
    config = config_of(opts)
    assert config["window.devicePixelRatio"] == 1
    assert opts["firefox_user_prefs"]["layout.css.devPixelsPerPx"] == "1"
    assert config["screen.width"] == round(1760 * drawn)


# camoucat-pro-free's css-device-size-fractional guard: a caller's 1382x864 screen at
# 2.5 with a 1280x816 window, and no position.
CALLER_SCREEN_NO_POSITION = {
    "window.devicePixelRatio": 2.5, "screen.width": 1382, "screen.height": 864,
    "screen.availWidth": 1382, "screen.availHeight": 816, "window.outerWidth": 1280,
    "window.outerHeight": 816,
}


@pytest.mark.parametrize("drawn", [(2552, 1432), (1529, -7), (979, 20), (-1928, 349)])
def test_a_position_drawn_for_fpgen_s_screen_is_moved_onto_the_caller_s(drawn):
    """fpgen draws the window's position on its own screen, and a caller's
    screen kept it: 1529,-7 put a 1280-wide window past the 1382-wide screen's
    edge. A window off its screen made the browser's first context claim a
    larger one that holds it (fit_context_screen), 3840 wide in the guard, so
    the page never reported the caller's screen."""
    from camoucore.camoucat.fingerprints import generate_fingerprint

    def drawn_at(**kwargs):
        fp = generate_fingerprint(**kwargs)
        fp["window"].update(screenX=drawn[0], screenY=drawn[1])
        fp["screen"].update(availLeft=0, availTop=0)
        return fp

    with host(Screen(max_width=3840, max_height=2400)), mock.patch.object(utils, "generate_fingerprint", drawn_at):
        options = utils.launch_options(headless=False, os="windows", config=dict(CALLER_SCREEN_NO_POSITION),
                                       i_know_what_im_doing=True)
    config = config_of(options)
    assert 0 <= config["window.screenX"] <= 1382 - 1280
    assert config["window.screenY"] == 0
    geometry = utils.launch_geometry(options)
    assert utils.fit_context_screen(geometry, {"noViewport": True}) is None


def test_a_caller_s_position_is_kept():
    with host(None):
        config = launch(headless=True, config={**CALLER_SCREEN_NO_POSITION, "window.screenX": 60, "window.screenY": 0})
    assert (config["window.screenX"], config["window.screenY"]) == (60, 0)


def test_a_maximized_window_keeps_its_hanging_position():
    """camoucat-pro-free's window-sizing-claimed-os guard: a fingerprint whose
    window is stock's maximized one (the available area plus its borders, at
    -8,-8) with config={'window.devicePixelRatio': 1}. Any window.* key in the
    config counts as the caller's geometry, and the clamp for a caller's screen
    moved -8,-8 to 0,0: no longer maximized, off its 1366-wide screen, and the
    first context drew a larger one."""
    from camoucore.camoucat.fingerprints import generate_fingerprint

    fp = generate_fingerprint(os="windows")
    fp["screen"].update(width=1366, height=768, availWidth=1366, availHeight=720, availLeft=0, availTop=0)
    fp["window"].update(outerWidth=1382, outerHeight=736, screenX=-8, screenY=-8)
    with host(None):
        options = utils.launch_options(headless=True, os="windows", fingerprint=fp,
                                       config={"window.devicePixelRatio": 1}, i_know_what_im_doing=True)
    config = config_of(options)
    assert (config["window.screenX"], config["window.screenY"]) == (-8, -8)
    assert config["window.maximized"] is True
    assert utils.fit_context_screen(utils.launch_geometry(options), {"noViewport": True}) is None


@pytest.mark.parametrize("screen, avail, drawn_outer, outer", [
    ((2176, 1224), (2176, 1176), (2208, 1200), (2190, 1190)),
    ((1632, 1020), (1632, 972), (1659, 1042), (1646, 986)),
    ((1088, 612), (1088, 564), (1111, 631), (1102, 578)),
])
def test_a_display_at_175_percent_launches_as_firefox_reports_it(screen, avail, drawn_outer, outer):
    """Recorded devices at 175%: the page reports 60/34 and a 3840 px display
    as 2176, and the launch claimed 2194. The records' maximized outer sizes are
    those of Firefox 146 and older, divided by 1.75; from 147 they divide by 60/34
    too (coherence.layout_ratio), 3864 px to 2190. The window is on the screen it
    claims, so no context draws a larger one for it. A 1920x1080 panel is
    1088 wide there, not a netbook to lift to 1366."""
    from camoucore.camoucat.fingerprints import generate_fingerprint

    fp = generate_fingerprint(os="windows")
    fp["screen"].update(width=screen[0], height=screen[1], availWidth=avail[0], availHeight=avail[1],
                        availLeft=0, availTop=0)
    fp["window"].update(devicePixelRatio=60 / 34, outerWidth=drawn_outer[0], outerHeight=drawn_outer[1],
                        screenX=-7, screenY=-7)
    with host(None):
        options = utils.launch_options(headless=True, os="windows", fingerprint=fp, i_know_what_im_doing=True)
    config = config_of(options)
    assert config["window.devicePixelRatio"] == 1.75
    assert options["firefox_user_prefs"]["layout.css.devPixelsPerPx"] == "1.75"
    assert (config["screen.width"], config["screen.height"]) == screen
    assert (config["screen.availWidth"], config["screen.availHeight"]) == avail
    assert (config["window.outerWidth"], config["window.outerHeight"]) == outer
    assert (config["window.screenX"], config["window.screenY"]) == (-7, -7)
    geometry = utils.launch_geometry(options)
    assert geometry["window"]["width"] <= avail[0] and geometry["window"]["height"] <= avail[1]
    assert utils.fit_context_screen(geometry, {"noViewport": True}) is None


# fpgen's Firefox-on-macOS screens under the 1366x768 floor (about 3% of Mac
# draws): scaled modes of real Mac panels.
MAC_SMALL = {(1280, 800), (1280, 832), (1296, 810)}
MODERN_SCREEN_FLOOR = (1366, 768)


def test_a_drawn_mac_keeps_a_screen_macs_report():
    """A headless Mac launch drawn under a 1296x832 bound, with a window that
    screen holds (Playwright's default viewport would draw a larger screen),
    gets one of fpgen's small Mac screens. The netbook floor lifted it to 1366
    wide, which no Mac reports; it is kept as drawn."""
    # The bound is best-effort (a draw it rules out entirely is drawn without
    # it), so the claim is on every draw: none is 1366 wide.
    with host(None):
        screens = [
            launch(os="macos", headless=True, window=(1000, 600), screen=Screen(max_width=1296, max_height=832))
            for _ in range(10)
        ]
    sizes = [(config["screen.width"], config["screen.height"]) for config in screens]
    assert all(width != MODERN_SCREEN_FLOOR[0] for width, _ in sizes), sizes
    assert any(size in MAC_SMALL for size in sizes), sizes


def test_a_drawn_mac_context_keeps_a_screen_macs_report():
    from camoucore.camoucat.fingerprints import generate_context_fingerprint

    sizes = [
        (config["screen.width"], config["screen.height"])
        for config in (
            generate_context_fingerprint(os="macos", screen_bound=Screen(max_width=1296, max_height=832))["config"]
            for _ in range(10)
        )
    ]
    assert all(width != MODERN_SCREEN_FLOOR[0] for width, _ in sizes), sizes
    assert any(size in MAC_SMALL for size in sizes), sizes


CALLER_SCREEN = {
    "screen.width": 1920,
    "screen.height": 1080,
    "screen.availWidth": 1900,
    "screen.availHeight": 1000,
}


@pytest.mark.parametrize("target,taskbar", [("windows", 48), ("macos", 76), ("linux", 0)])
def test_a_caller_set_screen_claims_the_avail_the_browser_reports(target, taskbar):
    # The page reads baseline protection's rect whatever the config says, so
    # the config claims it too. A window the caller set stays as passed.
    window = {
        "window.outerWidth": 1900,
        "window.outerHeight": 1070,
        "window.innerWidth": 1900,
        "window.innerHeight": 980,
    }
    with host(None):
        config = launch(headless=True, os=target, config={**CALLER_SCREEN, **window})
    assert (config["screen.availWidth"], config["screen.availHeight"]) == (1920, 1080 - taskbar)
    assert {key: config[key] for key in window} == window


def test_the_window_option_is_kept_on_a_caller_s_screen():
    # It reaches the config through the drawn fingerprint, not as a caller's key.
    screen = {"screen.width": 1920, "screen.height": 1080}
    with host(None):
        config = launch(headless=True, os="windows", window=(1900, 1070), config=dict(screen))
    assert config["screen.availHeight"] == 1080 - 48
    assert (config["window.outerWidth"], config["window.outerHeight"]) == (1900, 1070)


def test_a_drawn_window_fits_the_caller_s_screen():
    screen = {"screen.width": 1280, "screen.height": 720}
    with host(None):
        config = launch(headless=True, os="windows", config=dict(screen))
    assert config["screen.availHeight"] == 720 - 48
    assert config["window.outerWidth"] <= 1280
    assert config["window.outerHeight"] <= 720 - 48
