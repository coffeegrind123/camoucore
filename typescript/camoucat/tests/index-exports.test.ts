/**
 * The launcher's entry point exports its Product and NewBrowser, the API a
 * wrapper package re-exports (RELEASING.md, "The wrapper packages").
 */
import { describe, expect, it } from "vitest";

import * as camoucat from "../src/index.js";

describe("the package entry point", () => {
	it("exports the launcher's Product and NewBrowser", () => {
		expect(camoucat.PRODUCT.name).toBe("camoucat");
		expect(typeof camoucat.NewBrowser).toBe("function");
	});
});
