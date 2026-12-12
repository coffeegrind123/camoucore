/**
 * A Mac with a named x86 CPU is an Intel Mac: its screen and cores are drawn
 * as one has them (coherence.intelMacConditions), as NewContext draws it.
 * Drawn without them, 41% of launches picked an Apple Silicon panel beside
 * which no Intel Mac GPU is recorded, and threw "No recorded mac GPU fits a
 * 1728x1117 screen". Twin of the named_x86 tests in test_cpu.py.
 */
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	configOf,
	HOME,
	quietly,
	restoreDeps,
	stubHost,
	utils,
} from "./launch-host.js";

const coherence = await import("../src/coherence.js");

beforeEach(() => stubHost());
afterEach(() => restoreDeps());

const launchConfig = async (extra: Record<string, any>) =>
	configOf(
		await quietly(() =>
			utils.launchOptions({
				headless: true,
				env: { HOME },
				i_know_what_im_doing: true,
				...extra,
			}),
		),
	);

it("a named x86 CPU launches an Intel Mac", async () => {
	for (let i = 0; i < 25; i++) {
		const config = await launchConfig({ os: "macos", cpu: { arch: "x86" } });
		expect(config["cpu:arch"]).toBe("x86");
		const panel = `${config["screen.width"]}x${config["screen.height"]}`;
		expect(coherence.APPLE_SILICON_PANELS.has(panel)).toBe(false);
		expect(
			coherence.INTEL_MAC_DGPU_CORES.has(
				config["navigator.hardwareConcurrency"],
			),
		).toBe(true);
	}
}, 120_000);

it("a named x86 CPU draws its OS, then the Mac conditions", async () => {
	const drawn = new Set<string>();
	for (let i = 0; i < 40; i++) {
		const config = await launchConfig({
			os: ["macos", "windows"],
			cpu: { arch: "x86" },
		});
		expect(config["cpu:arch"]).toBe("x86");
		drawn.add(config["navigator.platform"]);
	}
	expect([...drawn].sort()).toEqual(["MacIntel", "Win32"]);
}, 120_000);
