"""The language a territory draws is one a stock Firefox there reports.

The draw took every language CLDR lists: an exit in Germany claimed Bavarian or
Low German 12% of the time and one in Kenya a language with no Firefox build 88%,
in navigator.language and Accept-Language. Kosovo raised.
"""

import json
from collections import Counter

import pytest

from camoucore.download import LOCAL_DATA
from camoucore.exceptions import UnknownTerritory
from camoucore.locales import SELECTOR, handle_locales

SHIPPED = {tag.split('-')[0] for tag in json.loads((LOCAL_DATA / 'shipped-locales.json').read_text())['locales']}
TERRITORIES = sorted(t.get('type') for t in SELECTOR.root.findall('territory'))


def test_every_territory_draws_a_language_firefox_ships():
    for region in TERRITORIES:
        for seed in range(20):
            locale = SELECTOR.from_region(region, seed)
            assert locale.language in SHIPPED, (region, locale)
            assert locale.region in (region, 'US'), (region, locale)
            assert locale.as_config()['locale:region']


@pytest.mark.parametrize('region, never', [('DE', {'bar', 'nds'}), ('CH', {'gsw'}), ('KE', {'sw', 'ki'})])
def test_a_language_without_a_build_is_not_drawn(region, never):
    drawn = Counter(SELECTOR.from_region(region, seed).language for seed in range(500))
    assert not never & set(drawn), drawn


def test_the_languages_with_a_build_keep_their_shares():
    drawn = Counter(SELECTOR.from_region('CH', seed).language for seed in range(2000))
    assert {'de', 'fr', 'it'} <= set(drawn)
    assert drawn['de'] > drawn['fr'] > drawn['it']


def test_firefox_s_name_for_a_language():
    # CLDR's Filipino is Firefox's tl build.
    drawn = {SELECTOR.from_region('PH', seed).language for seed in range(200)}
    assert 'tl' in drawn and 'fil' not in drawn


def test_only_chinese_is_drawn_in_a_second_script():
    # Punjabi in Pakistan is written in Arabic script; Firefox's pa-IN is Gurmukhi.
    assert 'pa' not in {SELECTOR.from_region('PK', seed).language for seed in range(500)}
    assert SELECTOR.from_region('TW', 0).language == 'zh'


@pytest.mark.parametrize('region', ['FO', 'LA', 'AQ'])
def test_a_territory_without_any_gets_en_us(region):
    assert SELECTOR.from_region(region).as_string == 'en-US'


def test_kosovo_is_placed():
    # The language subtag registry has no XK; ICU and CLDR do.
    locale = SELECTOR.from_region('XK', 1)
    assert (locale.language, locale.region) in {('sq', 'XK'), ('sr', 'XK')}


def test_an_unknown_territory_still_raises():
    with pytest.raises(UnknownTerritory):
        SELECTOR.from_region('ZZ9')


def test_a_seed_draws_the_same_locale():
    assert len({SELECTOR.from_region('CH', 7).as_string for _ in range(20)}) == 1
    assert len({SELECTOR.from_region('CH', seed).as_string for seed in range(50)}) > 1
    first, again = {}, {}
    handle_locales('CH', first, seed=3)
    handle_locales('CH', again, seed=3)
    assert first == again
