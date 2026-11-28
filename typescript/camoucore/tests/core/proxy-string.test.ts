/**
 * The proxy URL a lookup through the proxy is sent to (ProxyHelper.asString).
 * Twin of python/camoucore/tests/core/test_proxy_string.py.
 */
import { describe, expect, it } from "vitest";
import { ProxyHelper } from "../../src/ip.js";

describe("ProxyHelper.asString", () => {
	it.each([
		[
			"http://url-user:url-pass@proxy.example.com:8080",
			"http://field-user:field-pass@proxy.example.com:8080",
		],
		[
			"socks5://url-user:url-pass@[2001:db8::1]:1080",
			"socks5://field-user:field-pass@[2001:db8::1]:1080",
		],
	])("explicit credentials replace the userinfo of %s", (server, expected) => {
		expect(
			ProxyHelper.asString({
				server,
				username: "field-user",
				password: "field-pass",
			}),
		).toBe(expected);
	});

	it("keeps URL userinfo without explicit credentials", () => {
		expect(
			ProxyHelper.asString({
				server: "socks5://u%40ser:p%23ss@proxy.example.com:1080",
			}),
		).toBe("socks5://u%40ser:p%23ss@proxy.example.com:1080");
	});

	it("percent-encodes the credentials", () => {
		expect(
			ProxyHelper.asString({
				server: "proxy.example.com:8080",
				username: "us@er",
				password: "p#ss/w?rd%41",
			}),
		).toBe("http://us%40er:p%23ss%2Fw%3Frd%2541@proxy.example.com:8080");
	});
});
