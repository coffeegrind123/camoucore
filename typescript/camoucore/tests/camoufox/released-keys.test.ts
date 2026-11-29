/**
 * The launcher writes only config keys the camoufox-free browser reads. Twin
 * of test_no_launch_writes_a_key_the_browser_lacks in
 * python/camoucore/tests/camoufox/test_removed_config_keys.py.
 *
 * Real draws on every host, validated strictly (CAMOUFOX_STRICT_CONFIG)
 * against the fixture bundle's properties.json, which is the browser's own
 * (launch-host.ts): a writer for any other key throws UnknownProperty.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { quietly, restoreDeps, stubHost, utils } from "./launch-host.js";

const { MODEL } = await import("./fpgen-setup.js");

// The keys the launcher wrote that the camoufox-free browser does not read
// (absent from its properties.json).
const UNREAD_KEYS = [
	"AudioContext:outputLatencyDelayMs",
	"fonts:windowsAliasLoadMs",
	"fonts:windowsCmapLoadMs",
	"geolocation:systemPermission",
	"mediaDevices:microphoneChannels",
	"mediaDevices:webcamMaxFrameRates",
	"mediaDevices:webcamMaxHeights",
	"mediaDevices:webcamMaxWidths",
	"webrtc:hostipv6",
];

const deps = utils.utilsDeps;
let strictBefore: string | undefined;
beforeAll(() => {
	strictBefore = process.env.CAMOUFOX_STRICT_CONFIG;
	process.env.CAMOUFOX_STRICT_CONFIG = "1";
});
afterAll(() => {
	if (strictBefore === undefined) delete process.env.CAMOUFOX_STRICT_CONFIG;
	else process.env.CAMOUFOX_STRICT_CONFIG = strictBefore;
});
afterEach(() => restoreDeps());

describe.skipIf(!MODEL.ok)("no launch writes a key the browser lacks", () => {
	for (const host of ["lin", "win", "mac"] as const) {
		for (const os of ["windows", "macos", "linux"]) {
			it(`a ${os} identity on a ${host} host`, async () => {
				stubHost();
				deps.hostOsKey = () => host;
				deps.addDefaultAddons = async () => undefined;
				deps.installedVerStr = () => "159.0.1-beta.35";
				let sent: Record<string, any> = {};
				deps.getEnvVars = ((config: Record<string, any>) => {
					sent = { ...config };
					return {};
				}) as any;
				for (let i = 0; i < 5; i++) {
					sent = {};
					await quietly(() =>
						utils.launchOptions({
							os,
							headless: true,
							i_know_what_im_doing: true,
						}),
					);
					expect(Object.keys(sent).length).toBeGreaterThan(0);
					expect(UNREAD_KEYS.filter((k) => k in sent)).toEqual([]);
				}
			});
		}
	}
});
