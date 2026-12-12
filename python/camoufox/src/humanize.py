"""
Humanized input, the browser's own engine or per-channel engines run by the
driver: this launcher's binding of camoucore.launcher.humanize, whose docstring
says what each setting does.

    from .humanize import myuri, raw

    Camoufox(humanize=True)                     # the browser's engine
    Camoufox(humanize=2.0)                      # the same, moves up to 2 s
    Camoufox(humanize={
        "mouse": myuri(move=my_move),
        "scroll": raw(),
        "settings": {"typing": {"wpm": 70}},
        "seed": 1234,
    })
"""

from camoucore.launcher.humanize import (  # noqa: F401 -- part of this module's API
    CHANNEL_PARTS,
    CHANNELS,
    Engine,
    Humanize,
    Humanizer,
    HumanizeSetting,
    cursory,
    in_browser,
    myuri,
    raw,
)

from ._warnings import WARNINGS_DATA
from .product import PRODUCT

HUMANIZE = Humanizer(PRODUCT, WARNINGS_DATA)

normalize = HUMANIZE.normalize
driven_channels = HUMANIZE.driven_channels
# Run the engines of `humanize` on a Browser or BrowserContext that this
# launcher did not launch in this process, e.g. one from `connect()`.
attach = HUMANIZE.attach
