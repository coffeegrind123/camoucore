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
					name: "camoufox",
					include: ["camoufox/tests/**/*.test.ts"],
					// Records the goldens from the Python twin before any test reads them.
					globalSetup: ["camoufox/tests/golden-setup.ts"],
					testTimeout: 30_000,
					hookTimeout: 30_000,
				},
			},
			{
				test: {
					name: "camouwolf",
					include: ["camouwolf/tests/*.test.ts"],
					setupFiles: ["camouwolf/tests/setup.ts"],
					testTimeout: 30_000,
					hookTimeout: 30_000,
				},
			},
		],
	},
});
