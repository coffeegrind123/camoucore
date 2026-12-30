<div align="center">

# camoucat (Python)

#### The Python launcher for the Camoucat (formerly Camoufox) anti-detect browser.

</div>

`camoucat` drives the Camoucat browser through Playwright. On every launch it
draws a complete device identity from [fpgen](https://github.com/scrapfly/fingerprint-generator),
a model of real-world traffic, checks that the parts agree with each other, and
hands it to the browser, which spoofs it in C++. With a proxy and `geoip=True`
it also matches timezone, locale, geolocation and the WebRTC IP to the proxy's
exit IP.

The TypeScript launcher ([its reference](https://github.com/coffeegrind123/camoucore/blob/main/typescript/camoucat/docs/README.md)) is a port of this one
with the same options. Notes for AI coding agents are in
[`AGENTS.md`](https://github.com/daijro/camoucat/blob/main/AGENTS.md#using-camoucat).

## Camoucat was Camoufox

Camoucat is Camoufox's new name. What used the old name still works, so
nothing has to change at once:

| Old name | New name | |
|---|---|---|
| `pip install camoufox` | `pip install camoucat` | The `camoufox` package depends on `camoucat` at the same version. Importing it or running its command warns once, naming `camoucat`. |
| `import camoufox`, `Camoufox`, `AsyncCamoufox` | `import camoucat`, `Camoucat`, `AsyncCamoucat` | The same modules and classes. |
| the `camoufox` command | the `camoucat` command | The same CLI. |
| `CAMOUFOX_*` environment variables | `CAMOUCAT_*` | Both are read; when both are set, `CAMOUCAT_*` wins. Messages name the new one. |
| `~/.cache/camoufox` and `~/.config/camoufox` on Linux | `~/.cache/camoucat` and `~/.config/camoucat` | A folder under the old name keeps being used, so the browser is not downloaded again and your defaults file is still read. A new install, or a folder under the new name once it exists, uses the new one. |
| Browser builds released as `camoufox-<version>-<build>-<os>.<arch>.zip`, holding `camoufox-bin`, `camoufox.exe` or `Camoufox.app` | `camoucat-<version>-<build>-<os>.<arch>.zip`, holding `camoucat-bin`, `camoucat.exe` or `Camoucat.app` | A build released under either name is found, installed and launched. |

The browser's repository and its release tags stay where they are,
[daijro/camoucat](https://github.com/daijro/camoucat).

## Install

```bash
pip install -U "camoucat[geoip]"
camoucat fetch
```

`camoucat` is the [daijro/camoucat](https://github.com/daijro/camoucat) repository's
package: a wrapper around this launcher, `camoucore.camoucat` in the
`camoucore` package, at the exact camoucore release that browser was tested
with, and the pin of that browser build (`camoucat_pin`). `import camoucat`
and `camoucore.camoucat` are the same modules. camoucore on its own fetches the
browser camoucore's CI tested it with.

| Requirement | Value |
|---|---|
| Python | 3.11 to 3.14 |
| Playwright | below 1.63 (installed as a dependency) |
| `geoip` extra | needed for `geoip=`; downloads the [GeoIP All-in-One](https://github.com/daijro/geoip-all-in-one) database, refreshed once it is a week old (a failed refresh keeps the local copy, with a warning), into `~/.cache/camoucore/geoip` on Linux (camoucore's cache, shared by every launcher built on it) |

`camoucat fetch` installs the browser build this release is paired with, and
fpgen's model, pinned by sha256. Without it, the first launch downloads both.
It reads the build's release with one GitHub API call and exits non-zero
when it installs nothing. On a shared CI runner, set `GITHUB_TOKEN` to raise
GitHub's API rate limit.
Run `fetch` as the user that owns the Python environment if the browser will
run as someone else, for example while building a Docker image.
`camoucat remove` deletes everything that was downloaded.

## Usage

Camoucat returns ordinary Playwright objects, so existing Playwright code works
once the launch is changed.

### Sync and async

```python
from camoucat.sync_api import Camoucat

with Camoucat(headless=True) as browser:
    page = browser.new_page()
    page.goto("https://example.com")
```

```python
import asyncio
from camoucat.async_api import AsyncCamoucat

async def main():
    async with AsyncCamoucat(headless=True) as browser:
        page = await browser.new_page()
        await page.goto("https://example.com")

asyncio.run(main())
```

### Proxy with a matching location

```python
from camoucat.sync_api import Camoucat

with Camoucat(
    proxy={"server": "http://proxy.example.com:8080", "username": "user", "password": "pass"},
    geoip=True,
) as browser:
    page = browser.new_page()
    page.goto("https://example.com")
```

`geoip=True` looks up the exit IP through the proxy, then sets timezone,
locale, geolocation and the WebRTC IP from it. Pass an IP string instead to
skip the lookup.

Without a proxy, sites can reach this machine over IPv6. IPv6 stays on when the
machine's IPv6 address geolocates where the IPv4 identity does. Otherwise, the
browser behaves as on an IPv4-only network, and a `LeakWarning` says why.

### Persistent profile

```python
from camoucat.sync_api import Camoucat

with Camoucat(persistent_context=True, user_data_dir="profiles/alice") as context:
    page = context.new_page()
    page.goto("https://example.com")
```

With `persistent_context=True` the context manager yields a `BrowserContext`,
not a `Browser`.

### One browser, many identities

`NewContext()` gives each context its own identity (navigator, screen, WebGL,
fonts, voices, timezone, WebRTC IP), applied through
`add_init_script` before any page script runs. A context's GPU brings its own
WebGL parameters, extensions and shader precisions, which the camoucat-pro-free
browser answers in that context alone. Every context reports the launch's
core count: one process has one, and a page can count it with workers.
A context's voices are drawn for its own OS and locale (the first entry of
Playwright's language list), as a launch's are, and the launch registers
every voice such a draw can take (`voices:pool`), so a de-DE Windows context
in an en-US launch lists and speaks German Windows voices.

```python
from camoucat.sync_api import Camoucat, NewContext

with Camoucat(headless=True, canvas_noise=True) as browser:
    alice = NewContext(browser, os="windows")
    bob = NewContext(
        browser,
        os="macos",
        proxy={"server": "http://proxy.example.com:8080", "username": "user", "password": "pass"},
    )
    alice.new_page().goto("https://example.com")
    bob.new_page().goto("https://example.com")
```

| `NewContext` argument | Effect |
|---|---|
| `preset` | Use this fingerprint preset dict instead of an fpgen draw. |
| `os` | `"windows"`, `"macos"` or `"linux"` for the drawn identity. On a browser without canvas noise, the host's OS, and anything else raises `ValueError`. |
| `ff_version` | Firefox major version claimed in the User-Agent. Defaults to the browser's own. |
| `webrtc_ip` | IPv4 or IPv6 address WebRTC reports. |
| `proxy` | Per-context proxy, in Playwright's format. The context is placed where the proxy exits: `webrtc_ip`, `timezone_id`, `locale` and `geolocation` each default to the exit IP's, looked up through the proxy unless all four are given, and `InvalidIP` is raised if the lookup fails. The browser's own traffic (the push connection every context shares) belongs to no context: it takes the launch `proxy`, or without one the first proxied context's, for the browser's life. |
| `geolocation` | `{"latitude": ..., "longitude": ...}`; also grants the `geolocation` permission. |
| anything else | Passed to Playwright's `new_context()`, overriding the generated value. |

`AsyncNewContext()` is the async twin.

A context's pages are the browser's window unless you pass `viewport=`, and its
screen is drawn to hold that window. A `viewport=` here, in `new_context()` or
`new_page()`, or in a persistent launch, is kept as given where the window holds it, and the context
claims a recorded screen that holds it with a real Firefox window's toolbars
around it. Only the browser's window cannot follow a context: a viewport larger
than it is a page larger than its own window, so a context's viewport is
clamped inside it, and that, or a `page.set_viewport_size()` the screen cannot hold,
raises a `LeakWarning`.

Canvas noise belongs to the browser, not the context (see
[The canvas on another OS](#the-canvas-on-another-os)). By default it is off and
contexts claim what they ask. With `canvas_noise=None` a browser left uncovered
makes every context claim the host's OS and GPU too, since its canvas renders
there; contexts with other OSes, like the ones above, then need
`canvas_noise=True`.

Text rendering belongs to the browser as well. On a host of another OS, a
Windows or macOS launch identity sets that OS's font defaults and per-script
fallback, codec answers and subpixel glyph positions, and for Windows its line
metrics, GPU-decoded codecs and system colours ([docs/FONTS.md](https://github.com/coffeegrind123/camoucat-pro-free/blob/main/docs/FONTS.md#another-oss-identity-on-a-linux-host)).
They are read once per process, so every context gets the launch's, and a
context claiming another OS lays text out as the launch's OS does. Launch one
browser per OS your contexts claim, with `os` set to it.

The browser's own OS also decides some things for all its contexts. A browser
launched as Windows on a Linux or macOS host (`os="windows"`, or drawn so)
computes `Math` as the Windows CRT does and uses Windows' keyboard shortcuts
(on a Linux host; on macOS only the editor caret style), middle-click and
scrollbars ([docs/HOST-PARITY.md](https://github.com/coffeegrind123/camoucat-pro-free/blob/main/docs/HOST-PARITY.md)). Its window reports
Windows' frame at the identity's display scale, maximized as stock presents
it when the window fills the available screen; a macOS launch on another
host reports macOS's.
Those are browser settings, so a macOS context on it has them too, and a
Windows context on a browser launched as another OS has the host's. `NewContext`
does not refuse the mix. Pass `os` at launch for the OS whose behaviour matters,
or use one browser per OS.

### The canvas on another OS

A page can draw a canvas or a WebGL scene and read the pixels back. Those pixels
come from the real OS, driver and GPU, whatever the identity claims. By default
(`canvas_noise=False`) they are never covered. With `canvas_noise=None`:

- **On the host's OS**, the launcher starts the browser once, unspoofed and with
  the same display, reads the GPU Firefox reports, and the identity claims it.
  The pixels then agree with the identity. A host that renders in software (no
  working GPU driver, as on most servers) claims its software renderer, such as
  `llvmpipe` on Linux. Firefox reads the name and the pixels from one GL context,
  so a machine with a broken driver reports the software renderer too, and a GPU
  name over software pixels never happens on a real machine.
- **On another OS, or with another GPU** (`webgl_config`, a preset's GPU, or a
  host GPU fpgen never recorded), the pixels would show the real one. Camoucat
  then turns on the canvas protection of `privacy.resistFingerprinting`, and
  only that:
  canvas and WebGL readback return random data, as in LibreWolf, Tor Browser
  and Mullvad Browser. Stock Firefox does not do this, so the launch prints a
  `LeakWarning`; the browser reads as a privacy-hardened Firefox rather than a
  stock one.

`canvas_noise=True` turns the protection on for any OS.

Reading the host is a browser launch of its own (two where the host renders on
`llvmpipe` and the build ships its own llvmpipe: one to learn it, one on the
bundled driver). On Linux the reading is kept in `host-probe/` under the
browser install directory and reused by later processes while the build, the
GL libraries the launch points at, the host's GPU drivers (`ld.so.cache`, the
system DRI and GLVND directories, `/dev/dri`, NVIDIA's version) and the boot
are unchanged, for at most a day. It is keyed by the display and GL variables
of the launch's environment only, and holds no other environment value.
`CAMOUFOX_HOST_PROBE_CACHE` names another directory, or `0` to probe once per
process, as macOS and Windows always do.

To read the host's GPU, the first launch in a process starts the browser once
with no identity and asks WebGL. That read has 30 s; on a slow or loaded
machine, `CAMOUCAT_GPU_PROBE_TIMEOUT_S` gives it more (in seconds). A read that
runs out of time fails the launch: without it Camoucat cannot know whether the
identity's GPU is the one the pixels come from. A launch that names its GPU goes on,
with the canvas covered.

WebGPU follows the same rule. `navigator.gpu` exists only where Firefox on the
claimed device has it (Windows and Apple Silicon Macs), and the adapter is the
host's only when the identity claims the host's GPU. Otherwise
`requestAdapter()` returns `null`, as Firefox does for a blocked or software GPU.

`gpu_passthrough=True` is for a host that renders on the claimed GPU under
another OS: a Linux container driving a Windows host's NVIDIA card through WSL's
d3d12 driver, claiming Windows Firefox on an NVIDIA GPU. The launcher reads the
driver's own renderer string (Firefox reports Mesa's d3d12 as "Generic
Renderer") and refuses unless it is a hardware GPU from the claimed GPU's
vendor. The canvas is then left uncovered, and WebGPU hands the page the
host's adapter; a Windows identity off Windows reports Windows' D3D12 adapter
limits (`webGpu:limits`, which only the camoucat-pro-free browser reads) instead
of the host backend's. Contexts of such a browser claim the launch's OS and
GPU. It is not `passthrough`, which launches with no identity
at all; the two cannot be combined.

### Turn off ad blocking

uBlock Origin is on by default and runs in each browser, where it takes memory:
most in the first minute, less once it settles. If ads are already blocked elsewhere, such as by your proxy or
DNS, leave it out:

```python
from camoucat.sync_api import Camoucat

with Camoucat(exclude_addons=["UBO"]) as browser:
    page = browser.new_page()
    page.goto("https://example.com")
```

### Headless modes

| `headless=` | What runs | Notes |
|---|---|---|
| `False` (default) | A normal window | Needs a display. |
| `True` | Firefox headless | Draws on the GPU, as a window does. macOS and Windows pick it. On Linux, only a build that says it can (`"headlessRenderNode": true` in its `capabilities.json`; no camoucat-pro-free release does yet) draws on a GPU: any other draws in software, or on a display's GL when there is one, and refuses a named GPU. There it is the host's only GPU or the one it booted on, with or without a display; `gpu=` or `CAMOUCAT_GPU` names another, and `gpu="software"` turns it off. With no GPU it draws in software, and so it does, with a `LeakWarning`, on a host with several where none is the one it booted on and none is named. |
| `"virtual"` (deprecated) | A headed browser on a private Xvfb display | Linux only, needs `Xvfb` and `setpriv` (util-linux). Handled by `Camoucat`, `AsyncCamoucat`, `NewBrowser` and `launch_server`. The display is 1x1 unless `CAMOUCAT_VIRTUAL_DISPLAY_SIZE` (e.g. `1920x1080x24`) says otherwise. Xvfb has no GPU: canvas and WebGL render in software. |
| `"virtual-gpu"` (deprecated) | A headed browser on a private, headless Xorg server bound to one GPU | Linux only, needs Xorg and the card's driver. Canvas and WebGL render on the card. Handled like `"virtual"`. See [The GPU display](#the-gpu-display). |

The two virtual displays still work, and warn on a browser build whose own headless
mode renders natively: there `True` draws on the host's GPU, if it has one, and needs no Xvfb or Xorg. Older
builds do not warn, since a page can still tell their headless mode from a window.

#### The GPU display

```python
from camoucat.sync_api import Camoucat

with Camoucat(headless="virtual-gpu", gpu="0000:01:00.0", os="linux") as browser:
    page = browser.new_page()
```

- **The card is named, never guessed.** `gpu=` (or `CAMOUCAT_GPU`) takes a PCI
  address, which is the stable choice, or an index in PCI address order, a
  render or card node (`renderD128`, `/dev/dri/card1`), `vendor:device` ids
  (`10de:2c02`) or a vendor name (`nvidia`). With several GPUs and no selector
  the launch raises `AmbiguousGpuSelection`; `GpuNotFound` and `NoGpuFound`
  mean what they say. `python -m camoucat gpu-xorg-config` lists the GPUs when
  the choice is ambiguous.
- **Without root, set the machine up once per card.** Xorg then runs through
  the setuid `Xorg.wrap`, which takes a config only from `/etc/X11` and needs
  `allowed_users=anybody` and `needs_root_rights=yes` in
  `/etc/X11/Xwrapper.config`. Stock Debian and Ubuntu ship
  `allowed_users=console`, which refuses a launch from ssh, systemd or a
  container. One command installs Xorg and the wrapper (with `apt-get`;
  elsewhere it says what to install), sets those two lines and installs the
  card's config. It is safe to run again:
  ```bash
  python -m camoucat gpu-setup 0000:01:00.0 | sudo sh
  ```
  A launch that fails for want of any of this ends its error with that
  command. The settings let any local user start a root X server.
  `gpu-xorg-config` prints just the card's config. As root, nothing is
  installed: a temporary config is used instead.
- **It leaves your desktop alone.** The server drives no monitor, shares the
  current VT and exits when the browser closes. If the active VT changes while
  it starts, the launch switches back, stops the server and raises
  `GpuVtTakeover`.
- **The launch checks the browser renders on the card.** A page draws WebGL
  and the launch waits up to 30 s (`CAMOUCAT_GPU_WAIT_S`) for the kernel to
  account GPU work to the browser. If it never does, the browser is closed and
  `GpuSoftwareFallback` is raised; `require_gpu=False` warns instead. There is
  no fallback to Xvfb.
- **The identity claims that card.** On the host's OS the identity claims the
  GPU Firefox reports, read on this display, so it is the card's and not the
  desktop's (see [The canvas on another OS](#the-canvas-on-another-os)).
- The browser gets `DISPLAY` and the X11 backend, and nothing that chooses a
  GL driver. These prefs default on, and `firefox_user_prefs` wins:
  `gfx.webrender.all`, `layers.acceleration.force-enabled`,
  `gfx.x11-egl.enabled`, `gfx.canvas.accelerated` and
  `gfx.canvas.accelerated.force-enabled`.

Every error here is a `VirtualDisplayError`.

### Remote server

Run Camoucat in one process and connect from any language Playwright supports:

```python
from camoucat.server import launch_server

launch_server(headless=True, geoip=True, port=1234, ws_path="camoucat")
```

It prints the websocket endpoint. Connect with
`playwright.firefox.connect("ws://localhost:1234/camoucat")`. A persistent
context cannot be served.

### Your own Playwright instance

`NewBrowser()` launches on a Playwright instance you already have, and
`launch_options()` returns the keyword arguments for
`playwright.firefox.launch()`:

```python
from playwright.sync_api import sync_playwright
from camoucat import NewBrowser, launch_options

with sync_playwright() as playwright:
    browser = NewBrowser(playwright, os="linux", headless=True)
    browser.close()

    browser = playwright.firefox.launch(**launch_options(os="linux", headless=True))
    browser.close()
```

Prefer `NewBrowser()`: it also defaults new pages to `no_viewport` when the
window size is spoofed, and to the host's own color scheme and motion settings.

### Defaults file

Every launch starts from
[`camoucat.defaults.json`](../src/camoucat.defaults.json), which lists each launch
option with its default, what it does and example values. An option passed to
the launch call always wins. To change a default for every launch on this
machine, write your own copy and edit it:

```sh
camoucat defaults   # writes ~/.config/camoucat/defaults.json on Linux, prints its path
```

Your copy may keep only the options you change, e.g. `{"headless": "virtual"}`.
`CAMOUCAT_DEFAULTS=<path>` reads another file. An unknown option, or a value of
another type than the default's, raises `ValueError`.

### Passthrough

`passthrough=True` launches the browser as this machine's own: no fingerprint
is drawn and nothing is injected, so pages read this machine's user agent,
screen, GPU, fonts, timezone and languages.

```python
from camoucat import Camoucat

with Camoucat(passthrough=True, headless=True) as browser:
    page = browser.new_page()
```

Behaviour options still apply: `proxy`, `headless`, `addons`, `humanize`,
`block_*`, `main_world_eval`. Options that set an identity (`os`, `config`,
`fingerprint`, `locale`, `geoip`, `screen`, `window`, `fonts`, `webgl_config`,
...) raise `ValueError` with it, and so do `preset`, `os`, `ff_version` and
`webrtc_ip` in `NewContext()` on its browser. With a proxy it warns: the
timezone and languages stay this machine's, not the exit's. On `headless="virtual"` the
display is 1920x1080 unless `CAMOUCAT_VIRTUAL_DISPLAY_SIZE` says otherwise.

### Telemetry

None. This fork removed upstream's anti-bot outcome reporter outright: nothing
is counted and nothing is sent. `telemetry=` and a `"telemetry"` key in your
defaults file are still accepted, and ignored, so code that turned it off keeps
working.

## Launch options

`Camoucat`, `AsyncCamoucat`, `NewBrowser`, `AsyncNewBrowser`, `launch_server`
and `launch_options` all take these keyword arguments, with defaults from the
[defaults file](#defaults-file). Any other keyword is
passed to Playwright's `firefox.launch()` (or `launch_persistent_context()`).

| Option | Type | Default | Effect |
|---|---|---|---|
| `passthrough` | `bool` | `False` | Present this machine: no identity is drawn or injected. See [Passthrough](#passthrough). |
| `telemetry` | `bool` | ignored | Retired: no telemetry is sent. See [Telemetry](#telemetry). |
| `os` | `str` or `list[str]` | fpgen's real-world mix | `"windows"`, `"macos"`, `"linux"`, or a list to pick from. |
| `headless` | `bool`, `"virtual"` or `"virtual-gpu"` | `False` | See [Headless modes](#headless-modes). |
| `gpu` | `str` or `int` | `CAMOUCAT_GPU`, or the only GPU | The card for `headless=True` on Linux (there, unset, also the one the host booted on) and `headless="virtual-gpu"`. See [The GPU display](#the-gpu-display). Not taken by `launch_options`. |
| `require_gpu` | `bool` | `True` | With `headless="virtual-gpu"`, fail the launch when the browser does not render on the card; `False` warns. Not taken by `launch_options`. |
| `proxy` | `dict` | none | Playwright proxy: `server`, `username`, `password`, `bypass`. A `socks5://` proxy can have a username and password too (RFC 1929), which Playwright alone refuses; the same holds for `NewContext()` and `new_context()`. The credentials may be in the URL (`socks5://user:pass@host:port`, percent-encoded; the fields win), `socks5h://` is read as `socks5://`, and a SOCKS5 server needs an explicit port: anything else raises `InvalidProxy`. A `CAMOU_PROXY_CREDENTIALS` map (`{"host:port": {"username", "password"}}`) in `env` passes through to the browser, which reads it once and clears it. |
| `proxy_dns` | `'doh'` or `'exit'` | `'exit'` | Who resolves names behind the launch proxy. `'doh'`: the browser, by DNS over HTTPS through the proxy, as a Firefox at the exit resolves its own; it then sends real ECH and uses HTTP/3 and WebTransport over the proxy's UDP ASSOCIATE. A proxy that cannot reach the DoH host then fails every page. `'exit'`: the proxy is given names, and HTTP/3 is used from an origin's second connection, once its `Alt-Svc` is known. An HTTP proxy is always given names; `'doh'` with one raises `ValueError`. |
| `proxy_optimistic_data` | `bool` | `False` | Send each TLS connection's ClientHello behind the SOCKS5 CONNECT request, before the proxy's reply, so that the exit can send it the moment it has connected, as a Firefox at the exit would. Only for a proxy known to forward what it receives before its reply: behind one that discards it, every HTTPS navigation hangs, and nothing falls back. It applies to every SOCKS5 proxy of the browser; `True` with a launch proxy that is not `socks5://` raises `ValueError`. |
| `geoip` | `bool` or `str` | none | `True` finds the public IP (through `proxy` if set); a string uses that IP. Sets timezone, locale, geolocation and the WebRTC IP. Without a proxy, also decides whether IPv6 stays on. Needs the `geoip` extra. |
| `geoip_db` | `str` | the `camoucat set --geoip` choice | GeoIP database name, e.g. `"GeoIP AIO by daijro"`. |
| `locale` | `str` or `list[str]` | from `geoip`, else the drawn identity's | Locale(s), e.g. `"en-US"` or `["fr-FR", "en-US"]`. The first is used for `Intl`. |
| `humanize` | `bool \| float \| dict` | off | Human input. `True`, or the longest cursor move in seconds, is the camoucat-pro-free browser's own engine: it plans each move from where the cursor is, enters a page from the toolbar, leaves it where a curve crosses the edge, and paces presses and wheel notches as a person's; nothing runs in the driver. A dict runs engines in the driver instead: `myuri()`, `myuri(part=fn)` or `raw()` from `camoucat.humanize` per channel (`mouse`, `keyboard`, `scroll`; an omitted one is `myuri()`), plus an integer `seed` in [0, 2\*\*32) for its stream and myuri's `settings` (speeds, mistakes, pauses; [Human input](../../../typescript/camoucat/docs/README.md#human-input)); the browser then adds no pacing of its own. |
| `humanize_engine` | `str` | browser's (`'cursory'`) | The generator behind the browser's engine (`humanize=True`): `'cursory'` replays recorded human movements; `'mousecrack'` synthesizes them with a network trained on recordings. Without the browser's engine it raises `ValueError`. |
| `screen` | `camoucat.fingerprints.Screen` | the real display when headed | Bounds the generated screen: `Screen(max_width=1920, max_height=1080)`. |
| `window` | `(int, int)` | generated | Fixed outer window size. |
| `fonts` | `list[str]` | a real device's list for the OS | The font families a page finds, in place of the drawn list. On Windows, the names Firefox also answers for a listed family (`Arial` -> `Arial Black`) are added. |
| `custom_fonts_only` | `bool` | `False` | With `fonts`: turn off Firefox's own bundled-font loading (`gfx.bundled-fonts.activate`). On Linux the claimed OS's fonts come through fontconfig and still load. Warns: the font set no longer matches the OS. |
| `addons` | `list[str]` | none | Paths to extracted Firefox addons (folders with a `manifest.json`). |
| `exclude_addons` | `list[DefaultAddons \| str]` | none | Default addons to leave out. uBlock Origin blocks ads by default; `["UBO"]` turns it off. |
| `block_images` | `bool` | `None` | Block image loading. Warns: some WAFs detect it. `None` and `False` load images; `False` also refuses `low_bandwidth=3`. |
| `block_webrtc` | `bool` | `False` | Disable WebRTC entirely. |
| `block_webgl` | `bool` | `False` | Disable WebGL. Warns: many WAFs check for it. |
| `webgl_config` | `(vendor, renderer)` | drawn | Use one GPU fpgen has recorded for Firefox on `os` (see `camoucat.webgl.firefox_gpus`); any other pair raises `ValueError`. An explicit pair replaces a preset's GPU. Needs `os`. |
| `cpu` | `{'arch': 'x86' or 'arm', 'manufacturer': str}` | follows the GPU and cores, else x86 drawn | The CPU the identity computes as: canvas, Web Audio, Opus, relaxed-SIMD wasm and NaN signs differ between x86-64 and ARM64, and canvas and Opus between Intel and AMD. A manufacturer alone implies its arch. Per OS: macos x86 `intel`, arm `apple`; windows x86 `intel`/`amd`, arm `qualcomm`; linux x86 `intel`/`amd`, arm `apple`, `qualcomm`, `broadcom`, `nvidia`, `ampere`, `rockchip`, `mediatek`, `amlogic`, `allwinner`. A pair no machine on the OS has, or one the GPU contradicts, raises `ValueError`; without `os`, the OS is drawn among those with a recorded GPU for the CPU. By default an Apple GPU is Apple ARM, an Intel iGPU or Intel Mac Intel, a Radeon iGPU AMD, and 10, 14, 18, 22 or 28 logical cores Intel; otherwise x86, 81% Intel. A named ARM64 CPU is emulated on an x86-64 host, and Intel or AMD x86-64 on an ARM64 host; a drawn ARM64 CPU is emulated too when the build says its emulation is fast (`"armEmulation": "fast"` in its `capabilities.json`), and otherwise computes as the host, since a slow emulation is something a page can time. |
| `canvas_noise` | `bool` | `False` | Random canvas and WebGL readback, as in LibreWolf. Warns. `None` covers it only for another OS or GPU. See [The canvas on another OS](#the-canvas-on-another-os). |
| `gpu_passthrough` | `bool` | `False` | The host renders on the claimed GPU's vendor under another OS (a Linux container on a Windows host's GPU through WSL's d3d12). Checks the host's GPU and raises unless it is hardware from that vendor; leaves the canvas uncovered and WebGPU on. Not with `canvas_noise` on, `block_webgl` or `passthrough`. See [The canvas on another OS](#the-canvas-on-another-os). |
| `camera` | `bool` | none | Draw an identity of a machine that has a webcam. Otherwise some have one and some have none, as real machines do. Grants no page the camera. |
| `disable_coop` | `bool` | `False` | Turn off Cross-Origin-Opener-Policy so elements in cross-origin iframes (such as the Turnstile checkbox) can be clicked. Warns. |
| `main_world_eval` | `bool` | `False` | Allow `page.evaluate("mw:...")` and `mw:` init scripts to run in the page's own world. |
| `allow_addon_new_tab` | `bool` | `False` | Let addons open tabs. |
| `enable_cache` | `bool` | `False` | Keep Firefox's page and request caches. Uses more memory. |
| `low_bandwidth` | `int` | off | Spend fewer bytes on a proxy billed per byte; each level includes the one before. `1`: a 2 GiB disk cache instead of the 1 GB smart-size ceiling, which a page cannot see. `2`: also Firefox's cellular media preload, no link prefetch and no web fonts, which a page can see (warns). `3`: also blocks images, as `block_images` (and refuses `block_images=False`). Needs `enable_cache=True`. It intercepts no request: a route would make the browser fetch every revisit again. |
| `pin_cpu_cores` | `bool` | `False` | Linux and Windows: pin the browser to as many cores as `navigator.hardwareConcurrency` claims, so a page timing parallel workers measures the same number. Costs CPU and serializes concurrent launches. Off, the host's own count is reported, snapped to one real machines have; when that is below the host's (24 cores report 16), the browser is pinned to it anyway, or a page would measure more cores than it is told. A pin the OS refuses (a restricted container) is a `LeakWarning`. |
| `fingerprint` | fpgen fingerprint `dict` | drawn | Use this fpgen fingerprint instead of drawing one. Warns. |
| `fingerprint_preset` | `bool` or `dict` | `None` | Opt into a recorded real-device preset instead of fpgen: `True` picks a random bundled one, a dict uses that one. |
| `ff_version` | `int` | the browser's own | Firefox version to claim. Warns: a mismatch with the engine is detectable. |
| `config` | `dict` | none | Raw Camoucat properties ([`properties.json`](https://github.com/daijro/camoucat/blob/main/browser/settings/properties.json)). Overrides the generated identity; manual identity keys warn. A value you set is always used; one no real machine with the rest of the identity reports prints a `LeakWarning` naming it, which `i_know_what_im_doing` does not silence. A key the browser's `properties.json` does not declare is printed and skipped; with `CAMOUCAT_STRICT_CONFIG=1` it raises `UnknownProperty` instead. A `timezone` the browser does not know, such as `"utc"` for `"UTC"`, raises `InvalidPropertyType` before launch. |
| `firefox_user_prefs` | `dict` | none | Extra Firefox prefs. |
| `args` | `list[str]` | none | Extra browser command-line arguments. |
| `env` | `dict` | a copy of the environment | Environment variables for the browser. |
| `executable_path` | `str` or `Path` | the installed build | Use this binary. `CAMOUCAT_EXECUTABLE_PATH` sets it too. Raises with `browser`. |
| `browser` | `str` | the paired build | Launch another installed build: `"official/beta.20"`, `"beta.20"` or `"134.0.2-beta.20"`. Never downloads; warns like `camoucat set`. |
| `virtual_display` | `str` | none | Use an existing X display, e.g. `":99"`. |
| `i_know_what_im_doing` | `bool` | `False` | Silence the leak warnings above. |
| `debug` | `bool` | `False` | Print the config sent to the browser. |

`NewBrowser` and `AsyncNewBrowser` also take `persistent_context` and
`from_options` (a dict from `launch_options()` to use as is).

## CLI

`camoucat <command>`, or `python -m camoucat <command>`.

| Command | Options | What it does |
|---|---|---|
| `fetch [VERSION]` | | Install the paired build (or, after `set`, the latest in the chosen channel), or `VERSION` without making it active. A named or paired build is read from its own release; anything else syncs first. Exits non-zero when nothing is installed. |
| `sync` | `--spoof-os auto\|mac\|win\|lin`, `--spoof-arch auto\|x86_64\|i686\|arm64` | Refresh the list of available builds from every repository. |
| `set [SPECIFIER]` | `--geoip`, `--release` | Pin a build (`official/stable/134.0.2-beta.20`) or follow a channel (`official/stable`). No specifier opens a picker. `--geoip` picks the GeoIP database instead; `--release` goes back to the paired build. |
| `active` | | Print the active build. A build that is chosen but not downloaded is marked `(not fetched)`. |
| `list [installed\|all]` | `--path` | List installed builds, or every available one, as a tree. |
| `remove [VERSION]` | `--select`, `-y/--yes` | Remove one build, pick one interactively, or (with no argument) the whole data directory. |
| `version` | | Package versions (Camoucat, fpgen, Playwright), the active build and whether it is the latest in its channel, the GeoIP database, and storage paths and sizes. |
| `path` | | Print the data directory (`~/.cache/camoucat` on Linux). |
| `defaults` | | Write your own copy of the [defaults file](#defaults-file), unless you have one, and print its path. |
| `test [URL]` | `--executable-path PATH` | Open a headed browser with the Playwright inspector. |
| `server` | | Start a Playwright server with default options and print its websocket endpoint. |
| `gpu-setup [GPU]` | | Print the root script that sets this machine up for `headless="virtual-gpu"` on the card `GPU` names (or `CAMOUCAT_GPU`). Run it with `\| sudo sh`. |
| `gpu-xorg-config [GPU]` | | Print the Xorg config `headless="virtual-gpu"` needs for the card `GPU` names (or `CAMOUCAT_GPU`). |

`set` and `fetch` read builds from these repositories (`repos.yml`):

| Name | Repository |
|---|---|
| Official | `daijro/camoucat` |
| CoryKing | `coryking/camoufox` |
| JWriter20 | `JWriter20/camoufox` |

https://github.com/user-attachments/assets/992b1830-6b21-4024-9165-728854df1473

### Which browser build is used

Each release of this package is paired with the one browser build it was built
and tested with. `camoucat fetch` installs that build and every launch uses it,
even when other builds are installed and even when the paired build is a
prerelease. A launch with the paired build missing downloads it first, so
upgrading the package never runs a browser it was not tested with.

`camoucat set` overrides the pairing. The choice is kept, and each launch warns
that the build differs from the paired one. `camoucat set --release` goes back.
The `browser` launch option overrides it for one launch, the same way: the named
build must already be installed, and nothing is downloaded.

Every browser release declares the interface it speaks, and the package refuses
one it cannot drive: `sync` leaves it out, `fetch` refuses it, and a launch
fails, each saying which package upgrade is needed. Once a sync has seen such a
build, every launch warns that the package needs upgrading.

A development checkout (installed from the repository, not from PyPI) is
paired with nothing and follows its channel, `official/stable` by default.

## Development

From the root of [camoucore](https://github.com/CamouBrowser/camoucore):

```bash
python3 -m venv .venv
.venv/bin/pip install -r python/requirements-dev.txt -e 'python[geoip]'
.venv/bin/python python/core/scripts/pin-fpgen-model.py
cd python && ../.venv/bin/python -m pytest camoucat/tests
```

That is the suite CI's `python camoucat` job runs. Without the wrapper
installed, `python -m camoucore.camoucat <command>` is the CLI. Which suite covers which change is in
[`AGENTS.md`](https://github.com/coffeegrind123/camoucore/blob/main/AGENTS.md).

## Licence

MIT ([`LICENSE`](https://github.com/coffeegrind123/camoucore/blob/main/python/LICENSE)). The browser itself is MPL-2.0.
