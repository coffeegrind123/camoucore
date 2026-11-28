/**
 * A NewContext shares its browser's process: the core count a page can
 * measure with workers, and the window an explicit no-viewport leaves the
 * page in. Twin of python/camoucore/tests/camoufox/test_context_geometry.py.
 */
import * as fs from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { fingerprints, SCRATCH, utils } from "./launch-host.js";

const { NewContext } = await import("../../src/camoufox/sync_api.js");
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
		_camoufoxHostIdentity: null,
		_camoufoxLaunchCores: cores,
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
