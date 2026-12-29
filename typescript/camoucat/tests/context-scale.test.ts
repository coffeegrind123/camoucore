/**
 * A NewContext() identity renders at the display scale it was drawn with.
 * Twin of python/camoucat/tests/test_context_scale.py.
 */
import * as fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { SCRATCH, utils } from "./launch-host.js";

const coherence = await import("../src/coherence.js");

afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

const PREF = "layout.css.devPixelsPerPx";

function browser(scale: number | undefined, window: object | null) {
	const launched: any = {
		_camoucatLaunchScale: scale,
		newContext: async () => ({}),
	};
	utils.attachViewportFit(launched, {
		os: "lin",
		screen: [1920, 1080],
		window,
	} as any);
	return launched;
}

const WINDOW = { x: 0, y: 0, width: 1280, height: 800 };

const identity = (ratio?: number, options: object = {}) => ({
	config: {
		"navigator.platform": "MacIntel",
		...(ratio ? { "window.devicePixelRatio": ratio } : {}),
	},
	context_options: { viewport: null, ...options } as Record<string, any>,
});

describe("claimContextScale", () => {
	it("renders a context at its own scale, at the size of the window's pages", () => {
		const claimed = identity(2);
		utils.claimContextScale(browser(1, WINDOW), claimed);
		expect(claimed.context_options.deviceScaleFactor).toBe(2);
		expect(claimed.context_options.viewport.width).toBeLessThanOrEqual(1280);
		expect(claimed.context_options.viewport.height).toBeLessThan(800);
	});

	it.each([
		["the browser's scale already", browser(2, WINDOW), identity(2)],
		["a launch with a window", browser(undefined, WINDOW), identity(2)],
		["no known window", browser(1, null), identity(2)],
		["none drawn", browser(1, WINDOW), identity()],
	])("keeps the browser's: %s", (_name, launched, claimed) => {
		utils.claimContextScale(launched, claimed);
		expect(claimed.context_options).toEqual({ viewport: null });
	});

	it("keeps a preset's own scale", () => {
		const claimed = identity(2, { deviceScaleFactor: 1.5 });
		utils.claimContextScale(browser(1, WINDOW), claimed);
		expect(claimed.context_options.deviceScaleFactor).toBe(1.5);
	});
});

it.each([
	[{ headless: true, firefoxUserPrefs: { [PREF]: "1.25" } }, 1.25],
	[{ headless: true }, 0],
	[{ headless: true, firefoxUserPrefs: { [PREF]: "-1" } }, 0],
	[{ headless: false, firefoxUserPrefs: { [PREF]: "1.25" } }, undefined],
])("launchScale(%j) is %s", (options, scale) => {
	expect(utils.launchScale(options)).toBe(scale);
});

it("undoes a zoom to a scale at which the pages still fit", () => {
	const claim = (least?: [number, number]) => {
		const config: Record<string, any> = {
			"screen.width": 1760,
			"screen.height": 990,
		};
		coherence.claimDisplayScale(
			config,
			{ window: { devicePixelRatio: 1.17 } },
			"win",
			least,
		);
		return config;
	};
	expect(claim()["window.devicePixelRatio"]).toBe(1.25);
	const held = claim([1760, 990]);
	expect(held["window.devicePixelRatio"]).toBe(1);
	expect(held["screen.width"]).toBeGreaterThanOrEqual(1760);
});
