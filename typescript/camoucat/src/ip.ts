/**
 * Proxy credentials for Juggler: the SOCKS5 username and password Playwright
 * refuses to pass, and the public IPv6 behind a proxy. The other proxy and
 * public-IP lookups are camoucore's (camoucore/ip.js).
 *
 * TypeScript twin of python/camoucat/src/ip.py.
 */

import { Impit } from "impit";
import {
	publicIPv6 as corePublicIPv6,
	DIRECT_IP_TIMEOUT_MS,
	PROXIED_IP_TIMEOUT_MS,
	type ProxyConfig,
	validIPv6,
} from "../../core/src/ip.js";
import { InvalidProxy } from "./exceptions.js";

/**
 * A caller-declared map of SOCKS5 credentials by "host:port", which the
 * camoucat-pro-free browser's Juggler still reads (NetworkObserver.js) and clears
 * once read. The launchers themselves send a proxy's credentials through
 * PROXY_AUTH_ENV and proxyAuthInitScript; a caller's map passes through the
 * launch environment unchanged.
 */
export const PROXY_CREDENTIALS_ENV = "CAMOU_PROXY_CREDENTIALS";

export interface ProxyCredentials {
	username: string;
	password: string;
}

export type ProxyCredentialsMap = Record<string, ProxyCredentials>;

export interface ProxyAuth {
	host: string;
	port: number | null;
	username: string;
	password: string;
}

/**
 * Split SOCKS5 credentials out of Playwright's public proxy options
 * (split_socks_credentials).
 *
 * Playwright's driver rejects SOCKS5 proxies carrying credentials. The
 * returned proxy is safe to pass through Playwright (socks5h read as socks5,
 * host lower-cased, an IPv6 host bracketed), and the credentials are keyed by
 * lower-case `host:port` for Juggler. Credentials in the server URL are
 * percent-decoded; explicit fields override them. A malformed SOCKS5 server
 * throws InvalidProxy rather than reaching the browser, so a setup error fails
 * closed.
 */
export function splitSocksCredentials(
	proxy: ProxyConfig | null | undefined,
): [ProxyConfig | undefined, ProxyCredentialsMap | undefined] {
	if (proxy == null) {
		return [undefined, undefined];
	}

	const server = proxy.server;
	if (typeof server !== "string" || !server) {
		throw new InvalidProxy(`Invalid proxy server: ${String(server)}`);
	}

	if (!server.includes("://")) {
		const scheme = server.split(":", 1)[0].toLowerCase();
		if (
			scheme === "socks5" ||
			scheme === "socks5h" ||
			/^[/.?#]/.test(server) ||
			server.includes("/")
		) {
			throw new InvalidProxy(`Invalid proxy server: ${server}`);
		}
		// Playwright accepts a scheme-less HTTP endpoint in host:port form.
		return [proxy, undefined];
	}

	let parsed: URL;
	try {
		parsed = new URL(server);
	} catch (error) {
		throw new InvalidProxy(`Invalid proxy server or port: ${server}`, {
			cause: error,
		});
	}

	const scheme = parsed.protocol.slice(0, -1).toLowerCase();
	if (scheme !== "socks5" && scheme !== "socks5h") {
		return [proxy, undefined];
	}
	if (!parsed.hostname) {
		throw new InvalidProxy(`Invalid proxy server, missing host: ${server}`);
	}
	if (parsed.pathname || parsed.search || parsed.hash) {
		throw new InvalidProxy(`Invalid proxy server: ${server}`);
	}

	const authority = server
		.slice(server.indexOf("://") + 3)
		.split(/[/?#]/, 1)[0];
	const hostPort = authority.slice(authority.lastIndexOf("@") + 1);
	if (hostPort.endsWith(":")) {
		throw new InvalidProxy(`Invalid proxy server port: ${server}`);
	}
	if (!parsed.port) {
		// Playwright serializes a missing SOCKS port as NaN for Juggler.
		throw new InvalidProxy(`A SOCKS5 proxy needs an explicit port: ${server}`);
	}
	const port = Number(parsed.port);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new InvalidProxy(`Invalid proxy server port: ${server}`);
	}

	for (const field of ["username", "password"] as const) {
		const value = proxy[field];
		if (value != null && typeof value !== "string") {
			throw new InvalidProxy(`Invalid proxy ${field}: expected a string`);
		}
	}

	let embeddedUsername: string;
	let embeddedPassword: string;
	try {
		embeddedUsername = decodeURIComponent(parsed.username);
		embeddedPassword = decodeURIComponent(parsed.password);
	} catch (error) {
		throw new InvalidProxy(`Invalid proxy credentials in: ${server}`, {
			cause: error,
		});
	}

	const username = Object.hasOwn(proxy, "username")
		? (proxy.username ?? "")
		: embeddedUsername;
	const password = Object.hasOwn(proxy, "password")
		? (proxy.password ?? "")
		: embeddedPassword;
	if (password && !username) {
		throw new InvalidProxy("A SOCKS5 proxy password requires a username");
	}

	const bracketedHost = parsed.hostname.startsWith("[")
		? parsed.hostname
		: parsed.hostname.includes(":")
			? `[${parsed.hostname}]`
			: parsed.hostname;
	const normalizedHost = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
	const playwrightProxy: ProxyConfig = {
		...proxy,
		server: `socks5://${bracketedHost.toLowerCase()}:${port}`,
	};
	delete playwrightProxy.username;
	delete playwrightProxy.password;

	if (!username) {
		return [playwrightProxy, undefined];
	}
	return [
		playwrightProxy,
		{
			[`${normalizedHost}:${port}`]: { username, password },
		},
	];
}

/**
 * The credentials Juggler takes, from the endpoint-keyed map
 * splitSocksCredentials returns (one endpoint).
 */
function proxyAuthOf(credentials: ProxyCredentialsMap): ProxyAuth {
	const [[endpoint, selected]] = Object.entries(credentials);
	const at = endpoint.lastIndexOf(":");
	return {
		host: endpoint.slice(0, at),
		port: Number(endpoint.slice(at + 1)),
		username: selected.username,
		password: selected.password,
	};
}

/**
 * Splits a SOCKS5 proxy's username and password from what Playwright is given.
 *
 * Playwright refuses a `socks5://` proxy that has a username ("Browser does
 * not support socks5 proxy authentication"), but Juggler can send them
 * (RFC 1929). Returns the proxy without its credentials (socks5h normalized
 * to socks5), and the credentials with the proxy's host and port, for
 * Juggler; or the proxy unchanged and null when it is not SOCKS5 or has no
 * credentials. splitSocksCredentials does the parsing and validation.
 */
export function socks5Auth<T extends ProxyConfig | undefined | null>(
	proxy: T,
): [T, ProxyAuth | null] {
	if (proxy == null) return [proxy, null];
	const [bare, credentials] = splitSocksCredentials(proxy);
	if (!credentials) return [bare as T, null];
	return [bare as T, proxyAuthOf(credentials)];
}

/**
 * The proxy as splitSocksCredentials validates and normalizes it, with a
 * SOCKS5 proxy's selected credentials kept on it as username and password:
 * the form a lookup through the proxy and a context's newContext() take
 * (socks5Auth moves them to Juggler at the launch, attachSocks5Auth for a
 * context).
 */
export function validatedProxy(
	proxy: ProxyConfig | null | undefined,
): ProxyConfig | undefined {
	const [bare, credentials] = splitSocksCredentials(proxy);
	if (!bare || !credentials) return bare;
	const [selected] = Object.values(credentials);
	return { ...bare, username: selected.username, password: selected.password };
}

/**
 * The environment variable that carries a launch-level SOCKS5 proxy's
 * credentials to Juggler (TargetRegistry.js), which clears it once read.
 */
export const PROXY_AUTH_ENV = "CAMOU_PROXY_AUTH";

/** The environment that hands a launch-level proxy's credentials to Juggler. */
export function proxyAuthEnv(auth: ProxyAuth): Record<string, string> {
	return { [PROXY_AUTH_ENV]: JSON.stringify(auth) };
}

/**
 * The credentials proxyAuthEnv put in a launch's environment, or null.
 *
 * Playwright gives a persistent context the launch proxy as the context's
 * own, and Juggler sends only a context's own credentials with it, so that
 * context needs them in an init script as well.
 */
export function launchProxyAuth(launchOptions: {
	env?: Record<string, string | undefined>;
}): ProxyAuth | null {
	const value = launchOptions.env?.[PROXY_AUTH_ENV];
	return value ? JSON.parse(value) : null;
}

/**
 * The init script that hands a context's SOCKS5 credentials to Juggler.
 *
 * Juggler takes it out of the context's init scripts (TargetRegistry.js), so
 * it never reaches a page or a content process. It is valid JavaScript that
 * does nothing, should a browser without that support run it.
 */
export function proxyAuthInitScript(auth: ProxyAuth): string {
	return `camoufoxProxyAuth: (${JSON.stringify(auth)});`;
}

// camoucore's publicIPv6() takes no proxy; this stays until it does. Impit has
// no close/dispose API and V8 rarely collects its tiny wrappers, so one
// instance per proxy is kept.
const impitCache = new Map<string, Impit>();
const publicIPv6Cache = new Map<string, Promise<string | null>>();

function getImpit(proxy?: string): Impit {
	const key = proxy ?? "";
	let impit = impitCache.get(key);
	if (!impit) {
		// Certificates are verified: what this answers decides the identity.
		impit = new Impit({
			proxyUrl: proxy,
			timeout: proxy ? PROXIED_IP_TIMEOUT_MS : DIRECT_IP_TIMEOUT_MS,
			ignoreTlsErrors: false,
		});
		impitCache.set(key, impit);
	}
	return impit;
}

/**
 * This host's public IPv6 address, or the exit's behind `proxy`; null when it
 * has none it can reach the internet from. The hosts have AAAA records only,
 * so an answer proves the route.
 */
export function publicIPv6(proxy?: string): Promise<string | null> {
	if (!proxy) return corePublicIPv6();
	let pending = publicIPv6Cache.get(proxy);
	if (!pending) {
		pending = resolvePublicIPv6(proxy);
		publicIPv6Cache.set(proxy, pending);
	}
	return pending;
}

async function resolvePublicIPv6(proxy: string): Promise<string | null> {
	for (const url of ["https://api6.ipify.org", "https://v6.ident.me"]) {
		let ip: string;
		try {
			const response = await getImpit(proxy).fetch(url);
			if (!response.ok) continue;
			ip = (await response.text()).trim();
		} catch {
			continue;
		}
		if (validIPv6(ip)) return ip;
	}
	return null;
}
