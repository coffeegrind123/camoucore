/**
 * A build's bundled llvmpipe renders WebGL on a host that renders in
 * software. Twin of python/camoufox/tests/test_bundled_software_gl.py.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HOME, quietly, restoreDeps, stubHost, utils } from "./launch-host.js";

const deps = utils.utilsDeps;
const LLVMPIPE: [string, string] = ["Mesa", "llvmpipe, or similar"];
const SOFTPIPE: [string, string] = ["Mesa", "softpipe, or similar"];
const GTX_980: [string, string] = [
	"NVIDIA Corporation",
	"NVIDIA GeForce GTX 980, or similar",
];
const CAPABILITIES =
	'{"armEmulation": "fast", "softwareGl": {"lib": "mesa/lib", "dri": "mesa/lib/dri"}}';

afterEach(() => restoreDeps());

function build(
	capabilities: string | null = CAPABILITIES,
	libegl = true,
): string {
	const dir = fs.mkdtempSync(path.join(HOME, "swgl-"));
	const binary = path.join(dir, "camoufox-bin");
	fs.writeFileSync(binary, "");
	if (capabilities !== null)
		fs.writeFileSync(path.join(dir, "capabilities.json"), capabilities);
	if (libegl) {
		fs.mkdirSync(path.join(dir, "mesa", "lib", "dri"), { recursive: true });
		fs.writeFileSync(path.join(dir, "mesa", "lib", "libEGL.so.1"), "");
	}
	return binary;
}

describe("bundledSoftwareGl", () => {
	it("names the build's llvmpipe", () => {
		const binary = build();
		const dir = path.dirname(binary);
		expect(utils.bundledSoftwareGl(binary)).toEqual([
			path.join(dir, "mesa", "lib"),
			path.join(dir, "mesa", "lib", "dri"),
		]);
	});

	for (const capabilities of [
		null,
		"{}",
		'{"softwareGl": "mesa/lib"}',
		"[]",
		'{"softwareGl": {"lib": "mesa/lib"}}',
	]) {
		it(`is null for a build saying ${capabilities}`, () => {
			expect(utils.bundledSoftwareGl(build(capabilities))).toBeNull();
		});
	}

	it("is null when the named library is not there", () => {
		expect(utils.bundledSoftwareGl(build(CAPABILITIES, false))).toBeNull();
	});

	it("refuses a path outside the build", () => {
		const outside =
			'{"softwareGl": {"lib": "../../etc", "dri": "mesa/lib/dri"}}';
		expect(utils.bundledSoftwareGl(build(outside))).toBeNull();
	});
});

describe("withBundledSoftwareGl", () => {
	const envFor = async (
		gpu: [string, string] | null,
		{ os = "lin", env = {}, capabilities = CAPABILITIES } = {} as any,
	) => {
		const binary = build(capabilities);
		deps.hostOsKey = (() => os) as any;
		deps.hostGpu = async () => gpu;
		return {
			binary,
			env: await utils.withBundledSoftwareGl(binary, true, { ...env }, {}),
		};
	};

	// null: no WebGL at all, as on a host without a system GL driver (a runner
	// or container without Mesa). The bundle needs none, and a Windows or macOS
	// identity without WebGL is one no real machine has.
	for (const gpu of [LLVMPIPE, null]) {
		it(`loads the bundle on ${JSON.stringify(gpu)}`, async () => {
			const { binary, env } = await envFor(gpu, { env: { DISPLAY: ":1" } });
			const dir = path.dirname(binary);
			expect(env.LD_LIBRARY_PATH).toBe(path.join(dir, "mesa", "lib"));
			expect(env.LIBGL_DRIVERS_PATH).toBe(path.join(dir, "mesa", "lib", "dri"));
			expect(env.DISPLAY).toBe(":1");
		});
	}

	it("keeps the caller's library path after it", async () => {
		const { binary, env } = await envFor(LLVMPIPE, {
			env: { LD_LIBRARY_PATH: "/opt/mine" },
		});
		expect(env.LD_LIBRARY_PATH).toBe(
			`${path.join(path.dirname(binary), "mesa", "lib")}:/opt/mine`,
		);
	});

	for (const gpu of [GTX_980, SOFTPIPE]) {
		it(`keeps the host's driver on ${JSON.stringify(gpu)}`, async () => {
			const { env } = await envFor(gpu, { env: { DISPLAY: ":1" } });
			expect(env).toEqual({ DISPLAY: ":1" });
		});
	}

	it("changes nothing off Linux", async () => {
		expect((await envFor(LLVMPIPE, { os: "win" })).env).toEqual({});
	});

	it("changes nothing for a build without the bundle", async () => {
		expect((await envFor(LLVMPIPE, { capabilities: "{}" })).env).toEqual({});
	});
});

describe("launchOptions", () => {
	const launch = async (
		gpu: [string, string] | null,
		extra: Record<string, any> = {},
	) => {
		stubHost();
		const lib = path.join(HOME, "mesa-launch", "lib");
		const dri = path.join(lib, "dri");
		const seen: (string | undefined)[] = [];
		deps.hostOsKey = (() => "lin") as any;
		deps.bundledSoftwareGl = () => [lib, dri];
		deps.hostGpu = async () => gpu;
		deps.hostWebgl = async (
			_p: string,
			_h: boolean,
			env: Record<string, any>,
		) => {
			seen.push(env.LD_LIBRARY_PATH);
			return null;
		};
		const options = await quietly(() =>
			utils.launchOptions({
				os: "linux",
				headless: true,
				i_know_what_im_doing: true,
				...extra,
			}),
		);
		return { options, lib, dri, seen };
	};

	it("loads it on a llvmpipe host, and probes the limits on it", async () => {
		const { options, lib, dri, seen } = await launch(LLVMPIPE);
		expect(String(options.env.LD_LIBRARY_PATH).split(":")[0]).toBe(lib);
		expect(options.env.LIBGL_DRIVERS_PATH).toBe(dri);
		expect(seen.length).toBeGreaterThan(0);
		for (const p of seen) expect(String(p).split(":")[0]).toBe(lib);
	});

	it("loads it on a host without WebGL", async () => {
		const { options, lib, dri } = await launch(null);
		expect(String(options.env.LD_LIBRARY_PATH).split(":")[0]).toBe(lib);
		expect(options.env.LIBGL_DRIVERS_PATH).toBe(dri);
	});

	it("keeps a GPU host's own driver", async () => {
		const { options, lib } = await launch(GTX_980);
		expect(String(options.env.LD_LIBRARY_PATH ?? "")).not.toContain(lib);
		expect(options.env.LIBGL_DRIVERS_PATH).toBeUndefined();
	});

	it("keeps the host's driver with WebGL off", async () => {
		const { options, lib } = await launch(LLVMPIPE, { block_webgl: true });
		expect(String(options.env.LD_LIBRARY_PATH ?? "")).not.toContain(lib);
	});
});
