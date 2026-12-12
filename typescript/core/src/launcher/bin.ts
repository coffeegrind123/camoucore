/**
 * A launcher's command, the bin of the browser repository's `<launcher>`
 * package (RELEASING.md, "The wrapper packages"): the launcher's CLI
 * (__main__.ts). This fork has no MCP server, so `<launcher> mcp` is an
 * unknown command like any other. The launcher's cli.ts checks the Node.js
 * floor first, then calls this.
 */
let invoked: string | undefined;

/** The name the running command was typed as (runBin), if it was run as one. */
export function invokedAs(): string | undefined {
	return invoked;
}

export async function runBin(
	/** The launcher's name, as its command is typed. */
	name: string,
	/** Imports the launcher's __main__.ts, which runs its CLI. */
	main: () => Promise<unknown>,
): Promise<void> {
	invoked = name;
	await main();
}
