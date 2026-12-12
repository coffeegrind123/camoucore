"""Camoucat was Camoufox: a CAMOUFOX_<key> variable still works when the
CAMOUCAT_<key> one is not set (Product.getenv; RELEASING.md, "A launcher's old
name"). Machines that drive this fork set the old names, so every launcher
variable is read through getenv, never by the new name alone."""

from pathlib import Path

from camoucore import FIREFOX, Product
from camoucore.launcher.gpudisplay import GpuDevice, VirtualGpu
from camoucore.launcher.host_rendering import probe_timeout

CAT = Product('camoucat', 'Camoucat', FIREFOX, package=Path('/nonexistent/camoucat'), aliases=('camoufox',))
GPUS = [
    GpuDevice('0000:01:00.0', '/dev/dri/renderD128', None, '0x10de', '0x2c02', 'nvidia'),
    GpuDevice('0000:02:00.0', '/dev/dri/renderD129', None, '0x1002', '0x744c', 'amdgpu'),
]


def test_the_probe_timeout_reads_the_old_name(monkeypatch):
    monkeypatch.delenv('CAMOUCAT_GPU_PROBE_TIMEOUT_S', raising=False)
    monkeypatch.setenv('CAMOUFOX_GPU_PROBE_TIMEOUT_S', '7')
    assert probe_timeout(CAT) == 7.0


def test_the_new_name_wins_over_the_old(monkeypatch):
    monkeypatch.setenv('CAMOUFOX_GPU_PROBE_TIMEOUT_S', '7')
    monkeypatch.setenv('CAMOUCAT_GPU_PROBE_TIMEOUT_S', '9')
    assert probe_timeout(CAT) == 9.0


def test_the_virtual_gpu_is_chosen_by_the_old_name(monkeypatch):
    monkeypatch.delenv('CAMOUCAT_GPU', raising=False)
    monkeypatch.setenv('CAMOUFOX_GPU', 'amd')
    assert VirtualGpu(CAT, {}).select_gpu(gpus=GPUS) == GPUS[1]
