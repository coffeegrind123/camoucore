"""The font lists claim only what the camoufox-free browser renders.

camoucore's lists were regenerated from font-bundle-v4, while camoufox-free
releases ship font-bundle-v1 (browser/scripts/data/font-bundle.json there).
Measured on the cg.19 release (canvas width against four generic fallbacks,
with controls that render): SimSun-ExtG, in v4 only, renders on no Windows
identity, while the localized names of macOS's system font render on a macOS
identity. A Windows identity claiming a font it cannot draw, or a macOS one
missing names it can, is a list a page can check against the canvas.
"""

import json
from pathlib import Path

DATA = Path(__file__).resolve().parents[2] / 'src' / 'camoucore' / 'camoufox'
NOT_IN_THE_BUNDLE = 'SimSun-ExtG'
LOCALIZED_SYSTEM_FONT = ['Font Sistem', 'Järjestelmäfontti', 'Phông chữ Hệ thống', 'Fonte do Sistema']


def _load(name):
    return json.loads((DATA / name).read_text(encoding='utf-8'))


def test_no_windows_list_claims_a_font_the_bundle_lacks():
    assert NOT_IN_THE_BUNDLE not in _load('fonts.json')['win']
    assert NOT_IN_THE_BUNDLE not in _load('essential-fonts.json')['win']
    assert NOT_IN_THE_BUNDLE not in json.dumps(_load('font-bases.json'), ensure_ascii=False)


def test_macos_claims_its_system_font_by_its_localized_names():
    mac = set(_load('fonts.json')['mac'])
    assert set(LOCALIZED_SYSTEM_FONT) <= mac
