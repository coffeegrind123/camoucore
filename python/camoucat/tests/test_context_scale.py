"""A NewContext() identity renders at the display scale it was drawn with.

A MacBook's 1512x982 is only recorded at devicePixelRatio 2, and every context
rendered at the launch's ratio, whatever its own screen.
"""

from types import SimpleNamespace

import pytest

from camoucore.camoucat import coherence, utils
from camoucore.camoucat import fingerprints as fp

WINDOW = {'x': 0, 'y': 0, 'width': 1280, 'height': 800}
PREF = 'layout.css.devPixelsPerPx'


def browser(scale, window=WINDOW):
    launched = SimpleNamespace(_camoucat_launch_scale=scale)
    setattr(launched, utils._GEOMETRY, {'os': 'lin', 'screen': (1920, 1080), 'window': window})
    return launched


def identity(ratio, platform='MacIntel', **options):
    config = {'navigator.platform': platform, **({'window.devicePixelRatio': ratio} if ratio else {})}
    return {'config': config, 'context_options': {'no_viewport': True, **options}}


def test_a_context_at_another_scale_renders_at_its_own():
    claimed = identity(2)
    utils.claim_context_scale(browser(1.0), claimed)
    width, height = fp.RECORDED_WINDOW_CHROME['mac']
    assert claimed['context_options'] == {
        'viewport': {'width': 1280 - width, 'height': 800 - height}, 'device_scale_factor': 2,
    }


@pytest.mark.parametrize('launched, claimed', [
    (browser(2.0), identity(2)),  # the browser's scale already
    (browser(None), identity(2)),  # a launch with a window
    (SimpleNamespace(), identity(2)),  # a browser launched elsewhere
    (browser(1.0, None), identity(2)),
    (browser(1.0), identity(None)),
], ids=['same', 'headed', 'elsewhere', 'no window', 'none drawn'])
def test_a_context_otherwise_keeps_the_browsers(launched, claimed):
    utils.claim_context_scale(launched, claimed)
    assert claimed['context_options'] == {'no_viewport': True}


def test_a_presets_own_scale_is_kept():
    claimed = identity(2, viewport={'width': 900, 'height': 600}, device_scale_factor=1.5)
    utils.claim_context_scale(browser(1.0), claimed)
    assert claimed['context_options']['device_scale_factor'] == 1.5


@pytest.mark.parametrize('options, scale', [
    ({'headless': True, 'firefox_user_prefs': {PREF: '1.25'}}, 1.25),
    ({'headless': True}, 0),
    ({'headless': True, 'firefox_user_prefs': {PREF: '-1'}}, 0),
    ({'headless': False, 'firefox_user_prefs': {PREF: '1.25'}}, None),
])
def test_launch_scale(options, scale):
    assert utils.launch_scale(options) == scale


def zoomed():
    return {'screen.width': 1760, 'screen.height': 990}


def test_a_browser_zoom_in_the_drawn_ratio_is_undone():
    config = zoomed()
    coherence.claim_display_scale(config, {'window': {'devicePixelRatio': 1.0909090909090908}}, 'win')
    assert config['window.devicePixelRatio'] == 1
    assert (config['screen.width'], config['screen.height']) == (1920, 1080)


def test_undoing_a_zoom_keeps_the_screen_the_pages_need():
    # 1.25 is nearer 1.17 than 1 is, but at it the screen shrinks.
    drawn = {'window': {'devicePixelRatio': 1.17}}
    config = zoomed()
    coherence.claim_display_scale(config, drawn, 'win')
    assert config['window.devicePixelRatio'] == 1.25 and config['screen.width'] < 1760
    config = zoomed()
    coherence.claim_display_scale(config, drawn, 'win', (1760, 990))
    assert config['window.devicePixelRatio'] == 1 and config['screen.width'] >= 1760


@pytest.mark.parametrize('os_name', ['windows', 'macos', 'linux'])
def test_a_drawn_context_claims_a_scale_its_os_offers(os_name):
    for _ in range(8):
        config = fp.generate_context_fingerprint(os=os_name)['config']
        assert coherence.is_display_ratio(config['window.devicePixelRatio'], fp.OS_KEYS[os_name])
