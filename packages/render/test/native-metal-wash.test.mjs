import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { platform } from "node:process";
import { compileNativeScene, getCompositorError, renderComposition } from "../dist/index.js";

const root = resolve(new URL("../../../", import.meta.url).pathname);
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");

function fixture(transition) {
  return {
    version: "0.1", composition: { width: 96, height: 64, fps: 30, durationFrames: 3, background: "#102030" }, assets: {},
    layers: [{ id: "source", type: "shape", shape: "rect", fill: "#e0402080", startFrame: 0, durationFrames: 3,
      position: { x: 0, y: 0 }, size: { width: 96, height: 64 }, anchor: "top-left", transitionIn: transition }],
    exports: [{ name: "test", format: "mp4", width: 96, height: 64, fps: 30, crf: 12 }]
  };
}

function decode(path) {
  const result = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-nostdin", "-v", "error", "-i", path,
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 96 * 64 * 3 * 3 + 1024 });
  assert.equal(result.status, 0, result.stderr.toString());
  return result.stdout;
}

test("strict Metal permits transition washes and supported geometric reveals", t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const scene = compileNativeScene(fixture({ type: "colorDissolve", color: "#4080ff", durationFrames: 3 }));
  assert.equal(getCompositorError("metal", scene), undefined);
  scene.layers[0].states[0].effects.reveal = { top: 0, right: 0, bottom: 0, left: 0 };
  assert.equal(getCompositorError("metal", scene), undefined);
});

test("Metal wash transitions match CPU decoded samples", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const helper = join(resolve(nativeBinary, ".."), "kavio-metal");
  if (!existsSync(nativeBinary) || !existsSync(helper)) return t.skip("isolated native Metal helper is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-metal-wash-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const transition of [
    { type: "colorDissolve", color: "#4080ff", durationFrames: 3 },
    { type: "dip", color: "#30c060", durationFrames: 3 },
    { type: "filmFlash", color: "#fff0b0", durationFrames: 3 }
  ]) {
    const tag = transition.type;
    const cpu = await renderComposition(fixture(transition), { preset: "test", renderMode: "native", compositor: "cpu", nativeBinary, outDir: directory, outputName: `${tag}-cpu.mp4` });
    const metal = await renderComposition(fixture(transition), { preset: "test", renderMode: "native", compositor: "metal", nativeBinary, outDir: directory, outputName: `${tag}-metal.mp4` });
    assert.equal(cpu.ok, true, JSON.stringify(cpu));
    assert.equal(metal.ok, true, JSON.stringify(metal));
    assert.equal(metal.native.compositor, "metal");
    const a = decode(cpu.outputPath), b = decode(metal.outputPath);
    for (const frame of [0, 1, 2]) for (const [x, y] of [[48, 32], [2, 2], [92, 60]]) {
      const offset = (frame * 96 * 64 + y * 96 + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        assert.ok(Math.abs(a[offset + channel] - b[offset + channel]) <= 3,
          `${tag} frame=${frame} xy=${x},${y} channel=${channel}: cpu=${a[offset + channel]} metal=${b[offset + channel]}`);
      }
    }
  }
});
