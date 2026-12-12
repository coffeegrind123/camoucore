/**
 * Humanized input, the browser's own engine or per-channel engines run by the
 * driver: this launcher's binding of core/src/launcher/humanize.ts, whose comment says what
 * each setting does. The TypeScript twin of python/camoufox/src/humanize.py.
 *
 *     import { Camoufox, myuri, raw } from "camoufox";
 *
 *     await Camoufox({ humanize: true });          // the browser's engine
 *     await Camoufox({ humanize: 2 });             // the same, moves up to 2 s
 *     await Camoufox({
 *       humanize: {
 *         mouse: myuri({ move: myMove }),
 *         scroll: raw(),
 *         settings: { typing: { wpm: 70 } },
 *         seed: 1234,
 *       },
 *     });
 */

import { Humanizer } from "../../core/src/launcher/humanize.js";
import { PRODUCT } from "./product.js";
import { loadWarnings } from "./warnings.js";

export {
	CHANNEL_PARTS,
	CHANNELS,
	type Channel,
	cursory,
	type Engine,
	type Humanize,
	Humanizer,
	type HumanizeSetting,
	inBrowser,
	type MyuriOptions,
	myuri,
	raw,
} from "../../core/src/launcher/humanize.js";

export const HUMANIZE = new Humanizer(PRODUCT, () => loadWarnings());

export const { normalize, drivenChannels } = HUMANIZE;
