#!/usr/bin/env node
/**
 * The `camoufox` command, the bin of the browser repository's `camoufox`
 * package: Camoucat's command under its name before the rename. This fork
 * keeps the old name silent: no warning names the new package.
 */
// First: fail with the Node.js floor before any module needs it.
import "../../camoucat/src/node-floor.js";
import { runBin } from "../../core/src/launcher/bin.js";

await runBin("camoufox", () => import("../../camoucat/src/__main__.js"));
