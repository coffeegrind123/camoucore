/**
 * The JSON files launchers share in an install directory (config.json,
 * repo_cache.json): read whole, replaced in one step, and changed under a lock.
 *
 * TypeScript twin of python/core/src/launcher/cache_files.py, with the same lock
 * protocol, so a Python and a Node launch keep each other out: a file made with
 * O_EXCL, because Node has no flock. Everything here is synchronous, as the path
 * helpers that read the config are.
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { OS_NAME } from "../host.js";

export const LOCK_NAME = ".config.lock";
const POLL_MS = 10;
/**
 * A holder reads and writes one small file, which takes milliseconds. A lock
 * that has not changed hands for this long belongs to a process that was killed.
 */
const STALE_MS = 10_000;
const LOCK_WAIT_MS = 30_000;
/**
 * Windows refuses to replace, or for a moment to open, a file that another
 * process has open.
 */
const REFUSED_WAIT_MS = 2_000;
/** The locks this process holds: nobody else replaces the files under them. */
const held = new Set<string>();

function sleepSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const isRefused = (error: unknown) =>
	OS_NAME === "win" && ["EACCES", "EBUSY", "EPERM"].includes(codeOf(error));

/** `op`, repeated while Windows refuses it because another process has the file open. */
function whileRefused<T>(op: () => T): T {
	const deadline = performance.now() + REFUSED_WAIT_MS;
	for (;;) {
		try {
			return op();
		} catch (error) {
			if (!isRefused(error) || performance.now() >= deadline) throw error;
		}
		sleepSync(POLL_MS);
	}
}

function take(lock: string, token: string): boolean {
	try {
		fs.writeFileSync(lock, token, { flag: "wx" });
		return true;
	} catch (error) {
		// Refused: Windows, while the last holder's file is being deleted.
		if (codeOf(error) === "EEXIST" || isRefused(error)) return false;
		throw error;
	}
}

function holderOf(lock: string): string | null {
	try {
		return fs.readFileSync(lock, "utf-8");
	} catch {
		return null;
	}
}

/** Run `op` holding the lock on `directory`'s JSON files. Not reentrant. */
export function withCacheLock<T>(directory: string, op: () => T): T {
	const lock = path.join(directory, LOCK_NAME);
	const token = randomUUID();
	const remove = () => whileRefused(() => fs.rmSync(lock, { force: true }));
	const started = performance.now();
	let since = started;
	let seen: string | null = null;
	while (!take(lock, token)) {
		const now = performance.now();
		const holder = holderOf(lock);
		if (holder !== seen) {
			seen = holder;
			since = now;
		} else if (holder !== null && now - since >= STALE_MS) {
			remove();
			seen = null;
			continue;
		}
		if (now - started >= LOCK_WAIT_MS) {
			throw new Error(`${lock}: another process holds this lock`);
		}
		sleepSync(POLL_MS);
	}
	held.add(lock);
	try {
		return op();
	} finally {
		held.delete(lock);
		// A holder stopped for longer than STALE_MS has lost the lock to another.
		if (holderOf(lock) === token) remove();
	}
}

/** The JSON object in `file`; empty when the file is missing or holds something else. */
export function readJson(file: string): Record<string, unknown> {
	const deadline = performance.now() + REFUSED_WAIT_MS;
	for (;;) {
		try {
			const data = JSON.parse(
				whileRefused(() => fs.readFileSync(file, "utf-8")),
			);
			const isObject =
				data !== null && typeof data === "object" && !Array.isArray(data);
			return isObject ? data : {};
		} catch (error) {
			if (error instanceof SyntaxError) return {};
			if (codeOf(error) !== "ENOENT") throw error;
			// Windows shows no file for a moment while another launch replaces it.
			const lock = path.join(path.dirname(file), LOCK_NAME);
			const replacing =
				OS_NAME === "win" && !held.has(lock) && fs.existsSync(lock);
			if (!replacing || performance.now() >= deadline) return {};
		}
		sleepSync(POLL_MS);
	}
}

/** Replace `file` in one step. The caller holds the directory's lock. */
export function writeJson(file: string, data: object): void {
	const tmp = path.join(
		path.dirname(file),
		`.${path.basename(file)}.${randomUUID()}.tmp`,
	);
	try {
		fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
		whileRefused(() => fs.renameSync(tmp, file));
	} finally {
		fs.rmSync(tmp, { force: true });
	}
}
