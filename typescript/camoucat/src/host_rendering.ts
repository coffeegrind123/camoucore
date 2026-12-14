/**
 * What this machine renders, and covering it when the identity claims another
 * machine. The twin of host_rendering.py.
 *
 * A page can draw a canvas or a WebGL scene and read the pixels back, and those
 * pixels come from the real OS, driver and GPU whatever the identity claims. On
 * the host's own OS the identity claims the GPU the host renders with, so the
 * pixels agree with it. An identity on another OS, or naming another GPU,
 * cannot agree, so its canvas readback is replaced with random data, as
 * privacy.resistFingerprinting does in LibreWolf, Tor Browser and Mullvad
 * Browser. Stock Firefox does not do that.
 * WebGPU hands the page the host's adapter, so the identity gets it only when it
 * claims the host's GPU.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { firefox } from "playwright-core";
import {
	probeTimeoutMessage,
	probeTimeoutMs,
} from "../../core/src/launcher/host_rendering.js";
import { isSoftwareRenderer } from "./fingerprints.js";
import { GPU_PREFS } from "./gpudisplay.js";
import { INSTALL_DIR, LAUNCHER_CONSTANTS } from "./paths.js";
import { buildFile } from "./pkgman.js";
import { PRODUCT } from "./product.js";
import { Bound, HOST_LIMITS, type HostWebGl } from "./webgl.js";

export const BASELINE_OVERRIDES_PREF =
	"privacy.baselineFingerprintingProtection.overrides";

// The canvas targets privacy.resistFingerprinting turns on, and only those:
// readback without the site's permission returns random data.
export const CANVAS_PLACEHOLDER_TARGETS = [
	"+CanvasImageExtractionPrompt",
	"+CanvasExtractionBeforeUserInputIsBlocked",
	"+CanvasExtractionFromThirdPartiesIsBlocked",
] as const;

// The downloadable blocklist's pref for WebGPU and its nsIGfxInfo statuses
// (widget/GfxInfoFeatureStatusDefs.inc). A blocked device resolves
// requestAdapter() to null, as on a machine whose GPU Firefox blocks.
export const WEBGPU_BLOCKLIST_PREF = "gfx.blacklist.webgpu";
export const FEATURE_STATUS_OK = 1;
export const FEATURE_BLOCKED_DEVICE = 4;

// GPUAdapter.limits of stock Firefox 152.0.4 on Windows (wgpu's D3D12 backend),
// measured 2026-09-24 on an RTX 4090. The same GPU driven from a Linux host
// reports 14 of them differently (maxBindingsPerBindGroup 1000000,
// minUniformBufferOffsetAlignment 32, ...), each one property read away;
// webgpu-limits-spoofing.patch reports these instead (webGpu:limits).
export const WINDOWS_WEBGPU_LIMITS: Readonly<Record<string, number>> =
	LAUNCHER_CONSTANTS.windowsWebGpuLimits;

// Firefox reports the renderer through SanitizeRenderer.cpp, which keeps a
// vendor only for strings it recognises: Mesa's d3d12 driver under WSL says
// "D3D12 (NVIDIA GeForce RTX 4090)", and Firefox reports "Generic Renderer"
// for it. With the pref off it reports the driver's own string.
export const SANITIZE_RENDERER_PREF = "webgl.sanitize-unmasked-renderer";

// The GPU vendors a renderer or vendor string can name, as Firefox reports them
// on each OS ("ANGLE (NVIDIA, ...)", "GeForce GTX 980, or similar", "Intel
// Inc.", "ATI Technologies Inc.") and as drivers do ("D3D12 (AMD Radeon RX
// 6800)", "Mesa Intel(R) UHD Graphics 620 (KBL GT2)").
const GPU_FAMILIES: Array<[string, RegExp]> = [
	["NVIDIA", /NVIDIA|GeForce|Quadro|nouveau/],
	["AMD", /\bAMD\b|\bATI\b|Radeon|FirePro|Advanced Micro Devices/],
	["Intel", /Intel/],
	["Apple", /\bApple\b/],
];

// What the launcher itself adds to the browser's environment; none of it
// changes which device Firefox renders on.
const LAUNCHER_ENV = ["CAMOU_", "FONTCONFIG_FILE"];
// Except the GPU a headless launch on Linux draws with (utils.startVirtualDisplay):
// without it the probe reads the software rasterizer, and the identity claims
// llvmpipe over the card's pixels.
const RENDER_NODE_ENV = "CAMOU_HEADLESS_RENDER_NODE";

/** A GPU as WEBGL_debug_renderer_info reports it: [vendor, renderer]. */
export type Gpu = [string, string];

/** Turn on the canvas placeholder, keeping any baseline overrides already set. */
export function addCanvasPlaceholder(prefs: Record<string, any>): void {
	const overrides = String(prefs[BASELINE_OVERRIDES_PREF] || "")
		.split(",")
		.filter(Boolean);
	prefs[BASELINE_OVERRIDES_PREF] = [
		...overrides,
		...CANVAS_PLACEHOLDER_TARGETS,
	].join(",");
}

export function hasCanvasPlaceholder(prefs: Record<string, any>): boolean {
	return String(prefs[BASELINE_OVERRIDES_PREF] || "").includes(
		CANVAS_PLACEHOLDER_TARGETS[0],
	);
}

/**
 * Expose navigator.gpu where Firefox on the claimed device has it, with the
 * host's adapter only when `gpu` is the host's hardware GPU, or when the
 * launch passes the host's GPU through (gpu_passthrough).
 *
 * Firefox enables WebGPU on Windows and on Apple Silicon Macs only
 * (dom.webgpu.enabled in StaticPrefList.yaml). Any other adapter would
 * contradict the claimed GPU, so requestAdapter() returns null, as Windows
 * Firefox does on the Microsoft Basic Render Driver. The status is written
 * either way, because a persistent profile saves it and the next startup
 * reads it. Prefs the caller set are kept.
 */
export function setWebgpu(
	prefs: Record<string, any>,
	targetOs: string,
	gpu: [string | undefined, string | undefined],
	host: Gpu | null,
	gpuPassthrough = false,
): void {
	// A key the caller set is kept even when its value is null, as Python's
	// setdefault keeps it.
	if (!("dom.webgpu.enabled" in prefs)) {
		prefs["dom.webgpu.enabled"] =
			targetOs === "win" || (targetOs === "mac" && gpu[0] === "Apple");
	}
	// The rest of the surface as the claimed OS's build has it, whichever host
	// runs the browser and whether or not an adapter is passed through: Firefox
	// 159 exposes navigator.gpu in service workers wherever WebGPU is on, and
	// GPUDevice.importExternalTexture on Windows and macOS only
	// (StaticPrefList.yaml). Off Windows a Windows identity lacked both.
	if (!("dom.webgpu.service-workers.enabled" in prefs)) {
		prefs["dom.webgpu.service-workers.enabled"] = Boolean(
			prefs["dom.webgpu.enabled"],
		);
	}
	if (!("dom.webgpu.external-texture.enabled" in prefs)) {
		prefs["dom.webgpu.external-texture.enabled"] =
			targetOs === "win" || targetOs === "mac";
	}
	if (prefs["dom.webgpu.enabled"] && !(WEBGPU_BLOCKLIST_PREF in prefs)) {
		const ownAdapter =
			gpuPassthrough ||
			(rendersOnHardware(host) && gpu[0] === host[0] && gpu[1] === host[1]);
		prefs[WEBGPU_BLOCKLIST_PREF] = ownAdapter
			? FEATURE_STATUS_OK
			: FEATURE_BLOCKED_DEVICE;
	}
}

/**
 * The probe's browser claims Windows: camoucat-pro-free exposes
 * WEBGL_provoking_vertex under a Windows or macOS identity wherever the GL
 * backs it (webgl-validate-claimed-limits.patch), and every recorded Windows and
 * macOS device lists it, so the reading has to show whether this host can. Only
 * the platform is claimed: no WebGL tables, so no limit is clamped, and the GPU
 * and limits read are the host's. host_rendering.py's PROBE_IDENTITY.
 */
export const PROBE_IDENTITY: Readonly<Record<string, string>> = {
	CAMOU_CONFIG_1: '{"navigator.platform": "Win32"}',
};

/** One probe launch's reading: the GPU, and what its WebGL honours. */
interface HostReading {
	gpu: Gpu | null;
	webgl: HostWebGl | null;
}

/** Per probe key, the reading and the two answers drawn from it, made once so
 * every caller of one key shares the same promises. */
interface Probe {
	gpu: Promise<Gpu | null>;
	webgl: Promise<HostWebGl | null>;
}

const probes = new Map<string, Probe>();

/**
 * Each probe is a browser launch (~4.5 s, and a host rendering in software is
 * probed twice: once to learn it is llvmpipe, once on the bundled llvmpipe),
 * so on Linux a reading is kept on disk for the next process. It is used only
 * while the build and the host's GL stack fingerprint the same
 * (probeFingerprint) and for at most a day. Elsewhere no cheap signal says the
 * GPU driver changed, and a stale reading would claim limits the host no
 * longer honours, so readings stay in memory. This variable names another
 * directory than the install directory's host-probe/, or 0 for memory only.
 * Twin of host_rendering.py's.
 */
export const PROBE_CACHE_ENV = PRODUCT.envVar("HOST_PROBE_CACHE");
export const PROBE_CACHE_TTL_MS = 24 * 3600 * 1000;
const PROBE_CACHE_VERSION = 1;
// The environment that can choose the device or driver Firefox renders on. A
// saved reading is keyed by these alone: the rest changes between processes
// for no reason of the GPU's (systemd's INVOCATION_ID differs on every service
// start), and may hold secrets that have no place on disk.
const GPU_ENV = [
	"DISPLAY",
	"WAYLAND_",
	"XDG_SESSION_TYPE",
	"XDG_RUNTIME_DIR",
	"LD_LIBRARY_PATH",
	"LD_PRELOAD",
	"LIBGL_",
	"GALLIUM_",
	"MESA_",
	"EGL_",
	"__GLX_",
	"__EGL_",
	"__GL_",
	"__NV_",
	"DRI_PRIME",
	"VK_",
	"MOZ_",
	"GDK_BACKEND",
	// The card a headless launch draws on (utils.ts, headless render node).
	RENDER_NODE_ENV,
];
// A system Mesa or NVIDIA driver is installed and updated here; installing a
// library rewrites ld.so.cache too. "*" is one path segment.
const SYSTEM_GL_DIRS = [
	"/usr/lib/*/dri",
	"/usr/lib64/dri",
	"/usr/lib/dri",
	"/usr/share/glvnd/egl_vendor.d",
	"/etc/glvnd/egl_vendor.d",
];

/** Injection points for tests. */
export const hostProbeDeps = {
	platform: (): NodeJS.Platform => process.platform,
	now: (): number => Date.now(),
	hostGlFingerprint: (): Record<string, unknown> => hostGlFingerprint(),
};

/**
 * Each environment that loads the build's bundled llvmpipe, and the one the
 * host's own driver renders under (utils.withBundledSoftwareGl), keyed as the
 * probe keys an environment: a context reads the launch's final one, which by
 * then holds the identity too.
 */
const hostDriverEnvs = new Map<
	string,
	Record<string, string | number | boolean>
>();

function envKey(env: Record<string, string | number | boolean>): string {
	return JSON.stringify(
		Object.entries(env)
			.filter(([key]) => !LAUNCHER_ENV.some((prefix) => key.startsWith(prefix)))
			.map(([key, value]) => [key, String(value)])
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
	);
}

/** Record that `bundled` loads the bundled llvmpipe in place of the host
 * driver `hostDriver` renders on. */
export function rememberHostDriverEnv(
	bundled: Record<string, string | number | boolean>,
	hostDriver: Record<string, string | number | boolean>,
): void {
	hostDriverEnvs.set(envKey(bundled), { ...hostDriver });
}

/** The environment the host's own driver renders under, when `env` loads the
 * bundled llvmpipe instead (rememberHostDriverEnv); null otherwise. */
export function hostDriverEnvOf(
	env: Record<string, string | number | boolean>,
): Record<string, string | number | boolean> | null {
	return hostDriverEnvs.get(envKey(env)) ?? null;
}

/**
 * Reads the GPU, and per context the limits webgl.HOST_LIMITS lists and the
 * extensions, into the page's own document as JSON. It runs as a page script:
 * ranges and viewport dims are typed arrays, which Juggler's isolated world
 * cannot read through Xrays ("Accessing TypedArray data over Xrays is slow,
 * and forbidden"). host_rendering.py's _READ_HOST.
 */
export function readHostScript(): string {
	const pnames = JSON.stringify([...HOST_LIMITS.keys()].sort((a, b) => a - b));
	return `(() => {
    const pnames = ${pnames};
    const read = (kind) => {
        const gl = document.createElement('canvas').getContext(kind);
        if (!gl) return null;
        const parameters = {};
        for (const pname of pnames) {
            const value = gl.getParameter(pname);
            gl.getError();
            if (typeof value === 'number') parameters[pname] = value;
            else if (value && typeof value.length === 'number') parameters[pname] = Array.from(value);
        }
        return {parameters, supportedExtensions: gl.getSupportedExtensions() || []};
    };
    const gl = document.createElement('canvas').getContext('webgl');
    const info = gl && gl.getExtension('WEBGL_debug_renderer_info');
    document.documentElement.dataset.camouHost = JSON.stringify({
        gpu: info
            ? [gl.getParameter(info.UNMASKED_VENDOR_WEBGL), gl.getParameter(info.UNMASKED_RENDERER_WEBGL)]
            : null,
        webgl: info ? {webGl: read('webgl'), webGl2: read('webgl2')} : null,
    });
})()`;
}

/**
 * A browser that cannot answer a WebGL probe must not hold the launch forever:
 * HOST_GPU_PROBE_TIMEOUT_MS, or CAMOUFOX_GPU_PROBE_TIMEOUT_S on a slow or
 * loaded machine.
 */
export { HOST_GPU_PROBE_TIMEOUT_MS } from "../../core/src/launcher/host_rendering.js";

function within<T>(
	promise: Promise<T>,
	timeoutMs: number,
	message: string,
): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
		timer.unref();
		promise.then(
			(value) => {
				clearTimeout(timer);
				resolve(value);
			},
			(error) => {
				clearTimeout(timer);
				reject(error);
			},
		);
	});
}

/**
 * The [vendor, renderer] this machine's Firefox reports, or null without WebGL.
 *
 * Read from the binary about to launch, with no identity applied, under the
 * same display and the same rendering prefs: headless, Xvfb, a GPU display and
 * a real display can each render on a different device. The strings are the
 * ones Firefox sanitizes itself, or with `raw` the driver's own renderer string
 * (SANITIZE_RENDERER_PREF).
 */
export function hostGpu(
	executablePath: string,
	headless: boolean,
	env: Record<string, string | number | boolean>,
	prefs: Record<string, any>,
	raw = false,
): Promise<Gpu | null> {
	return hostProbe(executablePath, headless, env, prefs, raw).gpu;
}

/**
 * What this machine's WebGL honours, per context ("webGl", "webGl2"): the
 * limits webgl.HOST_LIMITS lists as {parameters: {GLenum: value},
 * supportedExtensions: [...]}, or null for a context it cannot make. null
 * without WebGL.
 *
 * Read by the same launch as hostGpu, under the same display and rendering
 * prefs, and cached with it: a page's allocations and draws are validated
 * against these whatever the identity claims (webgl.refusedLimits).
 */
export function hostWebgl(
	executablePath: string,
	headless: boolean,
	env: Record<string, string | number | boolean>,
	prefs: Record<string, any>,
): Promise<HostWebGl | null> {
	const emulated = emulatedAboveHost(executablePath);
	return hostProbe(executablePath, headless, env, prefs, false).webgl.then(
		(reading) => {
			if (!reading || !emulated.length) return reading;
			return Object.fromEntries(
				Object.entries(reading).map(([ctx, onHost]) => [
					ctx,
					onHost ? { ...onHost, emulatedAboveHost: [...emulated] } : onHost,
				]),
			);
		},
	);
}

/**
 * The WebGL limits this build answers above the host as the claimed device
 * does, from "webglEmulatedLimits" in the capabilities.json it ships:
 * camoucat-pro-free's webgl-validate-emulated-limits.patch lists MAX_SAMPLES (a
 * request past the host's count is allocated at it and read back as the
 * claimed device's). A claim above the host there is no refusal
 * (webgl.refusedLimits). Only limits bounded from above count; a build
 * without the file emulates none.
 */
export function emulatedAboveHost(executablePath: string): string[] {
	let capabilities: unknown;
	try {
		capabilities = JSON.parse(
			fs.readFileSync(buildFile(executablePath, "capabilities.json"), "utf-8"),
		);
	} catch (e: any) {
		if (
			e?.code === "ENOENT" ||
			e?.code === "ENOTDIR" ||
			e instanceof SyntaxError
		)
			return [];
		throw e;
	}
	const names =
		capabilities &&
		typeof capabilities === "object" &&
		!Array.isArray(capabilities)
			? (capabilities as Record<string, unknown>).webglEmulatedLimits
			: undefined;
	if (!Array.isArray(names)) return [];
	const boundedAbove = new Set(
		[...HOST_LIMITS.values()]
			.filter(([, bound]) => bound === Bound.Max)
			.map(([name]) => name),
	);
	return names.filter((name): name is string => boundedAbove.has(name));
}

function hostProbe(
	executablePath: string,
	headless: boolean,
	env: Record<string, string | number | boolean>,
	prefs: Record<string, any>,
	raw: boolean,
): Probe {
	const hostEnv = Object.entries(env)
		.filter(
			([key]) =>
				key === RENDER_NODE_ENV ||
				!LAUNCHER_ENV.some((prefix) => key.startsWith(prefix)),
		)
		.map(([key, value]) => [key, String(value)])
		.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const hostPrefs = Object.keys(GPU_PREFS)
		.filter((key) => key in prefs)
		.map((key) => [key, prefs[key]]);
	// The pref travels with the others: to the probe launch, and into the
	// cache key, so a raw and a sanitized reading never answer for each other.
	if (raw) hostPrefs.push([SANITIZE_RENDERER_PREF, false]);
	const key = JSON.stringify([executablePath, headless, hostEnv, hostPrefs]);
	let probe = probes.get(key);
	if (!probe) {
		const reading = savedProbe(key, executablePath, () =>
			readGpu(
				executablePath,
				headless,
				Object.fromEntries(hostEnv),
				Object.fromEntries(hostPrefs),
			),
		);
		// Remember a reading, not a failure: the next launch tries again.
		reading.catch(() => probes.delete(key));
		probe = {
			gpu: reading.then((read) => read.gpu),
			webgl: reading.then((read) => read.webgl),
		};
		// A caller may ask for one answer only; the other must not go unhandled.
		probe.gpu.catch(() => undefined);
		probe.webgl.catch(() => undefined);
		probes.set(key, probe);
	}
	return probe;
}

/** The probe's reading for `key`, from disk while its fingerprint holds. */
async function savedProbe(
	key: string,
	executablePath: string,
	probe: () => Promise<HostReading>,
): Promise<HostReading> {
	const directory = probeCacheDir();
	if (directory === null) return probe();
	const [exe, headless, env, prefs] = JSON.parse(key) as [
		string,
		boolean,
		[string, string][],
		[string, unknown][],
	];
	const gpuEnv = env.filter(([name]) =>
		GPU_ENV.some((prefix) => name.startsWith(prefix)),
	);
	const fingerprint = JSON.stringify(
		probeFingerprint(executablePath, Object.fromEntries(env)),
	);
	const canonical = JSON.stringify([
		"typescript",
		exe,
		headless,
		gpuEnv,
		prefs,
	]);
	const file = path.join(
		directory,
		`${createHash("sha256").update(canonical).digest("hex")}.json`,
	);
	try {
		const saved = JSON.parse(fs.readFileSync(file, "utf-8"));
		const age = hostProbeDeps.now() - saved.written;
		if (
			saved.key === canonical &&
			JSON.stringify(saved.fingerprint) === fingerprint &&
			age >= 0 &&
			age < PROBE_CACHE_TTL_MS
		)
			return saved.reading;
	} catch {
		// Missing, unreadable or from another version: probe again.
	}
	const reading = await probe();
	try {
		fs.mkdirSync(directory, { recursive: true });
		const partial = `${file}.${process.pid}.tmp`;
		fs.writeFileSync(
			partial,
			JSON.stringify({
				key: canonical,
				fingerprint: JSON.parse(fingerprint),
				written: hostProbeDeps.now(),
				reading,
			}),
		);
		fs.renameSync(partial, file);
	} catch {
		// An unwritable cache costs the next process a probe, not this launch.
	}
	return reading;
}

function probeCacheDir(): string | null {
	if (hostProbeDeps.platform() !== "linux") return null;
	const chosen = PRODUCT.getenv("HOST_PROBE_CACHE");
	if (chosen === "0") return null;
	return chosen ? chosen : path.join(INSTALL_DIR, "host-probe");
}

/**
 * What a reading depends on besides its key: the build, the GL libraries its
 * environment points the browser at (the bundled llvmpipe), and the host's GL
 * stack.
 */
function probeFingerprint(
	executablePath: string,
	env: Record<string, string>,
): Record<string, unknown> {
	let exe = path.resolve(executablePath);
	try {
		exe = fs.realpathSync(exe);
	} catch {
		// Fingerprinted as it is named.
	}
	const glDirs = ["LD_LIBRARY_PATH", "LIBGL_DRIVERS_PATH"].flatMap((name) =>
		(env[name] ?? "").split(path.delimiter).filter(Boolean),
	);
	return {
		version: PROBE_CACHE_VERSION,
		build: {
			exe: [exe, statOf(exe)],
			...Object.fromEntries(
				["application.ini", "capabilities.json", "libxul.so"].map((name) => [
					name,
					statOf(buildFile(exe, name)),
				]),
			),
		},
		env: Object.fromEntries(glDirs.map((dir) => [dir, listing(dir)])),
		host: hostProbeDeps.hostGlFingerprint(),
	};
}

/** Changes when a GPU driver is installed or updated, a GPU appears or goes,
 * or the machine reboots. */
export function hostGlFingerprint(): Record<string, unknown> {
	let dri: [string, number][] | null;
	try {
		dri = fs
			.readdirSync("/dev/dri")
			.sort()
			.map((name) => [name, fs.statSync(`/dev/dri/${name}`).rdev]);
	} catch {
		dri = null;
	}
	const gl: Record<string, unknown> = {};
	for (const pattern of SYSTEM_GL_DIRS) {
		for (const dir of expandSegment(pattern)) gl[dir] = listing(dir);
	}
	return {
		kernel: [os.release(), os.version()],
		boot: readText("/proc/sys/kernel/random/boot_id"),
		ldcache: statOf("/etc/ld.so.cache"),
		dri,
		nvidia: readText("/proc/driver/nvidia/version"),
		gl,
	};
}

/** The existing directories a pattern with at most one "*" segment names. */
function expandSegment(pattern: string): string[] {
	const at = pattern.indexOf("*");
	if (at < 0) return fs.existsSync(pattern) ? [pattern] : [];
	const parent = pattern.slice(0, at - 1);
	const rest = pattern.slice(at + 1);
	let names: string[];
	try {
		names = fs.readdirSync(parent).sort();
	} catch {
		return [];
	}
	return names
		.map((name) => `${parent}/${name}${rest}`)
		.filter((dir) => fs.existsSync(dir));
}

function statOf(file: string): [number, string] | null {
	try {
		const st = fs.statSync(file, { bigint: true });
		return [Number(st.size), st.mtimeNs.toString()];
	} catch {
		return null;
	}
}

function listing(dir: string): [string, [number, string] | null][] | null {
	let names: string[];
	try {
		names = fs.readdirSync(dir).sort();
	} catch {
		return null;
	}
	return names.map((name) => [name, statOf(path.join(dir, name))]);
}

function readText(file: string): string | null {
	try {
		return fs.readFileSync(file, "utf-8").trim();
	} catch {
		return null;
	}
}

async function readGpu(
	executablePath: string,
	headless: boolean,
	env: Record<string, string>,
	prefs: Record<string, any>,
): Promise<HostReading> {
	// A display that accepts connections but never answers the X handshake
	// leaves Firefox inside getContext() forever. The launch, the read and the
	// cleanup share one deadline, and a timeout says what it was waiting on.
	const timeoutMs = probeTimeoutMs(PRODUCT);
	const deadline = Date.now() + timeoutMs;
	const timeoutMessage = probeTimeoutMessage(
		PRODUCT,
		timeoutMs,
		executablePath,
		env,
	);
	const remaining = () => Math.max(1, deadline - Date.now());
	let browser: Awaited<ReturnType<typeof firefox.launch>> | undefined;
	let result: HostReading = { gpu: null, webgl: null };
	let failed = false;
	let failure: unknown;
	let closeFailure: unknown;
	try {
		browser = await within(
			firefox.launch({
				executablePath,
				headless,
				env: { ...env, ...PROBE_IDENTITY },
				timeout: remaining(),
				// The launch forces WebGL on, which can choose another device.
				firefoxUserPrefs: { ...prefs, "webgl.force-enabled": true },
			}),
			remaining(),
			timeoutMessage,
		);
		const page = await within(browser.newPage(), remaining(), timeoutMessage);
		const read = async (): Promise<HostReading> => {
			await page.setContent("<!DOCTYPE html><html><body></body></html>");
			await page.addScriptTag({ content: readHostScript() });
			return JSON.parse(
				await page.evaluate(
					() => (globalThis as any).document.documentElement.dataset.camouHost,
				),
			);
		};
		result = await within(read(), remaining(), timeoutMessage);
	} catch (error) {
		failed = true;
		failure = error;
	} finally {
		if (browser) {
			try {
				await within(browser.close(), remaining(), timeoutMessage);
			} catch (error) {
				closeFailure = error;
			}
		}
	}
	// The read failure is the one to report; a close failure only on its own.
	if (failed) throw failure;
	if (closeFailure !== undefined) throw closeFailure;
	return result;
}

/**
 * Whether the host's canvas and WebGL come from a GPU, not a software
 * rasterizer.
 */
export function rendersOnHardware(gpu: Gpu | null): gpu is Gpu {
	return gpu !== null && !isSoftwareRenderer(gpu[1]);
}

/**
 * The vendor that made `gpu` (NVIDIA, AMD, Intel or Apple), or null.
 *
 * The renderer names the device and is read first: Linux Firefox can report an
 * NVIDIA or AMD GPU under the "Mesa" vendor, and Mesa's d3d12 driver reports
 * every GPU under "Microsoft Corporation". The first vendor the renderer names
 * wins, as in "ANGLE (Intel, Intel(R) HD Graphics ...)".
 */
export function gpuFamily(
	gpu: [string | null | undefined, string | null | undefined],
): string | null {
	for (const text of [gpu[1], gpu[0]]) {
		let first: [number, string] | null = null;
		for (const [family, pattern] of GPU_FAMILIES) {
			const match = pattern.exec(text ?? "");
			if (match && (!first || match.index < first[0])) {
				first = [match.index, family];
			}
		}
		if (first) return first[1];
	}
	return null;
}
