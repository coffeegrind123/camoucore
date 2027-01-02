# camoucore (camoucat-pro-free)

A fork of [CamouCore](https://github.com/CamouBrowser/camoucore), the driver
package that holds the Camoufox launcher since daijro/camoufox moved its
Python and TypeScript launchers out of the browser repository
([dfb6f58](https://github.com/daijro/camoufox/commit/dfb6f5881a7a0792510502745604a6027b8fb384)).
This fork drives the [camoucat-pro-free](https://github.com/coffeegrind123/camoucat-pro-free)
browser: it carries the launcher side of camoucat-pro-free's changes, and the
camoucat-pro-free wrapper package installs it. For what CamouCore is and how it is
laid out, read [upstream's README](https://github.com/CamouBrowser/camoucore#readme)
or [About CamouCore](#about-camoucore) below.

This fork follows upstream `main`. Every change it carries is listed below,
with its commits; anything not listed is upstream's.

## What this fork adds

### Removed

- **No telemetry.** Upstream reports anti-bot outcomes per provider, with the
  launcher and browser versions, whether the identity is cross-OS and the
  proxy provider's domain, to `api.camoubrowser.com` (`api.camoufox.com`
  before 2026-12-20) every 10 minutes, on by
  default. The reporter is removed outright, in Python and TypeScript, for both
  launchers: the modules, `antibot-rules.json`, the endpoint and the
  `<NAME>_TELEMETRY` / `DO_NOT_TRACK` switches. `telemetry=` and a `"telemetry"`
  key in a defaults file are still accepted and ignored, so code that turned it
  off keeps working. A test scans both source trees so a sync that brings any of
  it back fails.
  ([cbd3760](https://github.com/coffeegrind123/camoucore/commit/cbd3760657fa44ce22046aae81dcec6daaa1eed0), guard
  [test_no_telemetry.py](python/core/tests/test_no_telemetry.py))
- **No MCP server.** Upstream ships an MCP server on npm that lets an agent
  drive a launcher's browser (`camoucore/mcp`, run as `npx camoufox mcp`). It
  is removed here, with its SDK, `@modelcontextprotocol/sdk`, whose 17 direct
  dependencies (express, hono, jose, zod and others) brought 92 packages into
  every npm install. `<launcher> mcp` is now an unknown command; the launchers
  and their APIs are unchanged. A test scans both source trees, `package.json`
  and the lockfile so a sync that brings it back fails.
  ([a27cfbf](https://github.com/coffeegrind123/camoucore/commit/a27cfbfb6b7f73e1275c518f1695aa96757834e2), guard
  [test_no_mcp_server.py](python/core/tests/test_no_mcp_server.py))
- **No Camouwolf.** Upstream also ships Camouwolf, a Chromium anti-detect
  launcher, in the same package (`camoucore.camouwolf`, `camoucore/camouwolf`).
  This fork maintains only the camoucat-pro-free browser, so the launcher, its
  tests, goldens and data, its packaging entries and the Chromium-only core
  code (the `CHROMIUM` engine) are removed; `Product` and `Engine` stay, with
  Firefox the one engine. camoufox's launcher and APIs are unchanged. A test
  scans both trees, `package.json` and `pyproject.toml` so a sync that brings
  it back fails.
  ([89763d3](https://github.com/coffeegrind123/camoucore/commit/89763d3376b5f146d61cccb56cf5589b1da8d39d), guard
  [test_no_camouwolf.py](python/core/tests/test_no_camouwolf.py))
- **No Camoucat Pro client.** Upstream's 0.9.0 adds a client for its paid
  Camoucat Pro service to the camoucat launcher
  ([b4c9cde](https://github.com/CamouBrowser/camoucore/commit/b4c9cde8e6edac77458709c3eea2c6e603cb6974) and its follow-ups): an account key, leases
  minted and released at `api.camoufox.com`, Pro build downloads and updates,
  profile sync, managed proxies, and host profiles that send the machine's
  OS, GPU, cores, memory and screen, and what a page reads of them, to that
  API. None of it is taken: not the modules, their wiring into the launchers
  and the CLI, the `pro` extra and its npm dependencies, nor the defaults-file
  keys (`managed`, `profile`, `warm_plan`, `hardware`, `farm_gpu`). The
  telemetry guard fails on the API's host names, the old and the new, and on
  the client's modules and markers. The TypeScript `passthrough` option is
  upstream's without its lease, profile and `farm_gpu` parts. Upstream's 0.9.4
  adds `camera(page)`, which plays a video as a page's camera
  ([36ee2bd](https://github.com/CamouBrowser/camoucore/commit/36ee2bd70a0cf37b638b676a6436228a8b91b2eb)). It works only in a Pro build, which
  takes the setting out of the page's init scripts, so it is not taken; the
  `camera=True` option, which draws an identity that has a webcam, is.
  ([6cdb3e8](https://github.com/coffeegrind123/camoucore/commit/6cdb3e81fc3c3e2e012b99ae6af5392b72e62bfd), [5861ae5](https://github.com/coffeegrind123/camoucore/commit/5861ae5090eb7da0abec3e0d5a1e035a9fad8812), guard [test_no_telemetry.py](python/core/tests/test_no_telemetry.py))

### Kept here after upstream removed it

- **What the camoucat-pro-free browser reads.** Upstream's
  [33764b0](https://github.com/CamouBrowser/camoucore/commit/33764b0252739f7bdd8ce3b72d7b477673f2bee7) (#15) cut the driver
  down to what daijro/camoufox v159.0-beta.43 reads: eleven config keys,
  rendering as the claimed OS on a Linux host (font prefs, colour scheme,
  legacy aliases, codec answers), launch rules, viewport fit, the resumable
  browser download and `proxy_optimistic_data`. This fork keeps the rendering,
  viewport fit and `proxy_optimistic_data` (upstream's 0.10.0 brought the
  launch rules back),
  and the two cut keys camoucat-pro-free's `properties.json` declares,
  `fonts:metrics` and `media:hwCodecs`. (The resumable download was dropped
  at the 2026-12-12 sync: nothing ever set the partial file it resumed from.)
  The other nine (the `mediaDevices:`
  capture limits and channel counts, `webrtc:hostipv6`,
  `geolocation:systemPermission`, `AudioContext:outputLatencyDelayMs` and the
  two Windows font load times) are in neither browser's `properties.json` and
  are not written. Upstream's strict-config mode is kept, checking against
  camoucat-pro-free's `properties.json` instead of beta.43's:
  `CAMOUFOX_STRICT_CONFIG=1` makes an undeclared key raise `UnknownProperty`,
  and the camoufox unit suite and CI's integration job set it.
  Upstream's follow-up [9c7f289](https://github.com/CamouBrowser/camoucore/commit/9c7f289f1ba5e2c0c3d45d6859414c580df17fc2)
  (only a generated window is clamped) stays, since the camoucat-pro-free browser
  behaves that way; the two restored tests for daijro/camoufox#1136 (open, not
  in the camoucat-pro-free browser) are dropped as upstream dropped their siblings.
  ([64150de](https://github.com/coffeegrind123/camoucore/commit/64150de67e067d6ceef729c97ba2013f5762d0a8),
  [aeef973](https://github.com/coffeegrind123/camoucore/commit/aeef973efd5995b2b47fbced6a94b290eb0c6304),
  [531ee59](https://github.com/coffeegrind123/camoucore/commit/531ee591d5e40106f33242bdb6b619bd44f06429); guard
  [test_removed_config_keys.py](python/camoucat/tests/test_removed_config_keys.py))
- **A context's screen holds the launch window, or the context is refused.**
  The window is process-wide and every page reports where it is, so a
  `NewContext()` identity draws a recorded screen of its OS that holds it
  there. An OS with no such screen raises a `ValueError` naming the window
  and the screen it needs, where fpgen raised `RestrictiveConstraints` (and
  the TypeScript launcher claimed any screen); a context of no OS draws among
  the OSes that have one. Upstream cut context screen fitting in 33764b0.
  ([22545f7](https://github.com/coffeegrind123/camoucore/commit/22545f7685f46f7e99fa3d0fcc89b62d1adbd3da); test
  [test_context_geometry.py](python/camoucat/tests/test_context_geometry.py))
- **A drawn window position stays on a caller's screen.** With a caller's
  screen or window and no position, the position fpgen drew on its own
  screen is moved onto the claimed one, so the launch's contexts do not draw
  a larger screen to hold a window off it. Upstream's 9c7f289 dropped this
  clamp with the rest of daijro/camoufox#1136; sizes are still kept as given.
  A window already in stock's maximized form (the available area plus its
  borders, at -8,-8) keeps its position.
  ([61a7a6d](https://github.com/coffeegrind123/camoucore/commit/61a7a6d8266ebf808f4abc26bd7c229ddc772c98),
  [3c51514](https://github.com/coffeegrind123/camoucore/commit/3c51514b650ba47fccc6d5d39effaf497c518ca1); test
  [test_launch_geometry.py](python/camoucat/tests/test_launch_geometry.py))

- **Identities are drawn from fpgen.** Upstream's 0.9.0 replaces fpgen with
  BrowserForge 2 in the camoucat launcher
  ([3116779](https://github.com/CamouBrowser/camoucore/commit/3116779ffff2bd2d1ed3a53c1a5c0495035299ca), with [d27a273](https://github.com/CamouBrowser/camoucore/commit/d27a273871dcf2ee211cc151e14fe4ad65ceef41)), which changes
  the distribution of every drawn value. This fork keeps fpgen and the model
  pin, and with it everything built on fpgen's traces (the host-limit filter
  on recorded GPUs, the screen-bound fallback, context screens),
  until the switch has been measured against the camoucat-pro-free
  browser: how often a Windows or macOS GPU's record has no WebGL2 values,
  whether an Intel Mac can still be drawn on Firefox 159, and that no desktop
  launch draws a mobile identity. So the npm package still needs Node 22.15.
- **The host GPU probe.** Upstream's
  [58d8434](https://github.com/CamouBrowser/camoucore/commit/58d8434240a8726e27a40b37e48678392b591db1) stops reading the host's GPU: an identity
  on the host's OS that names no GPU writes no GPU at all, and an identity
  that claims one gets no WebGPU adapter. This fork keeps the probe and its
  cache, since a launch on another OS filters recorded GPUs to the limits the
  host honours, a host rendering on llvmpipe gets the bundled llvmpipe's
  limits written over the driver's (written nothing, it would report limits
  no stock llvmpipe has), and `gpu_passthrough` hands WebGPU the host's
  adapter.

- **An identity on another OS needs no flag.** Upstream's 0.10.0 makes a
  standard launch claim the host's OS, and raises `UnsupportedOSSpoof` for any
  other, whether `os`, `cpu`, a fingerprint, a preset, a user agent or a context
  asks for it, unless `i_know_what_im_doing=True` or a Camoucat Pro build
  ([7526766](https://github.com/CamouBrowser/camoucore/commit/75267665e2ca336adbb23bc10810616e3b2739e1)). Here `os` left out still draws from fpgen's
  real-world mix and every OS launches, because this fork's browser renders as
  the claimed OS.

### Ported from camoucat-pro-free's launcher

- **camoucat-pro-free is the default browser.** `repos.yml` gains a
  `CamoucatProFree` source (listing the repository's old name,
  coffeegrind123/camoufox-free, too) and names it the default, so an unpinned fetch, the
  default channel and the release's browser pin all resolve camoucat-pro-free
  releases; `scripts/browser-release.py` refuses to stamp a daijro release.
  Release tags carry a `-cg.N` suffix (`v159.0.1-beta.35-cg.19`) that both
  launchers strip when matching assets.
  ([5ee8241](https://github.com/coffeegrind123/camoucore/commit/5ee824189e74f5150e5342f8aaf699a5f5ef9582),
  [0dd0ec7](https://github.com/coffeegrind123/camoucore/commit/0dd0ec7def31621c51bd09574c4ab5f5ff229098),
  [921566d](https://github.com/coffeegrind123/camoucore/commit/921566d3600901d8269887a898d959850e181da9); from
  [68daeb2](https://github.com/coffeegrind123/camoucat-pro-free/commit/68daeb25e5b875c12f7485c3d27632261dd7969f))
- **Downloads retry a 429 or 5xx.** A single GitHub 500 used to fail an install;
  the core download and the browser download now retry transient answers.
  IP-derived positions also get a city-scale accuracy in whole metres, from the
  GeoIP database's radius. ([05e7411](https://github.com/coffeegrind123/camoucore/commit/05e7411f03ceacf81293c4131ce5161d2c972d5f); from
  [6fee36f](https://github.com/coffeegrind123/camoucat-pro-free/commit/6fee36f05286233ea8c854faca4e53123fd283b6),
  [bb7bc29](https://github.com/coffeegrind123/camoucat-pro-free/commit/bb7bc29fd5cf77167cbeffe7fbfbd1d9d0b63b10),
  [9954eac](https://github.com/coffeegrind123/camoucat-pro-free/commit/9954eac531391b0ae56917dccab150dfe81fc568), with lang315)
- **A broken font groups file refuses the launch.** A corrupt or missing
  `groups.json` used to fall back to scanning every OS's fonts, which gives the
  identity fonts its OS does not have.
  ([0ca6179](https://github.com/coffeegrind123/camoucore/commit/0ca61795c6e2ad0df1dd6da48f1d117e2e5eeb37); from
  [b47bf60](https://github.com/coffeegrind123/camoucat-pro-free/commit/b47bf6010aa793111110b40fccc8ab89f9c52f50),
  [c6318aa](https://github.com/coffeegrind123/camoucat-pro-free/commit/c6318aaae9f96cf97e03bb740ebc43e9304ac72e), with lang315)
- **Webcompat interventions follow the claimed OS.**
  `extensions.webcompat.platform_override` is set to the identity's OS, so the
  site interventions Firefox applies are the ones it applies on that OS. A
  caller's pref still wins.
  ([34beb93](https://github.com/coffeegrind123/camoucore/commit/34beb93a2ac171da59032ad9d2e2e2f134132ffc); from
  [09b5fc6](https://github.com/coffeegrind123/camoucat-pro-free/commit/09b5fc6bf897143eedd57d73b8b8e0a936d2ad1d))
- **No canvas noise by default.** The camoucat-pro-free browser has never covered
  the canvas with random readback, and a privacy-hardened canvas reads as
  LibreWolf or Tor Browser rather than stock Firefox, so `canvas_noise`
  defaults to off in both launchers. An explicit `None` still asks for the
  automatic cover for another OS or GPU.
  ([77a9acb](https://github.com/coffeegrind123/camoucore/commit/77a9acb8250014afcd0d17b0de5fb261afb3beb5); from
  [38ef536](https://github.com/coffeegrind123/camoucat-pro-free/commit/38ef536579a3b1284929dfaf544dfb6e124a217e),
  [0e466ea](https://github.com/coffeegrind123/camoucat-pro-free/commit/0e466ead395d6ea05d31d077060ac83c095de393))
- **A drawn ARM CPU is emulated only on a build that runs it fast.** ARM64
  emulation gives ARM's bits, but on a build without the speed-up it runs
  canvas composites 6-87x slower than native on x86-64, which a page can
  time, and macOS identities draw ARM almost always. A drawn ARM CPU gets
  `general.cpu_identity` 3 when the browser it launches ships a
  `capabilities.json` saying `"armEmulation": "fast"`, and otherwise computes
  as the host; one the
  caller names (`cpu=`, or `cpu:arch` / `cpu:manufacturer` in config) always
  gets the emulation, and `cpuIdentityArmWhenDrawn` in
  `launcher-constants.json` forces it on any build.
  ([5d0a688](https://github.com/coffeegrind123/camoucore/commit/5d0a68842104d6ae341b678e50ac721961c6f77a),
  [cb47f2b](https://github.com/coffeegrind123/camoucore/commit/cb47f2b0347a184a2122bf97401bcf9642e24369),
  [60cc55d](https://github.com/coffeegrind123/camoucore/commit/60cc55def53ee1d71f5bf30befee619f658b7529); from
  [c072827](https://github.com/coffeegrind123/camoucat-pro-free/commit/c0728275f5bee2bc7a16c71d0a810ebb3cb114c1))
- **One GPU per launch and per context.** An explicit `webgl_config` beside a
  preset kept the preset's vendor and renderer over the other GPU's measured
  parameters; the explicit pair now replaces them. A context that claims
  another GPU also answers `getParameter` limits, extensions and shader
  precisions from that GPU's tables, sent per context through
  `window.setWebGLConfig()`, which the camoucat-pro-free browser reads.
  ([7129a5e](https://github.com/coffeegrind123/camoucore/commit/7129a5ed01a3d1b16feead9f7ce90e2967f27c37); from
  [6932314](https://github.com/coffeegrind123/camoucat-pro-free/commit/6932314b3b76380af9ab4c714d069c02f9e7f2be),
  [36b27d7](https://github.com/coffeegrind123/camoucat-pro-free/commit/36b27d7e6d6fe5afe9cc651fffc65b675eb6dfd5), with Aljaz Kundi and Introvert)
- **`gpu_passthrough`: render on the host's real GPU.** A Linux container on
  Windows can render canvas and WebGL on the host GPU through WSL's d3d12
  driver while claiming Windows Firefox on that GPU. With `gpu_passthrough`
  the launch reads the host's unsanitised renderer, refuses unless it is
  hardware from the claimed GPU's vendor, leaves the canvas uncovered, gives
  WebGPU the host's adapter and, for a Windows identity off Windows, reports
  Windows' D3D12 adapter limits (`webGpu:limits`). `passthrough=True` refuses
  it.
  ([e22e98d](https://github.com/coffeegrind123/camoucore/commit/e22e98d611bd2eb565e55ef9a57c405421669bc4),
  [9764207](https://github.com/coffeegrind123/camoucore/commit/9764207cdc9a90b8bf719865ed72a262e633f64b); from
  [aaf96d7](https://github.com/coffeegrind123/camoucat-pro-free/commit/aaf96d7a94641757d88fff876dcd8b17d13b689a),
  [f7c27c8](https://github.com/coffeegrind123/camoucat-pro-free/commit/f7c27c8681e55480b6f3f434b7a2e0e3a535598d))
- **Contexts report the launch's cores.** Each context drew its own
  `navigator.hardwareConcurrency` while workers saturate at the launch's
  count, so a context could claim 16 cores in a browser that measures 6.
  Contexts now report the launch's count. An explicit `no_viewport` also drops
  a preset's viewport and scale factor.
  ([d9c24c0](https://github.com/coffeegrind123/camoucore/commit/d9c24c0f06f0d38aa4b63fd06e2e2ed1314501f4); from
  [f47173c](https://github.com/coffeegrind123/camoucat-pro-free/commit/f47173c5d2c79a0172a1e23586805c815cbb2eed),
  [9105041](https://github.com/coffeegrind123/camoucat-pro-free/commit/910504119347980a668293db79a2c1b7c181f849),
  [1fcfad6](https://github.com/coffeegrind123/camoucat-pro-free/commit/1fcfad6245cf91797d80d3943903cbf46ec3b017), with lang315 and Introvert)
- **The claimed OS's window frame.** The browser reports `outerWidth` /
  `outerHeight` as the content area plus a frame; the launcher now sends the
  claimed OS's frame per scale factor (`window.frame*`), so a Windows identity
  on Linux measures Windows' borders and toolbars, and a window filling the
  available area is presented maximized, as stock presents one. A context's
  viewport never exceeds the launch window: a larger one was an impossible
  inner-larger-than-outer geometry, and is now clamped with a warning.
  ([04df3bc](https://github.com/coffeegrind123/camoucore/commit/04df3bc0bee24a25051300505ca8c6a3604c94b6); from [0e59d09](https://github.com/coffeegrind123/camoucat-pro-free/commit/0e59d094513c2783899f5914c682e4c927d7e4b3), [ce6e927](https://github.com/coffeegrind123/camoucat-pro-free/commit/ce6e9272eb505cb66163e60bbcabfeec4ec19c80), [3924094](https://github.com/coffeegrind123/camoucat-pro-free/commit/39240942ecd1e20088209001414b64a1d621d4b5),
  [eb36bf5](https://github.com/coffeegrind123/camoucat-pro-free/commit/eb36bf55c82d38c92dcaace610085c724e12796b), [1fcfad6](https://github.com/coffeegrind123/camoucat-pro-free/commit/1fcfad6245cf91797d80d3943903cbf46ec3b017), with lang315)
- **Rendering follows the claimed OS on any other host.** camoucore applied
  claimed-OS rendering only on a Linux host. Font prefs diffed against the
  host's own build, DirectWrite metrics and Windows' colours, codec answers
  (macOS too, plus hardware codecs) and subpixel glyph positioning now apply
  whenever the host's OS is not the claimed one. camoucore's newer measured
  Windows colours are kept.
  ([3714f1b](https://github.com/coffeegrind123/camoucore/commit/3714f1bdf04b2dca982b7d37d4a3d2ab8002d2b5); from [51dfed2](https://github.com/coffeegrind123/camoucat-pro-free/commit/51dfed22ff39a1bca9e1ab982b97b8c44292c534), [806329a](https://github.com/coffeegrind123/camoucat-pro-free/commit/806329ab64dcf271802b672b57cae1ca7ac34ec6), [8fa6bd8](https://github.com/coffeegrind123/camoucat-pro-free/commit/8fa6bd86d751734ce2bd209aab4e01392aa7580e),
  [c8cd204](https://github.com/coffeegrind123/camoucat-pro-free/commit/c8cd20423c9640bbb381fc33a293c33ccbbddadf), [7c8e6a9](https://github.com/coffeegrind123/camoucat-pro-free/commit/7c8e6a9d8b3312846c26fe8e31984c10a1d3d6c6))
- **Font data matches what the camoucat-pro-free bundle renders.** Identities
  draw upstream's recorded Firefox font lists whole (44621ab), except the one
  Linux list whose only family is the browser's own Twemoji Mozilla, which
  leaves a page no text face. The essential floor a native identity claims
  holds only names every OS version's base has (upstream's gives macOS Sonoma
  `PingFang MO`, and Windows `Script`, which stock Firefox on Windows 11 does
  not answer). `fonts.json` also lists the localized names of macOS's system
  font, which render, for a caller that passes them.
  ([5a6c323](https://github.com/coffeegrind123/camoucore/commit/5a6c32332a77240ca97a104b1dd75b85bc95eda9), [38deecf](https://github.com/coffeegrind123/camoucore/commit/38deecf1541174456f78014e596a394b175b43d7), [60c736e](https://github.com/coffeegrind123/camoucore/commit/60c736efdc43b1589be03b9483f404aa163894a7); from [ae1f515](https://github.com/coffeegrind123/camoucat-pro-free/commit/ae1f51504418287b2f8dbedc4650073f72e48207), [7622198](https://github.com/coffeegrind123/camoucat-pro-free/commit/7622198099d328d1d41a22d8c05d096a236763f4), with lang315)
- **A Windows identity claims its dialog font.** Firefox draws form controls in
  "MS Shell Dlg 2", a name every Windows maps to Tahoma and no recorded list
  holds. The browser draws a mapped name only when the list claims it, so the
  controls fell to the default font. The name joins every Windows list.
  Upstream's 0.9.4 puts it in its recorded lists
  ([682e1e5](https://github.com/CamouBrowser/camoucore/commit/682e1e583ef9c1d7864b4ac60a6bd614e79abe1a)), taken here; this fork also adds it to a
  list the caller passes in `fonts`.
  ([d9eb78f](https://github.com/coffeegrind123/camoucore/commit/d9eb78fea41bd9f6ca03d834500a0bebeaa9a6cd),
  `test_windows_dialog_font.py`)
- **A context speaks its own locale's voices.** The Windows voice list is the
  display language's pack, so a context with another locale drew the launch's
  voices. Each context now draws voices for its own locale (Playwright's
  language-list form accepted), and voice names reach the browser one per line,
  since Windows names hold commas ("Microsoft Hanhan - Chinese (Traditional,
  Taiwan)") and a comma-separated list lost them.
  ([239b6f0](https://github.com/coffeegrind123/camoucore/commit/239b6f0fb6dda5ac27ca21f9de47d9e08818ca38); from [3117ae5](https://github.com/coffeegrind123/camoucat-pro-free/commit/3117ae5db2e9dc2e6b52c9ed12862b99c8208db8), [99cb7ba](https://github.com/coffeegrind123/camoucat-pro-free/commit/99cb7ba84974a054964ae8796d41ec33de8bad15), with Introvert)
- **SOCKS5 proxies are validated before use.** `socks5h` and credentials in the
  URL are accepted, a port is required, a caller's `CAMOU_PROXY_CREDENTIALS` map
  is honoured, and a malformed proxy is refused before any lookup instead of
  leaking through a direct connection. Explicit credentials replace those in
  the URL instead of producing two `@`s.
  ([a2f0533](https://github.com/coffeegrind123/camoucore/commit/a2f0533e39d85dbbb1a21b3fb21b087dc417b66d); from [29b467f](https://github.com/coffeegrind123/camoucat-pro-free/commit/29b467fd6fa2e7f82b85a3a2b43eb9eea183c4ce), after liasica's
  [2f0be40](https://github.com/liasica/camoufox/commit/2f0be400e53b88bb9b00b3faf2356503ae9dbfab))
- **`low_bandwidth` for proxies billed per byte.** Three levels, each including
  the one before: a 2 GiB disk cache, which a page cannot see; then Firefox's
  cellular media preload, no link prefetch and no web fonts (warns: a page can
  see them); then blocked images. `block_images` now defaults to unset (images
  still load), so level 3 is reachable.
  ([55a97e4](https://github.com/coffeegrind123/camoucore/commit/55a97e4f20390c181a44c34cc8e3f31f2697d02b); from [252d706](https://github.com/coffeegrind123/camoucat-pro-free/commit/252d706d0ad5b6f3e92f1320d2fc8460b2b2f552))
- **`humanize=True` is the browser's own engine.** `True`, or the longest cursor
  move in seconds, runs the camoucat-pro-free browser's in-browser engine (Cursory,
  or mousecrack with `humanize_engine='mousecrack'`): each move planned from
  where the cursor is, presses and wheel notches paced as a person's, nothing in
  the driver. A dict still runs myuri or raw engines in the driver, so code that
  relied on `True` meaning myuri passes `{}`.
  ([d13d716](https://github.com/coffeegrind123/camoucore/commit/d13d71679cc00dc0f0a9970d7823a253d6a32cfc); from [529a730](https://github.com/coffeegrind123/camoucat-pro-free/commit/529a730125862d65dd6085e05c398ae9bd2aabb4))
- **myuri's cursory is pinned exactly.** Upstream pins `myuri` to one release,
  but myuri takes any `cursory` 2.x (PyPI) and `cursory-js` ^2.1.0 (npm), so a
  new cursory release would reach users unreviewed. Both are pinned to 2.1.0,
  the release read for network access, telemetry and feature gating (none
  found). pnpm's one-day hold on new releases applies to myuri here too;
  upstream lifts it for myuri and browserforge-js. ([bddb3b9](https://github.com/coffeegrind123/camoucore/commit/bddb3b9d90443c5568628e1e39cd1d52e9ef1573); from
  [6d6892e](https://github.com/coffeegrind123/camoucat-pro-free/commit/6d6892ede95b5997be5aed345b6e3b8995249d0a))

### Other launcher fixes

- **A caller's locale replaces geoip's whole.** geoip's US draw carries
  `locale:script` Latn, so `locale="zh-TW"` launched as `zh-Latn-TW`, a tag no
  Firefox reports, and a caller's own `locale:language`/`locale:region` got the
  script too. Ported from lang315's
  [00f8afc8f](https://github.com/lang315/camoufox/commit/00f8afc8f586e24e40b3d0e5c0156ef6a7be6db2).
  ([ef02bfc](https://github.com/coffeegrind123/camoucore/commit/ef02bfc30177d5c5140f79c8abb7933b7fc1cca7), `test_launch_environment.py`, `launch.test.ts`)
- **Two launches at once keep each other's settings.** Launchers wrote
  `config.json` in place and read a half-written one as empty, so a launch
  beside another lost the user's channel or pinned build. The file is now
  replaced in one step and changed under a lock file that Python and Node
  launchers share. Based on lang315's
  [d410713f1](https://github.com/lang315/camoufox/commit/d410713f1bf0d6bd5e9ed5d85479efa4a2b2f798) and
  [e7eee85d0](https://github.com/lang315/camoufox/commit/e7eee85d0a88c2c94ede227c8a9fd1080758527c).
  On Windows the lock's holder no longer waits for itself, which cost the first
  launch 2 to 4 s.
  ([7fda4d7](https://github.com/coffeegrind123/camoucore/commit/7fda4d7828c175daa5f2dd6f71064f4d3632b338),
  [ffe6d4f](https://github.com/coffeegrind123/camoucore/commit/ffe6d4fa7b588f3892c5b05fb7a10e0fa53d6d77), `test_multiversion.py`, `launcher-multiversion.test.ts`)
- **Threads refresh a database safely.** Two threads writing the same file shared
  one temporary name, which raised `FileNotFoundError` or installed half a
  file. Found by lang315's
  [0a7a1d211](https://github.com/lang315/camoufox/commit/0a7a1d2119f18e330b6293349a2f06e4ebd7a699).
  ([c6cdcf1](https://github.com/coffeegrind123/camoucore/commit/c6cdcf1d1cc7cb0d216c6bdd580b0d1551f1d6d8), `test_write_atomic.py`)
- **`headless="virtual"` starts under WSLg.** WSLg mounts `/tmp/.X11-unix`
  read-only, where Xvfb can create no socket. It now starts on its abstract
  socket alone, from `:99` up. Ported from lang315's
  [31039f404](https://github.com/lang315/camoufox/commit/31039f404cef4ebdd60a2d177ab511fa0d559b41).
  ([ffb3672](https://github.com/coffeegrind123/camoucore/commit/ffb36724c3d46007ec5e8285f7a3a8eb8443bb5d), `test_virtdisplay.py`, `virtdisplay.test.ts`)
- **A caller's timezone and position win whole.** A context's init script took a
  preset's timezone over the caller's. One caller coordinate was paired with
  the proxy exit's other one; it is now refused, and both replace the exit's
  place, its accuracy included. Ported from lang315's
  [b82aa75c4](https://github.com/lang315/camoufox/commit/b82aa75c48adb1db9cb0dc9e9de2d3857349fbe6) and
  [911871f82](https://github.com/lang315/camoufox/commit/911871f82374851f6a4addc5ba81c28c13969f27).
  ([47c1c3c](https://github.com/coffeegrind123/camoucore/commit/47c1c3c118532de7eec1e55fc30244686b7bf6ff), `test_context_presets.py`,
  `test_launch_environment.py`, `fingerprints.test.ts`, `launch.test.ts`)
- **Presets load in any locale.** They were read in the locale's encoding, which
  raised `UnicodeDecodeError` in an ASCII one. Ported from lang315's
  [2c4b1230b](https://github.com/lang315/camoufox/commit/2c4b1230b3dc62cd07ff5b4f07ebeac048dc4c29).
  ([b7354bf](https://github.com/coffeegrind123/camoucore/commit/b7354bf96fe49728d8cd4ebe35bf773552995f14), `test_context_presets.py`)
- **A country draws a language Firefox ships.** geoip and proxied contexts drew
  from every language CLDR lists: 12% of German exits claimed Bavarian or Low
  German, 88% of Kenyan ones a language with no Firefox build, and a Kosovo exit
  raised. The draw now keeps to Firefox's own builds, falls back to en-US where
  there is none, and follows the identity's seed. Based on lang315's
  [0389eed](https://github.com/lang315/camoufox/commit/0389eedc825c6b6650a01d766c31bdfba9c1bd02) and
  [159923a](https://github.com/lang315/camoufox/commit/159923a4f9e7b71e374e28a9fcb4b60d309790c8).
  ([8ff5b78](https://github.com/coffeegrind123/camoucore/commit/8ff5b78df2eeed072456feaf9e352d8a5be3e375),
  `test_locale_draw.py`, `locale.test.ts`)
- **No more cores than the machine has.** An Apple Silicon identity on an
  18-core host claimed 20, and a page timing workers measures fewer; it now
  snaps down to a count Apple ships. A Linux identity asked for an ARM CPU on 10,
  14, 18, 22 or 28 cores no longer comes out as an x86 Intel. Ported from lang315's
  [bbaf82a](https://github.com/lang315/camoufox/commit/bbaf82ac85321f62f6c43e4f3043989968a3ee0a).
  ([272f2c3](https://github.com/coffeegrind123/camoucore/commit/272f2c343817efedbc8337ea184c9b91ad018c77))
- **A virtual display that fails says why.** An Xvfb that died at start raised
  `AttributeError`; the error now names its exit code. One that never reports
  its display is asked to stop first, so it leaves no socket behind. Ported from
  lang315's [485859e](https://github.com/lang315/camoufox/commit/485859e121db367aecf80da3b984edaca4b38902).
  ([b5fc128](https://github.com/coffeegrind123/camoucore/commit/b5fc12887caf779545b0ded690e88b3b76b51b38), `test_virtdisplay.py`)
- **A screen bound no recorded screen fits is dropped, not fatal.** A Mac
  identity on a 1366x768 display failed to launch (`RestrictiveConstraints`,
  which the fallback missed), and several OSes raised a bare `StopIteration`;
  the bound is decided from fpgen's trace before the draw. Ported from lang315's
  e0a3ed011. ([23e28a5](https://github.com/coffeegrind123/camoucore/commit/23e28a5f79ff6c7259b0666fb39a6d93322945e6),
  [0d67bd3](https://github.com/coffeegrind123/camoucore/commit/0d67bd35a9890985fefcbd87838d0c35935b30d2), `test_screen_bound_fallback.py`, `fingerprints.test.ts`)
- **No x86 Mac on a core count no Intel Mac has.** On a 22-core host an x86
  macOS launch failed with a screen message, or with `block_webgl` presented a
  22-core Intel Mac. macOS alone is now refused naming the count, and among
  several OSes another is drawn. Ported from lang315's 492cda18d.
  ([13fb773](https://github.com/coffeegrind123/camoucore/commit/13fb77322b9e5513921d87b44f360ab1745f1f7a), `test_launch_environment.py`, `cpu.test.ts`)
- **Camoufox, the launcher's old name, stays silent.** Upstream renamed the
  launcher Camoucat (0.8.0) and warns once, on import and on the command, that
  `camoufox` is an old name. This fork takes the rename (`camoucore.camoucat`
  is the launcher, `camoucore.camoufox` the same modules) without the
  warning, so code written against `camoufox` runs unchanged.
  ([080e4c3](https://github.com/coffeegrind123/camoucore/commit/080e4c34e60eae5d724132f4179652dd5f193b11))
- **Every launcher variable answers to its old name.** Upstream promises that
  `CAMOUFOX_<key>` is read when `CAMOUCAT_<key>` is not set, but the probe
  timeout, the virtual GPU and its wait, and (here) the host probe cache read
  the new name alone. They read through `Product.getenv`.
  ([3649261](https://github.com/coffeegrind123/camoucore/commit/36492616790a25a51946565e14cd8f488cc34077))

- **GeoIP is always installed.** A proxied launch is placed at the proxy's
  exit only when `maxminddb` imports; as an optional extra, an install without
  it kept the host's timezone and locale behind the exit's IP. It is a core
  dependency now (the `geoip` extra stays). From lang315's
  [9cfdfff](https://github.com/lang315/camoufox/commit/9cfdfff315314547a97871ae6092a4caeb456753).
  ([9cb6582](https://github.com/coffeegrind123/camoucore/commit/9cb65828d0cb85f268aaf8ab276b4c7851a54d83))
- **A Mac keeps the screen Macs report.** The netbook floor (1366x768) lifted
  fpgen's small Mac screens, 1280x800, 1280x832 and 1296x810 (about 3% of
  Firefox Mac draws, all scaled modes of real Mac panels), to 1366 wide, a
  width no Mac reports. A Mac identity keeps its drawn screen; Windows and
  Linux netbook panels are still lifted. Upstream fixed the same for its
  Chromium launcher only, by snapping to a list without those sizes.
  ([556157f](https://github.com/coffeegrind123/camoucore/commit/556157f46707318af787539df66e71beec4d650c),
  `test_launch_geometry.py`, `webgl.test.ts`)
- **A display at 175% is claimed as Firefox reports it.** Every CSS size there
  divides by 60/34, not 1.75. The recorded 60/34 was taken for a browser zoom, so
  a 3840 px display was claimed 2194 wide, where every recorded one says 2176,
  and a 1920x1080 one (1088x612) was lifted to 1366x768 as a netbook. lang315
  found the same in
  [71d1a99](https://github.com/lang315/camoufox/commit/71d1a99c40cc6b855b089d350804c0a9ba011239).
  ([263cb6e](https://github.com/coffeegrind123/camoucore/commit/263cb6e2a39af45e021be38bc62fe76af061b150), [7acbef8](https://github.com/coffeegrind123/camoucore/commit/7acbef8d384fb6197e9455f54ebd56c924c67f97))
- **A context's own display scale keeps the browser's window.** Upstream's
  0.10.0 renders a `NewContext()` identity at its drawn `devicePixelRatio`, with
  a viewport the size of its screen. Here the context keeps the page size of the
  window all contexts share, and only a headless launch does it: nothing bounds
  a headed window at another scale to its monitor.
  (guard [test_context_scale.py](python/camoucat/tests/test_context_scale.py))
- **The drawn display scale gives way when it cannot be shown.** Upstream claims
  the drawn `devicePixelRatio` always. Here a caller's
  `layout.css.devPixelsPerPx` outranks it, since the page renders at that; a
  headful launch on a Linux monitor without the pixels for the drawn display
  draws one at 100% instead of claiming a screen no device has; and headful on
  Windows and macOS keeps the host's scale, which the launcher does not know.
  ([0bd4bf0](https://github.com/coffeegrind123/camoucore/commit/0bd4bf0f4614cfb2866a0fb15e120a978219ccff), [d40632c](https://github.com/coffeegrind123/camoucore/commit/d40632cef1c68294a83653610cb02f46edc4c11f), `test_launch_geometry.py`, `launch.test.ts`)
- **An unpinned launch reports the host's cores.** Upstream reports the drawn
  count on every host and pins the browser to it by default
  ([db9bd43](https://github.com/CamouBrowser/camoucore/commit/db9bd43ee121115270835b03861c44bb6afbf809)).
  Pinning costs CPU and serializes launches, and without it a page timing
  workers measures another count than it is told. Here `pin_cpu_cores` stays
  opt-in, and without it the count is the host's.
  ([793ff25](https://github.com/coffeegrind123/camoucore/commit/793ff25d6abc8f2c5f62773e307e8933daed8e80))
- **The host's GPU reading outlives the process on Linux.** Reading the host
  is a browser launch of its own, twice on a host rendering on llvmpipe, so
  every first launch in a process spent about 9 s before the browser was up.
  The reading is saved and reused while the build, the GL libraries the launch
  points at and the host's GPU drivers are unchanged, for at most a day, keyed
  by the display and GL variables and the headless render node (a later
  process: 9.9 s to 1.9-2.8 s).
  ([3784d12](https://github.com/coffeegrind123/camoucore/commit/3784d1227cad703b3cc676b756db78612493f483),
  [7c0ef90](https://github.com/coffeegrind123/camoucore/commit/7c0ef9058d288ef2a74048175b855131591af205),
  `test_host_probe_cache.py`, `host-probe-cache.test.ts`)
- **A myuri click inside an offset iframe lands.** myuri's frame walk compared
  windows in Juggler's isolated realm, where a frame's own window compares
  unequal, so the frame's offset was added twice and the click missed silently
  (0 of 3 on a test page; 3 of 3 with the fix). The pinned myuri (5.1.5,
  and 5.1.1 before it) no longer has either comparison the fix rewrites, so
  it changes nothing there; whether 5.1.5's own frame handling lands such a
  click is still to be measured. Ported from
  [introvert/camoufox](https://github.com/introvert/camoufox/commit/ddf2c7d4dedf611829a4a9f7233d17858f4d457b)
  (upstream [#1150](https://github.com/daijro/camoufox/pull/1150), open).
  ([818157d](https://github.com/coffeegrind123/camoucore/commit/818157d5711b226c8546c56efdcec9f17c42ec15))
- **A context claims the CPU its browser computes as.** `general.cpu_identity`
  is a launch pref, so every context's canvas, audio, Opus, wasm and NaNs are
  the launch's CPU's; a context drew its identity without regard to it. With a
  launch that emulates a CPU, contexts now draw an OS and GPU that CPU runs, and
  one claiming the other architecture raises. Ported from lang315's
  [b02a3e0](https://github.com/lang315/camoufox/commit/b02a3e0019178676fc8d442adc9910c83db04de3) and
  [25c4bac](https://github.com/lang315/camoufox/commit/25c4bac978bd94f5543aa7f10df5efb2f48e5531).
  ([10c8136](https://github.com/coffeegrind123/camoucore/commit/10c81369967b72b08a492b2d79ef49381bc7ae21),
  [9175b3a](https://github.com/coffeegrind123/camoucore/commit/9175b3aa2b41d94af9a6291b9b1707d16e7f9340),
  [a254f16](https://github.com/coffeegrind123/camoucore/commit/a254f16266525ca88227bae55a30b398f19336a0))
- **A named x86 CPU launches an Intel Mac.** `cpu={"arch": "x86"}` with a
  drawn macOS took any Mac screen; 41% were Apple Silicon panels beside which
  no Intel Mac GPU is recorded, and the launch raised. It now draws its OS
  first and a Mac under the Intel Mac conditions contexts already used.
  ([bf55682](https://github.com/coffeegrind123/camoucore/commit/bf5568244b342f5500d573253cca18a15cfde2cc))
- **The claimed OS's WebGPU surface, with or without an adapter.** Firefox
  exposes `GPUDevice.importExternalTexture` on Windows and macOS and
  `navigator.gpu` in service workers wherever WebGPU is on; both were set only
  for a passed-through adapter, so a Windows identity on a Linux host lacked a
  method stock Windows Firefox has.
  ([c67f3a7](https://github.com/coffeegrind123/camoucore/commit/c67f3a71465defda65ebcb79a5f798a2926279cb))
- **A drawn context is repaired like a launch.** A context drew its own GPU
  but skipped the whole-identity repairs `launch_options()` applies, so an Apple
  Silicon context reported colorDepth 24 where a relaunch reports 30. Ported
  from introvert's
  [222c5a4](https://github.com/introvert/camoufox/commit/222c5a4c59a38c0c5e5d20f3a649952258eb5043).
  ([e0d95e8](https://github.com/coffeegrind123/camoucore/commit/e0d95e8167c9ad0116f911da5bc943d72b70b08c))
- **No AMD iGPU beside a core count only Intel reports.** A 10-core host paired
  a Radeon iGPU with 10 cores, which no AMD CPU ships; with `pin_cpu_cores` an
  AMD `cpu` raised on about 40% of launches; a refusal now says where the count
  came from. Ported from lang315's
  [bdb6901](https://github.com/lang315/camoufox/commit/bdb6901664dd5ad7148060e6572a0632bbafd3f0),
  [061e2cc](https://github.com/lang315/camoufox/commit/061e2ccc563c7519c866afa4be5b2e21bd1fba2c) and
  [7b12955](https://github.com/lang315/camoufox/commit/7b12955bab55b632271c9f4f063386895db049c5).
  ([34412c8](https://github.com/coffeegrind123/camoucore/commit/34412c8d168b0bebc3bffbdadd016717da1b43ff))
- **Downloads ride out a longer outage.** A 429, 5xx or dropped connection is
  retried after 5, 10, 20 and 40 s instead of 1 and 2 s. Ported from lang315's
  [d6eb472](https://github.com/lang315/camoufox/commit/d6eb4724eca24fa5fe53cba5e3f1531e0bbe03c1). ([5f5eb00](https://github.com/coffeegrind123/camoucore/commit/5f5eb00c3c54e52e856e902d8562557ad510ceb0))
  Upstream's npm read timeout (30 s without data) covered the retry sleeps and
  cut that short; here it pauses while a retry sleeps, per attempt as Python's
  `timeout=` is. ([b33fcb8](https://github.com/coffeegrind123/camoucore/commit/b33fcb8d3e5a308858870a2fa8aa0d6baace99ac))
- **The host GPU probe keeps out of the caller's debug log.** The probe's
  child interpreter inherited Playwright's `DEBUG_FILE`, and each driver opens
  that file for writing, so the probe browser's lines overwrote the caller's.
  The probe now logs to a numbered file beside it
  (`<stem>.host-gpu-probe-N<suffix>`).
  ([617cc26](https://github.com/coffeegrind123/camoucore/commit/617cc261587f1423878ae26329f28efbc11a5993))
- **A failed CPU pin's warning honours `i_know_what_im_doing`.** Upstream now
  warns when a pin does not take (its `pin_driver`, which replaced this fork's
  [201c3f4](https://github.com/coffeegrind123/camoucore/commit/201c3f49eb442e88d209f42d8ef43419a1a12ecd)),
  but always; here the launch's `i_know_what_im_doing` silences it, as it does
  every other `LeakWarning`. ([b33fcb8](https://github.com/coffeegrind123/camoucore/commit/b33fcb8d3e5a308858870a2fa8aa0d6baace99ac))
- **Only WebGL limits the host honours.** The browser reports the identity's
  WebGL limits but validates every call against the host's GL, so a claim
  above it fails on the page (texStorage2D at a claimed 32768 on a 16384 host).
  The host probe now reads each context's enforced limits and extensions, the
  draw keeps only recorded devices the host honours, an identity on the host's
  own GPU claims the host's reading, and a draw nothing fits warns
  (`webgl_host_limits`) or, for a GPU named on the host's OS, raises
  (CamouBrowser/camoucore#12).
  ([ee36d20](https://github.com/coffeegrind123/camoucore/commit/ee36d200a82566b19f28fe8dac832d4692c28417))
- **Limits the build emulates count as honoured.** camoucat-pro-free's build
  answers a multisample count above the host as the claimed device does, and
  lists `MAX_SAMPLES` under `webglEmulatedLimits` in its `capabilities.json`.
  The host reading carries that list, so a recorded device claiming more
  samples than the host has is no longer refused there; a build without it is
  checked as before.
  ([3a98f16](https://github.com/coffeegrind123/camoucore/commit/3a98f16e242a8fb0ac7eae2543171f09b011dd69))
- **The build's own llvmpipe on a software host.** camoucat-pro-free's Linux
  x86_64 build bundles a llvmpipe with Windows-class limits (128 transform
  feedback components, a 32768 viewport, 8191-pixel points; stock llvmpipe
  takes 64, 16384 and 256). Where the host's own WebGL is llvmpipe, or where
  it has none (no system GL driver, as on a bare CI runner or container), and
  the build names it in `capabilities.json` (`softwareGl`), the launch loads it
  through `LD_LIBRARY_PATH` and `LIBGL_DRIVERS_PATH`, before the probes that
  read the host's limits. A GPU host keeps its own driver. An identity claiming
  the host's llvmpipe claims the host driver's own limits, or without one the
  recorded device's, within what the bundle honours, not the bundle's.
  ([2a43a74](https://github.com/coffeegrind123/camoucore/commit/2a43a745e5c09baf37cff0c04cf6ad637bdb5934),
  [aa8d99c](https://github.com/coffeegrind123/camoucore/commit/aa8d99c982e63bf679652f2f6754e8399e1f6763),
  [2d1f5f2](https://github.com/coffeegrind123/camoucore/commit/2d1f5f2a53d384fdcd340f38e7ecfd5220cc7d37))
- **A headless render node only for a build that reads it.** Upstream gives a
  headless Linux launch a GPU through `CAMOU_HEADLESS_RENDER_NODE`, and takes
  the display away for it, on any build whose `.cfg` sets
  `layers.gpu-process.allow-headless`. Here a build opts in with
  `"headlessRenderNode": true` in its `capabilities.json`, which the browser
  change that reads the variable ships; no camoucat-pro-free release does
  yet. Without it the launch keeps its display, or draws in software with
  none, and `gpu=` naming a card is refused rather than ignored.
  ([81574eb](https://github.com/coffeegrind123/camoucore/commit/81574ebd828ccc03c69b54fae2e762804cda5439))
- **The official source answers to its new name.** Upstream renamed
  daijro/camoufox to daijro/camoucat but its `Official` source lists only the
  old name; it lists both here, so a pin stamped with either resolves.
  ([6a0ccf6](https://github.com/coffeegrind123/camoucore/commit/6a0ccf691b702c540deb655d123a101918f58939),
  [e15619d](https://github.com/coffeegrind123/camoucore/commit/e15619d8605daebf8d4c1450238521bc983a6f70))
- **A Windows identity's glyphs are drawn as DirectWrite draws them.** On a
  Linux host, a Windows identity gets `fonts:raster` `"windows"`, which
  camoucat-pro-free (from cg.20,
  [#91](https://github.com/coffeegrind123/camoucat-pro-free/pull/91)) reads to
  hint and rasterize canvas text with DirectWrite's TrueType rules instead of
  FreeType's; measured pixel for pixel against DirectWrite on 24 faces. A
  caller's value wins; other hosts and identities are unchanged.
  ([7b81ab5](https://github.com/coffeegrind123/camoucore/commit/7b81ab597e88ddfe75bbf5e39d1a110efbfedbf9))
- **The host probe reads what a Windows identity gets.** camoucat-pro-free
  exposes `WEBGL_provoking_vertex` under a Windows or macOS identity where the
  host's GL backs it (camoucat-pro-free
  [#82](https://github.com/coffeegrind123/camoucat-pro-free/pull/82)), and every
  recorded Windows and macOS device lists it. The probe launched with no
  identity, so its reading never listed it and the draw refused those
  devices. It now claims Windows through `navigator.platform` alone, so no
  limit is clamped; on a build without #82 the reading is unchanged.
  ([b0a5a03](https://github.com/coffeegrind123/camoucore/commit/b0a5a03bdbd5db22c300d0734286d18cb7de0ff4))
- **Bitstream Charter and Courier 10 Pitch.** Ubuntu 24.04's desktop installs
  xfonts-scalable, whose eight Type 1 faces camoucat-pro-free's
  `font-bundle-cf2` ships (daijro/camoufox#1148). Both families are in the
  `ubuntu2404` base and in `fonts.json`, so a caller may list them; no
  recorded font list names them, so no drawn identity does.
  ([e9f309f](https://github.com/coffeegrind123/camoucore/commit/e9f309ffe28a6cca373bd3294f5fb3422770af9d))

### Build, releases and defaults

- **A Linux identity has Ubuntu's font.** Every Linux identity is an Ubuntu:
  its user agent, voices and desktop look say so, and its system fonts compute
  to "Ubuntu". 47 of the 61 recorded font lists, 83% of draws, came from other
  distributions and lack that family. Only lists with it are drawn. A pinned
  Linux identity gets another font list than before.
  ([32d402a](https://github.com/coffeegrind123/camoucore/commit/32d402a6737c0eb7a8fe391c26be29b115f5d597))
- **A font cache per claimed OS.** The three bundled fontconfig files named one
  cache, which fontconfig keys by font directory, so a macOS identity launched
  after a Linux one missed four families it claims.
  ([32d402a](https://github.com/coffeegrind123/camoucore/commit/32d402a6737c0eb7a8fe391c26be29b115f5d597))
- **The desktop's look on a virtual display.** A Linux identity reads Ubuntu
  GNOME's system colours there as it does headless, and a Windows identity
  starts a drag after three pixels and fades its scrollbars as Windows does.
  ([32d402a](https://github.com/coffeegrind123/camoucore/commit/32d402a6737c0eb7a8fe391c26be29b115f5d597))
- **A myuri click lands in a frame myuri cannot judge.** A frame inside a closed
  shadow root counted as covered, so a click in it timed out. Such a frame is
  now left out of myuri's check. Ported from lang315's
  [f53a3bbee](https://github.com/lang315/camoufox/commit/f53a3bbee8aee7ca56ec63197cd3b255ef114c15).
- **A Windows identity in dark mode has Windows' dark colours.** Nine CSS system
  colours had only their light value set, so a page in a dark scheme read those.
  All 61 checked now equal stock 162.0.2 on a Windows 11 in dark mode.
- **No releases from this fork's workflow.** The release workflow is disabled
  here and no `v*` tag is pushed; the camoucat-pro-free wrapper pins this fork by
  commit. CI (`tests.yml`) runs on every push to `main`.
- **The fork's maintenance process.** `AGENTS.md` carries camoucat-pro-free's fork
  and upstream review (upstream commits reviewed line by line before a sync,
  forks and closed upstream pull requests scanned, verdicts and a ledger) and
  its professionalism rules, `CONTRIBUTING.md` and the pull request template
  follow, and `scripts/upstream_pr_drift.py` is camoucat-pro-free's drift check
  pointed at this repository's upstream.
- **The browsers' shared CI points at this fork.** `browser-ci/` fetches
  camoucore from coffeegrind123/camoucore, `.github/browser-fork-owners`
  names coffeegrind123, `scripts/pair.py --apply` acts only on
  coffeegrind123's repositories, and CI runs it for Firefox only. Its sundial
  stage logs in to upstream's own detection service and opens the browser
  build there; AGENTS.md says never to enable it.
  ([b33fcb8](https://github.com/coffeegrind123/camoucore/commit/b33fcb8d3e5a308858870a2fa8aa0d6baace99ac))
- **browser-ci checks this fork's wrappers.** Upstream moved the wrapper check
  out of the browser repository into `browser-ci/`. Here it accepts camoucore
  pinned by a coffeegrind123/camoucore commit (`--camoucore-commit`), checks
  no MCP server and no rename warning, and takes a `camoufox` wrapper that
  ships its own pin and camoucore pin, since this fork publishes no
  `camoucat` wrapper for it to depend on. An old name's wrapper may depend on
  the new name by `>=X`, by `==X`, or by a git URL to this fork's browser
  repository, in Python and npm alike (upstream takes `>=X` only).
  ([080e4c3](https://github.com/coffeegrind123/camoucore/commit/080e4c34e60eae5d724132f4179652dd5f193b11),
  [bb58d17](https://github.com/coffeegrind123/camoucore/commit/bb58d17b764e84d27633aee07d9e1d516167b194))
- **browser-ci reads a renamed launcher's modules.** `check_no_driver` reads
  the modules a browser repository may import from its wrapper out of
  `python/<launcher>/src`. After the rename that folder holds only the
  alias's files, so every `camoufox.<module>` import failed as unaliased; an
  old name now reads the modules of the launcher that lists it among its
  aliases.
  ([ee3463c](https://github.com/coffeegrind123/camoucore/commit/ee3463ceaf144e3c4a3520c752a9680838402463))
- **CI compiles every part's sources.** Upstream's compile step still names
  `python/src`, gone since the flattened layout; `compileall` exits 0 on a
  missing directory, so the step checked nothing. It compiles
  `python/*/src` here.
  ([c67db7c](https://github.com/coffeegrind123/camoucore/commit/c67db7ce70258d2a68cdd3dc90fc510a48fb7244))

## Maintenance

- [Fork and upstream review](AGENTS.md#fork-and-upstream-review) defines how
  upstream commits, forks of camoucore and closed upstream pull requests are
  inventoried, measured and accepted or rejected, and how this fork's own
  merged upstream pull requests are checked for drift
  (`python3 scripts/upstream_pr_drift.py`).
- [Professionalism](AGENTS.md#professionalism) sets when this list is rebuilt
  from evidence: after every upstream sync, whenever one of this fork's
  upstream pull requests changes state, and before every camoucat-pro-free
  release.
- [CONTRIBUTING.md](CONTRIBUTING.md) has the pull request rules, and
  [AGENTS.md](AGENTS.md) the rules for changing anything here.

## About CamouCore
The browser driver of Camoufox, as one package per registry: **camoucore** on
PyPI and npm. It holds the browser-independent core and the launcher built on
it.

| Python | npm | What it is |
|---|---|---|
| `camoucore` | `camoucore` | The core: product and engine, locales, GeoIP, proxies, the fpgen model pin, virtual displays, passthrough, the defaults file. [Its README](python/README.md) lists the modules. |
| `camoucore.camoucat` | `camoucore/camoucat` | The launcher for Camoucat (formerly Camoufox), an anti-detect Firefox. [Its reference](python/camoucat/docs/README.md) lists every launch option; [the npm one](typescript/camoucat/docs/README.md) covers the TypeScript API. |
| `camoucore.camoufox` | `camoucore/camoufox` | Camoucat under its old name: the same modules, not a copy, silent about the rename in this fork. |

The package is released at one version ([RELEASING.md](RELEASING.md)), tested
against the launcher's newest browser release and stamped with it. Users
install the launcher through its browser repository's package
(`pip install -U "camoucat[geoip]"`, `npm install camoucat playwright-core`),
a small wrapper that pins one camoucore release and the browser built with it,
so the import package and CLI are named after the launcher
([RELEASING.md](RELEASING.md), "The wrapper packages").
[AGENTS.md](AGENTS.md) has the rules for changing anything here.

## Issues

A bug in a launch option, the identity a launcher draws, or the Python or npm
API belongs here. A bug in what the browser itself reports, renders or leaks
belongs in the browser's repository
([camoucat-pro-free](https://github.com/coffeegrind123/camoucat-pro-free) for this
fork's Camoufox).

## Development

Python 3.11 to 3.14, Node 22.15 or newer, pnpm 10 (`corepack enable`).

```bash
# Python: the package, editable; one pytest run per suite
python3 -m venv .venv
.venv/bin/pip install -r python/requirements-dev.txt -e 'python[geoip]'
cd python
for suite in core camoucat; do
  xvfb-run -a ../.venv/bin/python -m pytest "$suite/tests" -q
done
cd ..

# TypeScript: one pnpm workspace, one package
pnpm install
cd typescript
pnpm typecheck && pnpm check && pnpm build && pnpm check:pack
# Every suite (core, camoucat), or one with pnpm test:<suite>.
# camoucat records its goldens from CAMOUCAT_PYTHON on every run.
CAMOUCAT_PYTHON=$PWD/../.venv/bin/python WAYLAND_DISPLAY= xvfb-run -a pnpm test
```

No test downloads a browser: point `<LAUNCHER>_EXECUTABLE_PATH` at one.
`python3 scripts/set-version.py --check` and `scripts/check-test-inputs.sh` are
CI's static checks.
