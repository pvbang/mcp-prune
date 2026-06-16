/**
 * @pvbang/mcp-prune
 *
 * Prune verbose / unused fields from MCP tool JSON-Schemas to reduce the number
 * of tokens an LLM must read, WITHOUT changing the schema's validation semantics.
 *
 * MCP servers expose a `tools/list` payload where each tool carries an
 * `inputSchema` (a JSON Schema). These schemas are sent to the model on every
 * turn, so trimming purely-cosmetic fields (descriptions, examples, titles,
 * $comment, redundant defaults) and dead `$defs` measurably cuts token cost.
 *
 * Semantics-preserving rule: we ONLY remove keywords that do not affect whether
 * a given JSON value validates against the schema. Structural / constraint
 * keywords (type, properties, required, items, enum, const, anyOf, ...) are kept.
 */

// JSON-Schema keywords that are purely descriptive/cosmetic and never affect
// validation. These are the default prune targets.
export const COSMETIC_KEYWORDS = Object.freeze([
  "description",
  "title",
  "$comment",
  "examples",
  "example",
  "readOnly",
  "writeOnly",
  "deprecated",
  "$id",
  "$schema",
]);

// Keywords whose value is a nested schema (single).
const SCHEMA_VALUE_KEYWORDS = Object.freeze([
  "items",
  "additionalItems",
  "contains",
  "additionalProperties",
  "propertyNames",
  "if",
  "then",
  "else",
  "not",
]);

// Keywords whose value is an array of schemas.
const SCHEMA_ARRAY_KEYWORDS = Object.freeze([
  "allOf",
  "anyOf",
  "oneOf",
  "prefixItems",
]);

// Keywords whose value is a map of name -> schema.
const SCHEMA_MAP_KEYWORDS = Object.freeze([
  "properties",
  "patternProperties",
  "$defs",
  "definitions",
  "dependentSchemas",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Collect every `$ref` target referenced anywhere in the schema so we know which
 * `$defs` / `definitions` entries are actually live.
 */
function collectRefs(node, refs) {
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, refs);
    return;
  }
  if (!isPlainObject(node)) return;
  for (const [key, value] of Object.entries(node)) {
    if (key === "$ref" && typeof value === "string") {
      refs.add(value);
    } else {
      collectRefs(value, refs);
    }
  }
}

/**
 * Remove unreferenced entries from a `$defs` / `definitions` block.
 * Runs to a fixed point because one def may reference another.
 */
function pruneDeadDefs(schema) {
  for (const defsKey of ["$defs", "definitions"]) {
    let block = schema[defsKey];
    if (!isPlainObject(block)) continue;

    let changed = true;
    while (changed) {
      changed = false;
      const refs = new Set();
      // Refs from the root schema (excluding the defs block itself).
      const { [defsKey]: _omit, ...rootWithoutDefs } = schema;
      collectRefs(rootWithoutDefs, refs);
      // Refs from defs that are still present (defs can reference each other).
      collectRefs(block, refs);

      for (const name of Object.keys(block)) {
        const pointer = `#/${defsKey}/${name}`;
        const legacyPointer = `#/definitions/${name}`;
        const isLive = [...refs].some(
          (r) => r === pointer || r === legacyPointer || r.endsWith(`/${name}`)
        );
        if (!isLive) {
          delete block[name];
          changed = true;
        }
      }
    }

    if (Object.keys(block).length === 0) {
      delete schema[defsKey];
    }
  }
}

/**
 * Recursively strip cosmetic keywords from a schema node.
 */
function stripNode(node, options) {
  if (Array.isArray(node)) {
    return node.map((item) => stripNode(item, options));
  }
  if (!isPlainObject(node)) return node;

  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (options.dropKeywords.has(key)) {
      // Skip top-level $schema/$id only if requested; we treat them as cosmetic
      // by default but allow opting out via keepKeywords.
      continue;
    }

    if (SCHEMA_VALUE_KEYWORDS.includes(key)) {
      out[key] = stripNode(value, options);
    } else if (SCHEMA_ARRAY_KEYWORDS.includes(key)) {
      out[key] = Array.isArray(value)
        ? value.map((s) => stripNode(s, options))
        : stripNode(value, options);
    } else if (SCHEMA_MAP_KEYWORDS.includes(key)) {
      if (isPlainObject(value)) {
        const mapped = {};
        for (const [name, sub] of Object.entries(value)) {
          mapped[name] = stripNode(sub, options);
        }
        out[key] = mapped;
      } else {
        out[key] = value;
      }
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Prune a single JSON Schema object.
 *
 * @param {object} schema - The JSON Schema to prune (not mutated).
 * @param {object} [opts]
 * @param {string[]} [opts.dropKeywords] - Cosmetic keywords to remove.
 *   Defaults to COSMETIC_KEYWORDS.
 * @param {string[]} [opts.keepKeywords] - Keywords to FORCE keep even if listed
 *   in dropKeywords (e.g. keep top-level "description").
 * @param {boolean} [opts.pruneDefs=true] - Remove unreferenced $defs/definitions.
 * @returns {object} A new, pruned schema.
 */
export function pruneSchema(schema, opts = {}) {
  if (!isPlainObject(schema)) {
    throw new TypeError("pruneSchema expects a plain object schema");
  }

  const keep = new Set(opts.keepKeywords || []);
  const drop = new Set(
    (opts.dropKeywords || COSMETIC_KEYWORDS).filter((k) => !keep.has(k))
  );

  const options = { dropKeywords: drop };
  // Deep clone via stripNode (it always returns fresh objects/arrays).
  const pruned = stripNode(schema, options);

  if (opts.pruneDefs !== false) {
    pruneDeadDefs(pruned);
  }

  return pruned;
}

/**
 * Prune the `inputSchema` (and `outputSchema` when present) of a single MCP
 * tool definition. The tool's own top-level `description` is kept by default,
 * because the model needs it to decide WHEN to call the tool — only the verbose
 * per-property annotations inside the schema are stripped.
 *
 * @param {object} tool - An MCP tool definition ({ name, description, inputSchema }).
 * @param {object} [opts] - Same options as pruneSchema, plus:
 * @param {boolean} [opts.keepToolDescription=true] - Keep tool.description.
 * @returns {object} A new, pruned tool definition.
 */
export function pruneTool(tool, opts = {}) {
  if (!isPlainObject(tool)) {
    throw new TypeError("pruneTool expects a plain object tool definition");
  }
  const out = { ...tool };

  if (isPlainObject(tool.inputSchema)) {
    out.inputSchema = pruneSchema(tool.inputSchema, opts);
  }
  if (isPlainObject(tool.outputSchema)) {
    out.outputSchema = pruneSchema(tool.outputSchema, opts);
  }

  if (opts.keepToolDescription === false) {
    delete out.description;
  }
  return out;
}

/**
 * Prune a full MCP `tools/list` result: { tools: [...] }.
 *
 * @param {object} listResult - { tools: ToolDefinition[] }.
 * @param {object} [opts] - Same options as pruneTool.
 * @returns {object} A new list result with every tool pruned.
 */
export function pruneToolList(listResult, opts = {}) {
  if (!isPlainObject(listResult) || !Array.isArray(listResult.tools)) {
    throw new TypeError(
      "pruneToolList expects an object with a `tools` array"
    );
  }
  return {
    ...listResult,
    tools: listResult.tools.map((t) => pruneTool(t, opts)),
  };
}

/**
 * Measure byte size of a JSON value when serialized compactly.
 * @param {*} value
 * @returns {number} UTF-8 byte length of JSON.stringify(value).
 */
export function byteSize(value) {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

/**
 * Rough token estimate (~4 chars/token heuristic used by OpenAI/Anthropic for
 * English+JSON). This is an ESTIMATE for reporting, not a billing-accurate count.
 * @param {*} value
 * @returns {number}
 */
export function estimateTokens(value) {
  const chars = JSON.stringify(value).length;
  return Math.ceil(chars / 4);
}

/**
 * Compute a before/after reduction report for any JSON value pair.
 * @param {*} before
 * @param {*} after
 * @returns {{bytesBefore:number,bytesAfter:number,bytesSaved:number,
 *   bytesReductionPct:number,tokensBefore:number,tokensAfter:number,
 *   tokensSaved:number,tokensReductionPct:number}}
 */
export function reduction(before, after) {
  const bytesBefore = byteSize(before);
  const bytesAfter = byteSize(after);
  const tokensBefore = estimateTokens(before);
  const tokensAfter = estimateTokens(after);
  const pct = (a, b) => (a === 0 ? 0 : Math.round(((a - b) / a) * 10000) / 100);
  return {
    bytesBefore,
    bytesAfter,
    bytesSaved: bytesBefore - bytesAfter,
    bytesReductionPct: pct(bytesBefore, bytesAfter),
    tokensBefore,
    tokensAfter,
    tokensSaved: tokensBefore - tokensAfter,
    tokensReductionPct: pct(tokensBefore, tokensAfter),
  };
}

export default {
  pruneSchema,
  pruneTool,
  pruneToolList,
  byteSize,
  estimateTokens,
  reduction,
  COSMETIC_KEYWORDS,
};
