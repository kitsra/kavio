import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { compileNativeScene, getNativeDecoderError, renderComposition, resolveFfmpegPath } from "../dist/index.js";

const ffmpeg = await resolveFfmpegPath();
const run = (...args) => execFileSync(ffmpeg, ["-nostdin", "-v", "error", ...args], { timeout: 15000 });
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));

async function fixture(t, type) {
  const outDir = await mkdtemp(join(tmpdir(), "kavio-natural-fit-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const src = join(outDir, type === "video" ? "wide.mp4" : "wide.png");
  run("-f", "lavfi", "-i", "color=red:s=96x40:r=8,drawbox=x=36:y=0:w=24:h=40:c=lime:t=fill",
    ...(type === "video" ? ["-frames:v", "4", "-c:v", "libx264", "-crf", "0"] : ["-frames:v", "1", "-update", "1"]), src);
  const size = { width: 64, height: 64 };
  const doc = { version: "0.1", composition: { ...size, fps: 8, durationFrames: 4, background: "#0000ff" },
    assets: { source: { type, src } },
    layers: [{ id: "media", type, asset: "source", fit: "none", startFrame: 0, durationFrames: 4,
      size, position: { x: 32, y: 32 }, anchor: "center" }],
    exports: [{ name: "test", format: "mp4", ...size }] };
  return { doc, outDir };
}

for (const type of ["image", "video"]) {
  test("natural-size " + type + " crops wide inputs, pads short inputs and preserves stripe width", async t => {
    const { doc, outDir } = await fixture(t, type);
    const modes = ["ffmpeg-direct", "browser-overlay"];
    if (existsSync(nativeBinary)) {
      modes.push("cpu");
      if (process.platform === "darwin") modes.push("metal");
      if (type === "video") modes.push("software-prefetch", "reverse");
    }
    for (const mode of modes) {
      const native = !["ffmpeg-direct", "browser-overlay"].includes(mode);
      if (mode === "reverse") doc.layers[0].reverse = true;
      const result = await renderComposition(doc, { preset: "test", outDir, outputName: mode + ".mp4",
        ...(native ? { renderMode: "native", nativeBinary, compositor: mode === "metal" ? "metal" : "cpu",
          decoder: mode === "software-prefetch" ? mode : "software" } : { renderMode: mode }) });
      assert.ok(result.ok, mode + JSON.stringify(result.errors));
      if (native) assert.equal(result.native.compositor, mode === "metal" ? "metal" : "cpu");
      const rgb = run("-i", result.outputPath, "-pix_fmt", "rgb24", "-fps_mode", "passthrough", "-f", "rawvideo", "-");
      assert.equal(rgb.length, 64 * 64 * 3 * 4, mode);
      for (const frame of [0, 3]) {
        for (const [x, y, channel] of [[32, 6, 2], [32, 57, 2], [17, 32, 0], [23, 32, 1], [41, 32, 1], [46, 32, 0]]) {
          const index = ((frame * 64 + y) * 64 + x) * 3;
          assert.ok(rgb[index + channel] > 170, JSON.stringify({ mode, x, y, rgb: [...rgb.subarray(index, index + 3)] }));
        }
      }
    }
  });
}

test("natural-size video accepts a hardware decoder only on supported platforms", async t => {
  const { doc } = await fixture(t, "video");
  const scene = compileNativeScene(doc);
  assert.equal(getNativeDecoderError(scene, "software"), undefined);
  if (process.platform === "darwin") assert.equal(getNativeDecoderError(scene, "videotoolbox"), undefined);
  else assert.match(getNativeDecoderError(scene, "videotoolbox"), /macOS/);
});

test("natural-size video inset reveals lower graphics through both padded bands", async t => {
  const { doc, outDir } = await fixture(t, "video");
  Object.assign(doc.composition, { width: 96, height: 96 });
  Object.assign(doc.exports[0], { width: 96, height: 96 });
  Object.assign(doc.layers[0], { position: { x: 48, y: 48 }, z: 1 });
  doc.layers.unshift({ id: "lower", type: "shape", shape: "rect", fill: "#ffff00",
    startFrame: 0, durationFrames: 4, size: { width: 96, height: 96 }, position: { x: 0, y: 0 } });
  for (const mode of ["browser-overlay", ...(existsSync(nativeBinary) ? ["native"] : [])]) {
    const result = await renderComposition(doc, { preset: "test", outDir, outputName: mode + ".mp4",
      renderMode: mode, nativeBinary });
    assert.ok(result.ok, mode + JSON.stringify(result.errors));
    const rgb = run("-i", result.outputPath, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-");
    for (const y of [21, 48, 74]) {
      const index = (y * 96 + 48) * 3;
      const [r, g, b] = rgb.subarray(index, index + 3);
      assert.ok(g > 180 && b < 60 && (y === 48 ? r < 60 : r > 180), JSON.stringify({ mode, y, r, g, b }));
    }
  }
});
