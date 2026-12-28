import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { compileNativeScene, streamNativeFrames } from "../dist/index.js";

const root = resolve(new URL("../../../", import.meta.url).pathname);
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
// Small enough for a quick raw-frame comparison, but within the dimensions
// accepted by macOS hardware H.264 decoders.
const size = { width: 160, height: 90 };
const frameBytes = size.width * size.height * 3;
const hardware = process.platform === "darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E === "1";

function runFfmpeg(...args) {
  return execFileSync(ffmpeg, ["-nostdin", "-v", "error", "-y", ...args], { maxBuffer: 8 * 1024 * 1024 });
}

function fixture(sourceA, sourceB, tracks) {
  const first = {
    id: "first", type: "video", asset: "first", fit: "fill", startFrame: 0, durationFrames: 8,
    offsetFrames: 1, position: { x: 80, y: 45 }, size, anchor: "center"
  };
  const second = {
    id: "second", type: "video", asset: "second", fit: "fill", startFrame: 4, durationFrames: 8,
    offsetFrames: 2, position: { x: 80, y: 45 }, size, anchor: "center"
  };
  const transition = { type: "crossfade", durationFrames: 4, easing: "linear" };
  return {
    version: "0.1",
    composition: { ...size, fps: 12, durationFrames: 12, background: "#000000" },
    assets: { first: { type: "video", src: sourceA }, second: { type: "video", src: sourceB } },
    layers: tracks
      ? [first, second]
      : [{ ...first, transitionOut: transition }, { ...second, transitionIn: transition }],
    ...(tracks ? {
      tracks: [{ id: "video-track", clips: [
        { id: "first-clip", layerId: "first", startFrame: 0, durationFrames: 8 },
        { id: "second-clip", layerId: "second", startFrame: 4, durationFrames: 8,
          transitionFromPrevious: {
            presentation: { type: "crossfade" },
            timing: { type: "tween", durationFrames: 4, easing: "linear" }
          } }
      ] }]
    } : {}),
    exports: [{ name: "test", format: "mp4", ...size, fps: 12 }]
  };
}

async function render(doc, options) {
  const chunks = [];
  const result = await streamNativeFrames({
    scene: compileNativeScene(doc), binary: nativeBinary, ...options,
    onChunk: async chunk => chunks.push(chunk)
  });
  const rgb = Buffer.concat(chunks);
  assert.equal(rgb.length, frameBytes * 12, "native stream must produce every requested output frame");
  return { rgb, result };
}

function pixel(rgb, frame) {
  const offset = frame * frameBytes + ((size.height >> 1) * size.width + (size.width >> 1)) * 3;
  return [...rgb.subarray(offset, offset + 3)];
}

function close(actual, expected, label, tolerance = 38) {
  assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) <= tolerance),
    `${label}: expected ${expected.join(",")}, got ${actual.join(",")}`);
}

function nearFrames(actual, expected, label, peak = 8, mean = 1.5) {
  assert.equal(actual.length, expected.length, `${label}: byte length`);
  let total = 0;
  let largest = 0;
  for (let index = 0; index < actual.length; index += 1) {
    const difference = Math.abs(actual[index] - expected[index]);
    total += difference;
    largest = Math.max(largest, difference);
  }
  assert.ok(largest <= peak, `${label}: peak RGB difference ${largest}`);
  assert.ok(total / actual.length <= mean, `${label}: mean RGB difference ${total / actual.length}`);
}

async function videoFixtures(t) {
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-video-track-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const first = join(directory, "first.mp4");
  const second = join(directory, "second.mp4");
  try {
    // Both clips change while their track offset is active. The endpoint
    // samples below catch an accidental clip-clock reset or stale decoder
    // surface, rather than only testing two static solid colors.
    runFfmpeg("-f", "lavfi", "-i", "color=c=red:s=160x90:r=12:d=1,drawbox=x=0:y=0:w=160:h=90:color=lime:t=fill:enable='gte(n,3)'",
      "-frames:v", "12", "-c:v", "libx264", "-profile:v", "baseline", "-bf", "0", "-g", "1", "-pix_fmt", "yuv420p", first);
    runFfmpeg("-f", "lavfi", "-i", "color=c=blue:s=160x90:r=12:d=1,drawbox=x=0:y=0:w=160:h=90:color=yellow:t=fill:enable='gte(n,4)'",
      "-frames:v", "12", "-c:v", "libx264", "-profile:v", "baseline", "-bf", "0", "-g", "1", "-pix_fmt", "yuv420p", second);
  } catch (error) {
    t.skip(`FFmpeg video fixtures unavailable: ${error.message}`);
    return null;
  }
  return { first, second };
}

test("overlapping video track crossfade matches equivalent native layer transitions", async t => {
  if (!existsSync(nativeBinary)) return t.skip("native renderer is not built");
  const sources = await videoFixtures(t);
  if (!sources) return;
  const tracked = fixture(sources.first, sources.second, true);
  const layered = fixture(sources.first, sources.second, false);
  const fromTrack = await render(tracked, { compositor: "cpu", decoder: "software" });
  const fromLayers = await render(layered, { compositor: "cpu", decoder: "software" });
  assert.equal(fromTrack.result.native.videoDecoder, "software");
  nearFrames(fromTrack.rgb, fromLayers.rgb, "software track/layer crossfade", 0, 0);

  // Clip A starts at decoded source frame 1 and changes on source frame 3;
  // clip B starts at source frame 2 and is fully visible on overlap frame 7.
  close(pixel(fromTrack.rgb, 0), [255, 0, 0], "first clip offset frame");
  close(pixel(fromTrack.rgb, 2), [0, 255, 0], "first clip time-varying offset frame");
  close(pixel(fromTrack.rgb, 4), [0, 255, 0], "crossfade first endpoint");
  close(pixel(fromTrack.rgb, 7), [255, 255, 0], "crossfade second endpoint with second offset");
  assert.notDeepEqual(pixel(fromTrack.rgb, 5), pixel(fromTrack.rgb, 4), "overlap must blend changing sources");
});

test("Metal VideoToolbox video-track crossfade keeps track timing and layer parity", { skip: !hardware }, async t => {
  const helper = join(resolve(nativeBinary, ".."), "kavio-metal");
  if (!existsSync(nativeBinary) || !existsSync(helper)) return t.skip("native Metal helper is not built");
  const sources = await videoFixtures(t);
  if (!sources) return;
  const tracked = await render(fixture(sources.first, sources.second, true), {
    compositor: "metal", decoder: "videotoolbox"
  });
  const layered = await render(fixture(sources.first, sources.second, false), {
    compositor: "metal", decoder: "videotoolbox"
  });
  assert.equal(tracked.result.native.videoDecoder, "videotoolbox");
  assert.equal(tracked.result.native.compositor, "metal");
  nearFrames(tracked.rgb, layered.rgb, "Metal VideoToolbox track/layer crossfade", 3, 0.4);
  close(pixel(tracked.rgb, 0), [255, 0, 0], "hardware first clip offset frame");
  close(pixel(tracked.rgb, 2), [0, 255, 0], "hardware first changing source frame");
  close(pixel(tracked.rgb, 7), [255, 255, 0], "hardware second clip offset frame");
});
