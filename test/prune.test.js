import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import Ajv from "ajv";

import {
  pruneSchema,
  pruneTool,
  pruneToolList,
  byteSize,
  estimateTokens,
  reduction,
  COSMETIC_KEYWORDS,
} from "../src/index.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  readFileSync(join(__dirname, "fixtures", "mcp-tools.json"), "utf8")
);

// Sample input values used to prove that validation BEHAVIOUR is identical
// before and after pruning (semantics preservation).
const editFileSamples = [
  // valid
  { path: "/a/b.ts", edits: [{ oldText: "x", newText: "y" }] },
  { path: "f.md", edits: [{ oldText: "a", newText: "" }], dryRun: true },
  // invalid: missing required `edits`
  { path: "/a/b.ts" },
  // invalid: wrong type on dryRun
  { path: "/a/b.ts", edits: [], dryRun: "nope" },
  // invalid: extra property (additionalProperties:false)
  { path: "/a/b.ts", edits: [], wat: 1 },
  // invalid: edit item missing newText
  { path: "/a/b.ts", edits: [{ oldText: "x" }] },
];

const fetchSamples = [
  { url: "https://x.com" },
  { url: "https://x.com", max_length: 100, start_index: 5, raw: true },
  {}, // invalid: missing url
  { url: "https://x.com", max_length: -1 }, // invalid: below minimum
  { url: "https://x.com", max_length: 2000000 }, // invalid: above maximum
];

function makeValidators(schema) {
  // Two separate Ajv instances so cached $id/$ref state can't leak between
  // the original and pruned schema (pruning strips $id).
  const ajv = new Ajv({ allErrors: true, strict: false });
  return ajv.compile(schema);
}

test("pruned tool-list is strictly smaller than the original", () => {
  const pruned = pruneToolList(fixture);
  const r = reduction(fixture, pruned);

  assert.ok(r.bytesAfter < r.bytesBefore, "pruned must have fewer bytes");
  assert.ok(r.bytesReductionPct > 0, "reduction percentage must be positive");
  assert.ok(r.tokensAfter < r.tokensBefore, "pruned must have fewer tokens");

  // This fixture is verbose; expect a meaningful (>30%) reduction.
  assert.ok(
    r.bytesReductionPct >= 30,
    `expected >=30% byte reduction, got ${r.bytesReductionPct}%`
  );

  // Print the measured reduction so it appears in the test output.
  console.log(
    `    [reduction] bytes ${r.bytesBefore} -> ${r.bytesAfter} (-${r.bytesReductionPct}%), ` +
      `~tokens ${r.tokensBefore} -> ${r.tokensAfter} (-${r.tokensReductionPct}%)`
  );
});

test("cosmetic keywords are removed from nested schemas", () => {
  const pruned = pruneToolList(fixture);
  const json = JSON.stringify(pruned);

  // None of these cosmetic keywords should survive anywhere in the schemas.
  for (const kw of ["title", "$comment", "examples", "$schema", "$id"]) {
    assert.ok(
      !json.includes(`"${kw}":`),
      `cosmetic keyword "${kw}" should have been pruned`
    );
  }
  // Property-level descriptions are stripped too.
  assert.ok(
    !JSON.stringify(pruned.tools[0].inputSchema).includes('"description"'),
    "inputSchema descriptions should be pruned"
  );
});

test("tool-level description and validation keywords are preserved", () => {
  const pruned = pruneToolList(fixture);
  const tool = pruned.tools[0];

  // The model still needs the tool's own description to choose the tool.
  assert.equal(
    tool.description,
    fixture.tools[0].description,
    "tool.description must be kept"
  );

  const schema = tool.inputSchema;
  assert.equal(schema.type, "object");
  assert.deepEqual(schema.required, ["path", "edits"]);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.path.type, "string");
  assert.equal(schema.properties.edits.type, "array");
  assert.equal(schema.properties.edits.items.type, "object");
  assert.deepEqual(schema.properties.edits.items.required, [
    "oldText",
    "newText",
  ]);
  // Constraint keywords on the fetch tool survive.
  const fetchSchema = pruned.tools[1].inputSchema;
  assert.equal(fetchSchema.properties.max_length.minimum, 0);
  assert.equal(fetchSchema.properties.max_length.maximum, 1000000);
  assert.equal(fetchSchema.properties.url.format, "uri");
});

test("unreferenced $defs are removed", () => {
  const original = fixture.tools[0].inputSchema;
  assert.ok(original.$defs && original.$defs.UnusedLegacyError, "fixture sanity");

  const pruned = pruneSchema(original);
  assert.ok(
    !pruned.$defs,
    "dead $defs block should be removed entirely when nothing references it"
  );
});

test("pruned schema is still a valid JSON Schema (ajv compiles it)", () => {
  for (const tool of pruneToolList(fixture).tools) {
    assert.doesNotThrow(
      () => makeValidators(tool.inputSchema),
      `ajv must compile pruned schema for ${tool.name}`
    );
  }
});

test("validation behaviour is identical before and after pruning", () => {
  const prunedList = pruneToolList(fixture);

  const cases = [
    [fixture.tools[0].inputSchema, prunedList.tools[0].inputSchema, editFileSamples],
    [fixture.tools[1].inputSchema, prunedList.tools[1].inputSchema, fetchSamples],
  ];

  for (const [origSchema, prunedSchema, samples] of cases) {
    const validateOrig = makeValidators(origSchema);
    const validatePruned = makeValidators(prunedSchema);
    for (const sample of samples) {
      const a = validateOrig(sample);
      const b = validatePruned(sample);
      assert.equal(
        a,
        b,
        `validation result diverged for ${JSON.stringify(sample)}: ` +
          `original=${a} pruned=${b}`
      );
    }
  }
});

test("keepKeywords can force-keep a cosmetic field", () => {
  const pruned = pruneSchema(fixture.tools[0].inputSchema, {
    keepKeywords: ["description"],
  });
  assert.ok(
    JSON.stringify(pruned).includes('"description"'),
    "description should be kept when listed in keepKeywords"
  );
});

test("helpers: byteSize, estimateTokens, reduction are coherent", () => {
  const big = { a: "x".repeat(400) };
  const small = { a: "x" };
  assert.ok(byteSize(big) > byteSize(small));
  assert.ok(estimateTokens(big) > estimateTokens(small));
  const r = reduction(big, small);
  assert.ok(r.bytesSaved > 0 && r.bytesReductionPct > 0);
  assert.ok(COSMETIC_KEYWORDS.includes("description"));
});

test("pruneSchema does not mutate its input", () => {
  const before = JSON.stringify(fixture.tools[0].inputSchema);
  pruneSchema(fixture.tools[0].inputSchema);
  const after = JSON.stringify(fixture.tools[0].inputSchema);
  assert.equal(before, after, "input schema must not be mutated");
});

test("pruneTool can optionally drop the tool description", () => {
  const kept = pruneTool(fixture.tools[0]);
  assert.ok(kept.description);
  const dropped = pruneTool(fixture.tools[0], { keepToolDescription: false });
  assert.equal(dropped.description, undefined);
});
