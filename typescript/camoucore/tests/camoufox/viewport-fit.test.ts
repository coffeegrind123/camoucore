/**
 * A viewport the caller asks for sits on a screen and in a window that can
 * hold it. Twin of python/camoucore/tests/camoufox/test_viewport_fit.py (which also derives
 * RECORDED_WINDOW_CHROME from fpgen's recorded windows).
 */

import * as fs from "node:fs";
import { generate } from "fpgen-js";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { MODEL } from "./fpgen-setup.js";
import {
	BUNDLE_EXE,
	configOf,
	fingerprints,
	HOME,
	quietly,
	restoreDeps,
	SCRATCH,
	stubHost,
	utils,
	warnings,
} from "./launch-host.js";

afterEach(() => restoreDeps());
afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

const LINUX_1366 = {
	os: "lin" as const,
	screen: [1366, 768] as [number, number],
	window: { x: 0, y: 0, width: 1366, height: 768 },
};
const VIEWPORT = { width: 1000, height: 700 };

async function warned(fn: () => unknown): Promise<string[]> {
	const { error, warnings: caught } = await warnings.recordWarnings(fn);
	if (error) throw error;
	return caught
		.filter((w) => w.category === "LeakWarning")
		.map((w) => w.message);
}

describe("screenFloor", () => {
	it("is the viewport in the recorded chrome plus the taskbar", () => {
		expect(fingerprints.RECORDED_WINDOW_CHROME).toEqual({
			win: [18, 130],
			mac: [0, 86],
			lin: [2, 86],
		});
		expect(fingerprints.screenFloor("lin", VIEWPORT)).toEqual([1002, 786]);
		expect(fingerprints.screenFloor("win", VIEWPORT)).toEqual([1018, 878]);
		expect(fingerprints.screenFloor("mac", VIEWPORT)).toEqual([1000, 862]);
	});

	it("holds the window too", () => {
		const window = { x: 100, y: 20, width: 1300, height: 700 };
		expect(fingerprints.screenFloor("lin", VIEWPORT, window)).toEqual([
			1400, 786,
		]);
		expect(fingerprints.screenFloor("lin", null, window)).toEqual([1400, 720]);
	});

	it.skipIf(!MODEL.ok)("draws a recorded screen that holds it", () => {
		for (const os of ["lin", "win", "mac"]) {
			const [w, h] = fingerprints.drawScreen(os, [1300, 1000]) as number[];
			expect(w).toBeGreaterThanOrEqual(1300);
			expect(h).toBeGreaterThanOrEqual(1000);
		}
		expect(fingerprints.drawScreen("lin", [20000, 20000])).toBeNull();
	});

	it.skipIf(!MODEL.ok)("holds the width bound with the height bound", () => {
		// fpgen gives screen.width and screen.height one node; a predicate per
		// field let the height one replace the width one, and 1280x1024 met
		// minWidth 1300 in about half these draws.
		const conditions = new fingerprints.Screen({
			minWidth: 1300,
			minHeight: 1000,
			maxHeight: 1024,
		}).asConditions();
		expect(conditions.screen({ width: 1280, height: 1024 })).toBe(false);
		for (let i = 0; i < 60; i++) {
			const screen = generate(
				{ browser: "Firefox", os: "Windows", ...conditions },
				{ target: "screen" },
			) as Record<string, number>;
			expect(screen.width).toBeGreaterThanOrEqual(1300);
			expect(screen.height).toBeGreaterThanOrEqual(1000);
			expect(screen.height).toBeLessThanOrEqual(1024);
		}
	});
});

describe.skipIf(!MODEL.ok)("fitContextScreen", () => {
	it("gives a viewport too tall for the screen a screen that holds it", async () => {
		let screen: [number, number] | null = null;
		expect(
			await warned(() => {
				screen = utils.fitContextScreen(LINUX_1366, { viewport: VIEWPORT });
			}),
		).toEqual([]);
		expect((screen as unknown as number[])[0]).toBeGreaterThanOrEqual(1366);
		expect((screen as unknown as number[])[1]).toBeGreaterThanOrEqual(786);
	});

	it("keeps a screen that holds it, and no viewport", () => {
		expect(
			utils.fitContextScreen(
				{ ...LINUX_1366, screen: [1920, 1080] },
				{ viewport: VIEWPORT },
			),
		).toBeNull();
		expect(utils.fitContextScreen(LINUX_1366, { viewport: null })).toBeNull();
	});

	it("counts Playwright's default viewport as asked for", () => {
		const screen = utils.fitContextScreen(
			{ os: "lin", screen: [1280, 720], window: null },
			{},
		) as number[];
		expect(screen[0]).toBeGreaterThanOrEqual(1282);
		expect(screen[1]).toBeGreaterThanOrEqual(806);
	});

	it("leaves a viewport larger than the window to fitContextViewport", async () => {
		// fitContextScreen only picks the screen; the clamp comes first.
		let screen: [number, number] | null = null;
		const messages = await warned(() => {
			screen = utils.fitContextScreen(LINUX_1366, {
				viewport: { width: 1300, height: 900 },
			});
		});
		expect(messages).toEqual([]);
		expect((screen as unknown as number[])[1]).toBeGreaterThanOrEqual(986);
	});

	it("claims the caller's screen option, and warns when it cannot hold the viewport", async () => {
		expect(
			utils.fitContextScreen(LINUX_1366, {
				viewport: VIEWPORT,
				screen: { width: 2560, height: 1440 },
			}),
		).toEqual([2560, 1440]);
		const messages = await warned(() =>
			utils.fitContextScreen(LINUX_1366, {
				viewport: VIEWPORT,
				screen: { width: 1366, height: 700 },
			}),
		);
		expect(messages.join("\n")).toMatch(
			/1000x700 viewport does not fit the 1366x700 screen/,
		);
	});
});

describe("fitContextViewport", () => {
	it("clamps a viewport larger than the window inside it", async () => {
		// The launch window is process-wide: a 1300x900 page in a 1366x768
		// window is inner > outer, which no real device shows.
		const options = {
			viewport: { width: 1300, height: 900 },
			locale: "en-US",
		};
		let fitted: Record<string, any> = {};
		const messages = await warned(() => {
			fitted = utils.fitContextViewport(LINUX_1366, options);
		});
		expect(messages.join("\n")).toMatch(
			/1300x900 viewport is larger than the 1366x768 browser window.*1300x768/s,
		);
		expect(fitted).toEqual({
			viewport: { width: 1300, height: 768 },
			locale: "en-US",
		});
		// The caller's object is not changed.
		expect(options.viewport).toEqual({ width: 1300, height: 900 });
	});

	it("clamps Playwright's default viewport too", async () => {
		const geometry = {
			...LINUX_1366,
			window: { x: 0, y: 0, width: 1024, height: 700 },
		};
		let fitted: Record<string, any> = {};
		const messages = await warned(() => {
			fitted = utils.fitContextViewport(geometry, {});
		});
		expect(messages.join("\n")).toMatch(/1280x720 viewport/);
		expect(fitted).toEqual({ viewport: { width: 1024, height: 700 } });
	});

	it("keeps a viewport the window holds, no viewport, and no window", async () => {
		const messages = await warned(() => {
			for (const [geometry, options] of [
				[LINUX_1366, { viewport: VIEWPORT }],
				[LINUX_1366, { viewport: null }],
				[
					{ ...LINUX_1366, window: null },
					{ viewport: { width: 20000, height: 700 } },
				],
			] as const) {
				expect(utils.fitContextViewport(geometry, options)).toBe(options);
			}
		});
		expect(messages).toEqual([]);
	});
});

function fakeBrowser() {
	const calls: any[] = [];
	const browser: any = {
		newContext: async (options: any) => {
			calls.push(options);
			const scripts: string[] = [];
			return {
				scripts,
				addInitScript: async (script: string) => {
					scripts.push(script);
				},
			};
		},
	};
	return { browser, calls };
}

describe.skipIf(!MODEL.ok)("attachViewportFit", () => {
	it("makes the context claim the fitted screen", async () => {
		const { browser, calls } = fakeBrowser();
		utils.attachViewportFit(browser, LINUX_1366);
		utils.attachViewportFit(browser); // once only
		const context = await browser.newContext({ viewport: VIEWPORT });
		expect(context.scripts).toHaveLength(1);
		const match = /setScreenDimensions\((\d+), (\d+)\)/.exec(
			context.scripts[0],
		) as RegExpExecArray;
		const [w, h] = match.slice(1).map(Number);
		expect(w).toBeGreaterThanOrEqual(1366);
		expect(h).toBeGreaterThanOrEqual(786);
		expect(calls).toEqual([{ viewport: VIEWPORT }]);
	});

	it("gives the context a viewport its window holds", async () => {
		const { browser, calls } = fakeBrowser();
		utils.attachViewportFit(browser, LINUX_1366);
		let context: any;
		const messages = await warned(async () => {
			context = await browser.newContext({
				viewport: { width: 1300, height: 900 },
			});
		});
		expect(messages.join("\n")).toMatch(/1300x900 viewport is larger/);
		expect(calls).toEqual([{ viewport: { width: 1300, height: 768 } }]);
		// The screen holds the clamped viewport in its chrome.
		const match = /setScreenDimensions\((\d+), (\d+)\)/.exec(
			context.scripts[0],
		) as RegExpExecArray;
		expect(Number(match[2])).toBeGreaterThanOrEqual(
			768 + fingerprints.RECORDED_WINDOW_CHROME.lin[1],
		);
	});

	it("leaves a context that fits alone, and takes a handed-over identity", async () => {
		const { browser } = fakeBrowser();
		utils.attachViewportFit(browser, LINUX_1366);
		expect((await browser.newContext({ viewport: null })).scripts).toEqual([]);
		utils.handOverContextGeometry(browser, {
			config: { "navigator.platform": "Win32" },
			preset: { screen: { width: 1920, height: 1080 } },
		});
		const context = await browser.newContext({ viewport: null });
		expect(context.scripts).toEqual([]);
		expect(context[Symbol.for("camoufox.geometry")]).toEqual({
			os: "win",
			screen: [1920, 1080],
			window: LINUX_1366.window,
		});
		expect(browser[Symbol.for("camoufox.nextContext")]).toBeUndefined();
	});
});

describe.skipIf(!MODEL.ok)("NewContext identity", () => {
	it("makes the window the page, in a screen that holds it", () => {
		const bound = new fingerprints.Screen({ minWidth: 1600, minHeight: 1000 });
		for (let i = 0; i < 10; i++) {
			const fp = fingerprints.generateContextFingerprint({
				os: "linux",
				screen_bound: bound,
			});
			const opts = fp.context_options;
			// Playwright refuses deviceScaleFactor with a null viewport (system-ui-font-spoofing).
			if (opts.deviceScaleFactor !== undefined) {
				expect(opts.viewport).toEqual({
					width: Math.trunc(Number(fp.config["window.innerWidth"])),
					height: Math.trunc(Number(fp.config["window.innerHeight"])),
				});
				expect(opts.viewport.width).toBeLessThanOrEqual(
					fp.config["screen.width"],
				);
				expect(opts.viewport.height).toBeLessThanOrEqual(
					fp.config["screen.height"],
				);
			} else {
				expect(opts.viewport).toBeNull();
			}
			expect(fp.config["screen.width"]).toBeGreaterThanOrEqual(1600);
			expect(fp.config["screen.height"]).toBeGreaterThanOrEqual(1000);
		}
	});

	it("bounds the screen by the window and the viewport", () => {
		const { browser } = fakeBrowser();
		utils.attachViewportFit(browser, LINUX_1366);
		const [os, bound] = utils.contextScreenBound(browser, "windows", {
			viewport: VIEWPORT,
		}) as [string, InstanceType<typeof fingerprints.Screen>];
		expect(os).toBe("windows");
		expect([bound.minWidth, bound.minHeight]).toEqual([1366, 878]);
		// Any OS, each of which has a screen that holds it: the largest floor.
		const [anyOs, any] = utils.contextScreenBound(browser, null, {}) as [
			null,
			InstanceType<typeof fingerprints.Screen>,
		];
		expect(anyOs).toBeNull();
		expect([any.minWidth, any.minHeight]).toEqual([1366, 844]);
	});
});

describe("launchGeometry", () => {
	const options = (config: Record<string, any>) => ({
		env: { CAMOU_CONFIG_1: JSON.stringify(config) },
	});
	it("reads the window and the screen", () => {
		expect(
			utils.launchGeometry(
				options({
					"navigator.userAgent":
						"Mozilla/5.0 (X11; Linux x86_64; rv:150.0) Gecko/20100101 Firefox/150.0",
					"screen.width": 1366,
					"screen.height": 768,
					"window.outerWidth": 1300,
					"window.outerHeight": 700,
					"window.screenX": 33,
				}),
			),
		).toEqual({
			os: "lin",
			screen: [1366, 768],
			window: { x: 33, y: 0, width: 1300, height: 700 },
		});
		expect(
			utils.launchGeometry(options({ "window.outerWidth": 1 })),
		).toBeNull();
	});
	it("takes a maximized window as the part on the screen", () => {
		// A maximized Windows window hangs its borders off the screen
		// (presentWindowFrame): 1936x1048 at -8,-8 on a 1920x1032 work area.
		// The screen holds the available area, not the whole outer size, or
		// every context of the browser would draw a larger screen for it.
		const config: Record<string, any> = {
			"navigator.userAgent":
				"Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0",
			"screen.width": 1920,
			"screen.height": 1080,
			"screen.availWidth": 1920,
			"screen.availHeight": 1032,
			"window.outerWidth": 1920,
			"window.outerHeight": 1032,
			"window.screenX": 0,
			"window.screenY": 0,
		};
		fingerprints.presentWindowFrame(config, "win", true);
		expect([config["window.outerWidth"], config["window.screenX"]]).toEqual([
			1936, -8,
		]);
		const geometry = utils.launchGeometry(options(config));
		expect(geometry?.window).toEqual({ x: 0, y: 0, width: 1920, height: 1032 });
		expect(
			utils.fitContextScreen(geometry as any, { viewport: null }),
		).toBeNull();
	});
});

describe.skipIf(!MODEL.ok)(
	"persistent launch drawn around its viewport",
	() => {
		beforeEach(() => stubHost());
		it.each([
			["linux", "lin"],
			["windows", "win"],
			["macos", "mac"],
		] as const)("%s: the window and screen hold the viewport", async (os, key) => {
			const [chromeW, chromeH] = fingerprints.RECORDED_WINDOW_CHROME[key];
			const opts = await quietly(() =>
				utils.launchOptions({
					env: { HOME },
					headless: true,
					i_know_what_im_doing: true,
					executable_path: BUNDLE_EXE,
					os,
					viewport: VIEWPORT,
				} as any),
			);
			const config = configOf(opts);
			expect(opts.viewport).toEqual(VIEWPORT);
			expect([
				config["window.outerWidth"],
				config["window.outerHeight"],
			]).toEqual([1000 + chromeW, 700 + chromeH]);
			expect(config["screen.availWidth"]).toBeGreaterThanOrEqual(
				1000 + chromeW,
			);
			expect(config["screen.availHeight"]).toBeGreaterThanOrEqual(
				700 + chromeH,
			);
		});

		// A drawn devicePixelRatio of 1.2 is a zoom: it moves to a display scale
		// and every CSS size is rescaled with it. That turned the 1018x830 window
		// drawn around the viewport into 977x797 in about one launch in twelve,
		// and at 1.25 a 1600x900 screen is 1536x864, which cannot hold that
		// window above its taskbar: that screen is the same display at 1.
		it.each([
			[
				[2133, 1333],
				[2048, 1280],
			],
			[
				[1600, 900],
				[1920, 1080],
			],
		])("a drawn browser zoom on %j leaves the window around the viewport", async (screen, kept) => {
			const generate = utils.utilsDeps.generateFingerprint;
			utils.utilsDeps.generateFingerprint = async (options) => {
				const fingerprint: any = await generate(options);
				fingerprint.window.devicePixelRatio = 1.2;
				Object.assign(fingerprint.screen, {
					width: screen[0],
					height: screen[1],
					availWidth: screen[0],
					availHeight: screen[1],
				});
				return fingerprint;
			};
			const opts = await quietly(() =>
				utils.launchOptions({
					env: { HOME },
					headless: true,
					i_know_what_im_doing: true,
					executable_path: BUNDLE_EXE,
					os: "windows",
					viewport: VIEWPORT,
				} as any),
			);
			const config = configOf(opts);
			const [chromeW, chromeH] = fingerprints.RECORDED_WINDOW_CHROME.win;
			expect([
				config["window.outerWidth"],
				config["window.outerHeight"],
			]).toEqual([1000 + chromeW, 700 + chromeH]);
			expect([config["screen.width"], config["screen.height"]]).toEqual(kept);
			expect(config["screen.availHeight"]).toBeGreaterThanOrEqual(
				700 + chromeH,
			);
		});
	},
);

describe("setViewportSize", () => {
	it("warns about a size the screen cannot hold", async () => {
		const messages = await warned(() =>
			utils.checkViewportSize(LINUX_1366, VIEWPORT),
		);
		expect(messages.join("\n")).toMatch(
			/1000x700 viewport does not fit the 1366x768 screen/,
		);
		expect(
			await warned(() =>
				utils.checkViewportSize(
					{ ...LINUX_1366, screen: [1920, 1080] },
					VIEWPORT,
				),
			),
		).toEqual([]);
	});
});
