import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function fixture(mask, width = 100, height = 100) {
  return { version: "0.1", composition: { width, height, fps: 30, durationFrames: 1, background: "#000" }, assets: {},
    layers: [{ id: "masked", type: "shape", shape: "rect", fill: "#f00", startFrame: 0, durationFrames: 1, position: { x: 0, y: 0 }, size: { width, height }, anchor: "top-left", mask }],
    exports: [{ name: "test", format: "mp4", width, height }] };
}

function pixel(bytes, width, x, y) {
  const index = (y * width + x) * 3;
  return bytes[index];
}

test("native compiler accepts static shape masks and refuses invalid or unresolved sources", () => {
  for (const shape of ["rect", "circle", "diamond"]) {
    const doc = fixture({ source: { kind: "shape", shape }, opacity: 0.5, invert: true });
    assert.equal(getNativeRenderSupport(doc).ok, true, shape);
    assert.deepEqual(compileNativeScene(doc).layers[0].states[0].effects.mask, { shape, opacity: 0.5, invert: true });
  }
  for (const source of [
    { kind: "asset", asset: "missing" },
    { kind: "procedural", type: "scanlines", seed: -1 }
  ]) assert.equal(getNativeRenderSupport(fixture({ source })).ok, false);
  assert.equal(getNativeRenderSupport(fixture({ source: { kind: "shape", shape: "rect" }, opacity: 1.1 })).ok, false);
});

test("native mask pixels match browser-overlay exports, including a non-square circle", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-mask-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const shapes = [
    { shape: "circle", opacity: 0.5, invert: false, width: 100, height: 100, points: [[50, 50], [1, 1]] },
    { shape: "circle", opacity: 0.5, invert: true, width: 160, height: 80, points: [[80, 40], [125, 40], [1, 1]] },
    { shape: "diamond", opacity: 1, invert: false, width: 100, height: 100, points: [[75, 75], [25, 75], [25, 25]] }
  ];
  for (const entry of shapes) {
    const doc = fixture({ source: { kind: "shape", shape: entry.shape }, opacity: entry.opacity, invert: entry.invert }, entry.width, entry.height);
    const browser = await renderComposition(doc, { preset: "test", renderMode: "browser-overlay", outDir: directory, outputName: `${entry.shape}-${entry.invert}-browser.mp4` });
    assert.equal(browser.ok, true, JSON.stringify(browser));
    const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: `${entry.shape}-${entry.invert}-native.mp4` });
    assert.equal(result.ok, true, JSON.stringify(result));
    const decode = path => spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", path, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: entry.width * entry.height * 3 + 1024 });
    const browserRgb = decode(browser.outputPath);
    assert.equal(browserRgb.status, 0, browserRgb.stderr.toString());
    const nativeRgb = decode(result.outputPath);
    assert.equal(nativeRgb.status, 0, nativeRgb.stderr.toString());
    for (const [x, y] of entry.points) {
      assert.ok(Math.abs(pixel(browserRgb.stdout, entry.width, x, y) - pixel(nativeRgb.stdout, entry.width, x, y)) <= 20, `${entry.shape}/${entry.invert} ${x},${y}: browser=${pixel(browserRgb.stdout, entry.width, x, y)} native=${pixel(nativeRgb.stdout, entry.width, x, y)}`);
    }
  }
});
