/**
 * A NewContext shares its browser's process: the core count a page can
 * measure with workers, and the window an explicit no-viewport leaves the
 * page in. Twin of python/camoucat/tests/test_context_geometry.py.
 */
import * as fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { fingerprints, SCRATCH, utils } from "./launch-host.js";

const { NewContext } = await import("../src/sync_api.js");
// Imported after launch-host, which has to set the cache directory first.
const { MODEL } = await import("./fpgen-setup.js");

afterAll(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

const optionsOf = (config: unknown) => ({
	env: { CAMOU_CONFIG_1: JSON.stringify(config) },
});

/** A browser NewContext can use; records the options and init script. */
function fakeBrowser(cores: unknown) {
	const seen: { options?: Record<string, any>; script?: string } = {};
	const browser = {
		version: () => "156.0",
		newContext: async (options: Record<string, any>) => {
			seen.options = options;
			return {
				addInitScript: async (script: string) => {
					seen.script = script;
				},
			};
		},
		_camoucatHostIdentity: null,
		_camoucatLaunchCores: cores,
	};
	return { browser: browser as any, seen };
}

describe("launchCores", () => {
	it("reads the launch config", () => {
		expect(
			utils.launchCores(optionsOf({ "navigator.hardwareConcurrency": 12 })),
		).toBe(12);
	});

	it.each([
		{},
		optionsOf({}),
		optionsOf({ "navigator.hardwareConcurrency": true }),
		optionsOf({ "navigator.hardwareConcurrency": "8" }),
		optionsOf({ "navigator.hardwareConcurrency": 0 }),
		{ env: { CAMOU_CONFIG_1: "{not json" } },
		optionsOf([8]),
	])("ignores what is no core count (%j)", (options) => {
		expect(utils.launchCores(options)).toBeNull();
	});
});

describe.skipIf(!MODEL.ok)("a context reports the launch cores", () => {
	// A page can count cores with workers, so a context reports the launch's
	// (fixHardwareConcurrency) on both the preset and the synthetic path.
	for (const os of ["windows", "macos", "linux"] as const) {
		it(os, () => {
			const preset = fingerprints.loadPresets()?.presets?.[os]?.[0];
			expect(preset).toBeTruthy();
			for (const p of [null, preset]) {
				const fp = fingerprints.generateContextFingerprint({
					os: p ? undefined : os,
					preset: p ?? undefined,
					launch_cores: 6,
				});
				expect(fp.config["navigator.hardwareConcurrency"]).toBe(6);
				expect(fp.init_script).toContain(
					"w.setNavigatorHardwareConcurrency(6)",
				);
			}
		});
	}

	it.each([null, 0, 1.5])("no core count (%s) leaves the preset's", (cores) => {
		const preset = fingerprints.loadPresets()?.presets?.windows?.[0];
		const fp = fingerprints.generateContextFingerprint({
			preset,
			launch_cores: cores,
		});
		expect(fp.config["navigator.hardwareConcurrency"]).toBe(
			preset.navigator.hardwareConcurrency,
		);
	});

	it("NewContext reports the launch cores", async () => {
		const { browser, seen } = fakeBrowser(6);
		await NewContext(browser, { os: "windows" });
		expect(seen.script).toContain("w.setNavigatorHardwareConcurrency(6)");
	});
});

describe.skipIf(!MODEL.ok)("an explicit no-viewport", () => {
	// Playwright rejects deviceScaleFactor with a null viewport, so a caller's
	// no-viewport could not be honoured beside a preset with its own scale.
	const scaledPreset = () =>
		fingerprints
			.loadPresets()
			?.presets?.macos?.find(
				(p: Record<string, any>) => p.screen?.devicePixelRatio === 2,
			);

	it("drops the generated viewport and scale factor", async () => {
		const preset = scaledPreset();
		const { browser, seen } = fakeBrowser(null);
		await NewContext(browser, { preset });
		expect(seen.options?.deviceScaleFactor).toBe(2);

		await NewContext(browser, { preset, noViewport: true });
		expect(seen.options?.viewport).toBeNull();
		expect(seen.options).not.toHaveProperty("noViewport");
		expect(seen.options).not.toHaveProperty("deviceScaleFactor");

		await NewContext(browser, { preset, viewport: null });
		expect(seen.options?.viewport).toBeNull();
		expect(seen.options).not.toHaveProperty("deviceScaleFactor");
	});

	it("keeps a scale factor the caller passes", async () => {
		const { browser, seen } = fakeBrowser(null);
		await NewContext(browser, {
			preset: scaledPreset(),
			viewport: null,
			deviceScaleFactor: 1,
		});
		expect(seen.options?.deviceScaleFactor).toBe(1);
	});
});

// A Windows launch's window, drawn by fpgen on a 3840x2160 screen: 1288x705 at
// 1275,1407 (camoucat-pro-free CI, context-locale-follows). The window is
// process-wide and no context moves it, so a context's screen must hold it
// there: its bottom edge, 2112, plus the taskbar the browser keeps for the
// claimed OS. macOS keeps 76 px, and no recorded macOS screen is 2188 tall.
const LOW_WINDOW = {
	os: "win" as const,
	screen: [3840, 2160] as [number, number],
	window: { x: 1275, y: 1407, width: 1288, height: 705 },
};
// A window no recorded screen of any OS holds with macOS's taskbar (4000x3076),
// but a Windows one does (4096x3072 holds 3000 + 48).
const TALL_WINDOW = {
	os: "win" as const,
	screen: [4096, 3072] as [number, number],
	window: { x: 0, y: 0, width: 4000, height: 3000 },
};

function launched(geometry: Record<string, any>) {
	const fake = fakeBrowser(null);
	fake.browser[Symbol.for("camoufox.geometry")] = geometry;
	return fake;
}

function claimedScreen(script: string | undefined): [number, number] {
	const match = /setScreenDimensions\((\d+), (\d+)[,)]/.exec(
		script ?? "",
	) as RegExpExecArray;
	return [Number(match[1]), Number(match[2])];
}

describe.skipIf(!MODEL.ok)("a context's screen holds the launch window", () => {
	for (const os of ["windows", "linux"] as const) {
		it(`draws a ${os} screen that holds it`, async () => {
			const floor = fingerprints.screenFloor(
				os === "windows" ? "win" : "lin",
				null,
				LOW_WINDOW.window,
			);
			for (let i = 0; i < 5; i++) {
				const { browser, seen } = launched(LOW_WINDOW);
				await NewContext(browser, { os });
				const [width, height] = claimedScreen(seen.script);
				expect(width).toBeGreaterThanOrEqual(floor[0]);
				expect(height).toBeGreaterThanOrEqual(floor[1]);
			}
		});
	}

	it("refuses an OS with no recorded screen that holds it", async () => {
		// fpgen named some other OS's screen in a RestrictiveConstraints, which
		// generateFingerprint() took as a bound to drop.
		const { browser } = launched(LOW_WINDOW);
		await expect(NewContext(browser, { os: "macos" })).rejects.toThrow(
			/macos.*1288x705 at 1275,1407.*2563x2188/,
		);
	});

	it("draws a context of no OS on one that holds it", async () => {
		// The bound for every OS at once (macOS's taskbar) matched no recorded
		// screen, so fpgen dropped it and the context claimed any screen.
		for (let i = 0; i < 5; i++) {
			const { browser, seen } = launched(TALL_WINDOW);
			await NewContext(browser);
			expect(seen.options?.userAgent).toContain("Windows");
			const [width, height] = claimedScreen(seen.script);
			expect(width).toBeGreaterThanOrEqual(4000);
			expect(height).toBeGreaterThanOrEqual(3000 + 48);
		}
	});

	it("draws among the OSes that hold it", async () => {
		// Two OSes hold it, so the draw takes a list of them.
		for (let i = 0; i < 5; i++) {
			const { browser, seen } = launched(LOW_WINDOW);
			await NewContext(browser);
			const userAgent = seen.options?.userAgent ?? "";
			expect(userAgent).not.toContain("Macintosh");
			const floor = fingerprints.screenFloor(
				userAgent.includes("Windows") ? "win" : "lin",
				null,
				LOW_WINDOW.window,
			);
			const [width, height] = claimedScreen(seen.script);
			expect(width).toBeGreaterThanOrEqual(floor[0]);
			expect(height).toBeGreaterThanOrEqual(floor[1]);
		}
	});
});

describe("context coherence", () => {
	it("a context identity is as coherent as a launch", () => {
		// A context drew its own GPU but skipped the whole-identity repairs a
		// launch applies (coherence.apply), so an Apple Silicon context reported
		// the drawn colour depth of 24 where a relaunch reports 30.
		for (let i = 0; i < 20; i++) {
			const { init_script } = fingerprints.generateContextFingerprint({
				os: "macos",
				webgl_config: ["Apple", "Apple M1, or similar"],
			});
			expect(init_script).toContain("setScreenColorDepth(30)");
		}
	});
});
