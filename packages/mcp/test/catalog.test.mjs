import assert from "node:assert/strict";
import test from "node:test";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { FakeBrowserDriver, createFakeFfmpegRunner } from "../../render/dist/index.js";
import { createCatalog } from "../dist/catalog.js";

const valid = {
  version: "0.1",
  composition: { width: 1080, height: 1920, fps: 30, durationFrames: 6, background: "#101820" },
  assets: {},
  layers: [{ id: "t", type: "text", text: "hi", startFrame: 0, durationFrames: 6 }],
  audio: [],
  exports: [{ name: "reels", format: "mp4", codec: "h264", width: 1080, height: 1920 }]
};

test("catalog exposes composition and editing tools, 5 resources, 4 prompts", () => {
  const c = createCatalog();
  const names = new Set(c.tools.map(tool => tool.name));
  for (const name of [
    "audit_edit", "audit_edit_export", "inspect_edit", "read_transcript", "plan_edit", "apply_edit", "render_edit",
    "validate_composition", "inspect_composition", "migrate_composition", "resolve_props",
    "list_export_presets", "inspect_video_frame", "create_video_proxy", "plan_render", "render"
  ]) assert.ok(names.has(name), name);
  assert.equal(c.resources.length, 5);
  assert.equal(c.prompts.length, 4);
  for (const t of c.tools) {
    assert.equal(typeof t.name, "string");
    assert.equal(typeof t.description, "string");
    assert.ok(t.inputSchema && typeof t.inputSchema === "object");
    assert.equal(typeof t.handler, "function");
  }
});

test("tool names are unique", () => {
  const names = createCatalog().tools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
});

test("render tool uses injected deps", async () => {
  const outDir = `mcp-catalog-test-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const c = createCatalog({ render: { driver: new FakeBrowserDriver(), ffmpegRunner: createFakeFfmpegRunner() } });
  const tool = c.tools.find((t) => t.name === "render");
  const r = await tool.handler({ document: valid, outDir });
  assert.equal(r.ok, true);
  await rm(resolve("renders", outDir), { recursive: true, force: true });
});

test("subtitle conversion preserves frame boundaries and reports lost word timing", async () => {
  const convert = createCatalog().tools.find(t => t.name === "convert_subtitles").handler;
  const cues = [{ startFrame:12, endFrame:24, text:"Dublin", words:[{startFrame:12,endFrame:24,text:"Dublin"}] }];
  for (const format of ["srt","vtt","ass"]) {
    const request = { fps:24, format };
    const output = await convert({ ...request, cues });
    assert.ok(output.ok,JSON.stringify(output));
    assert.ok(output.data.warnings.length > 0);
    const parsed = await convert({ ...request, text:output.data.text });
    assert.equal(parsed.data.kind,"inline");
    assert.deepEqual(parsed.data.cues,[{startFrame:12,endFrame:24,text:"Dublin"}]);
    for (const invalid of [{cues, text:""}, {cues:[null]}, {text:"broken"}, {cues, fps:0}]) {
      assert.equal((await convert({...request,...invalid})).ok,false);
    }
  }
});
