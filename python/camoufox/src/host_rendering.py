"""What this machine renders, and covering it when the identity claims another machine.

A page can draw a canvas or a WebGL scene and read the pixels back, and those
pixels come from the real OS, driver and GPU whatever the identity claims. On
the host's own OS the identity claims the GPU the host renders with, so the
pixels agree with it. An identity on another OS, or naming another GPU,
cannot agree, so its canvas readback is replaced with random data, as
privacy.resistFingerprinting does in LibreWolf, Tor Browser and Mullvad
Browser. Stock Firefox does not do that.
WebGPU hands the page the host's adapter, so the identity gets it only when it
claims the host's GPU.
"""

import itertools
import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Tuple

from .fingerprints import is_software_renderer
from .gpudisplay import GPU_PREFS
from .pkgman import LAUNCHER_CONSTANTS, build_file

BASELINE_OVERRIDES_PREF = 'privacy.baselineFingerprintingProtection.overrides'

# The canvas targets privacy.resistFingerprinting turns on, and only those:
# readback without the site's permission returns random data.
CANVAS_PLACEHOLDER_TARGETS = (
    '+CanvasImageExtractionPrompt',
    '+CanvasExtractionBeforeUserInputIsBlocked',
    '+CanvasExtractionFromThirdPartiesIsBlocked',
)

# The downloadable blocklist's pref for WebGPU and its nsIGfxInfo statuses
# (widget/GfxInfoFeatureStatusDefs.inc). A blocked device resolves
# requestAdapter() to null, as on a machine whose GPU Firefox blocks.
WEBGPU_BLOCKLIST_PREF = 'gfx.blacklist.webgpu'
FEATURE_STATUS_OK = 1
FEATURE_BLOCKED_DEVICE = 4

# GPUAdapter.limits of stock Firefox 152.0.4 on Windows (wgpu's D3D12 backend),
# measured 2026-09-24 on an RTX 4090. The same GPU driven from a Linux host
# reports 14 of them differently (maxBindingsPerBindGroup 1000000,
# minUniformBufferOffsetAlignment 32, ...), each one property read away;
# webgpu-limits-spoofing.patch reports these instead (webGpu:limits).
WINDOWS_WEBGPU_LIMITS: Dict[str, int] = LAUNCHER_CONSTANTS['windowsWebGpuLimits']

# Firefox reports the renderer through SanitizeRenderer.cpp, which keeps a
# vendor only for strings it recognises: Mesa's d3d12 driver under WSL says
# "D3D12 (NVIDIA GeForce RTX 4090)", and Firefox reports "Generic Renderer"
# for it. With the pref off it reports the driver's own string.
SANITIZE_RENDERER_PREF = 'webgl.sanitize-unmasked-renderer'

# The GPU vendors a renderer or vendor string can name, as Firefox reports them
# on each OS ("ANGLE (NVIDIA, ...)", "GeForce GTX 980, or similar", "Intel
# Inc.", "ATI Technologies Inc.") and as drivers do ("D3D12 (AMD Radeon RX
# 6800)", "Mesa Intel(R) UHD Graphics 620 (KBL GT2)").
_GPU_FAMILIES = (
    ('NVIDIA', re.compile(r'NVIDIA|GeForce|Quadro|nouveau')),
    ('AMD', re.compile(r'\bAMD\b|\bATI\b|Radeon|FirePro|Advanced Micro Devices')),
    ('Intel', re.compile(r'Intel')),
    ('Apple', re.compile(r'\bApple\b')),
)

# What the launcher itself adds to the browser's environment; none of it
# changes which device Firefox renders on.
_LAUNCHER_ENV = ('CAMOU_', 'FONTCONFIG_FILE')

Gpu = Tuple[str, str]

# A display that accepts TCP but never completes the X handshake leaves Firefox's
# GL initialization inside getContext() forever, which used to block every launch.
HOST_GPU_PROBE_TIMEOUT_S = 30.0

# The probe's browser claims Windows: camoufox-free exposes
# WEBGL_provoking_vertex under a Windows or macOS identity wherever the GL backs
# it (webgl-validate-claimed-limits.patch), and every recorded Windows and macOS
# device lists it, so the reading has to show whether this host can. Only the
# platform is claimed: no WebGL tables, so no limit is clamped, and the GPU and
# limits read are the host's. A Linux identity never lists the extension.
PROBE_IDENTITY = {'CAMOU_CONFIG_1': '{"navigator.platform": "Win32"}'}

# Reads the GPU, and per context the limits webgl.HOST_LIMITS lists and the
# extensions, into the page's own document as JSON. It runs as a page script:
# ranges and viewport dims are typed arrays, which Juggler's isolated world
# cannot read through Xrays ("Accessing TypedArray data over Xrays is slow, and
# forbidden"). %s is the JSON list of GLenums.
_READ_HOST = """(() => {
    const pnames = %s;
    const read = (kind) => {
        const gl = document.createElement('canvas').getContext(kind);
        if (!gl) return null;
        const parameters = {};
        for (const pname of pnames) {
            const value = gl.getParameter(pname);
            gl.getError();
            if (typeof value === 'number') parameters[pname] = value;
            else if (value && typeof value.length === 'number') parameters[pname] = Array.from(value);
        }
        return {parameters, supportedExtensions: gl.getSupportedExtensions() || []};
    };
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    document.documentElement.dataset.camouHost = JSON.stringify({
        gpu: info
            ? [gl.getParameter(info.UNMASKED_VENDOR_WEBGL), gl.getParameter(info.UNMASKED_RENDERER_WEBGL)]
            : null,
        webgl: info ? {webGl: read('webgl'), webGl2: read('webgl2')} : null,
    });
})()"""


def read_host_script() -> str:
    """_READ_HOST for the limits the WebGL draw checks."""
    # Not at the top: camoufox.webgl imports this module.
    from .webgl import HOST_LIMITS

    return _READ_HOST % json.dumps(sorted(HOST_LIMITS))


def add_canvas_placeholder(prefs: Dict[str, Any]) -> None:
    """Turn on the canvas placeholder, keeping any baseline overrides already set."""
    overrides = [o for o in str(prefs.get(BASELINE_OVERRIDES_PREF) or '').split(',') if o]
    prefs[BASELINE_OVERRIDES_PREF] = ','.join(overrides + list(CANVAS_PLACEHOLDER_TARGETS))


def has_canvas_placeholder(prefs: Mapping[str, Any]) -> bool:
    return CANVAS_PLACEHOLDER_TARGETS[0] in str(prefs.get(BASELINE_OVERRIDES_PREF) or '')


def set_webgpu(
    prefs: Dict[str, Any], target_os: str, gpu: Gpu, host: Optional[Gpu], gpu_passthrough: bool = False
) -> None:
    """Expose navigator.gpu where Firefox on the claimed device has it, with the
    host's adapter only when `gpu` is the host's hardware GPU, or when the
    launch passes the host's GPU through (gpu_passthrough).

    Firefox enables WebGPU on Windows and on Apple Silicon Macs only
    (dom.webgpu.enabled in StaticPrefList.yaml). Any other adapter would
    contradict the claimed GPU, so requestAdapter() returns null, as Windows
    Firefox does on the Microsoft Basic Render Driver. The status is written
    either way, because a persistent profile saves it and the next startup
    reads it. Prefs the caller set are kept.
    """
    enabled = prefs.setdefault('dom.webgpu.enabled', target_os == 'win' or (target_os == 'mac' and gpu[0] == 'Apple'))
    # The rest of the surface as the claimed OS's build has it, whichever host
    # runs the browser and whether or not an adapter is passed through: Firefox
    # 159 exposes navigator.gpu in service workers wherever WebGPU is on, and
    # GPUDevice.importExternalTexture on Windows and macOS only
    # (StaticPrefList.yaml). Off Windows a Windows identity lacked both.
    prefs.setdefault('dom.webgpu.service-workers.enabled', bool(enabled))
    prefs.setdefault('dom.webgpu.external-texture.enabled', target_os in ('win', 'mac'))
    if enabled:
        own_adapter = gpu_passthrough or (renders_on_hardware(host) and gpu == host)
        prefs.setdefault(WEBGPU_BLOCKLIST_PREF, FEATURE_STATUS_OK if own_adapter else FEATURE_BLOCKED_DEVICE)


def host_gpu(
    executable_path: str, headless: bool, env: Mapping[str, Any], prefs: Mapping[str, Any], raw: bool = False
) -> Optional[Gpu]:
    """The (vendor, renderer) this machine's Firefox reports, or None without WebGL.

    Read from the binary about to launch, with no identity applied, under the
    same display and the same rendering prefs: headless, Xvfb, a GPU display
    and a real display can each render on a different device. The strings are
    the ones Firefox sanitizes itself, or with `raw` the driver's own renderer
    string (SANITIZE_RENDERER_PREF).
    """
    probe_prefs = {k: prefs[k] for k in GPU_PREFS if k in prefs}
    # The pref travels with the others: to the child that probes, and into the
    # cache key, so a raw and a sanitized reading never answer for each other.
    if raw:
        probe_prefs[SANITIZE_RENDERER_PREF] = False
    gpu = _host_probe(*_probe_key(executable_path, headless, env, probe_prefs))['gpu']
    return (gpu[0], gpu[1]) if gpu else None


def host_webgl(
    executable_path: str, headless: bool, env: Mapping[str, Any], prefs: Mapping[str, Any]
) -> Optional[Dict[str, Any]]:
    """What this machine's WebGL honours, per context ('webGl', 'webGl2'): the
    limits webgl.HOST_LIMITS lists as {'parameters': {GLenum: value},
    'supportedExtensions': [...]}, or None for a context it cannot make. None
    without WebGL.

    Read by the same launch as host_gpu, under the same display and rendering
    prefs, and cached with it: a page's allocations and draws are validated
    against these whatever the identity claims (webgl.refused_limits).
    """
    probe_prefs = {k: prefs[k] for k in GPU_PREFS if k in prefs}
    reading = _host_probe(*_probe_key(executable_path, headless, env, probe_prefs))['webgl']
    emulated = emulated_above_host(executable_path)
    if reading is None or not emulated:
        return reading
    return {
        ctx: {**on_host, 'emulatedAboveHost': list(emulated)} if on_host else on_host
        for ctx, on_host in reading.items()
    }


def emulated_above_host(executable_path: str) -> Tuple[str, ...]:
    """The WebGL limits this build answers above the host as the claimed device
    does, from "webglEmulatedLimits" in the capabilities.json it ships:
    camoufox-free's webgl-validate-emulated-limits.patch lists MAX_SAMPLES (a
    request past the host's count is allocated at it and read back as the
    claimed device's). A claim above the host there is no refusal
    (webgl.refused_limits). Only limits bounded from above count; a build
    without the file emulates none.
    """
    # Not at the top: webgl imports this module.
    from .webgl import HOST_LIMITS, Bound

    try:
        with open(build_file(executable_path, 'capabilities.json'), 'rb') as f:
            capabilities = json.loads(f.read())
    except (FileNotFoundError, NotADirectoryError, ValueError):
        return ()
    names = capabilities.get('webglEmulatedLimits') if isinstance(capabilities, dict) else None
    if not isinstance(names, list):
        return ()
    bounded_above = {name for name, bound in HOST_LIMITS.values() if bound is Bound.MAX}
    return tuple(name for name in names if name in bounded_above)


def _probe_key(
    executable_path: str, headless: bool, env: Mapping[str, Any], probe_prefs: Mapping[str, Any]
) -> Tuple[str, bool, Tuple[Tuple[str, str], ...], Tuple[Tuple[str, Any], ...]]:
    return (
        str(executable_path),
        bool(headless),
        tuple(sorted((k, str(v)) for k, v in env.items() if not k.startswith(_LAUNCHER_ENV))),
        tuple(sorted(probe_prefs.items())),
    )


_PROBED: Dict[Tuple[Any, ...], Dict[str, Any]] = {}

# Each environment that loads the build's bundled llvmpipe, and the one the
# host's own driver renders under (utils.with_bundled_software_gl), keyed as
# the probe keys an environment: a context reads the launch's final one, which
# by then holds the identity too.
_HOST_DRIVER_ENVS: Dict[Tuple[Tuple[str, str], ...], Dict[str, Any]] = {}


def remember_host_driver_env(bundled: Mapping[str, Any], host_driver: Mapping[str, Any]) -> None:
    """Record that `bundled` loads the bundled llvmpipe in place of the host
    driver `host_driver` renders on."""
    _HOST_DRIVER_ENVS[_probe_key('', False, bundled, {})[2]] = dict(host_driver)


def host_driver_env_of(env: Mapping[str, Any]) -> Optional[Dict[str, Any]]:
    """The environment the host's own driver renders under, when `env` loads
    the bundled llvmpipe instead (remember_host_driver_env); None otherwise."""
    return _HOST_DRIVER_ENVS.get(_probe_key('', False, env, {})[2])
# Numbers each probe's own DEBUG_FILE, so a second probe in one process
# (raw and sanitized) does not truncate the first one's log.
_PROBE_LOGS = itertools.count(1)


def _host_probe(
    executable_path: str,
    headless: bool,
    env: Tuple[Tuple[str, str], ...],
    prefs: Tuple[Tuple[str, Any], ...],
) -> Dict[str, Any]:
    """The probe's reading, {'gpu': [vendor, renderer] or None, 'webgl': ...}, once per key."""
    key = (executable_path, headless, env, prefs)
    if key not in _PROBED:
        _PROBED[key] = _probe_host(executable_path, headless, env, prefs)
    return _PROBED[key]


def _probe_host(
    executable_path: str,
    headless: bool,
    env: Tuple[Tuple[str, str], ...],
    prefs: Tuple[Tuple[str, Any], ...],
) -> Dict[str, Any]:
    # The probe runs in its own interpreter: the sync API refuses to start
    # inside a running asyncio loop, which is where AsyncCamoufox calls
    # launch_options from, and a hung probe has to be stoppable, which a thread
    # is not. Terminating the child closes its pipe to the Playwright driver,
    # which then shuts the browser down. The child imports this same package:
    # PYTHONPATH names the directory holding camoucore when it is installed
    # there; an editable install maps it in the child's interpreter as here.
    child_env = dict(os.environ)
    # The child's Playwright driver opens DEBUG_FILE for writing as the
    # caller's driver already did, so in one file they write over each other's
    # lines. The probe logs to its own file beside the caller's.
    if child_env.get('DEBUG_FILE'):
        log = Path(child_env['DEBUG_FILE'])
        child_env['DEBUG_FILE'] = str(log.with_name(f'{log.stem}.host-gpu-probe-{next(_PROBE_LOGS)}{log.suffix}'))
    holder = Path(__file__).resolve().parents[2]
    if (holder / 'camoucore').is_dir():
        child_env['PYTHONPATH'] = os.pathsep.join(filter(None, (str(holder), child_env.get('PYTHONPATH'))))
    child = subprocess.Popen(
        [sys.executable, '-m', 'camoucore.camoufox.host_rendering'],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=child_env,
        text=True,
    )
    request = json.dumps({
        'executable_path': executable_path,
        'headless': headless,
        'env': dict(env),
        'prefs': dict(prefs),
    })
    try:
        out, err = child.communicate(request, timeout=HOST_GPU_PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired:
        child.terminate()
        child.communicate()
        display = dict(env).get('DISPLAY')
        context = f' (DISPLAY={display})' if display else ''
        raise TimeoutError(
            f'Host GPU probe timed out after {HOST_GPU_PROBE_TIMEOUT_S:g} s '
            f'while launching {executable_path}{context}. The browser did not '
            'answer the WebGL probe; check that the display accepts X connections.'
        ) from None
    if child.returncode != 0:
        raise RuntimeError(f'Host GPU probe failed while launching {executable_path}:\n{err.strip()}')
    return json.loads(out)


def _read_host(
    executable_path: str,
    headless: bool,
    env: Dict[str, str],
    prefs: Dict[str, Any],
) -> Dict[str, Any]:
    """Launch the binary once and read its WebGL vendor, renderer and limits."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as playwright:
        browser = playwright.firefox.launch(
            executable_path=executable_path,
            headless=headless,
            env={**env, **PROBE_IDENTITY},
            # The launch forces WebGL on, which can choose another device.
            firefox_user_prefs={**prefs, 'webgl.force-enabled': True},
        )
        try:
            page = browser.new_page()
            page.set_content('<!DOCTYPE html><html><body></body></html>')
            page.add_script_tag(content=read_host_script())
            return json.loads(page.evaluate('document.documentElement.dataset.camouHost'))
        finally:
            browser.close()


def renders_on_hardware(gpu: Optional[Gpu]) -> bool:
    """Whether the host's canvas and WebGL come from a GPU, not a software rasterizer."""
    return gpu is not None and not is_software_renderer(gpu[1])


def gpu_family(gpu: Gpu) -> Optional[str]:
    """The vendor that made `gpu` (NVIDIA, AMD, Intel or Apple), or None.

    The renderer names the device and is read first: Linux Firefox can report
    an NVIDIA or AMD GPU under the "Mesa" vendor, and Mesa's d3d12 driver
    reports every GPU under "Microsoft Corporation". The first vendor the
    renderer names wins, as in "ANGLE (Intel, Intel(R) HD Graphics ...)".
    """
    for text in (gpu[1], gpu[0]):
        named = [(match.start(), family) for family, pattern in _GPU_FAMILIES if (match := pattern.search(text or ''))]
        if named:
            return min(named)[1]
    return None


if __name__ == '__main__':
    # _host_probe's child: reads its request from stdin, writes the reading as JSON.
    request = json.load(sys.stdin)
    json.dump(_read_host(**request), sys.stdout)
