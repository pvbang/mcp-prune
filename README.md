# @pvbang/mcp-prune

> Prune unused / verbose fields from **MCP tool JSON-Schemas** to cut LLM token cost — without breaking schema validity.

MCP servers expose a `tools/list` payload where each tool carries an `inputSchema` (a JSON Schema). These schemas are re-sent to the model on **every** turn, so the verbose `description`, `examples`, `title`, `$comment` annotations and dead `$defs` they carry are paid for in tokens over and over.

`mcp-prune` strips the **purely cosmetic** keywords — the ones that never change whether a JSON value validates — and removes unreferenced `$defs`/`definitions`. The result is a schema that is dramatically smaller but **validates the exact same set of inputs**.

On the bundled real-world fixture (filesystem `edit_file` + fetch `fetch` tools):

```
4102 -> 1076 bytes  (-73.77%)
~1026 -> ~269 tokens (-73.78%)
```

## Install

```bash
# Global CLI (installs directly from GitHub — no registry needed)
npm install -g github:pvbang/mcp-prune

# One-shot, no install
npx github:pvbang/mcp-prune tools.json --stats > tools.pruned.json

# As a project dependency
npm install github:pvbang/mcp-prune
```

Or download the release tarball from
**[Releases → v0.1.0](https://github.com/pvbang/mcp-prune/releases/tag/v0.1.0)**
and `npm install ./pvbang-mcp-prune-0.1.0.tgz`.

## Demo

```console
$ cat tools.json | mcp-prune --stats > tools.pruned.json
mcp-prune: 4102 -> 1076 bytes (-73.77%)  |  ~1026 -> ~269 tokens (-73.78%)
mcp-prune: 2 tools, schemas still validate identically (ajv-verified)

$ jq '.tools[0].inputSchema | keys' tools.pruned.json
[ "properties", "required", "type" ]      # description/examples/title stripped
```

## Library usage

```js
import { pruneToolList, pruneTool, pruneSchema, reduction } from "@pvbang/mcp-prune";

// Full MCP tools/list result
const pruned = pruneToolList(toolsListResult);

// A single tool definition
const prunedTool = pruneTool(tool);

// A bare JSON Schema
const prunedSchema = pruneSchema(schema);

// Measure savings
console.log(reduction(toolsListResult, pruned));
// { bytesBefore, bytesAfter, bytesSaved, bytesReductionPct,
//   tokensBefore, tokensAfter, tokensSaved, tokensReductionPct }
```

### Options

| Option | Default | Description |
| --- | --- | --- |
| `dropKeywords` | `COSMETIC_KEYWORDS` | Keywords to remove (`description`, `title`, `$comment`, `examples`, `example`, `readOnly`, `writeOnly`, `deprecated`, `$id`, `$schema`). |
| `keepKeywords` | `[]` | Force-keep specific keywords even if cosmetic. |
| `pruneDefs` | `true` | Remove unreferenced `$defs` / `definitions`. |
| `keepToolDescription` | `true` | Keep the **tool's** own `description` (the model needs it to choose the tool). |

## CLI

```bash
# Prune a tools/list dump and print stats to stderr
mcp-prune tools.json --stats > tools.pruned.json

# From a pipe
cat tools.json | mcp-prune --stats

# Keep $defs, drop the tool description
mcp-prune tools.json --no-defs --drop-tool-desc
```

## What is preserved

Only keywords that **do not affect validation** are removed. Everything that
constrains accepted values is kept: `type`, `properties`, `required`, `items`,
`enum`, `const`, `format`, `minimum`/`maximum`, `additionalProperties`,
`anyOf`/`oneOf`/`allOf`, `$ref`, and live `$defs`.

This is verified in the test suite: every sample input validates **identically**
against the original and the pruned schema (compiled with [ajv](https://ajv.js.org/)).

## Test

```bash
npm test
```

```
# tests 10
# pass 10
# fail 0
```

## License

MIT © Phan Van Bang
