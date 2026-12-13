"""An identity claims only WebGL limits and extensions the host's WebGL honours
(camoucore#12).

The getters report the identity's values, but every allocation, link and draw
is validated against the host's GL. The fixture is what the host probe read
from Firefox 159 under Xvfb (2026-12-01): on Mesa llvmpipe (LLVM 20.1.2), and on
Mesa's d3d12 driver over WSL's GPU (an RTX 4090), which Firefox names
"Generic Renderer".

Run with:
    python -m pytest python/camoucat/tests/test_webgl_host_limits.py -v
"""

import json
import warnings
from pathlib import Path
from unittest import mock

import pytest

from camoucore.camoucat import host_rendering, utils, webgl
from camoucore.camoucat._warnings import LeakWarning
from camoucore.camoucat.fingerprints import generate_context_fingerprint, is_software_renderer
from camoucore.camoucat.webgl import (
    HostRefusesDevice,
    firefox_gpus,
    recorded_devices,
    refused_limits,
    sample_webgl_for_screen,
    webgl_for_gpu,
)

DATA = Path(__file__).parent / 'data'
LLVMPIPE = json.loads((DATA / 'host-webgl-llvmpipe.json').read_text())
D3D12_WSL = json.loads((DATA / 'host-webgl-d3d12-wsl.json').read_text())
GTX_980 = ('NVIDIA Corporation', 'NVIDIA GeForce GTX 980, or similar')
LLVMPIPE_GPU = ('Mesa', 'llvmpipe, or similar')


def roomy(host):
    """`host` with every limit raised and every recorded extension added: it honours anything."""
    out = json.loads(json.dumps(host))
    for ctx, reading in out.items():
        for pname, (_, bound) in webgl.HOST_LIMITS.items():
            if bound is webgl.Bound.RANGE:
                reading['parameters'][str(pname)] = [0, 1e9]
            elif bound is webgl.Bound.MIN:
                reading['parameters'][str(pname)] = -1e9 if pname == 0x8904 else 1
            else:
                reading['parameters'][str(pname)] = [1e12, 1e12] if pname == 0x0D3A else 1e12
        reading['supportedExtensions'] = sorted(
            {e for os_key in ('lin', 'win', 'mac') for v, r in firefox_gpus(os_key)
             for d in recorded_devices(os_key, v, r) for e in d.get(f'{ctx}:supportedExtensions', ())}
        )
    return out


def only(host, fits):
    """A host whose limits are exactly one recorded device's: that device fits."""
    out = json.loads(json.dumps(host))
    for ctx in ('webGl', 'webGl2'):
        if fits.get(f'{ctx}:parameters'):
            out[ctx]['parameters'].update(
                {k: v for k, v in fits[f'{ctx}:parameters'].items() if int(k) in webgl.HOST_LIMITS}
            )
            out[ctx]['supportedExtensions'] = list(fits[f'{ctx}:supportedExtensions'])
    return out


class TestRefusedLimits:
    def test_the_gtx_980_claims_what_llvmpipe_refuses(self):
        refused = set()
        for device in recorded_devices('lin', *GTX_980):
            refused.update(refused_limits(device, LLVMPIPE))
        names = ' '.join(sorted(refused))
        for limit in ('MAX_TEXTURE_SIZE 32768 > 16384', 'MAX_3D_TEXTURE_SIZE 16384 > 2048', 'MAX_SAMPLES 32 > 4'):
            assert limit in names

    def test_the_hosts_own_gpu_was_recorded_on_another_driver(self):
        # Why the host's GPU claims the host's own reading (with_host_limits):
        # fpgen's llvmpipe devices come from another Mesa, and none fits this one.
        refusals = [refused_limits(d, LLVMPIPE) for d in recorded_devices('lin', *LLVMPIPE_GPU)]
        assert all(refusals)
        assert any('webGl2 MAX_SAMPLES 8 > 4' in r for r in refusals)

    def test_with_host_limits_claims_the_hosts_reading(self):
        for device in recorded_devices('lin', *LLVMPIPE_GPU):
            claimed = webgl.with_host_limits(device, LLVMPIPE)
            assert not refused_limits(claimed, LLVMPIPE)
            assert claimed['webGl2:parameters']['36183'] == 4
            assert claimed['webGl:supportedExtensions'] == LLVMPIPE['webGl']['supportedExtensions']

    def test_a_smaller_alignment_than_the_hosts_is_refused(self):
        # A uniform buffer bound at a multiple of 32 is not one of 256.
        device = {'webGl2:parameters': {'35380': 32}, 'webGl:parameters': {'3379': 1}}
        assert refused_limits(device, D3D12_WSL) == ['webGl2 UNIFORM_BUFFER_OFFSET_ALIGNMENT 32 < 256']
        assert refused_limits(device, LLVMPIPE) == []

    def test_a_range_wider_than_the_hosts_is_refused(self):
        device = {'webGl:parameters': {'33901': [1, 2047]}}
        assert refused_limits(device, LLVMPIPE) == ['webGl ALIASED_POINT_SIZE_RANGE [1, 2047] outside [1, 256]']

    def test_an_extension_the_host_lacks_is_refused(self):
        device = {'webGl:parameters': {'3379': 1}, 'webGl:supportedExtensions': ['WEBGL_provoking_vertex']}
        assert 'WEBGL_provoking_vertex' not in LLVMPIPE['webGl']['supportedExtensions']
        assert refused_limits(device, LLVMPIPE) == ['webGl WEBGL_provoking_vertex']

    def test_a_context_the_host_cannot_make_is_refused(self):
        device = {'webGl2:parameters': {'3379': 1}}
        assert refused_limits(device, {'webGl': LLVMPIPE['webGl'], 'webGl2': None}) == ['webGl2 context']


class TestDraw:
    def test_a_named_gpu_draws_only_a_device_the_host_honours(self):
        devices = recorded_devices('win', 'Google Inc. (NVIDIA)', sorted(r for v, r in firefox_gpus('win') if 'NVIDIA' in v)[0])
        assert len(devices) >= 1
        host = only(LLVMPIPE, devices[-1])
        for seed in range(20):
            config = webgl_for_gpu('win', devices[-1]['webGl:vendor'], devices[-1]['webGl:renderer'], seed=seed, host=host)
            config.pop('webGl2Enabled')
            assert not refused_limits(config, host)

    def test_a_named_gpu_the_host_refuses_raises_with_what_it_refuses(self):
        with pytest.raises(HostRefusesDevice) as caught:
            webgl_for_gpu('lin', *GTX_980, host=LLVMPIPE)
        assert caught.value.refused and 'GeForce GTX 980' in str(caught.value)

    def test_a_host_that_honours_everything_draws_as_without_one(self):
        host = roomy(LLVMPIPE)
        for seed in range(30):
            assert webgl_for_gpu('lin', *GTX_980, seed=seed, host=host) == webgl_for_gpu('lin', *GTX_980, seed=seed)
            for os_key in ('lin', 'win', 'mac'):
                assert sample_webgl_for_screen(os_key, 1920, 1080, seed=seed, host=host) == sample_webgl_for_screen(
                    os_key, 1920, 1080, seed=seed
                )

    def test_a_drawn_gpu_is_one_with_a_device_the_host_honours(self):
        # A host shaped like one recorded Linux device: every draw fits it.
        fit = next(d for v, r in sorted(firefox_gpus('lin')) if not is_software_renderer(r)
                   for d in recorded_devices('lin', v, r))
        host = only(LLVMPIPE, fit)
        for seed in range(40):
            config = sample_webgl_for_screen('lin', 1920, 1080, seed=seed, host=host)
            config.pop('webGl2Enabled')
            assert not refused_limits(config, host)

    def test_a_draw_nothing_fits_raises(self):
        with pytest.raises(HostRefusesDevice):
            sample_webgl_for_screen('win', 1920, 1080, seed=1, host=LLVMPIPE)
        for os_key in ('lin', 'win', 'mac'):
            with pytest.raises(HostRefusesDevice):
                sample_webgl_for_screen(os_key, 1920, 1080, seed=1, host=D3D12_WSL)

    def test_llvmpipe_draws_the_one_linux_device_it_honours(self):
        for seed in range(20):
            config = sample_webgl_for_screen('lin', 1920, 1080, seed=seed, host=LLVMPIPE)
            assert config['webGl:renderer'] == 'Intel(R) HD Graphics, or similar'
            config.pop('webGl2Enabled')
            assert not refused_limits(config, LLVMPIPE)


def launch(**kwargs):
    from test_host_rendering import launch as host_launch

    return host_launch(**kwargs)


class TestLaunch:
    """launch_options on a Linux host rendering on llvmpipe."""

    def on_llvmpipe(self, host_gpu=LLVMPIPE_GPU):
        return mock.patch.multiple(
            utils,
            _host_os_key=lambda: 'lin',
            host_gpu=lambda *args: host_gpu,
            host_webgl=lambda *args: LLVMPIPE,
            has_display=lambda env: False,
            installed_verstr=lambda: '150.0.2',
            launch_path=lambda **kwargs: '/nonexistent/camoufox',
        )

    def test_a_gpu_named_on_the_hosts_os_that_it_refuses_raises(self):
        with self.on_llvmpipe(), pytest.raises(HostRefusesDevice, match='MAX_TEXTURE_SIZE'):
            launch(os='linux', webgl_config=GTX_980, i_know_what_im_doing=False)

    def test_i_know_what_im_doing_keeps_the_named_gpu(self):
        with self.on_llvmpipe():
            _, config = launch(os='linux', webgl_config=GTX_980, i_know_what_im_doing=True)
        assert config['webGl:renderer'] == GTX_980[1]

    def test_another_os_warns_and_keeps_its_draw(self):
        with self.on_llvmpipe(), warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            _, config = launch(os='windows', i_know_what_im_doing=False)
        refusals = [w for w in caught if issubclass(w.category, LeakWarning) and 'honours none' in str(w.message)]
        assert len(refusals) == 1 and 'WEBGL_provoking_vertex' in str(refusals[0].message)
        assert config['webGl:renderer']

    def test_the_hosts_own_gpu_claims_a_device_it_honours(self):
        with self.on_llvmpipe(), warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            _, config = launch(os='linux', i_know_what_im_doing=False)
        assert config['webGl:renderer'] == LLVMPIPE_GPU[1]
        assert not refused_limits(config, LLVMPIPE)
        assert not [w for w in caught if 'honours none' in str(w.message)]

    def test_webgl_off_does_not_probe_the_limits(self):
        probes = []
        with self.on_llvmpipe(), mock.patch.object(utils, 'host_webgl', lambda *a: probes.append(a)):
            launch(os='windows', block_webgl=True)
        assert probes == []


class TestContext:
    def test_a_context_draws_a_device_the_host_honours(self):
        fit = next(d for v, r in sorted(firefox_gpus('win')) if not is_software_renderer(r)
                   for d in recorded_devices('win', v, r))
        host = only(LLVMPIPE, fit)
        for _ in range(10):
            fp = generate_context_fingerprint(os='windows', host_webgl=lambda: host)
            assert not refused_limits(fp['config'], host)

    def test_a_context_on_the_hosts_gpu_claims_its_limits(self):
        fp = generate_context_fingerprint(os='linux', webgl_config=LLVMPIPE_GPU, host_webgl=lambda: LLVMPIPE)
        assert fp['config']['webGl2:parameters']['36183'] == 4
        assert not refused_limits(fp['config'], LLVMPIPE)

    def test_a_context_nothing_fits_warns(self):
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter('always')
            generate_context_fingerprint(os='windows', host_webgl=lambda: LLVMPIPE)
        assert [w for w in caught if 'honours none' in str(w.message)]


class TestProbe:
    def test_the_gpu_and_the_limits_come_from_one_launch(self, monkeypatch):
        launches = []
        reading = {'gpu': list(LLVMPIPE_GPU), 'webgl': LLVMPIPE}
        monkeypatch.setattr(host_rendering, '_PROBED', {})
        monkeypatch.setattr(host_rendering, '_probe_host', lambda *a: launches.append(a) or reading)
        assert host_rendering.host_gpu('/x/camoufox', True, {}, {}) == LLVMPIPE_GPU
        assert host_rendering.host_webgl('/x/camoufox', True, {}, {}) == LLVMPIPE
        assert len(launches) == 1

    def test_the_probe_launch_claims_windows(self, monkeypatch):
        # So the reading shows the provoking vertex camoucat-pro-free exposes to a
        # Windows or macOS identity; no WebGL table, so no limit is clamped.
        launched = {}

        class Page:
            def set_content(self, html): pass
            def add_script_tag(self, content): pass
            def evaluate(self, js): return json.dumps({'gpu': None, 'webgl': None})

        class Browser:
            def new_page(self): return Page()
            def close(self): pass

        class Firefox:
            def launch(self, **kwargs):
                launched.update(kwargs)
                return Browser()

        class Playwright:
            firefox = Firefox()
            def __enter__(self): return self
            def __exit__(self, *exc): return False

        import playwright.sync_api
        monkeypatch.setattr(playwright.sync_api, 'sync_playwright', lambda: Playwright())
        host_rendering._read_host('/x/camoufox', True, {'DISPLAY': ':1'}, {})
        assert launched['env'] == {'DISPLAY': ':1', 'CAMOU_CONFIG_1': '{"navigator.platform": "Win32"}'}
        assert json.loads(launched['env']['CAMOU_CONFIG_1']) == {'navigator.platform': 'Win32'}

    def test_the_probe_reads_every_checked_limit(self):
        script = host_rendering.read_host_script()
        listed = json.loads(script.split('const pnames = ', 1)[1].split(';', 1)[0])
        assert listed == sorted(webgl.HOST_LIMITS)


class TestEmulatedAboveHost:
    """A build that answers a limit above the host as the claimed device does
    (camoucat-pro-free's webgl-validate-emulated-limits.patch: multisampling) says
    so in capabilities.json, and a claim above the host there is no refusal."""

    @staticmethod
    def build(tmp_path, capabilities):
        binary = tmp_path / 'camoufox-bin'
        binary.write_text('')
        if capabilities is not None:
            (tmp_path / 'capabilities.json').write_text(capabilities)
        return binary

    def gtx_980_refusals(self, host):
        return {r for device in recorded_devices('lin', *GTX_980) for r in refused_limits(device, host)}

    def test_an_emulated_limit_above_the_host_is_not_refused(self):
        host = json.loads(json.dumps(LLVMPIPE))
        host['webGl2']['emulatedAboveHost'] = ['MAX_SAMPLES']
        refused = ' '.join(sorted(self.gtx_980_refusals(host)))
        assert 'MAX_SAMPLES' not in refused
        # Every other limit above the host is still refused.
        assert 'MAX_TEXTURE_SIZE 32768 > 16384' in refused

    def test_without_the_tag_it_is_refused(self):
        assert any('MAX_SAMPLES' in r for r in self.gtx_980_refusals(LLVMPIPE))

    def test_host_webgl_tags_what_the_build_emulates(self, tmp_path, monkeypatch):
        monkeypatch.setattr(host_rendering, '_host_probe', lambda *a: {'gpu': None, 'webgl': LLVMPIPE})
        binary = self.build(tmp_path, '{"armEmulation": "fast", "webglEmulatedLimits": ["MAX_SAMPLES"]}')
        reading = host_rendering.host_webgl(str(binary), True, {}, {})
        for ctx in ('webGl', 'webGl2'):
            assert reading[ctx]['emulatedAboveHost'] == ['MAX_SAMPLES']
            assert reading[ctx]['parameters'] == LLVMPIPE[ctx]['parameters']
        # The probe's cached reading is not changed.
        assert 'emulatedAboveHost' not in LLVMPIPE['webGl2']

    @pytest.mark.parametrize('capabilities', [None, '{}', '{"webglEmulatedLimits": "MAX_SAMPLES"}', '[]',
                                              '{"webglEmulatedLimits": ["NOT_A_LIMIT"]}'])
    def test_a_build_that_does_not_say_so_emulates_nothing(self, tmp_path, monkeypatch, capabilities):
        monkeypatch.setattr(host_rendering, '_host_probe', lambda *a: {'gpu': None, 'webgl': LLVMPIPE})
        reading = host_rendering.host_webgl(str(self.build(tmp_path, capabilities)), True, {}, {})
        assert reading == LLVMPIPE

    def test_a_host_without_webgl_stays_none(self, tmp_path, monkeypatch):
        monkeypatch.setattr(host_rendering, '_host_probe', lambda *a: {'gpu': None, 'webgl': None})
        binary = self.build(tmp_path, '{"webglEmulatedLimits": ["MAX_SAMPLES"]}')
        assert host_rendering.host_webgl(str(binary), True, {}, {}) is None

    def test_the_host_gpus_claim_keeps_the_hosts_own_reading(self):
        # with_host_limits copies parameters only: the tag never becomes a claim.
        host = json.loads(json.dumps(LLVMPIPE))
        host['webGl2']['emulatedAboveHost'] = ['MAX_SAMPLES']
        claimed = webgl.with_host_limits(webgl_for_gpu('lin', *LLVMPIPE_GPU, seed=0), host)
        assert claimed['webGl2:parameters'][str(0x8D57)] == LLVMPIPE['webGl2']['parameters'][str(0x8D57)]
        assert 'emulatedAboveHost' not in json.dumps(claimed)


def bundled(host):
    """`host` as read on camoucat-pro-free's bundled llvmpipe: a 32768 viewport,
    8191-pixel points, 128 transform feedback components, and one extension
    the system driver lacks."""
    out = json.loads(json.dumps(host))
    for ctx, reading in out.items():
        reading['parameters'].update({'3386': [32768, 32768], '33901': [1, 8191]})
        if ctx == 'webGl2':
            reading['parameters'].update({'35978': 128, '35979': 128})
        reading['supportedExtensions'] = sorted(reading['supportedExtensions'] + ['EXT_bundle_only'])
    return out


def with_stock(host, stock):
    """`host` as host_webgl_as_stock reads it on the bundled llvmpipe: beside
    each context, the host's own driver's reading (None without one)."""
    return {
        ctx: {**reading, 'stock': (stock or {}).get(ctx)} if reading else reading for ctx, reading in host.items()
    }


class TestBundledHostClaims:
    """On the bundled llvmpipe an identity claiming the host's llvmpipe claims
    what stock Firefox reads on this machine, its own driver's limits, not the
    bundle's: no stock llvmpipe reports a 32768 viewport or 128 components."""

    def device(self):
        return recorded_devices('lin', *LLVMPIPE_GPU)[0]

    def test_it_claims_the_host_drivers_reading(self):
        claimed = webgl.with_host_limits(self.device(), with_stock(bundled(LLVMPIPE), LLVMPIPE))
        assert claimed['webGl2:parameters']['3386'] == [16384, 16384]
        assert claimed['webGl2:parameters']['33901'] == [1, 256]
        assert claimed['webGl2:parameters']['35978'] == 64
        assert claimed['webGl2:supportedExtensions'] == LLVMPIPE['webGl2']['supportedExtensions']
        assert not refused_limits(claimed, bundled(LLVMPIPE))

    def test_a_host_driver_limit_past_the_bundle_claims_the_bundles(self):
        stock = json.loads(json.dumps(LLVMPIPE))
        stock['webGl2']['parameters']['36347'] = 8192
        stock['webGl2']['parameters']['33901'] = [0.5, 256]
        stock['webGl2']['supportedExtensions'].append('EXT_driver_only')
        claimed = webgl.with_host_limits(self.device(), with_stock(bundled(LLVMPIPE), stock))
        assert claimed['webGl2:parameters']['36347'] == 4096
        assert claimed['webGl2:parameters']['33901'] == [1, 256]
        assert 'EXT_driver_only' not in claimed['webGl2:supportedExtensions']
        assert not refused_limits(claimed, bundled(LLVMPIPE))

    def test_without_a_host_driver_it_claims_the_recorded_device_within_the_bundle(self):
        device = self.device()
        claimed = webgl.with_host_limits(json.loads(json.dumps(device)), with_stock(bundled(LLVMPIPE), None))
        assert claimed['webGl2:parameters']['3386'] == device['webGl2:parameters']['3386']
        assert claimed['webGl2:parameters']['35978'] == device['webGl2:parameters']['35978']
        assert not refused_limits(claimed, bundled(LLVMPIPE))

    def test_a_host_driver_without_the_bundle_claims_the_hosts_reading(self):
        claimed = webgl.with_host_limits(self.device(), LLVMPIPE)
        assert claimed['webGl2:parameters']['3386'] == [16384, 16384]
        assert claimed['webGl2:supportedExtensions'] == LLVMPIPE['webGl2']['supportedExtensions']

    def test_the_launch_claims_the_host_drivers_reading(self, tmp_path):
        """launch_options reads the host's driver before it loads the bundle; that
        reading, already taken, is the claim."""
        lib, dri = str(tmp_path / 'mesa' / 'lib'), str(tmp_path / 'mesa' / 'lib' / 'dri')
        reads = []

        def host_webgl(path, headless, env, prefs):
            reads.append(env.get('LIBGL_DRIVERS_PATH'))
            return bundled(LLVMPIPE) if env.get('LIBGL_DRIVERS_PATH') == dri else LLVMPIPE

        with mock.patch.multiple(
            utils,
            _host_os_key=lambda: 'lin',
            bundled_software_gl=lambda path=None: (lib, dri),
            host_gpu=lambda *a, **k: LLVMPIPE_GPU,
            host_webgl=host_webgl,
            has_display=lambda env: False,
            installed_verstr=lambda: '159.0.1',
            launch_path=lambda **k: '/nonexistent/camoufox',
        ), warnings.catch_warnings():
            warnings.simplefilter('ignore')
            options = utils.launch_options(os='linux', headless=True, i_know_what_im_doing=True)
        config = json.loads(''.join(v for k, v in sorted(options['env'].items()) if k.startswith('CAMOU_CONFIG_')))
        assert options['env']['LIBGL_DRIVERS_PATH'] == dri
        assert config['webGl2:parameters']['3386'] == [16384, 16384]
        assert config['webGl2:parameters']['35978'] == 64
        assert None in reads and dri in reads
        # A context of that browser claims the same (NewContext reads the
        # launch's options, whose env by then holds the identity too).
        with mock.patch.multiple(utils, host_webgl=host_webgl):
            context_limits = utils.launch_host_webgl(options)()
        assert context_limits['webGl2']['stock'] == LLVMPIPE['webGl2']
