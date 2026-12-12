/**
 * Driver calls that reach the page as a person's actions would: camoucore's
 * (core/src/launcher/driver_defaults.ts). Twin of python/camoufox/src/driver_defaults.py.
 * Camoufox adds the warning when setViewportSize() asks for a page the
 * context's claimed screen or window cannot hold (checkPageViewportSize in
 * utils.ts).
 */

import { setViewportSizeCheck } from "../../core/src/launcher/driver_defaults.js";
import { checkPageViewportSize } from "./utils.js";

export {
	attachDriverDefaults,
	FILL_NEEDS_CLICK,
	pageFunction,
	patchFrameFill,
} from "../../core/src/launcher/driver_defaults.js";

setViewportSizeCheck(checkPageViewportSize);
