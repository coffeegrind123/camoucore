"""The font data names what the camoucat-pro-free browser renders.

font-bundle-cf2 is upstream's font-bundle-v2, which has SimSun-ExtG, plus this
fork's Type 1 faces. The localized names of macOS's system font render on a
macOS identity (measured on the cg.19 release by canvas width against four
generic fallbacks, with controls that render), so a caller may list them.
"""

import json
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / 'src'
TYPE1 = {'Bitstream Charter', 'Courier 10 Pitch'}
LOCALIZED_SYSTEM_FONT = ['Font Sistem', 'Järjestelmäfontti', 'Phông chữ Hệ thống', 'Fonte do Sistema']


def _load(name):
    return json.loads((DATA / name).read_text(encoding='utf-8'))


def test_linux_lists_the_type1_faces_the_bundle_adds():
    assert TYPE1 <= set(_load('fonts.json')['lin'])


def test_macos_claims_its_system_font_by_its_localized_names():
    mac = set(_load('fonts.json')['mac'])
    assert set(LOCALIZED_SYSTEM_FONT) <= mac
