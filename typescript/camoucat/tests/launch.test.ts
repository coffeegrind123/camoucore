/**
 * Ports of the pythonlib launch-layer tests:
 *   test_launch_environment.py, test_launch_geometry.py, test_humanize.py,
 *   test_viewport_default.py, test_executable_path_bundle.py,
 *   test_executable_path_version_warning.py, test_voices.py (launch half),
 *   test_identity_salt.py (launch half).
 *
 * The goldens (launch-golden.test.ts) pin exact output; these pin the
 * behaviours the Python suite names, with the same stubs.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	BUNDLE,
	BUNDLE_EXE,
	configOf,
	fingerprints,
	HOME,
	isolateLaunch,
	quietly,
	restoreDeps,
	SCRATCH,
	stubHost,
	utils,
	warnings,
} from "./launch-host.js";

const { OSError, PyFloat } = await import("../src/pycompat.js");
const { Version } = await import("../src/pkgman.js");
const { cursory, myuri, normalize, raw } = await import("../src/humanize.js");
const { InvalidPropertyType, UnknownIPLocation } = await import(
	"../src/exceptions.js"
);
const cpuAffinity = await import("../../core/src/cpu_affinity.js");
const webgl = await import("../src/webgl.js");
const { attachDriverDefaults } = await import("../src/driver_defaults.js");
const paths = await import("../src/paths.js");

// Imported after launch-host, which has to set the cache directory first.
const { MODEL } = await import("./fpgen-setup.js");

const deps = utils.utilsDeps;
// The real disk probe, captured before any test stubs it.
const realQuotaProbe = deps.stockProfileDiskCapacityKb;
const LINUX_UA =
	"Mozilla/5.0 (X11; Linux x86_64; rv:152.0) Gecko/20100101 Firefox/152.0";
const MAC_UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:152.0) Gecko/20100101 Firefox/152.0";
const WIN_UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:152.0) Gecko/20100101 Firefox/152.0";
const EXPLICIT_LINUX_GPU: [string, string] = [
	"NVIDIA Corporation",
	"NVIDIA GeForce GTX 980, or similar",
];

afterEach(() => restoreDeps());
afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

const launch = (opts: Record<string, any>) =>
	quietly(() => utils.launchOptions({ env: { HOME }, ...opts }));

/** The launch's config, and whether it emitted `category` containing `text`. */
async function launchWarning(
	opts: Record<string, any>,
	category: string,
	text: string,
): Promise<{ config: Record<string, any>; warned: boolean }> {
	const {
		result,
		error,
		warnings: caught,
	} = await warnings.recordWarnings(() =>
		utils.launchOptions({ env: { HOME }, ...opts }),
	);
	if (error) throw error;
	return {
		config: configOf(result as Record<string, any>),
		warned: caught.some(
			(w) => w.category === category && w.message.includes(text),
		),
	};
}
const REPORT = "github.com/daijro/camoucat/issues/new";

describe("test_launch_environment: virtual display", () => {
	beforeEach(() => isolateLaunch());

	const withVirtualDisplay = (extra: Record<string, any> = {}) =>
		launch({
			virtual_display: ":4242",
			headless: true,
			block_webgl: true,
			i_know_what_im_doing: true,
			...extra,
		});

	it("does not mutate the process environment", async () => {
		const keys = [
			"DISPLAY",
			"GDK_BACKEND",
			"WAYLAND_DISPLAY",
			"MOZ_ENABLE_WAYLAND",
		];
		const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
		delete process.env.DISPLAY;
		process.env.GDK_BACKEND = "wayland";
		process.env.WAYLAND_DISPLAY = "wayland-0";
		process.env.MOZ_ENABLE_WAYLAND = "1";
		try {
			const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
			const options = await quietly(() =>
				utils.launchOptions({
					virtual_display: ":4242",
					headless: true,
					block_webgl: true,
					i_know_what_im_doing: true,
				}),
			);
			expect(Object.fromEntries(keys.map((k) => [k, process.env[k]]))).toEqual(
				before,
			);
			expect(options.env.DISPLAY).toBe(":4242");
			expect(options.env.GDK_BACKEND).toBe("x11");
			expect("WAYLAND_DISPLAY" in options.env).toBe(false);
			expect(options.env.MOZ_ENABLE_WAYLAND).toBe("0");
		} finally {
			for (const [k, v] of Object.entries(saved)) {
				if (v === undefined) delete process.env[k];
				else process.env[k] = v;
			}
		}
	});

	it("does not mutate the caller's environment", async () => {
		const callerEnv = {
			UNCHANGED: "value",
			GDK_BACKEND: "wayland",
			WAYLAND_DISPLAY: "wayland-0",
			MOZ_ENABLE_WAYLAND: "1",
		};
		const before = { ...callerEnv };
		const options = await withVirtualDisplay({ env: callerEnv });
		expect(callerEnv).toEqual(before);
		expect(options.env.UNCHANGED).toBe("value");
		expect(options.env.DISPLAY).toBe(":4242");
		expect(options.env.GDK_BACKEND).toBe("x11");
		expect("WAYLAND_DISPLAY" in options.env).toBe(false);
		expect(options.env.MOZ_ENABLE_WAYLAND).toBe("0");
	});
});

describe("test_launch_environment: caller inputs", () => {
	beforeEach(() => isolateLaunch());

	// A caller's objects, reused for a second launch, must not carry the first
	// launch's identity in. The first launch's webGl:vendor left in a reused
	// config read as a GPU the caller named, so the second launch covered its
	// canvas.
	it("does not mutate the caller's inputs", async () => {
		deps.addDefaultAddons = async (addons: string[]) => {
			addons.push("/default-addon");
		};
		deps.confirmPaths = () => undefined;
		const inputs = {
			config: { "navigator.userAgent": WIN_UA },
			firefox_user_prefs: { "caller.pref": 1 },
			args: ["-caller-arg"],
			addons: ["/caller-addon"],
		};
		const before = structuredClone(inputs);
		const options = await launch({
			block_webgl: true,
			i_know_what_im_doing: true,
			...inputs,
		});
		expect(inputs).toEqual(before);
		expect(options.firefoxUserPrefs["caller.pref"]).toBe(1);
	});
});

describe("test_launch_environment: prefs", () => {
	beforeEach(() => isolateLaunch());

	const prefsFor = async (opts: Record<string, any>) =>
		(await launch({ i_know_what_im_doing: true, ...opts })).firefoxUserPrefs;
	const ua = (u: string, config: Record<string, any> = {}) => ({
		config: { "navigator.userAgent": u, ...config },
	});

	describe("font fallback async pref (Linux only)", () => {
		const PREF = "gfx.font_rendering.fallback.async";
		it("linux disables it", async () => {
			expect((await prefsFor(ua(LINUX_UA)))[PREF]).toBe(false);
		});
		// On its own host; on a Linux host the Linux platform code needs it off
		// whatever the identity claims.
		const onHost = async (
			host: "mac" | "win" | "lin",
			opts: Record<string, any>,
		) => {
			const before = deps.hostOsKey;
			deps.hostOsKey = () => host;
			try {
				return await prefsFor(opts);
			} finally {
				deps.hostOsKey = before;
			}
		};
		it("macOS keeps it", async () => {
			expect(PREF in (await onHost("mac", ua(MAC_UA)))).toBe(false);
		});
		it("windows keeps it", async () => {
			expect(PREF in (await onHost("win", ua(WIN_UA)))).toBe(false);
		});
		it("another OS's identity on a Linux host disables it", async () => {
			expect((await onHost("lin", ua(WIN_UA)))[PREF]).toBe(false);
		});
		it("the caller's pref wins", async () => {
			const prefs = await prefsFor({
				...ua(LINUX_UA),
				firefox_user_prefs: { [PREF]: true },
			});
			expect(prefs[PREF]).toBe(true);
		});
	});

	describe("another OS's rendering, on any other host (test_claimed_os_rendering.py)", () => {
		// The claimed OS's answers replace the host build's on any host whose OS
		// is not the claimed one.
		const CONFIG_KEYS = [
			"fonts:metrics",
			"media:spoof_codecs",
			"media:hwCodecs",
		];
		const PREFS = [
			"font.name-list.emoji",
			"gfx.text.subpixel-position.force-enabled",
			...Object.keys(utils.WINDOWS_UI_COLORS),
		];
		const launchOn = async (host: "mac" | "win" | "lin", u: string) => {
			deps.hostOsKey = () => host;
			let config: Record<string, any> = {};
			deps.getEnvVars = (c: Record<string, any>) => {
				config = { ...c };
				return {};
			};
			const result = await launch({ i_know_what_im_doing: true, ...ua(u) });
			return { config, prefs: result.firefoxUserPrefs };
		};
		for (const host of ["lin", "mac"] as const) {
			it(`sets all of it for a Windows identity on a ${host} host`, async () => {
				const { config, prefs } = await launchOn(host, WIN_UA);
				expect(CONFIG_KEYS.filter((k) => !(k in config))).toEqual([]);
				expect(PREFS.filter((k) => !(k in prefs))).toEqual([]);
				expect(config["media:hwCodecs"]).toEqual([
					"video/avc",
					"video/hevc",
					"video/vp9",
				]);
				expect(prefs["font.name-list.serif.th"]).toBe("Tahoma");
				expect(config["fonts:raster"]).toBe(
					host === "lin" ? "windows" : undefined,
				);
			});
		}
		for (const [host, u] of [
			["mac", MAC_UA],
			["win", WIN_UA],
			["lin", LINUX_UA],
			["mac", LINUX_UA],
		] as const) {
			it(`sets nothing on a ${host} host for ${u.slice(13, 20)}`, async () => {
				const { config, prefs } = await launchOn(host, u);
				expect(CONFIG_KEYS.filter((k) => k in config)).toEqual([]);
				expect(PREFS.filter((k) => k in prefs)).toEqual([]);
				expect("fonts:raster" in config).toBe(false);
			});
		}
		it("gives a macOS identity its fonts, codecs and glyph positions", async () => {
			for (const host of ["lin", "win"] as const) {
				const { config, prefs } = await launchOn(host, MAC_UA);
				expect(prefs["font.name-list.serif.th"]).toBe("Thonburi");
				expect(prefs["gfx.text.subpixel-position.force-enabled"]).toBe(true);
				expect(config["media:spoof_codecs"]).toBe(true);
				expect("media:hwCodecs" in config).toBe(false);
				expect("fonts:metrics" in config).toBe(false);
				expect("fonts:raster" in config).toBe(false);
				expect("ui.highlight" in prefs).toBe(false);
			}
		});
	});

	describe("custom_fonts_only warning", () => {
		const TEXT = "Disabling OS-specific fonts";
		const launchWith = async (opts: Record<string, any>) => {
			const { error, warnings: caught } = await warnings.recordWarnings(() =>
				utils.launchOptions({
					env: { HOME },
					...ua(LINUX_UA),
					fonts: ["Arial"],
					custom_fonts_only: true,
					...opts,
				}),
			);
			if (error) throw error;
			return caught.filter((w) => w.message.includes(TEXT));
		};
		it("the flag silences it", async () => {
			expect(await launchWith({ i_know_what_im_doing: true })).toEqual([]);
		});
		it("without the flag it warns and names the flag", async () => {
			const caught = await launchWith({});
			expect(caught).toHaveLength(1);
			expect(caught[0].message).toContain("pass `i_know_what_im_doing: true`");
		});
	});

	describe("toggle settings (test_launch_environment.py)", () => {
		// Fresh profiles omit off toggles; persistent profiles clear old values.
		const TOGGLES: [string, string, unknown, unknown][] = [
			["block_webrtc", "media.peerconnection.enabled", true, false],
			["block_images", "permissions.default.image", 1, 2],
			[
				"disable_coop",
				"browser.tabs.remote.useCrossOriginOpenerPolicy",
				true,
				false,
			],
		];
		for (const [flag, pref, stock, toggled] of TOGGLES) {
			it(`${flag} off writes no ${pref}, as stock writes none`, async () => {
				expect(await prefsFor(ua(LINUX_UA))).not.toHaveProperty([pref]);
			});
			it(`${flag} off clears a ${pref} an earlier launch left in prefs.js`, () => {
				const dir = fs.mkdtempSync(path.join(os.tmpdir(), "camoucat-toggle-"));
				try {
					fs.writeFileSync(
						path.join(dir, "prefs.js"),
						`user_pref("${pref}", ${JSON.stringify(toggled)});\n`,
					);
					const prefs: Record<string, unknown> = {};
					utils.setTogglePref(prefs, pref, false, stock, toggled, dir);
					expect(prefs).toEqual({ [pref]: stock });
					fs.writeFileSync(
						path.join(dir, "prefs.js"),
						`user_pref("${pref}", ${JSON.stringify(stock)});\n`,
					);
					const clean: Record<string, unknown> = {};
					utils.setTogglePref(clean, pref, false, stock, toggled, dir);
					expect(clean).toEqual({});
				} finally {
					fs.rmSync(dir, { recursive: true, force: true });
				}
			});
			it(`${flag} on writes the toggled ${pref}`, async () => {
				expect((await prefsFor({ ...ua(LINUX_UA), [flag]: true }))[pref]).toBe(
					toggled,
				);
			});
			it(`the caller's ${pref} wins`, async () => {
				const prefs = await prefsFor({
					...ua(LINUX_UA),
					firefox_user_prefs: { [pref]: toggled },
				});
				expect(prefs[pref]).toBe(toggled);
			});
		}
	});

	describe("geoip and IPv6 (test_launch_environment.py)", () => {
		// network.dns.disableIPv6 broke IPv6-only sites (daijro/camoucat#849)
		// while IPv6 literals still connected. IPv6 is kept when the host's
		// address geolocates where the identity does; otherwise
		// network:ipv4Only makes the browser behave as on an IPv4-only network.
		const IPV4 = "203.0.113.7";
		const HERE = { timezone: "America/Chicago", "locale:region": "US" };
		const PLACES: Record<string, Record<string, string>> = {
			[IPV4]: HERE,
			"2001:db8::1": HERE,
			"2001:db8::2": { timezone: "Europe/Berlin", "locale:region": "DE" },
		};

		async function launchWith(
			hostIPv6: string | null | (() => Promise<string | null>),
			opts: Record<string, any>,
		) {
			let sent: Record<string, any> = {};
			deps.hostOsKey = () => "win"; // the user agent's own
			deps.getGeolocation = async (ip: string) => {
				if (!(ip in PLACES)) {
					throw new UnknownIPLocation(ip);
				}
				return { asConfig: () => ({ ...PLACES[ip] }) } as any;
			};
			deps.publicIpv6 =
				typeof hostIPv6 === "function" ? hostIPv6 : async () => hostIPv6;
			deps.getEnvVars = (config) => {
				sent = config;
				return {};
			};
			const {
				result,
				error,
				warnings: caught,
			} = await warnings.recordWarnings(() =>
				utils.launchOptions({ env: { HOME }, ...ua(WIN_UA), ...opts }),
			);
			if (error) throw error;
			const prefs = (result as Record<string, any>).firefoxUserPrefs;
			expect("network.dns.disableIPv6" in prefs).toBe(false);
			const warned = caught.some(
				(w) =>
					w.category === "LeakWarning" &&
					w.message.includes("IPv6 address geolocates somewhere other"),
			);
			return { sent, warned, prefs };
		}

		describe("a caller's position is one unit (lang315/camoufox#793)", () => {
			const EXIT = {
				"geolocation:latitude": 41.8,
				"geolocation:longitude": -87.6,
				"geolocation:accuracy": 20,
			};
			const place = async (config: Record<string, number>) => {
				PLACES["203.0.113.8"] = { timezone: "America/Chicago", ...EXIT } as any;
				const { sent } = await launchWith(null, {
					config,
					geoip: "203.0.113.8",
					i_know_what_im_doing: true,
				});
				return Object.fromEntries(
					Object.entries(sent).filter(([key]) =>
						key.startsWith("geolocation:"),
					),
				);
			};

			it("both coordinates replace the exit's place", async () => {
				const mine = {
					"geolocation:latitude": 10,
					"geolocation:longitude": 20,
				};
				expect(await place(mine)).toEqual(mine);
				expect(await place({})).toEqual(EXIT);
			});

			it.each([
				"geolocation:latitude",
				"geolocation:longitude",
			])("%s alone is refused", async (key) => {
				await expect(place({ [key]: 10 })).rejects.toThrow(
					"geolocation:latitude and geolocation:longitude",
				);
			});
		});

		describe("a caller's locale is one unit (lang315/camoufox#557)", () => {
			// geoip's US draw carries locale:script Latn; a caller's zh-TW kept it
			// and asked for zh-Latn-TW, a tag no Firefox reports.
			const US = {
				timezone: "America/Chicago",
				"locale:language": "en",
				"locale:region": "US",
				"locale:script": "Latn",
			};

			it("drops geoip's script for a locale without a default one", async () => {
				PLACES["203.0.113.9"] = US;
				const { sent, prefs } = await launchWith(null, {
					geoip: "203.0.113.9",
					locale: "zh-TW",
				});
				expect("locale:script" in sent).toBe(false);
				expect(prefs["intl.locale.requested"]).toBe("zh-TW");
			});

			it("gives a caller's locale keys none of geoip's", async () => {
				PLACES["203.0.113.9"] = US;
				const { sent, prefs } = await launchWith(null, {
					geoip: "203.0.113.9",
					...ua(WIN_UA, { "locale:language": "zh", "locale:region": "TW" }),
				});
				expect("locale:script" in sent).toBe(false);
				expect(prefs["intl.locale.requested"]).toBe("zh-TW");
			});

			it("keeps geoip's locale whole without one of the caller's", async () => {
				PLACES["203.0.113.9"] = US;
				const { sent, prefs } = await launchWith(null, {
					geoip: "203.0.113.9",
				});
				expect(sent["locale:script"]).toBe("Latn");
				expect(prefs["intl.locale.requested"]).toBe("en-Latn-US");
			});
		});

		it("keeps IPv6 in the same place", async () => {
			const { sent, warned } = await launchWith("2001:db8::1", { geoip: IPV4 });
			expect("network:ipv4Only" in sent).toBe(false);
			expect(sent["webrtc:ipv4"]).toBe(IPV4);
			expect(warned).toBe(false);
		});

		it("keeps the caller's coordinates over the IP's", async () => {
			const mine = {
				"geolocation:latitude": 41.8,
				"geolocation:longitude": -87.7,
			};
			PLACES["203.0.113.8"] = {
				...HERE,
				"geolocation:latitude": 41.9,
				"geolocation:longitude": -87.6,
			} as any;
			const { sent } = await launchWith(null, {
				geoip: "203.0.113.8",
				...ua(WIN_UA, mine),
			});
			expect(sent).toMatchObject({ ...mine, ...HERE });
		});

		it("is an IPv4-only network with no IPv6 route", async () => {
			const { sent, warned } = await launchWith(null, { geoip: IPV4 });
			expect(sent["network:ipv4Only"]).toBe(true);
			expect(warned).toBe(false);
		});

		for (const [name, hostIPv6] of [
			["elsewhere", "2001:db8::2"],
			["unknown", "2001:db8::3"],
		]) {
			it(`drops IPv6 that disagrees (${name}) with a warning`, async () => {
				const { sent, warned } = await launchWith(hostIPv6, { geoip: IPV4 });
				expect(sent["network:ipv4Only"]).toBe(true);
				expect(warned).toBe(true);
			});
		}

		it("leaves IPv6 alone behind a proxy", async () => {
			const { sent } = await launchWith(
				async () => {
					throw new Error(
						"the host's IPv6 address is not what a proxied site sees",
					);
				},
				{ geoip: IPV4, proxy: { server: "http://127.0.0.1:3128" } },
			);
			expect("network:ipv4Only" in sent).toBe(false);
		});

		it("leaves IPv6 alone for an IPv6 identity", async () => {
			const { sent } = await launchWith(null, { geoip: "2001:db8::1" });
			expect("network:ipv4Only" in sent).toBe(false);
			expect(sent["webrtc:ipv6"]).toBe("2001:db8::1");
		});
	});

	describe("UI locale follows the Intl locale", () => {
		const PREF = "intl.locale.requested";
		it("a default identity pins en-US", async () => {
			expect((await prefsFor(ua(LINUX_UA)))[PREF]).toBe("en-US");
		});
		it("a spoofed locale selects the matching UI locale", async () => {
			// handle_locale adds the likely script (the language's Suppress-Script).
			expect((await prefsFor({ ...ua(LINUX_UA), locale: "fr-FR" }))[PREF]).toBe(
				"fr-Latn-FR",
			);
			expect((await prefsFor({ ...ua(LINUX_UA), locale: "pt-BR" }))[PREF]).toBe(
				"pt-Latn-BR",
			);
		});
		it("the first of several locales wins", async () => {
			expect(
				(await prefsFor({ ...ua(LINUX_UA), locale: "de-DE, en-US" }))[PREF],
			).toBe("de-Latn-DE");
		});
		it("a geoip-style config locale is used", async () => {
			const config = { "locale:language": "ja", "locale:region": "JP" };
			expect((await prefsFor(ua(LINUX_UA, config)))[PREF]).toBe("ja-JP");
		});
		it("keeps a script subtag", async () => {
			const config = {
				"locale:language": "zh",
				"locale:script": "Hant",
				"locale:region": "TW",
			};
			expect((await prefsFor(ua(LINUX_UA, config)))[PREF]).toBe("zh-Hant-TW");
		});
		it("the caller's pref wins", async () => {
			const prefs = await prefsFor({
				...ua(LINUX_UA),
				locale: "fr-FR",
				firefox_user_prefs: { [PREF]: "de" },
			});
			expect(prefs[PREF]).toBe("de");
		});
	});

	describe("search region follows the locale region", () => {
		const PREF = "browser.search.region";
		it("a locale with a region sets it", async () => {
			expect((await prefsFor({ ...ua(LINUX_UA), locale: "de-DE" }))[PREF]).toBe(
				"DE",
			);
		});
		it("no region sets nothing", async () => {
			const config = { "locale:language": "en" };
			expect(PREF in (await prefsFor(ua(LINUX_UA, config)))).toBe(false);
		});
		it("the caller's pref wins", async () => {
			const prefs = await prefsFor({
				...ua(LINUX_UA),
				locale: "de-DE",
				firefox_user_prefs: { [PREF]: "AT" },
			});
			expect(prefs[PREF]).toBe("AT");
		});
	});

	describe("webcompat interventions follow the claimed OS", () => {
		// The add-on's own platform names (intervention_helpers.js getOS,
		// appConstants.js getPlatform): what its interventions' "platforms" match.
		const PREF = "extensions.webcompat.platform_override";
		it.each([
			["windows", "windows", WIN_UA],
			["macos", "mac", MAC_UA],
			["linux", "linux", LINUX_UA],
		])("a %s identity matches %s", async (_os, platform, userAgent) => {
			expect((await prefsFor(ua(userAgent)))[PREF]).toBe(platform);
		});
		it("the caller's pref wins", async () => {
			const prefs = await prefsFor({
				...ua(WIN_UA),
				firefox_user_prefs: { [PREF]: "linux" },
			});
			expect(prefs[PREF]).toBe("linux");
		});
	});

	describe("prefs reach startup (CAMOU_PREFS_<n>)", () => {
		it("passes the prefs as env", async () => {
			const opts = await launch({
				...ua(WIN_UA),
				locale: "fr-FR",
				i_know_what_im_doing: true,
			});
			const keys = Object.keys(opts.env)
				.filter((k) => k.startsWith("CAMOU_PREFS_"))
				.sort(
					(a, b) => Number(a.split("_").pop()) - Number(b.split("_").pop()),
				);
			expect(keys[0]).toBe("CAMOU_PREFS_1");
			const prefs = JSON.parse(keys.map((k) => opts.env[k]).join(""));
			expect(prefs).toEqual(opts.firefoxUserPrefs);
			expect(prefs["intl.locale.requested"]).toBe("fr-Latn-FR");
		});

		it("chunks large prefs in order (2047 on Windows)", () => {
			deps.osName = () => "win";
			const prefs = Object.fromEntries(
				Array.from({ length: 200 }, (_, i) => [
					`camoufox.test.pref${i}`,
					"x".repeat(50),
				]),
			);
			const env = utils.getPrefEnvVars(prefs);
			const values = Object.values(env);
			expect(values.length).toBeGreaterThan(1);
			expect(values.every((v) => v.length <= 2047)).toBe(true);
			const joined = Array.from(
				{ length: values.length },
				(_, i) => env[`CAMOU_PREFS_${i + 1}`],
			).join("");
			expect(JSON.parse(joined)).toEqual(prefs);
		});

		it("no prefs, no env", () => {
			expect(utils.getPrefEnvVars({})).toEqual({});
		});

		it("is ASCII, and round-trips non-ASCII values (test_identity_salt)", () => {
			const prefs = {
				"font.name.serif.ja": "游明朝",
				"intl.accept_languages": "fr-FR, fr",
			};
			const env = utils.getPrefEnvVars(prefs);
			const joined = Array.from(
				{ length: Object.keys(env).length },
				(_, i) => env[`CAMOU_PREFS_${i + 1}`],
			).join("");
			expect([...joined].every((c) => c.charCodeAt(0) < 0x80)).toBe(true);
			expect(JSON.parse(joined)).toEqual(prefs);
			// json.dumps(ensure_ascii=True): lowercase \u escapes.
			expect(joined).toContain("\\u6e38\\u660e\\u671d");
		});
	});

	describe("renders at the claimed devicePixelRatio (test_display_scale.py)", () => {
		const PREF = "layout.css.devPixelsPerPx";
		const win = (dpr: number, opts: Record<string, any> = {}) =>
			prefsFor({
				...ua(WIN_UA, {
					"screen.width": 1382,
					"screen.height": 864,
					"window.outerWidth": 1280,
					"window.outerHeight": 900,
					"window.devicePixelRatio": dpr,
				}),
				headless: true,
				...opts,
			});
		it("sets the scale, and a caller's pref wins", async () => {
			expect((await win(2.5))[PREF]).toBe("2.5");
			expect((await win(1))[PREF]).toBe("1");
			expect(
				(await win(2.5, { firefox_user_prefs: { [PREF]: "1.0" } }))[PREF],
			).toBe("1.0");
		});
		it("refuses a window too large for the monitor", async () => {
			deps.osName = () => "lin";
			await expect(
				win(2.5, {
					headless: false,
					screen: new fingerprints.Screen({ maxWidth: 1920, maxHeight: 1080 }),
				}),
				// 1280 CSS px at 250%, less the 13px of Windows' frame at that scale
				// that the real window does not hold (test_display_scale.py).
			).rejects.toThrow("needs 3167.5 pixels, but this monitor has 1920");
		});
	});

	describe("Windows scrollbars follow the version the fonts present", () => {
		const PREF = "ui.useOverlayScrollbars";
		const prefs = (fonts: string[], u = WIN_UA) => prefsFor(ua(u, { fonts }));
		it("Windows 11 fonts get overlay scrollbars", async () => {
			expect((await prefs(["Arial", "Segoe UI Variable Text"]))[PREF]).toBe(1);
		});
		it("Windows 10 fonts get classic ones", async () => {
			expect((await prefs(["Arial", "Segoe UI", "Calibri"]))[PREF]).toBe(0);
		});
		it("other OSes get overlay", async () => {
			expect((await prefs(["DejaVu Sans"], LINUX_UA))[PREF]).toBe(1);
		});
	});

	describe("colour scheme of an identity of another OS", () => {
		const PREF = "ui.systemUsesDarkTheme";
		const onHost = async (host: "mac" | "win" | "lin") => {
			const before = deps.hostOsKey;
			deps.hostOsKey = () => host;
			try {
				return await prefsFor(ua(WIN_UA));
			} finally {
				deps.hostOsKey = before;
			}
		};
		it("another OS is light", async () => {
			expect((await onHost("lin"))[PREF]).toBe(0);
		});
		it("its own OS follows the desktop", async () => {
			expect(PREF in (await onHost("win"))).toBe(false);
		});
	});

	describe("Windows legacy font families", () => {
		const fontsFor = async (fonts: string[]) => {
			let config: Record<string, any> = {};
			deps.getEnvVars = ((c: Record<string, any>) => {
				config = { ...c };
				return {};
			}) as any;
			await launch({
				os: "windows",
				block_webgl: true,
				i_know_what_im_doing: true,
				...ua(WIN_UA, { fonts }),
			});
			return config.fonts;
		};
		it("exposes aliases of each presented canonical family", async () => {
			expect(await fontsFor(["Arial", "Calibri", "Franklin Gothic"])).toEqual([
				"Arial",
				"Calibri",
				"Franklin Gothic",
				"Arial Black",
				"Calibri Light",
				"Franklin Gothic Medium",
				"MS Shell Dlg 2",
			]);
		});
		it("exposes the faces a family names on their own", async () => {
			expect(await fontsFor(["Rockwell", "Sitka Text", "Sitka Small"])).toEqual(
				[
					"Rockwell",
					"Sitka Text",
					"Sitka Small",
					"Rockwell Condensed",
					"Rockwell Extra Bold",
					"Sitka",
					"MS Shell Dlg 2",
				],
			);
		});
		it("exposes Office faces of OS families only with an Office family", async () => {
			expect(await fontsFor(["Arial", "Franklin Gothic", "Agency FB"])).toEqual(
				[
					"Arial",
					"Franklin Gothic",
					"Agency FB",
					"Arial Black",
					"Franklin Gothic Medium",
					"Arial Narrow",
					"Franklin Gothic Demi",
					"Franklin Gothic Demi Cond",
					"Franklin Gothic Heavy",
					"Franklin Gothic Medium Cond",
					"MS Shell Dlg 2",
				],
			);
			expect(await fontsFor(["Arial", "Franklin Gothic"])).toEqual([
				"Arial",
				"Franklin Gothic",
				"Arial Black",
				"Franklin Gothic Medium",
				"MS Shell Dlg 2",
			]);
		});
		it("claims the dialog font once", async () => {
			// Form controls are drawn in it (test_windows_dialog_font.py).
			expect(await fontsFor(["MS Shell Dlg 2", "Tahoma"])).toEqual([
				"MS Shell Dlg 2",
				"Tahoma",
			]);
		});
		it("adds no alias without its canonical family", async () => {
			const fonts = await fontsFor(["Times New Roman"]);
			expect(fonts).not.toContain("Arial Black");
			expect(fonts).not.toContain("Calibri Light");
			expect(fonts).not.toContain("Franklin Gothic Medium");
		});
	});

	// test_launch_environment.py TestHeadlessLinuxReadsTheDesktop
	describe("a headless Linux identity reads the Ubuntu GNOME desktop", () => {
		const onHost = async (host: "lin" | "win", opts: Record<string, any>) => {
			deps.hostOsKey = () => host;
			return prefsFor(opts);
		};
		it("gets every recorded look-and-feel pref", async () => {
			const prefs = await onHost("lin", { ...ua(LINUX_UA), headless: true });
			for (const [pref, value] of Object.entries(
				paths.HEADLESS_DESKTOP.lin.prefs,
			)) {
				expect(prefs[pref]).toEqual(value);
			}
			expect(prefs["ui.accentcolor"]).toBe("rgb(233, 84, 32)");
			expect(prefs["ui.font.menu"]).toBe("Ubuntu Sans");
			expect(prefs["ui.dragThresholdX"]).toBe(8);
		});
		it("keeps a caller's pref", async () => {
			const prefs = await onHost("lin", {
				...ua(LINUX_UA),
				headless: true,
				firefox_user_prefs: { "ui.accentcolor": "#3584e4" },
			});
			expect(prefs["ui.accentcolor"]).toBe("#3584e4");
		});
		it("leaves headed, other identities and other hosts alone", async () => {
			for (const [headless, u, host] of [
				[false, LINUX_UA, "lin"],
				[true, WIN_UA, "lin"],
				[true, LINUX_UA, "win"],
			] as const) {
				const prefs = await onHost(host, { ...ua(u), headless });
				// This fork gives a Windows identity Windows's own accent
				// (launcher-constants.json): none gets GNOME's.
				expect(prefs["ui.accentcolor"]).not.toBe(
					paths.HEADLESS_DESKTOP.lin.prefs["ui.accentcolor"],
				);
				expect(prefs["ui.dragThresholdX"]).not.toBe(8);
			}
		});
		it("gets them on a virtual display, which has no desktop either", async () => {
			const prefs = await onHost("lin", {
				...ua(LINUX_UA),
				headless: false,
				virtual_display: ":99",
			});
			expect(prefs).toMatchObject(paths.HEADLESS_DESKTOP.lin.prefs);
		});
	});

	// test_windows_identity.py
	describe("a Windows identity on another host behaves as Windows", () => {
		const STYLE = "widget.non-native-theme.scrollbar.style";
		const onHost = async (
			host: "lin" | "win" | "mac",
			u: string,
			extra = {},
		) => {
			deps.hostOsKey = () => host;
			let config: Record<string, any> = {};
			deps.getEnvVars = ((c: Record<string, any>) => {
				config = { ...c };
				return {};
			}) as any;
			const prefs = await prefsFor({ ...ua(u), ...extra });
			return { config, prefs };
		};

		it("gets the CRT's math, Windows' keyboard and behaviour", async () => {
			const { config, prefs } = await onHost("lin", WIN_UA);
			expect(prefs["javascript.options.use_ucrt_math"]).toBe(true);
			expect(config["input:windowsKeyboard"]).toBe(true);
			for (const [pref, value] of Object.entries(
				utils.WINDOWS_BEHAVIOUR_PREFS,
			)) {
				expect(prefs[pref]).toEqual(value);
			}
			expect(prefs["media.eme.enabled"]).toBe(true);
			expect(prefs["middlemouse.paste"]).toBe(false);
		});
		it("measures stock Windows' window frame", async () => {
			const { config } = await onHost("lin", WIN_UA);
			expect([
				config["window.frameLeft"],
				config["window.frameRight"],
				config["window.frameBottom"],
			]).toEqual([8, 8, 8]);
			// Normal, or maximized with the top border above the toolbars.
			expect([85, 93]).toContain(config["window.frameTop"]);
		});
		it("measures stock macOS' window frame on another host", async () => {
			const { config } = await onHost("lin", MAC_UA);
			expect(config["window.frameLeft"]).toBe(0);
			expect(config["window.frameBottom"]).toBe(0);
			expect([84, 85]).toContain(config["window.frameTop"]);
		});
		it("keeps a caller's frame, and maximizes a caller's maximized geometry", async () => {
			const kept = await onHost("lin", WIN_UA, {
				config: { "navigator.userAgent": WIN_UA, "window.frameTop": 120 },
			});
			expect(kept.config["window.frameTop"]).toBe(120);
			expect(kept.config["window.frameLeft"]).toBe(8);
			const { config } = await onHost("lin", WIN_UA, {
				config: {
					"navigator.userAgent": WIN_UA,
					"screen.width": 1920,
					"screen.height": 1080,
					"screen.availWidth": 1920,
					"screen.availHeight": 1032,
					"window.outerWidth": 1936,
					"window.outerHeight": 1048,
					"window.screenX": -8,
					"window.screenY": -8,
					"window.devicePixelRatio": 1,
				},
			});
			expect([config["window.outerWidth"], config["window.screenX"]]).toEqual([
				1936, -8,
			]);
			expect(config["window.frameTop"]).toBe(93);
			expect(config["window.maximized"]).toBe(true);
		});
		it("doubles a wheel's lines as stock does on each OS", async () => {
			for (const [u, enabled] of [
				[WIN_UA, true],
				[LINUX_UA, true],
				[MAC_UA, false],
			] as const) {
				const { prefs } = await onHost("lin", u);
				expect(prefs["mousewheel.system_scroll_override.enabled"]).toBe(
					enabled,
				);
			}
		});
		it("draws Windows' scrollbars at Windows' size", async () => {
			const classic = await onHost("lin", WIN_UA, {
				firefox_user_prefs: { "ui.useOverlayScrollbars": 0 },
			});
			expect(classic.prefs[STYLE]).toBe(4);
			const overlay = await onHost("lin", WIN_UA, {
				firefox_user_prefs: { "ui.useOverlayScrollbars": 1 },
			});
			expect(overlay.prefs[STYLE]).toBe(5);
		});
		it("leaves other identities and a Windows host alone", async () => {
			for (const [host, u] of [
				["lin", LINUX_UA],
				["lin", MAC_UA],
				["win", WIN_UA],
			] as const) {
				const { config, prefs } = await onHost(host, u);
				expect("javascript.options.use_ucrt_math" in prefs).toBe(false);
				expect("input:windowsKeyboard" in config).toBe(false);
				expect("middlemouse.paste" in prefs).toBe(false);
				expect(STYLE in prefs).toBe(false);
			}
			for (const [host, u] of [
				["lin", LINUX_UA],
				["win", WIN_UA],
				["mac", MAC_UA],
			] as const) {
				const { config } = await onHost(host, u);
				expect(
					Object.keys(config).some((key) => key.startsWith("window.frame")),
				).toBe(false);
			}
		});
		it("caller values win", async () => {
			const { config, prefs } = await onHost("lin", WIN_UA, {
				config: {
					"navigator.userAgent": WIN_UA,
					"input:windowsKeyboard": false,
				},
				firefox_user_prefs: {
					"javascript.options.use_ucrt_math": false,
					"middlemouse.paste": true,
					[STYLE]: 2,
				},
			});
			expect(config["input:windowsKeyboard"]).toBe(false);
			expect(prefs["javascript.options.use_ucrt_math"]).toBe(false);
			expect(prefs["middlemouse.paste"]).toBe(true);
			expect(prefs[STYLE]).toBe(2);
		});
	});

	describe("storage quota follows the host disk", () => {
		const PREF = "dom.quotaManager.temporaryStorage.fixedLimit";
		/** The real probe (isolateLaunch stubs it), over a stubbed disk. */
		const withDisk = (total: number | Error) => {
			deps.stockProfileDiskCapacityKb = realQuotaProbe;
			deps.diskTotal = () => {
				if (total instanceof Error) throw total;
				return total;
			};
		};
		const quotaPrefs = (extra: Record<string, any> = {}) =>
			prefsFor({ ...ua(LINUX_UA), ...extra });

		it("is half the host disk, in KB", async () => {
			const capacity = 512 * 1024 ** 3;
			withDisk(capacity);
			expect((await quotaPrefs())[PREF]).toBe(Math.floor(capacity / 2 / 1024));
		});

		it("a small disk reports less than the 10 GiB cap", async () => {
			const capacity = 40 * 1000 ** 3;
			withDisk(capacity);
			const limitKb = (await quotaPrefs())[PREF];
			const groupLimit = Math.min(
				Math.floor((limitKb * 1024) / 5),
				10 * 1024 ** 3,
			);
			expect(groupLimit).toBe(Math.floor(capacity / 2 / 5));
			expect(groupLimit).toBeLessThan(10 * 1024 ** 3);
		});

		it("a multi-terabyte disk stays in int32", async () => {
			withDisk(16 * 1024 ** 4);
			const limitKb = (await quotaPrefs())[PREF];
			expect(limitKb).toBeLessThanOrEqual(2 ** 31 - 1);
			expect(Math.floor((limitKb * 1024) / 5)).toBeGreaterThanOrEqual(
				10 * 1024 ** 3,
			);
		});

		it("an unreadable disk leaves Gecko to measure", async () => {
			withDisk(new Error("no such device"));
			expect(PREF in (await quotaPrefs())).toBe(false);
		});

		it("the caller's pref wins", async () => {
			withDisk(512 * 1024 ** 3);
			expect(
				(await quotaPrefs({ firefox_user_prefs: { [PREF]: 1234 } }))[PREF],
			).toBe(1234);
		});
	});
});

describe("test_launch_environment: stock media defaults", () => {
	it("defaults are the JS API's no-override (null)", () => {
		expect(utils.STOCK_MEDIA_DEFAULTS).toEqual({
			colorScheme: null,
			reducedMotion: null,
			forcedColors: null,
			contrast: null,
		});
	});

	class FakeBrowser {
		calls: Array<[string, Record<string, any>]> = [];
		newPage(opts: Record<string, any> = {}) {
			this.calls.push(["newPage", opts]);
		}
		newContext(opts: Record<string, any> = {}) {
			this.calls.push(["newContext", opts]);
		}
	}

	it("newPage and newContext get them", () => {
		const browser = utils.attachStockMediaDefaults(new FakeBrowser());
		browser.newPage();
		browser.newContext();
		for (const [, opts] of browser.calls) {
			expect(opts).toEqual({
				colorScheme: null,
				reducedMotion: null,
				forcedColors: null,
				contrast: null,
			});
		}
	});

	it("the caller's value wins", () => {
		const browser = utils.attachStockMediaDefaults(new FakeBrowser());
		browser.newContext({ colorScheme: "dark", forcedColors: "active" });
		const opts = browser.calls[0][1];
		expect(opts.colorScheme).toBe("dark");
		expect(opts.forcedColors).toBe("active");
		expect(opts.reducedMotion).toBeNull();
	});

	it("isMobile warns that Camoucat is desktop-only", async () => {
		const browser = utils.attachDesktopOnlyWarning(new FakeBrowser());
		for (const create of ["newPage", "newContext"] as const) {
			const { warnings: caught } = await warnings.recordWarnings(async () =>
				browser[create]({ isMobile: true }),
			);
			expect(
				caught.some(
					(w) =>
						w.category === "LeakWarning" &&
						w.message.includes("built for desktops"),
				),
			).toBe(true);
		}
		const { warnings: none } = await warnings.recordWarnings(async () =>
			browser.newContext({ isMobile: false }),
		);
		expect(none).toEqual([]);
	});

	it("a context proxy on a browser launched without one warns", async () => {
		const browser = utils.attachSharedTrafficWarning(new FakeBrowser());
		for (const create of ["newPage", "newContext"] as const) {
			const { warnings: caught } = await warnings.recordWarnings(async () =>
				browser[create]({ proxy: { server: "http://127.0.0.1:8080" } }),
			);
			expect(
				caught.some(
					(w) =>
						w.category === "LeakWarning" &&
						w.message.includes("launch-level `proxy`"),
				),
			).toBe(true);
		}
		const { warnings: none } = await warnings.recordWarnings(async () =>
			browser.newContext(),
		);
		expect(none).toEqual([]);
	});
});

describe("test_launch_environment: screenshot caret", () => {
	class Connection {
		_objects = new Map();
		sent: Array<[string, Record<string, any>]> = [];
		sendMessageToServer(_object: any, method: string, params: any) {
			this.sent.push([method, params]);
			return Promise.resolve();
		}
	}
	const owner = (parent: any, connection: Connection) => ({
		_parent: parent,
		_connection: connection,
	});

	it("pages under a Camoucat launch keep the caret", async () => {
		const connection = new Connection();
		const browser = attachDriverDefaults(owner(undefined, connection));
		// handle, frame, page, context
		const handle = owner(
			owner(owner(owner(browser, connection), connection), connection),
			connection,
		);
		await connection.sendMessageToServer(handle, "screenshot", {});
		await connection.sendMessageToServer(handle, "screenshot", {
			caret: "hide",
		});
		await connection.sendMessageToServer(handle, "click", {});
		expect(connection.sent).toEqual([
			["screenshot", { caret: "initial" }],
			["screenshot", { caret: "hide" }],
			["click", {}],
		]);
	});

	it("other browsers on the same connection are left alone", async () => {
		const connection = new Connection();
		attachDriverDefaults(owner(undefined, connection));
		attachDriverDefaults(owner(undefined, connection));
		await connection.sendMessageToServer(
			owner(owner(undefined, connection), connection),
			"screenshot",
			{},
		);
		expect(connection.sent).toEqual([["screenshot", {}]]);
	});
});

describe("test_viewport_default", () => {
	const opts = (blob: string) => {
		const chunks: string[] = [];
		for (let i = 0; i < blob.length; i += 10)
			chunks.push(blob.slice(i, i + 10));
		if (!chunks.length) chunks.push("");
		return {
			env: Object.fromEntries(
				chunks.map((c, i) => [`CAMOU_CONFIG_${i + 1}`, c]),
			),
		};
	};

	it.each([
		['{"window.outerWidth": 360}', true],
		['{"window.innerHeight": 740}', true],
		['{"screen.width": 360}', false],
		['{"navigator.userAgent": "x"}', false],
		["{}", false],
	])("detects window dimension spoofing in %s", (blob, expected) => {
		expect(utils.spoofsWindowDimensions(opts(blob))).toBe(expected);
	});

	it("reassembles chunks in index order", () => {
		const blob = `{"padding": "${"x".repeat(200)}", "window.outerWidth": 360}`;
		expect(utils.spoofsWindowDimensions(opts(blob))).toBe(true);
	});

	it("no env is not spoofed", () => {
		expect(utils.spoofsWindowDimensions({})).toBe(false);
	});

	class FakeBrowser {
		calls: Record<string, any>[] = [];
		newPage(o: Record<string, any> = {}) {
			this.calls.push(o);
			return "page";
		}
		newContext(o: Record<string, any> = {}) {
			this.calls.push(o);
			return "context";
		}
	}

	it("defaults to no viewport (viewport: null)", () => {
		const b = utils.attachNoViewportDefault(new FakeBrowser());
		b.newPage();
		b.newContext();
		expect(b.calls).toEqual([{ viewport: null }, { viewport: null }]);
	});

	it.each([
		[
			{ viewport: { width: 800, height: 600 } },
			{ viewport: { width: 800, height: 600 } },
		],
		[{ noViewport: false }, {}],
		[{ viewport: null }, { viewport: null }],
	])("the caller's explicit choice wins: %j", (override, expected) => {
		const b = utils.attachNoViewportDefault(new FakeBrowser());
		b.newPage(override);
		expect(b.calls).toEqual([expected]);
	});

	it("forwards other options", () => {
		const b = utils.attachNoViewportDefault(new FakeBrowser());
		b.newPage({ locale: "en-US" });
		expect(b.calls).toEqual([{ locale: "en-US", viewport: null }]);
	});
});

describe("test_humanize", () => {
	let captured: Record<string, any> = {};
	beforeEach(() => {
		isolateLaunch();
		deps.getEnvVars = (config) => {
			captured = { ...config };
			return {};
		};
	});

	const noop = () => undefined;
	const launchHumanize = (humanize: unknown, extra: Record<string, any> = {}) =>
		launch({
			humanize: humanize as any,
			block_webgl: true,
			i_know_what_im_doing: true,
			...extra,
		}).then(() => captured);

	it("humanize: 0 is off, as in Python", async () => {
		const config = await launchHumanize(0);
		expect("humanize" in config).toBe(false);
	});

	it("humanize: true sets no duration", async () => {
		const config = await launchHumanize(true);
		expect(config.humanize).toBe(true);
		expect("humanize:maxTime" in config).toBe(false);
		expect("humanize:driver" in config).toBe(false);
	});

	it.each([
		1, 5, 1.25,
	])("a duration (%s) is encoded as a double", async (duration) => {
		const config = await launchHumanize(duration);
		expect(config.humanize).toBe(true);
		expect(config["humanize:maxTime"]).toBeInstanceOf(PyFloat);
		expect(Number(config["humanize:maxTime"])).toBe(duration);
		// ...and serialized with a floating-point representation.
		expect(utils.configJson({ t: config["humanize:maxTime"] })).toBe(
			`{"t":${Number.isInteger(duration) ? `${duration}.0` : duration}}`,
		);
	});

	it.each([
		null,
		false,
		0,
		{ mouse: raw(), keyboard: raw(), scroll: raw() },
	])("nothing humanized sends no humanize key (%#)", async (humanize) => {
		const config = await launchHumanize(humanize);
		expect(Object.keys(config).filter((k) => k.startsWith("humanize"))).toEqual(
			[],
		);
	});

	it.each([
		{},
		{ mouse: raw() },
		{
			mouse: myuri({ move: noop }),
			keyboard: myuri({ type: noop }),
			scroll: myuri({ wheel: noop }),
			seed: 9,
			settings: { typing: { wpm: 70 } },
		},
		{ keyboard: raw(), seed: 2 ** 32 - 1 },
	])("a driver engine tells the browser only that (%#)", async (humanize) => {
		const config = await launchHumanize(humanize);
		expect(
			Object.fromEntries(
				Object.entries(config).filter(([k]) => k.startsWith("humanize")),
			),
		).toEqual({ "humanize:driver": true });
	});

	it("no humanize is raw, and the browser's engine leaves the driver raw", () => {
		for (const off of [null, false, 0, true, 1.5])
			expect(normalize(off)).toEqual({
				engines: { mouse: raw(), keyboard: raw(), scroll: raw() },
				settings: {},
			});
		const { engines, seed, settings } = normalize({
			scroll: myuri({ intoView: noop }),
			keyboard: { engine: "myuri", options: {} },
			seed: 5,
			settings: { typing: { wpm: 70 } },
		});
		expect(engines.mouse).toEqual(myuri());
		expect(engines.keyboard).toEqual(myuri());
		expect(engines.scroll).toEqual(myuri({ intoView: noop }));
		expect(seed).toBe(5);
		expect(settings).toEqual({ typing: { wpm: 70 } });
	});

	it("takes cursory() as myuri()", () => {
		expect(cursory()).toEqual(myuri());
		expect(cursory({ move: noop })).toEqual(myuri({ move: noop }));
		expect(
			normalize({
				mouse: { engine: "cursory", options: { move: noop } },
				scroll: cursory(),
			}).engines,
		).toEqual({
			mouse: myuri({ move: noop }),
			keyboard: myuri(),
			scroll: myuri(),
		});
	});

	it.each([
		{ mouse: "cursory" },
		{ mouse: { engine: "auto", options: {} } },
		{ mouse: { engine: "custom", options: {} } },
	])("a channel takes only an engine (%#)", async (humanize) => {
		expect(() => normalize(humanize)).toThrow("is not an engine");
		await expect(launchHumanize(humanize)).rejects.toThrow("is not an engine");
	});

	it("a negative duration is refused", async () => {
		await expect(launchHumanize(-1.5)).rejects.toThrow(
			"positive number of seconds",
		);
	});

	it.each([
		[{ touch: raw() }, "no channel"],
		[{ seed: -1 }, "seed"],
		[{ seed: 2 ** 32 }, "seed"],
		[{ seed: 1.5 }, "seed"],
		[{ seed: true }, "seed"],
		[{ seed: "1" }, "seed"],
		[{ mouse: 3 }, "is not an engine"],
		[
			{ mouse: { engine: "myuri", options: { speed: 1 } } },
			"myuri() has no part 'speed'",
		],
		[
			{ mouse: { engine: "cursory", options: { maxTime: 1 } } },
			"myuri() has no part 'maxTime'",
		],
		[
			{ mouse: myuri({ type: noop }) },
			'humanize["mouse"]: myuri({ type }) is not a mouse part',
		],
		[
			{ mouse: { engine: "myuri", options: { wpm: 70 } } },
			'humanize["mouse"]: myuri({ wpm }) is not a mouse part',
		],
		[{ settings: 70 }, "humanize.settings must be an object"],
		[
			{ settings: { typing: { speed: 70 } } },
			"humanize.settings: myuri: unknown setting 'typing.speed'",
		],
		[
			{ keyboard: { engine: "myuri", options: { type: "fast" } } },
			"takes the function that replaces the part",
		],
		[{ mouse: { engine: "raw", options: { speed: 1 } } }, "takes no options"],
	])("refuses a malformed setting (%#)", (humanize, message) => {
		expect(() => normalize(humanize)).toThrow(message);
	});

	it("cursory is the default engine", async () => {
		const config = await launchHumanize(true);
		expect("humanize:engine" in config).toBe(false);
	});

	it.each([
		"cursory",
		"mousecrack",
	])("the %s engine reaches the browser", async (engine) => {
		const config = await launchHumanize(true, { humanize_engine: engine });
		expect(config["humanize:engine"]).toBe(engine);
	});

	it("an unknown engine is refused", async () => {
		await expect(
			launchHumanize(true, { humanize_engine: "bezier" }),
		).rejects.toThrow(/humanize_engine/);
	});

	it.each([
		undefined,
		{ mouse: myuri() },
	])("an engine without the browser's humanize is refused (%#)", async (humanize) => {
		// Otherwise the choice would be silently ignored: the browser's engine is off.
		await expect(
			launchHumanize(humanize, { humanize_engine: "mousecrack" }),
		).rejects.toThrow(/humanize/);
	});
});

describe("test_executable_path_bundle", () => {
	it("reads the fontconfig from the supplied bundle", () => {
		deps.getPath = (() => {
			throw new Error(
				"resolved against the managed install despite executable_path",
			);
		}) as any;
		deps.osName = () => "lin";
		const env = utils.getEnvVars({}, "lin", BUNDLE_EXE);
		const generated = String(env.FONTCONFIG_FILE);
		expect(fs.existsSync(generated)).toBe(true);
		// The bundled conf's cwd-relative <dir> is rewritten to this bundle's
		// group directories, and the fonts/ parent is never named.
		const conf = fs.readFileSync(generated, "utf-8");
		expect(conf).toContain(`<dir>${path.join(BUNDLE, "fonts", "L")}</dir>`);
		expect(conf).not.toContain(`<dir>${path.join(BUNDLE, "fonts")}</dir>`);
	});

	it("uses the managed install when no path is given", () => {
		const calls: string[] = [];
		deps.osName = () => "lin";
		deps.getPath = ((file: string) => {
			calls.push(file);
			return "/nonexistent";
		}) as any;
		expect(() => utils.getEnvVars({}, "lin")).toThrow();
		expect(calls.length).toBeGreaterThan(0);
	});
});

describe("the browser option", () => {
	beforeEach(() => vi.stubEnv("CAMOUCAT_EXECUTABLE_PATH", ""));
	afterEach(() => vi.unstubAllEnvs());

	// Where a build keeps its executable and application.ini on each OS.
	const LAYOUTS: Record<string, [string, string]> = {
		lin: ["camoucat-bin", "application.ini"],
		mac: [
			"Camoucat.app/Contents/MacOS/camoucat",
			"Camoucat.app/Contents/Resources/application.ini",
		],
	};

	it.each(
		Object.keys(LAYOUTS),
	)("launches the selected build and never the paired one (#843, %s)", async (layout) => {
		isolateLaunch();
		const dir = path.join(SCRATCH, `selected-${layout}`);
		const [exe, ini] = LAYOUTS[layout].map((part) => path.join(dir, part));
		for (const file of [exe, ini]) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
		}
		fs.writeFileSync(exe, "");
		fs.writeFileSync(ini, "[App]\nVersion=152.0.4\n");
		const paired = () => {
			throw new Error("resolved the paired build despite `browser`");
		};
		deps.ensureCamoucatInstalled = paired as any;
		deps.launchPath = paired as any;
		deps.installedVerStr = paired;
		deps.selectedLaunchPath = (spec: string) => {
			expect(spec).toBe("152.0.4-beta.31");
			return exe;
		};
		const read: (string | null | undefined)[] = [];
		deps.validateConfig = (_config, p) => {
			read.push(p);
		};
		deps.getEnvVars = (_config, _os, p) => {
			read.push(p);
			return {};
		};
		let ffVersion: string | undefined;
		deps.fromFpgen = ((_fp: unknown, version: string) => {
			ffVersion = version;
			return {};
		}) as any;
		const options = await launch({
			browser: "152.0.4-beta.31",
			os: "linux",
			block_webgl: true,
			canvas_noise: false,
			headless: true,
			i_know_what_im_doing: true,
		});
		expect(options.executablePath).toBe(exe);
		expect(read).toEqual([exe, exe]);
		expect(ffVersion).toBe("152");
	});

	it("refuses an executable_path too", async () => {
		isolateLaunch();
		await expect(
			launch({ browser: "beta.31", executable_path: BUNDLE_EXE, os: "linux" }),
		).rejects.toThrow("executable_path");
	});

	it("refuses CAMOUCAT_EXECUTABLE_PATH too", async () => {
		isolateLaunch();
		vi.stubEnv("CAMOUCAT_EXECUTABLE_PATH", BUNDLE_EXE);
		await expect(launch({ browser: "beta.31", os: "linux" })).rejects.toThrow(
			"CAMOUCAT_EXECUTABLE_PATH",
		);
	});

	it("never borrows the installed version for a named executable without application.ini", () => {
		deps.installedVerStr = () => "156.0.1-beta.33";
		expect(() =>
			utils.resolveVerstr(path.join(SCRATCH, "no-ini", "camoucat-bin")),
		).toThrow("application.ini");
	});
});

describe("test_executable_path_version_warning", () => {
	const bundle = (build: string) => {
		const dir = path.join(SCRATCH, `bundle-${build}`);
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(
			path.join(dir, "version.json"),
			JSON.stringify({ version: "152.0.4", build }),
		);
		return path.join(dir, "camoucat-bin");
	};
	beforeEach(() => {
		deps.effectiveVersionMin = () => new Version("beta.30");
	});
	const runtimeWarnings = async (exe: string | null) =>
		(
			await warnings.recordWarnings(() =>
				utils.warnIfExecutablePredatesPlaywright(exe),
			)
		).warnings.filter((w) => w.category === "RuntimeWarning");

	it("warns when the supplied build is too old, naming the symptom", async () => {
		const caught = await runtimeWarnings(bundle("beta.29"));
		expect(caught).toHaveLength(1);
		expect(caught[0].message).toMatch(/beta\.29.*beta\.30/);
		expect(caught[0].message).toContain("Browser.setDefaultViewport");
	});

	it.each([
		"beta.30",
		"beta.31",
	])("is silent when the build (%s) is new enough", async (build) => {
		expect(await runtimeWarnings(bundle(build))).toEqual([]);
	});

	it("is silent for a custom build with no version.json", async () => {
		fs.mkdirSync(path.join(SCRATCH, "dist"), { recursive: true });
		expect(
			await runtimeWarnings(path.join(SCRATCH, "dist", "camoucat-bin")),
		).toEqual([]);
	});

	it("is silent when no executable path was given", async () => {
		expect(await runtimeWarnings(null)).toEqual([]);
	});
});

describe("test_voices (launch half)", () => {
	beforeEach(() => stubHost());
	const cfgOptions = (extra: Record<string, any> = {}) => ({
		headless: true,
		i_know_what_im_doing: true,
		executable_path: BUNDLE_EXE,
		os: "macos",
		fingerprint_preset: fingerprints.getRandomPreset("macos", "152"),
		...extra,
	});
	const cfg = async (extra: Record<string, any> = {}) =>
		configOf(await launch(cfgOptions(extra)));

	it("pins the block flag by default", async () => {
		expect((await cfg())["voices:blockIfNotDefined"]).toBe(true);
	});

	it("lets the caller override the block flag", async () => {
		expect(
			(await cfg({ config: { "voices:blockIfNotDefined": false } }))[
				"voices:blockIfNotDefined"
			],
		).toBe(false);
	});

	it("registers every voice of the manifests as voices:pool", async () => {
		const pool = (await cfg())["voices:pool"];
		expect(pool).toEqual(fingerprints.voicePool());
		expect(pool.length).toBeGreaterThan(0);
		// Only macOS's system voice, as stock macOS marks it.
		expect(
			pool.filter((v: any) => v.isDefault).map((v: any) => v.name),
		).toEqual(["Samantha"]);
	});

	it("registers every Linux release's speech-dispatcher grid as voices:pool:speechd", async () => {
		const grid = (await cfg())["voices:pool:speechd"];
		expect(grid).toEqual(fingerprints.voicePoolSpeechd());
		expect(grid.languages.length).toBeGreaterThan(0);
		expect(grid.variants.length).toBeGreaterThan(0);
	});

	it("lets the caller replace voices:pool", async () => {
		expect(
			(await cfg({ config: { "voices:pool": [] } }))["voices:pool"],
		).toEqual([]);
	});

	it("keeps a caller's speech-dispatcher grid", async () => {
		const grid = {
			languages: [["English (America)", "en-US"]],
			variants: ["Adam"],
		};
		const c = await cfg({
			os: "linux",
			fingerprint_preset: undefined,
			config: { "voices:speechd": grid },
		});
		expect(c["voices:speechd"]).toEqual(grid);
		expect(c.voices).toBeUndefined();
	});

	it("fails closed when voice generation fails", async () => {
		deps.drawVoiceConfig = () => {
			throw new OSError("voice-manifests.json unreadable");
		};
		const { config, warned } = await launchWarning(
			cfgOptions(),
			"FallbackWarning",
			REPORT,
		);
		expect(warned).toBe(true);
		// An empty list plus the block flag means "no voices" -- never "all of
		// the host's".
		expect(config.voices).toEqual([]);
		expect(config["voices:blockIfNotDefined"]).toBe(true);
	});

	it.each([
		[["Alex:en-US:local"]],
		[[{ name: "Alex", lang: "en-US" }]],
		["Alex"],
	])("validateVoices rejects %j", (value) => {
		expect(() => utils.validateVoices(value)).toThrow(InvalidPropertyType);
	});

	it.each([
		[[]],
		[
			[
				{
					lang: "en-US",
					name: "Alex",
					voiceUri: "urn:moz-tts:osx:alex",
					isDefault: true,
					isLocalService: true,
				},
			],
		],
	])("validateVoices accepts %j", (value) => {
		expect(() => utils.validateVoices(value)).not.toThrow();
	});
});

describe.skipIf(!MODEL.ok)(
	"test_launch_geometry / test_identity_salt (fpgen draws)",
	() => {
		beforeEach(() => stubHost());

		const launchConfig = async (extra: Record<string, any>) =>
			configOf(
				await launch({
					os: "windows",
					i_know_what_im_doing: true,
					executable_path: BUNDLE_EXE,
					...extra,
				}),
			);
		const withDisplay = (
			screen: { maxWidth: number; maxHeight: number } | null,
		) => {
			deps.hasDisplay = () => true;
			deps.getScreenCons = () =>
				screen ? new fingerprints.Screen(screen) : null;
		};

		it("a virtual display is not a screen: the fingerprint is not shrunk to the 1x1 Xvfb", async () => {
			withDisplay({ maxWidth: 1, maxHeight: 1 });
			const config = await launchConfig({
				headless: false,
				virtual_display: ":99",
			});
			expect(config["screen.width"]).toBeGreaterThan(1);
			expect(config["screen.height"]).toBeGreaterThan(1);
			expect(config["window.outerWidth"]).toBeGreaterThan(1);
			for (const [key, value] of Object.entries(config)) {
				if (key.startsWith("screen.") || key.startsWith("window.outer")) {
					expect(value as number, key).toBeGreaterThanOrEqual(0);
				}
			}
		});

		const zoomedWindows = (dpr: number) => {
			// fpgen's 1920x1080 monitor recorded at a 110% browser zoom: every CSS
			// size shrunk by the zoom folded into the ratio.
			const fp = fingerprints.generateFingerprint({ os: "windows" }) as Record<
				string,
				any
			>;
			Object.assign(fp.screen, {
				width: 1760,
				height: 990,
				availWidth: 1760,
				availHeight: 946,
				availLeft: 0,
				availTop: 0,
			});
			Object.assign(fp.window, {
				devicePixelRatio: dpr,
				outerWidth: 1760,
				outerHeight: 953,
				screenX: -7,
				screenY: -7,
			});
			return fp;
		};

		it("a zoomed fpgen ratio claims the display it was recorded on", async () => {
			// A ratio no display offers is a zoom: repaired to the display's scale
			// with the geometry rescaled (test_launch_geometry.py).
			withDisplay({ maxWidth: 1920, maxHeight: 1080 });
			const config = await launchConfig({
				headless: true,
				fingerprint: zoomedWindows(1.0909090909090908),
			});
			expect(config["window.devicePixelRatio"]).toBe(1);
			expect([config["screen.width"], config["screen.height"]]).toEqual([
				1920, 1080,
			]);
			expect(config["screen.availHeight"]).toBe(1032);
		});

		it("a zoomed fpgen ratio follows the caller's render scale", async () => {
			// A caller's layout.css.devPixelsPerPx is the scale the page renders
			// at: the repair targets it, not the nearest step (1.75 for 1.818),
			// or the page reports one ratio and matches another in matchMedia.
			withDisplay({ maxWidth: 3840, maxHeight: 2160 });
			const drawn = 1.8181818181818181;
			const config = await launchConfig({
				headless: true,
				fingerprint: zoomedWindows(drawn),
				firefox_user_prefs: { "layout.css.devPixelsPerPx": "1" },
			});
			expect(config["window.devicePixelRatio"]).toBe(1);
			expect(config["screen.width"]).toBe(Math.round(1760 * drawn));
		});

		it.each([
			["windows", 48],
			["macos", 76],
			["linux", 0],
		])("a caller-set screen claims the avail the browser reports (%s)", async (target, taskbar) => {
			const window = {
				"window.outerWidth": 1900,
				"window.outerHeight": 1070,
				"window.innerWidth": 1900,
				"window.innerHeight": 980,
			};
			const config = await launchConfig({
				headless: true,
				os: target,
				config: {
					"screen.width": 1920,
					"screen.height": 1080,
					"screen.availWidth": 1900,
					"screen.availHeight": 1000,
					...window,
				},
			});
			expect(config["screen.availWidth"]).toBe(1920);
			expect(config["screen.availHeight"]).toBe(1080 - taskbar);
			expect(config).toMatchObject(window);
		});

		it("the window option is kept on a caller's screen", async () => {
			// It reaches the config through the drawn fingerprint, not as a caller's key.
			const config = await launchConfig({
				headless: true,
				os: "windows",
				window: [1900, 1070],
				config: { "screen.width": 1920, "screen.height": 1080 },
			});
			expect(config["screen.availHeight"]).toBe(1080 - 48);
			expect(config["window.outerWidth"]).toBe(1900);
			expect(config["window.outerHeight"]).toBe(1070);
		});

		it("a drawn window fits the caller's screen", async () => {
			const config = await launchConfig({
				headless: true,
				os: "windows",
				config: { "screen.width": 1280, "screen.height": 720 },
			});
			expect(config["screen.availHeight"]).toBe(720 - 48);
			expect(config["window.outerWidth"]).toBeLessThanOrEqual(1280);
			expect(config["window.outerHeight"]).toBeLessThanOrEqual(720 - 48);
		});

		it("a real display scale is the identity's", async () => {
			// 1.25 is a scale Windows offers: the page reports it and renders at
			// it, whatever this host's scale is (test_launch_geometry.py).
			withDisplay({ maxWidth: 2560, maxHeight: 1440 });
			const config = await launchConfig({
				headless: true,
				fingerprint: zoomedWindows(1.25),
			});
			expect(config["window.devicePixelRatio"]).toBe(1.25);
			expect(config["screen.width"]).toBe(1760);
		});

		// A MacBook's 1512x982, which fpgen records at devicePixelRatio 2 only.
		const macbook = () => {
			const fp = fingerprints.generateFingerprint({ os: "macos" }) as Record<
				string,
				any
			>;
			Object.assign(fp.screen, {
				width: 1512,
				height: 982,
				availWidth: 1512,
				availHeight: 906,
				availLeft: 0,
				availTop: 25,
			});
			Object.assign(fp.window, {
				devicePixelRatio: 2,
				outerWidth: 1512,
				outerHeight: 906,
				screenX: 0,
				screenY: 25,
			});
			return fp;
		};

		it("a MacBook screen reports its Retina scale", async () => {
			// Unmapped, the page read the host's 1 (test_launch_geometry.py).
			withDisplay(null);
			const config = await launchConfig({
				headless: true,
				os: "macos",
				fingerprint: macbook(),
			});
			expect(config["window.devicePixelRatio"]).toBe(2);
			expect([config["screen.width"], config["screen.height"]]).toEqual([
				1512, 982,
			]);
		});

		it("a caller's render scale outranks a real drawn scale", async () => {
			withDisplay(null);
			const config = await launchConfig({
				headless: true,
				os: "macos",
				fingerprint: macbook(),
				firefox_user_prefs: { "layout.css.devPixelsPerPx": "1" },
			});
			expect(config["window.devicePixelRatio"] ?? 1).toBe(1);
		});

		it.each([
			"macos",
			"windows",
			"linux",
		])("a headful %s identity fits the monitor at its own scale", async (osName) => {
			// 1512x982 at 2 needs 3024x1964: on a 1920x1080 monitor the clamp
			// would halve the monitor to 960x540, a screen no Mac has.
			withDisplay({ maxWidth: 1920, maxHeight: 1080 });
			deps.osName = () => "lin";
			for (let attempt = 0; attempt < 12; attempt++) {
				const config = await launchConfig({ headless: false, os: osName });
				const ratio = config["window.devicePixelRatio"] ?? 1;
				const width = config["screen.width"];
				expect(width * ratio).toBeLessThanOrEqual(1921);
				expect(config["screen.height"] * ratio).toBeLessThanOrEqual(1081);
				expect(width).toBeGreaterThanOrEqual(1088);
			}
		});

		// camoucat-pro-free's css-device-size-fractional guard: a caller's 1382x864
		// screen at 2.5 with a 1280x816 window, and no position.
		const callerScreenNoPosition = {
			"window.devicePixelRatio": 2.5,
			"screen.width": 1382,
			"screen.height": 864,
			"screen.availWidth": 1382,
			"screen.availHeight": 816,
			"window.outerWidth": 1280,
			"window.outerHeight": 816,
		};

		it.each([
			[2552, 1432],
			[1529, -7],
			[979, 20],
			[-1928, 349],
		])("a position drawn for fpgen's screen (%i,%i) is moved onto the caller's", async (x, y) => {
			// fpgen draws the window's position on its own screen, and a caller's
			// screen kept it. A window off its screen made the browser's first
			// context claim a larger one that holds it (fitContextScreen), 3840
			// wide in the guard (test_launch_geometry.py).
			withDisplay({ maxWidth: 3840, maxHeight: 2400 });
			const realGenerate = deps.generateFingerprint;
			deps.generateFingerprint = async (options) => {
				const fp = (await realGenerate(options)) as Record<string, any>;
				Object.assign(fp.window, { screenX: x, screenY: y });
				Object.assign(fp.screen, { availLeft: 0, availTop: 0 });
				return fp;
			};
			const options = await launch({
				os: "windows",
				i_know_what_im_doing: true,
				executable_path: BUNDLE_EXE,
				headless: false,
				config: { ...callerScreenNoPosition },
			});
			const config = configOf(options);
			expect(config["window.screenX"]).toBeGreaterThanOrEqual(0);
			expect(config["window.screenX"]).toBeLessThanOrEqual(1382 - 1280);
			expect(config["window.screenY"]).toBe(0);
			const geometry = utils.launchGeometry(options);
			expect(
				utils.fitContextScreen(geometry as any, { viewport: null }),
			).toBeNull();
		});

		// camoucat-pro-free's window-sizing-claimed-os guard: a fingerprint whose
		// window is stock's maximized one (the available area plus its borders,
		// at -8,-8) with config {"window.devicePixelRatio": 1}. Any window.* key
		// counts as the caller's geometry, and the clamp for a caller's screen
		// moved -8,-8 to 0,0: no longer maximized, off its screen, and the first
		// context drew a larger one (test_launch_geometry.py).
		it("a maximized window keeps its hanging position", async () => {
			withDisplay(null);
			const realGenerate = deps.generateFingerprint;
			deps.generateFingerprint = async (options) => {
				const fp = (await realGenerate(options)) as Record<string, any>;
				Object.assign(fp.screen, {
					width: 1366,
					height: 768,
					availWidth: 1366,
					availHeight: 720,
					availLeft: 0,
					availTop: 0,
				});
				Object.assign(fp.window, {
					outerWidth: 1382,
					outerHeight: 736,
					screenX: -8,
					screenY: -8,
				});
				return fp;
			};
			const options = await launch({
				os: "windows",
				i_know_what_im_doing: true,
				executable_path: BUNDLE_EXE,
				headless: true,
				config: { "window.devicePixelRatio": 1 },
			});
			const config = configOf(options);
			expect([config["window.screenX"], config["window.screenY"]]).toEqual([
				-8, -8,
			]);
			expect(config["window.maximized"]).toBe(true);
			expect(
				utils.fitContextScreen(utils.launchGeometry(options) as any, {
					viewport: null,
				}),
			).toBeNull();
		});

		it("a caller's position is kept", async () => {
			const config = await launchConfig({
				headless: true,
				config: {
					...callerScreenNoPosition,
					"window.screenX": 60,
					"window.screenY": 0,
				},
			});
			expect([config["window.screenX"], config["window.screenY"]]).toEqual([
				60, 0,
			]);
		});

		it("headful generated geometry never exceeds the display (15 draws)", async () => {
			withDisplay({ maxWidth: 1280, maxHeight: 720 });
			for (let attempt = 0; attempt < 15; attempt++) {
				const config = await launchConfig({ headless: false });
				// With the claimed OS's window frame, the real window holds the
				// content area, the outer size less that frame: a maximized
				// Windows window reports borders that hang off the screen, as
				// stock's do (test_launch_geometry.py).
				const frame = (side: string) =>
					Number(config[`window.frame${side}`] ?? 0);
				const contentWidth =
					config["window.outerWidth"] - frame("Left") - frame("Right");
				const contentHeight =
					config["window.outerHeight"] - frame("Top") - frame("Bottom");
				expect(config["screen.width"]).toBeLessThanOrEqual(1280);
				expect(config["screen.height"]).toBeLessThanOrEqual(720);
				expect(contentWidth).toBeLessThanOrEqual(1280);
				expect(contentHeight).toBeLessThanOrEqual(720);
				expect(config["screen.availWidth"]).toBeLessThanOrEqual(
					config["screen.width"],
				);
				expect(config["screen.availHeight"]).toBeLessThan(
					config["screen.height"],
				);
				expect(contentWidth).toBeLessThanOrEqual(config["screen.availWidth"]);
				expect(contentHeight).toBeLessThanOrEqual(config["screen.availHeight"]);
				if (
					Number(config["window.screenX"] ?? 0) >= 0 &&
					Number(config["window.screenY"] ?? 0) >= 0
				) {
					expect(config["window.outerWidth"]).toBeLessThanOrEqual(
						config["screen.availWidth"],
					);
					expect(config["window.outerHeight"]).toBeLessThanOrEqual(
						config["screen.availHeight"],
					);
				}
			}
		});

		it("an unprobeable display is not clamped", async () => {
			withDisplay(null);
			let clamped = false;
			deps.clampScreenToDisplay = () => {
				clamped = true;
			};
			await launchConfig({ headless: false });
			expect(clamped).toBe(false);
		});

		it("never spoofs the inner window dimensions", async () => {
			for (const osName of ["linux", "windows", "macos"]) {
				for (let i = 0; i < 5; i++) {
					const config = await launchConfig({ os: osName });
					expect("window.innerWidth" in config, osName).toBe(false);
					expect("window.innerHeight" in config, osName).toBe(false);
				}
			}
		});

		it("a fixed fingerprint reproduces every draw", async () => {
			const fp = fingerprints.generateFingerprint({ os: "linux" });
			const drawn = (c: Record<string, any>) =>
				JSON.stringify(["fonts", "voices", "webGl:renderer"].map((k) => c[k]));
			const first = await launchConfig({ os: "linux", fingerprint: fp });
			const second = await launchConfig({ os: "linux", fingerprint: fp });
			expect(drawn(first)).toBe(drawn(second));
		});

		it("a caller user agent alone still fixes the drawn platform", async () => {
			// A Linux draw can carry another OS's platform beside its Linux oscpu.
			// The caller set only the user agent, so platform and oscpu follow it.
			const fp = fingerprints.generateFingerprint({ os: "linux" });
			fp.navigator.platform = "Win32";
			const config = await launchConfig({
				os: undefined,
				fingerprint: fp,
				config: { "navigator.userAgent": LINUX_UA },
			});
			expect(config["navigator.platform"]).toBe("Linux x86_64");
			expect(config["navigator.oscpu"]).toBe("Linux x86_64");
		});

		it("the caller's platform is kept when the user agent is set", async () => {
			const config = await launchConfig({
				os: undefined,
				config: {
					"navigator.userAgent": LINUX_UA,
					"navigator.platform": "Linux i686",
				},
			});
			expect(config["navigator.platform"]).toBe("Linux i686");
		});

		it("a fixed preset reproduces its fonts", async () => {
			const preset = fingerprints.getRandomPreset("windows", "150");
			const first = await launchConfig({ fingerprint_preset: preset });
			const second = await launchConfig({ fingerprint_preset: preset });
			expect(first.fonts).toEqual(second.fonts);
		});

		it("generates no audio seed", async () => {
			// Audio renders as stock: one value per CPU architecture
			// (ci/tribal-rules.yml: audio-is-not-noised).
			expect("audio:seed" in (await launchConfig({}))).toBe(false);
			const preset = fingerprints.getRandomPreset("windows", "150");
			for (const p of [undefined, preset]) {
				const context = fingerprints.generateContextFingerprint({
					os: "windows",
					preset: p,
				});
				expect("audio:seed" in context.config).toBe(false);
				expect(context.init_script).not.toContain("setAudioFingerprintSeed");
			}
		});

		it("warns once and drops an audio seed", async () => {
			const removed = (ws: { category: string; message: string }[]) =>
				ws.filter(
					(w) =>
						w.category === "FutureWarning" && w.message.includes("audio:seed"),
				);
			const launched = await warnings.recordWarnings(() =>
				utils.launchOptions({
					env: { HOME },
					os: "linux",
					i_know_what_im_doing: true,
					executable_path: BUNDLE_EXE,
					config: { "audio:seed": 9 },
				}),
			);
			expect(launched.error).toBeUndefined();
			const config = configOf(launched.result as Record<string, any>);
			expect("audio:seed" in config).toBe(false);
			expect(config.fonts.length).toBeGreaterThan(0);
			expect(removed(launched.warnings)).toHaveLength(1);
			expect(removed(launched.warnings)[0].message).toContain(
				"rendered exactly as stock Firefox",
			);

			const overrides = { "audio:seed": 7, timezone: "Pacific/Chatham" };
			const context = await warnings.recordWarnings(() =>
				fingerprints.generateContextFingerprint({
					os: "linux",
					config_overrides: overrides,
				}),
			);
			expect(removed(context.warnings)).toHaveLength(1);
			expect("audio:seed" in (context.result?.config ?? {})).toBe(false);
			expect(context.result?.config.timezone).toBe("Pacific/Chatham");
			expect(overrides).toEqual({
				"audio:seed": 7,
				timezone: "Pacific/Chatham",
			});
		});

		it.each([
			undefined,
			false,
		])("fingerprint_preset=%s never draws a preset", async (off) => {
			// False used to be checked with `!= null`, so it drew a random preset.
			deps.getRandomPreset = () => {
				throw new Error("preset drawn");
			};
			await launchConfig({ os: "linux", fingerprint_preset: off });
		});

		it("generates no glyph-spacing seed", async () => {
			// The noise was itself a fingerprint; the browser no longer has it.
			expect("fonts:spacing_seed" in (await launchConfig({}))).toBe(false);
			const context = fingerprints.generateContextFingerprint({ os: "linux" });
			expect("fonts:spacing_seed" in context.config).toBe(false);
			expect(context.init_script).not.toContain("setFontSpacingSeed");
		});

		it("config_overrides reach the config and the init script", () => {
			const context = fingerprints.generateContextFingerprint({
				os: "linux",
				config_overrides: { timezone: "Pacific/Chatham" },
			});
			expect(context.config.timezone).toBe("Pacific/Chatham");
			expect(context.init_script).toContain("Pacific/Chatham");
		});

		it("a failed font draw warns and uses the OS's font list", async () => {
			deps.generateRandomFontSubset = () => {
				throw new OSError("font-lists.json missing");
			};
			const { config, warned } = await launchWarning(
				{
					os: "windows",
					i_know_what_im_doing: true,
					executable_path: BUNDLE_EXE,
				},
				"FallbackWarning",
				"OSError: font-lists.json missing",
			);
			expect(warned).toBe(true);
			expect(config.fonts.length).toBeGreaterThan(0);
		});

		it("a preset GPU precedes the default sampler", async () => {
			const preset = fingerprints.loadPresets("152")?.presets.linux[0];
			deps.sampleWebglForScreen = async () => {
				throw new Error("sampled over preset");
			};
			const config = await launchConfig({
				os: "linux",
				fingerprint_preset: preset,
			});
			expect([config["webGl:vendor"], config["webGl:renderer"]]).toEqual([
				preset.webgl.unmaskedVendor,
				preset.webgl.unmaskedRenderer,
			]);
		});

		it("an explicit GPU replaces the preset's GPU as a pair", async () => {
			const preset = fingerprints.loadPresets("152")?.presets.linux[0];
			expect([
				preset.webgl.unmaskedVendor,
				preset.webgl.unmaskedRenderer,
			]).not.toEqual(EXPLICIT_LINUX_GPU);
			const explicitFp = webgl.webglForGpu("lin", ...EXPLICIT_LINUX_GPU, 0);
			deps.webglForGpu = async () => structuredClone(explicitFp);

			const config = await launchConfig({
				os: "linux",
				fingerprint_preset: preset,
				webgl_config: EXPLICIT_LINUX_GPU,
			});

			expect([config["webGl:vendor"], config["webGl:renderer"]]).toEqual(
				EXPLICIT_LINUX_GPU,
			);
			expect(config["webGl:parameters"]).toEqual(
				explicitFp["webGl:parameters"],
			);
		});

		it("the default sampler supplies a GPU when nothing names one", async () => {
			const sampledFp = webgl.webglForGpu("lin", ...EXPLICIT_LINUX_GPU, 0);
			deps.sampleWebglForScreen = async () => structuredClone(sampledFp);

			const config = await launchConfig({ os: "linux" });

			expect([config["webGl:vendor"], config["webGl:renderer"]]).toEqual(
				EXPLICIT_LINUX_GPU,
			);
			expect(config["webGl:parameters"]).toEqual(sampledFp["webGl:parameters"]);
		});

		it("a preset GPU survives a host core count no Mac with it reports (test_coherence.py)", async () => {
			// The launch replaces the preset's cores with the host's after the
			// preset's GPU is read. On a host whose count no Intel iGPU Mac
			// reports, the count is the value that yields (16 is the most such a
			// Mac claims), not the GPU -- the old order dropped the GPU and redrew
			// it from the generic pool (daijro/camoucat#1090).
			const base = fingerprints.loadPresets("152")?.presets.macos[0];
			const preset = {
				...base,
				navigator: { ...base.navigator, hardwareConcurrency: 8 },
				screen: {
					...base.screen,
					width: 1440,
					height: 900,
					availWidth: 1440,
					availHeight: 875,
				},
				webgl: {
					...base.webgl,
					unmaskedVendor: "Intel Inc.",
					unmaskedRenderer: "Intel(R) HD Graphics 400, or similar",
				},
			};
			deps.fixHardwareConcurrency = (config, canPin, _host, targetOs) =>
				fingerprints.fixHardwareConcurrency(
					config,
					canPin,
					{ cpuCount: 20 },
					targetOs,
				);
			const config = await launchConfig({
				os: "macos",
				fingerprint_preset: preset,
			});
			expect(config["navigator.hardwareConcurrency"]).toBe(16);
			expect(config["webGl:renderer"]).toBe(preset.webgl.unmaskedRenderer);
		});

		it("a preset GPU fpgen has never seen raises", async () => {
			const preset = {
				...fingerprints.loadPresets("152")?.presets.windows[0],
				webgl: {
					unmaskedVendor: "Google Inc. (Acme)",
					unmaskedRenderer:
						"ANGLE (Acme, Acme GPU 9000 Direct3D11 vs_5_0 ps_5_0)",
				},
			};
			await expect(
				launchConfig({ os: "windows", fingerprint_preset: preset }),
			).rejects.toThrow(/Acme GPU 9000/);
		});

		it("an unknown webgl_config raises", async () => {
			await expect(
				launchConfig({
					os: "windows",
					webgl_config: ["Apple", "Apple M1, or similar"],
				}),
			).rejects.toThrow(/No recorded WebGL data/);
		});

		it("a device without WebGL2 turns WebGL2 off", async () => {
			const options = await launch({
				os: "windows",
				headless: true,
				i_know_what_im_doing: true,
				executable_path: BUNDLE_EXE,
				webgl_config: [
					"Google Inc. (Microsoft)",
					"ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0), or similar",
				],
			});
			expect(options.firefoxUserPrefs["webgl.enable-webgl2"]).toBe(false);
		});

		it("instantAnimations warns that it is detectable", async () => {
			const { warned } = await launchWarning(
				{
					os: "linux",
					executable_path: BUNDLE_EXE,
					config: { instantAnimations: true },
					i_know_what_im_doing: false,
				},
				"LeakWarning",
				"getComputedTiming",
			);
			expect(warned).toBe(true);
		});

		for (const [server, warns] of [
			["http://proxy.example:3128", true],
			["proxy.example:3128", true],
			["https://proxy.example:443", true],
			["socks5://proxy.example:1080", false],
		] as const) {
			it(`a ${server} proxy ${warns ? "warns" : "does not warn"} that it carries no UDP`, async () => {
				const { warned } = await launchWarning(
					{
						os: "linux",
						executable_path: BUNDLE_EXE,
						geoip: false,
						proxy: { server },
						i_know_what_im_doing: false,
					},
					"LeakWarning",
					"carries no UDP",
				);
				expect(warned).toBe(warns);
			});
		}

		it("is_mobile warns that Camoucat is desktop-only", async () => {
			const { warned } = await launchWarning(
				{
					os: "linux",
					executable_path: BUNDLE_EXE,
					is_mobile: true,
					i_know_what_im_doing: false,
				},
				"LeakWarning",
				"built for desktops",
			);
			expect(warned).toBe(true);
		});

		it("a Windows fr-FR identity has French voices", async () => {
			for (let i = 0; i < 5; i++) {
				const config = await launchConfig({ os: "windows", locale: "fr-FR" });
				expect(
					new Set(config.voices.map((v: any) => v.lang)).has("fr-FR"),
				).toBe(true);
			}
		});

		it.each([
			"windows",
			"macos",
			"linux",
		])("every bundled %s preset launches with its own GPU", async (osName) => {
			const presets = fingerprints.loadPresets("150")?.presets[osName] ?? [];
			expect(presets.length).toBeGreaterThan(0);
			for (const [i, preset] of presets.entries()) {
				const config = await launchConfig({
					os: osName,
					fingerprint_preset: preset,
				});
				expect(config["webGl:parameters"], `${osName} ${i}`).toBeTruthy();
				expect(config["webGl:renderer"], `${osName} ${i}`).toBe(
					preset.webgl.unmaskedRenderer,
				);
			}
		}, 120_000);

		it.each([
			12, 32,
		])("every bundled macos preset keeps its GPU on a %i-core host", async (cores) => {
			// The launch replaces the preset's core count with the host's; on a
			// host whose count no Intel-iGPU Mac reports, that used to cost the
			// preset its GPU, redrawn from the generic pool
			// (daijro/camoucat#1090). The host count is pinned so the guard
			// holds on runners of any size (test_identity_salt.py).
			deps.fixHardwareConcurrency = (config, canPin, _host, targetOs) =>
				fingerprints.fixHardwareConcurrency(
					config,
					canPin,
					{ cpuCount: cores },
					targetOs,
				);
			const presets = fingerprints.loadPresets("150")?.presets.macos ?? [];
			expect(presets.length).toBeGreaterThan(0);
			for (const [i, preset] of presets.entries()) {
				const config = await launchConfig({
					os: "macos",
					fingerprint_preset: preset,
				});
				expect(config["webGl:renderer"], `${cores} ${i}`).toBe(
					preset.webgl.unmaskedRenderer,
				);
			}
		}, 120_000);
	},
);

describe("cpu_affinity", () => {
	it("pins only to a count the host can honour", () => {
		const options = (hc: number) => ({
			env: utils.getEnvVars(
				{ "navigator.hardwareConcurrency": hc },
				"win",
				BUNDLE_EXE,
			),
		});
		const cores = cpuAffinity.hostCores() ?? [];
		if (!cpuAffinity.supported() || cores.length < 3) return;
		expect(utils.pinnedCoreCount(options(2))).toBe(2);
		expect(utils.pinnedCoreCount(options(cores.length))).toBeNull();
		expect(utils.pinnedCoreCount({})).toBeNull();
	});

	it.runIf(process.platform === "linux")(
		"a concurrent launch sees the host's cores, not another launch's pin",
		() => {
			if (!cpuAffinity.supported()) return;
			const host = cpuAffinity.hostCores() ?? [];
			if (host.length < 3) return;
			const options = utils.getEnvVars(
				{ "navigator.hardwareConcurrency": 2 },
				"win",
				BUNDLE_EXE,
			);
			const previous = cpuAffinity.pin(process.pid, 1);
			try {
				expect(cpuAffinity.hostCores()).toHaveLength(1);
				expect(cpuAffinity.hostCoreCount()).toBe(host.length);
				expect(fingerprints.hostCpuCount()).toBe(host.length);
				expect(utils.pinnedCoreCount({ env: options })).toBe(2);
			} finally {
				cpuAffinity.restore(process.pid, previous);
			}
		},
	);

	it("an unpinned launch waits for a pinned one to spawn and restore", async () => {
		const order: string[] = [];
		const pinned = cpuAffinity.withPinLock(async () => {
			await new Promise((r) => setTimeout(r, 30));
			order.push("pinned launch restored");
		});
		const unpinned = cpuAffinity.withUnpinnedLaunch(async () => {
			order.push("unpinned launch spawned");
		});
		await Promise.all([pinned, unpinned]);
		expect(order).toEqual([
			"pinned launch restored",
			"unpinned launch spawned",
		]);
	});
});

describe("test_caller_config_kept", () => {
	beforeEach(() => stubHost());
	const MAC = {
		"navigator.userAgent": MAC_UA,
		"navigator.platform": "MacIntel",
		"webGl:vendor": "Apple",
		"webGl:renderer": "Apple M1, or similar",
		"screen.width": 1512,
		"screen.height": 982,
	};
	const launchMac = (config: Record<string, any>, key: string) =>
		launchWarning(
			{
				headless: true,
				i_know_what_im_doing: true,
				executable_path: BUNDLE_EXE,
				os: "macos",
				config,
			},
			"LeakWarning",
			`LEAK: config sets ${key}`,
		);

	it("keeps an incoherent caller value and warns", async () => {
		const depth = await launchMac(
			{ ...MAC, "screen.colorDepth": 24 },
			"screen.colorDepth",
		);
		expect(depth.config["screen.colorDepth"]).toBe(24);
		expect(depth.config["screen.pixelDepth"] ?? 24).toBe(24);
		expect(depth.warned).toBe(true);
		const dpr = await launchMac(
			{ ...MAC, "window.devicePixelRatio": 1.5 },
			"window.devicePixelRatio",
		);
		expect(dpr.config["window.devicePixelRatio"]).toBe(1.5);
		expect(dpr.warned).toBe(true);
		// An Intel Mac GPU behind a notched panel only Apple Silicon Macs have.
		const intel = "Intel(R) HD Graphics 400, or similar";
		const gpu = await launchMac(
			{ ...MAC, "webGl:vendor": "Intel Inc.", "webGl:renderer": intel },
			"webGl:renderer",
		);
		expect(gpu.config["webGl:renderer"]).toBe(intel);
		expect(gpu.warned).toBe(true);
	});

	it("keeps a user agent of another Firefox and warns", async () => {
		// The user agent says one Firefox, and every feature a page tests for
		// says the one that runs (daijro/camoucat#1170).
		const ua = MAC_UA.replaceAll("152", "161");
		const kept = await launchMac(
			{ ...MAC, "navigator.userAgent": ua, "screen.colorDepth": 30 },
			"navigator.userAgent",
		);
		expect(kept.config["navigator.userAgent"]).toBe(ua);
		expect(kept.warned).toBe(true);
	});

	it("is silent when the caller's values are coherent", async () => {
		const kept = await launchMac(
			{
				...MAC,
				"screen.colorDepth": 30,
				"screen.pixelDepth": 30,
				"window.devicePixelRatio": 2,
			},
			"",
		);
		expect(kept.config["screen.colorDepth"]).toBe(30);
		expect(kept.warned).toBe(false);
	});

	it("draws colorDepth 30 for every macOS identity", async () => {
		const drawn = await launchMac({ "navigator.userAgent": MAC_UA }, "");
		expect(drawn.config["screen.colorDepth"]).toBe(30);
		expect(drawn.config["screen.pixelDepth"]).toBe(30);
		expect(drawn.warned).toBe(false);
	});
});
