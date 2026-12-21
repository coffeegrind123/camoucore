# CamouCore

The [Camoucat](https://github.com/daijro/camoucat) (formerly Camoufox; Firefox)
launcher, `camoucore.camoucat`, and the browser-independent core it is built
on. A launcher keeps only what its engine needs and takes everything else from
the core. `camoucore.camoufox` is the same launcher under its old name, and
in this fork it stays silent about the rename.

Install the launcher through its browser's package, which wraps it under its
own name and pins the browser built with it: `pip install -U "camoucat[geoip]"`
(or the old name, `camoufox`). The launcher's reference is
[camoucat's](https://github.com/coffeegrind123/camoucore/blob/main/python/camoucat/docs/README.md).

The core's modules:

| Module | What it does |
|---|---|
| `product` | `Product` and `Engine`: the launcher's name and old names, cache directory, environment prefix and engine defaults. Every engine-specific choice in the core reads them. |
| `locales`, `territoryInfo.xml` | Locale parsing and region-weighted language choice. |
| `timezones.json` | The timezone names the browsers' ICU knows, which a launch's `timezone` is checked against. |
| `geolocation`, `geoip.yml` | GeoIP lookup of a proxy's exit. The database cache is shared by every launcher. |
| `ip` | Proxy parsing and public IP lookup. |
| `fpgen_model`, `fpgen-model.json` | Installs the pinned fpgen model before fpgen loads. Every launcher pins the same model. |
| `display`, `virtdisplay` | Monitor probing and the Xvfb display for `headless="virtual"`. |
| `cpu_affinity`, `download`, `host` | CPU pinning, verified downloads, host OS and architecture. |

A launcher declares itself once, in its subpackage's `product.py`
(`python/<launcher>/src/product.py` in the repository):

```python
from pathlib import Path
from camoucore import FIREFOX, Product

PRODUCT = Product('camoufox', 'Camoufox', FIREFOX, package=Path(__file__).parent)
```

The TypeScript package (`typescript`, npm `camoucore`) is the twin
of the Python one, with the same launcher at `camoucore/camoucat` (and
`camoucore/camoufox`, its old name). Its data files are this package's;
`pnpm build` copies them into its `dist/`, so each exists once in the
repository.

## Development

This package is developed in the
[camoucore repository](https://github.com/coffeegrind123/camoucore), beside its
TypeScript twin; its README has the commands. Each suite runs on its own, from `python/`:
`pytest core/tests`, `pytest camoucat/tests`.
