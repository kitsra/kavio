import assert from "node:assert/strict";
import test from "node:test";
import { createCatalog } from "../dist/catalog.js";
import { toAnthropicTools } from "../dist/adapters/anthropic.js";
import { toOpenAITools } from "../dist/adapters/openai.js";
import { toGeminiTools } from "../dist/adapters/gemini.js";

const tools = createCatalog().tools;

test("anthropic adapter shape + parity", () => {
  const a = toAnthropicTools(tools);
  assert.equal(a.length, tools.length);
  assert.ok(a.every((t) => t.name && t.description && t.input_schema));
  assert.deepEqual(
    a.map((t) => t.name).sort(),
    tools.map((t) => t.name).sort()
  );
});

test("openai adapter shape", () => {
  const o = toOpenAITools(tools);
  assert.equal(o.length, tools.length);
  assert.ok(o.every((t) => t.type === "function" && t.function.name && t.function.parameters));
});

test("gemini adapter shape + sanitization", () => {
  const g = toGeminiTools(tools);
  assert.equal(g.length, 1);
  assert.equal(g[0].functionDeclarations.length, tools.length);
  const json = JSON.stringify(g);
  assert.ok(!json.includes("$schema"), "gemini strips $schema");
  assert.ok(!json.includes("additionalProperties"), "gemini strips additionalProperties");
});

test("anthropic retains additionalProperties (not sanitized)", () => {
  const json = JSON.stringify(toAnthropicTools(tools));
  assert.ok(json.includes("additionalProperties"), "anthropic keeps the original JSON Schema");
});

test("every planning and writing adapter describes the same nullable scene audio controls",()=>{
  for (const name of ["plan_edit","apply_edit","commit_edit"]) {
    const schemas=[
      toAnthropicTools(tools).find(t=>t.name===name).input_schema,
      toOpenAITools(tools).find(t=>t.function.name===name).function.parameters,
      toGeminiTools(tools)[0].functionDeclarations.find(t=>t.name===name).parameters
    ];
    for (const schema of schemas) {
      const fields=schema.properties.operations.items.properties;
      assert.ok(fields.op.enum.includes("set_scene_audio"));
      const controls=fields.controls.properties;
      assert.deepEqual(Object.keys(controls).sort(),["audioEnvelope","audioGain","audioMuted","audioPan"]);
      for (const field of Object.values(controls)) assert.ok(field.anyOf.some(x=>x.type==="null"));
      assert.equal(controls.audioEnvelope.anyOf[0].maxItems,64);
      assert.equal(controls.audioPan.anyOf[0].minimum,-1);
      assert.equal(controls.audioGain.anyOf[0].minimum,0);
    }
  }
});
