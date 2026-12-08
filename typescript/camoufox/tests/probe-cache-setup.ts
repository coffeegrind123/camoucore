/**
 * The host probe saves its readings for later processes
 * (host_rendering.PROBE_CACHE_ENV); each test file's readings go to its own
 * directory, never the user's cache or another file's.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

process.env.CAMOUFOX_HOST_PROBE_CACHE = fs.mkdtempSync(
	path.join(os.tmpdir(), "camoucore-host-probe-"),
);
