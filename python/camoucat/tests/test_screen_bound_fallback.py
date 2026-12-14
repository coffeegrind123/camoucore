"""
A screen bound no recorded screen of the drawn OS fits is dropped, not fatal.

The bound (the display a headful launch runs on) is best-effort, and
clamp_screen_to_display() bounds the result afterwards. fpgen raises
RestrictiveConstraints, a subclass of InvalidConstraints, when screens fit but
none of the claimed OS does (a Mac on a 1366x768 display), which the fallback
missed by comparing the class name; and with several OSes it raises a bare
StopIteration. Ported from lang315/camoufox 005d1762a and e0a3ed011 (#677).

Run with:
    cd python && python -m pytest camoucat/tests/test_screen_bound_fallback.py -v
"""

from camoucore.camoucat.fingerprints import Screen, generate_fingerprint


def _screen(fingerprint):
    return fingerprint["screen"]["width"], fingerprint["screen"]["height"]


def test_a_bound_no_mac_screen_fits_is_dropped():
    # Windows and Linux record 1366x768 screens, macOS none that small.
    fingerprint = generate_fingerprint(os="macos", screen=Screen(max_width=1366, max_height=768))
    assert fingerprint["navigator"]["platform"] == "MacIntel"


def test_a_bound_none_of_several_oses_fits_is_dropped():
    # Only a Windows screen is as small as 1088x612.
    fingerprint = generate_fingerprint(os=["macos", "linux"], screen=Screen(max_width=1088, max_height=612))
    assert fingerprint["navigator"]["platform"] in ("MacIntel", "Linux x86_64")


def test_a_bound_that_fits_still_holds():
    for _ in range(20):
        width, height = _screen(generate_fingerprint(os="linux", screen=Screen(max_width=1366, max_height=768)))
        assert width <= 1366 and height <= 768
