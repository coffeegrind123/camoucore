import json
import xml.etree.ElementTree as ET  # nosec
from dataclasses import dataclass
from random import Random
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple, Union

import numpy as np
from language_tags import tags

from ._warnings import WARNINGS_DATA, LeakWarning
from .download import LOCAL_DATA

from .exceptions import InvalidLocale, UnknownLanguage, UnknownTerritory

"""
Data structures for locale and geolocation info
"""


@dataclass
class Locale:
    """
    Stores locale, region, and script information.
    """

    language: str
    region: Optional[str] = None
    script: Optional[str] = None

    @property
    def as_string(self) -> str:
        if self.region:
            return f"{self.language}-{self.region}"
        return self.language

    def as_config(self) -> Dict[str, str]:
        """
        Converts the locale to a intl config dictionary.
        """
        assert self.region
        data = {
            'locale:region': self.region,
            'locale:language': self.language,
        }
        if self.script:
            data['locale:script'] = self.script
        return data


@dataclass(frozen=True)
class Geolocation:
    """
    Stores geolocation information.
    """

    locale: Locale
    longitude: float
    latitude: float
    timezone: str
    accuracy: Optional[float] = None

    def as_config(self) -> Dict[str, Any]:
        """
        Converts the geolocation to a config dictionary.
        """
        data = {
            'geolocation:longitude': self.longitude,
            'geolocation:latitude': self.latitude,
            'timezone': self.timezone,
            **self.locale.as_config(),
        }
        if self.accuracy:
            data['geolocation:accuracy'] = self.accuracy
        return data


"""
Helpers to validate and normalize locales
"""


def verify_locale(loc: str) -> None:
    """
    Verifies that a locale is valid.
    Takes either language-region or language.
    """
    if tags.check(loc):
        return
    raise InvalidLocale.invalid_input(loc)


def normalize_locale(locale: str) -> Locale:
    """
    Normalizes and validates a locale code.
    """
    verify_locale(locale)

    # Parse the locale
    parser = tags.tag(locale)
    if not parser.region:
        raise InvalidLocale.invalid_input(locale)

    record = parser.language.data['record']

    # Return a formatted locale object
    return Locale(
        language=record['Subtag'],
        region=parser.region.data['record']['Subtag'],
        script=record.get('Suppress-Script'),
    )


def handle_locale(locale: str, ignore_region: bool = False, seed: Optional[int] = None) -> Locale:
    """
    Handles a locale input, normalizing it if necessary. A region or a language
    alone draws the rest, the same for the same `seed`.
    """
    # If the user passed in `language-region` or `language-script-region`, normalize it.
    if len(locale) > 3:
        return normalize_locale(locale)

    # Case: user passed in `region` and needs a full locale
    try:
        return SELECTOR.from_region(locale, seed)
    except UnknownTerritory:
        pass

    # Case: user passed in `language`, and doesn't care about the region
    if ignore_region:
        verify_locale(locale)
        return Locale(language=locale)

    # Case: user passed in `language` and wants a region
    try:
        language = SELECTOR.from_language(locale, seed)
    except UnknownLanguage:
        pass
    else:
        LeakWarning.warn(WARNINGS_DATA['no_region'])
        return language

    # Locale is not in a valid format.
    raise InvalidLocale.invalid_input(locale)


def handle_locales(locales: Union[str, List[str]], config: Dict[str, Any], seed: Optional[int] = None) -> None:
    """
    Handles a list of locales. `seed` is handle_locale()'s.
    """
    if isinstance(locales, str):
        locales = [loc.strip() for loc in locales.split(',')]

    # First, handle the first locale. This will be used for the intl api.
    intl_locale = handle_locale(locales[0], seed=seed)
    # One unit: a language with no default script must not keep an older one
    # (zh-TW after geoip's en-Latn-US became zh-Latn-TW).
    config.pop('locale:script', None)
    config.update(intl_locale.as_config())

    if len(locales) < 2:
        return

    # If additional locales were passed, validate them.
    # Note: in this case, we do not need the region.
    config['locale:all'] = _join_unique(
        handle_locale(locale, ignore_region=True, seed=seed).as_string for locale in locales
    )


def _join_unique(seq: Iterable[str]) -> str:
    """
    Joins a sequence of strings without duplicates
    """
    seen: Set[str] = set()
    return ', '.join(x for x in seq if not (x in seen or seen.add(x)))


"""
Gets a random language based on the territory code.
"""


def get_unicode_info() -> ET.Element:
    """
    Fetches supplemental data from the territoryInfo.xml file.
    Source: https://raw.githubusercontent.com/unicode-org/cldr/master/common/supplemental/supplementalData.xml
    """
    with open(LOCAL_DATA / 'territoryInfo.xml', 'rb') as f:
        data = ET.XML(f.read())
    assert data is not None, 'Failed to load territoryInfo.xml'
    return data


# The languages Firefox ships a build in. A territory's other languages (Bavarian,
# Swahili) are in no stock Firefox's navigator.language or Accept-Language.
SHIPPED_LANGUAGES = frozenset(
    tag.split('-')[0] for tag in json.loads((LOCAL_DATA / 'shipped-locales.json').read_bytes())['locales']
)
# CLDR's name for a language, where Firefox's build has another.
FIREFOX_LANGUAGE_NAMES = {'fil': 'tl'}


def _shipped_language(cldr: str) -> Optional[str]:
    """The language tag of the Firefox build for a CLDR language (`zh_Hant`), or
    None without one. Only Chinese ships in two scripts: pa_Arab is not pa-IN."""
    base, _, script = cldr.partition('_')
    base = FIREFOX_LANGUAGE_NAMES.get(base, base)
    if base not in SHIPPED_LANGUAGES or (script and base != 'zh'):
        return None
    return f'{base}-{script}' if script else base


def _as_float(element: ET.Element, attr: str) -> float:
    """
    Converts an attribute to a float.
    """
    return float(element.get(attr, 0))


class StatisticalLocaleSelector:
    """
    Selects a random locale based on statistical data.
    Takes either a territory code or a language code, and generates a Locale object.
    """

    def __init__(self):
        self.root = get_unicode_info()

    def _load_territory_data(self, iso_code: str) -> Tuple[np.ndarray, np.ndarray]:
        """
        Calculates a random language based on the territory code,
        based on the probability that a person speaks the language in the territory,
        among the languages Firefox ships in. Empty when it ships in none of them.
        """
        territory = self.root.find(f"territory[@type='{iso_code}']")
        if territory is None:
            raise UnknownTerritory(f"Unknown territory: {iso_code}")

        shipped = [
            (language, percent)
            for lang in territory.findall('languagePopulation')
            if (language := _shipped_language(lang.get('type', '')))
            and (percent := _as_float(lang, 'populationPercent')) > 0
        ]
        languages = np.array([language for language, _ in shipped])
        percentages = np.array([percent for _, percent in shipped])
        if not shipped:
            return languages, percentages
        return self.normalize_probabilities(languages, percentages)

    def _load_language_data(self, language: str) -> Tuple[np.ndarray, np.ndarray]:
        """
        Calculates a random region for a language
        based on the total speakers of the language in that region.
        """
        territories = self.root.findall(f'.//territory/languagePopulation[@type="{language}"]/..')
        if not territories:
            raise UnknownLanguage(f"No region data found for language: {language}")

        regions = []
        percentages = []

        for terr in territories:
            region = terr.get('type')
            if region is None:
                continue  # Skip if region is not found

            lang_pop = terr.find(f'languagePopulation[@type="{language}"]')
            if lang_pop is None:
                continue  # This shouldn't happen due to our XPath, but just in case

            regions.append(region)
            percentages.append(
                _as_float(lang_pop, 'populationPercent')
                * _as_float(terr, 'literacyPercent')
                / 10_000
                * _as_float(terr, 'population')
            )

        if not regions:
            raise ValueError(f"No valid region data found for language: {language}")

        return self.normalize_probabilities(np.array(regions), np.array(percentages))

    def normalize_probabilities(
        self, languages: np.ndarray, freq: np.ndarray
    ) -> Tuple[np.ndarray, np.ndarray]:
        """
        Normalize probabilities.
        """
        total = np.sum(freq)
        return languages, freq / total

    @staticmethod
    def _choose(items: np.ndarray, probabilities: np.ndarray, seed: Optional[int]) -> str:
        """One item by weight. The same `seed` draws the same item, here and in
        the TypeScript launcher; None draws a new one each time."""
        cdf = probabilities.cumsum()
        at = np.searchsorted(cdf / cdf[-1], Random(seed).random(), side='right')
        return str(items[min(int(at), len(items) - 1)])

    def from_region(self, region: str, seed: Optional[int] = None) -> Locale:
        """
        Get a random locale based on the territory ISO code.
        Returns as a Locale object. A territory whose languages Firefox ships
        in none of (the Faroes, Laos) gets en-US, the build used there.
        """
        languages, probabilities = self._load_territory_data(region)
        if not len(languages):
            return normalize_locale('en-US')
        language = self._choose(languages, probabilities, seed)
        try:
            return normalize_locale(f"{language}-{region}")
        except InvalidLocale:
            # A region the language subtag registry lacks (Kosovo, XK), which
            # ICU and CLDR have.
            record = tags.language(language.split('-')[0]).data['record']
            return Locale(language=record['Subtag'], region=region, script=record.get('Suppress-Script'))

    def from_language(self, language: str, seed: Optional[int] = None) -> Locale:
        """
        Get a random locale based on the language.
        Returns as a Locale object.
        """
        regions, probabilities = self._load_language_data(language)
        region = self._choose(regions, probabilities, seed)
        return normalize_locale(f"{language}-{region}")


SELECTOR = StatisticalLocaleSelector()
