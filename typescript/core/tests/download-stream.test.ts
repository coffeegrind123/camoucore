/**
 * webdl() streams into the caller's file. A slow disk must hold the download
 * back rather than queue it in memory, and a network failure must say what
 * failed to download and why.
 */
import * as net from "node:net";
import { Writable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { webdl } from "../src/download.js";

afterEach(() => {
	vi.unstubAllGlobals();
});

it("waits for a slow stream to drain instead of queueing the download", async () => {
	const chunks = 64;
	const size = 1024;
	vi.stubGlobal(
		"fetch",
		async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						for (let i = 0; i < chunks; i++)
							controller.enqueue(new Uint8Array(size));
						controller.close();
					},
				}),
				{ headers: { "content-length": String(chunks * size) } },
			),
	);
	let peak = 0;
	let received = 0;
	const slow: Writable = new Writable({
		highWaterMark: size,
		write(chunk, _enc, done) {
			received += chunk.length;
			setTimeout(() => {
				// What is still queued behind this chunk once the disk catches up.
				peak = Math.max(peak, slow.writableLength);
				done();
			}, 2);
		},
	});
	await webdl("https://example.invalid/x.zip", "x", false, slow, {
		progressCallback: () => {},
	});
	await new Promise<void>((r) => slow.end(r));
	expect(received).toBe(chunks * size);
	// Without waiting for 'drain' all 64 KiB sit in the stream's buffer.
	expect(peak).toBeLessThanOrEqual(2 * size);
});

it("a network failure names the URL and its cause", async () => {
	// Node's own error is only "fetch failed".
	// A port that was just free, so nothing is listening on it.
	const server = net.createServer();
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address() as net.AddressInfo;
	await new Promise((resolve) => server.close(resolve));
	const url = `http://127.0.0.1:${port}/geoip.zip`;
	// Each refused attempt is real I/O; only the retry sleeps (75 s in all)
	// are faked, and advanced while the attempts fail.
	vi.useFakeTimers({ toFake: ["setTimeout"] });
	try {
		let message: string | undefined;
		webdl(url, "x", false).then(
			() => {
				message = "resolved";
			},
			(error: Error) => {
				message = error.message;
			},
		);
		for (let i = 0; i < 200 && message === undefined; i++) {
			await new Promise((resolve) => setImmediate(resolve));
			await vi.advanceTimersByTimeAsync(40_000);
		}
		expect(message).toContain(
			`Could not download ${url}: fetch failed (ECONNREFUSED`,
		);
	} finally {
		vi.useRealTimers();
	}
});

describe("webdl network failures", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	/** webdl() with its retry delays (75 s in all) run on fake timers. */
	async function fetchWithRetries(): Promise<string> {
		vi.useFakeTimers();
		try {
			const outcome = webdl(
				"https://example.test/a.zip",
				undefined,
				false,
				null,
				{
					progressCallback: () => {},
				},
			).then(
				(body) => body.toString(),
				(error: Error) => error.message,
			);
			await vi.advanceTimersByTimeAsync(75_000);
			return await outcome;
		} finally {
			vi.useRealTimers();
		}
	}

	it("retries a request that failed before any response", async () => {
		const closed = Object.assign(new TypeError("fetch failed"), {
			cause: { code: "UND_ERR_SOCKET", message: "other side closed" },
		});
		const fetchMock = vi
			.fn()
			.mockRejectedValueOnce(closed)
			.mockResolvedValueOnce(new Response("mmdb"));
		vi.stubGlobal("fetch", fetchMock);
		expect(await fetchWithRetries()).toBe("mmdb");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it.each([429, 500, 503, 504])("retries a %i answer", async (status) => {
		// A single GitHub 500 once failed the fpgen model install in CI.
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response("", { status }))
			.mockResolvedValueOnce(new Response("model"));
		vi.stubGlobal("fetch", fetchMock);
		expect(await fetchWithRetries()).toBe("model");
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("rides out four 504s in a row", async () => {
		// GitHub's release-asset host answered 504 for longer than 3 s.
		const fetchMock = vi.fn();
		for (let i = 0; i < 4; i++)
			fetchMock.mockResolvedValueOnce(new Response("", { status: 504 }));
		fetchMock.mockResolvedValueOnce(new Response("model"));
		vi.stubGlobal("fetch", fetchMock);
		expect(await fetchWithRetries()).toBe("model");
		expect(fetchMock).toHaveBeenCalledTimes(5);
	});

	it("raises the last 5xx once the retries are spent", async () => {
		vi.useFakeTimers();
		try {
			const fetchMock = vi
				.fn()
				.mockImplementation(async () => new Response("", { status: 502 }));
			vi.stubGlobal("fetch", fetchMock);
			const outcome = webdl(
				"https://example.test/a.zip",
				undefined,
				false,
				null,
				{
					progressCallback: () => {},
				},
			).then(
				() => "resolved",
				(error: Error) => error.message,
			);
			await vi.advanceTimersByTimeAsync(75_000);
			expect(await outcome).toContain("502 Server Error");
			expect(fetchMock).toHaveBeenCalledTimes(5);
		} finally {
			vi.useRealTimers();
		}
	});

	it("does not retry a client error", async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				new Response("", { status: 404, statusText: "Not Found" }),
			);
		vi.stubGlobal("fetch", fetchMock);
		await expect(
			webdl("https://example.test/missing.zip", undefined, false, null, {
				progressCallback: () => {},
			}),
		).rejects.toThrow("404 Client Error");
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});
