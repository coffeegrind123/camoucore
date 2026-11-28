# camoucore (camoufox-free)

A fork of [CamouCore](https://github.com/CamouBrowser/camoucore), the driver
package that holds the Camoufox launcher since daijro/camoufox moved its
Python and TypeScript launchers out of the browser repository
([dfb6f58](https://github.com/daijro/camoufox/commit/dfb6f5881a7a0792510502745604a6027b8fb384)).
This fork drives the [camoufox-free](https://github.com/coffeegrind123/camoufox-free)
browser: it carries the launcher side of camoufox-free's changes, and the
camoufox-free wrapper package installs it. For what CamouCore is and how it is
laid out, read [upstream's README](https://github.com/CamouBrowser/camoucore#readme)
or [About CamouCore](#about-camoucore) below.

This fork follows upstream `main`. Every change it carries is listed below,
with its commits; anything not listed is upstream's.

> [!NOTE]
> Under development: the launcher fixes from camoufox-free are still being
> ported. Until that is done, camoufox-free's own launcher is the complete one.

## What this fork adds

### Removed

- **No telemetry.** Upstream reports anti-bot outcomes per provider, with the
  launcher and browser versions, whether the identity is cross-OS and the
  proxy provider's domain, to `api.camoufox.com` every 10 minutes, on by
  default. The reporter is removed outright, in Python and TypeScript, for both
  launchers: the modules, `antibot-rules.json`, the endpoint and the
  `<NAME>_TELEMETRY` / `DO_NOT_TRACK` switches. `telemetry=` and a `"telemetry"`
  key in a defaults file are still accepted and ignored, so code that turned it
  off keeps working. A test scans both source trees so a sync that brings any of
  it back fails.
  ([cbd3760](https://github.com/coffeegrind123/camoucore/commit/cbd3760657fa44ce22046aae81dcec6daaa1eed0), guard
  [test_no_telemetry.py](python/camoucore/tests/core/test_no_telemetry.py))

### Kept here after upstream removed it

- **Everything the camoufox-free browser reads.** Upstream's
  [33764b0](https://github.com/CamouBrowser/camoucore/commit/33764b0252739f7bdd8ce3b72d7b477673f2bee7) (#15) cut the driver
  down to what daijro/camoufox v159.0-beta.43 reads: eleven config keys
  (`fonts:metrics`, `media:hwCodecs`, the `mediaDevices:` limits,
  `webrtc:hostipv6`, ...), rendering as the claimed OS on a Linux host (font
  prefs, colour scheme, legacy aliases, codec answers), launch rules, viewport
  fit, the resumable browser download and `proxy_optimistic_data`. The
  camoufox-free browser reads all of it, so the cut is reverted. Upstream's
  strict-config mode, which checked keys against beta.43's list, goes with it.
  Upstream's follow-up [9c7f289](https://github.com/CamouBrowser/camoucore/commit/9c7f289f1ba5e2c0c3d45d6859414c580df17fc2)
  (only a generated window is clamped) stays, since the camoufox-free browser
  behaves that way; the two restored tests for daijro/camoufox#1136 (open, not
  in the camoufox-free browser) are dropped as upstream dropped their siblings.
  ([64150de](https://github.com/coffeegrind123/camoucore/commit/64150de67e067d6ceef729c97ba2013f5762d0a8))

### Ported from camoufox-free's launcher

- **camoufox-free is the default browser.** `repos.yml` gains a
  `CamoufoxFree` source and names it the default, so an unpinned fetch, the
  default channel and the release's browser pin all resolve camoufox-free
  releases; `scripts/browser-release.py` refuses to stamp a daijro release.
  Release tags carry a `-cg.N` suffix (`v159.0.1-beta.35-cg.19`) that both
  launchers strip when matching assets.
  ([5ee8241](https://github.com/coffeegrind123/camoucore/commit/5ee824189e74f5150e5342f8aaf699a5f5ef9582),
  [0dd0ec7](https://github.com/coffeegrind123/camoucore/commit/0dd0ec7def31621c51bd09574c4ab5f5ff229098); from
  [68daeb2](https://github.com/coffeegrind123/camoufox-free/commit/68daeb25e5b875c12f7485c3d27632261dd7969f))
- **Downloads retry a 429 or 5xx.** A single GitHub 500 used to fail an install;
  the core download and the browser download now retry transient answers.
  IP-derived positions also get a city-scale accuracy in whole metres, from the
  GeoIP database's radius. ([05e7411](https://github.com/coffeegrind123/camoucore/commit/05e7411f03ceacf81293c4131ce5161d2c972d5f); from
  [6fee36f](https://github.com/coffeegrind123/camoufox-free/commit/6fee36f05286233ea8c854faca4e53123fd283b6),
  [bb7bc29](https://github.com/coffeegrind123/camoufox-free/commit/bb7bc29fd5cf77167cbeffe7fbfbd1d9d0b63b10),
  [9954eac](https://github.com/coffeegrind123/camoufox-free/commit/9954eac531391b0ae56917dccab150dfe81fc568), with lang315)
- **A broken font groups file refuses the launch.** A corrupt or missing
  `groups.json` used to fall back to scanning every OS's fonts, which gives the
  identity fonts its OS does not have.
  ([0ca6179](https://github.com/coffeegrind123/camoucore/commit/0ca61795c6e2ad0df1dd6da48f1d117e2e5eeb37); from
  [b47bf60](https://github.com/coffeegrind123/camoufox-free/commit/b47bf6010aa793111110b40fccc8ab89f9c52f50),
  [c6318aa](https://github.com/coffeegrind123/camoufox-free/commit/c6318aaae9f96cf97e03bb740ebc43e9304ac72e), with lang315)
- **Webcompat interventions follow the claimed OS.**
  `extensions.webcompat.platform_override` is set to the identity's OS, so the
  site interventions Firefox applies are the ones it applies on that OS. A
  caller's pref still wins.
  ([34beb93](https://github.com/coffeegrind123/camoucore/commit/34beb93a2ac171da59032ad9d2e2e2f134132ffc); from
  [09b5fc6](https://github.com/coffeegrind123/camoufox-free/commit/09b5fc6bf897143eedd57d73b8b8e0a936d2ad1d))
- **No canvas noise by default.** The camoufox-free browser has never covered
  the canvas with random readback, and a privacy-hardened canvas reads as
  LibreWolf or Tor Browser rather than stock Firefox, so `canvas_noise`
  defaults to off in both launchers. An explicit `None` still asks for the
  automatic cover for another OS or GPU.
  ([77a9acb](https://github.com/coffeegrind123/camoucore/commit/77a9acb8250014afcd0d17b0de5fb261afb3beb5); from
  [38ef536](https://github.com/coffeegrind123/camoufox-free/commit/38ef536579a3b1284929dfaf544dfb6e124a217e),
  [0e466ea](https://github.com/coffeegrind123/camoufox-free/commit/0e466ead395d6ea05d31d077060ac83c095de393))
- **A drawn ARM CPU computes as the host for now.** ARM64 emulation gives
  ARM's bits but runs canvas composites far slower than native on x86-64,
  which a page can time, and macOS identities draw ARM almost always. A drawn
  ARM CPU sends no `general.cpu_identity`; one the caller names (`cpu=`, or
  `cpu:arch` / `cpu:manufacturer` in config) keeps the emulation, and
  `cpuIdentityArmWhenDrawn` in `launcher-constants.json` turns it back on.
  ([5d0a688](https://github.com/coffeegrind123/camoucore/commit/5d0a68842104d6ae341b678e50ac721961c6f77a); from
  [c072827](https://github.com/coffeegrind123/camoufox-free/commit/c0728275f5bee2bc7a16c71d0a810ebb3cb114c1))
- **One GPU per launch and per context.** An explicit `webgl_config` beside a
  preset kept the preset's vendor and renderer over the other GPU's measured
  parameters; the explicit pair now replaces them. A context that claims
  another GPU also answers `getParameter` limits, extensions and shader
  precisions from that GPU's tables, sent per context through
  `window.setWebGLConfig()`, which the camoufox-free browser reads.
  ([7129a5e](https://github.com/coffeegrind123/camoucore/commit/7129a5ed01a3d1b16feead9f7ce90e2967f27c37); from
  [6932314](https://github.com/coffeegrind123/camoufox-free/commit/6932314b3b76380af9ab4c714d069c02f9e7f2be),
  [36b27d7](https://github.com/coffeegrind123/camoufox-free/commit/36b27d7e6d6fe5afe9cc651fffc65b675eb6dfd5), with Aljaz Kundi and Introvert)
- **`gpu_passthrough`: render on the host's real GPU.** A Linux container on
  Windows can render canvas and WebGL on the host GPU through WSL's d3d12
  driver while claiming Windows Firefox on that GPU. With `gpu_passthrough`
  the launch reads the host's unsanitised renderer, refuses unless it is
  hardware from the claimed GPU's vendor, leaves the canvas uncovered, gives
  WebGPU the host's adapter and, for a Windows identity off Windows, reports
  Windows' D3D12 adapter limits (`webGpu:limits`). `passthrough=True` refuses
  it, and Camouwolf refuses it as Camoufox's option.
  ([e22e98d](https://github.com/coffeegrind123/camoucore/commit/e22e98d611bd2eb565e55ef9a57c405421669bc4),
  [9764207](https://github.com/coffeegrind123/camoucore/commit/9764207cdc9a90b8bf719865ed72a262e633f64b); from
  [aaf96d7](https://github.com/coffeegrind123/camoufox-free/commit/aaf96d7a94641757d88fff876dcd8b17d13b689a),
  [f7c27c8](https://github.com/coffeegrind123/camoufox-free/commit/f7c27c8681e55480b6f3f434b7a2e0e3a535598d))
- **Contexts report the launch's cores.** Each context drew its own
  `navigator.hardwareConcurrency` while workers saturate at the launch's
  count, so a context could claim 16 cores in a browser that measures 6.
  Contexts now report the launch's count. An explicit `no_viewport` also drops
  a preset's viewport and scale factor.
  ([d9c24c0](https://github.com/coffeegrind123/camoucore/commit/d9c24c0f06f0d38aa4b63fd06e2e2ed1314501f4); from
  [f47173c](https://github.com/coffeegrind123/camoufox-free/commit/f47173c5d2c79a0172a1e23586805c815cbb2eed),
  [9105041](https://github.com/coffeegrind123/camoufox-free/commit/910504119347980a668293db79a2c1b7c181f849),
  [1fcfad6](https://github.com/coffeegrind123/camoufox-free/commit/1fcfad6245cf91797d80d3943903cbf46ec3b017), with lang315 and Introvert)

### Build, releases and defaults

- **No releases from this fork's workflow.** The release workflow is disabled
  here and no `v*` tag is pushed; the camoufox-free wrapper pins this fork by
  commit. CI (`tests.yml`) runs on every push to `main`.

## Maintenance

- **Upstream syncs** are reviewed line by line before they are merged: anything
  that adds a network call or telemetry, removes or weakens what the
  camoufox-free browser relies on, or flips a default toward detectability is
  not taken as is, and the sync notes say what was kept.
- **This list is rebuilt from evidence** after every upstream sync and every
  port: `git log up/main..origin/main` lists the candidates, and an item leaves
  the list only when upstream carries the same behaviour.
- [AGENTS.md](AGENTS.md) has the rules for changing anything here.

## About CamouCore
The browser drivers of the Camou browsers, as one package per registry:
**camoucore** on PyPI and npm. It holds the browser-independent core, the
launchers built on it, and, on npm, an MCP server.

| Python | npm | What it is |
|---|---|---|
| `camoucore` | `camoucore` | The core: product and engine, locales, GeoIP, proxies, the fpgen model pin, virtual displays, passthrough, the defaults file. [Its README](python/camoucore/README.md) lists the modules. |
| `camoucore.camoufox` | `camoucore/camoufox` | The launcher for Camoufox, an anti-detect Firefox. [Its reference](python/camoucore/docs/camoufox.md) lists every launch option; [the npm one](typescript/camoucore/docs/camoufox.md) covers the TypeScript API. |
| `camoucore.camouwolf` | `camoucore/camouwolf` | The launcher for Camouwolf, an anti-detect Chromium. [Its reference](python/camoucore/docs/camouwolf.md) covers every launch option. |
| | `camoucore/mcp` | An MCP server that lets an agent drive a launcher's browser, run as `npx camoufox mcp`. [Its README](typescript/camoucore/docs/mcp.md) shows how. |

The package is released at one version ([RELEASING.md](RELEASING.md)), tested
against each launcher's newest browser release and stamped with it. Users
install a launcher through its browser repository's package
(`pip install -U "camoufox[geoip]"`, `npm install camoufox playwright-core`),
a small wrapper that pins one camoucore release and the browser built with it,
so the import package and CLI are named after the launcher
([RELEASING.md](RELEASING.md), "The wrapper packages").
[AGENTS.md](AGENTS.md) has the rules for changing anything here.

## Issues

A bug in a launch option, the identity a launcher draws, or the Python or npm
API belongs here. A bug in what the browser itself reports, renders or leaks
belongs in that browser's repository
([camoufox-free](https://github.com/coffeegrind123/camoufox-free) for this
fork's Camoufox, [camouwolf](https://github.com/CamouBrowser/camouwolf)).

## Development

Python 3.11 or newer, Node 22.15 or newer, pnpm 10 (`corepack enable`).

```bash
# Python: the package, editable; one pytest run per suite
python3 -m venv .venv
.venv/bin/pip install -r python/requirements-dev.txt -e 'python/camoucore[geoip]'
cd python/camoucore
for suite in core camoufox camouwolf; do
  xvfb-run -a ../../.venv/bin/python -m pytest "tests/$suite" -q
done
cd ../..

# TypeScript: one pnpm workspace, one package
pnpm install
cd typescript/camoucore
pnpm typecheck && pnpm check && pnpm build && pnpm check:pack
CAMOUWOLF_PYTHON=../../.venv/bin/python pnpm golden    # re-record camouwolf's committed goldens
# Every suite (core, camoufox, camouwolf, mcp), or one with pnpm test:<suite>.
# camoufox records its goldens from CAMOUFOX_PYTHON on every run.
CAMOUFOX_PYTHON=../../.venv/bin/python WAYLAND_DISPLAY= xvfb-run -a pnpm test

# The MCP server against a real browser: CAMOUCORE_MCP_LAUNCHER=camouwolf and
# CAMOUWOLF_EXECUTABLE_PATH run its real-browser test
pnpm test:mcp
```

No test downloads a browser: point `<LAUNCHER>_EXECUTABLE_PATH` at one.
`python3 scripts/set-version.py --check` and `scripts/check-test-inputs.sh` are
CI's static checks.
