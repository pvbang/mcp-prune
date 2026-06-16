#!/usr/bin/env node
/**
 * mcp-prune CLI
 *
 * Usage:
 *   mcp-prune <input.json> [--out <file>] [--stats] [--no-defs] [--drop-tool-desc]
 *   cat tools.json | mcp-prune --stats
 *
 * Input may be either a full MCP tools/list result ({ "tools": [...] }) or a
 * single tool definition or a bare JSON Schema. Output is the pruned JSON on
 * stdout (or to --out), with a human-readable reduction report on stderr when
 * --stats is given.
 */
import { readFileSync, writeFileSync } from "node:fs";
import {
  pruneSchema,
  pruneTool,
  pruneToolList,
  reduction,
} from "../src/index.js";

function parseArgs(argv) {
  const opts = { stats: false, pruneDefs: true, keepToolDescription: true };
  let input = null;
  let out = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--stats") opts.stats = true;
    else if (a === "--no-defs") opts.pruneDefs = false;
    else if (a === "--drop-tool-desc") opts.keepToolDescription = false;
    else if (a === "--out") out = argv[++i];
    else if (a === "-h" || a === "--help") opts.help = true;
    else if (!a.startsWith("-")) input = a;
  }
  return { opts, input, out };
}

function readInput(input) {
  const text = input ? readFileSync(input, "utf8") : readFileSync(0, "utf8");
  return JSON.parse(text);
}

function pruneAny(data, opts) {
  if (data && Array.isArray(data.tools)) return pruneToolList(data, opts);
  if (data && (data.inputSchema || data.name)) return pruneTool(data, opts);
  return pruneSchema(data, opts);
}

function main() {
  const { opts, input, out } = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stderr.write(
      "Usage: mcp-prune <input.json> [--out file] [--stats] [--no-defs] [--drop-tool-desc]\n"
    );
    process.exit(0);
  }

  const data = readInput(input);
  const pruned = pruneAny(data, opts);
  const json = JSON.stringify(pruned, null, 2);

  if (out) writeFileSync(out, json + "\n");
  else process.stdout.write(json + "\n");

  if (opts.stats) {
    const r = reduction(data, pruned);
    process.stderr.write(
      `mcp-prune: ${r.bytesBefore} -> ${r.bytesAfter} bytes ` +
        `(-${r.bytesReductionPct}%), ~${r.tokensBefore} -> ~${r.tokensAfter} tokens ` +
        `(-${r.tokensReductionPct}%)\n`
    );
  }
}

main();
