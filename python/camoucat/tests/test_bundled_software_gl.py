"""A build's bundled llvmpipe renders WebGL on a host that renders in software.

camoucat-pro-free bundles a llvmpipe whose transform feedback takes 128
components (stock llvmpipe takes 64; recorded Windows devices capture 120,
Linux ones up to 128). Its capabilities.json names it under "softwareGl". On a
Linux host whose own WebGL is llvmpipe, the browser loads it instead of the
host's: LD_LIBRARY_PATH finds its libEGL first and LIBGL_DRIVERS_PATH its
driver. A host with a GPU keeps its own driver.

Run with:
    python -m pytest python/camoucat/tests/test_bundled_software_gl.py -v
"""

from unittest import mock

import pytest

from camoucore.camoucat import utils

LLVMPIPE = ("Mesa", "llvmpipe, or similar")
SOFTPIPE = ("Mesa", "softpipe, or similar")
GTX_980 = ("NVIDIA Corporation", "NVIDIA GeForce GTX 980, or similar")
CAPABILITIES = '{"armEmulation": "fast", "softwareGl": {"lib": "mesa/lib", "dri": "mesa/lib/dri"}}'


def build(tmp_path, capabilities=CAPABILITIES, libegl=True):
    binary = tmp_path / "camoufox-bin"
    binary.write_text("")
    if capabilities is not None:
        (tmp_path / "capabilities.json").write_text(capabilities)
    if libegl:
        (tmp_path / "mesa" / "lib" / "dri").mkdir(parents=True)
        (tmp_path / "mesa" / "lib" / "libEGL.so.1").write_text("")
    return binary


class TestBundled:
    def test_a_build_names_its_llvmpipe(self, tmp_path):
        assert utils.bundled_software_gl(build(tmp_path)) == (
            str(tmp_path / "mesa" / "lib"),
            str(tmp_path / "mesa" / "lib" / "dri"),
        )

    @pytest.mark.parametrize("capabilities", [None, "{}", '{"softwareGl": "mesa/lib"}', "[]",
                                              '{"softwareGl": {"lib": "mesa/lib"}}'])
    def test_a_build_that_does_not_name_one_has_none(self, tmp_path, capabilities):
        assert utils.bundled_software_gl(build(tmp_path, capabilities)) is None

    def test_a_named_bundle_that_is_not_there_is_none(self, tmp_path):
        assert utils.bundled_software_gl(build(tmp_path, libegl=False)) is None

    def test_a_path_outside_the_build_is_refused(self, tmp_path):
        outside = '{"softwareGl": {"lib": "../../etc", "dri": "mesa/lib/dri"}}'
        assert utils.bundled_software_gl(build(tmp_path, outside)) is None


class TestEnv:
    def env_for(self, tmp_path, host_gpu, os_key="lin", env=None, capabilities=CAPABILITIES):
        binary = build(tmp_path, capabilities)
        with mock.patch.multiple(utils, _host_os_key=lambda: os_key, host_gpu=lambda *a, **k: host_gpu):
            return utils.with_bundled_software_gl(str(binary), True, dict(env or {}), {})

    @pytest.mark.parametrize("gpu", [LLVMPIPE, None])
    def test_a_llvmpipe_host_loads_the_bundle(self, tmp_path, gpu):
        # None: no WebGL at all, as on a host without a system GL driver (a
        # runner or container without Mesa). The bundle needs none, and a
        # Windows or macOS identity without WebGL is one no real machine has.
        env = self.env_for(tmp_path, gpu, env={"DISPLAY": ":1"})
        assert env["LD_LIBRARY_PATH"] == str(tmp_path / "mesa" / "lib")
        assert env["LIBGL_DRIVERS_PATH"] == str(tmp_path / "mesa" / "lib" / "dri")
        assert env["DISPLAY"] == ":1"

    def test_the_callers_library_path_follows_it(self, tmp_path):
        env = self.env_for(tmp_path, LLVMPIPE, env={"LD_LIBRARY_PATH": "/opt/mine"})
        assert env["LD_LIBRARY_PATH"] == f"{tmp_path / 'mesa' / 'lib'}:/opt/mine"

    @pytest.mark.parametrize("gpu", [GTX_980, SOFTPIPE])
    def test_another_host_keeps_its_driver(self, tmp_path, gpu):
        # A GPU, or a software rasterizer the caller chose that is not llvmpipe.
        env = self.env_for(tmp_path, gpu, env={"DISPLAY": ":1"})
        assert env == {"DISPLAY": ":1"}

    def test_off_linux_nothing_changes(self, tmp_path):
        assert self.env_for(tmp_path, LLVMPIPE, os_key="win") == {}

    def test_a_build_without_the_bundle_changes_nothing(self, tmp_path):
        assert self.env_for(tmp_path, LLVMPIPE, capabilities="{}") == {}

    def test_the_caller_env_is_not_changed(self, tmp_path):
        binary = build(tmp_path)
        mine = {"DISPLAY": ":1"}
        with mock.patch.multiple(utils, _host_os_key=lambda: "lin", host_gpu=lambda *a, **k: LLVMPIPE):
            utils.with_bundled_software_gl(str(binary), True, mine, {})
        assert mine == {"DISPLAY": ":1"}


class TestLaunch:
    def launch(self, tmp_path, host_gpu, host_webgl=lambda *a: None, **kwargs):
        lib, dri = str(tmp_path / "mesa" / "lib"), str(tmp_path / "mesa" / "lib" / "dri")
        with mock.patch.multiple(
            utils,
            _host_os_key=lambda: "lin",
            bundled_software_gl=lambda path=None: (lib, dri),
            host_gpu=lambda *a, **k: host_gpu,
            host_webgl=host_webgl,
            has_display=lambda env: False,
            installed_verstr=lambda: "150.0.2",
            launch_path=lambda **k: "/nonexistent/camoufox",
        ):
            return utils.launch_options(os="linux", headless=True, i_know_what_im_doing=True, **kwargs), lib, dri

    def test_launch_options_load_it_on_a_llvmpipe_host(self, tmp_path):
        seen = []

        def host_webgl(path, headless, env, prefs):
            seen.append(env.get("LD_LIBRARY_PATH"))
            return None

        options, lib, dri = self.launch(tmp_path, LLVMPIPE, host_webgl)
        assert options["env"]["LD_LIBRARY_PATH"].split(":")[0] == lib
        assert options["env"]["LIBGL_DRIVERS_PATH"] == dri
        # The limits the identity is drawn within are the bundled driver's.
        assert seen and all(path and path.split(":")[0] == lib for path in seen)

    def test_a_host_without_webgl_launches_on_the_bundle(self, tmp_path):
        options, lib, dri = self.launch(tmp_path, None)
        assert options["env"]["LD_LIBRARY_PATH"].split(":")[0] == lib
        assert options["env"]["LIBGL_DRIVERS_PATH"] == dri

    def test_a_gpu_host_launches_on_its_own_driver(self, tmp_path):
        options, lib, _ = self.launch(tmp_path, GTX_980)
        assert lib not in str(options["env"].get("LD_LIBRARY_PATH", ""))
        assert "LIBGL_DRIVERS_PATH" not in options["env"]

    def test_webgl_off_keeps_the_hosts_driver(self, tmp_path):
        options, lib, _ = self.launch(tmp_path, LLVMPIPE, block_webgl=True)
        assert lib not in str(options["env"].get("LD_LIBRARY_PATH", ""))
