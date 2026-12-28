import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { platform } from "node:process";
import { spawnSync } from "node:child_process";
import { compileNativeScene, getCompositorError, renderComposition } from "../dist/index.js";

const root = resolve(new URL("../../../", import.meta.url).pathname);
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");

function fixture(transition) {
  return {
    version: "0.1", composition: { width: 96, height: 64, fps: 30, durationFrames: 3, background: "#102030" }, assets: {},
    layers: [{ id: "source", type: "shape", shape: "rect", fill: "#e04020", startFrame: 0, durationFrames: 3,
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

test("strict Metal accepts only GPU-faithful geometric reveal descriptors", t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  for (const transition of [
    { type: "wipe", direction: "left", durationFrames: 3 },
    { type: "iris", shape: "circle", durationFrames: 3 },
    { type: "iris", shape: "diamond", durationFrames: 3 },
    { type: "diagonalWipe", corner: "bottom-right", durationFrames: 3 },
    { type: "clockWipe", direction: "right", durationFrames: 3 },
    { type: "barWipe", direction: "down", durationFrames: 3 },
    { type: "gridWipe", direction: "right", rows: 2, columns: 3, durationFrames: 3 },
    { type: "tileReveal", direction: "right", rows: 2, columns: 3, durationFrames: 3 }
  ]) assert.equal(getCompositorError("metal", compileNativeScene(fixture(transition))), undefined, transition.type);
  const unsupported = compileNativeScene(fixture({ type: "cameraWhip", direction: "left", durationFrames: 3 }));
  assert.match(getCompositorError("metal", unsupported) ?? "", /inset\/circle\/diamond\/diagonal reveals/);
});

test("Metal geometric reveals match CPU boundary samples", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const helper = join(resolve(nativeBinary, ".."), "kavio-metal");
  if (!existsSync(nativeBinary) || !existsSync(helper)) return t.skip("isolated native Metal helper is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-metal-reveal-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const transition of [
    { type: "wipe", direction: "left", durationFrames: 3 },
    { type: "iris", shape: "circle", durationFrames: 3 },
    { type: "iris", shape: "diamond", durationFrames: 3 },
    { type: "diagonalWipe", corner: "bottom-right", durationFrames: 3 },
    { type: "clockWipe", direction: "right", durationFrames: 3 },
    { type: "barWipe", direction: "down", durationFrames: 3 },
    { type: "gridWipe", direction: "right", rows: 2, columns: 3, durationFrames: 3 },
    { type: "tileReveal", direction: "right", rows: 2, columns: 3, durationFrames: 3 }
  ]) {
    const tag = transition.type + (transition.shape ?? transition.corner ?? transition.direction);
    const cpu = await renderComposition(fixture(transition), { preset: "test", renderMode: "native", compositor: "cpu", nativeBinary, outDir: directory, outputName: `${tag}-cpu.mp4` });
    const metal = await renderComposition(fixture(transition), { preset: "test", renderMode: "native", compositor: "metal", nativeBinary, outDir: directory, outputName: `${tag}-metal.mp4` });
    assert.equal(cpu.ok, true, JSON.stringify(cpu));
    assert.equal(metal.ok, true, JSON.stringify(metal));
    const a = decode(cpu.outputPath), b = decode(metal.outputPath);
    for (const frame of [0, 1, 2]) for (const [x, y] of [[2, 2], [48, 32], [93, 61], [48, 2]]) {
      const offset = (frame * 96 * 64 + y * 96 + x) * 3;
      for (let channel = 0; channel < 3; channel += 1) {
        assert.ok(Math.abs(a[offset + channel] - b[offset + channel]) <= 3,
          `${tag} frame=${frame} xy=${x},${y} channel=${channel}: cpu=${a[offset + channel]} metal=${b[offset + channel]}`);
      }
    }
  }
});
