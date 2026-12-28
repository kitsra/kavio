import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { platform } from "node:process";
import { getCompositorError, renderComposition } from "../dist/index.js";

function fixture(mask, effects = []) {
  return { version: "0.1", composition: { width: 160, height: 80, fps: 30, durationFrames: 1, background: "#000" }, assets: {},
    layers: [{ id: "masked", type: "shape", shape: "rect", fill: "#f00", startFrame: 0, durationFrames: 1, position: { x: 0, y: 0 }, size: { width: 160, height: 80 }, anchor: "top-left", mask, effects }],
    exports: [{ name: "test", format: "mp4", width: 160, height: 80 }] };
}

function decode(path) {
  const result = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", path, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 160 * 80 * 3 + 1024 });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

function decodeFrames(path, frames) {
  const result = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 160 * 80 * 3 * frames + 1024 });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

test("strict Metal permits static color/mask effects and refuses unsupported keys", t => {
  if (platform !== "darwin") return t.skip("Metal eligibility is macOS-only");
  const scene = { layers: [{ id: "masked", width:160, height:80, states: [{ effects: { mask: { shape: "circle", opacity: 1, invert: false } } }] }] };
  assert.equal(getCompositorError("metal", scene), undefined);
  scene.layers[0].states[0].effects = { brightness: 0.8, contrast: 1.1, tint: [255, 0, 0, 128] };
  assert.equal(getCompositorError("metal", scene), undefined);
  scene.layers[0].states[0].effects.blur = 1;
  assert.equal(getCompositorError("metal", scene), undefined);
  scene.layers[0].states[0].effects = { unsupported: 1 };
  assert.match(getCompositorError("metal", scene), /shape, image and procedural masks, color effects, transition washes, and inset\/circle\/diamond\/diagonal reveals/);
});

test("Metal shape masks match CPU decoded samples including inversion", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  const helper = join(resolve(nativeBinary, ".."), "kavio-metal");
  if (!existsSync(nativeBinary) || !existsSync(helper)) return t.skip("native Metal helper is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-metal-mask-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const { mask, effects } of [
    { mask: { source: { kind: "shape", shape: "circle" }, opacity: 0.5, invert: false }, effects: [] },
    { mask: { source: { kind: "shape", shape: "circle" }, opacity: 0.5, invert: true }, effects: [] },
    { mask: { source: { kind: "shape", shape: "diamond" }, opacity: 1, invert: false }, effects: [] },
    { mask: { source: { kind: "shape", shape: "circle" }, opacity: 0.75, invert: false }, effects: [{ type: "brightness", value: 0.7 }, { type: "contrast", value: 1.15 }, { type: "saturate", value: 0.6 }, { type: "tint", color: "#80c0ff80" }] }
  ]) {
    const doc = fixture(mask, effects);
    const tag = `${mask.source.shape}-${mask.invert}-${effects.length}`;
    const cpu = await renderComposition(doc, { preset: "test", renderMode: "native", compositor: "cpu", nativeBinary, outDir: directory, outputName: `${tag}-cpu.mp4` });
    const metal = await renderComposition(doc, { preset: "test", renderMode: "native", compositor: "metal", nativeBinary, outDir: directory, outputName: `${tag}-metal.mp4` });
    assert.equal(cpu.ok, true, JSON.stringify(cpu));
    assert.equal(metal.ok, true, JSON.stringify(metal));
    assert.equal(metal.native.compositor, "metal");
    const a = decode(cpu.outputPath), b = decode(metal.outputPath);
    for (const [x, y] of [[80, 40], [1, 1], [125, 40], [120, 60], [40, 60]]) {
      const offset = (y * 160 + x) * 3;
      assert.ok(Math.abs(a[offset] - b[offset]) <= 2, `${tag} ${x},${y}: cpu=${a[offset]} metal=${b[offset]}`);
    }
  }
});

test("strict Metal rejects a stale sibling shader before frame submission", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  const helper = join(resolve(nativeBinary, ".."), "kavio-metal");
  const shader = join(resolve(nativeBinary, ".."), "composite.metal");
  if (!existsSync(nativeBinary) || !existsSync(helper) || !existsSync(shader)) return t.skip("native Metal helper is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-metal-stale-shader-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const binary = join(directory, "kavio-native"), copiedHelper = join(directory, "kavio-metal"), copiedShader = join(directory, "composite.metal");
  await Promise.all([copyFile(nativeBinary, binary), copyFile(helper, copiedHelper), copyFile(shader, copiedShader)]);
  await writeFile(copiedShader, (await readFile(copiedShader, "utf8")).replace(/KAVIO_METAL_SHADER_PROTOCOL \d+/, "KAVIO_METAL_SHADER_PROTOCOL 4"));
  const result = await renderComposition(fixture({ source: { kind: "shape", shape: "circle" }, opacity: 1, invert: false }), { preset: "test", renderMode: "native", compositor: "metal", nativeBinary: binary, outDir: directory, outputName: "stale.mp4" });
  assert.equal(result.ok, false);
  assert.match(result.errors[0]?.message ?? "", /shader protocol mismatch/);
});

test("Metal matches CPU for grayscaleDissolve's transition-derived grayscale", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  const helper = join(resolve(nativeBinary, ".."), "kavio-metal");
  if (!existsSync(nativeBinary) || !existsSync(helper)) return t.skip("native Metal helper is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-metal-grayscale-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const doc = fixture({ source: { kind: "shape", shape: "circle" }, opacity: 0.75, invert: true });
  doc.composition.durationFrames = 3;
  doc.layers[0].durationFrames = 3;
  doc.layers[0].transitionIn = { type: "grayscaleDissolve", durationFrames: 3 };
  const cpu = await renderComposition(doc, { preset: "test", renderMode: "native", compositor: "cpu", nativeBinary, outDir: directory, outputName: "cpu.mp4" });
  const metal = await renderComposition(doc, { preset: "test", renderMode: "native", compositor: "metal", nativeBinary, outDir: directory, outputName: "metal.mp4" });
  assert.equal(cpu.ok, true, JSON.stringify(cpu));
  assert.equal(metal.ok, true, JSON.stringify(metal));
  assert.equal(metal.native.compositor, "metal");
  const a = decodeFrames(cpu.outputPath, 3), b = decodeFrames(metal.outputPath, 3);
  for (const [x, y] of [[80, 40], [1, 1], [125, 40]]) {
    const offset = (160 * 80 + y * 160 + x) * 3;
    assert.ok(Math.abs(a[offset] - b[offset]) <= 2, `frame 1 ${x},${y}: cpu=${a[offset]} metal=${b[offset]}`);
  }
});
