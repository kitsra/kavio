import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function fixture(scale = 1.5) {
  return { version: "0.1", composition: { width: 320, height: 120, fps: 30, durationFrames: 2, background: "#000" }, assets: {},
    layers: [{ id: "caption", type: "caption", startFrame: 0, durationFrames: 2, position: { x: 0, y: 0 }, size: { width: 320, height: 120 }, anchor: "top-left",
      source: { kind: "inline", cues: [{ startFrame: 0, endFrame: 2, text: "hello world", words: [{ text: "hello", startFrame: 0, endFrame: 1 }, { text: "world", startFrame: 1, endFrame: 2 }] }] },
      style: { fontFamily: "Inter", fontSize: 44, color: "#ffffff", align: "center", highlight: { mode: "word", color: "#00ff00", scale } } }],
    exports: [{ name: "test", format: "mp4", width: 320, height: 120 }] };
}

test("native caption plans retain active-word scale and reject unsafe values", () => {
  const captions = compileNativeScene(fixture()).layers[0].content.captions;
  assert.deepEqual(captions.map(sample => [sample.frame, sample.highlights, sample.scale]), [
    [0, [[0, 5]], 1.5], [1, [[6, 11]], 1.5]
  ]);
  assert.equal(getNativeRenderSupport(fixture(4.01)).ok, false);
});

test("native export scales active caption paint without changing the shaped word positions", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-caption-scale-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const scaled = await renderComposition(fixture(1.5), { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "scaled.mp4" });
  const plain = await renderComposition(fixture(1), { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "plain.mp4" });
  assert.equal(scaled.ok, true, JSON.stringify(scaled));
  assert.equal(plain.ok, true, JSON.stringify(plain));
  const decode = path => {
    const result = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 320 * 120 * 3 * 2 + 1024 });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  const inkBounds = (pixels, frame) => {
    let left = Infinity, right = -Infinity, green = 0;
    for (let y = 0; y < 120; y += 1) for (let x = 0; x < 320; x += 1) {
      const offset = (frame * 320 * 120 + y * 320 + x) * 3;
      if (pixels[offset + 1] > 150 && pixels[offset] < 100 && pixels[offset + 2] < 100) {
        left = Math.min(left, x); right = Math.max(right, x); green += 1;
      }
    }
    return { left, right, green };
  };
  const grown = inkBounds(decode(scaled.outputPath), 0), normal = inkBounds(decode(plain.outputPath), 0);
  assert.ok(grown.green > normal.green * 1.2, `${grown.green} <= ${normal.green}`);
  assert.ok(Math.abs((grown.left + grown.right) - (normal.left + normal.right)) <= 3, "active word must scale around its original center");
});
