import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function fixture(shape = {}) {
  return {
    version: "0.1", composition: { width: 160, height: 120, fps: 30, durationFrames: 1, background: "#000" }, assets: {},
    layers: [{ id: "shape", type: "shape", shape: "rect", fill: "#0000ff", startFrame: 0, durationFrames: 1, position: { x: 20, y: 20 }, size: { width: 100, height: 80 }, ...shape }],
    exports: [{ name: "test", format: "mp4", width: 160, height: 120 }]
  };
}

test("native compiler carries rounded rectangle and border geometry", () => {
  const content = compileNativeScene(fixture({ radius: 40, stroke: { color: "#ff0000", width: 4 } })).layers[0].content;
  assert.deepEqual(content, { kind: "rect", color: [0, 0, 255, 255], radius: 40, stroke: { color: [255, 0, 0, 255], width: 4 } });
  assert.equal(getNativeRenderSupport(fixture({ radius: -1 })).ok, false);
  assert.equal(getNativeRenderSupport(fixture({ stroke: { color: "red", width: 4 } })).ok, false);
  assert.equal(getNativeRenderSupport(fixture({ stroke: { color: "#f00", width: 41 } })).ok, false);
});

test("native export has rounded transparent corners and inside stroke pixels", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-shapes-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const result = await renderComposition(fixture({ radius: 40, stroke: { color: "#ff0000", width: 4 } }), { preset: "test", renderMode: "native", nativeBinary, outDir: directory });
  assert.equal(result.ok, true, JSON.stringify(result));
  const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", result.outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 160 * 120 * 3 + 1024 });
  assert.equal(decoded.status, 0, decoded.stderr.toString());
  const pixel = (x, y) => [...decoded.stdout.subarray((y * 160 + x) * 3, (y * 160 + x + 1) * 3)];
  const corner = pixel(20, 20), border = pixel(21, 60), center = pixel(70, 60);
  assert.ok(Math.max(...corner) < 20, `${corner}`);
  assert.ok(border[0] > 170 && border[1] < 80 && border[2] < 80, `${border}`);
  assert.ok(center[2] > 170 && center[0] < 80, `${center}`);
});

test("circle size is unambiguous in the schema and native preflight", async () => {
  const { validateComposition } = await import("@kitsra/kavio-schema");
  const { getDirectRenderSupport } = await import("../dist/index.js");
  const circle = { shape: "circle", size: { width: 81, height: 81 } };
  const doc = fixture(circle);
  assert.ok(validateComposition(doc).ok);
  assert.equal(compileNativeScene(doc).layers[0].content.radius, 40.5);
  assert.equal(getDirectRenderSupport(doc).ok, false);
  for (const patch of [{ size: undefined }, { size: { width: 70, height: 80 } },
    { size: { width: "50%", height: "50%" } }, { radius: 5 }]) {
    const bad = fixture({ ...circle, ...patch });
    assert.equal(validateComposition(bad).ok, false);
    assert.equal(getNativeRenderSupport(bad).ok, false);
  }
});

test("circle fills and strokes match Chromium on CPU and Metal", async t => {
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const outDir = await mkdtemp(join(tmpdir(), "kavio-circle-"));
  t.after(() => rm(outDir, { recursive: true, force: true }));
  const doc = fixture({ shape: "circle", size: { width: 80, height: 80 },
    stroke: { width: 6, color: "#ff0000" }, gradient: { kind: "radial",
      stops: [{ offset: 0, color: "#ffffff" }, { offset: 1, color: "#0000ff" }] } });
  Object.assign(doc.exports[0], { format: "png", frame: 0 });
  let reference;
  for (const mode of ["browser-overlay", "cpu", ...(process.platform === "darwin" ? ["metal"] : [])]) {
    const result = await renderComposition(doc, { preset: "test", outDir, outputName: mode + ".png",
      ...(mode === "browser-overlay" ? { renderMode: mode } : { renderMode: "native", compositor: mode, nativeBinary }) });
    assert.ok(result.ok, JSON.stringify(result.errors));
    if (mode !== "browser-overlay") assert.equal(result.native.compositor, mode);
    const decoded = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", result.outputPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    assert.equal(decoded.status, 0, decoded.stderr.toString());
    const rgb = decoded.stdout;
    assert.equal(rgb.length, 160 * 120 * 3);
    const pixel = (x, y) => rgb.subarray((y * 160 + x) * 3, (y * 160 + x + 1) * 3);
    assert.ok(Math.max(...pixel(28, 28)) < 5);
    assert.ok(pixel(22, 60)[0] > 245 && pixel(22, 60)[2] < 5);
    assert.ok(Math.min(...pixel(60, 60)) > 240);
    reference ??= rgb;
    const mae = rgb.reduce((sum, channel, i) => sum + Math.abs(channel - reference[i]), 0) / rgb.length;
    assert.ok(mae < 1.6, mode + " mean absolute error " + mae);
  }
});
