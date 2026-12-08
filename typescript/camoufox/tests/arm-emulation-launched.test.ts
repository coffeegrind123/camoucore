/**
 * Whether the ARM64 emulation is fast is read from the binary the launch
 * starts, not the installed default: with none installed, reading that one
 * downloaded the latest release. Twin of test_cpu.py's
 * test_the_launched_build_says_whether_its_arm_emulation_is_fast.
 */
import { afterEach, expect, it } from "vitest";
import {
	BUNDLE_EXE,
	quietly,
	restoreDeps,
	stubHost,
	utils,
} from "./launch-host.js";

const deps = utils.utilsDeps;

afterEach(() => restoreDeps());

it("reads the launched build", async () => {
	stubHost();
	const asked: unknown[] = [];
	deps.armEmulationFast = (executablePath) => {
		asked.push(executablePath);
		return false;
	};
	for (let i = 0; i < 6 && !asked.length; i++) {
		await quietly(() =>
			utils.launchOptions({
				os: "macos",
				headless: true,
				i_know_what_im_doing: true,
			}),
		);
	}
	expect(asked.length).toBeGreaterThan(0);
	expect(new Set(asked)).toEqual(new Set([BUNDLE_EXE]));
});
