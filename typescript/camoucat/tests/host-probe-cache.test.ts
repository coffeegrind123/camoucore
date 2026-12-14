/**
 * The host probe's reading outlives the process on Linux, until the build or
 * the host's GL stack changes.
 * Twin of python/camoucat/tests/test_host_probe_cache.py.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { firefox } from "playwright-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type HostRendering = typeof import("../src/host_rendering.js");

const GPU = ["Mesa", "llvmpipe, or similar"];

let hr: HostRendering;
let root: string;
let cache: string;
let exe: string;
let launches: number;
let platform: NodeJS.Platform;
let now: number | null;
let host: Record<string, unknown> | null;

/** A new process: the module, and its in-memory readings, loaded afresh. */
async function newProcess(): Promise<void> {
	vi.resetModules();
	hr = await import("../src/host_rendering.js");
	hr.hostProbeDeps.platform = () => platform;
	const realNow = hr.hostProbeDeps.now;
	hr.hostProbeDeps.now = () => (now === null ? realNow() : now);
	const realHost = hr.hostProbeDeps.hostGlFingerprint;
	hr.hostProbeDeps.hostGlFingerprint = () =>
		host === null ? realHost() : { ...host };
}

function probe(env: Record<string, string> = {}): Promise<unknown> {
	return hr.hostGpu(exe, true, env, {}, false);
}

beforeEach(async () => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "probe-cache-test-"));
	cache = path.join(root, "cache");
	process.env.CAMOUCAT_HOST_PROBE_CACHE = cache;
	const build = path.join(root, "build");
	fs.mkdirSync(build);
	exe = path.join(build, "camoufox-bin");
	fs.writeFileSync(exe, "\x7fELF");
	fs.writeFileSync(path.join(build, "application.ini"), "[App]\nBuildID=1\n");
	fs.writeFileSync(path.join(build, "capabilities.json"), "{}");
	platform = "linux";
	now = null;
	host = null;
	launches = 0;
	// A browser whose probe page answers with GPU.
	vi.spyOn(firefox, "launch").mockImplementation((async () => {
		launches++;
		return {
			newPage: async () => ({
				setContent: async () => undefined,
				addScriptTag: async () => undefined,
				evaluate: async () => JSON.stringify({ gpu: GPU, webgl: null }),
			}),
			close: async () => undefined,
		};
	}) as any);
	await newProcess();
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(root, { recursive: true, force: true });
});

describe("the saved host probe", () => {
	it("answers a new process", async () => {
		expect(await probe()).toEqual(GPU);
		await newProcess();
		expect(await probe()).toEqual(GPU);
		expect(launches).toBe(1);
	});

	it("is saved per key", async () => {
		const bundle = { LD_LIBRARY_PATH: path.join(root, "build", "mesa", "lib") };
		for (let i = 0; i < 2; i++) {
			await newProcess();
			await probe();
			await probe(bundle);
		}
		expect(launches).toBe(2);
	});

	it("is saved per headless render node", async () => {
		// A headless launch draws on the card CAMOU_HEADLESS_RENDER_NODE names:
		// a saved reading keyed without it answered for the other card.
		const nodes = [128, 129].map((n) => ({
			CAMOU_HEADLESS_RENDER_NODE: `/dev/dri/renderD${n}`,
		}));
		for (let i = 0; i < 2; i++) {
			await newProcess();
			for (const node of nodes) await probe(node);
		}
		expect(launches).toBe(2);
	});

	it("is probed again for a changed build", async () => {
		await probe();
		await newProcess();
		fs.writeFileSync(exe, "\x7fELF, rebuilt");
		await probe();
		expect(launches).toBe(2);
	});

	it("is probed again for a changed bundled driver", async () => {
		const lib = path.join(root, "build", "mesa", "lib");
		fs.mkdirSync(path.join(lib, "dri"), { recursive: true });
		fs.writeFileSync(path.join(lib, "libEGL.so.1"), "one");
		fs.writeFileSync(path.join(lib, "dri", "libdril_dri.so"), "one");
		const env = {
			LD_LIBRARY_PATH: lib,
			LIBGL_DRIVERS_PATH: path.join(lib, "dri"),
		};
		await probe(env);
		await newProcess();
		fs.writeFileSync(path.join(lib, "dri", "libdril_dri.so"), "two, longer");
		await probe(env);
		expect(launches).toBe(2);
	});

	it("is probed again for a changed host GL stack", async () => {
		host = { boot: "a" };
		await probe();
		await newProcess();
		await probe();
		expect(launches).toBe(1);
		host = { boot: "b" };
		await newProcess();
		await probe();
		expect(launches).toBe(2);
	});

	it("fingerprints the host's GL stack", () => {
		expect(Object.keys(hr.hostGlFingerprint()).sort()).toEqual([
			"boot",
			"dri",
			"gl",
			"kernel",
			"ldcache",
			"nvidia",
		]);
	});

	it("is probed again after a day", async () => {
		now = 1_000_000_000;
		await probe();
		now += hr.PROBE_CACHE_TTL_MS - 1;
		await newProcess();
		await probe();
		expect(launches).toBe(1);
		now += 2;
		await newProcess();
		await probe();
		expect(launches).toBe(2);
	});

	it("is probed again when the entry is unreadable", async () => {
		await probe();
		const [entry] = fs.readdirSync(cache);
		fs.writeFileSync(path.join(cache, entry), "{not json");
		await newProcess();
		expect(await probe()).toEqual(GPU);
		expect(launches).toBe(2);
	});

	it("saves nothing for a failed probe", async () => {
		vi.restoreAllMocks();
		vi.spyOn(firefox, "launch").mockRejectedValue(new Error("no display"));
		await expect(probe()).rejects.toThrow("no display");
		expect(fs.existsSync(cache) ? fs.readdirSync(cache) : []).toEqual([]);
	});

	it("still launches with an unwritable cache", async () => {
		const blocker = path.join(root, "file");
		fs.writeFileSync(blocker, "");
		process.env.CAMOUCAT_HOST_PROBE_CACHE = path.join(blocker, "cache");
		expect(await probe()).toEqual(GPU);
	});

	it("keeps readings in memory only with 0", async () => {
		process.env.CAMOUCAT_HOST_PROBE_CACHE = "0";
		await probe();
		await newProcess();
		await probe();
		expect(launches).toBe(2);
	});

	it.each([
		"win32",
		"darwin",
	] as const)("keeps readings in memory only on %s", async (other) => {
		platform = other;
		await newProcess();
		await probe();
		await newProcess();
		await probe();
		expect(launches).toBe(2);
		expect(fs.existsSync(cache)).toBe(false);
	});
	it("finds the reading under a variable that cannot choose the device", async () => {
		// systemd gives every service start its own INVOCATION_ID.
		await probe({ DISPLAY: ":99", INVOCATION_ID: "1" });
		await newProcess();
		await probe({ DISPLAY: ":99", INVOCATION_ID: "2" });
		expect(launches).toBe(1);
	});

	it.each([
		"DISPLAY",
		"LD_LIBRARY_PATH",
		"GALLIUM_DRIVER",
		"__GLX_VENDOR_LIBRARY_NAME",
		"MOZ_ENABLE_WAYLAND",
	])("is probed again when %s changes", async (name) => {
		await probe({ [name]: "a" });
		await newProcess();
		await probe({ [name]: "b" });
		expect(launches).toBe(2);
	});

	it("saves no other environment value", async () => {
		await probe({ DISPLAY: ":99", PROXY_PASSWORD: "hunter2" });
		const [entry] = fs.readdirSync(cache);
		const saved = fs.readFileSync(path.join(cache, entry), "utf-8");
		expect(saved).toContain(":99");
		expect(saved).not.toContain("hunter2");
		expect(saved).not.toContain("PROXY_PASSWORD");
	});
});
