/**
 * Launch-option assembly, the twin of utils.py: launchOptions() must return what
 * launch_options() does (tests/launch-golden.test.ts). `utilsDeps` holds what the
 * Python tests monkeypatch.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { inspect } from "node:util";
import { ensureModel } from "fpgen-js";
import { UAParser } from "ua-parser-js";
import * as cpuAffinity from "../../core/src/cpu_affinity.js";
import { hasDisplay, largestDisplay } from "../../core/src/display.js";
import {
	allowGeoip,
	geoipAllowed,
	getGeolocation,
} from "../../core/src/geolocation.js";
import {
	type ProxyConfig,
	ProxyHelper,
	publicIP,
	validIPv4,
	validIPv6,
} from "../../core/src/ip.js";
import {
	chunkCodePoints,
	configJson,
	type GpuDisplayOptions,
	type Headless,
	isDir,
	isDomainSet,
	type ListOrString,
	mergeInto,
	STOCK_MEDIA_DEFAULTS,
	validateTimezone,
} from "../../core/src/launcher/utils.js";
import { handleLocales } from "../../core/src/locales.js";
import {
	checkPassthrough,
	warnPassthrough,
} from "../../core/src/passthrough.js";
import { SCREEN_KEY, VirtualDisplay } from "../../core/src/virtdisplay.js";
import { addDefaultAddons, confirmPaths, type DefaultAddon } from "./addons.js";
import * as coherence from "./coherence.js";
import {
	applyDisplayProfile,
	type DisplayProfileOption,
} from "./display_profile.js";
import {
	InvalidOS,
	InvalidPropertyType,
	NonFirefoxFingerprint,
	UnknownIPLocation,
	UnknownProperty,
} from "./exceptions.js";
import {
	BASELINE_TASKBAR_HEIGHT,
	type Box,
	claimDialogFont,
	clampScreenToDisplay,
	clampWindowDimensions,
	clampWindowPosition,
	coreCountNote,
	drawScreen,
	drawVoiceConfig,
	dropAudioSeed,
	fixHardwareConcurrency,
	fixNavigatorArch,
	followBaselineProtection,
	fromFpgen,
	fromPreset,
	generateFingerprint,
	generateRandomFontSubset,
	generateRandomVoiceSubset,
	getRandomPreset,
	identitySalt,
	identitySeed,
	inMaximizedForm,
	liftNetbookScreen,
	loadOsFonts,
	localeSeed,
	placeWindow,
	presentWindowFrame,
	RECORDED_WINDOW_CHROME,
	reportedCoreCount,
	Screen,
	screenFloor,
	setCpuDefault,
	setMediaDevicesDefaults,
	setOutputLatencyDefault,
	targetOsFromPlatform,
	voicePool,
	voicePoolSpeechd,
	WINDOWS_11_MARKER_FONTS,
} from "./fingerprints.js";
import {
	GPU_PREFS,
	GpuDisplay,
	headlessRenderNode,
	selectGpu,
} from "./gpudisplay.js";
import {
	addCanvasPlaceholder,
	type Gpu,
	gpuFamily,
	hasCanvasPlaceholder,
	hostDriverEnvOf,
	hostGpu,
	hostWebgl,
	rememberHostDriverEnv,
	rendersOnHardware,
	setWebgpu,
	WINDOWS_WEBGPU_LIMITS,
} from "./host_rendering.js";
import {
	drivenChannels,
	type HumanizeSetting,
	inBrowser,
	normalize,
} from "./humanize.js";
import {
	proxyAuthEnv,
	proxyAuthInitScript,
	publicIPv6,
	socks5Auth,
	validatedProxy,
} from "./ip.js";
import {
	HEADLESS_DESKTOP,
	INSTALL_DIR,
	LAUNCHER_CONSTANTS,
	loadDataFile,
	OS_NAME,
	userCacheDir,
} from "./paths.js";
import {
	buildFile,
	effectiveVersionMin,
	ensureBrowserProfileDir,
	ensureCamoucatInstalled,
	getPath,
	installedVerStr,
	launchPath,
	resolvedPlaywrightVersionStr,
	selectedLaunchPath,
	Version,
	warnIfPackageOutdated,
} from "./pkgman.js";
import { PRODUCT } from "./product.js";
import {
	comparePyStr,
	formatPyFloatRepr,
	isPlainObject,
	isPyError,
	PyFloat,
	pyRepr,
	pyStr,
	pyTruthy,
	pyTypeName,
	ValueError,
} from "./pycompat.js";
import {
	FallbackWarning,
	LeakWarning,
	loadWarnings,
	warn,
	warningText,
} from "./warnings.js";
import {
	drawOsAmong,
	drawWithinHost,
	firefoxGpus,
	type HostWebGl,
	sampleWebglForScreen,
	webglForGpu,
	withHostLimits,
} from "./webgl.js";

export {
	attachVirtualDisplay,
	configJson,
	driverPid,
	type GpuDisplayOptions,
	type Headless,
	isDomainSet,
	mergeInto,
	STOCK_MEDIA_DEFAULTS,
} from "../../core/src/launcher/utils.js";

/** The value a persistent profile's prefs.js holds for `pref` (undefined when none). Mirrors Python's saved_pref. */
export function savedPref(
	profileDir: string | undefined,
	pref: string,
): unknown {
	if (!profileDir) return undefined;
	let text: string;
	try {
		text = fs.readFileSync(path.join(profileDir, "prefs.js"), "utf-8");
	} catch {
		return undefined;
	}
	const escaped = pref.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const m = new RegExp(`user_pref\\("${escaped}",\\s*(.+?)\\);`).exec(text);
	if (!m) return undefined;
	try {
		return JSON.parse(m[1]);
	} catch {
		return m[1];
	}
}

/** Write a toggle only when on, or to clear a persistent non-stock value. */
export function setTogglePref(
	prefs: Record<string, unknown>,
	pref: string,
	on: boolean,
	stock: unknown,
	toggled: unknown,
	profileDir: string | undefined,
): void {
	if (on) {
		prefs[pref] ??= toggled;
		return;
	}
	const saved = savedPref(profileDir, pref);
	if (saved !== undefined && saved !== stock) prefs[pref] ??= stock;
}

export type TargetOS = "mac" | "win" | "lin";
type EnvVars = Record<string, string | number | boolean>;

/** The OS names Camoucat takes, by target_os key. */
const OS_NAMES = { win: "windows", mac: "macos", lin: "linux" } as const;
export type OsName = (typeof OS_NAMES)[TargetOS];

// Camoucat preferences to cache previous pages and requests
/** The cursor path generators the camoucat-pro-free browser's Juggler has
 * (browser/additions/juggler/input/CursorTrajectory.js there). */
export const HUMANIZE_ENGINES = ["cursory", "mousecrack"] as const;

export const CACHE_PREFS: Record<string, any> = LAUNCHER_CONSTANTS.cachePrefs;

// low_bandwidth: prefs per level for a connection billed per byte, and the stock value of each
// (StaticPrefList.yaml, all.js, HTMLMediaElement.cpp GetPreloadDefault/GetPreloadDefaultAuto).
// No level intercepts requests: a Playwright route makes Juggler set INHIBIT_CACHING on the
// context (TargetRegistry.js setCacheDisabled), so every revisit would be downloaded again.
export const LOW_BANDWIDTH_PREFS = LAUNCHER_CONSTANTS.lowBandwidthPrefs;
export const LOW_BANDWIDTH_MAX = LOW_BANDWIDTH_PREFS.levels.length + 1;

/** 0 for off, else the level; refuses anything that is not undefined, null, false or an int level. */
export function lowBandwidthLevel(value: unknown): number {
	if (value === undefined || value === null || value === false) return 0;
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < 0 ||
		value > LOW_BANDWIDTH_MAX
	) {
		throw new ValueError(
			`low_bandwidth must be 0 to ${LOW_BANDWIDTH_MAX}, got ${typeof value === "string" ? `'${value}'` : value === true ? "True" : String(value)}.`,
		);
	}
	return value;
}

/** Every pref the mode owns, at stock when the level does not change it. The launch
 * writes only the changed ones, and stock only to clear a persistent profile's old value. */
export function lowBandwidthPrefs(level: number): Record<string, any> {
	const prefs: Record<string, any> = { ...LOW_BANDWIDTH_PREFS.stock };
	for (const step of LOW_BANDWIDTH_PREFS.levels.slice(0, level)) {
		Object.assign(prefs, step);
	}
	return prefs;
}

/** Write low_bandwidth's prefs by the toggle rule (setTogglePref) and return
 * block_images as the level leaves it: level 3 blocks images. */
function applyLowBandwidth(
	lowBandwidth: unknown,
	enableCache: boolean | undefined,
	blockImages: boolean | undefined,
	firefoxUserPrefs: Record<string, any>,
	profileDir: string | undefined,
	iKnowWhatImDoing: boolean | undefined,
): boolean | undefined {
	const level = lowBandwidthLevel(lowBandwidth);
	if (level && !enableCache) {
		throw new ValueError(
			"low_bandwidth needs enable_cache=True: revisited pages from the disk cache are most of what it saves.",
		);
	}
	let blocked = blockImages;
	if (level >= 3) {
		if (blockImages === false) {
			throw new ValueError(
				"low_bandwidth=3 blocks images; it cannot be combined with block_images=False.",
			);
		}
		blocked = true;
	}
	if (level >= 2) {
		LeakWarning.warn(loadWarnings().low_bandwidth, iKnowWhatImDoing);
	}
	const prefs = lowBandwidthPrefs(level);
	for (const [pref, stock] of Object.entries(LOW_BANDWIDTH_PREFS.stock)) {
		setTogglePref(
			firefoxUserPrefs,
			pref,
			prefs[pref] !== stock,
			stock,
			prefs[pref],
			profileDir,
		);
	}
	return blocked;
}

// target_os -> the webcompat add-on's platform names (appConstants.js getPlatform).
export const WEBCOMPAT_PLATFORMS: Record<TargetOS, string> = {
	win: "windows",
	mac: "mac",
	lin: "linux",
};

// Behind a SOCKS5 proxy with proxy_dns "doh": names are resolved by DoH alone,
// at the resolver Firefox's own DoH rollout uses (docs/proxy-dns.md).
export const PROXY_DOH_PREFS: Record<string, any> =
	LAUNCHER_CONSTANTS.proxyDohPrefs;

/**
 * Whether the dynamic linker can find a system libavcodec, which Linux
 * Firefox loads for H.264 (as Python's ctypes.util.find_library('avcodec')).
 */
function hasSystemAvcodec(): boolean {
	for (const ldconfig of ["/sbin/ldconfig", "/usr/sbin/ldconfig", "ldconfig"]) {
		try {
			const out = execFileSync(ldconfig, ["-p"], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
			});
			return /\blibavcodec\.so/.test(out);
		} catch {}
	}
	return true; // cannot tell: do not warn
}

// Video codecs a Windows desktop decodes in hardware, so that
// mediaCapabilities.decodingInfo() reports them powerEfficient.
export const WINDOWS_HW_CODECS: readonly string[] =
	LAUNCHER_CONSTANTS.windowsHwCodecs;

// System colours stock Firefox reports on Windows 10/11 in the light theme,
// where they differ from a Linux host's GTK theme.
export const WINDOWS_UI_COLORS: Readonly<Record<string, string>> =
	LAUNCHER_CONSTANTS.windowsUiColors;
// Prefs whose Firefox default differs between the Windows and Linux builds and
// that a page or the user can observe, at the Windows default (see
// WINDOWS_BEHAVIOUR_PREFS in the Python launcher for each one's reason).
export const WINDOWS_BEHAVIOUR_PREFS: Record<string, any> =
	LAUNCHER_CONSTANTS.windowsBehaviourPrefs;

/** Monitor pixels per CSS pixel of the window at the scale it renders at.
 * Linux reports the monitor in pixels at scale 1. On Windows and macOS the
 * host's own scaling is already in the bounds and is not known here, so 1. */
function physicalScale(
	config: Record<string, any>,
	prefs: Record<string, any> = {},
): number {
	if (utilsDeps.osName() !== "lin") return 1;
	// -1 is Firefox's "the system's".
	const pref = Number(prefs["layout.css.devPixelsPerPx"] ?? -1);
	return pref > 0 ? pref : Number(config["window.devicePixelRatio"] || 1);
}

/** Whether this host's monitor has the pixels of the drawn display: its CSS
 * size times its scale. False on Windows and macOS, where the monitor's own
 * scale is not known here (physicalScale). */
function monitorHolds(
	fingerprint: Record<string, any>,
	monitor: Screen,
): boolean {
	if (utilsDeps.osName() !== "lin") return false;
	const ratio = fingerprint.window?.devicePixelRatio || 1;
	return (
		[
			["width", monitor.maxWidth],
			["height", monitor.maxHeight],
		] as const
	).every(([axis, cap]) => {
		const size = fingerprint.screen?.[axis];
		return !(cap && size) || coherence.roundHalfEven(size * ratio) <= cap;
	});
}

/** The host OS in fonts.json / target_os terms ('mac', 'win', 'lin'). */
function hostOsKey(): TargetOS | null {
	return (
		({ darwin: "mac", win32: "win", linux: "lin" } as Record<string, TargetOS>)[
			process.platform
		] ?? null
	);
}

// navigator.storage.estimate().quota is not a constant: Gecko derives it from
// the disk. GetTemporaryStorageLimit() (dom/quota/ActorsParent.cpp) takes
// nsIFile::GetDiskCapacity() of the storage directory and halves it, then
// QuotaManager::GetGroupLimitForLimit() reports min(that / 5, 10 GiB) to the
// page -- so any disk of 100 GB or more reads back as exactly 10 GiB, and a
// smaller one as its own capacity / 10.
const QUOTA_FIXED_LIMIT_PREF = "dom.quotaManager.temporaryStorage.fixedLimit";
// The pref is a signed 32-bit int in KB. Any value above 50 GiB already reports
// the 10 GiB group cap, so clamping a multi-terabyte disk changes nothing a page
// can see.
const INT32_MAX = 2 ** 31 - 1;

/** shutil.disk_usage(path).total */
function diskTotal(p: string): number {
	const st = fs.statfsSync(p);
	return st.blocks * st.bsize;
}

/**
 * Half the capacity of the disk a stock Firefox profile would live on, in KB.
 *
 * That is the number Gecko's own GetTemporaryStorageLimit() would compute on
 * this machine, and it is what `dom.quotaManager.temporaryStorage.fixedLimit`
 * takes. The disk a stock profile lives on, not the one Playwright's throwaway
 * profile lands on: on a host whose temp directory is a tmpfs, that profile
 * sits on a RAM-sized volume no real Firefox profile would.
 */
function stockProfileDiskCapacityKb(): number | null {
	const home = os.homedir();
	let candidates: string[];
	const osName = utilsDeps.osName();
	if (osName === "win") {
		const appdata = process.env.APPDATA;
		candidates = [appdata ? path.join(appdata, "Mozilla") : home, home];
	} else if (osName === "mac") {
		candidates = [
			path.join(home, "Library", "Application Support", "Firefox"),
			home,
		];
	} else {
		candidates = [path.join(home, ".mozilla"), home];
	}

	for (const candidate of candidates) {
		// The directory only exists if Firefox has ever run here; walk up to the
		// first path that does, which is on the same filesystem anyway.
		let probe = candidate;
		while (!fs.existsSync(probe) && probe !== path.dirname(probe)) {
			probe = path.dirname(probe);
		}
		let total: number;
		try {
			total = utilsDeps.diskTotal(probe);
		} catch {
			continue;
		}
		if (total > 0) {
			return Math.min(Math.floor(Math.floor(total / 2) / 1024), INT32_MAX);
		}
	}
	return null;
}

/**
 * The font.* prefs that make a build for `buildOs` resolve fonts the way stock
 * Firefox does on `targetOs` (font-prefs.json, from all.js by
 * browser/scripts/gen-font-prefs.py): the target's values where they differ,
 * and an empty list for name-lists only the build's platform sets.
 */
function stockFontPrefs(
	targetOs: TargetOS,
	buildOs: TargetOS,
): Record<string, any> {
	const table: Record<string, Record<string, any>> = loadDataFile(
		"font-prefs.json",
	);
	const target = table[OS_NAMES[targetOs]];
	const build = table[OS_NAMES[buildOs]];
	const prefs: Record<string, any> = {};
	for (const [k, v] of Object.entries(target)) {
		if (build[k] !== v) prefs[k] = v;
	}
	for (const [k, v] of Object.entries(build)) {
		if (!(k in target) && typeof v === "string") prefs[k] = "";
	}
	return prefs;
}

/**
 * Injection points: everything launchOptions() reaches outside this module.
 * Mirrors the names the Python tests monkeypatch on camoucat.utils.
 */
export const utilsDeps = {
	osName: (): TargetOS => OS_NAME,
	installDir: (): string => INSTALL_DIR,
	hostOsKey,
	diskTotal,
	stockProfileDiskCapacityKb,
	hasDisplay,
	largestDisplay,
	getScreenCons: (headless?: boolean) => getScreenCons(headless),
	print: (line: string): void => {
		process.stdout.write(`${line}\n`);
	},
	ensureBrowserProfileDir,
	ensureCamoucatInstalled,
	addDefaultAddons,
	confirmPaths,
	installedVerStr: () => installedVerStr(),
	effectiveVersionMin,
	resolvedPlaywrightVersionStr,
	getPath,
	armEmulationFast: (executablePath?: string | null): boolean =>
		armEmulationFast(executablePath),
	bundledSoftwareGl: (
		executablePath?: string | null,
	): [string, string] | null => bundledSoftwareGl(executablePath),
	launchPath,
	selectedLaunchPath,
	identitySalt,
	identitySeed,
	localeSeed,
	generateFingerprint: async (
		options: Parameters<typeof generateFingerprint>[0],
	): Promise<Record<string, any>> => {
		// fpgen's model is fetched on first use, like Python's.
		await ensureModel();
		return generateFingerprint(options);
	},
	fromFpgen,
	fromPreset,
	getRandomPreset,
	fixNavigatorArch,
	fixHardwareConcurrency,
	followBaselineProtection,
	clampScreenToDisplay,
	clampWindowDimensions,
	clampWindowPosition,
	liftNetbookScreen,
	generateRandomFontSubset,
	generateRandomVoiceSubset,
	drawVoiceConfig,
	setMediaDevicesDefaults,
	hostGpu,
	hostWebgl,
	selectGpu,
	headlessRenderNode,
	headlessRenderNodeSupported: (path?: string | null) =>
		headlessRenderNodeSupported(path),
	// The WebGL draws read fpgen's model, fetched on first use like Python's.
	firefoxGpus: async (targetOs: string) => {
		await ensureModel();
		return firefoxGpus(targetOs);
	},
	webglForGpu: async (...args: Parameters<typeof webglForGpu>) => {
		await ensureModel();
		return webglForGpu(...args);
	},
	sampleWebglForScreen: async (
		...args: Parameters<typeof sampleWebglForScreen>
	) => {
		await ensureModel();
		return sampleWebglForScreen(...args);
	},
	publicIp: publicIP,
	publicIpv6: publicIPv6,
	getGeolocation,
	validateConfig: (config: Record<string, any>, p?: string | null) =>
		validateConfig(config, p),
	getEnvVars: (
		config: Record<string, any>,
		uaOs: string,
		p?: string | null,
		fontconfig?: boolean,
	) => getEnvVars(config, uaOs, p, fontconfig),
};

/*
 * Python-compatible serialisation helpers
 */

/**
 * json.dumps(value, ensure_ascii=True, separators=(',', ':')): compact, every
 * non-ASCII (and DEL) character \u-escaped, floats in Python's repr.
 */
export function pyJsonDumpsAscii(value: unknown): string {
	const encode = (v: unknown): string => {
		if (v === null || v === undefined) return "null";
		if (v === true) return "true";
		if (v === false) return "false";
		if (typeof v === "number") {
			if (Number.isInteger(v)) return String(v);
			if (Number.isNaN(v)) return "NaN";
			if (!Number.isFinite(v)) return v > 0 ? "Infinity" : "-Infinity";
			return formatPyFloatRepr(v);
		}
		if (typeof v === "bigint") return v.toString();
		if (v instanceof PyFloat) return formatPyFloatRepr(v.value);
		if (typeof v === "string") {
			return JSON.stringify(v).replace(
				/[\u007f-￿]/g,
				(c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
			);
		}
		if (Array.isArray(v)) return `[${v.map(encode).join(",")}]`;
		return `{${Object.entries(v as Record<string, unknown>)
			.map(([k, x]) => `${encode(k)}:${encode(x)}`)
			.join(",")}}`;
	};
	return encode(value);
}

/*
 * Environment
 */

/**
 * Generates a runtime fontconfig that resolves bundled font paths absolutely.
 * The bundled fonts.conf uses prefix="cwd" relative paths which break when
 * Playwright's working directory differs from the browser install directory.
 * Writes a patched copy to the platform cache dir (deterministic, only
 * regenerated when content changes). This must not live inside the versioned
 * browser bundle: the bundle is commonly baked into an image as root and run
 * as a non-root user, so it is read-only at launch time.
 */
function generateFontconfig(
	fontconfigPath: string,
	executablePath?: string | null,
	osDir?: string | null,
): string {
	// Beside the caller's own binary when they supplied one; see getEnvVars.
	const fontsDir = executablePath
		? path.join(path.dirname(executablePath), "fonts")
		: utilsDeps.getPath("fonts");

	// Which directories this identity's OS may see.
	//
	// fontconfig scans <dir> RECURSIVELY, so the parent must never be named: it
	// would make every other OS's files reachable by the renderer -- hidden by
	// the allowlist for direct lookups, but still candidates for glyph fallback.
	//
	// The bundle stores each face ONCE, in a directory named for the set of
	// OSes that use it (L, M, W, LM, LW, MW, LMW) -- see browser/bundle/fonts/groups.json
	// and docs/FONTS.md in camoucat-pro-free. An OS reads the groups its letter appears
	// in, so nothing has to be hidden after the fact.
	let scanDirs: string[] = [];
	const groupsPath = path.join(fontsDir, "groups.json");
	const osKey = (
		{ linux: "lin", macos: "mac", windows: "win" } as Record<string, string>
	)[osDir ?? ""];
	if (osKey && fs.existsSync(groupsPath)) {
		// A damaged groups.json throws: falling back would widen the scan to
		// every OS's fonts. Only an absent one means a legacy bundle.
		const parsed = JSON.parse(fs.readFileSync(groupsPath, "utf-8"));
		const readBy: string[] = parsed?.readBy?.[osKey] ?? [];
		scanDirs = readBy
			.map((g) => path.join(fontsDir, g))
			.filter((d) => isDir(d));
	}
	if (!scanDirs.length) {
		// Older bundles ship fonts/<os>/ with each OS's set duplicated in full.
		if (osDir && isDir(path.join(fontsDir, osDir))) {
			scanDirs = [path.join(fontsDir, osDir)];
		} else {
			// Naming the fonts/ parent instead would put every OS's faces on
			// the search path, since fontconfig scans a <dir> recursively.
			const err = new Error(
				`No font directory for os '${osDir}' in ${fontsDir}: groups.json is absent or none of its readBy directories exist, and there is no ${osDir}/ directory. The browser bundle is incomplete.`,
			);
			err.name = "FileNotFoundError";
			throw err;
		}
	}

	const fontsConfSrc = path.join(fontconfigPath, "fonts.conf");
	let confContent = fs.readFileSync(fontsConfSrc, "utf-8");
	confContent = confContent.replace(
		'<dir prefix="cwd">fonts</dir>',
		scanDirs.map((d) => `<dir>${d}</dir>`).join("\n\t"),
	);
	// fontconfig keys its cache by font directory and keeps what the conf's scan
	// rules made of the faces, so OSes that read the same directory must not
	// share one: a macOS identity missed families once a Linux one had scanned.
	confContent = confContent.replace(
		'<cachedir prefix="xdg">fontconfig</cachedir>',
		`<cachedir prefix="xdg">fontconfig/${osDir}</cachedir>`,
	);

	// INSTALL_DIR is Product.cacheDir; see paths.ts.
	const cacheDir = path.join(utilsDeps.installDir(), "fontconfig");
	fs.mkdirSync(cacheDir, { recursive: true });

	const contentHash = createHash("sha256")
		.update(confContent)
		.digest("hex")
		.slice(0, 12);
	const runtimeConf = path.join(cacheDir, `fonts-${contentHash}.conf`);
	if (!fs.existsSync(runtimeConf)) {
		fs.writeFileSync(runtimeConf, confContent);
	}
	return runtimeConf;
}

/**
 * Warn when a caller's own binary is older than their Playwright needs.
 *
 * A managed install below the floor is simply upgraded (pkgman resolves it),
 * but `executable_path` deliberately bypasses that. That leaves the one
 * pairing nothing checks: an old build driven by Playwright >= 1.61, which
 * sends viewport fields the older Juggler schema rejects. Warns rather than
 * raises: the default no-viewport path still works on an old build. A build
 * with no version.json beside it tells us nothing, so it is left alone.
 */
export function warnIfExecutablePredatesPlaywright(
	executablePath?: string | null,
): void {
	if (!executablePath) return;
	let installed: Version;
	try {
		installed = Version.fromPath(path.dirname(executablePath));
	} catch {
		return;
	}

	const required = utilsDeps.effectiveVersionMin();
	if (!installed.lessThan(required)) return;

	warn(
		`The Camoucat build at ${executablePath} is ${installed.build}, but Playwright ` +
			`${utilsDeps.resolvedPlaywrightVersionStr()} needs at least ${required.build}. ` +
			"Contexts created with an explicit viewport will fail with " +
			'"Protocol error (Browser.setDefaultViewport)". Update the build, or pin ' +
			"playwright<1.61.",
		"RuntimeWarning",
	);
}

/**
 * Pass the launcher's Firefox prefs to browser/settings/camoucat.cfg, which applies them
 * at STARTUP (CAMOU_PREFS_1..N, chunked like CAMOU_CONFIG).
 *
 * Playwright's non-persistent launch writes no user.js: firefoxUserPrefs only
 * reach the browser at runtime, through juggler's Browser.enable, after
 * startup. Anything Gecko reads during startup therefore raced or never
 * applied.
 */
export function getPrefEnvVars(
	prefs: Record<string, any>,
): Record<string, string> {
	if (!prefs || !Object.keys(prefs).length) return {};
	// ASCII only: on Windows autoconfig's getenv() reads the environment through
	// the ANSI code page, which would mangle a raw UTF-8 pref value (\u escapes
	// survive it and JSON.parse restores them).
	const data = pyJsonDumpsAscii(prefs);
	const chunkSize = utilsDeps.osName() === "win" ? 2047 : 32767;
	const out: Record<string, string> = {};
	chunkCodePoints(data, chunkSize).forEach((chunk, i) => {
		out[`CAMOU_PREFS_${i + 1}`] = chunk;
	});
	return out;
}

/**
 * Gets the environment variables for Camoucat: the chunked CAMOU_CONFIG, plus
 * the Linux fontconfig pointer.
 *
 * `executablePath` is the caller's own executable, when they supplied one. The
 * bundled fontconfig is read from beside that binary rather than from the
 * managed install, the same way loadProperties() treats properties.json.
 */
export function getEnvVars(
	configMap: Record<string, any>,
	userAgentOs: string,
	executablePath?: string | null,
	/** false leaves the host's own fontconfig, for a passthrough launch. */
	fontconfig = true,
): EnvVars {
	const envVars: EnvVars = {};
	const configStr = configJson(configMap);

	// Split the config into chunks
	const osName = utilsDeps.osName();
	const chunkSize = osName === "win" ? 2047 : 32767;
	chunkCodePoints(configStr, chunkSize).forEach((chunk, i) => {
		envVars[`CAMOU_CONFIG_${i + 1}`] = chunk;
	});

	if (osName === "lin" && fontconfig) {
		// https://github.com/coryking/camoufox/commit/f21eeb2850a74cc104fb57e17e0a2fa27b7a2a28
		// Thanks @coryking
		const directoryMap: Record<string, string> = {
			lin: "linux",
			mac: "macos",
			win: "windows",
		};
		const osDir = directoryMap[userAgentOs] ?? userAgentOs;

		// v150+ uses "fontconfig/" (matching the Go launcher); older bundles
		// shipped "fontconfigs/".
		const bundlePath = (...parts: string[]): string =>
			executablePath
				? path.join(path.dirname(executablePath), ...parts)
				: utilsDeps.getPath(path.join(...parts));

		let fontconfigPath = bundlePath("fontconfig", osDir);
		if (!fs.existsSync(path.join(fontconfigPath, "fonts.conf"))) {
			fontconfigPath = bundlePath("fontconfigs", osDir);
		}

		if (!fs.existsSync(path.join(fontconfigPath, "fonts.conf"))) {
			const err = new Error(
				`fonts.conf not found in ${fontconfigPath}!  Something ain't right with your camoucat bundle.`,
			);
			err.name = "FileNotFoundError";
			throw err;
		}

		envVars.FONTCONFIG_FILE = generateFontconfig(
			fontconfigPath,
			executablePath,
			osDir,
		);
	}

	return envVars;
}

interface PropertyEntry {
	property: string;
	type: string;
	removed?: string;
	min?: number;
}

/**
 * Loads the properties.json file: property -> its entry. An entry with a
 * "removed" field is a key the browser no longer reads; it stays declared so
 * that older libraries, which reject undeclared keys, still launch.
 */
function loadProperties(
	executablePath?: string | null,
): Record<string, PropertyEntry> {
	const propFile = executablePath
		? buildFile(executablePath, "properties.json")
		: utilsDeps.getPath("properties.json");
	const propDict: PropertyEntry[] = JSON.parse(
		fs.readFileSync(propFile, "utf-8"),
	);
	const out: Record<string, PropertyEntry> = {};
	for (const prop of propDict) out[prop.property] = prop;
	return out;
}

/** True when CAMOUCAT_STRICT_CONFIG asks validateConfig to reject unknown keys. */
export function strictConfig(): boolean {
	const value = (PRODUCT.getenv("STRICT_CONFIG") ?? "").trim().toLowerCase();
	return !["", "0", "false", "no"].includes(value);
}

/**
 * Validates the config map against the build's properties.json, and lifts a
 * numeric value below its declared `min` up to it.
 *
 * A key the build does not declare is reported and skipped, so a newer library
 * still launches an older build. With CAMOUCAT_STRICT_CONFIG=1 it throws
 * UnknownProperty instead: CI sets it against the newest release, so the
 * launcher cannot ship a writer for a key no released browser reads.
 */
export function validateConfig(
	configMap: Record<string, any>,
	executablePath?: string | null,
): void {
	const properties = loadProperties(executablePath);
	const strict = strictConfig();

	for (const [key, value] of Object.entries(configMap)) {
		const entry = properties[key];
		if (!entry) {
			if (strict) {
				throw new UnknownProperty(
					`Unknown property '${key}': this Camoucat build reads no such config key ` +
						`(${PRODUCT.envVar("STRICT_CONFIG")} is set).`,
				);
			}
			if (key === "voices:speechd") {
				LeakWarning.warn(loadWarnings().voices_unread);
			}
			utilsDeps.print(`Skipping unknown patch ${key} : ${pyStr(value)}`);
			continue; // Property not supported by this browser version; skip silently
		}
		if (entry.removed !== undefined) {
			utilsDeps.print(
				`Skipping ${key}: removed in ${entry.removed}, it has no effect`,
			);
			continue;
		}
		const expectedType = entry.type;
		if (!validateType(value, expectedType)) {
			throw new InvalidPropertyType(
				`Invalid type for property ${key}. Expected ${expectedType}, got ${pyTypeName(value)}`,
			);
		}

		if (entry.min !== undefined) {
			const n = value instanceof PyFloat ? value.value : Number(value);
			if (n < entry.min) configMap[key] = entry.min;
		}

		if (key === "timezone") {
			validateTimezone(value);
		}
		if (key === "voices:speechd" || key === "voices:pool:speechd") {
			validateSpeechdVoices(value);
		}
		if (key === "voices") {
			validateVoices(value);
		}
	}
}

interface LaunchRule {
	target?: string[];
	host?: string[];
	prefs?: Record<string, any>;
	env?: Record<string, string>;
	envPaths?: Record<string, string>;
	envPathsOptional?: Record<string, string>;
	envFromConfig?: Record<string, string>;
	config?: Record<string, any>;
	fontAliases?: { add: Record<string, string[]>; with?: string[] }[];
	ldPreload?: string[];
	envCacheDirs?: Record<string, string>;
	exclusive?: boolean;
	warn?: string;
}

/**
 * Applies the prefs and environment variables the build declares in its
 * launch.json. A build that needs a pref or variable set at launch for a
 * feature it compiles in says so there, so the launcher needs no knowledge of
 * any particular build. Most builds ship no launch.json.
 *
 * Each rule may restrict itself to identity OSes (`target`) and host OSes
 * (`host`), both in 'win'/'mac'/'lin' terms. `env` sets variables verbatim,
 * `envPaths` to a file relative to the build's directory, which must exist,
 * `envPathsOptional` likewise but only when the file exists, and
 * `envFromConfig` to the value of a config key when the identity has one.
 * `config` sets config keys. `fontAliases` adds, for each family the font list
 * has, the names a page can also ask that OS for ({"Arial": ["Arial Black"]}):
 * the list blocks a name it lacks. It is a list of {`add`, `with`}, where
 * `with`, if given, names families of which the list must have one.
 * `ldPreload` appends each build-relative
 * library that exists to LD_PRELOAD (appended, never replacing one the
 * caller has), and `envCacheDirs` points each variable at a per-user cache
 * directory of that name, created on demand. A pref or config key the caller
 * set, or a variable already in the environment, is never replaced.
 *
 * An `exclusive` rule owns its variables: where it does not apply they are
 * removed from the environment, the caller's included, so a feature meant for
 * one target/host pairing cannot leak into another through an inherited
 * variable. A rule's `warn` is emitted as a RuntimeWarning when it applies.
 */
export function applyLaunchRules(
	targetOs: string,
	config: Record<string, any>,
	firefoxUserPrefs: Record<string, any>,
	userPrefKeys: Set<string>,
	env: Record<string, any>,
	executablePath?: string | null,
): void {
	const launchFile = executablePath
		? buildFile(executablePath, "launch.json")
		: utilsDeps.getPath("launch.json");
	if (!fs.existsSync(launchFile)) return;
	const rules: LaunchRule[] =
		JSON.parse(fs.readFileSync(launchFile, "utf-8")).rules ?? [];

	const hostOs = utilsDeps.hostOsKey();
	const applies = (rule: LaunchRule): boolean =>
		!(rule.target && !rule.target.includes(targetOs)) &&
		!(rule.host && !(hostOs && rule.host.includes(hostOs)));
	const owned = (rule: LaunchRule): string[] => [
		...Object.keys(rule.env ?? {}),
		...Object.keys(rule.envPaths ?? {}),
		...Object.keys(rule.envPathsOptional ?? {}),
		...Object.keys(rule.envFromConfig ?? {}),
		...Object.keys(rule.envCacheDirs ?? {}),
	];

	const matched = rules.filter(applies);
	const claimed = new Set(matched.flatMap(owned));
	for (const rule of rules) {
		if (!rule.exclusive || applies(rule)) continue;
		for (const key of owned(rule)) {
			if (!claimed.has(key)) delete env[key];
		}
	}

	for (const rule of matched) {
		if (rule.warn) warn(String(rule.warn), "RuntimeWarning");
		for (const [key, value] of Object.entries(rule.prefs ?? {})) {
			if (!userPrefKeys.has(key)) firefoxUserPrefs[key] = value;
		}
		for (const [key, value] of Object.entries(rule.env ?? {})) {
			if (!(key in env)) env[key] = value;
		}
		for (const [key, relative] of Object.entries(rule.envPaths ?? {})) {
			if (key in env) continue;
			const resolved = path.join(path.dirname(launchFile), relative);
			if (!fs.existsSync(resolved)) {
				throw new Error(
					`${launchFile} needs ${resolved} for ${key}, and it does not exist.`,
				);
			}
			env[key] = resolved;
		}
		for (const [key, relative] of Object.entries(rule.envPathsOptional ?? {})) {
			const resolved = path.join(path.dirname(launchFile), relative);
			if (!(key in env) && fs.existsSync(resolved)) env[key] = resolved;
		}
		for (const [key, value] of Object.entries(rule.config ?? {})) {
			if (!(key in config)) config[key] = value;
		}
		for (const { add, with: needs } of rule.fontAliases ?? []) {
			const families: string[] = config.fonts ?? [];
			if (needs && !needs.some((family) => families.includes(family))) continue;
			const added = Object.entries(add).flatMap(([family, names]) =>
				families.includes(family) ? names : [],
			);
			if (added.length) config.fonts = [...new Set([...families, ...added])];
		}
		// `env` is the caller's environment (a copy of process.env by default)
		// and is spread last into the launch environment, so appending here is
		// what keeps an LD_PRELOAD someone already has.
		for (const relative of rule.ldPreload ?? []) {
			const resolved = path.join(path.dirname(launchFile), relative);
			const preload = env.LD_PRELOAD ? String(env.LD_PRELOAD) : "";
			if (fs.existsSync(resolved) && !preload.split(":").includes(resolved)) {
				env.LD_PRELOAD = preload ? `${preload}:${resolved}` : resolved;
			}
		}
		for (const [key, name] of Object.entries(rule.envCacheDirs ?? {})) {
			if (key in env) continue;
			const cacheDir = userCacheDir(`camoufox-${name}`);
			fs.mkdirSync(cacheDir, { recursive: true });
			env[key] = cacheDir;
		}
		for (const [key, configKey] of Object.entries(rule.envFromConfig ?? {})) {
			if (configKey in config && !(key in env)) {
				env[key] = pyStr(config[configKey]);
			}
		}
	}
}

/**
 * Validates the type of the value. (Python's bool is an int, so a boolean
 * passes the numeric checks there, and here.)
 */
export function validateType(value: any, expectedType: string): boolean {
	if (value instanceof PyFloat) {
		// A Python float: int/uint only when it is integral (float.is_integer()).
		const v = value.value;
		if (expectedType === "double") return true;
		if (expectedType === "int") return Number.isInteger(v);
		if (expectedType === "uint") return Number.isInteger(v) && v >= 0;
		return false;
	}
	const isInt =
		typeof value === "boolean" ||
		typeof value === "bigint" ||
		(typeof value === "number" && Number.isInteger(value));
	switch (expectedType) {
		case "str":
			return typeof value === "string";
		case "int":
			return isInt;
		case "uint":
			return isInt && Number(value) >= 0;
		case "double":
			return typeof value === "number" || isInt;
		case "bool":
			return typeof value === "boolean";
		case "array":
			return Array.isArray(value);
		case "dict":
			return (
				typeof value === "object" && value !== null && !Array.isArray(value)
			);
		default:
			return false;
	}
}

// The five fields MaskConfig::MVoices() requires of every `voices` entry. It
// skips anything missing one of them, so a bare "Name:lang:type" string or a
// half-filled object registers nothing -- and a voice list that registers
// nothing leaves the host's native voices exposed (#731).
const VOICE_FIELDS = [
	"lang",
	"name",
	"voiceUri",
	"isDefault",
	"isLocalService",
] as const;

/**
 * Validates that every `voices` entry is a complete voice object.
 */
export function validateVoices(voices: any): void {
	if (!Array.isArray(voices)) {
		throw new InvalidPropertyType(
			`Invalid type for property voices. Expected array, got ${pyTypeName(voices)}`,
		);
	}
	voices.forEach((voice, index) => {
		if (typeof voice !== "object" || voice === null || Array.isArray(voice)) {
			throw new InvalidPropertyType(
				`Invalid voices[${index}]: expected an object with ` +
					`{${VOICE_FIELDS.join(", ")}}, got ${pyTypeName(voice)} ` +
					`(${pyRepr(voice)}). Camoucat needs full voice objects, not names.`,
			);
		}
		const missing = VOICE_FIELDS.filter((field) => !(field in voice));
		if (missing.length) {
			throw new InvalidPropertyType(
				`Invalid voices[${index}]: missing ${missing.join(", ")}. ` +
					`Every voice needs {${VOICE_FIELDS.join(", ")}}.`,
			);
		}
	});
}

/**
 * Validates a `voices:speechd` grid: {"languages": [[name, lang], ...],
 * "variants": [name, ...]}, the shape MaskConfig::MSpeechdVoices() expands.
 */
export function validateSpeechdVoices(grid: any): void {
	const { languages, variants } = grid ?? {};
	const ok =
		Array.isArray(languages) &&
		languages.every(
			(e: unknown) =>
				Array.isArray(e) &&
				e.length === 2 &&
				e.every((x) => typeof x === "string"),
		) &&
		Array.isArray(variants) &&
		variants.every((v: unknown) => typeof v === "string");
	if (!ok) {
		throw new InvalidPropertyType(
			'Invalid voices:speechd: expected {"languages": [[name, lang], ...], "variants": [name, ...]}',
		);
	}
}

/**
 * Gets the OS from the config if the user agent is set, otherwise returns the
 * OS of the current system.
 */
export function getTargetOs(config: Record<string, any>): TargetOS {
	if (config["navigator.userAgent"]) {
		return determineUaOs(config["navigator.userAgent"]);
	}
	return utilsDeps.osName();
}

/**
 * Determines the OS from the user agent string.
 */
export function determineUaOs(userAgent: string): TargetOS {
	// Python's ua_parser answers "Other" rather than nothing for an
	// unrecognised UA, so its `raise` never fires and "lin" is what runs.
	const parsed = new UAParser(userAgent).getOS().name || "Other";
	// ua-parser-js reports "macOS"; the Python ua_parser reports "Mac OS X".
	if (parsed.startsWith("Mac") || parsed.startsWith("macOS")) return "mac";
	if (parsed.startsWith("Windows")) return "win";
	return "lin";
}

/**
 * Determines a sane viewport size for Camoucat if being ran in headful mode.
 *
 * Bounds are CSS pixels, the unit Firefox lays its windows out in -- see
 * display.ts for why that differs from the monitor's physical size.
 */
export function getScreenCons(headless?: boolean): Screen | null {
	if (headless === true) {
		return null; // Skip if headless
	}
	const display = utilsDeps.largestDisplay();
	if (display === null) {
		return null; // Skip if the display can't be probed
	}
	return new Screen({ maxWidth: display.width, maxHeight: display.height });
}

/**
 * Updates the fonts for the target OS.
 */
function updateFonts(config: Record<string, any>, targetOs: string): void {
	const fonts = [...loadOsFonts()[targetOs]];

	// Merge with existing fonts (np.unique sorts)
	if ("fonts" in config) {
		config.fonts = [...new Set([...fonts, ...config.fonts])].sort(comparePyStr);
	} else {
		config.fonts = fonts;
	}
}

/**
 * Asserts that the passed fingerprint is a valid Firefox fingerprint, and
 * warns that passing one is not recommended.
 */
function checkCustomFingerprint(fingerprint: Record<string, any>): void {
	const userAgent = fingerprint?.navigator?.userAgent || "";
	const browserName = parseUaFamily(userAgent);
	if (browserName !== "Firefox") {
		throw new NonFirefoxFingerprint(
			`"${browserName}" fingerprints are not supported in Camoucat. ` +
				"Using fingerprints from a browser other than Firefox WILL lead to detection. " +
				"If this is intentional, pass `i_know_what_im_doing=True`.",
		);
	}

	LeakWarning.warn(loadWarnings().custom_fingerprint, false);
}

/** ua_parser.user_agent_parser.ParseUserAgent(ua)['family']. */
function parseUaFamily(userAgent: string): string {
	const name = new UAParser(userAgent).getBrowser().name;
	if (!name) return "Other";
	// ua-parser-js and uap-core name a few browsers differently.
	const map: Record<string, string> = {
		"Mobile Firefox": "Firefox Mobile",
		"Mobile Chrome": "Chrome Mobile",
		"Mobile Safari": "Mobile Safari",
	};
	return map[name] ?? name;
}

/**
 * general.cpu_identity for the identity's CPU: 0 compute as the host, 1 Intel
 * x86, 2 AMD x86, 3 ARM64 (every ARM64 CPU computes alike).
 */
export function cpuIdentityPref(config: Record<string, any>): number {
	const arch = config["cpu:arch"] ?? null;
	const maker = config["cpu:manufacturer"] ?? null;
	const table: Record<string, number> = LAUNCHER_CONSTANTS.cpuIdentityPref;
	if (arch === "arm") return table.arm;
	if (arch !== "x86" && arch !== null) return 0;
	const key = `x86/${pyStr(maker)}`;
	return Object.hasOwn(table, key) ? table[key] : 0;
}

/**
 * True when the build says its ARM64 emulation runs near native speed:
 * "armEmulation": "fast" in the capabilities.json it ships. A build without
 * the file (upstream's, camoucat-pro-free's before the speed-up) runs it 6-87x
 * slower than native on canvas blends.
 */
export function armEmulationFast(executablePath?: string | null): boolean {
	const capFile = executablePath
		? buildFile(executablePath, "capabilities.json")
		: utilsDeps.getPath("capabilities.json");
	let text: string;
	try {
		text = fs.readFileSync(capFile, "utf-8");
	} catch (e: any) {
		if (e?.code === "ENOENT") return false;
		throw e;
	}
	const capabilities = JSON.parse(text);
	return (
		capabilities !== null &&
		typeof capabilities === "object" &&
		!Array.isArray(capabilities) &&
		capabilities.armEmulation === "fast"
	);
}

/**
 * True when the build reads CAMOU_HEADLESS_RENDER_NODE: "headlessRenderNode":
 * true in the capabilities.json it ships (utils.py headless_render_node_supported).
 * No public build does, and for one that does not the variable changes nothing,
 * so a headless launch is not handed a GPU it would not draw on.
 */
export function headlessRenderNodeSupported(
	executablePath?: string | null,
): boolean {
	try {
		const capFile = executablePath
			? buildFile(executablePath, "capabilities.json")
			: utilsDeps.getPath("capabilities.json");
		const capabilities = JSON.parse(fs.readFileSync(capFile, "utf-8"));
		return (
			capabilities !== null &&
			typeof capabilities === "object" &&
			capabilities.headlessRenderNode === true
		);
	} catch {
		return false;
	}
}

/**
 * The executable a launch with these options runs, as far as it is known
 * before launchOptions() resolves it, without downloading (utils.py
 * _launch_build): executable_path, the build browser selects, or
 * CAMOUCAT_EXECUTABLE_PATH. null: the installed build.
 */
function launchBuild(options: {
	executable_path?: string | null;
	browser?: string | null;
}): string | null {
	if (options.executable_path) return String(options.executable_path);
	if (options.browser) {
		try {
			return utilsDeps.selectedLaunchPath(options.browser);
		} catch {
			return null;
		}
	}
	const named = (PRODUCT.getenv("EXECUTABLE_PATH") ?? "").trim();
	return named || null;
}

/** The OS names an `os` launch option may draw: all of them when it names none. */
function osNamesOf(os: unknown): string[] {
	const names =
		typeof os === "string" ? [os] : Array.isArray(os) ? [...os] : [];
	return names.length ? names : Object.values(OS_NAMES);
}

/** The architecture a caller's `cpu` names on `targetOs`, null if no such machine. */
function namedCpuArch(cpu: unknown, targetOs: string): string | null {
	try {
		return coherence.resolveCpu(cpu, targetOs)["cpu:arch"] ?? null;
	} catch {
		return null;
	}
}

/**
 * The llvmpipe the build bundles, as [library dir, driver dir], from
 * "softwareGl" in the capabilities.json it ships; null when it names none,
 * names a path outside the build, or the library is not there.
 *
 * camoucat-pro-free bundles a llvmpipe whose transform feedback takes 128
 * components; stock llvmpipe takes 64, and recorded Windows devices capture
 * 120 (Linux ones up to 128), so on a host rendering in software a program
 * those devices link failed to link.
 */
export function bundledSoftwareGl(
	executablePath?: string | null,
): [string, string] | null {
	const capFile = executablePath
		? buildFile(executablePath, "capabilities.json")
		: utilsDeps.getPath("capabilities.json");
	let capabilities: unknown;
	try {
		capabilities = JSON.parse(fs.readFileSync(capFile, "utf-8"));
	} catch (e: any) {
		if (
			e?.code === "ENOENT" ||
			e?.code === "ENOTDIR" ||
			e instanceof SyntaxError
		)
			return null;
		throw e;
	}
	const spec =
		capabilities &&
		typeof capabilities === "object" &&
		!Array.isArray(capabilities)
			? (capabilities as Record<string, any>).softwareGl
			: undefined;
	if (
		!spec ||
		typeof spec !== "object" ||
		typeof spec.lib !== "string" ||
		typeof spec.dri !== "string"
	)
		return null;
	const root = path.resolve(path.dirname(capFile));
	const lib = path.resolve(root, spec.lib);
	const dri = path.resolve(root, spec.dri);
	const inside = (dir: string) => dir.startsWith(root + path.sep);
	if (
		!inside(lib) ||
		!inside(dri) ||
		!fs.existsSync(path.join(lib, "libEGL.so.1"))
	)
		return null;
	return [lib, dri];
}

/**
 * `env` loading the build's bundled llvmpipe (bundledSoftwareGl) when this
 * Linux host's own WebGL renders on llvmpipe or is absent, else `env`
 * unchanged. Its
 * libEGL is found first on LD_LIBRARY_PATH and its driver through
 * LIBGL_DRIVERS_PATH. The host is read without it (hostGpu, cached), so a host
 * with a GPU, or a software rasterizer the caller chose that is not
 * llvmpipe, keeps its own driver. A host without WebGL loads it too: one
 * without a system GL driver (a runner or container without Mesa) renders on
 * the bundle, which needs none, where it had no WebGL at all.
 */
export async function withBundledSoftwareGl(
	executablePath: string,
	headless: boolean,
	env: Record<string, any>,
	prefs: Record<string, any>,
): Promise<Record<string, any>> {
	if (utilsDeps.hostOsKey() !== "lin") return env;
	const bundle = utilsDeps.bundledSoftwareGl(executablePath);
	if (bundle === null) return env;
	const gpu = await utilsDeps.hostGpu(executablePath, headless, env, prefs);
	if (gpu && !gpu[1].includes("llvmpipe")) return env;
	const [lib, dri] = bundle;
	const inherited = env.LD_LIBRARY_PATH;
	const bundled = {
		...env,
		LD_LIBRARY_PATH: inherited ? `${lib}:${inherited}` : lib,
		LIBGL_DRIVERS_PATH: dri,
	};
	rememberHostDriverEnv(bundled, env);
	return bundled;
}

/**
 * hostWebgl, and where `env` renders on the build's bundled llvmpipe, beside
 * each context the host's own driver's reading as `stock` (null without one),
 * which withBundledSoftwareGl took before loading the bundle.
 * webgl.withHostLimits claims that one; draws are still filtered by what the
 * bundle honours.
 */
export async function hostWebglAsStock(
	executablePath: string,
	headless: boolean,
	env: Record<string, any>,
	prefs: Record<string, any>,
): Promise<HostWebGl | null> {
	const reading = await utilsDeps.hostWebgl(
		executablePath,
		headless,
		env,
		prefs,
	);
	const hostDriverEnv = hostDriverEnvOf(env);
	if (reading === null || hostDriverEnv === null) return reading;
	const stock =
		(await utilsDeps.hostWebgl(
			executablePath,
			headless,
			hostDriverEnv,
			prefs,
		)) ?? {};
	return Object.fromEntries(
		Object.entries(reading).map(([ctx, onHost]) => [
			ctx,
			onHost ? { ...onHost, stock: stock[ctx] ?? null } : onHost,
		]),
	);
}

/**
 * general.cpu_identity the launcher sends by default.
 *
 * An ARM CPU the launcher drew (every Apple-GPU Mac) gets the ARM64
 * emulation when the build runs it fast (`armFast`, read only then), and
 * otherwise computes as the host: a slow emulation is a timing tell, and
 * computing as the host is the older mismatch. One the caller named always
 * gets it; cpuIdentityArmWhenDrawn forces it for drawn ones on any build.
 */
export function launchCpuIdentityPref(
	config: Record<string, any>,
	callerNamedCpu: boolean,
	armFast: () => boolean = () => false,
): number {
	const pref = cpuIdentityPref(config);
	if (pref !== LAUNCHER_CONSTANTS.cpuIdentityPref.arm || callerNamedCpu) {
		return pref;
	}
	return LAUNCHER_CONSTANTS.cpuIdentityArmWhenDrawn || armFast() ? pref : 0;
}

/**
 * media.libvpx.realtime_only: Firefox builds libvpx realtime-only for Windows
 * and Linux on ARM64 (not macOS), which changes the WebCodecs VP8/VP9 encoders'
 * output and rejects quality-mode VP8 outright.
 */
export function vpxRealtimeOnly(
	config: Record<string, any>,
	targetOs: string,
): boolean {
	return (
		config["cpu:arch"] === "arm" && (targetOs === "win" || targetOs === "lin")
	);
}

const CPU_OS_NAMES: Record<string, string> = {
	windows: "win",
	macos: "mac",
	linux: "lin",
};

/**
 * The OSes a machine with this CPU can run, among those asked for, as
 * utils._os_for_cpu. Throws ValueError when the CPU is malformed or none of
 * them can. With no OS asked for, only OSes with a GPU fpgen recorded beside
 * such a CPU are drawn: an ARM identity is a Mac, or Linux rendering with
 * llvmpipe, until Windows-on-ARM or Linux-on-ARM GPUs are recorded.
 */
export async function osForCpu(
	cpu: unknown,
	osValue: ListOrString | null | undefined,
	cores: number | null = null,
	coresNote = "",
): Promise<ListOrString> {
	const asked =
		typeof osValue === "string"
			? [osValue]
			: osValue?.length
				? [...osValue]
				: Object.keys(CPU_OS_NAMES);
	checkValidOs(asked);
	const errors: string[] = [];
	const fits: string[] = [];
	for (const name of asked) {
		let resolved: Record<string, string>;
		try {
			resolved = coherence.resolveCpu(cpu, CPU_OS_NAMES[name]);
		} catch (e) {
			if (!(e instanceof ValueError)) throw e;
			errors.push(e.message);
			continue;
		}
		// An x86 Mac is Intel's, so a count no Intel Mac has rules macOS out
		// (lang315/camoufox 492cda18d, #697).
		if (
			name === "macos" &&
			resolved["cpu:arch"] === "x86" &&
			cores !== null &&
			!coherence.INTEL_MAC_DGPU_CORES.has(cores)
		) {
			errors.push(`no Intel Mac reports ${cores} logical cores. ${coresNote}`);
			continue;
		}
		if (osValue === null || osValue === undefined) {
			const gpus = await utilsDeps.firefoxGpus(CPU_OS_NAMES[name]);
			if (
				!gpus.some(([, r]) =>
					coherence.gpuFitsCpu(
						r,
						CPU_OS_NAMES[name],
						resolved["cpu:arch"],
						resolved["cpu:manufacturer"],
					),
				)
			) {
				errors.push(`fpgen has recorded no ${name} GPU beside that CPU`);
				continue;
			}
		}
		fits.push(name);
	}
	if (!fits.length) {
		throw new ValueError(
			`cpu=${pyRepr(cpu)}: ${[...new Set(errors)].join("; ")}`,
		);
	}
	return fits.length === 1 ? fits[0] : fits;
}

/**
 * Checks if the target OS is valid.
 */
export function checkValidOs(osValue: ListOrString): void {
	if (typeof osValue !== "string") {
		for (const osName of osValue) checkValidOs(osName);
		return;
	}
	// Assert that the OS is lowercase (str.islower(): has a cased char, none upper)
	if (
		!(osValue !== osValue.toUpperCase() && osValue === osValue.toLowerCase())
	) {
		throw new InvalidOS(`OS values must be lowercase: '${osValue}'`);
	}
	// Assert that the OS is supported by Camoucat
	if (!["windows", "macos", "linux"].includes(osValue)) {
		throw new InvalidOS(`Camoucat does not support the OS: '${osValue}'`);
	}
}

/**
 * Sets a new key/value into the target, given that the key does not exist.
 */
export function setInto(
	target: Record<string, any>,
	key: string,
	value: any,
): void {
	if (!(key in target)) target[key] = value;
}

/** The host of a SOCKS5 proxy, or null when `proxy` is not one. */
/** Whether a Playwright proxy server is an HTTP(S) proxy (a bare host:port is one), which carries no UDP. */
export function proxyCarriesNoUdp(server: string): boolean {
	const scheme = server.includes("://")
		? server.split("://", 1)[0].toLowerCase()
		: "http";
	return scheme === "http" || scheme === "https";
}

export function socks5Host(
	proxy: ProxyConfig | undefined | null,
): string | null {
	if (!proxy) {
		return null;
	}
	let url: URL;
	try {
		url = new URL(String(proxy.server ?? ""));
	} catch {
		return null;
	}
	// URL keeps the brackets of an IPv6 host; Python's urlsplit drops them.
	return url.protocol === "socks5:"
		? url.hostname.replace(/^\[|\]$/g, "")
		: null;
}

/**
 * Who resolves the names a proxied browser visits (docs/proxy-dns.md).
 *
 * "exit", the default: the proxy is given names. "doh", behind a SOCKS5 proxy
 * only: the browser, by DoH through the proxy, as a Firefox at the exit
 * resolves its own. It gets HTTPS records, so it sends ECH and starts HTTP/3
 * where that Firefox does, and the proxy is given addresses. Not the default:
 * a proxy that cannot reach the DoH host then fails every page.
 */
export async function applyProxyDns(
	proxyDns: string | undefined | null,
	proxy: ProxyConfig | undefined | null,
	config: Record<string, any>,
	firefoxUserPrefs: Record<string, any>,
	exitLookedUp: boolean,
): Promise<void> {
	if (proxyDns != null && proxyDns !== "doh" && proxyDns !== "exit") {
		throw new ValueError(
			`proxy_dns must be 'doh' or 'exit', not ${JSON.stringify(proxyDns)}.`,
		);
	}
	const host = socks5Host(proxy);
	if (host === null) {
		if (proxyDns === "doh") {
			throw new ValueError("proxy_dns='doh' needs a socks5:// proxy.");
		}
		return;
	}
	if (proxyDns !== "doh") {
		return;
	}
	mergeInto(firefoxUserPrefs, PROXY_DOH_PREFS);
	// The proxy's own name cannot be asked through the proxy.
	if (!(validIPv4(host) || validIPv6(host))) {
		setInto(firefoxUserPrefs, "network.trr.excluded-domains", host);
	}
	// The browser picks the address now, so it has to know whether the exit
	// can reach an IPv6 one. Asked only of an exit the launch looks up (geoip).
	if (
		exitLookedUp &&
		!("network:ipv4Only" in config) &&
		!("webrtc:ipv6" in config) &&
		(await utilsDeps.publicIpv6(ProxyHelper.asString(proxy as ProxyConfig))) ===
			null
	) {
		config["network:ipv4Only"] = true;
	}
}

/**
 * Send a connection's TLS ClientHello behind its SOCKS5 CONNECT request,
 * before the proxy's reply. Only for a proxy that forwards what it has
 * received once it has connected (docs/proxy-dns.md).
 */
export function applyProxyOptimisticData(
	enabled: boolean | undefined | null,
	proxy: ProxyConfig | undefined | null,
	firefoxUserPrefs: Record<string, any>,
): void {
	if (!enabled) {
		return;
	}
	if (proxy != null && socks5Host(proxy) === null) {
		throw new ValueError("proxy_optimistic_data needs a socks5:// proxy.");
	}
	firefoxUserPrefs["network.proxy.socks5_optimistic_data"] = true;
}

/**
 * Whether this host has a public IPv6 address that geolocates where the IPv4
 * identity does. Warns when it has one that does not.
 */
async function keepsIPv6(
	geoConfig: Record<string, any>,
	geoipDb: string | undefined,
	iKnowWhatImDoing: boolean,
): Promise<boolean> {
	const ipv6 = await utilsDeps.publicIpv6();
	if (ipv6 === null) {
		return false;
	}
	let ipv6Config: Record<string, any> = {};
	try {
		ipv6Config = (await utilsDeps.getGeolocation(ipv6, geoipDb)).asConfig();
	} catch (error) {
		if (!(error instanceof UnknownIPLocation)) {
			throw error;
		}
	}
	if (
		["timezone", "locale:region"].every(
			(key) => ipv6Config[key] === geoConfig[key],
		)
	) {
		return true;
	}
	LeakWarning.warn(loadWarnings().ipv6_elsewhere, iKnowWhatImDoing);
	return false;
}

/**
 * Warns for each coherence violation the launch left in place because the
 * caller set the values involved. Camoucat does not overwrite what the caller
 * passed, but an identity no real machine presents is detectable, and a caller
 * that records its identities needs to know that it holds one (#956).
 */
function warnKeptIncoherent(violations: coherence.Violation[]): void {
	for (const violation of violations) {
		if (!violation.kept?.length) continue;
		const keys = violation.kept.join(", ");
		warn(
			loadWarnings()
				.caller_value_incoherent.replaceAll("{keys}", keys)
				.replace("{detail}", () => violation.detail),
			"LeakWarning",
		);
	}
}

/**
 * Warn that a caller's user agent names another Firefox than the one that runs,
 * whose features any page can test for (daijro/camoucat#1170).
 */
function warnOtherFirefox(userAgent: string, major: string): void {
	const claimed = /Firefox\/(\d+)/.exec(userAgent);
	if (!claimed || claimed[1] === major) return;
	warn(
		loadWarnings()
			.caller_value_incoherent.replaceAll("{keys}", "navigator.userAgent")
			.replace(
				"{detail}",
				`the user agent claims Firefox ${claimed[1]}, and the browser behaves as Firefox ${major}`,
			),
		"LeakWarning",
	);
}

/**
 * Warns the user if they are manually setting properties that Camoucat already
 * sets internally.
 */
function warnManualConfig(config: Record<string, any>): void {
	// Manual locale setting
	if (
		isDomainSet(
			config,
			"navigator.language",
			"headers.Accept-Language",
			"locale:",
		)
	) {
		LeakWarning.warn(loadWarnings().locale, false);
	}
	// Manual geolocation and timezone setting
	if (isDomainSet(config, "geolocation:", "timezone")) {
		LeakWarning.warn(loadWarnings().geolocation, false);
	}
	// Manual User-Agent setting
	if (isDomainSet(config, "headers.User-Agent")) {
		LeakWarning.warn(loadWarnings()["header-ua"], false);
	}
	// Manual navigator setting
	if (isDomainSet(config, "navigator.")) {
		LeakWarning.warn(loadWarnings().navigator, false);
	}
	// Touchscreen digitizer spoofing. Called out separately from the blanket
	// navigator warning because the knock-on effects reach past navigator into
	// CSS pointer media queries and the TouchEvent interfaces.
	if (isDomainSet(config, "navigator.maxTouchPoints")) {
		LeakWarning.warn(loadWarnings().max_touch_points, false);
	}
	if (pyTruthy(config.instantAnimations)) {
		LeakWarning.warn(loadWarnings().instant_animations, false);
	}
	// Manual screen/window setting
	if (isDomainSet(config, "screen.", "window.", "document.body.")) {
		LeakWarning.warn(loadWarnings().viewport, false);
	}
}

const WINDOW_DIM_KEYS = [
	"window.outerWidth",
	"window.outerHeight",
	"window.innerWidth",
	"window.innerHeight",
];

/** The CAMOU_CONFIG chunks of a set of launch options, reassembled in order. */
/**
 * The navigator.hardwareConcurrency these launch options report, if any. One
 * process has one core count, which a page measures with workers whatever a
 * context claims (fixHardwareConcurrency), so NewContext reports it too.
 */
/**
 * The CPU architecture a browser launched with these options computes as, from
 * its general.cpu_identity, or null when it computes as the host (0).
 */
/**
 * Reads, when first called, what the host WebGL of a browser launched from
 * these options honours (hostWebgl), for its contexts' draws; null with WebGL
 * off. The reading is the one launchOptions cached, when it took one.
 */
export function launchHostWebgl(
	fromOptions: Record<string, any>,
): (() => Promise<HostWebGl | null>) | null {
	const prefs = fromOptions.firefoxUserPrefs ?? {};
	if (prefs["webgl.disabled"]) return null;
	return () =>
		hostWebglAsStock(
			fromOptions.executablePath,
			fromOptions.headless,
			fromOptions.env,
			prefs,
		);
}

export function launchCpuArch(fromOptions: Record<string, any>): string | null {
	const pref = fromOptions.firefoxUserPrefs?.["general.cpu_identity"];
	if (!pref) return null;
	const table: Record<string, number> = LAUNCHER_CONSTANTS.cpuIdentityPref;
	const key = Object.keys(table).find((k) => table[k] === pref);
	return key ? key.split("/")[0] : null;
}

export function launchCores(fromOptions: Record<string, any>): number | null {
	const blob = camouConfigBlob(fromOptions);
	let config: unknown;
	try {
		config = blob ? JSON.parse(blob) : {};
	} catch (error) {
		if (error instanceof SyntaxError) return null;
		throw error;
	}
	if (typeof config !== "object" || config === null || Array.isArray(config))
		return null;
	const cores = (config as Record<string, unknown>)[
		"navigator.hardwareConcurrency"
	];
	return typeof cores === "number" && Number.isInteger(cores) && cores > 0
		? cores
		: null;
}

export function camouConfigBlob(fromOptions: Record<string, any>): string {
	const env: Record<string, any> = fromOptions.env ?? {};
	return Object.entries(env)
		.filter(([k]) => k.startsWith("CAMOU_CONFIG_"))
		.map(
			([k, v]) =>
				[
					Number.parseInt(k.slice(k.lastIndexOf("_") + 1), 10),
					String(v),
				] as const,
		)
		.sort((a, b) => a[0] - b[0])
		.map(([, v]) => v)
		.join("");
}

/** The CAMOU_CONFIG these launch options carry. */
export function launchConfig(
	fromOptions: Record<string, any>,
): Record<string, any> {
	const blob = camouConfigBlob(fromOptions);
	return blob ? JSON.parse(blob) : {};
}

/** The OS of the identity these launch options claim, the host's when they
 * claim no user agent. */
export function launchOs(fromOptions: Record<string, any>): OsName {
	return OS_NAMES[getTargetOs(launchConfig(fromOptions))];
}

/**
 * The core count the browser must be pinned to for these launch options, or
 * null: the identity's navigator.hardwareConcurrency when this host can honour
 * it (see cpu_affinity), so a page measuring parallelism sees the reported
 * number.
 */
export function pinnedCoreCount(
	fromOptions: Record<string, any>,
): number | null {
	const blob = camouConfigBlob(fromOptions);
	if (!blob || !cpuAffinity.supported()) return null;
	let value: unknown;
	try {
		const parsed = JSON.parse(blob);
		value =
			parsed && typeof parsed === "object" && !Array.isArray(parsed)
				? parsed["navigator.hardwareConcurrency"]
				: undefined;
	} catch {
		return null;
	}
	// The host's count, not this process's live mask: a concurrent pinned
	// launch narrows that while its browser spawns.
	const cores = cpuAffinity.hostCoreCount();
	if (
		typeof value === "number" &&
		Number.isInteger(value) &&
		value >= 1 &&
		value < cores
	) {
		return value;
	}
	return null;
}

/**
 * Whether the CAMOU_CONFIG in a set of launch options spoofs any window
 * dimension. The config is chunked across CAMOU_CONFIG_<n> env vars, so
 * reassemble it in index order before looking.
 */
export function spoofsWindowDimensions(
	fromOptions: Record<string, any>,
): boolean {
	const blob = camouConfigBlob(fromOptions);
	if (!blob) return false;
	return WINDOW_DIM_KEYS.some((key) => blob.includes(key));
}

/** Fill STOCK_MEDIA_DEFAULTS into any media option the caller left unset. */
function withStockMediaDefaults(
	opts: Record<string, any>,
): Record<string, any> {
	const out = { ...opts };
	for (const [option, value] of Object.entries(STOCK_MEDIA_DEFAULTS)) {
		if (out[option] === undefined) out[option] = value;
	}
	return out;
}

/**
 * Default newPage()/newContext() to the host's own media features.
 *
 * Explicit colorScheme / reducedMotion / forcedColors / contrast from the caller
 * always wins; this only replaces Playwright's silent defaults.
 */
export function attachStockMediaDefaults<T>(target: T): T {
	for (const name of ["newPage", "newContext"] as const) {
		const original = (target as any)[name];
		if (typeof original !== "function") continue;
		(target as any)[name] = (options?: Record<string, any>, ...rest: any[]) =>
			original.call(target, withStockMediaDefaults(options ?? {}), ...rest);
	}
	return target;
}

const SOCKS5_AUTH = Symbol.for("camoucat.socks5Auth");

/**
 * Let newContext()/newPage() of `target` take a SOCKS5 proxy with a username
 * and password (python/camoucat/src/utils.py attach_socks5_auth).
 *
 * Playwright refuses one ("Browser does not support socks5 proxy
 * authentication"). The context is made with the proxy alone, and an init
 * script hands Juggler the credentials before newContext() resolves
 * (socks5Auth, proxyAuthInitScript). Playwright's newPage() makes its context
 * through newContext(), so it is covered too.
 */
export function attachSocks5Auth<T>(target: T): T {
	const owner = target as any;
	const original = owner?.newContext;
	if (typeof original !== "function" || original[SOCKS5_AUTH]) return target;
	const newContext = async (options?: Record<string, any>, ...rest: any[]) => {
		const [proxy, auth] = socks5Auth(options?.proxy);
		const context = await original.call(
			target,
			options && auth ? { ...options, proxy } : options,
			...rest,
		);
		if (auth) await context.addInitScript(proxyAuthInitScript(auth));
		return context;
	};
	(newContext as any)[SOCKS5_AUTH] = true;
	owner.newContext = newContext;
	return target;
}

// Where a browser or context keeps the geometry its pages claim
// (launchGeometry), where NewContext() leaves its identity's for the
// newContext() it is about to make, and the mark of a fitted browser
// (python/camoucat/src/utils.py _GEOMETRY, _NEXT_CONTEXT).
const CAMOUFOX_GEOMETRY = Symbol.for("camoucat.geometry");
const CAMOUFOX_NEXT_CONTEXT = Symbol.for("camoucat.nextContext");
const CAMOUFOX_VIEWPORT_FIT = Symbol.for("camoucat.viewportFit");

/** The viewport Playwright gives a context that asks for neither a viewport nor none. */
export const PLAYWRIGHT_DEFAULT_VIEWPORT = { width: 1280, height: 720 };

/** What an identity claims around its pages (launchGeometry). */
export interface Geometry {
	os: TargetOS;
	screen: [number, number];
	window: Box | null;
}

/**
 * What a launch's identity claims around its pages, from the CAMOU_CONFIG in
 * the launch options; null when the identity claims no screen
 * (python/camoucat/src/utils.py launch_geometry).
 *
 * The window is where CamoufoxWindow.sys.mjs puts the browser's real window,
 * which every page reports in outerWidth/outerHeight: the identity's outer
 * size, or, where the identity sets the content area instead, that with the
 * recorded chrome around it.
 */
export function launchGeometry(
	fromOptions: Record<string, any>,
): Geometry | null {
	const blob = camouConfigBlob(fromOptions);
	let config: any;
	try {
		config = blob ? JSON.parse(blob) : {};
	} catch {
		return null;
	}
	if (!isPlainObject(config)) return null;
	const width = config["screen.width"];
	const height = config["screen.height"];
	if (!(width && height)) return null;
	const osKey = getTargetOs(config);
	const sides = [
		["Width", "X", "Left", "Right"],
		["Height", "Y", "BorderTop", "Bottom"],
	] as const;
	const size: number[] = [];
	const place: number[] = [];
	sides.forEach(([axis, position, near, far], i) => {
		const inner = config[`window.inner${axis}`];
		let outer = config[`window.outer${axis}`];
		let at = config[`window.screen${position}`] || 0;
		if (!inner && outer && config["window.maximized"]) {
			// A maximized Windows window hangs its borders off the screen's
			// edges, as stock's does (presentWindowFrame): the screen holds the
			// rest of it, the available area, not the whole outer size.
			const hang = config[`window.frame${near}`] || 0;
			at += hang;
			outer -= hang + (config[`window.frame${far}`] || 0);
		}
		size.push(inner ? inner + RECORDED_WINDOW_CHROME[osKey][i] : outer);
		place.push(at);
	});
	const window: Box | null = size.every(Boolean)
		? { x: place[0], y: place[1], width: size[0], height: size[1] }
		: null;
	return { os: osKey, screen: [width, height], window };
}

function boxSize(value: any): [number, number] | null {
	if (isPlainObject(value) && value.width && value.height)
		return [Math.trunc(value.width), Math.trunc(value.height)];
	return null;
}

function fmtSize(size: readonly number[]): string {
	return `${size[0]}x${size[1]}`;
}

function warnViewportScreen(
	geometry: Geometry,
	viewport: readonly number[],
	claimed: readonly number[],
	reason: string,
): void {
	LeakWarning.warn(
		warningText("viewport_screen", {
			viewport: fmtSize(viewport),
			screen: fmtSize(claimed),
			os: OS_NAMES[geometry.os],
			chrome: fmtSize(RECORDED_WINDOW_CHROME[geometry.os]),
			taskbar: BASELINE_TASKBAR_HEIGHT[geometry.os],
			reason,
		}),
	);
}

function warnViewportWindow(
	viewport: readonly number[],
	window: Box | null,
): void {
	if (window && (viewport[0] > window.width || viewport[1] > window.height))
		LeakWarning.warn(
			warningText("viewport_window", {
				viewport: fmtSize(viewport),
				window: fmtSize([window.width, window.height]),
			}),
		);
}

/**
 * `options` with a viewport the browser's window holds
 * (python/camoucat/src/utils.py fit_context_viewport).
 *
 * The launch window is process-wide: a context cannot resize it, and its
 * pages report it in outerWidth/outerHeight. A viewport larger than it is a
 * page larger than its own window, inner > outer, which no real device shows,
 * so the viewport (the caller's, or Playwright's default) is clamped inside
 * the window, with a warning naming both. The caller's object is not changed.
 */
export function fitContextViewport(
	geometry: Geometry,
	options: Record<string, any>,
): Record<string, any> {
	const { window } = geometry;
	// `viewport: null` is the JS API's no viewport.
	if (!window || options.viewport === null) return options;
	const viewport =
		boxSize(options.viewport) ??
		(boxSize(PLAYWRIGHT_DEFAULT_VIEWPORT) as [number, number]);
	const fitted: [number, number] = [
		Math.min(viewport[0], window.width),
		Math.min(viewport[1], window.height),
	];
	if (fitted[0] === viewport[0] && fitted[1] === viewport[1]) return options;
	LeakWarning.warn(
		warningText("viewport_window_clamped", {
			viewport: fmtSize(viewport),
			window: fmtSize([window.width, window.height]),
			fitted: fmtSize(fitted),
		}),
	);
	return { ...options, viewport: { width: fitted[0], height: fitted[1] } };
}

/**
 * The screen a new context must claim so that its pages fit on it, or null
 * when the identity's own already holds them
 * (python/camoucat/src/utils.py fit_context_screen).
 *
 * A viewport sits in a window the recorded chrome larger (screenFloor), and
 * the pages report the browser's window as theirs, so the screen holds both;
 * one that does not is replaced with a recorded screen that does
 * (drawScreen). Playwright's own `screen` option, which Juggler does not
 * apply, is the screen the caller chose: it is claimed as given. The
 * viewport is never changed here (fitContextViewport keeps it inside the
 * window first), so where no screen can hold it, this warns.
 */
export function fitContextScreen(
	geometry: Geometry,
	options: Record<string, any>,
): [number, number] | null {
	const { os: osKey, screen, window } = geometry;
	// `viewport: null` is the JS API's no viewport; left out, Playwright's default.
	const viewport =
		options.viewport === null
			? null
			: (boxSize(options.viewport) ?? boxSize(PLAYWRIGHT_DEFAULT_VIEWPORT));
	const floor = screenFloor(
		osKey,
		viewport && { width: viewport[0], height: viewport[1] },
		window,
	);
	const holds = (size: readonly number[]) =>
		size[0] >= floor[0] && size[1] >= floor[1];
	const shown = viewport ?? (window ? [window.width, window.height] : [0, 0]);

	let claimed: [number, number] | null = null;
	const requested = boxSize(options.screen);
	if (requested) {
		claimed =
			requested[0] !== screen[0] || requested[1] !== screen[1]
				? requested
				: null;
		if (!holds(requested))
			warnViewportScreen(
				geometry,
				shown,
				requested,
				"this one is the screen= the context was given, so it is kept",
			);
	} else if (!holds(screen)) {
		claimed = drawScreen(osKey, floor);
		if (claimed === null)
			warnViewportScreen(
				geometry,
				shown,
				screen,
				`no recorded ${OS_NAMES[osKey]} screen is ${fmtSize(floor)} or larger`,
			);
	}
	return claimed;
}

/**
 * The init script that makes a context claim a `width` x `height` screen
 * (screen-spoofing.patch; the available rect follows it).
 */
export function screenInitScript(width: number, height: number): string {
	return `if (typeof window.setScreenDimensions === "function") window.setScreenDimensions(${Math.trunc(width)}, ${Math.trunc(height)});`;
}

/**
 * Make every newContext()/newPage() of `target` claim a screen its pages fit
 * on (python/camoucat/src/utils.py attach_viewport_fit).
 *
 * `geometry` is what the launch's identity claims (launchGeometry). A context
 * claims that, or the identity NewContext() hands over, with its viewport kept
 * inside the browser's window (fitContextViewport) and the screen
 * fitContextScreen() decides set through the per-context screen setter. The
 * context keeps what it claims, for setViewportSize().
 */
export function attachViewportFit<T>(target: T, geometry?: Geometry | null): T {
	const owner = target as any;
	if (geometry) owner[CAMOUFOX_GEOMETRY] = geometry;
	const original = owner?.newContext;
	// Marked on the browser, not the method: one check per context, however
	// many other wrappers sit around it.
	if (typeof original !== "function" || owner[CAMOUFOX_VIEWPORT_FIT])
		return target;
	owner[CAMOUFOX_VIEWPORT_FIT] = true;
	owner.newContext = async (options?: Record<string, any>, ...rest: any[]) => {
		// Read before the first await: NewContext() set it just before this call.
		const claimed: Geometry | null =
			owner[CAMOUFOX_NEXT_CONTEXT] ?? owner[CAMOUFOX_GEOMETRY] ?? null;
		delete owner[CAMOUFOX_NEXT_CONTEXT];
		const fitted = claimed
			? fitContextViewport(claimed, options ?? {})
			: options;
		const screen = claimed ? fitContextScreen(claimed, fitted ?? {}) : null;
		const context = await original.call(target, fitted, ...rest);
		if (screen) await context.addInitScript(screenInitScript(...screen));
		if (claimed)
			context[CAMOUFOX_GEOMETRY] = {
				...claimed,
				screen: screen ?? claimed.screen,
			};
		return context;
	};
	return target;
}

/**
 * Warn when page.setViewportSize() asks for a page its context's screen or
 * window cannot hold. The screen setter is sealed once a page has loaded, so
 * a context keeps the screen it started with.
 */
export function checkViewportSize(
	geometry: Geometry | null | undefined,
	size: any,
	reason = "set_viewport_size() comes after the context's pages have loaded, so the screen stays",
): void {
	const viewport = boxSize(size);
	if (!(geometry && viewport)) return;
	const floor = screenFloor(geometry.os, {
		width: viewport[0],
		height: viewport[1],
	});
	if (geometry.screen[0] < floor[0] || geometry.screen[1] < floor[1])
		warnViewportScreen(geometry, viewport, geometry.screen, reason);
	warnViewportWindow(viewport, geometry.window);
}

/**
 * A persistent context's pages claim the launch's identity: keep it for
 * setViewportSize(), and warn when the launch's own viewport does not fit it.
 * launchOptions() draws the identity around a viewport it is given, so this
 * only catches one the options were built without.
 */
export function attachPersistentGeometry<T>(
	context: T,
	fromOptions: Record<string, any>,
): T {
	const geometry = launchGeometry(fromOptions);
	if (geometry) {
		(context as any)[CAMOUFOX_GEOMETRY] = geometry;
		checkViewportSize(
			geometry,
			fromOptions.viewport,
			"this persistent launch was given an identity drawn without the viewport",
		);
	}
	return context;
}

/** The OS keys an `os` launch option may draw: all of them when it names none. */
function osKeys(os: string | readonly string[] | null | undefined): TargetOS[] {
	const names = typeof os === "string" ? [os] : [...(os ?? [])];
	const keys = names
		.filter((name) => name in OS_CODE)
		.map((name) => OS_CODE[name] as TargetOS);
	return keys.length ? keys : (Object.keys(OS_NAMES) as TargetOS[]);
}

/**
 * The bound on a launch identity's screen that holds a `viewport` page in its
 * window (the caller's `window`, or one the recorded chrome larger), for
 * whichever OS the draw picks, within the caller's or the display's `screen`
 * bound (python/camoucat/src/utils.py viewport_screen_bound).
 */
export function viewportScreenBound(
	viewport: [number, number],
	os: string | readonly string[] | null | undefined,
	screen: Screen | null,
	window: readonly [number, number] | null | undefined,
): Screen {
	const floors = osKeys(os).map((key) => {
		const [chromeW, chromeH] = RECORDED_WINDOW_CHROME[key];
		const outer = window ?? [viewport[0] + chromeW, viewport[1] + chromeH];
		return screenFloor(
			key,
			{ width: viewport[0], height: viewport[1] },
			{ width: outer[0], height: outer[1] },
		);
	});
	return new Screen({
		minWidth: Math.max(...floors.map((f) => f[0]), screen?.minWidth ?? 0),
		maxWidth: screen?.maxWidth ?? null,
		minHeight: Math.max(...floors.map((f) => f[1]), screen?.minHeight ?? 0),
		maxHeight: screen?.maxHeight ?? null,
	});
}

/**
 * The OS a NewContext() identity may claim, and a bound on the screen it draws
 * so that the screen holds the context's pages: the viewport the caller asks
 * for, with the recorded chrome around it, and the browser's window, which the
 * pages report as theirs (screenFloor).
 *
 * The window is process-wide and no context moves it, so the screen has to
 * hold it where it is. Without a known OS, the identity draws among the OSes
 * with a recorded screen that does, on a bound that holds it for each. An OS
 * with none throws: no real device of it can claim that window.
 */
export function contextScreenBound(
	browser: any,
	os: string | null | undefined,
	contextOptions: Record<string, any>,
): [string | string[] | null | undefined, Screen | null] {
	const geometry: Geometry | undefined = browser?.[CAMOUFOX_GEOMETRY];
	const window = geometry?.window ?? null;
	const viewport = boxSize(contextOptions.viewport);
	if (!(viewport || window)) return [os, null];
	const named: TargetOS[] | null =
		os && os in OS_CODE
			? [OS_CODE[os] as TargetOS]
			: os && os in OS_NAMES
				? [os as TargetOS]
				: null;
	const keys = named ?? (Object.keys(OS_NAMES) as TargetOS[]);
	const floors = new Map(
		keys.map((key) => [
			key,
			screenFloor(
				key,
				viewport && { width: viewport[0], height: viewport[1] },
				window,
			),
		]),
	);
	const holding = keys.filter((key) =>
		drawScreen(key, floors.get(key) as [number, number]),
	);
	if (!holding.length) {
		const pages: string[] = [];
		if (window)
			pages.push(
				`the browser's window, ${fmtSize([window.width, window.height])} at ` +
					`${window.x || 0},${window.y || 0}, which every context shares`,
			);
		if (viewport)
			pages.push(`a ${fmtSize(viewport)} viewport in the recorded chrome`);
		const needs = keys
			.map(
				(key) => `${fmtSize(floors.get(key) as number[])} for ${OS_NAMES[key]}`,
			)
			.join(", ");
		throw new Error(
			`No recorded ${keys.map((key) => OS_NAMES[key]).join(" or ")} screen holds this context's pages ` +
				`(${pages.join(" and ")}): with the taskbar the browser keeps for the claimed OS, that needs ` +
				`${needs}. Give the context another OS, or launch the browser with a smaller window.`,
		);
	}
	let drawOs: string | string[] | null | undefined = os;
	if (!named && holding.length < keys.length)
		drawOs =
			holding.length === 1
				? OS_NAMES[holding[0]]
				: holding.map((key) => OS_NAMES[key]);
	const held = holding.map((key) => floors.get(key) as [number, number]);
	return [
		drawOs,
		new Screen({
			minWidth: Math.max(...held.map((f) => f[0])),
			minHeight: Math.max(...held.map((f) => f[1])),
		}),
	];
}

/**
 * The display scale a headless launch renders at, 0 where only the host knows
 * it. Undefined for a launch with a window: a context at another scale resizes
 * that window past the monitor it is on, which nothing bounds here.
 */
export function launchScale(
	fromOptions: Record<string, any>,
): number | undefined {
	if (fromOptions.headless !== true) return undefined;
	const pref = Number(
		fromOptions.firefoxUserPrefs?.["layout.css.devPixelsPerPx"],
	);
	return pref > 0 ? pref : 0;
}

/**
 * Render a NewContext() identity at the display scale it was drawn with.
 *
 * A MacBook's 1512x982 is only recorded at 2, and a context without a scale of
 * its own renders at the launch's. Playwright takes one only with a viewport,
 * so the context gets the size its pages have in the browser's window, which
 * every context shares.
 */
export function claimContextScale(
	browser: any,
	fingerprint: {
		config: Record<string, any>;
		context_options: Record<string, any>;
	},
): void {
	const scale: number | undefined = browser._camoucatLaunchScale;
	const { config, context_options: options } = fingerprint;
	const drawn = config["window.devicePixelRatio"];
	const window = (browser[CAMOUFOX_GEOMETRY] as Geometry | undefined)?.window;
	if (
		scale === undefined ||
		!drawn ||
		drawn === scale ||
		!window ||
		"deviceScaleFactor" in options
	)
		return;
	const [chromeW, chromeH] =
		RECORDED_WINDOW_CHROME[
			OS_CODE[
				targetOsFromPlatform(String(config["navigator.platform"] ?? ""))
			] as TargetOS
		];
	options.viewport = {
		width: window.width - chromeW,
		height: window.height - chromeH,
	};
	options.deviceScaleFactor = drawn;
}

/**
 * Tell attachViewportFit() what the next context of `browser` claims: the
 * NewContext() identity in `fingerprint`, in the browser's window.
 */
export function handOverContextGeometry(
	browser: any,
	fingerprint: { config: Record<string, any>; preset: Record<string, any> },
): void {
	const config = fingerprint.config;
	const screen = fingerprint.preset?.screen ?? {};
	const width = screen.width || config["screen.width"];
	const height = screen.height || config["screen.height"];
	if (!(width && height)) {
		delete browser[CAMOUFOX_NEXT_CONTEXT];
		return;
	}
	const geometry: Geometry | undefined = browser[CAMOUFOX_GEOMETRY];
	browser[CAMOUFOX_NEXT_CONTEXT] = {
		os: OS_CODE[
			targetOsFromPlatform(String(config["navigator.platform"] ?? ""))
		] as TargetOS,
		screen: [width, height],
		window: geometry?.window ?? null,
	} satisfies Geometry;
}

/** Drop a handOverContextGeometry() that no newContext() took. */
export function takeBackContextGeometry(browser: any): void {
	delete browser[CAMOUFOX_NEXT_CONTEXT];
}

/**
 * page.setViewportSize() on a page of a Camoufox launch: checkViewportSize()
 * against what the page's context claims (attachDriverDefaults in
 * driver_defaults.ts calls it where the client sends the request).
 */
export function checkPageViewportSize(page: any, size: any): void {
	checkViewportSize(page?._browserContext?.[CAMOUFOX_GEOMETRY], size);
}

/**
 * Warn when newPage()/newContext() asks for isMobile: Camoucat only has desktop
 * identities, and Juggler ignores the option (TargetRegistry.js).
 */
export function attachDesktopOnlyWarning<T>(target: T): T {
	for (const name of ["newPage", "newContext"] as const) {
		const original = (target as any)[name];
		if (typeof original !== "function") continue;
		(target as any)[name] = (options?: Record<string, any>, ...rest: any[]) => {
			if (options?.isMobile || options?.is_mobile)
				LeakWarning.warn(loadWarnings().is_mobile);
			return original.call(target, options, ...rest);
		};
	}
	return target;
}

/**
 * Warn when a browser launched without a proxy gets a context proxy: the
 * browser's own traffic (the push connection every context shares) then takes
 * the first proxied context's proxy for the browser's life
 * (TargetRegistry.getProxyInfo).
 */
export function attachSharedTrafficWarning<T>(target: T): T {
	for (const name of ["newPage", "newContext"] as const) {
		const original = (target as any)[name];
		if (typeof original !== "function") continue;
		(target as any)[name] = (options?: Record<string, any>, ...rest: any[]) => {
			if (options?.proxy)
				LeakWarning.warn(loadWarnings().context_proxy_without_launch_proxy);
			return original.call(target, options, ...rest);
		};
	}
	return target;
}

/** The machine a browser's contexts must claim: its OS and, if hardware, its GPU. */
export type HostIdentity = [TargetOS | null, Gpu | null];

/**
 * Whether the canvas is covered, and the host GPU the identity claims.
 *
 * The canvas renders on the host, so the identity claims the host's GPU when it
 * can: on the host's OS, a GPU or software renderer fpgen has recorded there,
 * with no GPU named or that same one named. With WebGL off no GPU is claimed.
 * Any other identity contradicts the pixels, so the canvas is covered unless
 * the caller chose canvas_noise: false.
 */
export async function planRendering(
	targetOs: string | null,
	canvasNoise: boolean | null | undefined,
	namedGpu: Gpu | null,
	webglDisabled: boolean,
	probe: () => Promise<Gpu | null>,
): Promise<[boolean, Gpu | null]> {
	if (canvasNoise) return [true, null];
	if (targetOs && targetOs === utilsDeps.hostOsKey()) {
		let host: Gpu | null = null;
		try {
			if (!webglDisabled) host = await probe();
		} catch (error) {
			// A named GPU needs no probe to be claimed, only to be left uncovered.
			// A bad CAMOUCAT_GPU_PROBE_TIMEOUT_S is the caller's mistake either way.
			if (namedGpu === null || error instanceof ValueError) throw error;
		}
		if (host === null && namedGpu === null) return [false, null];
		const recorded = await utilsDeps.firefoxGpus(targetOs);
		const own =
			!namedGpu || (namedGpu[0] === host?.[0] && namedGpu[1] === host[1]);
		if (
			host &&
			own &&
			recorded.some(
				([vendor, renderer]) => vendor === host[0] && renderer === host[1],
			)
		) {
			return [false, host];
		}
	}
	return [canvasNoise == null, null];
}

/**
 * The GPU vendor a gpu_passthrough launch claims: the one whose GPU the host
 * renders on, read from the driver's own renderer string.
 *
 * Throws ValueError when the host renders in software or without WebGL, or
 * when `namedGpu` is another vendor's: either way the pixels contradict the
 * claim.
 */
export async function planPassthrough(
	namedGpu: [string, string] | null,
	probe: () => Promise<Gpu | null>,
): Promise<string> {
	const host = await probe();
	if (!rendersOnHardware(host)) {
		throw new ValueError(
			`gpu_passthrough claims the GPU this machine renders on, but it renders WebGL with ${JSON.stringify(host)}, ` +
				"not a hardware GPU. Launch without gpu_passthrough to cover the canvas instead.",
		);
	}
	const family = gpuFamily(host);
	if (family === null) {
		throw new ValueError(
			`gpu_passthrough cannot tell which vendor made this machine's GPU, ${JSON.stringify(host)}.`,
		);
	}
	if (namedGpu && gpuFamily(namedGpu) !== family) {
		throw new ValueError(
			`gpu_passthrough renders the canvas on this machine's ${family} GPU (${JSON.stringify(host[1])}), ` +
				`so the identity cannot claim ${JSON.stringify(namedGpu)}. Claim a ${family} GPU, or launch without gpu_passthrough.`,
		);
	}
	return family;
}

/**
 * For a launch without the canvas placeholder, the machine its contexts must
 * claim: the host's OS, and the host GPU it claims (planRendering). Only for
 * `canvasNoise` null (automatic cover); a caller who chose true or false, or
 * built the options, keeps their contexts as they ask. Read before the
 * launch, so a failed probe leaves no browser behind.
 *
 * A gpu_passthrough launch renders as the machine it claims, so its contexts
 * claim the launch's own OS and GPU.
 */
export async function hostIdentity(
	fromOptions: Record<string, any>,
	canvasNoise: boolean | null | undefined,
	gpuPassthrough = false,
): Promise<HostIdentity | null> {
	if (gpuPassthrough) {
		const config = JSON.parse(camouConfigBlob(fromOptions) || "{}");
		const vendor = config["webGl:vendor"];
		const renderer = config["webGl:renderer"];
		return [
			getTargetOs(config),
			vendor && renderer ? [vendor, renderer] : null,
		];
	}
	const prefs = fromOptions.firefoxUserPrefs ?? {};
	if (canvasNoise != null || hasCanvasPlaceholder(prefs)) return null;
	// Without the placeholder, the launch claimed the host's OS and no named GPU.
	const hostOs = utilsDeps.hostOsKey();
	const [covered, gpu] = await planRendering(
		hostOs,
		undefined,
		null,
		Boolean(prefs["webgl.disabled"]),
		() =>
			utilsDeps.hostGpu(
				fromOptions.executablePath,
				fromOptions.headless,
				fromOptions.env,
				prefs,
			),
	);
	return covered ? null : [hostOs, gpu];
}

/**
 * The OS and GPU a new context on `browser` claims (null: drawn).
 *
 * On a browser without the canvas placeholder they are the host's, since the
 * canvas renders there; asking for anything else throws.
 */
export function contextIdentity(
	browser: any,
	os: string | undefined,
	preset: Record<string, any> | undefined,
): [string | undefined, Gpu | null] {
	const hostIdentity: [TargetOS, Gpu | null] | undefined =
		browser._camoucatHostIdentity;
	if (!hostIdentity) return [os, null];
	const [hostOs, gpu] = hostIdentity;
	const hostName = OS_NAMES[hostOs];
	const hasPreset = pyTruthy(preset);
	const presetGpu = preset?.webgl ?? {};
	if (
		(os || hostName) !== hostName ||
		(hasPreset &&
			targetOsFromPlatform(preset?.navigator?.platform ?? "") !== hostName) ||
		(gpu &&
			hasPreset &&
			(presetGpu.unmaskedVendor !== gpu[0] ||
				presetGpu.unmaskedRenderer !== gpu[1]))
	) {
		throw new ValueError(
			`This browser renders its canvas as this ${hostName} machine, so its contexts claim it` +
				`${gpu ? ` and its GPU ${JSON.stringify(gpu)}` : ""}. Launch it with canvas_noise: true ` +
				"to give a context another OS or GPU.",
		);
	}
	return [hostName, gpu];
}

/**
 * Normalise a context-options object onto the JS API's `viewport: null`,
 * defaulting to it when the caller expressed no preference. Playwright-Python
 * takes `no_viewport=True`; a caller-supplied `noViewport` is accepted and
 * translated.
 */
export function applyNoViewport(
	opts: Record<string, any>,
): Record<string, any> {
	const out = { ...opts };
	if ("noViewport" in out) {
		const noViewport = out.noViewport;
		delete out.noViewport;
		if (noViewport && !("viewport" in out)) out.viewport = null;
		return out;
	}
	if (!("viewport" in out)) out.viewport = null;
	return out;
}

/**
 * Default newPage()/newContext() to no viewport.
 *
 * Playwright applies a 1280x720 viewport by default, which makes Juggler ask
 * the content window to become 1280x720 (TargetRegistry.updateViewportSize).
 * When Camoucat is pinning the window to a spoofed size, that request can
 * never be satisfied, and awaitViewportDimensions has no timeout -- so the
 * second newPage() hangs forever (daijro/camoucat#666). An explicit viewport
 * from the caller always wins.
 */
export function attachNoViewportDefault<T>(target: T): T {
	for (const name of ["newPage", "newContext"] as const) {
		const original = (target as any)[name];
		if (typeof original !== "function") continue;
		(target as any)[name] = (options?: Record<string, any>, ...rest: any[]) =>
			original.call(target, applyNoViewport(options ?? {}), ...rest);
	}
	return target;
}

/**
 * Start the display headless="virtual" or "virtual-gpu" asks for.
 *
 * Takes the display's own options out of `options` and points the launch at
 * the display. Returns the display, or null, and the headless value to launch
 * with.
 */
/**
 * The render node a headless launch draws with (headlessRenderNode); the
 * browser's glxtest and GfxInfo read it. Empty: Mesa's software rasterizer.
 */
export const HEADLESS_RENDER_NODE_ENV = "CAMOU_HEADLESS_RENDER_NODE";

/**
 * The pref a build with native headless rendering sets in its .cfg, which is named
 * after the product or, in a build from before the rename, its alias.
 */
const NATIVE_HEADLESS_PREF = "layers.gpu-process.allow-headless";

/** Whether the build at `executablePath` sets the native-headless pref in its .cfg. */
function drawsHeadlessOnGpu(executablePath: string): boolean {
	for (const name of PRODUCT.names) {
		let cfg: string;
		try {
			cfg = fs.readFileSync(buildFile(executablePath, `${name}.cfg`), "utf-8");
		} catch {
			continue;
		}
		return cfg.includes(`defaultPref("${NATIVE_HEADLESS_PREF}", true)`);
	}
	return false;
}

/**
 * Have a headless=true launch on Linux draw on a GPU, as a window does: the one
 * already named in `env`, else CAMOUCAT_GPU's or the host's only or boot GPU.
 *
 * Only on a build that reads HEADLESS_RENDER_NODE_ENV (headlessRenderNodeSupported);
 * another draws in software, or on the display's GL when it has one. The display
 * goes: 159.0-beta.49 ignores the named GPU when it has one, and headless Firefox
 * needs none. It stays where there is no GPU.
 */
function drawHeadlessOnGpu(env: EnvVars, executablePath: string): void {
	if (!utilsDeps.headlessRenderNodeSupported(executablePath)) {
		if (
			env[HEADLESS_RENDER_NODE_ENV] != null &&
			(env.DISPLAY || env.WAYLAND_DISPLAY)
		) {
			throw new ValueError(
				"gpu: this browser build draws headless=True on the display, not on a GPU you name " +
					'(no "headlessRenderNode": true in its capabilities.json). ' +
					"Unset DISPLAY and WAYLAND_DISPLAY, or use headless='virtual-gpu'.",
			);
		}
		return;
	}
	if (env[HEADLESS_RENDER_NODE_ENV] == null) {
		const node = utilsDeps.headlessRenderNode(undefined);
		if (node === null) return;
		env[HEADLESS_RENDER_NODE_ENV] = node;
	}
	delete env.DISPLAY;
	delete env.WAYLAND_DISPLAY;
}

/**
 * Point a headless="virtual" or "virtual-gpu" launch to headless=true.
 *
 * `display` is the one startVirtualDisplay() started, so a caller's own X
 * display (virtual_display) never warns. Nor does a build whose headless mode
 * can still be told from a window: there the display is the better choice.
 */
export function warnIfVirtualDisplayDeprecated(
	display: VirtualDisplay | null,
	executablePath: string | undefined,
): void {
	if (!display || !executablePath) return;
	if (drawsHeadlessOnGpu(executablePath)) {
		warn(loadWarnings().virtual_display_deprecated, "FutureWarning");
	}
}

export async function startVirtualDisplay(
	headless: Headless | undefined,
	debug: boolean | undefined,
	options: LaunchOptions & GpuDisplayOptions,
): Promise<[VirtualDisplay | null, boolean | undefined]> {
	const { gpu, require_gpu } = options;
	delete options.gpu;
	delete options.require_gpu;
	const env = options.env ?? process.env;
	if (headless === true && utilsDeps.hostOsKey() === "lin") {
		if (require_gpu !== undefined) {
			throw new ValueError(
				"require_gpu applies to headless='virtual-gpu' only",
			);
		}
		if (
			!utilsDeps.headlessRenderNodeSupported(
				launchBuild(options as { executable_path?: string; browser?: string }),
			)
		) {
			// This fork: the build draws in software, or on a display's GL, whatever is picked.
			if (gpu != null && gpu !== "software") {
				throw new ValueError(
					`gpu=${JSON.stringify(gpu)}: this build does not read ${HEADLESS_RENDER_NODE_ENV} ` +
						'(no "headlessRenderNode": true in its capabilities.json), so a ' +
						"headless launch does not draw on the GPU you name; use headless='virtual-gpu'",
				);
			}
			return [null, headless];
		}
		if (gpu !== undefined) {
			// "software" is an empty name: unset, launchOptions picks a card.
			const node = utilsDeps.headlessRenderNode(gpu) ?? "";
			options.env = { ...env, [HEADLESS_RENDER_NODE_ENV]: node };
		}
		return [null, headless];
	}
	let display: VirtualDisplay;
	if (headless === "virtual-gpu") {
		display = new GpuDisplay(
			utilsDeps.selectGpu(gpu),
			debug ?? false,
			require_gpu !== false,
		);
		options.firefox_user_prefs = {
			...GPU_PREFS,
			...options.firefox_user_prefs,
		};
	} else if (gpu !== undefined || require_gpu !== undefined) {
		throw new ValueError(
			"gpu applies to headless='virtual-gpu' and headless=true on Linux; " +
				"require_gpu to headless='virtual-gpu' only",
		);
	} else if (headless === "virtual") {
		// A passthrough browser reports the display's own size, so its display is a
		// common monitor rather than the 1x1 root an injected screen hides.
		const screen =
			options.passthrough && !PRODUCT.getenv(SCREEN_KEY)
				? PASSTHROUGH_SCREEN
				: undefined;
		display = new VirtualDisplay(PRODUCT, debug ?? false, screen);
	} else {
		return [null, headless];
	}
	options.virtual_display = await display.get();
	return [display, false];
}

/**
 * The Firefox version of the build about to launch: the named executable's own
 * application.ini, or the installed release. A named executable without one
 * throws, since claiming another build's version would leak in the UA.
 */
export function resolveVerstr(executablePath?: string | null): string {
	if (!executablePath) return utilsDeps.installedVerStr();
	const ini = buildFile(executablePath, "application.ini");
	for (const line of fs.readFileSync(ini, "utf-8").split(/\r\n|\r|\n/)) {
		if (line.startsWith("Version=")) {
			return line.slice("Version=".length).trim();
		}
	}
	throw new ValueError(`${ini} names no Version`);
}

/** A bound on the screen a generated fingerprint may claim. */
type ScreenConstraint =
	| Screen
	| {
			min_width?: number;
			max_width?: number;
			min_height?: number;
			max_height?: number;
			minWidth?: number;
			maxWidth?: number;
			minHeight?: number;
			maxHeight?: number;
	  };

function toScreen(screen: ScreenConstraint): Screen {
	if (screen instanceof Screen) return screen;
	const s = screen as Record<string, number | undefined>;
	return new Screen({
		minWidth: s.minWidth ?? s.min_width,
		maxWidth: s.maxWidth ?? s.max_width,
		minHeight: s.minHeight ?? s.min_height,
		maxHeight: s.maxHeight ?? s.max_height,
	});
}

export interface LaunchOptions {
	/** Camoucat properties to use.
	 * (read https://github.com/daijro/camoucat/blob/main/README.md) */
	config?: Record<string, any>;
	/** Operating system to use for the fingerprint generation. Can be
	 * "windows", "macos", "linux", or a list to randomly choose from. */
	os?: ListOrString;
	/** Whether to block all images. */
	block_images?: boolean;
	/** Whether to block WebRTC entirely. */
	block_webrtc?: boolean;
	/** Whether to block WebGL. To prevent leaks, only use this for special cases. */
	block_webgl?: boolean;
	/** Disables the Cross-Origin-Opener-Policy, allowing elements in cross-origin
	 * iframes, such as the Turnstile checkbox, to be clicked. */
	disable_coop?: boolean;
	/** Use a specific WebGL vendor/renderer pair, as [vendor, renderer]. */
	webgl_config?: [string, string];
	/** The CPU the identity computes as: { arch: "x86" or "arm", manufacturer },
	 * either key optional (a manufacturer implies its arch). Firefox never
	 * reports it, but canvas pixels, Web Audio samples, encoded Opus,
	 * relaxed-SIMD wasm and NaN signs differ between x86-64 and ARM64, and
	 * canvas and Opus between Intel and AMD; the browser computes them as the
	 * claimed CPU does. Manufacturers per OS: macos x86 intel, arm apple;
	 * windows x86 intel or amd, arm qualcomm; linux x86 intel or amd, arm
	 * apple, qualcomm, broadcom, nvidia, ampere, rockchip, mediatek, amlogic or
	 * allwinner. A pair no machine on the OS has (an AMD Mac, an Apple x86 CPU),
	 * or one the GPU contradicts (an Apple GPU on x86, an Intel iGPU on AMD),
	 * throws ValueError. Without `os`, the OS is drawn among those with a
	 * recorded GPU for the CPU. By default the CPU follows the GPU (Apple GPU:
	 * Apple ARM; Intel iGPU or Intel Mac: Intel; Radeon iGPU: AMD) and a core
	 * count only Intel ships, otherwise x86 drawn 81% Intel, as among
	 * Firefox's x86 users. A drawn ARM CPU computes as the host for now (the
	 * ARM64 emulation is slow enough to time); a named one gets the emulation. */
	cpu?: { arch?: "x86" | "arm"; manufacturer?: string };
	/** Calculate longitude, latitude, timezone, country, & locale based on the IP
	 * address. Pass the target IP address to use, or `true` to find it. */
	geoip?: string | boolean;
	/** Name of the GeoIP database to use (e.g. "GeoIP AIO by daijro"). */
	geoip_db?: string;
	/** Humanize input. `true`, or the MAX duration in seconds of a cursor move, runs the browser's own engine (recorded human paths, entry from the toolbar, presses and wheel notches paced as a person's). An object `{ mouse, keyboard, scroll, seed }` of myuri() or raw() runs engines in the driver instead, per channel (a channel the object omits is myuri()), and the browser then adds no pacing of its own. */
	humanize?: HumanizeSetting;
	/** The generator behind the browser's engine (`humanize: true`): "cursory" (the default) replays recorded
	 * human movements; "mousecrack" synthesizes them with a network trained on
	 * recordings. */
	humanize_engine?: string;
	/** Locale(s) to use. The first listed locale is used for the Intl API. */
	locale?: string | string[];
	/** List of Firefox addons to use (paths to extracted addons). */
	addons?: string[];
	/** The font families a page finds, in place of the list drawn for the target `os`. */
	fonts?: string[];
	/** With `fonts`: turn off Firefox's own bundled-font loading. On Linux the
	 * claimed OS's fonts come through fontconfig and still load. */
	custom_fonts_only?: boolean;
	/** Default addons to exclude. */
	exclude_addons?: DefaultAddon[];
	/** Constrains the screen dimensions of the generated fingerprint. */
	screen?: ScreenConstraint;
	/** Set a fixed window size instead of generating a random one. */
	window?: [number, number];
	/** Use a custom fpgen fingerprint. */
	fingerprint?: Record<string, any>;
	/** Opt into real fingerprint presets: `true` for a random bundled preset,
	 * or a preset object. */
	fingerprint_preset?: boolean | Record<string, any>;
	/** Firefox version to use. Defaults to the current Camoucat version. */
	ff_version?: number;
	/** Whether to run the browser in headless mode. Defaults to false.
	 * `true` is Firefox's own headless mode and starts no display; only
	 * `"virtual"` and `"virtual-gpu"` (Camoucat, NewBrowser and launchServer)
	 * start one. launchOptions() alone starts no display. */
	headless?: boolean;
	/** Whether to enable running scripts in the main world ("mw:" prefix). */
	main_world_eval?: boolean;
	/** Whether to allow addons to open new tabs. Defaults to false. */
	allow_addon_new_tab?: boolean;
	/** Custom Camoucat browser executable path. */
	executable_path?: string;
	/** Select a specific installed browser version ("official/beta.20",
	 * "beta.20", "134.0.2-beta.20"). Never downloaded. Defaults to the paired build. */
	browser?: string;
	/** Firefox user preferences to set. */
	firefox_user_prefs?: Record<string, any>;
	/** Proxy to use for the browser. SOCKS5 credentials go to Juggler through
	 * CAMOU_PROXY_AUTH, not Playwright; a SOCKS5 server needs an explicit port. */
	proxy?: ProxyConfig;
	/**
	 * Who resolves names behind a SOCKS5 proxy: "exit" (default), the proxy;
	 * "doh", the browser, by DoH through the proxy. See docs/proxy-dns.md.
	 */
	proxy_dns?: "doh" | "exit";
	/**
	 * Send the TLS ClientHello behind the SOCKS5 CONNECT request, before the
	 * proxy's reply. Only for a proxy that forwards those bytes; behind one
	 * that discards them every HTTPS connection hangs. See docs/proxy-dns.md.
	 */
	proxy_optimistic_data?: boolean;
	/** Cache previous pages, requests, etc (uses more memory). */
	enable_cache?: boolean;
	/** Spend fewer bytes on a metered connection. 1: a 2 GiB disk cache. 2: also cellular
	 * media preload, no prefetch and no web fonts (warns: detectable). 3: also blocks images,
	 * as block_images. Needs enable_cache. Default: off. */
	low_bandwidth?: number | boolean;
	/** Arguments to pass to the browser. */
	args?: string[];
	/** Environment variables to set. Defaults to a copy of process.env. */
	env?: EnvVars;
	/** Suppress leak warnings for options you are deliberately overriding. */
	i_know_what_im_doing?: boolean;
	/** Prints the config being sent to Camoucat. */
	debug?: boolean;
	/** Virtual display number, e.g. ":99". Handled by Camoucat, NewBrowser and launchServer. */
	virtual_display?: string;
	/** Pin the browser to navigator.hardwareConcurrency cores (Linux/Windows).
	 * OFF by default -- it costs real CPU and serializes concurrent launches. */
	pin_cpu_cores?: boolean;
	/** Replace canvas and WebGL readback with random data, as
	 * privacy.resistFingerprinting does in LibreWolf, Tor Browser and Mullvad
	 * Browser. Stock Firefox does not, so it warns. Default false: never
	 * covered (this fork's default). With null the identity on the host's OS
	 * claims the GPU the host renders with, uncovered, and it is on whenever
	 * the identity claims another OS or another GPU (webgl_config, a preset's,
	 * or a host GPU fpgen never recorded), whose canvas would otherwise show
	 * the host. */
	canvas_noise?: boolean | null;
	/** The host renders on the GPU the identity claims, under another OS: a
	 * Linux container driving a Windows host's GPU through WSL's d3d12 driver,
	 * say. The launch reads the host's GPU (a second, short browser launch) and
	 * throws ValueError unless it is a hardware GPU from the claimed GPU's
	 * vendor (NVIDIA, AMD, Intel or Apple); with no GPU named, one of that
	 * vendor's is drawn. The canvas is then left uncovered and WebGPU hands the
	 * page the host's adapter, with Windows' adapter limits when a Windows
	 * identity runs elsewhere. Cannot be combined with canvas_noise: true or
	 * block_webgl. Default: false. */
	gpu_passthrough?: boolean;
	/** The display's ICC colour profile, which ICC-tagged images are converted
	 * to (a page reads it from their decoded pixels): ICC bytes or a path, e.g.
	 * one recorded with GetICMProfileW on the machine the identity presents.
	 * `false` keeps the browser's own (built-in sRGB on a host without one).
	 * Default: an identity of another OS draws one from display-profiles.json
	 * for its OS and screen; an identity of the host's OS uses the host
	 * display's, as stock does. */
	display_profile?: DisplayProfileOption;
	/** Draw an identity of a machine that has a webcam, for pages that need one.
	 * Default (undefined or false): some have one and some have none, as real
	 * machines do. Grants nothing: a page still has to be allowed it. */
	camera?: boolean;
	/** Launch the browser as this machine's own: no identity is drawn or sent, so
	 * pages read this machine's user agent, screen, GPU, fonts, timezone and
	 * languages. Behaviour options (proxy, headless, addons, humanize, block_*)
	 * still apply; an option that sets an identity throws ValueError. */
	passthrough?: boolean;
	/** Additional Firefox launch options, passed straight through to Playwright. */
	[key: string]: any;
}

/**
 * Builds the Playwright Firefox launch options for Camoucat.
 *
 * Accepts all Playwright Firefox launch options, along with the Camoucat ones
 * documented on {@link LaunchOptions}.
 */
export async function launchOptions(
	options: LaunchOptions = {},
): Promise<Record<string, any>> {
	return buildLaunchOptions(options);
}

const OS_CODE: Record<string, string> = {
	windows: "win",
	macos: "mac",
	linux: "lin",
};

/** Checks the humanize options and writes the browser's part of them to `config`. */
function applyHumanize(
	config: Record<string, any>,
	humanize: LaunchOptions["humanize"],
	humanize_engine: LaunchOptions["humanize_engine"],
): void {
	// Pass the humanize option. true or a number is the browser's engine; an
	// object runs engines in the driver (_humanize_playwright.ts), and the
	// browser is told only that something there plans the input, so it adds no
	// pacing of its own.
	normalize(humanize);
	if (humanize_engine !== undefined && humanize_engine !== null) {
		if (!(HUMANIZE_ENGINES as readonly string[]).includes(humanize_engine)) {
			throw new ValueError(
				`humanize_engine must be one of (${HUMANIZE_ENGINES.map((e) => `'${e}'`).join(", ")}), not '${humanize_engine}'`,
			);
		}
		if (!inBrowser(humanize)) {
			throw new ValueError(
				"humanize_engine chooses how the browser's engine moves the cursor; set humanize=True too",
			);
		}
		setInto(config, "humanize:engine", humanize_engine);
	}
	if (inBrowser(humanize)) {
		setInto(config, "humanize", true);
		// float(humanize): MaskConfig expects maxTime to be a JSON number with a
		// floating-point representation.
		if (typeof humanize === "number") {
			setInto(config, "humanize:maxTime", new PyFloat(humanize));
		}
	} else if (drivenChannels(humanize).length) {
		setInto(config, "humanize:driver", true);
	}
}

/** A passthrough launch's virtual display: the browser reports the display's own size, so it is a common monitor. */
export const PASSTHROUGH_SCREEN = "1920x1080x24";

/**
 * launchOptions() for `passthrough: true`: the behaviour options, and no
 * identity. The browser gets a config of switches only (addons, main world,
 * addon tabs) and the host's own fontconfig, so every value a page reads is
 * this machine's. Twin of Python's _passthrough_options.
 */
async function passthroughOptions(
	resolvedExecutable: string,
	{
		executable_path,
		proxy,
		proxy_dns,
		proxy_optimistic_data,
		addons = [],
		exclude_addons,
		config = {},
		firefox_user_prefs = {},
		env = {},
		args,
		headless,
		humanize,
		humanize_engine,
		main_world_eval,
		allow_addon_new_tab,
		block_images,
		block_webrtc,
		block_webgl,
		disable_coop,
		enable_cache,
		low_bandwidth,
		i_know_what_im_doing,
		debug,
	}: LaunchOptions,
	userPrefKeys: Set<string>,
	passthrough: Record<string, any>,
): Promise<Record<string, any>> {
	warnPassthrough(PRODUCT, proxy, i_know_what_im_doing);
	if (proxy && proxyCarriesNoUdp(String(proxy.server ?? ""))) {
		LeakWarning.warn(loadWarnings().proxy_http_no_udp, i_know_what_im_doing);
	}
	await applyProxyDns(proxy_dns, proxy, config, firefox_user_prefs, false);
	applyProxyOptimisticData(proxy_optimistic_data, proxy, firefox_user_prefs);

	await utilsDeps.addDefaultAddons(addons, exclude_addons, resolvedExecutable);
	if (addons.length) {
		utilsDeps.confirmPaths(addons);
		config.addons = addons;
	}
	applyHumanize(config, humanize, humanize_engine);
	if (main_world_eval) setInto(config, "allowMainWorld", true);
	if (allow_addon_new_tab) setInto(config, "allowAddonNewtab", true);

	const profileDir = (passthrough.user_data_dir ?? passthrough.userDataDir) as
		| string
		| undefined;
	block_images = applyLowBandwidth(
		low_bandwidth,
		enable_cache,
		block_images,
		firefox_user_prefs,
		profileDir,
		i_know_what_im_doing,
	);
	if (block_images) {
		LeakWarning.warn(loadWarnings().block_images, i_know_what_im_doing);
	}
	if (disable_coop) {
		LeakWarning.warn(loadWarnings().disable_coop, i_know_what_im_doing);
	}
	for (const [on, pref, stock, toggled] of [
		[block_images, "permissions.default.image", 1, 2],
		[block_webrtc, "media.peerconnection.enabled", true, false],
		[
			disable_coop,
			"browser.tabs.remote.useCrossOriginOpenerPolicy",
			true,
			false,
		],
	] as [unknown, string, unknown, unknown][]) {
		setTogglePref(
			firefox_user_prefs,
			pref,
			Boolean(on),
			stock,
			toggled,
			profileDir,
		);
	}
	// A persistent context takes its context options here.
	if (passthrough.is_mobile || passthrough.isMobile) {
		LeakWarning.warn(loadWarnings().is_mobile, i_know_what_im_doing);
	}
	if (block_webgl) {
		firefox_user_prefs["webgl.disabled"] = true;
		LeakWarning.warn(loadWarnings().block_webgl, i_know_what_im_doing);
	}
	if (enable_cache) mergeInto(firefox_user_prefs, CACHE_PREFS);
	if (debug) {
		console.log("[DEBUG] Config:");
		console.log(inspect(config, { depth: null, sorted: true }));
	}

	const osName = utilsDeps.osName();
	applyLaunchRules(
		osName,
		config,
		firefox_user_prefs,
		userPrefKeys,
		env,
		executable_path,
	);
	warnIfExecutablePredatesPlaywright(executable_path);
	utilsDeps.validateConfig(config, executable_path);

	const [launchProxy, proxyAuth] = socks5Auth(proxy);
	const result: Record<string, any> = {
		executablePath: resolvedExecutable,
		args,
		env: {
			...utilsDeps.getEnvVars(config, osName, executable_path, false),
			...getPrefEnvVars(firefox_user_prefs),
			...(proxyAuth ? proxyAuthEnv(proxyAuth) : {}),
			...env,
		},
		firefoxUserPrefs: firefox_user_prefs,
		headless,
		...passthrough,
	};
	if (launchProxy != null) result.proxy = launchProxy;
	return result;
}

async function buildLaunchOptions({
	config,
	os: targetOsOption,
	block_images,
	block_webrtc,
	block_webgl,
	disable_coop,
	webgl_config,
	cpu,
	geoip,
	geoip_db,
	humanize,
	humanize_engine,
	locale,
	addons,
	fonts,
	custom_fonts_only,
	exclude_addons,
	screen,
	window,
	fingerprint,
	fingerprint_preset,
	ff_version,
	headless,
	main_world_eval,
	allow_addon_new_tab,
	executable_path,
	browser,
	firefox_user_prefs,
	proxy,
	proxy_dns,
	proxy_optimistic_data,
	enable_cache,
	low_bandwidth,
	args,
	env,
	i_know_what_im_doing,
	debug,
	virtual_display,
	pin_cpu_cores,
	canvas_noise = false,
	gpu_passthrough,
	display_profile,
	camera,
	passthrough: hostFingerprint,
	...passthrough
}: LaunchOptions): Promise<Record<string, any>> {
	// A malformed SOCKS5 proxy fails here, before any lookup goes through it;
	// socks5h becomes socks5 and URL credentials become fields, which the
	// lookups below use and socks5Auth hands to Juggler at the end.
	proxy = validatedProxy(proxy);
	if (hostFingerprint) {
		// Before anything is downloaded: the caller asked for two launches at once.
		try {
			checkPassthrough(PRODUCT, {
				config,
				os: targetOsOption,
				fingerprint,
				fingerprint_preset,
				webgl_config,
				cpu,
				screen,
				window,
				fonts,
				custom_fonts_only,
				locale,
				geoip,
				canvas_noise,
				gpu_passthrough,
				pin_cpu_cores,
				ff_version,
			});
		} catch (error) {
			throw new ValueError((error as Error).message);
		}
		if (display_profile != null && display_profile !== false) {
			throw new ValueError(
				"passthrough=True keeps the display's own colour profile: pass no display_profile.",
			);
		}
		if (camera) {
			throw new ValueError(
				"passthrough=True keeps this machine's own cameras: pass no camera.",
			);
		}
	}

	// The launch fills these in, so it works on copies: a caller's object
	// reused for a second launch would otherwise carry the first identity's
	// values in, as if the caller had set them.
	config = { ...config };
	addons = [...(addons ?? [])];
	args = [...(args ?? [])];
	firefox_user_prefs = { ...firefox_user_prefs };

	// Set default values for optional arguments
	headless ??= false;
	// The caller's own prefs, before the launcher adds any: a pref the build
	// declares in launch.json never replaces one of these.
	const userPrefKeys = new Set(Object.keys(firefox_user_prefs));
	custom_fonts_only ??= false;
	i_know_what_im_doing ??= false;
	// Keep per-launch overrides isolated from the process environment and from
	// mappings supplied by callers. In particular, DISPLAY must not outlive the
	// virtual display that owns it.
	env = env == null ? ({ ...process.env } as EnvVars) : { ...env };
	// CAMOUCAT_EXECUTABLE_PATH points every launch at a specific build without
	// threading the path through each call site; the CI runners set it.
	const envExecutable = (PRODUCT.getenv("EXECUTABLE_PATH") ?? "").trim();
	if (browser) {
		if (executable_path || envExecutable) {
			throw new ValueError(
				`browser '${browser}' selects an installed build, but ` +
					`${executable_path ? "executable_path" : PRODUCT.envVar("EXECUTABLE_PATH")} ` +
					"names a binary too. Pass one of them.",
			);
		}
		// A selected build is launched like a caller's own binary: its files
		// are read from beside it, and the paired build is neither used nor fetched.
		executable_path = utilsDeps.selectedLaunchPath(browser);
	} else if (executable_path == null && envExecutable) {
		executable_path = envExecutable;
	}
	if (typeof executable_path === "string") {
		executable_path = path.resolve(executable_path);
	}

	// The managed install is resolved lazily in Python (camoucat_path() may
	// download); here that download is async, so do it before any sync lookup.
	if (!executable_path) {
		await utilsDeps.ensureCamoucatInstalled();
	}

	// The binary that will launch, whose files the launch reads.
	const resolvedExecutable = executable_path
		? String(executable_path)
		: utilsDeps.launchPath();
	// Before anything else reads the build: the directory it probes is named after it.
	utilsDeps.ensureBrowserProfileDir(env, resolvedExecutable);
	// Here and not only in NewBrowser, so a caller that launches with these
	// options itself (Playwright's launch()) gets the same GPU.
	if (headless === true && utilsDeps.hostOsKey() === "lin") {
		drawHeadlessOnGpu(env, resolvedExecutable);
	}
	// Juggler focuses the window before each action, and on macOS Gecko takes the
	// focus from the user's app for it, at every page and click (daijro/camoucat#739).
	// The page stays focused without it (tribal rule driven-pages-stay-focused).
	if (!headless && utilsDeps.hostOsKey() === "mac") {
		setInto(firefox_user_prefs, "mozilla.widget.raise-on-setfocus", false);
	}

	// Handle virtual display
	if (virtual_display) {
		env.DISPLAY = virtual_display;
		// Virtual display uses Xvfb (X11). If the host session forces Wayland via
		// env vars, GTK/Firefox may try Wayland and ignore DISPLAY.
		env.GDK_BACKEND = "x11";
		delete env.WAYLAND_DISPLAY;
		env.MOZ_ENABLE_WAYLAND = "0";
	}

	if (hostFingerprint) {
		return passthroughOptions(
			resolvedExecutable,
			{
				executable_path,
				proxy,
				proxy_dns,
				proxy_optimistic_data,
				addons,
				exclude_addons,
				config,
				firefox_user_prefs,
				env,
				args,
				headless,
				humanize,
				humanize_engine,
				main_world_eval,
				allow_addon_new_tab,
				block_images,
				block_webrtc,
				block_webgl,
				disable_coop,
				enable_cache,
				low_bandwidth,
				i_know_what_im_doing,
				debug,
			},
			userPrefKeys,
			passthrough,
		);
	}

	// Warn the user for manual config settings
	if (!i_know_what_im_doing) {
		warnManualConfig(config);
	}
	// Snapshot which domains the USER set before fingerprint generation fills in
	// the rest. The post-generation corrections below must only touch generated
	// values, never override what the user passed.
	const userSetNavigator = isDomainSet(config, "navigator.");
	if (cpu !== undefined && cpu !== null) {
		targetOsOption = await osForCpu(
			cpu,
			targetOsOption,
			reportedCoreCount(config, userSetNavigator, Boolean(pin_cpu_cores)),
			coreCountNote(
				userSetNavigator,
				Boolean(pin_cpu_cores),
				undefined,
				"an Intel Mac",
				"pass another os",
			),
		);
	} else if (
		!pyTruthy(targetOsOption) &&
		!pyTruthy(webgl_config) &&
		config["navigator.userAgent"]
	) {
		// The rest of the identity is drawn for the OS the caller's user agent names.
		targetOsOption = OS_NAMES[determineUaOs(config["navigator.userAgent"])];
	}
	const callerKeys: ReadonlySet<string> = new Set(Object.keys(config));
	const userSetArch = isDomainSet(
		config,
		"navigator.platform",
		"navigator.oscpu",
	);
	const userSetScreenWindow = isDomainSet(config, "screen.", "window.");
	// `window` sizes the drawn window, so its sizes are the caller's as well.
	const callerWindowSizes = [
		"window.outerWidth",
		"window.outerHeight",
		"window.innerWidth",
		"window.innerHeight",
	].filter((key) => window || key in config);
	const drawnWindowPosition = new Set(
		["window.screenX", "window.screenY"].filter((key) => !(key in config)),
	);
	const userSetMediaDevices = isDomainSet(config, "mediaDevices:");
	const userSetFonts = Boolean(fonts?.length) || isDomainSet(config, "fonts");
	const userSetVoices = isDomainSet(config, "voices", "voices:speechd");
	const userSetDnt = "navigator.doNotTrack" in config;
	const userSetGpc = "navigator.globalPrivacyControl" in config;
	const userSetAcceptEncoding = "headers.Accept-Encoding" in config;
	dropAudioSeed(config);

	// The salt that makes every seeded draw belong to this identity (see
	// fingerprints.identitySalt): stable when the caller pinned the identity --
	// a fingerprint, a preset object, or their own config naming the UA -- and
	// fresh otherwise.
	let salt: bigint | number;
	if (fingerprint != null) {
		salt = utilsDeps.identitySalt(fingerprint);
	} else if (isPlainObject(fingerprint_preset)) {
		salt = utilsDeps.identitySalt(fingerprint_preset);
	} else if ("navigator.userAgent" in config) {
		salt = utilsDeps.identitySalt({ ...config });
	} else {
		salt = utilsDeps.identitySalt();
	}

	// Assert the target OS is valid
	if (pyTruthy(targetOsOption)) {
		checkValidOs(targetOsOption as ListOrString);
	} else if (pyTruthy(webgl_config)) {
		// webgl_config requires OS to be set
		throw new ValueError("OS must be set when using webgl_config");
	}

	if (gpu_passthrough && canvas_noise) {
		throw new ValueError(
			"gpu_passthrough leaves the canvas uncovered; it cannot be combined with canvas_noise: true.",
		);
	}
	if (gpu_passthrough && block_webgl) {
		throw new ValueError(
			"gpu_passthrough claims the host's GPU through WebGL; it cannot be combined with block_webgl.",
		);
	}

	// The managed install is resolved lazily in Python (camoucat_path() may
	// download); here that download is async, so do it before any sync lookup.
	if (!executable_path) {
		await utilsDeps.ensureCamoucatInstalled();
	}
	warnIfPackageOutdated();

	// The default addons are the ones that build bundles, beside its binary
	await utilsDeps.addDefaultAddons(
		addons,
		exclude_addons,
		executable_path ? String(executable_path) : utilsDeps.launchPath(),
	);

	// Confirm all addon paths are valid
	if (addons.length) {
		utilsDeps.confirmPaths(addons);
		config.addons = addons;
	}

	// Get the Firefox version
	let ffVersionStr: string;
	if (ff_version) {
		ffVersionStr = String(ff_version);
		LeakWarning.warn(loadWarnings().ff_version, i_know_what_im_doing);
	} else {
		ffVersionStr = resolveVerstr(executable_path).split(".")[0];
	}

	// Generate a fingerprint
	let usedPreset = false;
	if (fingerprint != null) {
		// User passed a custom fingerprint
		if (!i_know_what_im_doing) {
			checkCustomFingerprint(fingerprint);
		}
	} else if (pyTruthy(fingerprint_preset)) {
		// User opted into real fingerprint presets
		const preset = isPlainObject(fingerprint_preset)
			? fingerprint_preset
			: await utilsDeps.getRandomPreset(targetOsOption, ffVersionStr);
		if (pyTruthy(preset)) {
			mergeInto(
				config,
				await utilsDeps.fromPreset(preset as any, ffVersionStr, salt),
			);
			usedPreset = true;
		}
	}

	// Bound the geometry to the real display. The generator only honours this
	// when its pool has a match, so it is re-applied after generation as well.
	// `headless` and "is there a display to probe" are separate questions.
	let screenCons: Screen | null = screen
		? toScreen(screen)
		: utilsDeps.hasDisplay(env)
			? utilsDeps.getScreenCons(headless)
			: null;

	// launchPersistentContext({viewport}) shows its pages at that size from the
	// first one, so a drawn identity is drawn around it: a window the recorded
	// chrome larger than the viewport, on a screen that holds that window.
	const launchViewport = boxSize(passthrough.viewport);
	const fitViewport =
		launchViewport !== null &&
		!userSetScreenWindow &&
		!usedPreset &&
		fingerprint == null;
	if (fitViewport) {
		screenCons = viewportScreenBound(
			launchViewport,
			targetOsOption,
			screenCons,
			window,
		);
	}

	// The monitor a headful window opens on. headless='virtual' reaches here as
	// headless=false with a 1x1 Xvfb (virtdisplay.ts), which is no real screen.
	const monitor = headless === false && !virtual_display ? screenCons : null;

	if (!usedPreset && fingerprint == null) {
		// A Mac with a named x86 CPU is an Intel Mac, with a screen and cores
		// one has (coherence.intelMacConditions), as NewContext draws it. The
		// conditions bind only a Mac, so the OS is drawn first.
		let machine: Record<string, (value: any) => boolean> | null = null;
		const osNames = osNamesOf(targetOsOption);
		if (
			cpu != null &&
			osNames.includes("macos") &&
			namedCpuArch(cpu, "mac") === "x86"
		) {
			await ensureModel();
			targetOsOption = drawOsAmong(osNames);
			if (targetOsOption === "macos") machine = coherence.intelMacConditions();
		}
		// Default: synthetic generation via fpgen (infinite unique fingerprints)
		fingerprint = await utilsDeps.generateFingerprint({
			screen: screenCons ?? undefined,
			window,
			os: targetOsOption,
			machine,
		});
		if (
			monitor &&
			utilsDeps.osName() === "lin" &&
			!userSetScreenWindow &&
			!monitorHolds(fingerprint, monitor)
		) {
			// The bound is in CSS pixels and fpgen takes no condition across a
			// screen and its scale: a MacBook's 1512x982 meets a 1920x1080
			// monitor's and needs 3024x1964. A display of that OS at 100% fits.
			// fpgen hands a predicate casefolded keys.
			fingerprint = await utilsDeps.generateFingerprint({
				screen: screenCons ?? undefined,
				window,
				os: OS_NAMES[determineUaOs(fingerprint.navigator.userAgent)],
				machine: {
					...(machine ?? {}),
					window: (w) => w?.devicepixelratio === 1,
				},
			});
		}
	}

	if (!usedPreset && fingerprint != null) {
		// Inject the generated fingerprint into the config
		mergeInto(config, utilsDeps.fromFpgen(fingerprint, ffVersionStr));
	}

	const targetOs = getTargetOs(config);
	if (cpu !== undefined && cpu !== null) {
		Object.assign(config, coherence.resolveCpu(cpu, targetOs));
	}

	// The display scale is part of the drawn identity, as its screen is: a
	// MacBook's 1512x982 is only recorded at 2. fpgen.yml leaves it unmapped,
	// and unmapped the page reports this host's scale. A drawn ratio no display
	// offers is a browser zoom that shrank the CSS sizes (1760x990 at 1.0909 is
	// a 1920x1080 monitor at 110%): it moves to the display's scale with the
	// geometry rescaled, so the screen is the display it was recorded on. Here,
	// before the display clamp and the available area are derived from it. A
	// caller's layout.css.devPixelsPerPx is the scale the page renders at: a
	// zoomed ratio moves to it and a real one gives way to it, otherwise the
	// page reports one devicePixelRatio and matches another in
	// matchMedia('(resolution)'). So does a real one the monitor has no room for.
	if (
		!usedPreset &&
		fingerprint != null &&
		typeof fingerprint === "object" &&
		!userSetScreenWindow &&
		!("window.devicePixelRatio" in config)
	) {
		const drawnDpr = (fingerprint as Record<string, any>).window
			?.devicePixelRatio;
		const callerScale = Number(
			firefox_user_prefs["layout.css.devPixelsPerPx"] ?? -1,
		);
		if (coherence.isDisplayRatio(drawnDpr, targetOs)) {
			if (
				!(callerScale > 0) &&
				(!monitor || monitorHolds(fingerprint, monitor))
			)
				config["window.devicePixelRatio"] = drawnDpr;
		} else if (coherence.isZoomedRatio(drawnDpr, targetOs)) {
			config["window.devicePixelRatio"] = drawnDpr;
			let scale = callerScale > 0 ? callerScale : undefined;
			if (fitViewport && launchViewport && scale === undefined) {
				// The screen was drawn to hold the viewport's window at the drawn
				// ratio, and a larger one shrinks it: the nearest display mode at
				// which it still does.
				const floor = screenFloor(
					targetOs,
					{ width: launchViewport[0], height: launchViewport[1] },
					window ? { width: window[0], height: window[1] } : null,
				);
				scale = coherence.scaleThatHolds(config, targetOs, floor);
			}
			coherence.repairDevicePixelRatio(config, targetOs, scale);
		}
	}

	// After the ratio moved, which rescales every CSS size: the viewport is in
	// the pixels the page reports, so its window is placed in them too.
	if (fitViewport && launchViewport && !window) {
		const [chromeW, chromeH] = RECORDED_WINDOW_CHROME[targetOs];
		placeWindow(
			config,
			launchViewport[0] + chromeW,
			launchViewport[1] + chromeH,
		);
	}

	// A preset whose screen is a phone viewport is not a real desktop device.
	if (!userSetScreenWindow && coherence.screenIsImplausible(config)) {
		coherence.repairScreenOrientation(config);
		utilsDeps.liftNetbookScreen(config, targetOs);
	}

	// Correct fingerprint inconsistencies that leak as headless /
	// impossible-geometry tells, unless the user is driving these themselves.
	if (!userSetArch) utilsDeps.fixNavigatorArch(config, targetOs);
	if (!userSetNavigator)
		utilsDeps.fixHardwareConcurrency(
			config,
			Boolean(pin_cpu_cores),
			{},
			targetOs,
		);
	if (!userSetScreenWindow) {
		// Lift netbook-era geometry to something current hardware reports,
		// before the display clamp below so a genuinely small real monitor still
		// wins (#729). Synthetic draws only: a preset is a real device.
		if (!usedPreset) {
			utilsDeps.liftNetbookScreen(config, targetOs);
		}
		// Headful on a real monitor only: this bound exists so the window fits
		// the screen it is drawn on. headless has no window to overflow, and
		// headless="virtual" reaches here as headless=false with a 1x1 Xvfb.
		if (headless === false && !virtual_display && screenCons) {
			// Rounded first: 3840 / (60/34) is 2176 less a float error.
			const fit = coherence.layoutRatio(physicalScale(config));
			const held = (cap: number) => Math.trunc(Number((cap / fit).toFixed(6)));
			utilsDeps.clampScreenToDisplay(
				config,
				(screenCons.maxWidth && held(screenCons.maxWidth)) as number,
				(screenCons.maxHeight && held(screenCons.maxHeight)) as number,
			);
		}
		utilsDeps.followBaselineProtection(config, targetOs);
		utilsDeps.clampWindowDimensions(config);
		utilsDeps.clampWindowPosition(config);
	} else {
		// A caller's screen or window keeps its sizes, but a position the
		// caller did not set was drawn on fpgen's screen: 1529,-7 put a
		// 1280-wide window past a caller's 1382-wide screen. It is moved onto
		// the claimed screen, or every context of the browser, its first one
		// included, claims a larger screen to hold the window
		// (fitContextScreen).
		// Stock's maximized window hangs its borders off the screen at -8,-8
		// (presentWindowFrame); that position is the screen's, not fpgen's.
		// The page reads the available screen and touch points baseline
		// protection reports for the claimed OS, whatever the config says, so a
		// caller's screen claims them too (daijro/camoucat#1131). Drawn window
		// sizes are fitted inside it; the caller's own are kept.
		utilsDeps.followBaselineProtection(config, targetOs);
		if (!inMaximizedForm(config, targetOs)) {
			const sizes = Object.fromEntries(
				callerWindowSizes
					.filter((key) => key in config)
					.map((key) => [key, config[key]]),
			);
			utilsDeps.clampWindowDimensions(config);
			Object.assign(config, sizes);
			utilsDeps.clampWindowPosition(config, drawnWindowPosition);
		}
	}

	// Deliberately NOT setting window.history.length: browser/settings/camoucat.cfg runs
	// Firefox's stock max_entries, so the real value starts at 1 and grows with
	// each navigation; pinning it would contradict history.back().

	// Update fonts list
	if (fonts?.length) {
		config.fonts = fonts;
	}

	if (custom_fonts_only) {
		firefox_user_prefs["gfx.bundled-fonts.activate"] = 0;
		if (fonts?.length) {
			LeakWarning.warn(loadWarnings().custom_fonts_only, i_know_what_im_doing);
		} else {
			throw new ValueError(
				"No custom fonts were passed, but `custom_fonts_only` is enabled.",
			);
		}
	} else if (!userSetFonts || !pyTruthy(config.fonts)) {
		// Draw the font subset HERE, after every identity fix-up above, so the
		// seed sees the final UA/screen/cores/GPU: the same presented identity
		// always gets the same font list (#442/#765).
		const osName = OS_NAMES[targetOs] ?? "macos";
		try {
			config.fonts = utilsDeps.generateRandomFontSubset(
				osName,
				utilsDeps.identitySeed(config, salt),
				// host's own OS on macOS/Windows: the real system fonts are used
				// (font-hijacker.patch keeps the bundle inactive), so only the OS
				// base is claimed
				(targetOs === "mac" || targetOs === "win") &&
					utilsDeps.hostOsKey() === targetOs,
			);
		} catch (e) {
			if (!isPyError(e, "OSError", "ValueError")) throw e;
			FallbackWarning.warn(
				"Drawing the font list",
				`every font fonts.json lists for ${targetOs}`,
				e,
				config["navigator.userAgent"],
			);
			updateFonts(config, targetOs);
		}
	}

	// A caller's list (a captured enumeration, a profile's bundle) and a native
	// launch's OS base expand; a drawn list is one a real device reported and
	// already holds the names it had.
	if (targetOs === "win" && (userSetFonts || utilsDeps.hostOsKey() === "win")) {
		// Windows enumerates DirectWrite's families ("Arial", "Rockwell", "Sitka
		// Text"), and once its deferred font-info loader has landed a page can also
		// ask for the nameID 1/16 names of their faces (Arial Black, Rockwell Extra
		// Bold, the bare Sitka). The allowlist has to hold those names or it blocks
		// them for good: windowsLegacyFontFamilies maps each family to them. Arial
		// and Franklin Gothic ship with Windows, but Arial Narrow and Franklin
		// Gothic Demi/Heavy are faces Office adds to them, so
		// windowsOfficeLegacyFontFamilies applies only to a list that holds an
		// Office family.
		const expanded: string[] = [...(config.fonts || [])];
		const presented = new Set(expanded);
		const tables = [LAUNCHER_CONSTANTS.windowsLegacyFontFamilies];
		const office = new Set(LAUNCHER_CONSTANTS.windowsOfficeFontFamilies);
		if (expanded.some((name) => office.has(name))) {
			tables.push(LAUNCHER_CONSTANTS.windowsOfficeLegacyFontFamilies);
		}
		for (const table of tables) {
			for (const [canonical, aliases] of Object.entries(table)) {
				if (!presented.has(canonical)) continue;
				for (const alias of aliases) {
					if (!presented.has(alias)) {
						expanded.push(alias);
						presented.add(alias);
					}
				}
			}
		}
		config.fonts = expanded;
	}
	claimDialogFont(config, targetOs);

	// Draw the identity's media devices unless the caller set any mediaDevices:
	// key. An empty enumerateDevices() list is a headless tell; a wrong label
	// after a grant is a spoof tell.
	if (!userSetMediaDevices) {
		await utilsDeps.setMediaDevicesDefaults(config, salt, camera ?? false);
	}

	// The output device's AudioContext.outputLatency, for an identity of
	// another OS (audio-output-latency.json).
	setOutputLatencyDefault(config, salt, targetOs, utilsDeps.hostOsKey());

	// The display's ICC profile, which tagged images are converted to
	// (display_profile.ts; display-profiles.json).
	applyDisplayProfile(
		firefox_user_prefs,
		userPrefKeys,
		display_profile,
		config,
		utilsDeps.identitySeed(config, salt),
		targetOs,
		utilsDeps.hostOsKey(),
		utilsDeps.installDir(),
	);

	// Scrollbars: pin the look-and-feel to the claimed OS so headless == headed
	// == stock, and for Windows to the version the identity's font draw
	// presents (Win11 fonts with classic scrollbars is a pair no real machine
	// produces).
	if (targetOs === "win") {
		const presentedFonts: string[] = config.fonts || [];
		const windows11 =
			!presentedFonts.length ||
			presentedFonts.some((font) => WINDOWS_11_MARKER_FONTS.has(font));
		setInto(firefox_user_prefs, "ui.useOverlayScrollbars", windows11 ? 1 : 0);
	} else {
		setInto(firefox_user_prefs, "ui.useOverlayScrollbars", 1);
	}

	// Colour scheme: on its own OS the browser follows the desktop like stock
	// Firefox. An identity of another OS has no desktop to follow (a window reads
	// the host's theme, headless reads none), so it gets the claimed OS's
	// out-of-the-box setting, light. colorScheme or the pref overrides it.
	if (targetOs !== utilsDeps.hostOsKey()) {
		setInto(firefox_user_prefs, "ui.systemUsesDarkTheme", 0);
	}

	// Headless Firefox on Linux has no GTK: its look-and-feel is a table of
	// stand-ins a page reads. A ui.* pref comes before that table, so headless
	// reads what stock reads on the desktop a Linux identity claims
	// (headless-desktop.json). A virtual display has no desktop behind it
	// either. On a real one, GTK gives the desktop's own values.
	if (
		(headless === true || virtual_display) &&
		targetOs === "lin" &&
		utilsDeps.hostOsKey() === "lin"
	) {
		for (const [pref, value] of Object.entries(HEADLESS_DESKTOP.lin.prefs)) {
			setInto(firefox_user_prefs, pref, value);
		}
	}

	// Stock doubles a wheel's lines on Windows and Linux and never on macOS, and
	// a page reads the result in deltaY (docs/input-dispatch.md).
	setInto(
		firefox_user_prefs,
		"mousewheel.system_scroll_override.enabled",
		targetOs !== "mac",
	);

	// Only macOS Firefox has -moz-osx-font-smoothing (and its -webkit- alias);
	// the host build decides, and a page that lists a style's properties sees it.
	setInto(
		firefox_user_prefs,
		"layout.css.osx-font-smoothing.enabled",
		targetOs === "mac",
	);

	// A Windows identity on another host: answers that come from the host
	// build's platform code are set to what stock Windows Firefox gives.
	if (targetOs === "win" && utilsDeps.hostOsKey() !== "win") {
		// Math.sin/cos/tan/pow as the Windows CRT computes them, to the last bit
		// (windows-crt-math.patch).
		setInto(firefox_user_prefs, "javascript.options.use_ucrt_math", true);

		// Keyboard: Windows' shortcut tables instead of GTK's text bindings, and
		// AltGr as keyCode 18 rather than 225 (windows-keyboard.patch).
		setInto(config, "input:windowsKeyboard", true);

		for (const [pref, value] of Object.entries(WINDOWS_BEHAVIOUR_PREFS)) {
			setInto(firefox_user_prefs, pref, value);
		}

		// WebCodecs H.264 encoding: Windows always has Media Foundation's
		// encoder, Linux Firefox only the system FFmpeg's. Not faked; see
		// launch_options in the Python launcher.
		if (utilsDeps.hostOsKey() === "lin" && !hasSystemAvcodec()) {
			LeakWarning.warn(loadWarnings().no_h264_encoder, i_know_what_im_doing);
		}

		// The scrollbars pinned above are drawn by the host build's theme (GTK's
		// 12 px where Windows 10 draws 17): draw Windows' own, 4 Windows 10 or
		// 5 Windows 11 (17 px: only Windows' build reads a system metric).
		const overlay = firefox_user_prefs["ui.useOverlayScrollbars"];
		setInto(
			firefox_user_prefs,
			"widget.non-native-theme.scrollbar.style",
			overlay ? 5 : 4,
		);
	}

	// Per-character font fallback, LINUX ONLY: with async fallback on, the
	// first measurement of a character only one bundled family provides returns
	// the primary family's .notdef. macOS must NOT get this. The skip belongs to
	// the Linux platform code, so another OS's identity on a Linux host needs it
	// too.
	const hostOs = utilsDeps.hostOsKey();
	if (targetOs === "lin" || hostOs === "lin") {
		setInto(firefox_user_prefs, "gfx.font_rendering.fallback.async", false);
	}

	// Per-language and generic fonts: the build only has its own platform's
	// font.name-list defaults, so another OS's identity takes that OS's stock
	// values where they differ from the host build's, on any host (with
	// fallback-fonts-claimed-os.patch for the per-script table).
	if (
		(targetOs === "win" || targetOs === "mac") &&
		hostOs !== null &&
		targetOs !== hostOs
	) {
		for (const [pref, value] of Object.entries(
			stockFontPrefs(targetOs, hostOs),
		)) {
			setInto(firefox_user_prefs, pref, value);
		}
	}

	// Line boxes: DirectWrite's ascent, descent and em height rather than
	// FreeType's pixel-rounded ones (font-metrics-windows.patch).
	if (targetOs === "win" && hostOs !== "win") {
		setInto(config, "fonts:metrics", "windows");
	}

	// Glyph pixels: DirectWrite's coverage and TrueType hinting rules rather
	// than FreeType's (font-raster-windows.patch). Only the Linux (GTK) build
	// carries that rasterizer.
	if (targetOs === "win" && hostOs === "lin") {
		setInto(config, "fonts:raster", "windows");
	}

	// canPlayType()/isTypeSupported() and decodingInfo() answer for the claimed
	// OS instead of the host's decoders (#558), power-efficient for the codecs
	// a Windows GPU decodes.
	if ((targetOs === "win" || targetOs === "mac") && hostOs !== targetOs) {
		setInto(config, "media:spoof_codecs", true);
		if (targetOs === "win") {
			setInto(config, "media:hwCodecs", [...WINDOWS_HW_CODECS]);
		}
	}

	// Glyph advances at subpixel offsets, as DirectWrite and CoreText place
	// them, rather than rounded to whole pixels by the host's hinting.
	if ((targetOs === "win" || targetOs === "mac") && hostOs !== targetOs) {
		setInto(
			firefox_user_prefs,
			"gfx.text.subpixel-position.force-enabled",
			true,
		);
	}

	// Windows' system colours instead of the host theme's.
	if (targetOs === "win" && hostOs !== "win") {
		for (const [pref, value] of Object.entries(WINDOWS_UI_COLORS)) {
			setInto(firefox_user_prefs, pref, value);
		}
	}

	// Storage quota, from the host's own disk (see stockProfileDiskCapacityKb).
	const quotaLimitKb = utilsDeps.stockProfileDiskCapacityKb();
	if (quotaLimitKb) {
		setInto(firefox_user_prefs, QUOTA_FIXED_LIMIT_PREF, quotaLimitKb);
	}

	// navigator.doNotTrack and navigator.globalPrivacyControl are pref-backed in
	// Firefox; spoofing them anywhere else leaves the wire (or the worker)
	// contradicting the API (daijro/camoucat#760). A stock Firefox 152 reports
	// "unspecified" and false, so generated values are dropped unless the
	// caller set them explicitly. screen.colorDepth is left as drawn.
	if (!userSetDnt) {
		delete config["navigator.doNotTrack"];
	}
	if (!userSetGpc) {
		delete config["navigator.globalPrivacyControl"];
	}
	const dnt = config["navigator.doNotTrack"];
	firefox_user_prefs["privacy.donottrackheader.enabled"] =
		dnt != null && pyStr(dnt) === "1";
	const gpc = config["navigator.globalPrivacyControl"];
	firefox_user_prefs["privacy.globalprivacycontrol.enabled"] =
		gpc != null ? pyTruthy(gpc) : false;

	// Accept-Encoding: Firefox's own value is already what the identity claims,
	// so the generated header is dropped unless the caller set it.
	if (!userSetAcceptEncoding) {
		delete config["headers.Accept-Encoding"];
	}

	// A proxied identity is a machine at the exit: a real proxy resolves the
	// exit through itself whenever geoip is available (Python's launch_options).
	if (
		geoip == null &&
		allowGeoip() &&
		pyTruthy(proxy) &&
		!(proxy?.server ?? "").includes("localhost") &&
		!isDomainSet(config, "geolocation")
	) {
		geoip = true;
	}

	// A caller's position is one unit: half of it with the exit's other half is
	// a point in neither place.
	const ownPosition = ["geolocation:latitude", "geolocation:longitude"].filter(
		(key) => key in config,
	);
	if (ownPosition.length === 1) {
		throw new Error(
			`geolocation:latitude and geolocation:longitude go together; the config sets only ${ownPosition[0]}.`,
		);
	}

	// Set geolocation
	if (pyTruthy(geoip)) {
		geoipAllowed(); // Assert that geoip is allowed

		let geoipIp: string;
		if (geoip === true) {
			// Find the user's IP address
			geoipIp = proxy
				? await utilsDeps.publicIp(ProxyHelper.asString(proxy))
				: await utilsDeps.publicIp();
		} else {
			geoipIp = geoip as string;
		}

		// Spoof WebRTC if not blocked
		if (!block_webrtc) {
			if (validIPv4(geoipIp)) {
				setInto(config, "webrtc:ipv4", geoipIp);
			} else if (validIPv6(geoipIp)) {
				setInto(config, "webrtc:ipv6", geoipIp);
			}
		}

		const geolocation = await utilsDeps.getGeolocation(
			geoipIp,
			geoip_db,
			utilsDeps.localeSeed(config, salt),
		);
		const geoConfig = geolocation.asConfig();
		// The locale is one unit: a caller who set any of it gets none of
		// geoip's (its script on the caller's language made a tag no Firefox
		// reports).
		const ownLocale = [
			"locale:language",
			"locale:region",
			"locale:script",
		].some((key) => key in config);
		for (const [key, value] of Object.entries(geoConfig)) {
			if (ownLocale && key.startsWith("locale:")) continue;
			if (ownPosition.length && key.startsWith("geolocation:")) continue;
			setInto(config, key, value);
		}

		// Without a proxy, a site that has an IPv6 address sees this host's,
		// not the IPv4 address the identity was drawn from. Keep IPv6 only when
		// it places the host where the identity does; otherwise the browser
		// behaves as on an IPv4-only network.
		if (
			!proxy &&
			validIPv4(geoipIp) &&
			!(await keepsIPv6(geoConfig, geoip_db, i_know_what_im_doing))
		) {
			config["network:ipv4Only"] = true;
		}
	}

	// Geolocation asks as stock Firefox does: a site never granted reads
	// permissions.query 'prompt' and getCurrentPosition shows the prompt; the
	// identity's coordinates are what a granted site receives.
	if (
		// Raise a warning when a proxy is being used without spoofing
		// geolocation. This warning cannot be ignored with i_know_what_im_doing.
		pyTruthy(proxy) &&
		!(proxy?.server ?? "").includes("localhost") &&
		!isDomainSet(config, "geolocation")
	) {
		LeakWarning.warn(loadWarnings().proxy_without_geoip);
	}

	// An HTTP proxy carries no UDP: WebRTC and HTTP/3 then act as on a machine
	// whose firewall drops every datagram, which few people's does. A SOCKS5
	// proxy with UDP ASSOCIATE sends them from the exit.
	if (proxy && proxyCarriesNoUdp(String(proxy.server ?? ""))) {
		LeakWarning.warn(loadWarnings().proxy_http_no_udp, i_know_what_im_doing);
	}

	await applyProxyDns(
		proxy_dns,
		proxy,
		config,
		firefox_user_prefs,
		pyTruthy(geoip),
	);
	applyProxyOptimisticData(proxy_optimistic_data, proxy, firefox_user_prefs);

	// Set locale
	if (pyTruthy(locale)) {
		await handleLocales(
			locale as string | string[],
			config,
			utilsDeps.localeSeed(config, salt),
		);
	}

	// Select the browser's UI locale to match the Intl locale. Always set: an
	// EMPTY value would follow the host OS locale.
	let requested: string;
	if (pyTruthy(config["locale:language"])) {
		requested = [
			config["locale:language"],
			config["locale:script"],
			config["locale:region"],
		]
			.filter((part) => pyTruthy(part))
			.join("-");
	} else {
		requested = "en-US";
	}
	setInto(firefox_user_prefs, "intl.locale.requested", requested);

	// Stock learns its home region from a network lookup this launch turns
	// off, and writes it here. Without it the search service offers the
	// region-less engine list and the DoH rollout never decides.
	if (pyTruthy(config["locale:region"])) {
		setInto(
			firefox_user_prefs,
			"browser.search.region",
			config["locale:region"],
		);
	}

	// The webcompat add-on picks its per-site interventions by the host's OS
	// (intervention_helpers.js getOS); its override makes it match the claimed
	// one. It reads the pref once at startup, so a context claiming another OS
	// keeps the launch's interventions.
	setInto(
		firefox_user_prefs,
		"extensions.webcompat.platform_override",
		WEBCOMPAT_PLATFORMS[targetOs],
	);

	// Spoof the speech-synthesis voice list. This has to fail CLOSED: leaving
	// `voices` unset exposes every native voice on the box (#731). Drawn after
	// the locale is resolved: the Windows voice list is the display language's
	// pack.
	if (
		!userSetVoices ||
		(!("voices" in config) && !("voices:speechd" in config))
	) {
		const osNameV = OS_NAMES[targetOs] ?? "macos";
		let voiceLocale = config["navigator.language"];
		if (pyTruthy(config["locale:language"])) {
			voiceLocale = [config["locale:language"], config["locale:region"]]
				.filter((part) => pyTruthy(part))
				.join("-");
		}
		try {
			Object.assign(
				config,
				utilsDeps.drawVoiceConfig(
					osNameV,
					voiceLocale ?? null,
					utilsDeps.identitySeed(config, salt),
				),
			);
		} catch (e) {
			if (!isPyError(e, "OSError", "ValueError", "KeyError")) throw e;
			// An empty list still blocks the host's voices (see below), so a
			// generation failure degrades to "no voices" rather than "all of
			// the host's".
			FallbackWarning.warn(
				"Drawing the speech voices",
				"no speech voices",
				e,
				config["navigator.userAgent"],
			);
			config.voices = [];
		}
	}

	// Pin the block explicitly instead of relying on a non-empty list to imply
	// it. setInto leaves an explicit caller value alone.
	setInto(config, "voices:blockIfNotDefined", true);
	// A context draws its voices for its own OS and locale. The browser
	// registers every voice such a draw can take, and shows each context only
	// the ones it lists.
	setInto(config, "voices:pool", voicePool());
	// Linux's speech-dispatcher voices, as one grid of every release: a Linux
	// context's list names them, and they are too many to list in voices:pool.
	setInto(config, "voices:pool:speechd", voicePoolSpeechd());

	applyHumanize(config, humanize, humanize_engine);

	// Enable the main world context creation
	if (main_world_eval) {
		setInto(config, "allowMainWorld", true);
	}

	// Allow addon open new tabs
	if (allow_addon_new_tab) {
		setInto(config, "allowAddonNewtab", true);
	}

	// Fresh profiles get a toggle's pref only when on. A persistent profile
	// may need the stock value written once to clear an earlier toggled value.
	const profileDir = (passthrough.user_data_dir ?? passthrough.userDataDir) as
		| string
		| undefined;
	block_images = applyLowBandwidth(
		low_bandwidth,
		enable_cache,
		block_images,
		firefox_user_prefs,
		profileDir,
		i_know_what_im_doing,
	);
	if (block_images) {
		LeakWarning.warn(loadWarnings().block_images, i_know_what_im_doing);
	}
	if (disable_coop) {
		LeakWarning.warn(loadWarnings().disable_coop, i_know_what_im_doing);
	}
	for (const [on, pref, stock, toggled] of [
		[block_images, "permissions.default.image", 1, 2],
		[block_webrtc, "media.peerconnection.enabled", true, false],
		[
			disable_coop,
			"browser.tabs.remote.useCrossOriginOpenerPolicy",
			true,
			false,
		],
	] as [unknown, string, unknown, unknown][]) {
		setTogglePref(
			firefox_user_prefs,
			pref,
			Boolean(on),
			stock,
			toggled,
			profileDir,
		);
	}
	// A persistent context takes its context options here.
	if (passthrough.is_mobile || passthrough.isMobile) {
		LeakWarning.warn(loadWarnings().is_mobile, i_know_what_im_doing);
	}

	// Drop values the source supplied that this identity cannot keep, before the
	// WebGL pool below defers to them. Here, not earlier, because the check
	// reads the core count and the screen, which the launch replaces above.
	warnKeptIncoherent(
		coherence.dropIncoherentSourceValues(config, targetOs, callerKeys),
	);

	// A host rendering in software renders on the build's own llvmpipe, and
	// every probe below reads that driver's limits.
	if (!gpu_passthrough && !block_webgl) {
		env = await withBundledSoftwareGl(
			resolvedExecutable,
			headless,
			env,
			firefox_user_prefs,
		);
	}

	const namedPair = pyTruthy(webgl_config)
		? (webgl_config as Gpu)
		: [config["webGl:vendor"], config["webGl:renderer"]];
	const namedGpu: [string, string] | null = namedPair.every(pyTruthy)
		? [namedPair[0], namedPair[1]]
		: null;
	let passthroughFamily: string | null = null;
	let coverCanvas: boolean;
	let host: Gpu | null;
	if (gpu_passthrough) {
		passthroughFamily = await planPassthrough(namedGpu, () =>
			utilsDeps.hostGpu(
				resolvedExecutable,
				headless,
				env,
				firefox_user_prefs,
				true,
			),
		);
		[coverCanvas, host] = [false, null];
	} else {
		[coverCanvas, host] = await planRendering(
			targetOs,
			canvas_noise,
			namedGpu,
			Boolean(block_webgl),
			() =>
				utilsDeps.hostGpu(
					resolvedExecutable,
					headless,
					env,
					firefox_user_prefs,
				),
		);
	}
	if (coverCanvas) {
		addCanvasPlaceholder(firefox_user_prefs);
		LeakWarning.warn(loadWarnings().canvas_noise, i_know_what_im_doing);
	}

	if (block_webgl) {
		firefox_user_prefs["webgl.disabled"] = true;
		LeakWarning.warn(loadWarnings().block_webgl, i_know_what_im_doing);
	} else {
		let webglFp: Record<string, any>;
		const seed = () =>
			utilsDeps.identitySeed(config as Record<string, any>, salt);
		// GPU source precedence is explicit webgl_config, caller/preset pair,
		// host GPU, then the default sampler. webglForGpu raises for a GPU fpgen
		// has never seen: the caller asked for something that does not exist.
		const named: [string, string] | null = pyTruthy(webgl_config)
			? (webgl_config as [string, string])
			: pyTruthy(config["webGl:vendor"]) && pyTruthy(config["webGl:renderer"])
				? [config["webGl:vendor"], config["webGl:renderer"]]
				: null;
		const limits = () =>
			hostWebglAsStock(resolvedExecutable, headless, env, firefox_user_prefs);
		if (named) {
			// A GPU the caller or preset named on the host's own OS raises when
			// the host refuses all its devices; on another OS nothing can fit.
			const identitySeed = seed();
			webglFp = await drawWithinHost(
				(hostLimits) =>
					utilsDeps.webglForGpu(
						targetOs,
						named[0],
						named[1],
						identitySeed,
						hostLimits,
					),
				limits,
				targetOs === utilsDeps.hostOsKey(),
				i_know_what_im_doing,
			);
		} else if (host) {
			// Claim the GPU the canvas really renders on, with the limits a page
			// measures on it here.
			webglFp = await utilsDeps.webglForGpu(targetOs, ...host, seed());
			const hostLimits = await limits();
			if (hostLimits != null) webglFp = withHostLimits(webglFp, hostLimits);
		} else {
			// Synthetic path: keep the GPU coherent with the screen fpgen already
			// picked. Sampling the two independently yields pairs no real machine
			// ships -- a discrete desktop GPU behind a 1024x600 panel (#729).
			const identitySeed = seed();
			webglFp = await drawWithinHost(
				(hostLimits) =>
					utilsDeps.sampleWebglForScreen(
						targetOs,
						config["screen.width"],
						config["screen.height"],
						identitySeed,
						config["navigator.hardwareConcurrency"],
						config,
						passthroughFamily,
						hostLimits,
					),
				limits,
				false,
				i_know_what_im_doing,
			);
		}
		const enableWebgl2 = webglFp.webGl2Enabled;
		delete webglFp.webGl2Enabled;

		// mergeInto() never replaces an existing key. Drop a preset's pair so an
		// explicit webgl_config cannot leave its names over the pinned device's
		// measured parameters.
		if (pyTruthy(webgl_config)) {
			delete config["webGl:vendor"];
			delete config["webGl:renderer"];
		}
		// Merge the WebGL fingerprint into the config
		mergeInto(config, webglFp);
		// Set the WebGL preferences
		mergeInto(firefox_user_prefs, {
			"webgl.enable-webgl2": enableWebgl2,
			"webgl.force-enabled": true,
		});
	}

	// The CPU follows the GPU, so it is drawn once the GPU is final. A CPU the
	// caller named that the GPU contradicts (a preset's, webgl_config's, the
	// host's) is no machine at all.
	if (cpu !== undefined && cpu !== null) {
		const conflict = coherence.cpuConflict(
			config,
			targetOs,
			coreCountNote(userSetNavigator, Boolean(pin_cpu_cores)),
		);
		if (conflict) throw new ValueError(`cpu=${pyRepr(cpu)}: ${conflict}`);
	}
	setCpuDefault(config, targetOs, salt);

	// Every identity passes the whole-identity checks, whatever built it. The
	// pools are sampled independently, so a machine that never existed can be
	// assembled from parts that are each fine on their own. See coherence.ts.
	const incoherent = coherence.apply(config, targetOs, callerKeys);
	warnKeptIncoherent(incoherent);
	if (callerKeys.has("navigator.userAgent"))
		warnOtherFirefox(config["navigator.userAgent"], ffVersionStr);
	if (incoherent.length && debug) {
		for (const violation of incoherent) {
			console.log(
				`Incoherent identity (${violation.rule}): ${violation.detail}`,
			);
		}
	}

	// The browser computes canvas, audio, Opus, wasm and NaNs as the claimed
	// CPU does (cpu-identity.patch). A build without the patch ignores the pref
	// and computes as the host does.
	const cpuPref = launchCpuIdentityPref(
		config,
		(cpu !== undefined && cpu !== null) ||
			callerKeys.has("cpu:arch") ||
			callerKeys.has("cpu:manufacturer"),
		() => utilsDeps.armEmulationFast(resolvedExecutable),
	);
	if (cpuPref && !("general.cpu_identity" in firefox_user_prefs)) {
		firefox_user_prefs["general.cpu_identity"] = cpuPref;
	}
	if (
		vpxRealtimeOnly(config, targetOs) &&
		!("media.libvpx.realtime_only" in firefox_user_prefs)
	) {
		firefox_user_prefs["media.libvpx.realtime_only"] = true;
	}

	// Render at the claimed display scale, so (resolution) and the CSS geometry
	// agree with devicePixelRatio as on the real machine (#933). That includes 1:
	// on a HiDPI host the host's own scale would otherwise reach (resolution).
	const dpr = Number(config["window.devicePixelRatio"]);
	if (dpr && !("layout.css.devPixelsPerPx" in firefox_user_prefs)) {
		firefox_user_prefs["layout.css.devPixelsPerPx"] = String(dpr);
	}

	// The window frame a page measures is the host's own chrome (GTK's 86x192
	// under XWayland); a Windows or macOS identity on another host reports its
	// OS's frame at its display scale, after the coherence pass
	// (python/camoucat/src/utils.py launch_options).
	if (
		(targetOs === "win" || targetOs === "mac") &&
		utilsDeps.hostOsKey() !== targetOs
	) {
		presentWindowFrame(config, targetOs, !userSetScreenWindow);
	}
	if (monitor) {
		const fit = physicalScale(config, firefox_user_prefs);
		// With a claimed frame the real window holds the content area, the outer
		// size less that frame.
		const frameSides = { Width: ["Left", "Right"], Height: ["Top", "Bottom"] };
		for (const [axis, cap] of [
			["Width", monitor.maxWidth],
			["Height", monitor.maxHeight],
		] as const) {
			const outer = config[`window.outer${axis}`];
			let size = outer;
			if (size) {
				for (const side of frameSides[axis]) {
					size -= Number(config[`window.frame${side}`] ?? 0);
				}
			}
			const held =
				size !== outer
					? ` (a ${size}px content area inside the claimed frame)`
					: "";
			if (cap && size && size * fit > cap) {
				throw new Error(
					`window.outer${axis} ${outer}${held} at display scale ${fit} needs ${size * fit} pixels, ` +
						`but this monitor has ${cap}. Pass a smaller screen and window, or run headless.`,
				);
			}
		}
	}

	setWebgpu(
		firefox_user_prefs,
		targetOs,
		[config["webGl:vendor"], config["webGl:renderer"]],
		host,
		Boolean(gpu_passthrough),
	);
	// A passed-through adapter reports the limits of the host's wgpu backend,
	// not of D3D12 on the Windows Firefox the identity claims (setWebgpu sets
	// the rest of the claimed OS's WebGPU surface). Only the camoucat-pro-free
	// browser reads webGpu:limits (webgpu-limits-spoofing.patch).
	if (
		gpu_passthrough &&
		targetOs === "win" &&
		utilsDeps.hostOsKey() !== "win" &&
		firefox_user_prefs["dom.webgpu.enabled"]
	) {
		if (!("webGpu:limits" in config)) {
			config["webGpu:limits"] = { ...WINDOWS_WEBGPU_LIMITS };
		}
	}

	// Cache previous pages, requests, etc (uses more memory)
	if (enable_cache) {
		mergeInto(firefox_user_prefs, CACHE_PREFS);
	}

	// Print the config if debug is enabled
	if (debug) {
		console.log("[DEBUG] Config:");
		console.log(inspect(config, { depth: null, sorted: true }));
	}

	applyLaunchRules(
		targetOs,
		config,
		firefox_user_prefs,
		userPrefKeys,
		env,
		executable_path,
	);
	// Validate the config
	warnIfExecutablePredatesPlaywright(executable_path);
	utilsDeps.validateConfig(config, executable_path);

	// A SOCKS5 proxy's credentials go to Juggler, not through Playwright, which
	// refuses them (socks5Auth).
	const [launchProxy, proxyAuth] = socks5Auth(proxy);

	// Prepare environment variables to pass to Camoucat
	const envVars: EnvVars = {
		...utilsDeps.getEnvVars(config, targetOs, executable_path),
		...getPrefEnvVars(firefox_user_prefs),
		...(proxyAuth ? proxyAuthEnv(proxyAuth) : {}),
		...env,
	};

	const result: Record<string, any> = {
		executablePath: resolvedExecutable,
		args,
		env: envVars,
		firefoxUserPrefs: firefox_user_prefs,
		headless,
		...passthrough,
	};
	// Only include proxy if it's set (Playwright validates this)
	// https://github.com/coryking/camoufox/commit/1336e8e509e8c12a896a09d9ee51f131f739f106
	// Thanks @coryking
	if (launchProxy != null) {
		result.proxy = launchProxy;
	}

	return result;
}
