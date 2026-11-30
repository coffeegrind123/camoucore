/**
 * A context claims the CPU architecture its browser computes as.
 * general.cpu_identity is a launch pref, so every context of a browser renders
 * canvas, audio, Opus, wasm and NaNs as the launch's CPU. Twin of
 * python/camoufox/tests/test_context_cpu_arch.py, on generateContextFingerprint
 * directly (NewContext passes it the launch's architecture).
 */
import { describe, expect, it } from "vitest";
import { fingerprints, utils } from "./launch-host.js";

const { gpuCpu } = await import("../src/coherence.js");
const { MODEL } = await import("./fpgen-setup.js");

const APPLE_GPU: [string, string] = ["Apple", "Apple M1, or similar"];
const DRAWS = 20;

const archOf = (script: string, targetOs: string) =>
	gpuCpu(/setWebGLRenderer\("([^"]+)"\)/.exec(script)?.[1], targetOs)[0] ??
	"x86";

const osOf = (script: string) =>
	(({ Win32: "win", MacIntel: "mac" }) as Record<string, string>)[
		/setNavigatorPlatform\("([^"]+)"\)/.exec(script)?.[1] ?? ""
	] ?? "lin";

describe.skipIf(!MODEL.ok)("a context of a browser that emulates a CPU", () => {
	it.each([
		"windows",
		"linux",
	])("an arm browser refuses a %s context: no recorded arm machine runs it", (os) => {
		expect(() =>
			fingerprints.generateContextFingerprint({ os, cpu_arch: "arm" }),
		).toThrow("computes as an arm CPU");
	});

	it("an arm browser gives a macOS context an Apple GPU", () => {
		for (let i = 0; i < DRAWS; i++) {
			const { init_script } = fingerprints.generateContextFingerprint({
				os: "macos",
				cpu_arch: "arm",
			});
			expect(archOf(init_script, "mac")).toBe("arm");
		}
	});

	it("an x86 browser gives a macOS context an Intel Mac", () => {
		for (let i = 0; i < DRAWS; i++) {
			const { init_script } = fingerprints.generateContextFingerprint({
				os: "macos",
				cpu_arch: "x86",
			});
			expect(archOf(init_script, "mac")).toBe("x86");
		}
	});

	it.each([
		"x86",
		"arm",
	])("a context with no os draws one an %s browser runs", (arch) => {
		for (let i = 0; i < DRAWS; i++) {
			const { init_script } = fingerprints.generateContextFingerprint({
				cpu_arch: arch,
			});
			expect(archOf(init_script, osOf(init_script))).toBe(arch);
		}
	});

	it("a webgl_config claiming another CPU throws", () => {
		expect(() =>
			fingerprints.generateContextFingerprint({
				os: "macos",
				webgl_config: APPLE_GPU,
				cpu_arch: "x86",
			}),
		).toThrow("computes as an x86 CPU");
	});
});

describe("the launch's architecture", () => {
	it.each([
		[{ "general.cpu_identity": 3 }, "arm"],
		[{ "general.cpu_identity": 1 }, "x86"],
		[{ "general.cpu_identity": 2 }, "x86"],
		[{ "general.cpu_identity": 0 }, null],
		[{}, null],
	])("is read from %j", (prefs, arch) => {
		expect(utils.launchCpuArch({ firefoxUserPrefs: prefs })).toBe(arch);
	});
});
