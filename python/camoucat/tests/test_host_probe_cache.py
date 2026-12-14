"""The host probe's reading outlives the process on Linux, until the build or
the host's GL stack changes.

The probe launches the browser once to read the host's GPU and WebGL limits
(host_rendering._probe_host), and a host rendering in software is probed twice
(once to learn it is llvmpipe, once more on the bundled llvmpipe), about 9 s
before every first launch in a process. Readings are kept on disk, keyed by the
probe's own key, and used only while a fingerprint of the build and of the
host's GL stack is unchanged and the reading is younger than a day.

Run with:
    cd python && python -m pytest camoufox/tests/test_host_probe_cache.py -v
"""

import json
import os

import pytest

# The Linux path reads os.uname, which Windows lacks; it runs only on Linux.
linux_path = pytest.mark.skipif(not hasattr(os, "uname"), reason="the saved readings are Linux's")

from camoucore.camoucat import host_rendering
from camoucore.camoucat.host_rendering import PROBE_CACHE_ENV, PROBE_CACHE_TTL_S, host_gpu, host_webgl

READING = {"gpu": ["Mesa", "llvmpipe, or similar"], "webgl": {"webGl": None, "webGl2": None}}


@pytest.fixture
def build(tmp_path):
    """A browser build: its executable and the files the fingerprint reads."""
    directory = tmp_path / "build"
    directory.mkdir()
    exe = directory / "camoufox-bin"
    exe.write_bytes(b"\x7fELF")
    (directory / "application.ini").write_text("[App]\nBuildID=1\n")
    (directory / "capabilities.json").write_text("{}")
    return exe


@pytest.fixture
def probes(monkeypatch, tmp_path):
    """Every browser launch the probe makes; each test starts with nothing in
    memory, as a new process does, and a cache directory of its own."""
    reads = []
    monkeypatch.setenv(PROBE_CACHE_ENV, str(tmp_path / "cache"))
    monkeypatch.setattr(host_rendering, "_PROBED", {})
    monkeypatch.setattr(host_rendering.sys, "platform", "linux")
    monkeypatch.setattr(host_rendering, "_probe_host", lambda *args: reads.append(args) or json.loads(json.dumps(READING)))
    return reads


def new_process(monkeypatch):
    monkeypatch.setattr(host_rendering, "_PROBED", {})


@linux_path
def test_a_new_process_reads_the_saved_reading(monkeypatch, build, probes):
    assert host_gpu(str(build), True, {}, {}) == tuple(READING["gpu"])
    new_process(monkeypatch)
    assert host_gpu(str(build), True, {}, {}) == tuple(READING["gpu"])
    assert host_webgl(str(build), True, {}, {}) == READING["webgl"]
    assert len(probes) == 1


@linux_path
def test_each_probe_key_is_saved_apart(monkeypatch, build, probes):
    """The bundled llvmpipe's environment is another key: both readings are kept."""
    bundle = {"LD_LIBRARY_PATH": str(build.parent / "mesa" / "lib")}
    for _ in range(2):
        new_process(monkeypatch)
        host_gpu(str(build), True, {}, {})
        host_gpu(str(build), True, bundle, {})
    assert len(probes) == 2


@linux_path
def test_each_render_node_is_saved_apart(monkeypatch, build, probes):
    """A headless launch draws on the card CAMOU_HEADLESS_RENDER_NODE names, so
    two cards are two readings, on disk as in memory: a saved reading keyed
    without the node answered for the other card."""
    nodes = [{"CAMOU_HEADLESS_RENDER_NODE": f"/dev/dri/renderD{n}"} for n in (128, 129)]
    for _ in range(2):
        new_process(monkeypatch)
        for node in nodes:
            host_gpu(str(build), True, node, {})
    assert [dict(args[2]) for args in probes] == nodes


@linux_path
def test_a_changed_build_is_probed_again(monkeypatch, build, probes):
    host_gpu(str(build), True, {}, {})
    new_process(monkeypatch)
    build.write_bytes(b"\x7fELF, rebuilt")
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 2


@linux_path
def test_a_changed_bundled_driver_is_probed_again(monkeypatch, build, probes):
    lib = build.parent / "mesa" / "lib"
    (lib / "dri").mkdir(parents=True)
    (lib / "libEGL.so.1").write_bytes(b"one")
    (lib / "dri" / "libdril_dri.so").write_bytes(b"one")
    env = {"LD_LIBRARY_PATH": str(lib), "LIBGL_DRIVERS_PATH": str(lib / "dri")}
    host_gpu(str(build), True, env, {})
    new_process(monkeypatch)
    (lib / "dri" / "libdril_dri.so").write_bytes(b"two, longer")
    host_gpu(str(build), True, env, {})
    assert len(probes) == 2


@linux_path
def test_a_changed_host_gl_stack_is_probed_again(monkeypatch, build, probes):
    """A driver installed or updated, another GPU node, or a reboot."""
    host = {"boot": "a"}
    monkeypatch.setattr(host_rendering, "_host_gl_fingerprint", lambda: dict(host))
    host_gpu(str(build), True, {}, {})
    new_process(monkeypatch)
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 1
    host["boot"] = "b"
    new_process(monkeypatch)
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 2


@linux_path
def test_the_host_fingerprint_reads_the_gl_stack():
    fingerprint = host_rendering._host_gl_fingerprint()
    assert set(fingerprint) == {"kernel", "boot", "ldcache", "dri", "nvidia", "gl"}


@linux_path
def test_a_reading_older_than_a_day_is_probed_again(monkeypatch, build, probes):
    now = [1_000_000.0]
    monkeypatch.setattr(host_rendering.time, "time", lambda: now[0])
    host_gpu(str(build), True, {}, {})
    now[0] += PROBE_CACHE_TTL_S - 1
    new_process(monkeypatch)
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 1
    now[0] += 2
    new_process(monkeypatch)
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 2


@linux_path
def test_an_unreadable_entry_is_probed_again(monkeypatch, tmp_path, build, probes):
    host_gpu(str(build), True, {}, {})
    (entry,) = (tmp_path / "cache").iterdir()
    entry.write_text("{not json")
    new_process(monkeypatch)
    assert host_gpu(str(build), True, {}, {}) == tuple(READING["gpu"])
    assert len(probes) == 2


@linux_path
def test_a_failed_probe_saves_nothing(monkeypatch, tmp_path, build, probes):
    def fail(*args):
        raise RuntimeError("no display")

    monkeypatch.setattr(host_rendering, "_probe_host", fail)
    with pytest.raises(RuntimeError):
        host_gpu(str(build), True, {}, {})
    assert not (tmp_path / "cache").exists() or not list((tmp_path / "cache").iterdir())


@linux_path
def test_an_unwritable_cache_still_launches(monkeypatch, tmp_path, build, probes):
    blocker = tmp_path / "file"
    blocker.write_text("")
    monkeypatch.setenv(PROBE_CACHE_ENV, str(blocker / "cache"))
    assert host_gpu(str(build), True, {}, {}) == tuple(READING["gpu"])


@linux_path
def test_zero_keeps_readings_in_memory_only(monkeypatch, tmp_path, build, probes):
    monkeypatch.setenv(PROBE_CACHE_ENV, "0")
    host_gpu(str(build), True, {}, {})
    new_process(monkeypatch)
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 2


@pytest.mark.parametrize("platform", ["win32", "darwin"])
def test_other_oses_keep_readings_in_memory_only(monkeypatch, tmp_path, build, probes, platform):
    """No cheap signal there says the GPU driver changed, and a stale reading
    would claim limits the host no longer honours."""
    monkeypatch.setattr(host_rendering.sys, "platform", platform)
    host_gpu(str(build), True, {}, {})
    new_process(monkeypatch)
    host_gpu(str(build), True, {}, {})
    assert len(probes) == 2
    assert not (tmp_path / "cache").exists()


@linux_path
def test_a_variable_that_cannot_choose_the_device_still_finds_the_reading(monkeypatch, build, probes):
    """systemd gives every service start its own INVOCATION_ID: a reading kept
    under it would never be found again."""
    host_gpu(str(build), True, {"DISPLAY": ":99", "INVOCATION_ID": "1"}, {})
    new_process(monkeypatch)
    host_gpu(str(build), True, {"DISPLAY": ":99", "INVOCATION_ID": "2"}, {})
    assert len(probes) == 1


@linux_path
@pytest.mark.parametrize("name", ["DISPLAY", "LD_LIBRARY_PATH", "GALLIUM_DRIVER", "__GLX_VENDOR_LIBRARY_NAME", "MOZ_ENABLE_WAYLAND"])
def test_a_variable_that_can_choose_the_device_is_probed_again(monkeypatch, build, probes, name):
    host_gpu(str(build), True, {name: "a"}, {})
    new_process(monkeypatch)
    host_gpu(str(build), True, {name: "b"}, {})
    assert len(probes) == 2


@linux_path
def test_the_saved_reading_holds_no_other_environment_value(monkeypatch, tmp_path, build, probes):
    host_gpu(str(build), True, {"DISPLAY": ":99", "PROXY_PASSWORD": "hunter2"}, {})
    (entry,) = (tmp_path / "cache").iterdir()
    saved = entry.read_text()
    assert ":99" in saved
    assert "hunter2" not in saved and "PROXY_PASSWORD" not in saved


def test_the_probe_cache_folder_is_read_under_the_old_name(monkeypatch, tmp_path):
    """CAMOUFOX_HOST_PROBE_CACHE still works when CAMOUCAT_HOST_PROBE_CACHE is unset."""
    from camoucore.camoucat import host_rendering

    monkeypatch.setattr(host_rendering.sys, 'platform', 'linux')
    monkeypatch.delenv('CAMOUCAT_HOST_PROBE_CACHE', raising=False)
    monkeypatch.setenv('CAMOUFOX_HOST_PROBE_CACHE', str(tmp_path))
    assert host_rendering._probe_cache_dir() == tmp_path
