// macOS hardware integration coverage for the bounded shared-surface loop path.
// It deliberately uses only the public render API: legacy decode helpers would
// be able to pass while the Metal/VideoToolbox transport is disconnected.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFile, mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import test from "node:test";
import {renderComposition} from "../dist/index.js";

const enabled = process.platform === "darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E === "1";
const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const native = process.env.KAVIO_NATIVE_BINARY
  ?? fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url));
const width = 160;
const height = 90;

function ff(...args) {
  return execFileSync(ffmpeg, ["-nostdin", "-v", "error", ...args], {maxBuffer: 16 * 1024 * 1024});
}

function loopDocument(source) {
  const asset = {type: "video", src: source, trimStartFrames: 2, trimEndFrames: 9, loop: true};
  return {
    version: "0.1",
    composition: {width, height, fps: 30, durationFrames: 12, background: "#000000"},
    assets: {take: asset},
    layers: [
      {
        id: "base", type: "video", asset: "take", fit: "fill", anchor: "center",
        position: {x: width / 2, y: height / 2}, size: {width, height},
        startFrame: 0, durationFrames: 12, offsetFrames: 1, playbackRate: 1.5
      },
      {
        id: "inset", type: "video", asset: "take", fit: "fill", anchor: "top-left",
        position: {x: 8, y: 8}, size: {width: 48, height: 28},
        startFrame: 0, durationFrames: 12, offsetFrames: 2, playbackRate: 2
      }
    ],
    audio: [],
    exports: [{name: "loop", format: "mp4", codec: "h264", width, height, fps: 30, crf: 12}]
  };
}

function expectedSourceFrame(start, span, rate, frame) {
  return start + (Math.floor(frame * rate) % span);
}

function render(doc, directory, outputName) {
  return renderComposition(doc, {
    preset: "loop",
    renderMode: "native",
    compositor: "metal",
    decoder: "videotoolbox",
    encoder: "videotoolbox",
    nativeBinary: join(directory,"kavio-native"),
    outDir: directory,
    outputName
  });
}

function failureDetail(result) {
  return JSON.stringify(result.errors ?? result);
}

test("explicit zero-copy loops retain shared surfaces, offsets and independent layer clocks", {skip: !enabled}, async t => {
  const directory = await mkdtemp(join(tmpdir(), "kavio-zero-copy-loop-"));
  const priorZeroCopy = process.env.KAVIO_ZERO_COPY;
  t.after(async () => {
    if (priorZeroCopy === undefined) delete process.env.KAVIO_ZERO_COPY;
    else process.env.KAVIO_ZERO_COPY = priorZeroCopy;
    await rm(directory, {recursive: true, force: true});
  });
  process.env.KAVIO_ZERO_COPY = "1";

  await copyFile(native,join(directory,"kavio-native"));
  for (const name of ["kavio-metal","composite.metal"])
    await copyFile(join(dirname(native),name),join(directory,name));
  const source = join(directory, "source.mp4");
  // B pictures exercise presentation-order selection. The per-frame luma ramp
  // makes offset, rate and wrap errors observable without relying on encoder
  // packet order.
  ff(
    "-f", "lavfi", "-i", "nullsrc=s=160x90:r=30,geq=lum='30+12*N':cb=128:cr=128",
    "-frames:v", "14", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "14",
    "-bf", "3", "-x264-params", "b-adapt=0:scenecut=0", source
  );
  const sourceLuma = ff("-i", source, "-vf", "extractplanes=y,crop=1:1:0:0", "-f", "rawvideo", "-");
  assert.equal(sourceLuma.length, 14, "fixture has one reference luma value per source frame");

  const result = await render(loopDocument(source), directory, "loop.mp4");
  assert.equal(result.ok, true, failureDetail(result));
  assert.equal(result.native.videoDecoder, "videotoolbox");
  assert.equal(result.native.compositor, "metal");
  assert.equal(result.native.transfer, "shared-video");
  assert.equal(result.native.zeroCopyVideo, true);

  const output = ff("-i", result.outputPath, "-vf", "extractplanes=y", "-f", "rawvideo", "-");
  assert.equal(output.length, 12 * width * height);
  const sample = (frame, x, y) => output[(frame * width * height) + y * width + x];
  const assertSource = (actual, sourceFrame, label) => {
    const expected = sourceLuma[sourceFrame];
    assert.ok(Math.abs(actual - expected) <= 5, `${label}: expected source ${sourceFrame} Y=${expected}, got ${actual}`);
  };
  for (let frame = 0; frame < 12; frame++) {
    // asset trim start + layer offset produces the effective source origin.
    assertSource(sample(frame, 120, 70), expectedSourceFrame(3, 6, 1.5, frame), `base frame ${frame}`);
    assertSource(sample(frame, 32, 22), expectedSourceFrame(4, 5, 2, frame), `inset frame ${frame}`);
  }

  // Both independent clocks must wrap rather than freezing at the source end.
  assert.equal(sample(0, 120, 70), sample(4, 120, 70));
  assert.equal(sample(0, 32, 22), sample(5, 32, 22));

  const reverse = loopDocument(source);
  reverse.layers[0].reverse = true;
  const reverseResult = await render(reverse, directory, "reverse.mp4");
  assert.equal(reverseResult.ok, false, "explicit zero-copy reverse loops must fail closed");
  assert.ok(failureDetail(reverseResult).length > 2);

  const untrimmed = loopDocument(source);
  untrimmed.assets.take = {type: "video", src: source, loop: true};
  for(const layer of untrimmed.layers) delete layer.offsetFrames;
  const untrimmedResult = await render(untrimmed, directory, "untrimmed.mp4");
  assert.equal(untrimmedResult.ok, false, "explicit zero-copy whole-file loops must fail closed");
  assert.match(failureDetail(untrimmedResult),/trimEndFrames/);

  const tooLong = loopDocument(source);
  const longSource = join(directory, "long-source.mp4");
  ff(
    "-f", "lavfi", "-i", "color=gray:s=160x90:r=30:d=4.2",
    "-frames:v", "126", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-g", "1",
    "-keyint_min", "1", "-bf", "0", "-x264-params", "scenecut=0:open_gop=0", longSource
  );
  tooLong.assets.take = {type: "video", src: longSource, trimStartFrames: 0, trimEndFrames: 123, loop: true};
  const tooLongResult = await render(tooLong, directory, "long.mp4");
  assert.equal(tooLongResult.ok, false, "zero-copy loop intervals over 120 frames must fail closed");
  assert.match(failureDetail(tooLongResult),/120/);

  // Nine 1080p BGRA frames fit individually. Two such caches exceed
  // 128 MiB even when the output boxes are small.
  const large = join(directory,"large.mp4");
  ff("-f","lavfi","-i","color=gray:s=1920x1080:r=30","-frames:v","9","-c:v","libx264","-bf","0",large);
  const oversized = loopDocument(large);
  oversized.assets.take.trimStartFrames=0;
  for(const layer of oversized.layers) Object.assign(layer,{offsetFrames:0,playbackRate:1});
  const oversizedResult = await render(oversized, directory, "oversized.mp4");
  assert.equal(oversizedResult.ok,false);
  assert.match(failureDetail(oversizedResult),/loop cache.*128 MiB/i);
});
