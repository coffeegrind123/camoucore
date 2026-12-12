import { defineConfig } from "vitest/config";

/**
 * One project per suite, run together by `pnpm test` or alone with
 * `pnpm test:<suite>`.
 */
export default defineConfig({
	test: {
		projects: [
			{
				test: {
					name: "core",
					include: ["core/tests/*.test.ts"],
					testTimeout: 30_000,
					hookTimeout: 30_000,
				},
			},
			{
				test: {
					name: "camoucat",
					include: ["camoucat/tests/**/*.test.ts"],
					// Records the goldens from the Python twin before any test reads them.
					globalSetup: ["camoucat/tests/golden-setup.ts"],
					setupFiles: ["camoucat/tests/probe-cache-setup.ts"],
					testTimeout: 30_000,
					hookTimeout: 30_000,
				},
			},
		],
	},
});
