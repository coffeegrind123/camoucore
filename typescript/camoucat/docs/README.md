<div align="center">

# camoucat (TypeScript)

#### The Node.js launcher for the Camoucat (formerly Camoufox) anti-detect browser.

</div>

`camoucat` drives the Camoucat browser through `playwright-core`. On every
launch it draws a complete device identity from
[`fpgen-js`](https://www.npmjs.com/package/fpgen-js), the TypeScript port of
[scrapfly's fpgen](https://github.com/scrapfly/fingerprint-generator), checks that the
parts agree with each other, and hands it to the browser, which spoofs it in
C++. With a proxy and `geoip: true` it also matches timezone, locale,
geolocation and the WebRTC IP to the proxy's exit IP.

It is a port of the Python package ([`python/`](https://github.com/daijro/camoucat/tree/main/python)) and does not call
Python. Both launchers read the same `properties.json`, write the same
`CAMOU_CONFIG`, share one browser install directory, and draw the same
identities: a pinned identity looks the same from either language. Notes for
AI coding agents are in [`AGENTS.md`](https://github.com/daijro/camoucat/blob/main/AGENTS.md#using-camoucat).

## Camoucat was Camoufox

Camoucat is Camoufox's new name. What used the old name still works, so
nothing has to change at once:

| Old name | New name | |
|---|---|---|
| `npm install camoufox` | `npm install camoucat` | The `camoufox` package depends on `camoucat` at the same version. Importing it or running its command warns once (a `DeprecationWarning`), naming `camoucat`. |
| `from "camoufox"`, `Camoufox`, `AsyncCamoufox` | `from "camoucat"`, `Camoucat`, `AsyncCamoucat` | The same exports. |
| the `camoufox` command | the `camoucat` command | The same CLI. |
| `CAMOUFOX_*` environment variables | `CAMOUCAT_*` | Both are read; when both are set, `CAMOUCAT_*` wins. Messages name the new one. |
| `~/.cache/camoufox` and `~/.config/camoufox` on Linux | `~/.cache/camoucat` and `~/.config/camoucat` | A folder under the old name keeps being used, so the browser is not downloaded again and your defaults file is still read. A new install, or a folder under the new name once it exists, uses the new one. |
| Browser builds released as `camoufox-<version>-<build>-<os>.<arch>.zip`, holding `camoufox-bin`, `camoufox.exe` or `Camoufox.app` | `camoucat-<version>-<build>-<os>.<arch>.zip`, holding `camoucat-bin`, `camoucat.exe` or `Camoucat.app` | A build released under either name is found, installed and launched. |

The browser's repository and its release tags stay where they are,
[daijro/camoucat](https://github.com/daijro/camoucat).

## Install

```bash
npm install camoucat playwright-core
npx camoucat fetch
```

`camoucat` is the [daijro/camoucat](https://github.com/daijro/camoucat)
repository's package: a wrapper that re-exports this launcher,
`camoucore/camoucat` in the `camoucore` package, at the exact camoucore release
that browser was tested with, and pins that browser build
(`camoucat/camoucat_pin`), so you import from `camoucat`. camoucore on its own
fetches the browser camoucore's CI tested it with.

| Requirement | Value |
|---|---|
| Node.js | 22.15 or newer |
| `playwright-core` | peer dependency, below 1.63 |
| GeoIP | built in; the [GeoIP All-in-One](https://github.com/daijro/geoip-all-in-one) database downloads on first use and is refreshed once it is a week old (a failed refresh keeps the local copy, with a warning), into `~/.cache/camoucore/geoip` on Linux (camoucore's cache, shared by every launcher built on it) |

`camoucat fetch` installs the browser build this release is paired with.
Without it, the first launch downloads it.
It reads the build's release with one GitHub API call and exits non-zero
when it installs nothing. On a shared CI runner, set `GITHUB_TOKEN` to raise
GitHub's API rate limit.

## Usage

`Camoucat()` returns a Playwright `Browser` (or a `BrowserContext` for a
persistent profile), so existing Playwright code works once the launch is
changed.

```javascript
import { Camoucat } from "camoucat";

const browser = await Camoucat({ headless: true });
const page = await browser.newPage();
await page.goto("https://example.com");
await browser.close();
```

Playwright-Python has a sync and an async API, so the Python package has both.
`playwright-core` has one, so here every function returns a promise.
`AsyncCamoucat`, `AsyncNewBrowser` and `AsyncNewContext` are aliases kept for
parity with Python.

### Proxy with a matching location

```javascript
import { Camoucat } from "camoucat";

const browser = await Camoucat({
    proxy: { server: "http://proxy.example.com:8080", username: "user", password: "pass" },
    geoip: true,
});
```

`geoip: true` looks up the exit IP through the proxy, then sets timezone,
locale, geolocation and the WebRTC IP from it. Pass an IP string instead to
skip the lookup.

Without a proxy, sites can reach this machine over IPv6. IPv6 stays on when the
machine's IPv6 address geolocates where the IPv4 identity does. Otherwise, the
browser behaves as on an IPv4-only network, and a `LeakWarning` says why.

### Persistent profile

```javascript
import { Camoucat } from "camoucat";

const context = await Camoucat({ persistent_context: true, user_data_dir: "./profiles/alice" });
const page = await context.newPage();
await page.goto("https://example.com");
await context.close();
```

### One browser, many identities

`NewContext()` gives each context its own identity (navigator, screen, WebGL,
fonts, voices, timezone, WebRTC IP), applied through
`addInitScript` before any page script runs. A context's GPU brings its own
WebGL parameters, extensions and shader precisions, which the camoucat-pro-free
browser answers in that context alone. Every context reports the launch's
core count: one process has one, and a page can count it with workers.
A context's voices are drawn for its own OS and locale (the first entry of
Playwright's language list), as a launch's are, and the launch registers
every voice such a draw can take (`voices:pool`), so a de-DE Windows context
in an en-US launch lists and speaks German Windows voices.

```javascript
import { Camoucat, NewContext } from "camoucat";

const browser = await Camoucat({ headless: true, canvas_noise: true });
const alice = await NewContext(browser, { os: "windows" });
const bob = await NewContext(browser, {
    os: "macos",
    proxy: { server: "http://proxy.example.com:8080", username: "user", password: "pass" },
});
await (await alice.newPage()).goto("https://example.com");
await (await bob.newPage()).goto("https://example.com");
await browser.close();
```

| `NewContext` option | Effect |
|---|---|
| `preset` | Use this fingerprint preset object instead of an fpgen draw. |
| `os` | `"windows"`, `"macos"` or `"linux"` for the drawn identity. On a browser without canvas noise, the host's OS, and anything else throws `ValueError`. |
| `ff_version` | Firefox major version claimed in the User-Agent. Defaults to the browser's own. |
| `webrtc_ip` | IPv4 or IPv6 address WebRTC reports. |
| `proxy` | Per-context proxy, in Playwright's format. The context is placed where the proxy exits: `webrtc_ip`, `timezoneId`, `locale` and `geolocation` each default to the exit IP's, looked up through the proxy unless all four are given, and `InvalidIP` is thrown if the lookup fails. The browser's own traffic (the push connection every context shares) belongs to no context: it takes the launch `proxy`, or without one the first proxied context's, for the browser's life. |
| `geolocation` | `{ latitude, longitude }`; also grants the `geolocation` permission. |
| anything else | Passed to Playwright's `browser.newContext()` (camelCase, e.g. `timezoneId`), overriding the generated value. |

A context's pages are the browser's window unless you pass `viewport`, and its
screen is drawn to hold that window. A `viewport` here, in `newContext()` or
`newPage()`, or in a persistent launch, is kept as given where the window holds it, and the context
claims a recorded screen that holds it with a real Firefox window's toolbars
around it. Only the browser's window cannot follow a context: a viewport larger
than it is a page larger than its own window, so a context's viewport is
clamped inside it, and that, or a `page.setViewportSize()` the screen cannot hold,
emits a `LeakWarning`.

Canvas noise belongs to the browser, not the context (see
[The canvas on another OS](#the-canvas-on-another-os)). By default it is off and
contexts claim what they ask. With `canvas_noise: null` a browser left uncovered
makes every context claim the host's OS and GPU too, since its canvas renders
there; contexts with other OSes, like the ones above, then need
`canvas_noise: true`.

Text rendering belongs to the browser as well. On a host of another OS, a
Windows or macOS launch identity sets that OS's font defaults and per-script
fallback, codec answers and subpixel glyph positions, and for Windows its line
metrics, GPU-decoded codecs and system colours ([docs/FONTS.md](https://github.com/coffeegrind123/camoucat-pro-free/blob/main/docs/FONTS.md#another-oss-identity-on-a-linux-host)).
They are read once per process, so every context gets the launch's, and a
context claiming another OS lays text out as the launch's OS does. Launch one
browser per OS your contexts claim, with `os` set to it.

The browser's own OS also decides some things for all its contexts. A browser
launched as Windows on a Linux or macOS host (`os: "windows"`, or drawn so)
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
(`canvas_noise: false`) they are never covered. With `canvas_noise: null`:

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
  and Mullvad Browser. Stock Firefox does not do this, so the launch emits a
  `LeakWarning`; the browser reads as a privacy-hardened Firefox rather than a
  stock one.

`canvas_noise: true` turns the protection on for any OS.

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

`gpu_passthrough: true` is for a host that renders on the claimed GPU under
another OS: a Linux container driving a Windows host's NVIDIA card through WSL's
d3d12 driver, claiming Windows Firefox on an NVIDIA GPU. The launcher reads the
driver's own renderer string (Firefox reports Mesa's d3d12 as "Generic
Renderer") and refuses unless it is a hardware GPU from the claimed GPU's
vendor. The canvas is then left uncovered, and WebGPU hands the page the
host's adapter; a Windows identity off Windows reports Windows' D3D12 adapter
limits (`webGpu:limits`, which only the camoucat-pro-free browser reads) instead
of the host backend's. Contexts of such a browser claim the launch's OS and
GPU.

### Turn off ad blocking

uBlock Origin is on by default and runs in each browser, where it takes memory:
most in the first minute, less once it settles. If ads are already blocked elsewhere, such as by your proxy or
DNS, leave it out:

```ts
import { Camoucat } from "camoucat";

const browser = await Camoucat({ exclude_addons: ["UBO"] });
const page = await browser.newPage();
await page.goto("https://example.com");
await browser.close();
```

### Headless modes

| `headless:` | What runs | Notes |
|---|---|---|
| `false` (default) | A normal window | Needs a display. |
| `true` | Firefox headless | Draws on the GPU, as a window does. macOS and Windows pick it. On Linux, only a build that says it can (`"headlessRenderNode": true` in its `capabilities.json`; no camoucat-pro-free release does yet) draws on a GPU: any other draws in software, or on a display's GL when there is one, and refuses a named GPU. There it is the host's only GPU or the one it booted on, with or without a display; `gpu` or `CAMOUCAT_GPU` names another, and `gpu: "software"` turns it off. With no GPU it draws in software, and so it does, with a `LeakWarning`, on a host with several where none is the one it booted on and none is named. |
| `"virtual"` (deprecated) | A headed browser on a private Xvfb display | Linux only, needs `Xvfb` and `setpriv` (util-linux). Handled by `Camoucat()`, `NewBrowser()` and `launchServer()`. The display is 1x1 unless `CAMOUCAT_VIRTUAL_DISPLAY_SIZE` (e.g. `1920x1080x24`) says otherwise. Xvfb has no GPU: canvas and WebGL render in software. |
| `"virtual-gpu"` (deprecated) | A headed browser on a private, headless Xorg server bound to one GPU | Linux only, needs Xorg and the card's driver. Canvas and WebGL render on the card. Handled like `"virtual"`. |

The two virtual displays still work, and warn on a browser build whose own headless
mode renders natively: there `true` draws on the host's GPU, if it has one, and needs no Xvfb or Xorg. Older
builds do not warn, since a page can still tell their headless mode from a window.

```javascript
import { Camoucat } from "camoucat";

const browser = await Camoucat({ headless: "virtual-gpu", gpu: "0000:01:00.0", os: "linux" });
```

The card is named by `gpu` or `CAMOUCAT_GPU`, never guessed. Without root,
set the machine up once per card. This installs Xorg and its setuid wrapper,
lets the wrapper start Xorg for any user and installs the card's config. A
launch that fails for want of it ends its error with this command:

```bash
npx camoucat gpu-setup 0000:01:00.0 | sudo sh
```

The launch checks that the browser renders on the card, and the identity claims
that card. The Python README explains the selectors, the checks and the
errors: [The GPU display](https://github.com/coffeegrind123/camoucore/blob/main/python/camoucat/docs/README.md#the-gpu-display).

### Remote server

```javascript
import { launchServer } from "camoucat";

const server = await launchServer({ headless: true, port: 1234, ws_path: "camoucat" });
console.log(server.wsEndpoint());
```

Connect from any Playwright client with `firefox.connect(endpoint)`. A
persistent context cannot be served.

### Your own Playwright instance

`NewBrowser()` launches on a `BrowserType` you pass, and `launchOptions()`
returns the options for `firefox.launch()`:

```javascript
import { firefox } from "playwright-core";
import { NewBrowser, launchOptions } from "camoucat";

const browser = await NewBrowser(firefox, { os: "linux", headless: true });
await browser.close();

const plain = await firefox.launch(await launchOptions({ os: "linux", headless: true }));
await plain.close();
```

Prefer `NewBrowser()`: it also defaults new pages to no viewport when the
window size is spoofed, and to the host's own color scheme and motion settings.
`launchOptions()` returns Playwright's camelCase keys (`executablePath`,
`firefoxUserPrefs`), and does not handle `headless: "virtual"` or `"virtual-gpu"`.

### Human input

`humanize: true` (or a number, the longest cursor move in seconds) is the camoucat-pro-free browser's own engine: Juggler plans each move from where the cursor is (Cursory, or mousecrack with `humanize_engine`), enters a page from the toolbar, leaves it where a curve crosses the edge, and paces presses and wheel notches as a person's. Nothing runs in the driver.

An object runs engines in the driver instead, per channel, in your own process. The browser then adds no pacing of its own: each Playwright call reaches the page as one native-looking event ([docs/humanize.md](https://github.com/coffeegrind123/camoucat-pro-free/blob/main/docs/humanize.md)).

```ts
import { Camoucat, myuri, raw } from "camoucat";

// `humanize: true` is the browser's engine; an object is the driver's
const browser = await Camoucat({
	humanize: {
		scroll: raw(),
		seed: 1234,
		settings: { mouse: { speedFactor: 2 }, typing: { wpm: 90 } },
	},
});
await browser.close();
```

- `myuri()` is [myuri](https://github.com/JWriter20/Myuri)'s smart actions, fitted to recordings of people on each OS and drawn for the launch identity's OS: the path, the press, the typing and the wheel turns, and the decisions around a click (scroll the element into view, choose the point, check that the press lands, try again when it does not). The package depends on it (`@jwriter20/myuri`), pinned to the release it was tested with.
- `cursory()` is another name for `myuri()`: myuri runs cursory's paths.
- `raw()` is Playwright as it is.
- A channel an object leaves out is `myuri()`. `humanize: null` or `false`, the default, humanizes nothing.
- `settings` are [myuri's settings](https://github.com/JWriter20/Myuri#settings): mouse, scroll and typing speed, overshoot, typing mistakes and pauses. Pass any subset; the rest keep myuri's defaults, and an unknown key throws before launch. The `seed` draws one person around them, each speed within ±`variation` (0.2) of the value set; `{ variation: 0 }` plays them exactly.

### Replacing a part

Each piece of myuri is a part you can replace with a function of yours, in your own process. The rest stay myuri's, so a scroll of your own still serves myuri's clicks, and your move still ends where myuri presses.

```ts
import { setTimeout as sleep } from "node:timers/promises";
import { Camoucat, myuri } from "camoucat";

const browser = await Camoucat({
	humanize: {
		// a pause to look, then myuri's path
		mouse: myuri({
			move: async (page, x, y, { default: path, rng }) => {
				await sleep(100 + 200 * rng());
				await path();
			},
		}),
		// Playwright's own scroll; `default()` would be myuri's wheel turns
		scroll: myuri({
			intoView: (page, locator) => locator.scrollIntoViewIfNeeded(),
		}),
		settings: { typing: { wpm: 70 } },
		seed: 1234,
	},
});
const page = await browser.newPage();
await page.setContent('<button id="submit" style="margin-top:3000px">Send</button>');
await page.locator("#submit").click();
await browser.close();
```

| Channel | Part | Called as | myuri's part |
|---|---|---|---|
| `mouse` | `move` | `fn(page, x, y, ctx)` | a path from the cursor to (x, y) |
| | `press` | `fn(page, button, clickCount, ctx)` | the dwell, then each press and its hold |
| | `point` | `fn(page, box, attempt, ctx)`, returns `[x, y]` | where in the element's visible box to aim; `attempt` counts the misses |
| | `reaches` | `fn(page, locator, x, y, pressing, ctx)`, returns `null` or why it misses | whether a press at (x, y) lands on the element: not covered, enabled |
| `scroll` | `intoView` | `fn(page, locator, ctx)` | wheel turns until the element is in view, waiting for each scroll to land |
| | `wheel` | `fn(page, dx, dy, ctx)` | one scroll split into wheel notches |
| `keyboard` | `type` | `fn(page, text, ctx)` | keys at a person's rhythm, with the mistakes they make |
| | `key` | `fn(page, key, ctx)` | one key or chord (`"Enter"`, `"Control+a"`) |

`ctx` is `{ default, rng, play }`:

- `default(...args)` runs myuri's part, with the same arguments when given none. A part that only adjusts myuri wraps it.
- `rng()` returns a float in [0, 1) from the humanize seed's stream: one stream per browser, number for number what the Python launcher draws for that seed.
- `play(steps)` dispatches steps at their times, in ms from the start of the call: `["move", x, y, t]`, `["down" | "up", button, t]`, `["wheel", dx, dy, t]` (one wheel event each), `["key", key, "down" | "up", t]`, `["text", text, t]`. A slow round trip delays one step and never adds up. Bad steps reject before anything is sent.
- Playwright calls inside a part are Playwright's own: `page.mouse.move` in a move part moves the mouse once. A part that throws rejects the call.

What each channel drives:

| Channel | For |
|---|---|
| `mouse` | `Mouse.move`/`click`/`dblclick`; `click`, `dblclick`, `hover`, `check` and `uncheck` on a `Page`, `Frame` or `Locator`, and the click that focuses a field before `fill` |
| `keyboard` | `Keyboard.type`/`press`; `fill`, `type`, `press` on a `Page`, `Frame` or `Locator`, and `Locator.pressSequentially` |
| `scroll` | `Mouse.wheel`, `Locator.scrollIntoViewIfNeeded`, and bringing an element into view before a pointer action, fill or typing |

- A click that never reaches its element rejects with Playwright's `TimeoutError` at the call's timeout, naming what covers the point. `trial: true` goes to Playwright alone, and `force: true` skips the reach check.
- `ElementHandle` methods, `tap`, `dragAndDrop` and `dragTo` are Playwright's own.
- The wrappers belong to the browser `Camoucat()` launched. For a browser from `connect()`, launch it without humanize and call `attach(browser, humanize, os)` with its identity's OS. Over a network each event is a round trip, so the launcher warns. `launchServer()` refuses any engine but `raw()`.

### Passthrough

`passthrough: true` launches the browser as this machine's own: no fingerprint
is drawn and nothing is injected, so pages read this machine's user agent,
screen, GPU, fonts, timezone and languages.

```ts
import { Camoucat } from "camoucat";

const browser = await Camoucat({ passthrough: true, headless: true });
const page = await browser.newPage();
```

Behaviour options still apply: `proxy`, `headless`, `addons`, `humanize`,
`block_*`, `main_world_eval`. Options that set an identity (`os`, `config`,
`fingerprint`, `locale`, `geoip`, `screen`, `window`, `fonts`, `webgl_config`,
...) throw `ValueError` with it, and so do `preset`, `os`, `ff_version` and
`webrtc_ip` in `NewContext()` on its browser. With a proxy it warns: the
timezone and languages stay this machine's, not the exit's. On
`headless: "virtual"` the display is 1920x1080 unless
`CAMOUCAT_VIRTUAL_DISPLAY_SIZE` says otherwise.

## Launch options

`Camoucat()`, `NewBrowser()`, `launchServer()` and `launchOptions()` take one
options object. Camoucat's own options keep the Python package's snake_case
names. Any other key is passed to Playwright's `firefox.launch()` (or
`launchPersistentContext()`), in Playwright's camelCase.

| Option | Type | Default | Effect |
|---|---|---|---|
| `os` | `string \| string[]` | fpgen's real-world mix | `"windows"`, `"macos"`, `"linux"`, or a list to pick from. |
| `headless` | `boolean \| "virtual" \| "virtual-gpu"` | `false` | See [Headless modes](#headless-modes). |
| `gpu` | `string \| number` | `CAMOUCAT_GPU`, or the only GPU | The card for `headless: true` on Linux (there, unset, also the one the host booted on) and `headless: "virtual-gpu"`. Not taken by `launchOptions()`. |
| `require_gpu` | `boolean` | `true` | With `headless: "virtual-gpu"`, fail the launch when the browser does not render on the card; `false` warns. Not taken by `launchOptions()`. |
| `proxy` | `{ server, username?, password?, bypass? }` | none | Playwright proxy. A `socks5://` proxy can have a username and password too (RFC 1929), which Playwright alone refuses; the same holds for `NewContext()` and `newContext()`. The credentials may be in the URL (`socks5://user:pass@host:port`, percent-encoded; the fields win), `socks5h://` is read as `socks5://`, and a SOCKS5 server needs an explicit port: anything else throws `InvalidProxy`. A `CAMOU_PROXY_CREDENTIALS` map (`{"host:port": {"username", "password"}}`) in `env` passes through to the browser, which reads it once and clears it. |
| `proxy_dns` | `"doh"` or `"exit"` | `"exit"` | Who resolves names behind the launch proxy. `"doh"`: the browser, by DNS over HTTPS through the proxy, as a Firefox at the exit resolves its own; it then sends real ECH and uses HTTP/3 and WebTransport over the proxy's UDP ASSOCIATE. A proxy that cannot reach the DoH host then fails every page. `"exit"`: the proxy is given names, and HTTP/3 is used from an origin's second connection, once its `Alt-Svc` is known. An HTTP proxy is always given names; `"doh"` with one throws `ValueError`. |
| `proxy_optimistic_data` | `boolean` | `false` | Send each TLS connection's ClientHello behind the SOCKS5 CONNECT request, before the proxy's reply, so that the exit can send it the moment it has connected, as a Firefox at the exit would. Only for a proxy known to forward what it receives before its reply: behind one that discards it, every HTTPS navigation hangs, and nothing falls back. It applies to every SOCKS5 proxy of the browser; `true` with a launch proxy that is not `socks5://` throws `ValueError`. |
| `geoip` | `boolean \| string` | none | `true` finds the public IP (through `proxy` if set); a string uses that IP. Sets timezone, locale, geolocation and the WebRTC IP. Without a proxy, also decides whether IPv6 stays on. |
| `geoip_db` | `string` | the `camoucat set --geoip` choice | GeoIP database name, e.g. `"GeoIP AIO by daijro"`. |
| `locale` | `string \| string[]` | from `geoip`, else the drawn identity's | Locale(s), e.g. `"en-US"`. The first is used for `Intl`. |
| `humanize` | `boolean \| number \| object` | off | Human input. `true`, or the longest cursor move in seconds, is the camoucat-pro-free browser's own engine; nothing runs in the driver. An object picks per channel (`mouse`, `keyboard`, `scroll`) [`myuri()`](#human-input), `myuri({ part: fn })` or `raw()`, an omitted channel being `myuri()`, plus an integer `seed` in [0, 2\*\*32) and myuri's `settings`, run in the driver; the browser then adds no pacing of its own. |
| `humanize_engine` | `string` | browser's (`"cursory"`) | The generator behind the browser's engine (`humanize: true`): `"cursory"` replays recorded human movements; `"mousecrack"` synthesizes them with a network trained on recordings. Without the browser's engine it throws `ValueError`. |
| `screen` | `Screen \| { max_width?, max_height?, min_width?, min_height? }` | the real display when headed | Bounds the generated screen. |
| `window` | `[number, number]` | generated | Fixed outer window size. |
| `fonts` | `string[]` | a real device's list for the OS | The font families a page finds, in place of the drawn list. On Windows, the names Firefox also answers for a listed family (`Arial` -> `Arial Black`) are added. |
| `custom_fonts_only` | `boolean` | `false` | With `fonts`: turn off Firefox's own bundled-font loading (`gfx.bundled-fonts.activate`). On Linux the claimed OS's fonts come through fontconfig and still load. Warns: the font set no longer matches the OS. |
| `addons` | `string[]` | none | Paths to extracted Firefox addons (folders with a `manifest.json`). |
| `exclude_addons` | `("UBO")[]` | none | Default addons to leave out. uBlock Origin blocks ads by default; `["UBO"]` turns it off. |
| `block_images` | `boolean` | `false` | Block image loading. Warns: some WAFs detect it. |
| `block_webrtc` | `boolean` | `false` | Disable WebRTC entirely. |
| `block_webgl` | `boolean` | `false` | Disable WebGL. Warns: many WAFs check for it. |
| `webgl_config` | `[vendor, renderer]` | drawn | Use one GPU fpgen has recorded for Firefox on `os`; any other pair throws. An explicit pair replaces a preset's GPU. Needs `os`. |
| `cpu` | `{ arch?: "x86" \| "arm", manufacturer?: string }` | follows the GPU and cores, else x86 drawn | The CPU the identity computes as: canvas, Web Audio, Opus, relaxed-SIMD wasm and NaN signs differ between x86-64 and ARM64, and canvas and Opus between Intel and AMD. A manufacturer alone implies its arch. Per OS: macos x86 `intel`, arm `apple`; windows x86 `intel`/`amd`, arm `qualcomm`; linux x86 `intel`/`amd`, arm `apple`, `qualcomm`, `broadcom`, `nvidia`, `ampere`, `rockchip`, `mediatek`, `amlogic`, `allwinner`. A pair no machine on the OS has, or one the GPU contradicts, throws `ValueError`; without `os`, the OS is drawn among those with a recorded GPU for the CPU. By default an Apple GPU is Apple ARM, an Intel iGPU or Intel Mac Intel, a Radeon iGPU AMD, and 10, 14, 18, 22 or 28 logical cores Intel; otherwise x86, 81% Intel. A named ARM64 CPU is emulated on an x86-64 host, and Intel or AMD x86-64 on an ARM64 host; a drawn ARM64 CPU is emulated too when the build says its emulation is fast (`"armEmulation": "fast"` in its `capabilities.json`), and otherwise computes as the host, since a slow emulation is something a page can time. |
| `canvas_noise` | `boolean` | `false` | Random canvas and WebGL readback, as in LibreWolf. Warns. `null` covers it only for another OS or GPU. See [The canvas on another OS](#the-canvas-on-another-os). |
| `gpu_passthrough` | `boolean` | `false` | The host renders on the claimed GPU's vendor under another OS (a Linux container on a Windows host's GPU through WSL's d3d12). Checks the host's GPU and raises unless it is hardware from that vendor; leaves the canvas uncovered and WebGPU on. Not with `canvas_noise` on or `block_webgl`. See [The canvas on another OS](#the-canvas-on-another-os). |
| `camera` | `boolean` | none | Draw an identity of a machine that has a webcam. Otherwise some have one and some have none, as real machines do. Grants no page the camera. |
| `disable_coop` | `boolean` | `false` | Turn off Cross-Origin-Opener-Policy so elements in cross-origin iframes (such as the Turnstile checkbox) can be clicked. Warns. |
| `main_world_eval` | `boolean` | `false` | Allow `page.evaluate("mw:...")` and `mw:` init scripts to run in the page's own world. |
| `allow_addon_new_tab` | `boolean` | `false` | Let addons open tabs. |
| `enable_cache` | `boolean` | `false` | Keep Firefox's page and request caches. Uses more memory. |
| `low_bandwidth` | `number` | off | Spend fewer bytes on a proxy billed per byte; each level includes the one before. `1`: a 2 GiB disk cache instead of the 1 GB smart-size ceiling, which a page cannot see. `2`: also Firefox's cellular media preload, no link prefetch and no web fonts, which a page can see (warns). `3`: also blocks images, as `block_images` (and refuses `block_images: false`). Needs `enable_cache: true`. It intercepts no request: a route would make the browser fetch every revisit again. |
| `pin_cpu_cores` | `boolean` | `false` | Linux and Windows: pin the browser to as many cores as `navigator.hardwareConcurrency` claims. Costs CPU and serializes concurrent launches. Off, the host's own count is reported, snapped to one real machines have; when that is below the host's (24 cores report 16), the browser is pinned to it anyway, or a page would measure more cores than it is told. A pin the OS refuses (a restricted container) is a `LeakWarning`. |
| `fingerprint` | fpgen fingerprint object | drawn | Use this fpgen fingerprint instead of drawing one. Warns. |
| `fingerprint_preset` | `boolean \| object` | `undefined` | Opt into a recorded real-device preset instead of fpgen: `true` picks a random bundled one, an object uses that one. |
| `ff_version` | `number` | the browser's own | Firefox version to claim. Warns: a mismatch with the engine is detectable. |
| `config` | `object` | none | Raw Camoucat properties ([`properties.json`](https://github.com/daijro/camoucat/blob/main/browser/settings/properties.json)). Overrides the generated identity; manual identity keys warn. A value you set is always used; one no real machine with the rest of the identity reports prints a `LeakWarning` naming it, which `i_know_what_im_doing` does not silence. A key the browser's `properties.json` does not declare is printed and skipped; with `CAMOUCAT_STRICT_CONFIG=1` it throws `UnknownProperty` instead. A `timezone` the browser does not know, such as `"utc"` for `"UTC"`, throws `InvalidPropertyType` before launch. |
| `firefox_user_prefs` | `object` | none | Extra Firefox prefs. |
| `args` | `string[]` | none | Extra browser command-line arguments. |
| `env` | `object` | a copy of `process.env` | Environment variables for the browser. |
| `executable_path` | `string` | the installed build | Use this binary. `CAMOUCAT_EXECUTABLE_PATH` sets it too. Raises with `browser`. |
| `browser` | `string` | the paired build | Launch another installed build: `"official/beta.20"`, `"beta.20"` or `"134.0.2-beta.20"`. Never downloads; warns like `camoucat set`. |
| `virtual_display` | `string` | none | Use an existing X display, e.g. `":99"`. |
| `i_know_what_im_doing` | `boolean` | `false` | Silence the leak warnings above. |
| `debug` | `boolean` | `false` | Print the config sent to the browser. |

`Camoucat()` and `NewBrowser()` also take `persistent_context`, `user_data_dir`
and `from_options` (an object from `launchOptions()` to use as is).
`launchServer()` also takes `port` and `ws_path`.

## CLI

`npx camoucat <command>`. The commands match the Python package's.

| Command | Options | What it does |
|---|---|---|
| `fetch [version]` | | Install the paired build (or, after `set`, the latest in the chosen channel), or `version` without making it active. A named or paired build is read from its own release; anything else syncs first. Exits non-zero when nothing is installed. |
| `sync` | `--spoof-os auto\|mac\|win\|lin`, `--spoof-arch auto\|x86_64\|i686\|arm64` | Refresh the list of available builds. |
| `set [specifier]` | `--geoip`, `--release` | Pin a build (`official/stable/134.0.2-beta.20`) or follow a channel (`official/stable`). No specifier opens a picker. `--geoip` picks the GeoIP database instead; `--release` goes back to the paired build. |
| `active` | | Print the active build. A build that is chosen but not downloaded is marked `(not fetched)`. |
| `list [installed\|all]` | `--path` | List installed builds, or every available one. |
| `remove [version]` | `--select`, `-y/--yes` | Remove one build, pick one interactively, or (with no argument) everything. |
| `version` | | Package versions, the active build, the GeoIP database, and storage paths and sizes. |
| `path` | | Print the data directory (`~/.cache/camoucat` on Linux). |
| `test [url]` | `--executable-path <path>` | Open a headed browser with the Playwright inspector. |
| `server` | | Start a Playwright server and print its websocket endpoint. |
| `gpu-setup [gpu]` | | Print the root script that sets this machine up for `headless: "virtual-gpu"` on the card `gpu` names (or `CAMOUCAT_GPU`). Run it with `\| sudo sh`. |
| `gpu-xorg-config [gpu]` | | Print the Xorg config `headless: "virtual-gpu"` needs for the card `gpu` names (or `CAMOUCAT_GPU`). |

Each release is paired with the one browser build it was built and tested with,
the same build as the Python release of the same version, and every launch uses
it until `camoucat set` chooses another. The Python README explains the rules:
[Which browser build is used](https://github.com/coffeegrind123/camoucore/blob/main/python/camoucat/docs/README.md#which-browser-build-is-used).

## Development

The tests compare this launcher's output with its Python twin's, so they need
a Python with this checkout's `python/` installed: the repository's `.venv`, or
`CAMOUCAT_PYTHON`. From the root of [camoucore](https://github.com/CamouBrowser/camoucore):

```bash
python3 -m venv .venv
.venv/bin/pip install -r python/requirements-dev.txt -e 'python[geoip]'
.venv/bin/python python/core/scripts/pin-fpgen-model.py
pnpm install
cd typescript
pnpm build            # tsc -> dist/, then copy the Python package's data files into dist/
pnpm test:camoucat    # records the golden fixtures from the Python twin, then runs vitest
pnpm check       # biome lint and format
pnpm typecheck   # tsc --noEmit
```

The data files (presets, fonts, voices, ...) have one copy, in
`python/camoucat/src/`. `DATA_FILES` in `typescript/camoucat/src/paths.ts` lists them, and the
build copies them into the package.

**Parity.** Before the suite runs, `typescript/camoucat/tests/golden-setup.ts` runs the scripts in
`typescript/camoucat/scripts/golden/`, which record the Python twin's output over fixed
inputs into `typescript/camoucat/tests/fixtures/` (git-ignored). The TypeScript tests must reproduce it
exactly, `launch_options()` byte for byte including the `CAMOU_CONFIG` blob. A
Python change that is not mirrored here fails `pnpm test:camoucat`. Use Python 3.14:
`pySum()` follows its `sum()`, and that test skips on 3.12 and 3.13.

The end-to-end suite launches a real browser through both launchers and
compares what a page sees:

```bash
CAMOUCAT_E2E=1 CAMOUCAT_EXECUTABLE=/path/to/camoucat-bin pnpm exec vitest run --project camoucat camoucat/tests/e2e.test.ts
```

**Releases.** The npm and PyPI packages are released together by
[`release.yml`](https://github.com/coffeegrind123/camoucore/blob/main/.github/workflows/release.yml), at the same version
([`RELEASING.md`](https://github.com/coffeegrind123/camoucore/blob/main/RELEASING.md)). `scripts/check-pack.mjs` checks
that the tarball carries every data file, installs into an empty project, and
works behind a wrapper built as RELEASING.md describes.
npm uploads use trusted publishing; no token is stored.

## Licence

MIT ([`LICENSE`](https://github.com/coffeegrind123/camoucore/blob/main/typescript/LICENSE)).
The browser itself is MPL-2.0. camoucore carries a port of NumPy's pairwise
summation, with its notice, and depends on [`fpgen-js`](https://www.npmjs.com/package/fpgen-js) (Apache-2.0) and
[`python-random`](https://www.npmjs.com/package/python-random), a bit-exact port
of CPython's `random`, so seeded draws match the Python launcher.
