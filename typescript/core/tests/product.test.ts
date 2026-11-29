/** Twin of python/tests/test_product.py: two launchers in one process keep their own names. */
import { afterEach, expect, it } from "vitest";
import { VirtualDisplayNotSupported } from "../src/exceptions.js";
import { type Engine, FIREFOX, Product } from "../src/product.js";
import { SCREEN_KEY, VirtualDisplay } from "../src/virtdisplay.js";

const FOX = new Product("camoufox", "Camoufox", FIREFOX);
// A second launcher, on an engine whose virtual screen is not Firefox's, so the
// display is seen to come from the product's engine and not a constant.
const TALL: Engine = { name: "firefox", virtualScreen: "3840x2160x24" };
const OTHER = new Product("camoutest", "Camoutest", TALL);

afterEach(() => {
	for (const product of [FOX, OTHER])
		delete process.env[product.envVar(SCREEN_KEY)];
});

it("gives each engine its own virtual screen", () => {
	expect(new VirtualDisplay(FOX).screen).toBe("1x1x24");
	expect(new VirtualDisplay(OTHER).screen).toBe("3840x2160x24");
});

it("reads only the launcher's own environment", () => {
	process.env.CAMOUTEST_VIRTUAL_DISPLAY_SIZE = "1920x1080";
	expect(new VirtualDisplay(OTHER).screen).toBe("1920x1080x24");
	expect(new VirtualDisplay(FOX).screen).toBe("1x1x24");
});

it("names the launcher's variable in a bad override's error", () => {
	process.env.CAMOUFOX_VIRTUAL_DISPLAY_SIZE = "big";
	expect(() => new VirtualDisplay(FOX)).toThrow(
		new VirtualDisplayNotSupported(
			"CAMOUFOX_VIRTUAL_DISPLAY_SIZE must look like '1920x1080' or '1920x1080x24', got 'big'",
		),
	);
});

it("keeps a cache directory per launcher", () => {
	expect(FOX.cacheDir.endsWith("camoufox")).toBe(true);
	expect(OTHER.cacheDir.endsWith("camoutest")).toBe(true);
});

it("fits only a display nobody sized", () => {
	const drawn = new VirtualDisplay(OTHER);
	drawn.fit(2880, 1800);
	expect(drawn.screen).toBe("2880x1800x24");

	const chosen = new VirtualDisplay(OTHER, false, "1920x1080x24");
	chosen.fit(2880, 1800);
	expect(chosen.screen).toBe("1920x1080x24");

	process.env.CAMOUTEST_VIRTUAL_DISPLAY_SIZE = "1600x900";
	const fixed = new VirtualDisplay(OTHER);
	fixed.fit(2880, 1800);
	expect(fixed.screen).toBe("1600x900x24");
});
