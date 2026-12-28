import assert from "node:assert/strict";
import test from "node:test";

import { assembleRenderCommand, getHardwareEncoderSupport, renderComposition } from "../dist/index.js";

const view = {
  version: "0.1",
  composition: { width: 320, height: 180, fps: 30, durationFrames: 30, background: "#102030" },
  assets: {},
  layers: [],
  audio: [],
  exports: [{ name: "hardware", format: "mp4", codec: "h264", width: 320, height: 180 }]
};

test("VideoToolbox command is explicit and cannot use a software fallback", () => {
  const command = assembleRenderCommand({ view, preset: view.exports[0], encoder: "videotoolbox", outputPath: "hardware.mp4" });
  assert.deepEqual(command.slice(command.indexOf("-c:v"), command.indexOf("-pix_fmt")), [
    "-c:v", "h264_videotoolbox", "-allow_sw", "0", "-b:v", "8M"
  ]);
  assert.ok(!command.includes("libx264"));
  assert.ok(!command.includes("-crf"));
});

test("VideoToolbox preflight rejects unsupported platform and codec", () => {
  assert.equal(getHardwareEncoderSupport("software", "h264", "darwin").ok, false);
  assert.equal(getHardwareEncoderSupport("gpu", "h264", "darwin").ok, false);
  assert.equal(getHardwareEncoderSupport("videotoolbox", "h264", "linux").ok, false);
  assert.equal(getHardwareEncoderSupport("videotoolbox", "vp9", "darwin").ok, false);
  assert.equal(getHardwareEncoderSupport("videotoolbox", "h264", "darwin").ok, true);
});

test("public JavaScript APIs reject unknown encoders before rendering", async () => {
  assert.throws(
    () => assembleRenderCommand({ view, preset: view.exports[0], encoder: /** @type {any} */ ("gpu") }),
    /Unknown Kavio video encoder: gpu/
  );
  const result = await renderComposition(view, { preset: "hardware", encoder: /** @type {any} */ ("gpu") });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /Unknown Kavio video encoder: gpu/);
});

test("HEVC hardware mode uses the requested bitrate and forbids software", () => {
  const preset = { ...view.exports[0], codec: "hevc", bitrate: "3M" };
  assert.deepEqual(getHardwareEncoderSupport("videotoolbox", "hevc", "darwin"),
    { ok: true, ffmpegEncoder: "hevc_videotoolbox" });
  const command = assembleRenderCommand({ view, preset, encoder: "videotoolbox", outputPath: "test.mp4" });
  assert.deepEqual(command.slice(command.indexOf("-c:v"), command.indexOf("-pix_fmt")),
    ["-c:v", "hevc_videotoolbox", "-allow_sw", "0", "-b:v", "3M"]);
});

test("explicit hardware decoding cannot fall back to another backend or a graphics-only export", async () => {
  for (const [decoder, renderMode] of [["videotoolbox", "browser-overlay"], ["videotoolbox", "native"], ["invalid", "native"]]) {
    const result = await renderComposition(view, { preset: "hardware", renderMode, decoder });
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].path, "decoder");
  }
});
