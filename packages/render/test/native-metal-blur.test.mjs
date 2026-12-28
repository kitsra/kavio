import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { platform } from "node:process";
import { compileNativeScene, getCompositorError, streamNativeFrames } from "../dist/index.js";

const root = resolve(new URL("../../../", import.meta.url).pathname);
const binary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");

function documentFor({ effects = [{ type: "blur", radius: 3 }], transition } = {}) {
  return {
    version: "0.1", composition: { width: 96, height: 64, fps: 30, durationFrames: 4, background: "#122436" }, assets: {},
    layers: [
      { id: "edge", type: "shape", shape: "rect", fill: "#ff402080", startFrame: 0, durationFrames: 4,
        position: { x: 13.25, y: 9.5 }, size: { width: 57, height: 35 }, anchor: "top-left", effects, transitionIn: transition,
        keyframes: { x: [{ frame: 0, value: 13.25 }, { frame: 3, value: 15.75 }], rotation: [{ frame: 0, value: 0 }, { frame: 3, value: 7 }] } },
      { id: "masked", type: "shape", shape: "rect", fill: "#40a0ffb0", startFrame: 0, durationFrames: 4,
        position: { x: 40.5, y: 18.25 }, size: { width: 42, height: 30 }, anchor: "top-left",
        effects: [{ type: "blur", radius: 2 }, { type: "brightness", value: 0.8 }, { type: "tint", color: "#80c0ff80" }],
        mask: { source: { kind: "shape", shape: "circle" }, opacity: 0.75, invert: false } }
    ],
    exports: [{ name: "test", format: "mp4", width: 96, height: 64, fps: 30 }]
  };
}

async function rgb(scene, compositor, frameWindow) {
  const chunks = [];
  await streamNativeFrames({ scene, binary, compositor, ...(frameWindow && { frameWindow }), onChunk: async chunk => chunks.push(chunk) });
  return Buffer.concat(chunks);
}

function assertClose(cpu, metal, label) {
  assert.equal(metal.length, cpu.length, label);
  let total = 0, peak = 0;
  for (let i = 0; i < cpu.length; i += 1) {
    const difference = Math.abs(cpu[i] - metal[i]);
    total += difference;
    peak = Math.max(peak, difference);
  }
  assert.ok(total / cpu.length <= 2.5, `${label}: mean RGB error ${total / cpu.length}`);
  assert.ok(peak <= 14, `${label}: peak RGB error ${peak}`);
}

function frameDifference(frames, first, second, frameBytes) {
  let total = 0;
  const firstOffset = first * frameBytes;
  const secondOffset = second * frameBytes;
  for (let index = 0; index < frameBytes; index += 1) total += Math.abs(frames[firstOffset + index] - frames[secondOffset + index]);
  return total;
}

test("Metal blur matches CPU raw RGB for transformed translucent mixed layers", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const helper = join(resolve(binary, ".."), "kavio-metal");
  if (!existsSync(binary) || !existsSync(helper)) return t.skip("native Metal helper is unavailable");
  const scene = compileNativeScene(documentFor());
  assert.equal(getCompositorError("metal", scene), undefined);
  assertClose(await rgb(scene, "cpu"), await rgb(scene, "metal"), "static/mixed blur");
});

test("Metal blur matches animated transition blur frames", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const helper = join(resolve(binary, ".."), "kavio-metal");
  if (!existsSync(binary) || !existsSync(helper)) return t.skip("native Metal helper is unavailable");
  const scene = compileNativeScene(documentFor({ effects: [], transition: { type: "blurDissolve", amount: 5, durationFrames: 4 } }));
  assert.equal(getCompositorError("metal", scene), undefined);
  assertClose(await rgb(scene, "cpu"), await rgb(scene, "metal"), "animated transition blur");
});

test("Metal blur refreshes changing video sources and preserves frame-window timing", async t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const helper = join(resolve(binary, ".."), "kavio-metal");
  if (!existsSync(binary) || !existsSync(helper)) return t.skip("native Metal helper is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-metal-blur-video-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "changing.mp4");
  try {
    execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg", ["-nostdin", "-v", "error", "-y", "-f", "lavfi", "-i",
      "nullsrc=s=96x64:r=30,geq=lum='16+24*N':cb=128:cr=128", "-frames:v", "6", "-c:v", "libx264", "-bf", "0", "-crf", "0", source]);
  } catch (error) {
    return t.skip(`FFmpeg changing-video fixture unavailable: ${error.message}`);
  }
  const scene = compileNativeScene({
    version: "0.1", composition: { width: 96, height: 64, fps: 30, durationFrames: 6, background: "#000000" },
    assets: { source: { type: "video", src: source } },
    layers: [{ id: "film", type: "video", asset: "source", fit: "fill", startFrame: 0, durationFrames: 6,
      position: { x: 0, y: 0 }, size: { width: 96, height: 64 }, effects: [{ type: "blur", radius: 3 }] }],
    exports: [{ name: "test", format: "mp4", width: 96, height: 64, fps: 30 }]
  });
  assert.equal(getCompositorError("metal", scene), undefined);
  const frameBytes = 96 * 64 * 3;
  const cpu = await rgb(scene, "cpu");
  const metal = await rgb(scene, "metal");
  assertClose(cpu, metal, "changing video blur");
  assert.ok(frameDifference(metal, 0, 5, frameBytes) > 40_000,
    "Metal blur must refresh the source instead of retaining a stale blurred frame");
  const cpuWindow = await rgb(scene, "cpu", [2, 5]);
  const metalWindow = await rgb(scene, "metal", [2, 5]);
  assertClose(cpuWindow, metalWindow, "changing video blur frame window");
  assertClose(metal.subarray(2 * frameBytes, 5 * frameBytes), metalWindow,
    "frame-window start must retain absolute video sampling and blur timing");
});

test("strict Metal blur admission rejects more than eight surfaces or 256 MiB padded scratch", t => {
  if (platform !== "darwin") return t.skip("Metal compositing is macOS-only");
  const layer = index => ({ id: `blur-${index}`, width: 3840, height: 2160, anchor: [0, 0], start: 0, end: 1,
    content: { kind: "rect", color: [255, 0, 0, 255] }, states: [{ frame: 0, x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, effects: { blur: 48 } }] });
  const scene = { protocol: 2, width: 3840, height: 2160, frames: 1, background: [0, 0, 0, 255], layers: Array.from({ length: 9 }, (_, index) => layer(index)) };
  // Exercise each admission rule independently. At radius 48, even one
  // padded UHD surface exceeds the native per-surface limit.
  const check = (count, width, height) => getCompositorError("metal", {
    ...scene, layers: scene.layers.slice(0, count).map(item => ({ ...item, width, height }))
  });
  assert.match(check(1, 3840, 2160) ?? "", /scratch surface limit/i);
  assert.equal(check(8, 320, 180), undefined);
  assert.match(check(9, 320, 180) ?? "", /8 layers|eight/i);
  // Two padded 4096 × 2048 surfaces at 16 bytes per pixel are exactly 256 MiB.
  assert.equal(check(2, 3808, 1760), undefined);
  assert.match(check(2, 3808, 1762) ?? "", /256 MiB/i);
});
