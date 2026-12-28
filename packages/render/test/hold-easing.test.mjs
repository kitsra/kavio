import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderComposition } from "../dist/index.js";

const width = 160, height = 60;
const nativeBinary = process.env.KAVIO_NATIVE_BINARY
  ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));

function fixture() {
  return {
    version: "0.1",
    composition: { width, height, fps: 30, durationFrames: 9, background: "#000000" },
    assets: {},
    layers: [{
      id: "moving-box", type: "shape", shape: "rect", fill: "#ff0000",
      startFrame: 2, durationFrames: 7, position: { x: 10, y: 25 }, size: { width: 10, height: 10 },
      // The easing belongs to the outgoing key: frames 2–4 retain x=10,
      // frame 5 snaps to the next key, then its linear segment advances.
      keyframes: { x: [
        { frame: 0, value: 10, easing: "hold" },
        { frame: 3, value: 70, easing: "linear" },
        { frame: 6, value: 130 }
      ] }
    }],
    exports: [{ name: "frames", format: "png-sequence", width, height }]
  };
}

function framePixels(sequence, frame) {
  return execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg", [
    "-v", "error", "-i", join(sequence, `frame-${String(frame).padStart(5, "0")}.png`),
    "-pix_fmt", "rgb24", "-f", "rawvideo", "-"
  ]);
}

function pixel(rgb, x, y) {
  return rgb.subarray((y * width + x) * 3, (y * width + x + 1) * 3);
}

test("named hold easing keeps an offset layer stationary through its boundary before linear motion", {
  skip: !existsSync(nativeBinary) || process.platform !== "darwin"
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), "kavio-hold-easing-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const expected = [undefined, undefined, 10, 10, 10, 70, 90, 110, 130];

  for (const backend of ["browser-overlay", "cpu", "metal"]) {
    const result = await renderComposition(fixture(), {
      preset: "frames", outDir: directory, outputName: backend,
      ...(backend === "browser-overlay"
        ? { renderMode: backend }
        : { renderMode: "native", compositor: backend, nativeBinary })
    });
    assert.ok(result.ok, JSON.stringify(result.errors));
    if (backend !== "browser-overlay") assert.equal(result.native.compositor, backend);

    for (const [frame, x] of expected.entries()) {
      const rgb = framePixels(result.outputPath, frame);
      if (x === undefined) {
        assert.deepEqual([...pixel(rgb, 15, 30)], [0, 0, 0], `${backend} inactive frame ${frame}`);
        continue;
      }
      assert.deepEqual([...pixel(rgb, x + 5, 30)], [255, 0, 0], `${backend} frame ${frame} x=${x}`);
      for (const old of [10, 70, 90, 110, 130]) {
        if (old !== x) assert.deepEqual([...pixel(rgb, old + 5, 30)], [0, 0, 0], `${backend} stale x=${old} frame ${frame}`);
      }
    }
  }
});
