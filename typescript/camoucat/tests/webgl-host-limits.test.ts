/**
 * An identity claims only WebGL limits and extensions the host's WebGL honours
 * (camoucore#12). Twin of python/camoucat/tests/test_webgl_host_limits.py,
 * reading its fixtures: what the host probe read from Firefox 159 under Xvfb
 * (2026-12-01) on Mesa llvmpipe (LLVM 20.1.2), and on Mesa's d3d12 driver over
 * WSL's GPU (an RTX 4090).
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { firefox } from "playwright-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	configOf,
	HOME,
	quietly,
	restoreDeps,
	stubHost,
	utils,
	warnings,
} from "./launch-host.js";

const { generateContextFingerprint, isSoftwareRenderer } = await import(
	"../src/fingerprints.js"
);
const { hostWebgl, PROBE_IDENTITY, readHostScript } = await import(
	"../src/host_rendering.js"
);
const {
	HOST_LIMITS,
	HostRefusesDevice,
	firefoxGpus,
	recordedDevices,
	refusedLimits,
	sampleWebglForScreen,
	webglForGpu,
	withHostLimits,
} = await import("../src/webgl.js");
type HostWebGl = import("../src/webgl.js").HostWebGl;
// Imported after launch-host, which has to set the cache directory first.
const { MODEL } = await import("./fpgen-setup.js");

const DATA = path.resolve(
	path.dirname(fileURLToPath(import.meta.url)),
	"../../../python/camoucat/tests/data",
);
const read = (name: string): HostWebGl =>
	JSON.parse(fs.readFileSync(path.join(DATA, name), "utf8"));
const LLVMPIPE = read("host-webgl-llvmpipe.json");
const D3D12_WSL = read("host-webgl-d3d12-wsl.json");
const GTX_980: [string, string] = [
	"NVIDIA Corporation",
	"NVIDIA GeForce GTX 980, or similar",
];
const LLVMPIPE_GPU: [string, string] = ["Mesa", "llvmpipe, or similar"];
const deps = utils.utilsDeps;

afterEach(() => {
	restoreDeps();
	vi.restoreAllMocks();
});

/** A host whose limits are exactly one recorded device's: that device fits. */
function only(host: HostWebGl, fits: Record<string, any>): HostWebGl {
	const out: HostWebGl = JSON.parse(JSON.stringify(host));
	for (const ctx of ["webGl", "webGl2"]) {
		const parameters = fits[`${ctx}:parameters`];
		const reading = out[ctx];
		if (!reading || !parameters || !Object.keys(parameters).length) continue;
		for (const [pname, value] of Object.entries(parameters)) {
			if (HOST_LIMITS.has(Number(pname)))
				reading.parameters[pname] = Number(value);
		}
		reading.supportedExtensions = [...fits[`${ctx}:supportedExtensions`]];
	}
	return out;
}

function firstHardware(os: string): Record<string, any> {
	for (const [v, r] of [...firefoxGpus(os)].sort()) {
		if (isSoftwareRenderer(r)) continue;
		return recordedDevices(os, v, r)[0];
	}
	throw new Error(`no ${os} hardware device`);
}

describe.skipIf(!MODEL.ok)("refusedLimits", () => {
	it("the GTX 980 claims what llvmpipe refuses", () => {
		const refused = recordedDevices("lin", ...GTX_980)
			.flatMap((device) => refusedLimits(device, LLVMPIPE))
			.join(" ");
		for (const limit of [
			"MAX_TEXTURE_SIZE 32768 > 16384",
			"MAX_3D_TEXTURE_SIZE 16384 > 2048",
			"MAX_SAMPLES 32 > 4",
		])
			expect(refused).toContain(limit);
	});

	it("the host's own GPU was recorded on another driver", () => {
		const refusals = recordedDevices("lin", ...LLVMPIPE_GPU).map((d) =>
			refusedLimits(d, LLVMPIPE),
		);
		expect(refusals.every((r) => r.length > 0)).toBe(true);
		expect(refusals.some((r) => r.includes("webGl2 MAX_SAMPLES 8 > 4"))).toBe(
			true,
		);
	});

	it("withHostLimits claims the host's reading", () => {
		for (const device of recordedDevices("lin", ...LLVMPIPE_GPU)) {
			const claimed = withHostLimits(device, LLVMPIPE);
			expect(refusedLimits(claimed, LLVMPIPE)).toEqual([]);
			expect(claimed["webGl2:parameters"]["36183"]).toBe(4);
			expect(claimed["webGl:supportedExtensions"]).toEqual(
				LLVMPIPE.webGl?.supportedExtensions,
			);
		}
	});

	it("a smaller alignment than the host's is refused", () => {
		const device = {
			"webGl2:parameters": { "35380": 32 },
			"webGl:parameters": { "3379": 1 },
		};
		expect(refusedLimits(device, D3D12_WSL)).toEqual([
			"webGl2 UNIFORM_BUFFER_OFFSET_ALIGNMENT 32 < 256",
		]);
		expect(refusedLimits(device, LLVMPIPE)).toEqual([]);
	});

	it("a range wider than the host's is refused", () => {
		expect(
			refusedLimits({ "webGl:parameters": { "33901": [1, 2047] } }, LLVMPIPE),
		).toEqual(["webGl ALIASED_POINT_SIZE_RANGE [1, 2047] outside [1, 256]"]);
	});

	it("an extension the host lacks is refused", () => {
		const device = {
			"webGl:parameters": { "3379": 1 },
			"webGl:supportedExtensions": ["WEBGL_provoking_vertex"],
		};
		expect(refusedLimits(device, LLVMPIPE)).toEqual([
			"webGl WEBGL_provoking_vertex",
		]);
	});

	it("a context the host cannot make is refused", () => {
		expect(
			refusedLimits(
				{ "webGl2:parameters": { "3379": 1 } },
				{ webGl: LLVMPIPE.webGl, webGl2: null },
			),
		).toEqual(["webGl2 context"]);
	});
});

describe.skipIf(!MODEL.ok)("the draw", () => {
	it("a named GPU the host refuses throws with what it refuses", () => {
		let caught: unknown;
		try {
			webglForGpu("lin", ...GTX_980, undefined, LLVMPIPE);
		} catch (error) {
			caught = error;
		}
		expect(caught).toBeInstanceOf(HostRefusesDevice);
		expect(
			(caught as InstanceType<typeof HostRefusesDevice>).refused.length,
		).toBeGreaterThan(0);
		expect(String(caught)).toContain("GeForce GTX 980");
	});

	it("a host that honours everything draws as without one", () => {
		const roomy: HostWebGl = {};
		for (const ctx of ["webGl", "webGl2"]) {
			const parameters: Record<string, any> = {};
			for (const [pname, [, bound]] of HOST_LIMITS) {
				parameters[pname] =
					bound === "range"
						? [0, 1e9]
						: bound === "min"
							? pname === 0x8904
								? -1e9
								: 1
							: pname === 0x0d3a
								? [1e12, 1e12]
								: 1e12;
			}
			const extensions = new Set<string>();
			for (const os of ["lin", "win", "mac"])
				for (const [v, r] of firefoxGpus(os))
					for (const d of recordedDevices(os, v, r))
						for (const e of d[`${ctx}:supportedExtensions`] ?? [])
							extensions.add(e);
			roomy[ctx] = { parameters, supportedExtensions: [...extensions] };
		}
		for (let seed = 0; seed < 8; seed++) {
			expect(webglForGpu("lin", ...GTX_980, seed, roomy)).toEqual(
				webglForGpu("lin", ...GTX_980, seed),
			);
			for (const os of ["lin", "win", "mac"])
				expect(
					sampleWebglForScreen(os, 1920, 1080, seed, null, null, null, roomy),
				).toEqual(sampleWebglForScreen(os, 1920, 1080, seed));
		}
	}, 180_000);

	it("a drawn GPU is one with a device the host honours", () => {
		const host = only(LLVMPIPE, firstHardware("lin"));
		for (let seed = 0; seed < 30; seed++) {
			const config = sampleWebglForScreen(
				"lin",
				1920,
				1080,
				seed,
				null,
				null,
				null,
				host,
			);
			delete config.webGl2Enabled;
			expect(refusedLimits(config, host)).toEqual([]);
		}
	});

	it("llvmpipe draws the one Linux device it honours", () => {
		for (let seed = 0; seed < 20; seed++) {
			const config = sampleWebglForScreen(
				"lin",
				1920,
				1080,
				seed,
				null,
				null,
				null,
				LLVMPIPE,
			);
			expect(config["webGl:renderer"]).toBe("Intel(R) HD Graphics, or similar");
		}
	});

	it("a draw nothing fits throws", () => {
		for (const os of ["lin", "win", "mac"])
			expect(() =>
				sampleWebglForScreen(os, 1920, 1080, 1, null, null, null, D3D12_WSL),
			).toThrow(HostRefusesDevice);
	});
});

async function launch(opts: Record<string, any>) {
	const options = await quietly(() =>
		utils.launchOptions({ env: { HOME }, canvas_noise: null, ...opts }),
	);
	return configOf(options);
}

function onLlvmpipe(): Array<unknown> {
	const probes: unknown[] = [];
	stubHost();
	deps.hostOsKey = () => "lin";
	deps.hostGpu = async () => LLVMPIPE_GPU;
	deps.hostWebgl = async (...args) => {
		probes.push(args);
		return LLVMPIPE;
	};
	return probes;
}

describe.skipIf(!MODEL.ok)(
	"launchOptions on a Linux host rendering on llvmpipe",
	() => {
		it("a GPU named on the host's OS that it refuses throws", async () => {
			onLlvmpipe();
			await expect(
				launch({
					os: "linux",
					webgl_config: GTX_980,
					i_know_what_im_doing: false,
				}),
			).rejects.toThrow(/MAX_TEXTURE_SIZE/);
		});

		it("i_know_what_im_doing keeps the named GPU", async () => {
			onLlvmpipe();
			const config = await launch({
				os: "linux",
				webgl_config: GTX_980,
				i_know_what_im_doing: true,
			});
			expect(config["webGl:renderer"]).toBe(GTX_980[1]);
		});

		it("another OS warns and keeps its draw", async () => {
			onLlvmpipe();
			const { result, warnings: caught } = await warnings.recordWarnings(() =>
				// Not launch(): its quietly() records the warnings itself.
				utils.launchOptions({
					env: { HOME },
					canvas_noise: null,
					os: "windows",
					i_know_what_im_doing: false,
				}),
			);
			const refusals = caught.filter((w) => w.message.includes("honours none"));
			expect(refusals.length).toBe(1);
			expect(refusals[0].message).toContain("WEBGL_provoking_vertex");
			expect(configOf(result ?? {})["webGl:renderer"]).toBeTruthy();
		});

		it("the host's own GPU claims its limits", async () => {
			onLlvmpipe();
			const config = await launch({ os: "linux", i_know_what_im_doing: false });
			expect(config["webGl:renderer"]).toBe(LLVMPIPE_GPU[1]);
			expect(refusedLimits(config, LLVMPIPE)).toEqual([]);
		});

		it("WebGL off does not read the limits", async () => {
			const probes = onLlvmpipe();
			await launch({
				os: "windows",
				block_webgl: true,
				i_know_what_im_doing: true,
			});
			expect(probes).toEqual([]);
		});
	},
);

describe.skipIf(!MODEL.ok)("a context", () => {
	it("draws a device the host honours", () => {
		const host = only(LLVMPIPE, firstHardware("win"));
		for (let i = 0; i < 10; i++) {
			const fp = generateContextFingerprint({
				os: "windows",
				host_webgl: host,
			});
			expect(refusedLimits(fp.config, host)).toEqual([]);
		}
	});

	it("on the host's GPU claims its limits", () => {
		const fp = generateContextFingerprint({
			os: "linux",
			webgl_config: LLVMPIPE_GPU,
			host_webgl: LLVMPIPE,
		});
		expect(fp.config["webGl2:parameters"]["36183"]).toBe(4);
		expect(refusedLimits(fp.config, LLVMPIPE)).toEqual([]);
	});

	it("warns when nothing fits", async () => {
		const { warnings: caught } = await warnings.recordWarnings(async () =>
			generateContextFingerprint({ os: "windows", host_webgl: LLVMPIPE }),
		);
		expect(caught.some((w) => w.message.includes("honours none"))).toBe(true);
	});
});

/** hostWebgl on a build shipping `capabilities` (null: none), the probe reading llvmpipe. */
async function probeBuild(
	capabilities: string | null,
): Promise<HostWebGl | null> {
	const dir = fs.mkdtempSync(path.join(HOME, "emulated-"));
	const binary = path.join(dir, "camoufox-bin");
	fs.writeFileSync(binary, "");
	if (capabilities !== null)
		fs.writeFileSync(path.join(dir, "capabilities.json"), capabilities);
	vi.spyOn(firefox, "launch").mockResolvedValue({
		newPage: async () => ({
			setContent: async () => undefined,
			addScriptTag: async () => undefined,
			evaluate: async () => JSON.stringify({ gpu: null, webgl: LLVMPIPE }),
		}),
		close: async () => undefined,
	} as any);
	return hostWebgl(binary, true, {}, {});
}

describe("a build that emulates a limit above the host", () => {
	const gtx980Refusals = (host: HostWebGl) =>
		recordedDevices("lin", ...GTX_980).flatMap((d: any) =>
			refusedLimits(d, host),
		);

	it("does not refuse it", () => {
		const host = JSON.parse(JSON.stringify(LLVMPIPE));
		host.webGl2.emulatedAboveHost = ["MAX_SAMPLES"];
		const refused = gtx980Refusals(host).join(" ");
		expect(refused).not.toContain("MAX_SAMPLES");
		expect(refused).toContain("MAX_TEXTURE_SIZE 32768 > 16384");
	});

	it("refuses it without the tag", () => {
		expect(
			gtx980Refusals(LLVMPIPE).some((r: string) => r.includes("MAX_SAMPLES")),
		).toBe(true);
	});

	it("keeps the host's own reading in the host GPU's claim", () => {
		const host = JSON.parse(JSON.stringify(LLVMPIPE));
		host.webGl2.emulatedAboveHost = ["MAX_SAMPLES"];
		const claimed = withHostLimits(
			webglForGpu("lin", ...LLVMPIPE_GPU, 0),
			host,
		);
		expect(claimed["webGl2:parameters"][String(0x8d57)]).toEqual(
			(LLVMPIPE.webGl2 as any).parameters[String(0x8d57)],
		);
		const text = JSON.stringify(claimed, (_, v) =>
			typeof v === "bigint" ? String(v) : v,
		);
		expect(text).not.toContain("emulatedAboveHost");
	});
});

describe("the probe", () => {
	it("launches claiming Windows", async () => {
		// So the reading shows the provoking vertex camoucat-pro-free exposes to a
		// Windows or macOS identity; no WebGL table, so no limit is clamped.
		const launch = vi.spyOn(firefox, "launch").mockResolvedValue({
			newPage: async () => ({
				setContent: async () => undefined,
				addScriptTag: async () => undefined,
				evaluate: async () => JSON.stringify({ gpu: null, webgl: null }),
			}),
			close: async () => undefined,
		} as any);
		await hostWebgl(
			"/nonexistent/probe-claims-windows",
			true,
			{ DISPLAY: ":1" },
			{},
		);
		expect(launch.mock.calls[0][0]?.env).toEqual({
			DISPLAY: ":1",
			CAMOU_CONFIG_1: '{"navigator.platform": "Win32"}',
		});
		expect(PROBE_IDENTITY).toEqual({
			CAMOU_CONFIG_1: '{"navigator.platform": "Win32"}',
		});
	});

	it("tags the limits the build answers above the host", async () => {
		const reading = await probeBuild(
			'{"armEmulation": "fast", "webglEmulatedLimits": ["MAX_SAMPLES"]}',
		);
		for (const ctx of ["webGl", "webGl2"]) {
			expect((reading?.[ctx] as any).emulatedAboveHost).toEqual([
				"MAX_SAMPLES",
			]);
			expect(reading?.[ctx]?.parameters).toEqual(LLVMPIPE[ctx]?.parameters);
		}
		expect("emulatedAboveHost" in (LLVMPIPE.webGl2 as any)).toBe(false);
	});

	for (const capabilities of [
		null,
		"{}",
		'{"webglEmulatedLimits": "MAX_SAMPLES"}',
		"[]",
		'{"webglEmulatedLimits": ["NOT_A_LIMIT"]}',
	]) {
		it(`a build saying ${capabilities} emulates nothing`, async () => {
			expect(await probeBuild(capabilities)).toEqual(LLVMPIPE);
		});
	}

	it("reads every checked limit", () => {
		const listed = JSON.parse(
			readHostScript().split("const pnames = ")[1].split(";")[0],
		);
		expect(listed).toEqual([...HOST_LIMITS.keys()].sort((a, b) => a - b));
	});
});

/** `host` as read on camoucat-pro-free's bundled llvmpipe: a 32768 viewport,
 * 8191-pixel points, 128 transform feedback components, and one extension the
 * system driver lacks. */
function bundled(host: HostWebGl): HostWebGl {
	const out = JSON.parse(JSON.stringify(host));
	for (const [ctx, reading] of Object.entries<any>(out)) {
		Object.assign(reading.parameters, {
			"3386": [32768, 32768],
			"33901": [1, 8191],
		});
		if (ctx === "webGl2")
			Object.assign(reading.parameters, { "35978": 128, "35979": 128 });
		reading.supportedExtensions = [
			...reading.supportedExtensions,
			"EXT_bundle_only",
		].sort();
	}
	return out;
}

/** `host` as hostWebglAsStock reads it on the bundled llvmpipe. */
function withStock(host: HostWebGl, stock: HostWebGl | null): HostWebGl {
	return Object.fromEntries(
		Object.entries(host).map(([ctx, reading]) => [
			ctx,
			reading ? { ...reading, stock: stock?.[ctx] ?? null } : reading,
		]),
	);
}

describe("on the bundled llvmpipe", () => {
	// An identity claiming the host's llvmpipe claims what stock Firefox reads
	// on this machine, its own driver's limits: no stock llvmpipe reports a
	// 32768 viewport or 128 components.
	const device = () =>
		structuredClone(recordedDevices("lin", ...LLVMPIPE_GPU)[0]);

	it("claims the host driver's reading", () => {
		const claimed = withHostLimits(
			device(),
			withStock(bundled(LLVMPIPE), LLVMPIPE),
		);
		expect(claimed["webGl2:parameters"]["3386"]).toEqual([16384, 16384]);
		expect(claimed["webGl2:parameters"]["33901"]).toEqual([1, 256]);
		expect(claimed["webGl2:parameters"]["35978"]).toBe(64);
		expect(claimed["webGl2:supportedExtensions"]).toEqual(
			LLVMPIPE.webGl2?.supportedExtensions,
		);
		expect(refusedLimits(claimed, bundled(LLVMPIPE))).toEqual([]);
	});

	it("claims the bundle's limit where the host driver's is past it", () => {
		const stock = JSON.parse(JSON.stringify(LLVMPIPE));
		stock.webGl2.parameters["36347"] = 8192;
		stock.webGl2.parameters["33901"] = [0.5, 256];
		stock.webGl2.supportedExtensions.push("EXT_driver_only");
		const claimed = withHostLimits(
			device(),
			withStock(bundled(LLVMPIPE), stock),
		);
		expect(claimed["webGl2:parameters"]["36347"]).toBe(4096);
		expect(claimed["webGl2:parameters"]["33901"]).toEqual([1, 256]);
		expect(claimed["webGl2:supportedExtensions"]).not.toContain(
			"EXT_driver_only",
		);
		expect(refusedLimits(claimed, bundled(LLVMPIPE))).toEqual([]);
	});

	it("claims the recorded device within the bundle without a host driver", () => {
		const recorded = device();
		const claimed = withHostLimits(
			device(),
			withStock(bundled(LLVMPIPE), null),
		);
		expect(claimed["webGl2:parameters"]["3386"]).toEqual(
			recorded["webGl2:parameters"]["3386"],
		);
		expect(claimed["webGl2:parameters"]["35978"]).toBe(
			recorded["webGl2:parameters"]["35978"],
		);
		expect(refusedLimits(claimed, bundled(LLVMPIPE))).toEqual([]);
	});

	it("the launch and its contexts claim the host driver's reading", async () => {
		const lib = path.join(HOME, "mesa-stock", "lib");
		const dri = path.join(lib, "dri");
		const reads: unknown[] = [];
		stubHost();
		deps.hostOsKey = () => "lin";
		deps.bundledSoftwareGl = () => [lib, dri];
		deps.hostGpu = async () => LLVMPIPE_GPU;
		deps.hostWebgl = async (_p, _h, env: Record<string, any>) => {
			reads.push(env.LIBGL_DRIVERS_PATH);
			return env.LIBGL_DRIVERS_PATH === dri ? bundled(LLVMPIPE) : LLVMPIPE;
		};
		const options = await quietly(() =>
			utils.launchOptions({
				os: "linux",
				headless: true,
				i_know_what_im_doing: true,
			}),
		);
		const config = configOf(options);
		expect(options.env.LIBGL_DRIVERS_PATH).toBe(dri);
		expect(config["webGl2:parameters"]["3386"]).toEqual([16384, 16384]);
		expect(config["webGl2:parameters"]["35978"]).toBe(64);
		expect(reads).toContain(undefined);
		expect(reads).toContain(dri);
		const contextLimits = await utils.launchHostWebgl(options)?.();
		expect(contextLimits?.webGl2?.stock).toEqual(LLVMPIPE.webGl2);
	});
});
