/**
 * A minimal virtual display implementation for Linux.
 *
 * TypeScript twin of python/core/src/virtdisplay.py.
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import {
	CannotExecuteXvfb,
	CannotFindXvfb,
	VirtualDisplayNotSupported,
} from "./exceptions.js";
import { OS_NAME } from "./host.js";
import type { Product } from "./product.js";

/**
 * Safe timeout for Xvfb writing the display num; prevents an infinite hang. A
 * cold first Xvfb on a fresh host took 0.6-8.4 s to report, so 10 s failed
 * launches that would have succeeded.
 */
const DISPLAYFD_READ_TIMEOUT_MS = 30_000;

/** How long a stopped server gets to exit. */
const STOP_TIMEOUT_MS = 5_000;

/**
 * Xvfb's screen for headless="virtual" comes from the engine (Product.engine)
 * until the launcher fits it to the identity. <LAUNCHER>_VIRTUAL_DISPLAY_SIZE=
 * "<width>x<height>[x<depth>]" fixes the size instead, and the identity's
 * screen is then kept within it.
 */
export const SCREEN_KEY = "VIRTUAL_DISPLAY_SIZE";

/**
 * The Composite extension stays disabled (Xvfb's `-extension COMPOSITE`);
 * setting <LAUNCHER>_VIRTUAL_DISPLAY_COMPOSITE to 1 enables it.
 */
export const COMPOSITE_KEY = "VIRTUAL_DISPLAY_COMPOSITE";

const SOCKET_DIR = "/tmp/.X11-unix";
/**
 * The first and last number tried where SOCKET_DIR cannot be written. They start
 * above the ones desktops use: a server on :0 would answer for WSLg's own display.
 */
const ABSTRACT_DISPLAYS = [99, 199] as const;

function displayTaken(number: number): boolean {
	return (
		fs.existsSync(`/tmp/.X${number}-lock`) ||
		fs.existsSync(`${SOCKET_DIR}/X${number}`) ||
		fs
			.readFileSync("/proc/net/unix", "utf-8")
			.includes(`@${SOCKET_DIR}/X${number}\n`)
	);
}

/** Screen geometry for Xvfb's -screen argument. */
function resolveScreen(product: Product): string {
	const value = (product.getenv(SCREEN_KEY) ?? "").trim();
	if (!value) return product.engine.virtualScreen;
	const parts = value.toLowerCase().split("x");
	const valid =
		(parts.length === 2 || parts.length === 3) &&
		parts.every((p) => /^\d+$/.test(p) && Number.parseInt(p, 10) > 0);
	if (!valid) {
		throw new VirtualDisplayNotSupported(
			`${product.envVar(SCREEN_KEY)} must look like '1920x1080' or '1920x1080x24', got '${value}'`,
		);
	}
	if (parts.length === 2) parts.push("24");
	return parts.join("x");
}

export class VirtualDisplay {
	readonly product: Product;
	debug: boolean;
	screen: string;
	/** A size the caller chose; fit() leaves it alone. */
	fixed: boolean;
	composite: boolean;
	proc: ChildProcess | null = null;
	protected _display: number | null = null;
	/** What get() calls the server in its errors. */
	protected serverName = "Xvfb";

	constructor(
		product: Product,
		debug: boolean = false,
		screen?: string,
		composite?: boolean,
	) {
		this.product = product;
		this.debug = debug;
		this.fixed = Boolean(screen || (product.getenv(SCREEN_KEY) ?? "").trim());
		this.screen = screen || resolveScreen(product);
		this.composite =
			composite ??
			["1", "true"].includes((product.getenv(COMPOSITE_KEY) ?? "0").trim());
	}

	/** The display's width and height in pixels. */
	get size(): [number, number] {
		const [width, height] = this.screen.toLowerCase().split("x");
		return [Number.parseInt(width, 10), Number.parseInt(height, 10)];
	}

	/**
	 * Size a display that is not yet started to `width` x `height` pixels,
	 * unless its size was fixed.
	 */
	fit(width: number, height: number): void {
		if (this.fixed || this.proc !== null) return;
		const depth = this.screen.toLowerCase().split("x")[2];
		this.screen = `${width}x${height}x${depth}`;
	}

	get xvfbArgs(): string[] {
		return [
			"-screen",
			"0",
			this.screen,
			"-ac",
			"-nolisten",
			"tcp",
			"-extension",
			"RENDER",
			"+extension",
			"GLX",
			this.composite ? "+extension" : "-extension",
			"COMPOSITE",
			"-extension",
			"XVideo",
			"-extension",
			"XVideo-MotionCompensation",
			"-extension",
			"XINERAMA",
			"-fp",
			"built-ins",
			"-nocursor",
			"-br",
		];
	}

	get xvfbPath(): string {
		let resolved: string;
		try {
			resolved = execFileSync("which", ["Xvfb"], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
			}).trim();
		} catch {
			throw new CannotFindXvfb("Please install Xvfb to use headless mode.");
		}
		if (!resolved) {
			throw new CannotFindXvfb("Please install Xvfb to use headless mode.");
		}
		try {
			fs.accessSync(resolved, fs.constants.X_OK);
		} catch {
			throw new CannotExecuteXvfb(
				`I do not have permission to execute Xvfb: ${resolved}`,
			);
		}
		return resolved;
	}

	get setprivPath(): string {
		try {
			return execFileSync("which", ["setpriv"], {
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "ignore"],
			}).trim();
		} catch {
			throw new CannotFindXvfb(
				"Please install util-linux (for setpriv) to use headless mode.",
			);
		}
	}

	/** The error get() raises when the server fails. */
	protected error(message: string): Error {
		return new CannotExecuteXvfb(message);
	}

	/**
	 * What execs the server. setpriv's parent-death signal stops Xvfb when this
	 * process dies without reaching kill(), even by SIGKILL; SIGTERM lets Xvfb
	 * remove its own lock and socket. See xvfb-dies-with-its-launcher in
	 * ci/tribal-rules.yml.
	 */
	protected wrapper(): string[] {
		return [this.setprivPath, "--pdeathsig", "TERM"];
	}

	/** The server's argv, less -displayfd, which get() adds. */
	protected command(): string[] {
		return [this.xvfbPath, ...this.xvfbArgs];
	}

	protected serverEnv(): NodeJS.ProcessEnv {
		return {
			...process.env,
			// Force Mesa software GLX; we don't use the GPU anyway.
			__GLX_VENDOR_LIBRARY_NAME: "mesa",
			LIBGL_ALWAYS_SOFTWARE: "1",
		};
	}

	/** Called once the server has reported its display. */
	protected async ready(): Promise<void> {}

	/**
	 * Spawn the server (if it isn't already running) and return its ":N" display.
	 *
	 * Uses `-displayfd` so the server itself picks a free display number
	 * atomically and reports it back, avoiding userspace races. Python's
	 * `pass_fds` keeps the fd at its parent number; Node's `stdio` array
	 * renumbers extra pipes from 3 upward, so we hand the server fd 3 and read
	 * the pipe at index 3.
	 */
	async get(): Promise<string> {
		VirtualDisplay.assertLinux();

		if (this.proc === null) {
			if (this.socketDirUnwritable()) {
				await this.startAbstract();
			} else {
				await this.start();
			}
			await this.ready();
		} else if (this.debug) {
			console.log(`Using virtual display: ${this._display}`);
		}

		return `:${this._display}`;
	}

	/** Whether Xvfb cannot make its socket: WSLg mounts the folder read-only. */
	protected socketDirUnwritable(): boolean {
		if (!fs.existsSync(SOCKET_DIR)) return false;
		try {
			fs.accessSync(SOCKET_DIR, fs.constants.W_OK);
			return false;
		} catch {
			return true;
		}
	}

	/**
	 * Start on the abstract socket alone, which needs no file, on the first free
	 * number: with -displayfd choosing, the server fails on every one. Ported
	 * from lang315/camoufox 31039f40 (#838).
	 */
	private async startAbstract(): Promise<void> {
		const [first, last] = ABSTRACT_DISPLAYS;
		for (let number = first; number <= last; number++) {
			if (displayTaken(number)) continue;
			try {
				await this.start(number);
				return;
			} catch (error) {
				// Another launch can have taken it since.
				if (!displayTaken(number)) throw error;
			}
		}
		throw this.error(
			`${this.serverName} found no free display from :${first} to :${last}, and cannot write ${SOCKET_DIR}`,
		);
	}

	/** Start the server on `number`'s abstract socket, or by default on the display it picks. */
	private async start(number?: number): Promise<void> {
		const [program, ...args] = this.command();
		const cmd = [...this.wrapper(), program, "-displayfd", "3", ...args];
		if (number !== undefined) cmd.push(`:${number}`, "-nolisten", "unix");
		if (this.debug) {
			console.log("Starting virtual display:", cmd.join(" "));
		}
		this.proc = spawn(cmd[0], cmd.slice(1), {
			stdio: [
				"ignore",
				this.debug ? "inherit" : "ignore",
				this.debug ? "inherit" : "ignore",
				"pipe",
			],
			detached: true,
			env: this.serverEnv(),
		});

		// A spawn that fails after spawn() returns (EACCES, ENOEXEC, a noexec
		// mount) is an 'error' event on the child; with no listener Node
		// treats it as uncaught and exits. readDisplayNumber() turns it into
		// this.error(); this keeps any later one from killing the process.
		this.proc.on("error", () => {});

		const displayFd = this.proc.stdio[3] as NodeJS.ReadableStream | null;
		if (!displayFd) {
			this.kill();
			throw this.error(`Could not open ${this.serverName}'s -displayfd pipe`);
		}

		const raw = await this.readDisplayNumber(displayFd);
		const parsed = Number.parseInt(raw.trim(), 10);
		if (Number.isNaN(parsed)) {
			this.kill();
			throw this.error(
				`${this.serverName} wrote non-integer display: '${raw}'`,
			);
		}
		this._display = parsed;
	}

	/** How the server ended, waiting a bounded time for it to. */
	private exitStatus(): Promise<string> {
		const proc = this.proc;
		const status = () =>
			proc?.signalCode ? `signal=${proc.signalCode}` : `exit=${proc?.exitCode}`;
		if (!proc || proc.exitCode !== null || proc.signalCode !== null)
			return Promise.resolve(status());
		return new Promise((resolve) => {
			const timer = setTimeout(() => resolve("still running"), STOP_TIMEOUT_MS);
			// A spawn that failed never exits; its 'error' ends the wait.
			for (const event of ["exit", "error"]) {
				proc.once(event, () => {
					clearTimeout(timer);
					resolve(status());
				});
			}
		});
	}

	private readDisplayNumber(stream: NodeJS.ReadableStream): Promise<string> {
		return new Promise<string>((resolve, reject) => {
			let buf = "";
			let settled = false;

			const finish = (fn: () => void) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				stream.removeAllListeners("data");
				stream.removeAllListeners("end");
				stream.removeAllListeners("error");
				stream.on("error", () => {}); // a late pipe error is not fatal
				proc?.removeListener("error", onSpawnError);
				fn();
			};

			const proc = this.proc;
			const onSpawnError = (error: Error) =>
				finish(() => {
					this.kill();
					reject(this.error(`Could not start ${this.serverName}: ${error}`));
				});
			proc?.once("error", onSpawnError);

			const timer = setTimeout(() => {
				finish(() => {
					this.kill();
					reject(
						this.error(
							`${this.serverName} did not report a display within ${DISPLAYFD_READ_TIMEOUT_MS}ms`,
						),
					);
				});
			}, DISPLAYFD_READ_TIMEOUT_MS);

			stream.on("data", (chunk) => {
				buf += chunk.toString();
				if (buf.includes("\n")) {
					finish(() => resolve(buf));
				}
			});
			stream.on("end", () => {
				finish(() => {
					if (buf.includes("\n")) {
						resolve(buf);
						return;
					}
					// The pipe can close a moment before the exit.
					void this.exitStatus().then((status) => {
						this.kill();
						reject(
							this.error(
								`${this.serverName} did not report a display (got '${buf}', ${status})`,
							),
						);
					});
				});
			});
			stream.on("error", (error) => {
				finish(() => {
					this.kill();
					reject(
						this.error(`Failed to read ${this.serverName}'s display: ${error}`),
					);
				});
			});
		});
	}

	/**
	 * Stop Xvfb if it is running, and remove its lock and socket either way: a
	 * killed Xvfb leaves its socket behind, and every stranded one pushes
	 * -displayfd's next display number higher.
	 */
	kill(): void {
		if (!this.proc) return;

		if (this.proc.exitCode === null && this.proc.signalCode === null) {
			if (this.debug) {
				console.log("Terminating virtual display:", this._display);
			}
			try {
				if (this._display === null) {
					// Nobody can name the files of a server that has not reported its
					// display, so it gets to remove them itself first.
					const { proc } = this;
					proc.kill("SIGTERM");
					setTimeout(() => proc.kill("SIGKILL"), STOP_TIMEOUT_MS).unref();
				} else {
					this.proc.kill("SIGKILL");
				}
			} catch {
				// Already gone.
			}
		} else if (this.debug) {
			console.log("Virtual display already exited:", this._display);
		}

		for (const stale of [
			`/tmp/.X${this._display}-lock`,
			`${SOCKET_DIR}/X${this._display}`,
		]) {
			try {
				fs.unlinkSync(stale);
			} catch {
				// Missing is the normal case; anything else (a permission error
				// from a number another user has since claimed) must not take
				// down a teardown path.
			}
		}

		this.proc = null;
	}

	static assertLinux(): void {
		if (OS_NAME !== "lin") {
			throw new VirtualDisplayNotSupported(
				"Virtual display is only supported on Linux.",
			);
		}
	}
}
