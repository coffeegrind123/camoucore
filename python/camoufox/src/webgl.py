"""WebGL identities, drawn from the Firefox devices fpgen has recorded.

Everything a page can read from WebGL -- vendor, renderer, context attributes,
extensions, parameters and shader precisions, for WebGL1 and WebGL2 -- comes
from one recorded device. fpgen's `webgl` node is conditioned on the GPU, and
`webgl2` on the GPU and the `webgl` chosen for it, so a WebGL2 limit never
contradicts its WebGL1 counterpart.

Every draw takes one `random.Random`, in a fixed order (GPU, then webgl, then
webgl2), so a seeded identity always presents the same device.
"""

from enum import Enum
from functools import lru_cache
from random import Random
from typing import Any, Callable, Dict, FrozenSet, List, Mapping, Optional, Sequence, Tuple

import orjson

from ._warnings import WARNINGS_DATA, LeakWarning
from .coherence import gpu_fits_cpu, gpu_fits_machine, gpu_fits_os
from .fingerprints import _FPGEN_OS, _generator, gpu_screen_is_plausible, is_software_renderer
from .host_rendering import gpu_family
from camoucore.fpgen_model import load_fpgen

# Extensions a release Firefox never exposes (draft extensions behind
# webgl.enable-draft-extensions, or mobile-only): fpgen's corpus carries some
# of them, and a spoofed list that names one is a tell on its own. Measured on
# stock Firefox 152.0.4 on real Windows 11 (ANGLE D3D11) 2026-09-16: none of
# these four are exposed. WEBGL_provoking_vertex is NOT in this set: stock
# Firefox on Apple GPUs and on Windows does expose it. EXT_texture_norm16 left
# draft in Firefox 159; where it is exposed, _TEXTURE_NORM16 adds it back.
_NEVER_EXPOSED_EXTENSIONS = frozenset(
    {
        'WEBGL_multi_draw',
        'WEBGL_clip_cull_distance',
        'EXT_texture_norm16',
        'WEBGL_compressed_texture_etc1',
    }
)

# OVR_multiview2 is a RELEASE extension whose availability depends on the
# graphics backend. On Windows, Firefox renders WebGL through ANGLE's D3D11
# backend, which implements multiview on every D3D11 GPU: stock 152.0.4 on a
# Windows 11 host exposes it on WebGL2 (MAX_VIEWS_OVR=4, headless and headed),
# and fpgen records it on ~99% of Windows WebGL2 devices -- filtering it there
# was a leak. On Linux it depends on the host GL driver (stock on an NVIDIA box
# does not expose it), and ClientWebGLContext::IsSupported answers from the
# spoofed list without asking the host, so a Linux identity could advertise an
# extension the GPU cannot back; it stays filtered off Windows.
_HOST_DEPENDENT_EXTENSIONS = frozenset({'OVR_multiview2'})

# Extensions the claimed OS's backend exposes on every GPU in Firefox 156,
# which fpgen's Firefox 146 records lack. ANGLE sets depthClampEXT
# unconditionally on D3D11 (renderer11_utils.cpp); 146's ANGLE did not.
_BACKEND_EXTENSIONS = {'win': ('EXT_depth_clamp',)}

# Firefox 158 (bug 1854003) exposes EXT_polygon_offset_clamp wherever the GL
# backend clamps polygon offsets: ANGLE's D3D11 backend from feature level 10_0,
# which WebGL2 needs, and Linux desktop GL drivers (ARB_polygon_offset_clamp,
# core in GL 4.6), whose recordings have EXT_depth_clamp. macOS release builds
# run WebGL on CGL's GL 4.1, which lacks it.
_POLYGON_OFFSET_CLAMP = 'EXT_polygon_offset_clamp'

# Firefox 159 (bug 1735401) exposes EXT_texture_norm16 on WebGL2 wherever the
# GL has 16-bit normalized textures, core in desktop GL 3.1: every WebGL2
# context on macOS (CGL's GL 4.1) and x86_64 Linux (desktop GL). On Windows,
# ANGLE derives it from 16-bit normalized format support (Caps.cpp
# DetermineTextureNorm16Support), which D3D11 feature level 10_0, the minimum
# for WebGL2, requires: stock 159.0 on a GeForce GTX 980 (ANGLE D3D11) lists it
# on WebGL2 and not WebGL1.
_TEXTURE_NORM16 = 'EXT_texture_norm16'
_TEXTURE_NORM16_OSES = ('mac', 'lin', 'win')

# Firefox 159 adds EXT_clip_control (core in GL 4.5) and
# EXT_texture_mirror_clamp_to_edge (core in GL 4.4) to WebGL1 and WebGL2. ANGLE's
# D3D11 backend sets clipControlEXT from feature level 10_0, which WebGL2 needs,
# and textureMirrorClampToEdgeEXT on every device (renderer11_utils.cpp). Linux
# desktop GL drivers, whose recordings have EXT_depth_clamp, expose both. CGL's
# GL 4.1 on macOS has neither.
_CLIP_CONTROL = 'EXT_clip_control'
_TEXTURE_MIRROR_CLAMP_TO_EDGE = 'EXT_texture_mirror_clamp_to_edge'

# Firefox 159 caps this at 64 KiB (WebGL2ContextState.cpp, kMaxUniformBlockSize);
# fpgen recorded the drivers' own limit, up to 4 GiB.
_MAX_UNIFORM_BLOCK_SIZE = '35376'
_MAX_UNIFORM_BLOCK_SIZE_CAP = 64 * 1024

# What Firefox reports under privacy.resistFingerprinting. A Camoufox identity
# presents none of RFP's other changes (UTC, rounded windows), so "Mozilla"
# beside them names a browser that does not exist.
_RFP_RENDERER = 'Mozilla'


class Bound(Enum):
    """Which way a claimed WebGL limit must sit against the host's."""

    # A maximum: the claim may not exceed the host's (each element of an array).
    MAX = 'max'
    # A minimum or an alignment: the claim may not be below the host's.
    MIN = 'min'
    # [low, high]: the claimed range must lie inside the host's.
    RANGE = 'range'


# The limits a page can test by allocating, linking or drawing at the claimed
# value: the getters return the identity's, but every call is validated
# against the host's GL (webgl-spoofing.patch spoofs only getParameter). A
# claim the host cannot honour fails with INVALID_VALUE, a link error or a
# clamp where the claimed device succeeds (camoucore#12). Hints a driver need
# not enforce (MAX_ELEMENTS_VERTICES/INDICES, MAX_ELEMENT_INDEX,
# MAX_SERVER_WAIT_TIMEOUT) and current state (masks, bit depths) are left out.
# Keyed by GLenum, as the `*:parameters` config keys are.
HOST_LIMITS: Dict[int, Tuple[str, Bound]] = {
    0x0D33: ('MAX_TEXTURE_SIZE', Bound.MAX),
    0x0D3A: ('MAX_VIEWPORT_DIMS', Bound.MAX),
    0x84E8: ('MAX_RENDERBUFFER_SIZE', Bound.MAX),
    0x851C: ('MAX_CUBE_MAP_TEXTURE_SIZE', Bound.MAX),
    0x8869: ('MAX_VERTEX_ATTRIBS', Bound.MAX),
    0x8872: ('MAX_TEXTURE_IMAGE_UNITS', Bound.MAX),
    0x8B4C: ('MAX_VERTEX_TEXTURE_IMAGE_UNITS', Bound.MAX),
    0x8B4D: ('MAX_COMBINED_TEXTURE_IMAGE_UNITS', Bound.MAX),
    0x8DFB: ('MAX_VERTEX_UNIFORM_VECTORS', Bound.MAX),
    0x8DFC: ('MAX_VARYING_VECTORS', Bound.MAX),
    0x8DFD: ('MAX_FRAGMENT_UNIFORM_VECTORS', Bound.MAX),
    0x846D: ('ALIASED_POINT_SIZE_RANGE', Bound.RANGE),
    0x846E: ('ALIASED_LINE_WIDTH_RANGE', Bound.RANGE),
    0x8073: ('MAX_3D_TEXTURE_SIZE', Bound.MAX),
    0x88FF: ('MAX_ARRAY_TEXTURE_LAYERS', Bound.MAX),
    0x84FD: ('MAX_TEXTURE_LOD_BIAS', Bound.MAX),
    0x8D57: ('MAX_SAMPLES', Bound.MAX),
    0x8CDF: ('MAX_COLOR_ATTACHMENTS', Bound.MAX),
    0x8824: ('MAX_DRAW_BUFFERS', Bound.MAX),
    0x8A2B: ('MAX_VERTEX_UNIFORM_BLOCKS', Bound.MAX),
    0x8A2D: ('MAX_FRAGMENT_UNIFORM_BLOCKS', Bound.MAX),
    0x8A2E: ('MAX_COMBINED_UNIFORM_BLOCKS', Bound.MAX),
    0x8A2F: ('MAX_UNIFORM_BUFFER_BINDINGS', Bound.MAX),
    0x8A30: ('MAX_UNIFORM_BLOCK_SIZE', Bound.MAX),
    0x8A31: ('MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS', Bound.MAX),
    0x8A33: ('MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS', Bound.MAX),
    0x8B49: ('MAX_FRAGMENT_UNIFORM_COMPONENTS', Bound.MAX),
    0x8B4A: ('MAX_VERTEX_UNIFORM_COMPONENTS', Bound.MAX),
    0x8B4B: ('MAX_VARYING_COMPONENTS', Bound.MAX),
    0x9122: ('MAX_VERTEX_OUTPUT_COMPONENTS', Bound.MAX),
    0x9125: ('MAX_FRAGMENT_INPUT_COMPONENTS', Bound.MAX),
    0x8C80: ('MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS', Bound.MAX),
    0x8C8A: ('MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS', Bound.MAX),
    0x8C8B: ('MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS', Bound.MAX),
    0x8905: ('MAX_PROGRAM_TEXEL_OFFSET', Bound.MAX),
    0x8904: ('MIN_PROGRAM_TEXEL_OFFSET', Bound.MIN),
    # A buffer bound at a multiple of the claimed alignment must be a multiple
    # of the host's: both are powers of two, so the claim may not be smaller.
    0x8A34: ('UNIFORM_BUFFER_OFFSET_ALIGNMENT', Bound.MIN),
}

# The config prefix of each WebGL context, as the host probe reports them.
WEBGL_CONTEXTS = ('webGl', 'webGl2')

# What the host probe reports per context: {'parameters': {GLenum string:
# value}, 'supportedExtensions': [...]}, or None for a context it cannot make.
HostWebGl = Mapping[str, Optional[Mapping[str, Any]]]


def _limit_refused(bound: Bound, claimed: Any, host: Any) -> bool:
    if bound is Bound.RANGE:
        return claimed[0] < host[0] or claimed[1] > host[1]
    claims = claimed if isinstance(claimed, list) else [claimed]
    hosts = host if isinstance(host, list) else [host]
    if bound is Bound.MIN:
        return any(c < h for c, h in zip(claims, hosts))
    return any(c > h for c, h in zip(claims, hosts))


def refused_limits(config: Mapping[str, Any], host: HostWebGl) -> List[str]:
    """What `config` claims that the host's WebGL refuses, as 'webGl2 MAX_SAMPLES
    16 > 8' or 'webGl EXT_foo', in a fixed order; empty when the host honours
    every claim. A context the host cannot create refuses the whole context."""
    refused = []
    for ctx in WEBGL_CONTEXTS:
        parameters = config.get(f'{ctx}:parameters')
        if not parameters:
            continue
        on_host = host.get(ctx)
        if not on_host:
            refused.append(f'{ctx} context')
            continue
        host_parameters = on_host['parameters']
        # Limits the build answers above the host as claimed (host_rendering.emulated_above_host).
        emulated = set(on_host.get('emulatedAboveHost', ()))
        for pname, (name, bound) in HOST_LIMITS.items():
            claimed = parameters.get(str(pname))
            if claimed is None or name in emulated:
                continue
            have = host_parameters.get(str(pname))
            if have is None:
                refused.append(f'{ctx} {name} {claimed} (none on the host)')
            elif _limit_refused(bound, claimed, have):
                relation = '<' if bound is Bound.MIN else '>'
                refused.append(f'{ctx} {name} {claimed} {"outside" if bound is Bound.RANGE else relation} {have}')
        host_extensions = set(on_host['supportedExtensions'])
        refused.extend(
            f'{ctx} {extension}'
            for extension in config.get(f'{ctx}:supportedExtensions', ())
            if extension not in host_extensions
        )
    return refused


def with_host_limits(config: Dict[str, Any], host: HostWebGl) -> Dict[str, Any]:
    """`config` claiming the host's own reading of every limit HOST_LIMITS lists
    and the host's extensions, in each context both have.

    For an identity that claims the GPU the canvas renders on: that GPU's
    recorded devices come from other machines and other driver versions (fpgen's
    llvmpipe claims 4096 vertex uniform vectors; Mesa's llvmpipe allows 4088), and
    a page testing a limit meets this machine's either way. Stock Firefox on this
    machine reports these values, so the claim is the host's whichever way the
    recording differs, above or below.

    A context read on the build's bundled llvmpipe carries the host's own
    driver's reading as 'stock' (utils.host_webgl_as_stock): stock Firefox
    reads that one here, and no stock llvmpipe reports the bundle's larger
    limits. The claim is then stock's, or without a host driver (stock None)
    the recorded device's, either within what the bundle honours; the browser
    holds the page to the claim.
    """
    for ctx in WEBGL_CONTEXTS:
        on_host = host.get(ctx)
        if not on_host or not config.get(f'{ctx}:parameters'):
            continue
        parameters = config[f'{ctx}:parameters']
        if 'stock' not in on_host:
            parameters.update(
                {pname: value for pname, value in on_host['parameters'].items() if int(pname) in HOST_LIMITS}
            )
            config[f'{ctx}:supportedExtensions'] = list(on_host['supportedExtensions'])
            continue
        stock = on_host['stock']
        if stock:
            parameters.update(
                {pname: value for pname, value in stock['parameters'].items() if int(pname) in HOST_LIMITS}
            )
        extensions = stock['supportedExtensions'] if stock else config.get(f'{ctx}:supportedExtensions', ())
        for pname, honoured in on_host['parameters'].items():
            limit = HOST_LIMITS.get(int(pname))
            if limit and pname in parameters:
                parameters[pname] = _within(limit[1], parameters[pname], honoured)
        config[f'{ctx}:supportedExtensions'] = [e for e in extensions if e in on_host['supportedExtensions']]
    return config


def _within(bound: Bound, claimed: Any, host: Any) -> Any:
    """`claimed`, moved only as far as needed to sit where `bound` lets the host honour it."""
    if bound is Bound.RANGE:
        return [max(claimed[0], host[0]), min(claimed[1], host[1])]
    pick = max if bound is Bound.MIN else min
    if isinstance(claimed, list):
        hosts = host if isinstance(host, list) else [host] * len(claimed)
        return [pick(c, h) for c, h in zip(claimed, hosts)]
    return pick(claimed, host)


class HostRefusesDevice(ValueError):
    """No recorded device the draw could take is one the host's WebGL honours.

    `refused` is what the closest one claims beyond the host (refused_limits).
    """

    def __init__(self, what: str, refused: Sequence[str]):
        self.refused = list(refused)
        super().__init__(
            f'This machine\'s WebGL cannot honour {what}: a page allocating, linking '
            f'or drawing at a claimed limit would fail where that device succeeds. '
            f'Refused: {", ".join(self.refused)}'
        )


def _filtered_extensions(target_os: str) -> FrozenSet[str]:
    if target_os == 'win':
        return _NEVER_EXPOSED_EXTENSIONS
    return _NEVER_EXPOSED_EXTENSIONS | _HOST_DEPENDENT_EXTENSIONS


@lru_cache(maxsize=None)
def _lookup_index(node: str) -> Dict[str, str]:
    """fpgen's lookup index for every value of `node`, keyed by its JSON."""
    return load_fpgen().utils._lookup_possibilities(node, casefold=False)


def _pin(node: str, value: Any) -> Tuple[str, str]:
    """Evidence fixing `node` to exactly `value`.

    A dict passed to fpgen as a condition is flattened into one condition per
    leaf, and each leaf replaces the node's evidence, so only the last one
    applies ("Mesa" and "AMD" Radeon HD 3200 would come back mixed). Pinning
    the value's own lookup index is exact.
    """
    return node, _lookup_index(node)[orjson.dumps(value).decode()]


@lru_cache(maxsize=None)
def _trace(target: str, target_os: str, pinned: Tuple[Tuple[str, str], ...] = ()) -> Tuple[Any, ...]:
    """fpgen's distribution of `target` for Firefox on `target_os`, in its order."""
    return tuple(
        load_fpgen().trace(
            target=target,
            browser='Firefox',
            os=_FPGEN_OS[target_os],
            __evidence__={node: {index} for node, index in pinned},
        )
    )


def _choose(rng: Random, results: Tuple[Any, ...]) -> Any:
    return rng.choices(results, weights=[result.probability for result in results])[0].value


def firefox_gpus(target_os: str) -> FrozenSet[Tuple[str, str]]:
    """Every (vendor, renderer) that fpgen has seen Firefox report on this OS.

    A GPU outside this set has no recorded WebGL parameters behind it, so an
    identity naming it could only borrow another device's.
    """
    return frozenset(
        (result.value['vendor'], result.value['renderer'])
        for result in _trace('gpu', target_os.lower())
    )


def _backend_extensions(target_os: str, webgl: Dict[str, Any], webgl2: Any) -> Tuple[str, ...]:
    """The extensions the shipped Firefox adds on this device's backend."""
    extensions = _BACKEND_EXTENSIONS.get(target_os, ())
    desktop_gl = target_os == 'lin' and 'EXT_depth_clamp' in webgl['supportedExtensions']
    if (target_os == 'win' and webgl2) or desktop_gl:
        extensions += (_POLYGON_OFFSET_CLAMP, _CLIP_CONTROL)
    if target_os == 'win' or desktop_gl:
        extensions += (_TEXTURE_MIRROR_CLAMP_TO_EDGE,)
    return extensions


def _context_config(
    prefix: str, webgl: Dict[str, Any], target_os: str, backend: Tuple[str, ...]
) -> Dict[str, Any]:
    blocked = _filtered_extensions(target_os)
    extensions = [extension for extension in webgl['supportedExtensions'] if extension not in blocked]
    for extension in backend:
        if extension not in extensions:
            # Firefox lists them in WebGLExtensionID order: alphabetical, ignoring case.
            at = next((i for i, other in enumerate(extensions) if other.casefold() > extension.casefold()), None)
            extensions.insert(len(extensions) if at is None else at, extension)
    return {
        f'{prefix}:supportedExtensions': extensions,
        f'{prefix}:parameters': {pname: param['value'] for pname, param in webgl['params'].items()},
        f'{prefix}:shaderPrecisionFormats': {
            f"{entry['shaderType']},{entry['precisionType']}": entry['shaderPrecisionFormat']
            for entry in webgl['shaderPrecisionFormats']
        },
    }


def to_config(webgl: Dict[str, Any], webgl2: Any, target_os: str) -> Dict[str, Any]:
    """fpgen's `webgl` and `webgl2` values as Camoufox config keys.

    `webgl2` is `[]` for a device without WebGL2.
    """
    backend = _backend_extensions(target_os, webgl, webgl2)
    config = {
        'webGl:vendor': webgl['vendor'],
        'webGl:renderer': webgl['renderer'],
        **_context_config('webGl', webgl, target_os, backend),
        'webGl2Enabled': bool(webgl2),
    }
    if webgl2:
        if target_os in _TEXTURE_NORM16_OSES:
            backend += (_TEXTURE_NORM16,)
        config.update(_context_config('webGl2', webgl2, target_os, backend))
        # Firefox 156 creates WebGL1 on the same GL profile as WebGL2, so every
        # parameter both report is one driver value (the line width range, the
        # point size range...). 146 forced WebGL1 onto a compatibility profile,
        # and fpgen recorded that profile's values. Only the version strings
        # differ between the two.
        webgl1_parameters = config['webGl:parameters']
        for key, value in config['webGl2:parameters'].items():
            if key in webgl1_parameters and not isinstance(value, str):
                webgl1_parameters[key] = value
        parameters = config['webGl2:parameters']
        if _MAX_UNIFORM_BLOCK_SIZE in parameters:
            parameters[_MAX_UNIFORM_BLOCK_SIZE] = min(parameters[_MAX_UNIFORM_BLOCK_SIZE], _MAX_UNIFORM_BLOCK_SIZE_CAP)
    # The values are fpgen's cached objects; the caller gets its own copy.
    return orjson.loads(orjson.dumps(config))


def recorded_devices(target_os: str, vendor: str, renderer: str) -> List[Dict[str, Any]]:
    """Every device fpgen recorded behind this GPU from Firefox on `target_os`,
    as the launchers configure it."""
    gpu_pin = _pin('gpu', {'vendor': vendor, 'renderer': renderer})
    return [
        to_config(webgl.value, webgl2.value, target_os)
        for webgl in _trace('webgl', target_os, (gpu_pin,))
        for webgl2 in _trace('webgl2', target_os, (gpu_pin, _pin('webgl', webgl.value)))
    ]


def _fitting(results: Tuple[Any, ...], fit: Sequence[float]) -> Tuple[Tuple[Any, ...], List[float]]:
    """`results` whose fitting share is above zero, weighted by probability times that share."""
    kept = [(result, result.probability * share) for result, share in zip(results, fit) if share > 0]
    return tuple(result for result, _ in kept), [weight for _, weight in kept]


@lru_cache(maxsize=None)
def _devices(target_os: str, gpu_json: str) -> Tuple[Tuple[Any, Tuple[Tuple[Any, Dict[str, Any]], ...]], ...]:
    """Every (webgl result, ((webgl2 result, config), ...)) fpgen recorded behind this GPU."""
    gpu = orjson.loads(gpu_json)
    gpu_pin = _pin('gpu', gpu)
    return tuple(
        (
            webgl,
            tuple(
                (webgl2, to_config(webgl.value, webgl2.value, target_os))
                for webgl2 in _trace('webgl2', target_os, (gpu_pin, _pin('webgl', webgl.value)))
            ),
        )
        for webgl in _trace('webgl', target_os, (gpu_pin,))
    )


def _gpu_key(gpu: Mapping[str, str]) -> str:
    # As given: fpgen's lookup index is keyed by the value's JSON, key order included.
    return orjson.dumps(dict(gpu)).decode()


def _share(webgl2s: Sequence[Tuple[Any, Any]], fits: Sequence[float]) -> float:
    """The weight of the webgl2s that fit; exactly 1.0 when all do, so the
    draw's weights stay fpgen's own."""
    if all(fit == 1.0 for fit in fits):
        return 1.0
    return sum(webgl2.probability * fit for (webgl2, _), fit in zip(webgl2s, fits))


def _fit_shares(target_os: str, gpu: Mapping[str, str], host: Optional[HostWebGl]) -> List[List[float]]:
    """Per recorded webgl, per webgl2: 1.0 where the host honours the device, else 0.0."""
    return [
        [1.0 if host is None or not refused_limits(config, host) else 0.0 for _, config in pairs]
        for _, pairs in _devices(target_os, _gpu_key(gpu))
    ]


def _fitting_mass(target_os: str, gpu: Mapping[str, str], host: Optional[HostWebGl]) -> float:
    """The share of this GPU's recorded devices, by fpgen's weights, the host honours."""
    shares = _fit_shares(target_os, gpu, host)
    if all(fit == 1.0 for fits in shares for fit in fits):
        return 1.0
    return sum(
        webgl.probability * _share(pairs, fits)
        for (webgl, pairs), fits in zip(_devices(target_os, _gpu_key(gpu)), shares)
    )


def _closest_refusal(target_os: str, gpus: Sequence[Mapping[str, str]], host: HostWebGl) -> List[str]:
    """What the device that comes closest to fitting claims beyond the host."""
    return min(
        (
            refused_limits(config, host)
            for gpu in gpus
            for _, pairs in _devices(target_os, _gpu_key(gpu))
            for _, config in pairs
        ),
        key=len,
        default=[],
    )


def _webgl_config(
    target_os: str, gpu: Mapping[str, str], rng: Random, host: Optional[HostWebGl] = None
) -> Dict[str, Any]:
    """One recorded device behind `gpu`, drawn as fpgen weighs them, among those
    the host honours (all of them without `host`).

    The draw takes the webgl, then the webgl2 recorded beside it. Each webgl is
    weighed by the share of its webgl2s that fit, so when every device fits the
    weights, and so a seeded draw, are the same as with no host.
    """
    devices = _devices(target_os, _gpu_key(gpu))
    shares = _fit_shares(target_os, gpu, host)
    fit = [_share(pairs, fits) for (_, pairs), fits in zip(devices, shares)]
    webgls, weights = _fitting(tuple(webgl for webgl, _ in devices), fit)
    if not webgls:
        raise HostRefusesDevice(
            f"any recorded {gpu['renderer']!r} device", _closest_refusal(target_os, [gpu], host or {})
        )
    webgl = rng.choices(webgls, weights=weights)[0]
    index = next(i for i, (other, _) in enumerate(devices) if other is webgl)
    pairs = devices[index]
    webgl2s, weights2 = _fitting(tuple(w2 for w2, _ in pairs[1]), shares[index])
    webgl2 = rng.choices(webgl2s, weights=weights2)[0]
    config = next(config for w2, config in pairs[1] if w2 is webgl2)
    # The values are cached; the caller gets its own copy.
    return orjson.loads(orjson.dumps(config))


def webgl_for_gpu(
    target_os: str,
    vendor: str,
    renderer: str,
    seed: Optional[int] = None,
    host: Optional[HostWebGl] = None,
) -> Dict[str, Any]:
    """The WebGL config of a device with this GPU, as Firefox on `target_os` reports it.

    With `host` (host_rendering.host_webgl), only a recorded device whose every
    limit and extension the host's WebGL honours is drawn (refused_limits).

    Raises ValueError for a GPU fpgen has never seen Firefox report on that OS:
    it has no recorded parameters, and another device's would contradict it.
    Raises HostRefusesDevice when `host` honours none of its devices.
    """
    if (vendor, renderer) not in firefox_gpus(target_os):
        raise ValueError(
            f'No recorded WebGL data for vendor {vendor!r} and renderer {renderer!r} '
            f'from Firefox on {_FPGEN_OS[target_os]}. Possible pairs: '
            f'{sorted(firefox_gpus(target_os))}'
        )
    return _webgl_config(target_os, {'vendor': vendor, 'renderer': renderer}, Random(seed), host)


def draw_within_host(
    draw: Callable[..., Dict[str, Any]],
    host_limits: Callable[[], Optional[HostWebGl]],
    refuse: bool,
    i_know_what_im_doing: Optional[bool],
) -> Dict[str, Any]:
    """`draw(host=...)` among the recorded devices the host's WebGL honours.

    The getters report the identity's limits, but a page's allocations, links
    and draws are validated against the host's GL, so a claim above it fails
    where the claimed device succeeds (camoucore#12). When the host honours
    no device the draw could take: with `refuse` (a GPU named on the host's
    own OS) the launch raises, as for a GPU fpgen never recorded, unless
    i_know_what_im_doing; otherwise the draw is the one without the host, with
    a LeakWarning naming what a page can test. A host without WebGL filters
    nothing.
    """
    limits = host_limits()
    if limits is None:
        return draw(host=None)
    try:
        return draw(host=limits)
    except HostRefusesDevice as exc:
        if refuse and not i_know_what_im_doing:
            raise
        LeakWarning.warn(
            WARNINGS_DATA['webgl_host_limits'].format(refused=', '.join(exc.refused)), i_know_what_im_doing
        )
        return draw(host=None)


def draw_os_for_cpu(cpu_arch: str) -> str:
    """An OS for an identity with this CPU architecture, drawn as fpgen weighs
    Firefox's OSes, among those with a recorded GPU that can stand beside it."""
    fits = {
        name for name, key in (('macos', 'mac'), ('windows', 'win'), ('linux', 'lin'))
        if any(not is_software_renderer(r) and gpu_fits_cpu(r, key, cpu_arch, None) for _, r in firefox_gpus(key))
    }
    return str(_generator().generate(browser='Firefox', target='os', os=lambda v: v in fits)).lower()


def _cpu_pair(cpu: Optional[Dict[str, str]]) -> Tuple[Optional[str], Optional[str]]:
    cpu = cpu or {}
    return cpu.get('cpu:arch'), cpu.get('cpu:manufacturer')


def sample_webgl_for_screen(
    target_os: str,
    width: Optional[int] = None,
    height: Optional[int] = None,
    seed: Optional[int] = None,
    cores: Optional[int] = None,
    cpu: Optional[Dict[str, str]] = None,
    family: Optional[str] = None,
    host: Optional[HostWebGl] = None,
) -> Dict[str, Any]:
    """Draw a GPU for a synthetic identity, weighted as fpgen records Firefox
    on `target_os`, and its WebGL config. With `family`, only that vendor's
    GPUs are drawn (host_rendering.gpu_family). With `host`
    (host_rendering.host_webgl), only devices whose every limit and extension
    the host's WebGL honours: each GPU is weighed by the share of its devices
    that fit, so when all fit the draw is the same as without `host`.
    Raises HostRefusesDevice when no device the rest of the identity allows fits.

    Only GPUs the rest of the identity can stand beside are drawn: never a
    software rasteriser, a GPU the OS cannot report, the resistFingerprinting
    mask, a discrete GPU behind a netbook panel (see gpu_screen_is_plausible),
    or an Intel Mac GPU beside cores or a panel no Intel Mac has
    (coherence.gpu_fits_machine), or a GPU the claimed CPU cannot sit beside
    (cpu: cpu:arch and cpu:manufacturer, coherence.gpu_fits_cpu).
    The screen is left alone: it has already been reconciled with the real
    display and the window (#499).

    Software rasterisers cost fidelity -- real users do run without working
    drivers -- but "no consumer machine reports llvmpipe" is a live, standard
    check on a string every fingerprint script reads (sundial, 2026-09-14).
    A host that really renders in software claims its renderer instead
    (plan_rendering).
    """
    def fits(result: Any, software: bool) -> bool:
        renderer = result.value['renderer']
        return (
            is_software_renderer(renderer) == software
            and renderer != _RFP_RENDERER
            and gpu_fits_os(renderer, target_os)
            and gpu_fits_machine(renderer, target_os, cores, width, height)
            and gpu_screen_is_plausible(renderer, width, height)
            and gpu_fits_cpu(renderer, target_os, *_cpu_pair(cpu))
            and (family is None or gpu_family((result.value['vendor'], renderer)) == family)
        )

    candidates = tuple(result for result in _trace('gpu', target_os) if fits(result, False))
    # Beside some CPUs fpgen records no hardware GPU at all: an ARM CPU in
    # Firefox on Linux reports only llvmpipe. Such an identity draws what that
    # population reports rather than nothing; any other draw still skips it.
    if not candidates and cpu and not any(
        not is_software_renderer(r.value['renderer'])
        and gpu_fits_cpu(r.value['renderer'], target_os, *_cpu_pair(cpu))
        for r in _trace('gpu', target_os)
    ):
        candidates = tuple(result for result in _trace('gpu', target_os) if fits(result, True))
    if not candidates:
        if cpu and not any(
            gpu_fits_cpu(r.value['renderer'], target_os, *_cpu_pair(cpu)) for r in _trace('gpu', target_os)
        ):
            raise ValueError(
                f"No GPU fpgen has recorded from Firefox on {target_os} sits beside a "
                f"{' '.join(v for v in _cpu_pair(cpu)[::-1] if v)} CPU"
            )
        vendor = f'{family} ' if family else ''
        raise ValueError(f'No recorded {target_os} {vendor}GPU fits a {width}x{height} screen')
    rng = Random(seed)
    if host is None:
        return _webgl_config(target_os, _choose(rng, candidates), rng)
    masses = [_fitting_mass(target_os, result.value, host) for result in candidates]
    fitting, weights = _fitting(candidates, masses)
    if not fitting:
        raise HostRefusesDevice(
            f'any recorded {target_os} GPU this identity could claim',
            _closest_refusal(target_os, [result.value for result in candidates], host),
        )
    gpu = rng.choices(fitting, weights=weights)[0].value
    return _webgl_config(target_os, gpu, rng, host)
