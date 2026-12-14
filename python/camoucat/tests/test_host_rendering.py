"""The canvas renders on the host: an identity on the host's OS claims the
host's GPU, and one on another OS gets the canvas placeholder.

Run with:
    cd python && python -m pytest tests/test_host_rendering.py -v
"""

import json
import os
import re
import sys
import time
import warnings
from contextlib import contextmanager
from unittest import mock

import pytest

from camoucore.camoucat import host_rendering, sync_api, utils
from camoucore.camoucat._warnings import LeakWarning
from camoucore.camoucat.host_rendering import (
    BASELINE_OVERRIDES_PREF,
    CANVAS_PLACEHOLDER_TARGETS,
    FEATURE_BLOCKED_DEVICE,
    FEATURE_STATUS_OK,
    SANITIZE_RENDERER_PREF,
    WEBGPU_BLOCKLIST_PREF,
    WINDOWS_WEBGPU_LIMITS,
    gpu_family,
    has_canvas_placeholder,
    host_gpu,
    set_webgpu,
)

HOST_GPU = ("AMD", "Radeon HD 3200 Graphics, or similar")
OTHER_GPU = ("NVIDIA Corporation", "GeForce GTX 980, or similar")
SOFTWARE_GPU = ("Mesa", "llvmpipe, or similar")
UNRECORDED_GPU = ("AMD", "Radeon Unrecorded, or similar")
WINDOWS_GPU = ("Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar")
WINDOWS_SOFTWARE_GPU = (
    "Google Inc. (Microsoft)",
    "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0), or similar",
)


@contextmanager
def on_host(gpu, os_key="lin"):
    """A host whose Firefox renders on `gpu`; records every probe."""
    probes = []

    def probe(executable_path, headless, env, prefs):
        probes.append((executable_path, headless))
        return gpu

    with mock.patch.object(utils, "_host_os_key", lambda: os_key), mock.patch.object(
        utils, "host_gpu", probe
    ), mock.patch.object(utils, "has_display", lambda env: False), mock.patch.object(
        utils, "installed_verstr", lambda: "150.0.2"
    ), mock.patch.object(utils, "launch_path", lambda **kwargs: "/nonexistent/camoucat"):
        yield probes


def launch(**kwargs):
    kwargs.setdefault("i_know_what_im_doing", True)
    # These cases test the automatic cover (canvas_noise=None); this fork's
    # default never covers (TestForkDefault).
    kwargs.setdefault("canvas_noise", None)
    options = utils.launch_options(**kwargs)
    env = options["env"]
    chunks = sorted(
        (int(k.rsplit("_", 1)[1]), v) for k, v in env.items() if k.startswith("CAMOU_CONFIG_")
    )
    config = json.loads("".join(chunk for _, chunk in chunks))
    return options, config


def placeholder(options):
    return has_canvas_placeholder(options["firefox_user_prefs"])


def webgpu(options):
    """(navigator.gpu exposed, requestAdapter() blocked) for these launch options."""
    prefs = options["firefox_user_prefs"]
    return prefs["dom.webgpu.enabled"], prefs.get(WEBGPU_BLOCKLIST_PREF) == FEATURE_BLOCKED_DEVICE


class TestHostOs:
    def test_a_drawn_identity_claims_the_host_gpu_without_noise(self):
        with on_host(HOST_GPU) as probes:
            options, config = launch(os="linux")

        assert (config["webGl:vendor"], config["webGl:renderer"]) == HOST_GPU
        assert not placeholder(options)
        assert probes == [("/nonexistent/camoucat", False)]

    def test_a_software_host_claims_its_renderer_without_noise(self):
        with on_host(SOFTWARE_GPU):
            options, config = launch(os="linux")

        assert (config["webGl:vendor"], config["webGl:renderer"]) == SOFTWARE_GPU
        assert not placeholder(options)

    def test_a_host_gpu_fpgen_never_recorded_is_not_claimed_and_the_canvas_is_covered(self):
        with on_host(UNRECORDED_GPU), warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            options, config = launch(os="linux", i_know_what_im_doing=False)

        assert (config["webGl:vendor"], config["webGl:renderer"]) != UNRECORDED_GPU
        assert placeholder(options)
        assert any(issubclass(w.category, LeakWarning) and "canvas_noise=False" in str(w.message) for w in caught)

    def test_an_unrecorded_host_gpu_stays_uncovered_on_request(self):
        with on_host(UNRECORDED_GPU):
            options, _ = launch(os="linux", canvas_noise=False)

        assert not placeholder(options)

    def test_a_pinned_gpu_that_is_not_the_hosts_is_kept_and_covers_the_canvas(self):
        with on_host(HOST_GPU):
            options, config = launch(os="linux", webgl_config=OTHER_GPU)

        assert (config["webGl:vendor"], config["webGl:renderer"]) == OTHER_GPU
        assert placeholder(options)

    def test_a_named_gpu_in_the_config_covers_the_canvas(self):
        with on_host(HOST_GPU):
            options, config = launch(
                os="linux", config={"webGl:vendor": OTHER_GPU[0], "webGl:renderer": OTHER_GPU[1]}
            )

        assert (config["webGl:vendor"], config["webGl:renderer"]) == OTHER_GPU
        assert placeholder(options)

    @pytest.mark.parametrize(
        "named",
        [
            {"webgl_config": HOST_GPU},
            {"config": {"webGl:vendor": HOST_GPU[0], "webGl:renderer": HOST_GPU[1]}},
        ],
    )
    def test_naming_the_hosts_own_gpu_leaves_the_canvas_uncovered(self, named):
        with on_host(HOST_GPU):
            options, config = launch(os="linux", **named)

        assert (config["webGl:vendor"], config["webGl:renderer"]) == HOST_GPU
        assert not placeholder(options)

    def test_a_named_gpu_is_claimed_when_the_probe_fails(self):
        with on_host(HOST_GPU), mock.patch.object(utils, "host_gpu", mock.Mock(side_effect=TimeoutError("probe"))):
            options, config = launch(os="linux", webgl_config=OTHER_GPU)
            with pytest.raises(TimeoutError):
                launch(os="linux")

        assert (config["webGl:vendor"], config["webGl:renderer"]) == OTHER_GPU
        assert placeholder(options)

    def test_a_pinned_gpu_stays_uncovered_on_request(self):
        with on_host(HOST_GPU):
            options, _ = launch(os="linux", webgl_config=OTHER_GPU, canvas_noise=False)

        assert not placeholder(options)

    def test_noise_on_request_needs_no_probe(self):
        with on_host(HOST_GPU) as probes:
            options, _ = launch(os="linux", canvas_noise=True)

        assert placeholder(options)
        assert probes == []


class TestForkDefault:
    """Without canvas_noise this fork never covers the canvas (utils.DEFAULT_CANVAS_NOISE)."""

    def test_another_os_is_uncovered_without_a_warning_or_probe(self):
        with on_host(HOST_GPU) as probes, warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            options = utils.launch_options(os="windows", i_know_what_im_doing=True)

        assert utils.DEFAULT_CANVAS_NOISE is False
        assert not placeholder(options)
        assert not any("canvas_noise" in str(w.message) for w in caught)
        assert probes == []

    def test_a_named_gpu_is_uncovered(self):
        with on_host(HOST_GPU):
            options = utils.launch_options(os="linux", webgl_config=OTHER_GPU, i_know_what_im_doing=True)

        assert not placeholder(options)

    def test_an_explicit_none_still_asks_for_the_automatic_cover(self):
        # None is "unset" to the defaults file, so the packaged default must
        # not turn the caller's None back into False.
        with on_host(HOST_GPU):
            options = utils.launch_options(os="windows", canvas_noise=None, i_know_what_im_doing=True)

        assert placeholder(options)

    @pytest.mark.parametrize("given, expected", [({}, False), ({"canvas_noise": None}, None)])
    def test_a_launch_binds_its_contexts_only_on_request(self, given, expected):
        """NewBrowser hands host_identity the fork default when canvas_noise is
        omitted, so its contexts are not bound to the host's OS and GPU."""
        seen = []

        def stop(options, canvas_noise, gpu_passthrough=False):
            seen.append(canvas_noise)
            raise RuntimeError("stop")

        with mock.patch.object(sync_api, "launch_options", lambda **kwargs: {}), mock.patch.object(
            sync_api, "spoofs_window_dimensions", lambda options: False
        ), mock.patch.object(sync_api, "host_identity", stop), mock.patch.object(
            utils, "pinned_core_count", lambda options: 0
        ), pytest.raises(RuntimeError, match="stop"):
            sync_api._launch(mock.Mock(), None, True, None, False, None, dict(given))

        assert seen == [expected]


class TestAnotherOs:
    def test_the_canvas_is_covered_without_a_probe(self):
        with on_host(HOST_GPU) as probes:
            options, _ = launch(os="windows")

        assert placeholder(options)
        assert probes == []

    def test_covering_the_canvas_warns(self):
        with on_host(HOST_GPU), warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            launch(os="windows", i_know_what_im_doing=False)

        assert any(
            issubclass(w.category, LeakWarning) and "canvas_noise=False" in str(w.message) for w in caught
        )

    def test_it_can_be_turned_off(self):
        with on_host(HOST_GPU):
            options, _ = launch(os="windows", canvas_noise=False)

        assert not placeholder(options)

    def test_caller_overrides_are_kept(self):
        with on_host(HOST_GPU):
            options, _ = launch(
                os="windows", firefox_user_prefs={BASELINE_OVERRIDES_PREF: "-MaxTouchPointsCollapse"}
            )

        assert options["firefox_user_prefs"][BASELINE_OVERRIDES_PREF] == ",".join(
            ("-MaxTouchPointsCollapse", *CANVAS_PLACEHOLDER_TARGETS)
        )


class TestWebGpu:
    """navigator.gpu where Firefox on the claimed device has it; the host's
    adapter only behind the host's own GPU, otherwise null as when blocklisted."""

    def test_the_host_gpu_on_windows_keeps_its_adapter(self):
        with on_host(WINDOWS_GPU, "win"):
            options, config = launch(os="windows")

        assert (config["webGl:vendor"], config["webGl:renderer"]) == WINDOWS_GPU
        assert webgpu(options) == (True, False)

    def test_software_rendering_on_windows_has_no_adapter(self):
        with on_host(WINDOWS_SOFTWARE_GPU, "win"):
            options, _ = launch(os="windows")

        assert webgpu(options) == (True, True)

    def test_windows_on_another_host_has_no_adapter(self):
        with on_host(HOST_GPU):
            options, _ = launch(os="windows")

        assert webgpu(options) == (True, True)

    def test_a_pinned_gpu_has_no_adapter(self):
        with on_host(WINDOWS_GPU, "win"):
            options, _ = launch(os="windows", webgl_config=WINDOWS_SOFTWARE_GPU)

        assert webgpu(options) == (True, True)

    def test_a_pinned_gpu_that_is_the_hosts_keeps_its_adapter(self):
        # A Mac whose config named its own GPU answered requestAdapter() with
        # null, next to the WebGL of a GPU Firefox gives an adapter on.
        with on_host(WINDOWS_GPU, "win"):
            options, _ = launch(os="windows", webgl_config=WINDOWS_GPU)

        assert webgpu(options) == (True, False)

    def test_caller_prefs_are_kept(self):
        with on_host(HOST_GPU):
            options, _ = launch(os="linux", firefox_user_prefs={"dom.webgpu.enabled": True})

        assert webgpu(options) == (True, False)

    def test_a_caller_pref_set_to_none_is_kept(self):
        prefs = {"dom.webgpu.enabled": True, WEBGPU_BLOCKLIST_PREF: None}
        set_webgpu(prefs, "win", WINDOWS_GPU, None)

        assert prefs[WEBGPU_BLOCKLIST_PREF] is None

    def test_linux_has_no_navigator_gpu(self):
        with on_host(HOST_GPU):
            options, _ = launch(os="linux")

        assert webgpu(options) == (False, False)

    @pytest.mark.parametrize(
        "gpu, exposed",
        [(("Apple", "Apple M1, or similar"), True), (("Intel Inc.", "Intel(R) HD Graphics, or similar"), False)],
    )
    def test_macos_has_navigator_gpu_on_apple_silicon_only(self, gpu, exposed):
        with on_host(HOST_GPU):
            options, _ = launch(os="macos", webgl_config=gpu)

        assert webgpu(options) == (exposed, exposed)

    @pytest.mark.parametrize("os_name, enabled", [("windows", True), ("macos", True), ("linux", False)])
    def test_external_textures_follow_the_claimed_os(self, os_name, enabled):
        """GPUDevice.importExternalTexture exists where dom.webgpu.external-texture
        .enabled does: Firefox 159 defaults it on for Windows and macOS builds,
        off for Linux. On a Linux host a Windows identity lacked the method a
        stock Windows Firefox has (parity lab, 2026-11-30)."""
        with on_host(HOST_GPU):
            options, _ = launch(os=os_name)

        assert options["firefox_user_prefs"]["dom.webgpu.external-texture.enabled"] is enabled
        webgpu_on = options["firefox_user_prefs"]["dom.webgpu.enabled"]
        assert options["firefox_user_prefs"]["dom.webgpu.service-workers.enabled"] is bool(webgpu_on)

    def test_a_callers_external_texture_pref_is_kept(self):
        prefs = {"dom.webgpu.external-texture.enabled": False}
        set_webgpu(prefs, "win", WINDOWS_GPU, None)

        assert prefs["dom.webgpu.external-texture.enabled"] is False


def test_the_probe_ignores_what_the_launcher_adds_to_the_environment():
    """host_identity probes with the launch's env and prefs, which carry
    CAMOU_*, FONTCONFIG_FILE and prefs that choose no device; that must hit
    launch_options' cached probe."""
    from camoucore.camoucat import host_rendering

    reading = {"gpu": list(HOST_GPU), "webgl": None}
    with mock.patch.object(host_rendering, "_host_probe", return_value=reading) as probe:
        host_gpu("/bin/camoucat", True, {"DISPLAY": ":0"}, {})
        host_gpu(
            "/bin/camoucat", True, {"DISPLAY": ":0", "CAMOU_CONFIG_1": "{}", "FONTCONFIG_FILE": "/x"},
            {"webgl.force-enabled": True},
        )

    assert probe.call_args_list[0] == probe.call_args_list[1]


def test_the_probe_draws_on_the_headless_launch_s_gpu():
    """The probe rendered in software while the launch drew on the card, so every Linux identity on a
    machine with a GPU claimed llvmpipe. Two cards are two probes."""
    from camoucore.camoucat import host_rendering

    nodes = [{"CAMOU_HEADLESS_RENDER_NODE": f"/dev/dri/renderD{n}"} for n in (129, 130)]
    reading = {"gpu": list(HOST_GPU), "webgl": None}
    with mock.patch.object(host_rendering, "_host_probe", return_value=reading) as probe:
        for node in nodes:
            host_gpu("/bin/camoucat", True, {"HOME": "/home/u", "CAMOU_CONFIG_1": "{}", **node}, {})

    assert [dict(c.args[2]) for c in probe.call_args_list] == [{"HOME": "/home/u", **node} for node in nodes]


def test_a_timed_out_host_gpu_probe_takes_its_browser_down(tmp_path, monkeypatch):
    """A display that accepts connections but never answers the X handshake
    leaves Firefox hung. The launch fails, naming the display, and the hung
    browser does not outlive the probe."""
    pid_file = tmp_path / "browser.pid"
    browser = tmp_path / "firefox"
    browser.write_text(f"#!/bin/sh\necho $$ > {pid_file}\nexec sleep 600\n")
    browser.chmod(0o755)
    # The launcher's own setting (camoucore#30), not a patched constant.
    monkeypatch.setenv("CAMOUCAT_GPU_PROBE_TIMEOUT_S", "5")
    monkeypatch.setattr(host_rendering, "_PROBED", {})
    with pytest.raises(TimeoutError, match=r"timed out after 5 s .*\(DISPLAY=:99\).*CAMOUCAT_GPU_PROBE_TIMEOUT_S"):
        host_gpu(str(browser), True, {"DISPLAY": ":99"}, {})
    pid = int(pid_file.read_text())
    # The Playwright driver stops the browser once the probe's pipe closes.
    deadline = time.monotonic() + 10
    while process_is_running(pid):
        assert time.monotonic() < deadline, f"the probe's browser (pid {pid}) is still running"
        time.sleep(0.1)


def process_is_running(pid):
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    return True


def test_the_probe_logs_beside_the_callers_debug_file(tmp_path, monkeypatch):
    """The probe starts a Playwright driver of its own, in a child process
    that inherits the caller's environment. Playwright's DEBUG_FILE is opened
    for writing by each driver that reads it, so with the caller's file the two
    drivers wrote over each other's lines in one log. The probe gets its own
    file beside it; the caller's is left to the caller's driver."""
    session_log = tmp_path / "session.log"
    monkeypatch.setenv("DEBUG", "pw:browser")
    monkeypatch.setenv("DEBUG_FILE", str(session_log))
    monkeypatch.setattr(host_rendering, "_PROBED", {})
    seen = {}

    def popen(args, env=None, **kwargs):
        seen.update(env)
        raise OSError("no browser here")

    monkeypatch.setattr(host_rendering.subprocess, "Popen", popen)
    with pytest.raises(OSError):
        host_gpu("/bin/camoufox", True, {}, {})
    assert seen["DEBUG_FILE"] != str(session_log)
    assert os.path.dirname(seen["DEBUG_FILE"]) == str(tmp_path)
    assert seen["DEBUG"] == "pw:browser"
    assert os.environ["DEBUG_FILE"] == str(session_log), "the caller's own environment is untouched"


def test_the_probes_launch_has_the_probes_seconds(monkeypatch):
    """Playwright ends a launch after 30 s of its own, which would end a probe
    that CAMOUCAT_GPU_PROBE_TIMEOUT_S gave longer."""
    browser = mock.MagicMock()
    browser.new_page.return_value.evaluate.return_value = '{"vendor": "Vendor", "renderer": "Renderer"}'
    playwright = mock.MagicMock()
    playwright.return_value.__enter__.return_value.firefox.launch.return_value = browser
    monkeypatch.setattr("playwright.sync_api.sync_playwright", playwright)

    assert host_rendering._read_host("/opt/browser", True, {}, {}, 120.0) == {"vendor": "Vendor", "renderer": "Renderer"}
    launch = playwright.return_value.__enter__.return_value.firefox.launch
    assert launch.call_args.kwargs["timeout"] == 120_000
    browser.close.assert_called_once()


def test_the_host_gpu_probe_reports_why_the_browser_did_not_start(monkeypatch):
    monkeypatch.setattr(host_rendering, "_PROBED", {})
    failed = r"(?s)Host GPU probe failed while launching /nonexistent/firefox.*Failed to launch"
    with pytest.raises(RuntimeError, match=failed):
        host_gpu("/nonexistent/firefox", True, {}, {})



def browser_on_host(gpu):
    browser = mock.MagicMock()
    browser.version = "150.0.2"
    browser._camoucat_host_identity = ("lin", gpu)
    return browser


def renderer_of(context):
    script = context.add_init_script.call_args.args[0]
    return re.search(r'setWebGLRenderer\("([^"]+)"\)', script).group(1)


class TestContextsOfAHostBrowser:
    def test_a_context_claims_the_host_os_and_gpu(self):
        browser = browser_on_host(HOST_GPU)
        sync_api.NewContext(browser)

        script = browser.new_context.return_value.add_init_script.call_args.args[0]
        assert 'setNavigatorPlatform("Linux' in script
        assert renderer_of(browser.new_context.return_value) == HOST_GPU[1]

    def test_a_context_of_a_software_host_claims_its_renderer(self):
        browser = browser_on_host(SOFTWARE_GPU)
        sync_api.NewContext(browser)

        assert renderer_of(browser.new_context.return_value) == SOFTWARE_GPU[1]

    def test_a_host_without_webgl_leaves_the_gpu_to_the_draw(self):
        browser = browser_on_host(None)
        sync_api.NewContext(browser)

        assert "llvmpipe" not in renderer_of(browser.new_context.return_value)

    def test_another_os_raises(self):
        with pytest.raises(ValueError, match="canvas_noise=True"):
            sync_api.NewContext(browser_on_host(HOST_GPU), os="windows")

    def test_a_preset_with_another_gpu_raises(self):
        preset = {
            "navigator": {"platform": "Linux x86_64"},
            "webgl": {"unmaskedVendor": OTHER_GPU[0], "unmaskedRenderer": OTHER_GPU[1]},
        }
        with pytest.raises(ValueError, match="canvas_noise=True"):
            sync_api.NewContext(browser_on_host(HOST_GPU), preset=preset)


class TestHostIdentity:
    def attach(self, noised, canvas_noise, gpu=HOST_GPU):
        prefs = {}
        if noised:
            prefs[BASELINE_OVERRIDES_PREF] = ",".join(CANVAS_PLACEHOLDER_TARGETS)
        options = {"executable_path": "/nonexistent/camoucat", "headless": True, "env": {}, "firefox_user_prefs": prefs}
        with mock.patch.object(utils, "_host_os_key", lambda: "lin"), mock.patch.object(
            utils, "host_gpu", lambda *args: gpu
        ):
            return utils.host_identity(options, canvas_noise)

    def test_a_browser_without_noise_records_the_host(self):
        assert self.attach(False, None) == ("lin", HOST_GPU)

    def test_a_software_host_records_its_renderer(self):
        assert self.attach(False, None, SOFTWARE_GPU) == ("lin", SOFTWARE_GPU)

    def test_an_unrecorded_host_gpu_binds_no_context(self):
        """Its launch claims a drawn GPU behind the placeholder, so its contexts
        may claim any GPU instead of one fpgen has no data for."""
        assert self.attach(False, None, UNRECORDED_GPU) is None

    def test_a_noised_browser_records_nothing(self):
        assert self.attach(True, None) is None

    @pytest.mark.parametrize("canvas_noise", [False, True])
    def test_a_callers_explicit_choice_records_nothing(self, canvas_noise):
        assert self.attach(False, canvas_noise) is None


def test_the_probe_does_not_key_on_the_identity(monkeypatch):
    from camoucore.camoucat import host_rendering

    reads = []
    monkeypatch.setattr(host_rendering, "_PROBED", {})
    monkeypatch.setattr(
        host_rendering, "_probe_host", lambda *args: reads.append(args) or {"gpu": list(HOST_GPU), "webgl": None}
    )
    for config in ("{}", '{"a": 1}'):
        env = {"DISPLAY": ":5", "CAMOU_CONFIG_1": config}
        assert host_gpu("/x/camoucat", False, env, {}) == HOST_GPU

    # Read once; the identity's CAMOU_ values stay out.
    assert reads == [("/x/camoucat", False, (("DISPLAY", ":5"),), ())]


def test_a_raw_probe_reads_unsanitized_and_is_cached_apart(monkeypatch):
    """The probe runs in a child process that takes its prefs from the request,
    and its readings are cached by those prefs: a raw reading carries the
    sanitize pref, so it never answers for a sanitized one or the reverse."""
    from camoucore.camoucat import host_rendering

    reads = []
    monkeypatch.setattr(host_rendering, "_PROBED", {})
    monkeypatch.setattr(
        host_rendering, "_probe_host", lambda *args: reads.append(args) or {"gpu": list(HOST_GPU), "webgl": None}
    )
    env = {"DISPLAY": ":5"}
    for raw in (False, True, False, True):
        assert host_gpu("/x/camoucat", False, env, {}, raw) == HOST_GPU

    assert reads == [
        ("/x/camoucat", False, (("DISPLAY", ":5"),), ()),
        ("/x/camoucat", False, (("DISPLAY", ":5"),), ((SANITIZE_RENDERER_PREF, False),)),
    ]


# Mesa's d3d12 driver under WSL, as Firefox reports it with
# webgl.sanitize-unmasked-renderer off; sanitized, the renderer is
# "Generic Renderer" and names no vendor.
WSL_NVIDIA = ("Microsoft Corporation", "D3D12 (NVIDIA GeForce RTX 4090)")
WSL_WARP = ("Microsoft Corporation", "D3D12 (Microsoft Basic Render Driver)")
WINDOWS_AMD_GPU = ("Google Inc. (AMD)", "ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar")


@contextmanager
def on_passthrough_host(gpu, os_key="lin"):
    """A host whose Firefox renders on `gpu`, read with the renderer unsanitized."""
    probes = []

    def probe(executable_path, headless, env, prefs, raw=False):
        probes.append(raw)
        return gpu

    with on_host(gpu, os_key):
        with mock.patch.object(utils, "host_gpu", probe):
            yield probes


class TestGpuPassthrough:
    """The host renders on the claimed GPU's vendor under another OS (a Linux
    container on a Windows host's GPU): the canvas stays uncovered and WebGPU
    keeps its adapter."""

    def test_the_claimed_gpu_renders_uncovered_without_a_warning(self):
        with on_passthrough_host(WSL_NVIDIA) as probes, warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            options, config = launch(
                os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True, i_know_what_im_doing=False
            )

        assert (config["webGl:vendor"], config["webGl:renderer"]) == WINDOWS_GPU
        assert not placeholder(options)
        assert not any("canvas_noise" in str(w.message) for w in caught)
        assert probes == [True]

    def test_webgpu_keeps_the_adapter(self):
        with on_passthrough_host(WSL_NVIDIA):
            options, _ = launch(os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True)

        assert options["firefox_user_prefs"][WEBGPU_BLOCKLIST_PREF] == FEATURE_STATUS_OK
        assert webgpu(options) == (True, False)

    def test_off_the_same_launch_is_covered_and_blocked(self):
        with on_passthrough_host(WSL_NVIDIA) as probes:
            options, config = launch(os="windows", webgl_config=WINDOWS_GPU)

        assert placeholder(options)
        assert webgpu(options) == (True, True)
        assert "webGpu:limits" not in config
        # The surface is the claimed OS's either way; only the adapter is blocked.
        assert options["firefox_user_prefs"]["dom.webgpu.external-texture.enabled"] is True
        assert options["firefox_user_prefs"]["dom.webgpu.service-workers.enabled"] is True
        assert probes == []

    def test_a_windows_identity_off_windows_reports_d3d12_adapter_limits(self):
        with on_passthrough_host(WSL_NVIDIA):
            options, config = launch(os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True)

        assert config["webGpu:limits"] == WINDOWS_WEBGPU_LIMITS
        assert len(WINDOWS_WEBGPU_LIMITS) == 35
        prefs = options["firefox_user_prefs"]
        assert prefs["dom.webgpu.external-texture.enabled"] is True
        assert prefs["dom.webgpu.service-workers.enabled"] is True

    def test_a_windows_host_keeps_its_own_adapter_limits(self):
        windows_host = ("Google Inc. (NVIDIA)", "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)")
        with on_passthrough_host(windows_host, "win"):
            _, config = launch(os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True)

        assert "webGpu:limits" not in config

    def test_caller_adapter_limits_are_kept(self):
        with on_passthrough_host(WSL_NVIDIA):
            _, config = launch(
                os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True,
                config={"webGpu:limits": {"maxBindGroups": 4}},
            )

        assert config["webGpu:limits"] == {"maxBindGroups": 4}

    def test_without_a_named_gpu_one_of_the_hosts_vendor_is_drawn(self):
        for _ in range(5):
            with on_passthrough_host(WSL_NVIDIA):
                _, config = launch(os="windows", gpu_passthrough=True)

            assert gpu_family((config["webGl:vendor"], config["webGl:renderer"])) == "NVIDIA"

    def test_another_vendors_gpu_raises(self):
        with on_passthrough_host(WSL_NVIDIA), pytest.raises(ValueError, match="NVIDIA"):
            launch(os="windows", webgl_config=WINDOWS_AMD_GPU, gpu_passthrough=True)

    @pytest.mark.parametrize("gpu", [WSL_WARP, SOFTWARE_GPU, None])
    def test_a_software_renderer_or_no_webgl_raises(self, gpu):
        with on_passthrough_host(gpu), pytest.raises(ValueError, match="not a hardware GPU"):
            launch(os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True)

    def test_canvas_noise_conflicts_before_any_probe(self):
        with on_passthrough_host(WSL_NVIDIA) as probes, pytest.raises(ValueError, match="canvas_noise"):
            launch(os="windows", gpu_passthrough=True, canvas_noise=True)

        assert probes == []

    def test_block_webgl_conflicts(self):
        with on_passthrough_host(WSL_NVIDIA), pytest.raises(ValueError, match="block_webgl"):
            launch(os="windows", gpu_passthrough=True, block_webgl=True)

    def test_passthrough_conflicts(self):
        """passthrough launches with no identity; gpu_passthrough claims one on
        the host's GPU. Both at once is a contradiction."""
        with on_passthrough_host(WSL_NVIDIA) as probes, pytest.raises(ValueError, match="gpu_passthrough"):
            utils.launch_options(passthrough=True, gpu_passthrough=True, headless=True)

        assert probes == []

    def test_contexts_claim_the_launchs_os_and_gpu(self):
        with on_passthrough_host(WSL_NVIDIA):
            options, _ = launch(os="windows", webgl_config=WINDOWS_GPU, gpu_passthrough=True)

        assert utils.host_identity(options, None, True) == ("win", WINDOWS_GPU)

    def test_a_launch_hands_its_identity_to_its_contexts(self):
        seen = []

        def stop(options, canvas_noise, gpu_passthrough=False):
            seen.append(gpu_passthrough)
            raise RuntimeError("stop")

        with mock.patch.object(sync_api, "launch_options", lambda **kwargs: {}), mock.patch.object(
            sync_api, "spoofs_window_dimensions", lambda options: False
        ), mock.patch.object(sync_api, "host_identity", stop), mock.patch.object(
            utils, "pinned_core_count", lambda options: 0
        ), pytest.raises(RuntimeError, match="stop"):
            sync_api._launch(mock.Mock(), None, True, None, False, None, {"gpu_passthrough": True})

        assert seen == [True]

    def test_a_context_of_a_passthrough_browser_claims_the_launch(self):
        browser = browser_on_host(WINDOWS_GPU)
        browser._camoucat_host_identity = ("win", WINDOWS_GPU)
        sync_api.NewContext(browser)

        script = browser.new_context.return_value.add_init_script.call_args.args[0]
        assert 'setNavigatorPlatform("Win32")' in script
        assert renderer_of(browser.new_context.return_value) == WINDOWS_GPU[1]


@pytest.mark.parametrize(
    "gpu, family",
    [
        (WSL_NVIDIA, "NVIDIA"),
        (("Microsoft", "D3D12 (AMD Radeon RX 6800 XT)"), "AMD"),
        (("Microsoft Corporation", "D3D12 (Intel(R) UHD Graphics 630)"), "Intel"),
        (WSL_WARP, None),
        (WINDOWS_GPU, "NVIDIA"),
        (WINDOWS_AMD_GPU, "AMD"),
        (("Google Inc. (Intel)", "ANGLE (Intel, Intel(R) HD Graphics 400 Direct3D11 vs_5_0 ps_5_0), or similar"), "Intel"),
        (("ATI Technologies Inc.", "Radeon HD 3200 Graphics, or similar"), "AMD"),
        (("Apple", "Apple M1, or similar"), "Apple"),
        (("Intel Inc.", "Intel(R) HD Graphics, or similar"), "Intel"),
        (("Mesa", "GeForce GTX 480, or similar"), "NVIDIA"),
        (("Mesa", "Radeon HD 3200 Graphics, or similar"), "AMD"),
        (("nouveau", "GeForce GTX 980, or similar"), "NVIDIA"),
        (("NVIDIA Corporation", "NVIDIA GeForce RTX 3080/PCIe/SSE2"), "NVIDIA"),
        (("Intel", "Mesa Intel(R) UHD Graphics 620 (KBL GT2)"), "Intel"),
        (("Broadcom", "Generic Renderer"), None),
        (("Mozilla", "Mozilla"), None),
    ],
)
def test_gpu_family(gpu, family):
    """Strings fpgen recorded from Firefox, and drivers' own (unsanitized) ones."""
    assert gpu_family(gpu) == family
