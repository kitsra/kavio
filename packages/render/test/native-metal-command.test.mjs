import assert from "node:assert/strict";
import test from "node:test";

import { assembleRenderCommand } from "../dist/index.js";

const view = {
  version: "0.1",
  composition: { width: 320, height: 180, fps: 30, durationFrames: 30, background: "#102030" },
  assets: {}, layers: [], audio: [],
  exports: [{ name: "metal", format: "mp4", codec: "h264", width: 320, height: 180 }]
};

test("shared native video is stream-copied while retaining Kavio silence audio", () => {
  const args = assembleRenderCommand({ view, preset: view.exports[0], preencodedVideoPath: "/private/metal-video.mp4", outputPath: "out.mp4" });
  assert.deepEqual(args.slice(0, 3), ["-y", "-i", "/private/metal-video.mp4"]);
  assert.deepEqual(args.slice(args.indexOf("-map"), args.indexOf("-c:v") + 2), ["-map", "0:v:0", "-map", "[audio_out]", "-c:v", "copy"]);
  assert.equal(args[args.indexOf("-c:a") + 1], "aac");
  assert.ok(args.includes("anullsrc=channel_layout=stereo:sample_rate=48000"));
  assert.ok(!args.includes("-crf"));
  assert.equal(args.at(-1), "out.mp4");
});

test("regular native RGB commands retain VideoToolbox encoding", () => {
  const args = assembleRenderCommand({ view, preset: view.exports[0], frameFormat: "rgb24", outputPath: "out.mp4", encoder: "videotoolbox" });
  assert.equal(args[args.indexOf("-c:v") + 1], "h264_videotoolbox");
  assert.ok(args.includes("-allow_sw"));
  assert.ok(args.includes("-pix_fmt"));
});
