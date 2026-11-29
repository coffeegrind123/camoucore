#!/usr/bin/env node
/**
 * The `camouwolf` command, the bin of the browser repository's `camouwolf` package
 * (RELEASING.md, "The wrapper packages"); the CLI itself is in __main__.ts.
 */
// First: fail with the Node.js floor before any module needs it.
import "./node-floor.js";

await import("./__main__.js");
