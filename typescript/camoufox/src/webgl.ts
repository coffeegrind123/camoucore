/**
 * WebGL identities from the Firefox devices fpgen recorded, the twin of webgl.py.
 * One device supplies every WebGL1 and WebGL2 value, so the two never disagree,
 * and the draws run in a fixed order so a seed gives the same device in both.
 */

import {
	generate,
	lookupPossibilities,
	type TraceResult,
	traceWithEvidence,
} from "fpgen-js";
import { Random, type Seed } from "python-random";
import { gpuFitsCpu, gpuFitsMachine, gpuFitsOs } from "./coherence.js";
import {
	FPGEN_OS,
	gpuScreenIsPlausible,
	isSoftwareRenderer,
} from "./fingerprints.js";
import { gpuFamily } from "./host_rendering.js";
import {
	comparePyStr,
	KeyError,
	orjsonDumps,
	parsePyJson,
	pyStr,
	pyStrRepr,
	pyTruthy,
	ValueError,
} from "./pycompat.js";
import { LeakWarning, warningText } from "./warnings.js";

export type TargetOS = "win" | "mac" | "lin";

/** The config keys a WebGL identity sets. */
export interface WebGLData {
	"webGl:vendor": string;
	"webGl:renderer": string;
	webGl2Enabled?: boolean;
	[key: string]: any;
}

/** Which way a claimed WebGL limit must sit against the host's. */
export enum Bound {
	/** A maximum: the claim may not exceed the host's (each element of an array). */
	Max = "max",
	/** A minimum or an alignment: the claim may not be below the host's. */
	Min = "min",
	/** [low, high]: the claimed range must lie inside the host's. */
	Range = "range",
}

// The limits a page can test by allocating, linking or drawing at the claimed
// value: the getters return the identity's, but every call is validated
// against the host's GL (webgl-spoofing.patch spoofs only getParameter). A
// claim the host cannot honour fails with INVALID_VALUE, a link error or a
// clamp where the claimed device succeeds (camoucore#12). Hints a driver need
// not enforce (MAX_ELEMENTS_VERTICES/INDICES, MAX_ELEMENT_INDEX,
// MAX_SERVER_WAIT_TIMEOUT) and current state (masks, bit depths) are left out.
// Keyed by GLenum, as the `*:parameters` config keys are. webgl.py's HOST_LIMITS.
export const HOST_LIMITS: ReadonlyMap<number, readonly [string, Bound]> =
	new Map([
		[0x0d33, ["MAX_TEXTURE_SIZE", Bound.Max]],
		[0x0d3a, ["MAX_VIEWPORT_DIMS", Bound.Max]],
		[0x84e8, ["MAX_RENDERBUFFER_SIZE", Bound.Max]],
		[0x851c, ["MAX_CUBE_MAP_TEXTURE_SIZE", Bound.Max]],
		[0x8869, ["MAX_VERTEX_ATTRIBS", Bound.Max]],
		[0x8872, ["MAX_TEXTURE_IMAGE_UNITS", Bound.Max]],
		[0x8b4c, ["MAX_VERTEX_TEXTURE_IMAGE_UNITS", Bound.Max]],
		[0x8b4d, ["MAX_COMBINED_TEXTURE_IMAGE_UNITS", Bound.Max]],
		[0x8dfb, ["MAX_VERTEX_UNIFORM_VECTORS", Bound.Max]],
		[0x8dfc, ["MAX_VARYING_VECTORS", Bound.Max]],
		[0x8dfd, ["MAX_FRAGMENT_UNIFORM_VECTORS", Bound.Max]],
		[0x846d, ["ALIASED_POINT_SIZE_RANGE", Bound.Range]],
		[0x846e, ["ALIASED_LINE_WIDTH_RANGE", Bound.Range]],
		[0x8073, ["MAX_3D_TEXTURE_SIZE", Bound.Max]],
		[0x88ff, ["MAX_ARRAY_TEXTURE_LAYERS", Bound.Max]],
		[0x84fd, ["MAX_TEXTURE_LOD_BIAS", Bound.Max]],
		[0x8d57, ["MAX_SAMPLES", Bound.Max]],
		[0x8cdf, ["MAX_COLOR_ATTACHMENTS", Bound.Max]],
		[0x8824, ["MAX_DRAW_BUFFERS", Bound.Max]],
		[0x8a2b, ["MAX_VERTEX_UNIFORM_BLOCKS", Bound.Max]],
		[0x8a2d, ["MAX_FRAGMENT_UNIFORM_BLOCKS", Bound.Max]],
		[0x8a2e, ["MAX_COMBINED_UNIFORM_BLOCKS", Bound.Max]],
		[0x8a2f, ["MAX_UNIFORM_BUFFER_BINDINGS", Bound.Max]],
		[0x8a30, ["MAX_UNIFORM_BLOCK_SIZE", Bound.Max]],
		[0x8a31, ["MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS", Bound.Max]],
		[0x8a33, ["MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS", Bound.Max]],
		[0x8b49, ["MAX_FRAGMENT_UNIFORM_COMPONENTS", Bound.Max]],
		[0x8b4a, ["MAX_VERTEX_UNIFORM_COMPONENTS", Bound.Max]],
		[0x8b4b, ["MAX_VARYING_COMPONENTS", Bound.Max]],
		[0x9122, ["MAX_VERTEX_OUTPUT_COMPONENTS", Bound.Max]],
		[0x9125, ["MAX_FRAGMENT_INPUT_COMPONENTS", Bound.Max]],
		[0x8c80, ["MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS", Bound.Max]],
		[0x8c8a, ["MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS", Bound.Max]],
		[0x8c8b, ["MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS", Bound.Max]],
		[0x8905, ["MAX_PROGRAM_TEXEL_OFFSET", Bound.Max]],
		[0x8904, ["MIN_PROGRAM_TEXEL_OFFSET", Bound.Min]],
		// A buffer bound at a multiple of the claimed alignment must be a multiple
		// of the host's: both are powers of two, so the claim may not be smaller.
		[0x8a34, ["UNIFORM_BUFFER_OFFSET_ALIGNMENT", Bound.Min]],
	]);

/** The config prefix of each WebGL context, as the host probe reports them. */
export const WEBGL_CONTEXTS = ["webGl", "webGl2"] as const;

/** What the host probe reads from one WebGL context. */
export interface HostContext {
	parameters: Record<string, any>;
	supportedExtensions: string[];
	/** Limits the build answers above the host as claimed (host_rendering.emulatedAboveHost). */
	emulatedAboveHost?: string[];
	/**
	 * Read on the build's bundled llvmpipe: the host's own driver's reading
	 * of this context, null without one (utils.hostWebglAsStock).
	 */
	stock?: HostContext | null;
}

/** What the host's WebGL honours, per context; null for a context it cannot make. */
export type HostWebGl = Partial<Record<string, HostContext | null>>;

function limitRefused(bound: Bound, claimed: any, host: any): boolean {
	if (bound === Bound.Range)
		return claimed[0] < host[0] || claimed[1] > host[1];
	const claims = Array.isArray(claimed) ? claimed : [claimed];
	const hosts = Array.isArray(host) ? host : [host];
	const pairs = claims
		.slice(0, Math.min(claims.length, hosts.length))
		.map((c, i) => [c, hosts[i]]);
	return bound === Bound.Min
		? pairs.some(([c, h]) => c < h)
		: pairs.some(([c, h]) => c > h);
}

function pyValue(value: any): string {
	return Array.isArray(value)
		? `[${value.map(pyValue).join(", ")}]`
		: pyStr(value);
}

/**
 * What `config` claims that the host's WebGL refuses, as "webGl2 MAX_SAMPLES
 * 16 > 8" or "webGl EXT_foo", in a fixed order; empty when the host honours
 * every claim. A context the host cannot create refuses the whole context.
 */
export function refusedLimits(
	config: Record<string, any>,
	host: HostWebGl,
): string[] {
	const refused: string[] = [];
	for (const ctx of WEBGL_CONTEXTS) {
		const parameters = config[`${ctx}:parameters`];
		if (!parameters || !Object.keys(parameters).length) continue;
		const onHost = host[ctx];
		if (!onHost) {
			refused.push(`${ctx} context`);
			continue;
		}
		const emulated = new Set(onHost.emulatedAboveHost ?? []);
		for (const [pname, [name, bound]] of HOST_LIMITS) {
			const claimed = parameters[String(pname)];
			if (claimed == null || emulated.has(name)) continue;
			const have = onHost.parameters[String(pname)];
			if (have == null) {
				refused.push(`${ctx} ${name} ${pyValue(claimed)} (none on the host)`);
			} else if (limitRefused(bound, claimed, have)) {
				const relation =
					bound === Bound.Range ? "outside" : bound === Bound.Min ? "<" : ">";
				refused.push(
					`${ctx} ${name} ${pyValue(claimed)} ${relation} ${pyValue(have)}`,
				);
			}
		}
		const hostExtensions = new Set(onHost.supportedExtensions);
		for (const extension of config[`${ctx}:supportedExtensions`] ?? []) {
			if (!hostExtensions.has(extension)) refused.push(`${ctx} ${extension}`);
		}
	}
	return refused;
}

/**
 * `config` claiming the host's own reading of every limit HOST_LIMITS lists
 * and the host's extensions, in each context both have.
 *
 * For an identity that claims the GPU the canvas renders on: that GPU's
 * recorded devices come from other machines and other driver versions (fpgen's
 * llvmpipe claims MAX_SAMPLES 8; Mesa 25's llvmpipe allows 4), and a page
 * testing a limit meets this machine's either way. Stock Firefox on this
 * machine reports these values, so the claim is the host's whichever way the
 * recording differs, above or below.
 *
 * A context read on the build's bundled llvmpipe carries the host's own
 * driver's reading as `stock` (utils.hostWebglAsStock): stock Firefox reads
 * that one here, and no stock llvmpipe reports the bundle's larger limits. The
 * claim is then stock's, or without a host driver (stock null) the recorded
 * device's, either within what the bundle honours; the browser holds the page
 * to the claim.
 */
export function withHostLimits<T extends Record<string, any>>(
	config: T,
	host: HostWebGl,
): T {
	for (const ctx of WEBGL_CONTEXTS) {
		const onHost = host[ctx];
		const parameters = config[`${ctx}:parameters`];
		if (!onHost || !parameters || !Object.keys(parameters).length) continue;
		if (!("stock" in onHost)) {
			for (const [pname, value] of Object.entries(onHost.parameters)) {
				if (HOST_LIMITS.has(Number(pname))) parameters[pname] = value;
			}
			(config as Record<string, any>)[`${ctx}:supportedExtensions`] = [
				...onHost.supportedExtensions,
			];
			continue;
		}
		// Read on the bundled llvmpipe: stock's claim, or without a host driver
		// the recorded device's, within what the bundle honours.
		const stock = onHost.stock;
		if (stock) {
			for (const [pname, value] of Object.entries(stock.parameters)) {
				if (HOST_LIMITS.has(Number(pname))) parameters[pname] = value;
			}
		}
		const extensions: string[] = stock
			? stock.supportedExtensions
			: (config[`${ctx}:supportedExtensions`] ?? []);
		for (const [pname, honoured] of Object.entries(onHost.parameters)) {
			const limit = HOST_LIMITS.get(Number(pname));
			if (limit && pname in parameters)
				parameters[pname] = within(limit[1], parameters[pname], honoured);
		}
		(config as Record<string, any>)[`${ctx}:supportedExtensions`] =
			extensions.filter((e) => onHost.supportedExtensions.includes(e));
	}
	return config;
}

/** `claimed`, moved only as far as needed to sit where `bound` lets the host honour it. */
function within(bound: Bound, claimed: any, host: any): any {
	if (bound === Bound.Range)
		return [Math.max(claimed[0], host[0]), Math.min(claimed[1], host[1])];
	const pick = bound === Bound.Min ? Math.max : Math.min;
	if (Array.isArray(claimed)) {
		const hosts = Array.isArray(host) ? host : claimed.map(() => host);
		return claimed
			.slice(0, Math.min(claimed.length, hosts.length))
			.map((c, i) => pick(c, hosts[i]));
	}
	return pick(claimed, host);
}

/**
 * No recorded device the draw could take is one the host's WebGL honours.
 * `refused` is what the closest one claims beyond the host (refusedLimits).
 */
export class HostRefusesDevice extends ValueError {
	readonly refused: string[];

	constructor(what: string, refused: readonly string[]) {
		super(
			`This machine's WebGL cannot honour ${what}: a page allocating, linking ` +
				"or drawing at a claimed limit would fail where that device succeeds. " +
				`Refused: ${refused.join(", ")}`,
		);
		this.name = "HostRefusesDevice";
		this.refused = [...refused];
	}
}

// Extensions a release Firefox never exposes (draft extensions behind
// webgl.enable-draft-extensions, or mobile-only): fpgen's corpus carries some
// of them, and a spoofed list that names one is a tell on its own.
// EXT_texture_norm16 left draft in Firefox 159; where it is exposed,
// TEXTURE_NORM16 adds it back.
const NEVER_EXPOSED_EXTENSIONS: ReadonlySet<string> = new Set([
	"WEBGL_multi_draw",
	"WEBGL_clip_cull_distance",
	"EXT_texture_norm16",
	"WEBGL_compressed_texture_etc1",
]);

// OVR_multiview2 depends on the graphics backend: ANGLE's D3D11 backend has it
// on every Windows GPU, a Linux or macOS host driver may not, and the browser
// answers from the spoofed list without asking the host.
const HOST_DEPENDENT_EXTENSIONS: ReadonlySet<string> = new Set([
	"OVR_multiview2",
]);

// Extensions the claimed OS's backend exposes on every GPU in Firefox 156,
// which fpgen's Firefox 146 records lack. ANGLE sets depthClampEXT
// unconditionally on D3D11 (renderer11_utils.cpp); 146's ANGLE did not.
const BACKEND_EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
	win: ["EXT_depth_clamp"],
};

// Firefox 158 (bug 1854003) exposes EXT_polygon_offset_clamp wherever the GL
// backend clamps polygon offsets: ANGLE's D3D11 backend from feature level 10_0,
// which WebGL2 needs, and Linux desktop GL drivers (ARB_polygon_offset_clamp,
// core in GL 4.6), whose recordings have EXT_depth_clamp. macOS release builds
// run WebGL on CGL's GL 4.1, which lacks it.
const POLYGON_OFFSET_CLAMP = "EXT_polygon_offset_clamp";

// Firefox 159 (bug 1735401) exposes EXT_texture_norm16 on WebGL2 wherever the
// GL has 16-bit normalized textures, core in desktop GL 3.1: every WebGL2
// context on macOS (CGL's GL 4.1) and x86_64 Linux (desktop GL). On Windows,
// ANGLE derives it from 16-bit normalized format support (Caps.cpp
// DetermineTextureNorm16Support), which D3D11 feature level 10_0, the minimum
// for WebGL2, requires: stock 159.0 on a GeForce GTX 980 (ANGLE D3D11) lists it
// on WebGL2 and not WebGL1.
const TEXTURE_NORM16 = "EXT_texture_norm16";
const TEXTURE_NORM16_OSES: ReadonlySet<string> = new Set(["mac", "lin", "win"]);

// Firefox 159 adds EXT_clip_control (core in GL 4.5) and
// EXT_texture_mirror_clamp_to_edge (core in GL 4.4) to WebGL1 and WebGL2. ANGLE's
// D3D11 backend sets clipControlEXT from feature level 10_0, which WebGL2 needs,
// and textureMirrorClampToEdgeEXT on every device (renderer11_utils.cpp). Linux
// desktop GL drivers, whose recordings have EXT_depth_clamp, expose both. CGL's
// GL 4.1 on macOS has neither.
const CLIP_CONTROL = "EXT_clip_control";
const TEXTURE_MIRROR_CLAMP_TO_EDGE = "EXT_texture_mirror_clamp_to_edge";

// Firefox 159 caps this at 64 KiB (WebGL2ContextState.cpp, kMaxUniformBlockSize);
// fpgen recorded the drivers' own limit, up to 4 GiB.
const MAX_UNIFORM_BLOCK_SIZE = "35376";
const MAX_UNIFORM_BLOCK_SIZE_CAP = 64 * 1024;

// What Firefox reports under privacy.resistFingerprinting, which a Camoufox
// identity otherwise does not present.
const RFP_RENDERER = "Mozilla";

function filteredExtensions(targetOs: string): ReadonlySet<string> {
	if (targetOs === "win") return NEVER_EXPOSED_EXTENSIONS;
	return new Set([...NEVER_EXPOSED_EXTENSIONS, ...HOST_DEPENDENT_EXTENSIONS]);
}

function fpgenOs(targetOs: string): string {
	const name = FPGEN_OS[targetOs];
	if (name === undefined) throw new KeyError(pyStrRepr(targetOs));
	return name;
}

type Pin = readonly [node: string, index: string];

/**
 * Evidence fixing `node` to exactly the value stored as `text`.
 *
 * A dict passed to fpgen as a condition is flattened into one condition per
 * leaf, and each leaf replaces the node's evidence, so only the last one
 * applies. Pinning the value's own lookup index is exact.
 */
function pin(node: string, text: string): Pin {
	const index = lookupPossibilities(node, false)?.get(text);
	if (index === undefined) throw new KeyError(pyStrRepr(text));
	return [node, index];
}

const traceCache = new Map<string, readonly TraceResult[]>();

/** fpgen's distribution of `target` for Firefox on `targetOs`, in its order. */
function trace(
	target: string,
	targetOs: string,
	pinned: readonly Pin[] = [],
): readonly TraceResult[] {
	const key = JSON.stringify([target, targetOs, pinned]);
	let results = traceCache.get(key);
	if (!results) {
		results = traceWithEvidence(
			target,
			{ browser: "Firefox", os: fpgenOs(targetOs) },
			{},
			new Map(pinned.map(([node, index]) => [node, new Set([index])])),
		) as TraceResult[];
		traceCache.set(key, results);
	}
	return results;
}

function choose(rng: Random, results: readonly TraceResult[]): TraceResult {
	return rng.choices(results, {
		weights: results.map((result) => result.probability),
	})[0];
}

/**
 * Every (vendor, renderer) that fpgen has seen Firefox report on this OS.
 *
 * A GPU outside this set has no recorded WebGL parameters behind it, so an
 * identity naming it could only borrow another device's.
 */
export function firefoxGpus(targetOs: string): Array<[string, string]> {
	return trace("gpu", targetOs.toLowerCase()).map((result) => [
		result.value.vendor,
		result.value.renderer,
	]);
}

/** The extensions the shipped Firefox adds on this device's backend. */
function backendExtensions(
	targetOs: string,
	webgl: Record<string, any>,
	hasWebgl2: boolean,
): readonly string[] {
	const extensions = [...(BACKEND_EXTENSIONS[targetOs] ?? [])];
	const desktopGl =
		targetOs === "lin" &&
		(webgl.supportedExtensions as string[]).includes("EXT_depth_clamp");
	if ((targetOs === "win" && hasWebgl2) || desktopGl) {
		extensions.push(POLYGON_OFFSET_CLAMP, CLIP_CONTROL);
	}
	if (targetOs === "win" || desktopGl) {
		extensions.push(TEXTURE_MIRROR_CLAMP_TO_EDGE);
	}
	return extensions;
}

function contextConfig(
	prefix: string,
	webgl: Record<string, any>,
	targetOs: string,
	backend: readonly string[],
): Record<string, any> {
	const blocked = filteredExtensions(targetOs);
	const extensions = (webgl.supportedExtensions as string[]).filter(
		(extension) => !blocked.has(extension),
	);
	for (const extension of backend) {
		if (extensions.includes(extension)) continue;
		// Firefox lists them in WebGLExtensionID order: alphabetical, ignoring case.
		const at = extensions.findIndex(
			(other) => other.toLowerCase() > extension.toLowerCase(),
		);
		extensions.splice(at === -1 ? extensions.length : at, 0, extension);
	}
	return {
		[`${prefix}:supportedExtensions`]: extensions,
		[`${prefix}:parameters`]: Object.fromEntries(
			Object.entries(webgl.params as Record<string, any>).map(
				([pname, param]) => [pname, param.value],
			),
		),
		[`${prefix}:shaderPrecisionFormats`]: Object.fromEntries(
			(webgl.shaderPrecisionFormats as Array<Record<string, any>>).map(
				(entry) => [
					`${entry.shaderType},${entry.precisionType}`,
					entry.shaderPrecisionFormat,
				],
			),
		),
	};
}

/**
 * fpgen's `webgl` and `webgl2` values as Camoufox config keys. `webgl2` is
 * `[]` for a device without WebGL2.
 *
 * Read the values with parsePyJson, as Python reads them, so an integral
 * float and an integer past 2**53 reach CAMOU_CONFIG as the same digits.
 */
export function toConfig(
	webgl: Record<string, any>,
	webgl2: any,
	targetOs: string,
): WebGLData {
	const hasWebgl2 = Array.isArray(webgl2)
		? webgl2.length > 0
		: Object.keys(webgl2 ?? {}).length > 0;
	const backend = backendExtensions(targetOs, webgl, hasWebgl2);
	const config: Record<string, any> = {
		"webGl:vendor": webgl.vendor,
		"webGl:renderer": webgl.renderer,
		...contextConfig("webGl", webgl, targetOs, backend),
		webGl2Enabled: hasWebgl2,
	};
	if (hasWebgl2) {
		const webgl2Backend = TEXTURE_NORM16_OSES.has(targetOs)
			? [...backend, TEXTURE_NORM16]
			: backend;
		Object.assign(
			config,
			contextConfig("webGl2", webgl2, targetOs, webgl2Backend),
		);
		// Firefox 156 creates WebGL1 on the same GL profile as WebGL2, so every
		// parameter both report is one driver value (the line width range, the
		// point size range...). 146 forced WebGL1 onto a compatibility profile,
		// and fpgen recorded that profile's values. Only the version strings
		// differ between the two.
		const webgl1Parameters = config["webGl:parameters"];
		for (const [key, value] of Object.entries(config["webGl2:parameters"])) {
			if (key in webgl1Parameters && typeof value !== "string")
				webgl1Parameters[key] = value;
		}
		const parameters = config["webGl2:parameters"];
		if (MAX_UNIFORM_BLOCK_SIZE in parameters)
			parameters[MAX_UNIFORM_BLOCK_SIZE] = Math.min(
				parameters[MAX_UNIFORM_BLOCK_SIZE],
				MAX_UNIFORM_BLOCK_SIZE_CAP,
			);
	}
	// The values are the trace's cached objects; the caller gets its own copy.
	return parsePyJson(orjsonDumps(config, false));
}

/**
 * Every device fpgen recorded behind this GPU from Firefox on `targetOs`, as
 * the launchers configure it.
 */
export function recordedDevices(
	targetOs: string,
	vendor: string,
	renderer: string,
): WebGLData[] {
	const gpuPin = pin("gpu", orjsonDumps({ vendor, renderer }, false));
	return trace("webgl", targetOs, [gpuPin]).flatMap((webgl) =>
		trace("webgl2", targetOs, [gpuPin, pin("webgl", webgl.text)]).map(
			(webgl2) =>
				toConfig(parsePyJson(webgl.text), parsePyJson(webgl2.text), targetOs),
		),
	);
}

type Device = readonly [
	TraceResult,
	ReadonlyArray<readonly [TraceResult, WebGLData]>,
];

const deviceCache = new Map<string, readonly Device[]>();

/** Every [webgl result, [[webgl2 result, config], ...]] fpgen recorded behind this GPU. */
function devices(targetOs: string, gpuText: string): readonly Device[] {
	const key = JSON.stringify([targetOs, gpuText]);
	let found = deviceCache.get(key);
	if (!found) {
		const gpuPin = pin("gpu", gpuText);
		found = trace("webgl", targetOs, [gpuPin]).map(
			(webgl) =>
				[
					webgl,
					trace("webgl2", targetOs, [gpuPin, pin("webgl", webgl.text)]).map(
						(webgl2) =>
							[
								webgl2,
								toConfig(
									parsePyJson(webgl.text),
									parsePyJson(webgl2.text),
									targetOs,
								),
							] as const,
					),
				] as const,
		);
		deviceCache.set(key, found);
	}
	return found;
}

/** Per recorded webgl, per webgl2: 1 where the host honours the device, else 0. */
function fitShares(
	targetOs: string,
	gpuText: string,
	host: HostWebGl | null | undefined,
): number[][] {
	return devices(targetOs, gpuText).map(([, pairs]) =>
		pairs.map(([, config]) =>
			host == null || !refusedLimits(config, host).length ? 1 : 0,
		),
	);
}

/**
 * The weight of the webgl2s that fit; exactly 1 when all do, so the draw's
 * weights stay fpgen's own.
 */
function share(
	webgl2s: ReadonlyArray<readonly [TraceResult, WebGLData]>,
	fits: readonly number[],
): number {
	if (fits.every((fit) => fit === 1)) return 1;
	return webgl2s.reduce(
		(sum, [webgl2], i) => sum + webgl2.probability * fits[i],
		0,
	);
}

/** The share of this GPU's recorded devices, by fpgen's weights, the host honours. */
function fittingMass(
	targetOs: string,
	gpuText: string,
	host: HostWebGl,
): number {
	const shares = fitShares(targetOs, gpuText, host);
	if (shares.every((fits) => fits.every((fit) => fit === 1))) return 1;
	return devices(targetOs, gpuText).reduce(
		(sum, [webgl, pairs], i) =>
			sum + webgl.probability * share(pairs, shares[i]),
		0,
	);
}

/** `results` whose share is above zero, weighted by probability times that share. */
function fitting(
	results: readonly TraceResult[],
	fit: readonly number[],
): [TraceResult[], number[]] {
	const kept = results
		.map((result, i) => [result, result.probability * fit[i]] as const)
		.filter((_, i) => fit[i] > 0);
	return [kept.map(([result]) => result), kept.map(([, weight]) => weight)];
}

/** What the device that comes closest to fitting claims beyond the host. */
function closestRefusal(
	targetOs: string,
	gpuTexts: readonly string[],
	host: HostWebGl,
): string[] {
	let closest: string[] | undefined;
	for (const gpuText of gpuTexts) {
		for (const [, pairs] of devices(targetOs, gpuText)) {
			for (const [, config] of pairs) {
				const refused = refusedLimits(config, host);
				if (!closest || refused.length < closest.length) closest = refused;
			}
		}
	}
	return closest ?? [];
}

/**
 * One recorded device behind the GPU, drawn as fpgen weighs them, among those
 * the host honours (all of them without `host`).
 *
 * The draw takes the webgl, then the webgl2 recorded beside it. Each webgl is
 * weighed by the share of its webgl2s that fit, so when every device fits the
 * weights, and so a seeded draw, are the same as with no host.
 */
function webglConfig(
	targetOs: string,
	gpuText: string,
	rng: Random,
	host?: HostWebGl | null,
): WebGLData {
	const found = devices(targetOs, gpuText);
	const shares = fitShares(targetOs, gpuText, host);
	const [webgls, weights] = fitting(
		found.map(([webgl]) => webgl),
		found.map(([, pairs], i) => share(pairs, shares[i])),
	);
	if (!webgls.length) {
		throw new HostRefusesDevice(
			`any recorded ${pyStrRepr(parsePyJson(gpuText).renderer)} device`,
			closestRefusal(targetOs, [gpuText], host ?? {}),
		);
	}
	const webgl = rng.choices(webgls, { weights })[0];
	const index = found.findIndex(([other]) => other === webgl);
	const pairs = found[index][1];
	const [webgl2s, weights2] = fitting(
		pairs.map(([webgl2]) => webgl2),
		shares[index],
	);
	const webgl2 = rng.choices(webgl2s, { weights: weights2 })[0];
	const config = pairs[pairs.findIndex(([other]) => other === webgl2)][1];
	// The values are cached; the caller gets its own copy.
	return parsePyJson(orjsonDumps(config, false));
}

/**
 * The WebGL config of a device with this GPU, as Firefox on `targetOs`
 * reports it.
 *
 * With `host` (host_rendering.hostWebgl), only a recorded device whose every
 * limit and extension the host's WebGL honours is drawn (refusedLimits).
 *
 * @throws ValueError for a GPU fpgen has never seen Firefox report on that OS:
 * it has no recorded parameters, and another device's would contradict it.
 * @throws HostRefusesDevice when `host` honours none of its devices.
 */
export function webglForGpu(
	targetOs: string,
	vendor: string,
	renderer: string,
	seed?: Seed,
	host?: HostWebGl | null,
): WebGLData {
	const gpus = firefoxGpus(targetOs);
	if (!gpus.some(([v, r]) => v === vendor && r === renderer)) {
		const pairs = [...gpus]
			.sort((a, b) => comparePyStr(a[0], b[0]) || comparePyStr(a[1], b[1]))
			.map(([v, r]) => `(${pyStrRepr(v)}, ${pyStrRepr(r)})`);
		throw new ValueError(
			`No recorded WebGL data for vendor ${pyStrRepr(vendor)} and renderer ${pyStrRepr(renderer)} ` +
				`from Firefox on ${fpgenOs(targetOs)}. Possible pairs: [${pairs.join(", ")}]`,
		);
	}
	return webglConfig(
		targetOs,
		orjsonDumps({ vendor, renderer }, false),
		new Random(seed),
		host,
	);
}

/**
 * `draw(host)` among the recorded devices the host's WebGL honours.
 *
 * The getters report the identity's limits, but a page's allocations, links
 * and draws are validated against the host's GL, so a claim above it fails
 * where the claimed device succeeds (camoucore#12). When the host honours no
 * device the draw could take: with `refuse` (a GPU named on the host's own
 * OS) the launch raises, as for a GPU fpgen never recorded, unless
 * i_know_what_im_doing; otherwise the draw is the one without the host, with a
 * LeakWarning naming what a page can test. A host without WebGL filters
 * nothing. webgl.py's draw_within_host.
 */
export async function drawWithinHost<T>(
	draw: (host: HostWebGl | null) => T | Promise<T>,
	hostLimits: () => Promise<HostWebGl | null> | HostWebGl | null,
	refuse: boolean,
	iKnowWhatImDoing: boolean | null | undefined,
): Promise<T> {
	const limits = await hostLimits();
	if (limits == null) return draw(null);
	try {
		return await draw(limits);
	} catch (error) {
		if (!(error instanceof HostRefusesDevice)) throw error;
		if (refuse && !iKnowWhatImDoing) throw error;
		LeakWarning.warn(
			warningText("webgl_host_limits", { refused: error.refused.join(", ") }),
			iKnowWhatImDoing ?? undefined,
		);
		return draw(null);
	}
}

/**
 * drawWithinHost for a draw that needs no await, with the host's reading
 * already in hand (null: a host without WebGL, or none read).
 */
export function drawWithinHostSync<T>(
	draw: (host: HostWebGl | null) => T,
	limits: HostWebGl | null | undefined,
	refuse: boolean,
	iKnowWhatImDoing: boolean | null | undefined,
): T {
	if (limits == null) return draw(null);
	try {
		return draw(limits);
	} catch (error) {
		if (!(error instanceof HostRefusesDevice)) throw error;
		if (refuse && !iKnowWhatImDoing) throw error;
		LeakWarning.warn(
			warningText("webgl_host_limits", { refused: error.refused.join(", ") }),
			iKnowWhatImDoing ?? undefined,
		);
		return draw(null);
	}
}

/** The claimed CPU's [cpu:arch, cpu:manufacturer] (webgl._cpu_pair). */
/**
 * An OS for an identity with this CPU architecture, drawn as fpgen weighs
 * Firefox's OSes, among those with a recorded GPU that can stand beside it.
 */
/** One of `names`, drawn as fpgen weighs Firefox's OSes. */
export function drawOsAmong(names: readonly string[]): string {
	return String(
		generate(
			{ browser: "Firefox", os: (v: unknown) => names.includes(String(v)) },
			{ target: "os" },
		),
	).toLowerCase();
}

export function drawOsForCpu(cpuArch: string): string {
	const fits = new Set<string>(
		(
			[
				["macos", "mac"],
				["windows", "win"],
				["linux", "lin"],
			] as const
		)
			.filter(([, key]) =>
				firefoxGpus(key).some(
					([, r]) =>
						!isSoftwareRenderer(r) && gpuFitsCpu(r, key, cpuArch, null),
				),
			)
			.map(([name]) => name),
	);
	return String(
		generate(
			{ browser: "Firefox", os: (v: unknown) => fits.has(String(v)) },
			{ target: "os" },
		),
	).toLowerCase();
}

function cpuPair(
	cpu: Record<string, any> | null | undefined,
): [unknown, unknown] {
	const c = cpu ?? {};
	return [c["cpu:arch"] ?? null, c["cpu:manufacturer"] ?? null];
}

/**
 * Draw a GPU for a synthetic identity, weighted as fpgen records Firefox on
 * `targetOs`, and its WebGL config. With `family`, only that vendor's GPUs are
 * drawn (host_rendering.gpuFamily).
 *
 * Only GPUs the rest of the identity can stand beside are drawn: never a
 * software rasteriser, a GPU the OS cannot report, the resistFingerprinting
 * mask, a discrete GPU behind a netbook panel, or an Intel Mac GPU beside
 * cores or a panel no Intel Mac has, or a GPU the claimed CPU cannot sit
 * beside (cpu: cpu:arch and cpu:manufacturer, coherence.gpuFitsCpu). The
 * screen is left alone:
 * it has already been reconciled with the real display and the window (#499).
 * With `host` (host_rendering.hostWebgl), only devices whose every limit and
 * extension the host's WebGL honours: each GPU is weighed by the share of its
 * devices that fit, so when all fit the draw is the same as without `host`.
 *
 * @throws ValueError when no recorded GPU fits.
 * @throws HostRefusesDevice when no device the rest of the identity allows fits.
 */
export function sampleWebglForScreen(
	targetOs: string,
	width?: number | null,
	height?: number | null,
	seed?: Seed,
	cores?: number | null,
	cpu?: Record<string, any> | null,
	family?: string | null,
	host?: HostWebGl | null,
): WebGLData {
	const [arch, maker] = cpuPair(cpu);
	const fits = (
		result: ReturnType<typeof trace>[number],
		software: boolean,
	): boolean =>
		isSoftwareRenderer(result.value.renderer) === software &&
		result.value.renderer !== RFP_RENDERER &&
		gpuFitsOs(result.value.renderer, targetOs) &&
		gpuFitsMachine(result.value.renderer, targetOs, cores, width, height) &&
		gpuScreenIsPlausible(result.value.renderer, width, height) &&
		gpuFitsCpu(result.value.renderer, targetOs, arch, maker) &&
		(family == null ||
			gpuFamily([result.value.vendor, result.value.renderer]) === family);
	let candidates = trace("gpu", targetOs).filter((r) => fits(r, false));
	// Beside some CPUs fpgen records no hardware GPU at all: an ARM CPU in
	// Firefox on Linux reports only llvmpipe. Such an identity draws what that
	// population reports rather than nothing; any other draw still skips it.
	if (
		!candidates.length &&
		cpu &&
		Object.keys(cpu).length &&
		!trace("gpu", targetOs).some(
			(r) =>
				!isSoftwareRenderer(r.value.renderer) &&
				gpuFitsCpu(r.value.renderer, targetOs, arch, maker),
		)
	) {
		candidates = trace("gpu", targetOs).filter((r) => fits(r, true));
	}
	if (!candidates.length) {
		if (
			cpu &&
			Object.keys(cpu).length &&
			!trace("gpu", targetOs).some((r) =>
				gpuFitsCpu(r.value.renderer, targetOs, arch, maker),
			)
		) {
			throw new ValueError(
				`No GPU fpgen has recorded from Firefox on ${targetOs} sits beside a ` +
					`${[maker, arch]
						.filter((v) => pyTruthy(v))
						.map(pyStr)
						.join(" ")} CPU`,
			);
		}
		const vendor = family ? `${family} ` : "";
		throw new ValueError(
			`No recorded ${targetOs} ${vendor}GPU fits a ${pyStr(width)}x${pyStr(height)} screen`,
		);
	}
	const rng = new Random(seed);
	if (host == null) {
		return webglConfig(targetOs, choose(rng, candidates).text, rng);
	}
	const [honoured, weights] = fitting(
		candidates,
		candidates.map((result) => fittingMass(targetOs, result.text, host)),
	);
	if (!honoured.length) {
		throw new HostRefusesDevice(
			`any recorded ${targetOs} GPU this identity could claim`,
			closestRefusal(
				targetOs,
				candidates.map((result) => result.text),
				host,
			),
		);
	}
	return webglConfig(
		targetOs,
		rng.choices(honoured, { weights })[0].text,
		rng,
		host,
	);
}
