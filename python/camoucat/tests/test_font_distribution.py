"""The font draw has to produce machines that exist.

A non-native identity reports one of the font lists real Firefox devices of its
OS report (font-lists.json, from BrowserForge), at the rate they report it. A
list assembled from parts is a combination no device may have, and checks that
compare an identity's fonts with real devices catch it.

Rates are sampled, so every threshold here is a binomial tolerance around the
recorded probability rather than an equality, and the sample is drawn once per
OS and shared (module-scoped fixture) to keep the suite fast.
"""

import json
import math
import os
from collections import Counter

import pytest

from camoucore.camoucat.fingerprints import OS_KEYS
from camoucore.camoucat.fingerprints import _generate_random_font_subset as draw

DATA = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src')
N = 3000


def _load(name):
    with open(os.path.join(DATA, name), 'rb') as fh:
        return json.loads(fh.read())


LISTS = _load('font-lists.json')
BASES = _load('font-bases.json')
ESSENTIAL = _load('essential-fonts.json')
REPORTABLE = _load('fonts.json')


def tolerance(p, n=N, sigmas=5.0, floor=0.01):
    """Binomial slack, wide enough that a correct draw is not flaky."""
    return max(floor, sigmas * math.sqrt(max(p * (1.0 - p), 1e-6) / n))


@pytest.fixture(scope='module')
def samples():
    """{os_name: [tuple(fonts), ...]}: one shared sample per OS."""
    return {name: [tuple(draw(name, seed=i)) for i in range(N)] for name in OS_KEYS}


@pytest.mark.parametrize('os_name', sorted(OS_KEYS))
def test_every_draw_is_a_recorded_list(os_name, samples):
    """A draw is a whole list a real device reported, never parts of several."""
    recorded = {tuple(entry['fonts']) for entry in LISTS[OS_KEYS[os_name]]}
    for i, fonts in enumerate(samples[os_name]):
        assert fonts in recorded, f'{os_name} draw #{i} is not a recorded font list'


@pytest.mark.parametrize('os_name', sorted(OS_KEYS))
def test_lists_are_drawn_at_their_recorded_rate(os_name, samples):
    """A rare list stays rare: one device's list on a third of identities is a cluster."""
    counts = Counter(samples[os_name])
    for entry in LISTS[OS_KEYS[os_name]]:
        got = counts[tuple(entry['fonts'])] / N
        assert abs(got - entry['p']) <= tolerance(entry['p']), (
            f'{os_name}: a list recorded at {entry["p"]:.3f} was drawn at {got:.3f}'
        )


@pytest.mark.parametrize('os_name', sorted(OS_KEYS))
def test_recorded_lists_are_renderable(os_name):
    """Reporting a font the browser cannot draw is a reverse leak."""
    lists = LISTS[OS_KEYS[os_name]]
    pool = set(REPORTABLE[OS_KEYS[os_name]])
    for entry in lists:
        assert not set(entry['fonts']) - pool, sorted(set(entry['fonts']) - pool)[:5]
    assert math.isclose(sum(entry['p'] for entry in lists), 1.0, abs_tol=1e-3)


@pytest.mark.parametrize('os_name', sorted(OS_KEYS))
def test_draws_are_varied(os_name, samples):
    """Every OS has several real lists, and the draw uses them."""
    assert len(set(samples[os_name])) >= min(5, len(LISTS[OS_KEYS[os_name]]))


@pytest.mark.parametrize('os_name', sorted(OS_KEYS))
def test_draw_is_deterministic_per_identity(os_name):
    """One identity must present one font list across launches.

    A page that keeps cookies and sees the font list change has caught the
    browser out (daijro/camoucat#442, #765).
    """
    for seed in (1, 7, 99):
        assert draw(os_name, seed=seed) == draw(os_name, seed=seed)


@pytest.mark.parametrize('os_name', sorted(OS_KEYS))
def test_every_recorded_list_has_a_text_font(os_name):
    """A list whose only family is the browser's own emoji font leaves a page no text face."""
    for entry in LISTS[OS_KEYS[os_name]]:
        assert set(entry['fonts']) - {'Twemoji Mozilla'}


def test_every_linux_list_has_ubuntus_font():
    """Every Linux identity is an Ubuntu (user agent, voices, desktop), whose system fonts compute to "Ubuntu"."""
    for entry in LISTS['lin']:
        assert 'Ubuntu' in entry['fonts']


@pytest.mark.parametrize('os_name', ['windows', 'macos'])
def test_essential_fonts_are_in_every_base(os_name):
    """A native identity claims the essential floor, so a name only some OS versions
    have would erase the versions identified by its absence."""
    # A base holds installed families; every Windows maps this name to Tahoma in its registry.
    mapped = {'MS Shell Dlg 2'}
    for base in BASES[OS_KEYS[os_name]]:
        missing = sorted(set(ESSENTIAL[OS_KEYS[os_name]]) - set(base['fonts']) - mapped)
        assert not missing, f'{os_name}: essential names base {base["id"]} lacks: {missing}'


def test_no_windows_list_claims_what_real_windows_lacks():
    """Stock Firefox 162 on Windows 11 (measured 2026-12-21, by canvas width, before and
    after its font-info loader landed) answers Sitka, Sitka Text, Segoe UI Variable and
    Segoe UI Variable Text, and none of these optical sizes."""
    absent = {'Sitka Banner', 'Sitka Display', 'Sitka Heading', 'Sitka Small', 'Sitka Subheading',
              'Segoe UI Variable Display', 'Segoe UI Variable Small'}
    for entry in LISTS['win']:
        assert not absent & set(entry['fonts'])


def test_every_windows_list_has_the_dialog_font(samples):
    """"MS Shell Dlg 2" is the computed font of every Windows button, input and select. The browser
    draws an alias only when the list holds it, so without it form controls come out the wrong size."""
    for i, fonts in enumerate(samples['windows']):
        assert 'MS Shell Dlg 2' in fonts, f'windows draw #{i}'
    assert 'MS Shell Dlg 2' in draw('windows', seed=1, native=True)
