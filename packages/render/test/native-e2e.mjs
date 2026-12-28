// Opt-in: requires a built native binary and existing FFmpeg/Chromium. No installs.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, writeFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { compileNativeScene, renderComposition, streamNativeFrames } from "../dist/index.js";

const directory = await mkdtemp(join(tmpdir(), "kavio-native-e2e-"));
const root = resolve(new URL("../../../", import.meta.url).pathname);
const binary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
const ffprobe = process.env.FFPROBE ?? "ffprobe";
const run = (binary, args) => {
  const result = spawnSync(binary, args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  return result.stdout;
};
function fixture() {
  return { version: "0.1", composition: { width: 320, height: 180, fps: 30, durationFrames: 30, background: "#102030" }, assets: {}, layers: [], audio: [], exports: [{ name: "test", format: "mp4", codec: "h264", width: 320, height: 180, crf: 18 }] };
}
const rect = { id: "rect", type: "shape", shape: "rect", fill: "#e05030", startFrame: 0, durationFrames: 30, position: { x: 160, y: 90 }, size: { width: 120, height: 60 }, anchor: "center" };
async function compare(doc, name, minimumSsim = 0.99) {
  const native = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory, outputName: `${name}-native.mp4` });
  assert.equal(native.ok, true, JSON.stringify(native));
  const browser = await renderComposition(doc, { preset: "test", outDir: directory, outputName: `${name}-browser.mp4` });
  assert.equal(browser.ok, true, JSON.stringify(browser));
  const probe = JSON.parse(run(ffprobe, ["-v", "error", "-count_frames", "-select_streams", "v:0", "-show_entries", "stream=width,height,nb_read_frames", "-of", "json", native.outputPath]));
  assert.equal(Number(probe.streams[0].nb_read_frames), 30);
  assert.equal(probe.streams[0].width, 320);
  const metric = spawnSync(ffmpeg, ["-i", browser.outputPath, "-i", native.outputPath, "-lavfi", "ssim", "-f", "null", "-"], { encoding: "utf8" });
  assert.equal(metric.status, 0, metric.stderr);
  const ssim = Number(metric.stderr.match(/All:([\d.]+)/)?.[1]);
  assert.ok(ssim >= minimumSsim, `${name}: SSIM ${ssim} < ${minimumSsim}`);
  assert.equal(native.metadata.tools.chromium.revision, "not-used");
  await writeFile(join(directory, `${name}-result.json`), JSON.stringify({ native, browser, ssim }, null, 2));
  return { native, browser, ssim };
}

test("static rectangle matches browser and composites once", async () => {
  const doc = fixture(); doc.layers.push(rect);
  const { native } = await compare(doc, "rect", 0.999);
  assert.equal(native.native.composites, 1);
  assert.equal(native.native.rasterizations, 1);
});

test("functional RGB and alpha paints match browser output over an opaque background", async () => {
  const doc = fixture();
  doc.composition.background = "rgb(16 32 48)";
  doc.layers.push({ ...rect, fill: "rgb(100% 20% 0% / 50%)", stroke: { width: 4, color: "rgba(0, 204, 255, .75)" } });
  const { browser, native } = await compare(doc, "rgb-paint", 0.995);
  assert.equal(browser.timings.renderMode, "browser-overlay");
  assert.equal(native.native.rasterizations, 1);
});

test("animated translation, rotation, scale and opacity match browser", async () => {
  const doc = fixture();
  doc.layers.push({ ...rect, keyframes: { x: [{ frame: 0, value: 70 }, { frame: 29, value: 240 }], rotation: [{ frame: 0, value: -15 }, { frame: 29, value: 15 }], scale: [{ frame: 0, value: 0.8 }, { frame: 29, value: 1.2 }] }, transitionIn: { type: "fade", durationFrames: 6 } });
  await compare(doc, "motion", 0.98);
});

test("images and a transition-track crossfade use one decoded surface per image", async () => {
  const doc = fixture();
  for (const [id, fill] of [["a", "red"], ["b", "blue"]]) {
    const path = join(directory, `${id}.png`);
    run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=c=${fill}:s=320x180`, "-frames:v", "1", "-update", "1", "-y", path]);
    doc.assets[id] = { type: "image", src: path };
    doc.layers.push({ ...rect, id, type: "image", asset: id, fit: "cover", size: { width: 320, height: 180 }, ...(id === "b" ? { transitionIn: { type: "crossfade", durationFrames: 30 } } : {}) });
  }
  delete doc.layers[1].transitionIn;
  doc.tracks = [{ id: "main", clips: [
    { id: "a-clip", layerId: "a", startFrame: 0, durationFrames: 30 },
    { id: "b-clip", layerId: "b", startFrame: 0, durationFrames: 30, transitionFromPrevious: { presentation: { type: "crossfade" }, timing: { type: "tween", durationFrames: 30, easing: "linear" } } }
  ] }];
  const { native } = await compare(doc, "images", 0.99);
  assert.equal(native.native.rasterizations, 2);
});

test("bundled text is shaped once, remains visible and compares against the same browser font", async () => {
  const doc = fixture();
  doc.assets.font = { type: "font", family: "Inter", src: join(root, "native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf") };
  doc.layers.push({ ...rect, type: "text", text: "Kavio native", size: { width: 280, height: 70 }, style: { fontFamily: "Inter", fontSize: 32, color: "#ffffff", align: "center", lineHeight: 1.2 } });
  const { native } = await compare(doc, "text", 0.95);
  assert.equal(native.native.rasterizations, 1);
  assert.equal(native.native.composites, 1);
  const decoded = spawnSync(ffmpeg, ["-v", "error", "-i", native.outputPath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 1024 * 1024 });
  assert.equal(decoded.status, 0);
  assert.ok(decoded.stdout.filter(v => v > 220).length > 100, "text must not be blank");
});

// Other test workers and live renders can create or remove scenes concurrently.
// Only inspect this test's scratch space, restoring the worker's temp root on failure.
async function isolateSceneTemp(t) {
  const scratch = await mkdtemp(join(directory, "scenes-"));
  const key = process.platform === "win32" ? "TEMP" : "TMPDIR";
  const previous = process.env[key];
  t.after(async () => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    await rm(scratch, { recursive: true, force: true });
  });
  process.env[key] = scratch;
  assert.equal(tmpdir(), scratch);
  return scratch;
}

test("native cancellation and consumer failures stop the producer and clean scene files", async t => {
  const doc = fixture(); doc.composition.durationFrames = 216000; doc.layers.push({ ...rect, durationFrames: 216000 });
  const scene = compileNativeScene(doc);
  const scratch = await isolateSceneTemp(t);
  const controller = new AbortController();
  await assert.rejects(streamNativeFrames({ scene, binary, signal: controller.signal, onChunk: async () => { controller.abort(); } }), e => e.code === "RENDER_CANCELLED");
  await assert.rejects(streamNativeFrames({ scene, binary, onChunk: async () => { throw new Error("consumer closed"); } }), /consumer closed/);
  assert.deepEqual(await readdir(scratch), []);
});

test("native deadline and missing executable return structured errors", async () => {
  const doc = fixture(); doc.composition.durationFrames = 216000;
  const scene = compileNativeScene(doc);
  await assert.rejects(streamNativeFrames({ scene, binary, timeoutMs: 1, onChunk: async () => {} }), e => e.code === "RENDER_TIMEOUT");
  await assert.rejects(streamNativeFrames({ scene, binary: join(directory, "missing"), onChunk: async () => {} }), e => e.code === "BINARY_MISSING");
});

test("native RGB frames preserve the existing audio mix path", async () => {
  const doc = fixture(); doc.layers.push(rect);
  const audio = join(directory, "tone.wav");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-y", audio]);
  doc.assets.tone = { type: "audio", src: audio };
  doc.audio = [{ id: "tone", asset: "tone", role: "music", startFrame: 0, durationFrames: 30, volume: 0.5 }];
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory, outputName: "with-audio.mp4" });
  assert.equal(result.ok, true, JSON.stringify(result));
  const audioSamples = spawnSync(ffmpeg, ["-v", "error", "-i", result.outputPath, "-map", "0:a:0", "-f", "s16le", "-"], { maxBuffer: 1024 * 1024 });
  assert.equal(audioSamples.status, 0);
  assert.ok(audioSamples.stdout.some(v => v !== 0), "mixed tone must remain audible");
});

test("a corrupt image returns a frame failure instead of encoding missing content", async () => {
  const path = join(directory, "corrupt.png"); await writeFile(path, "broken image");
  const doc = fixture(); doc.assets.bad = { type: "image", src: path };
  doc.layers.push({ ...rect, type: "image", asset: "bad", fit: "cover" });
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory, outputName: "bad-image.mp4" });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "RENDER_FRAME_FAILED");
});

test("input image pixel limits apply before downscaling to a small surface", async () => {
  const path = join(directory, "oversized.png");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=c=red:s=4000x2160", "-frames:v", "1", "-update", "1", "-y", path]);
  const doc = fixture(); doc.assets.large = { type: "image", src: path };
  doc.layers.push({ ...rect, type: "image", asset: "large", fit: "cover" });
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory, outputName: "large-image.mp4" });
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].code, "RENDER_FRAME_FAILED");
});

test("a synchronous encoder failure also cancels and cleans the native producer", async t => {
  const scratch = await isolateSceneTemp(t);
  const doc = fixture(); doc.layers.push(rect);
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory,
    ffmpegRunner: { run() { throw new Error("encoder refused synchronously"); } } });
  assert.equal(result.ok, false);
  assert.match(result.errors[0].message, /encoder refused synchronously/);
  assert.deepEqual(await readdir(scratch), []);
});

test.after(() => console.log(`Native integration artifacts: ${directory}`));

test("native decode seeks across a cut, animates PiP above graphics and preserves the explicit soundtrack", async () => {
  const doc = fixture();
  const source = join(directory, "cut.mp4");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=160x90:r=30:d=0.5",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=30:d=1", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1,adelay=500:all=1",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]", "-map", "[v]", "-map", "2:a", "-c:v", "libx264", "-c:a", "aac", source]);
  doc.assets = { base: { type: "video", src: source, trimStartFrames: 2 },
    pip: { type: "video", src: source }, tone: { type: "audio", src: source, trimStartFrames: 5 } };
  doc.audio = [{ id: "tone", asset: "tone", startFrame: 0, durationFrames: 30 }];
  const base = { type: "video", id: "base", asset: "base", offsetFrames: 3, fit: "fill", startFrame: 0,
    durationFrames: 30, size: { width: 320, height: 180 }, anchor: "center", position: { x: 160, y: 90 } };
  doc.layers = [base, { ...rect, fill: "#00ff00" },
    { ...base, id: "pip", asset: "pip", offsetFrames: 0, startFrame: 12, durationFrames: 10,
      size: { width: 40, height: 40 }, keyframes: { x: [{ frame: 0, value: 160 }, { frame: 9, value: 240 }] } }];
  const result = await renderComposition(doc, { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory, outputName: "cut-native.mp4" });
  assert.ok(result.ok, JSON.stringify(result));
  const probe = JSON.parse(run(ffprobe, ["-v", "error", "-count_frames", "-show_entries", "stream=codec_type,duration,nb_read_frames", "-of", "json", result.outputPath]));
  assert.equal(+probe.streams.find(s => s.codec_type === "video").nb_read_frames, 30);
  assert.ok(Math.abs(+probe.streams.find(s => s.codec_type === "audio").duration - 1) < 1 / 30);
  const { stdout, status } = spawnSync(ffmpeg, ["-v", "error", "-i", result.outputPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 6000000 });
  assert.equal(status, 0);
  function primary(frame, x, channel) {
    const index = ((frame * 180 + 90) * 320 + x) * 3;
    const pixel = stdout.subarray(index, index + 3);
    assert.ok(pixel[channel] > 220 && pixel[(channel + 1) % 3] < 30 && pixel[(channel + 2) % 3] < 30, `frame ${frame} x=${x} rgb=${pixel.join(",")}`);
  }
  // The tone and blue picture both begin at source frame 15. Trimming five
  // frames must advance both events equally, even after AAC priming.
  const pcm = spawnSync(ffmpeg, ["-v", "error", "-i", result.outputPath, "-map", "0:a:0", "-ac", "1",
    "-ar", "48000", "-f", "s16le", "-"]);
  assert.equal(pcm.status, 0);
  let sample = 0;
  while (sample * 2 < pcm.stdout.length && Math.abs(pcm.stdout.readInt16LE(sample * 2)) < 800) sample++;
  assert.ok(Math.abs(sample / 48000 - 10 / 30) < 1 / 30, "tone onset must match the blue cut within one frame");
  primary(9, 20, 0);
  primary(10, 20, 2);
  primary(11, 160, 1);
  primary(12, 160, 0);
  primary(21, 160, 1);
  primary(21, 240, 0);
  primary(22, 240, 2);
});

test("karaoke changes glyph colors exactly at word boundaries and clears the cue", async () => {
  const doc = fixture();
  doc.layers = [{ id: "caption", type: "caption", startFrame: 0, durationFrames: 30,
    size: { width: 300, height: 80 }, position: { x: 160, y: 90 }, anchor: "center",
    style: { fontFamily: "Inter", color: "#ffffff", align: "center", fontSize: 36, highlight: { mode: "word", color: "#ff0000" } },
    source: { kind: "inline", cues: [{ startFrame: 2, endFrame: 20, text: "LEFT RIGHT", words: [
      { text: "LEFT", startFrame: 2, endFrame: 10 }, { text: "RIGHT", startFrame: 10, endFrame: 20 }
    ] }] } }];
  const chunks = [];
  await streamNativeFrames({ scene: compileNativeScene(doc), binary, onChunk: async bytes => { chunks.push(bytes); } });
  const rgb = Buffer.concat(chunks);
  const red = frame => {
    const counts = [0, 0];
    for (let i = 0; i < 320 * 180; i++) {
      const index = (frame * 320 * 180 + i) * 3;
      if (rgb[index] > 210 && rgb[index + 1] < 40) counts[Number(i % 320 >= 160)]++;
    }
    return counts;
  };
  assert.deepEqual(red(1), [0, 0]);
  assert.ok(red(2)[0] > 100 && red(9)[1] === 0);
  assert.ok(red(10)[1] > 100 && red(19)[0] < 80);
  assert.deepEqual(red(20), [0, 0]);
  assert.deepEqual(rgb.subarray(0, 320 * 180 * 3), rgb.subarray(20 * 320 * 180 * 3, 21 * 320 * 180 * 3));
});

test("zero playback rate freezes a selected source picture in native and direct exports", async () => {
  const doc = fixture();
  const source = join(directory, "freeze-source.mp4");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=0.5",
    "-f", "lavfi", "-i", "color=blue:s=320x180:r=30:d=0.5", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map", "[v]", "-c:v", "libx264", source]);
  doc.assets.source = { type: "video", src: source, trimStartFrames: 5 };
  doc.layers = [{ id: "freeze", type: "video", asset: "source", offsetFrames: 9, playbackRate: 0,
    startFrame: 0, durationFrames: 30, size: { width: 320, height: 180 }, position: { x: 160, y: 90 }, anchor: "center" }];
  for (const renderMode of ["native", "ffmpeg-direct"]) {
    const result = await renderComposition(doc, { preset: "test", renderMode, nativeBinary: binary, outDir: directory, outputName: `freeze-${renderMode}.mp4` });
    assert.ok(result.ok, JSON.stringify(result));
    const { stdout, status } = spawnSync(ffmpeg, ["-v", "error", "-i", result.outputPath, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    assert.equal(status, 0);
    assert.equal(stdout.length, 90);
    for (let i = 0; i < 90; i += 3) assert.ok(stdout[i] > 220 && stdout[i + 2] < 30, `${renderMode}: frame ${i / 3}`);
  }
});

test("VFR samples hold until the next presentation timestamp and truncated sources fail closed", async () => {
  const doc = fixture();
  const source = join(directory, "vfr.mkv");
  // Select frames 0, 3, 10 and 15 and preserve their original 30 Hz timestamps.
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=64x64:r=30:d=1",
    "-vf", "drawbox=color=blue:t=fill:enable='gte(n,10)',select='eq(n,0)+eq(n,3)+eq(n,10)+eq(n,15)'",
    "-fps_mode", "vfr", "-c:v", "ffv1", source]);
  doc.assets.source = { type: "video", src: source };
  doc.composition.durationFrames = 14;
  doc.layers = [{ type: "video", id: "vfr", asset: "source", startFrame: 0, durationFrames: 14, fit: "fill",
    size: { width: 320, height: 180 }, anchor: "center", position: { x: 160, y: 90 } }];
  const chunks = [];
  await streamNativeFrames({ binary, scene: compileNativeScene(doc), onChunk: async bytes => { chunks.push(bytes); } });
  const rgb = Buffer.concat(chunks);
  assert.ok(rgb[9 * 320 * 180 * 3] > 220);
  assert.ok(rgb[10 * 320 * 180 * 3 + 2] > 220);
  doc.layers[0].offsetFrames = 16;
  await assert.rejects(streamNativeFrames({ binary, scene: compileNativeScene(doc), onChunk: async () => {} }),
    error => error.code === "RENDER_FRAME_FAILED" && /ended before source frame/.test(error.message));
});

test("editing proxies preserve duration and source bytes, limit long edge and refuse overwrites", async () => {
  const { createVideoProxy } = await import("../dist/index.js");
  const { readFile } = await import("node:fs/promises");
  const source = join(directory, "proxy-source.mp4");
  const output = join(directory, "proxy-output.mp4");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=360x640:r=24:d=1",
    "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libx264", "-c:a", "aac", source]);
  const original = await readFile(source);
  const result = await createVideoProxy(source, output, { maxEdge: 320 });
  assert.equal(result.output, output);
  const { streams } = JSON.parse(run(ffprobe, ["-v", "error", "-count_frames", "-show_entries",
    "stream=codec_type,width,height,duration,nb_read_frames", "-of", "json", output]));
  assert.deepEqual([streams[0].width, streams[0].height, +streams[0].nb_read_frames], [180, 320, 24]);
  assert.ok(Math.abs(+streams[1].duration - 1) < 1 / 24, "AAC duration must be within one frame");
  await assert.rejects(createVideoProxy(source, source), /separate MP4/);
  await assert.rejects(createVideoProxy(source, output), e => e.code === "EEXIST");
  assert.deepEqual(await readFile(source), original);
  assert.ok(!(await readdir(directory)).some(name => name.startsWith(".kavio-proxy-")));
});

test("required VideoToolbox decode reframes real H.264 frames and presents reordered VFR clips", {
  skip: process.platform !== "darwin" || process.env.KAVIO_VIDEOTOOLBOX_E2E !== "1"
}, async () => {
  const doc = fixture();
  const path = join(directory, "vt-source.mp4");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=0.5",
    "-f", "lavfi", "-i", "color=blue:s=320x180:r=30:d=0.5", "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0[v]",
    "-map", "[v]", "-c:v", "libx264", "-bf", "0", "-pix_fmt", "yuv420p", path]);
  doc.assets.source = { type: "video", src: path };
  doc.layers = [{ id: "vt", type: "video", asset: "source", fit: "fill", startFrame: 0, durationFrames: 30,
    size: { width: 160, height: 90 }, anchor: "center", position: { x: 80, y: 90 } }];
  const options = { preset: "test", renderMode: "native", nativeBinary: binary, outDir: directory,
    decoder: "videotoolbox", encoder: "videotoolbox", outputName: "vt-roundtrip.mp4" };
  const result = await renderComposition(doc, options);
  assert.ok(result.ok, JSON.stringify(result));
  assert.equal(result.native.videoDecoder, "videotoolbox");
  assert.equal(result.native.fallbackReason, undefined, "explicit hardware decode must report no CPU fallback");
  const { stdout, status } = spawnSync(ffmpeg, ["-v", "error", "-i", result.outputPath, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {maxBuffer: 6000000});
  assert.equal(status, 0);
  assert.equal(stdout.length, 320 * 180 * 30 * 3);
  const pixel = (frame, x, y) => stdout.subarray((frame * 320 * 180 + y * 320 + x) * 3, (frame * 320 * 180 + y * 320 + x + 1) * 3);
  const closeTo = (actual, expected, label) => assert.ok(actual.every((value, index) => Math.abs(value - expected[index]) < 40), `${label}: ${[...actual]}`);
  // The resized layer occupies x=0..159/y=45..134. Its source cut must
  // remain on the source frame clock after CPU reframing.
  closeTo(pixel(14, 80, 90), [255, 0, 0], "last red resized frame");
  closeTo(pixel(15, 80, 90), [0, 0, 255], "first blue resized frame");
  closeTo(pixel(0, 200, 90), [16, 32, 48], "background beside resized layer");

  const reordered = join(directory, "vt-reordered-vfr.mp4");
  // Distinct luma values make temporal swaps visible; selection preserves
  // nonuniform source PTS while B-frames exercise presentation reordering.
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i",
    "nullsrc=s=320x180:r=60:d=1,geq=lum='35+mod(N*71,180)':cb=128:cr=128",
    "-vf", "select='not(mod(n,7))+eq(mod(n,7),3)+eq(n,59)'", "-fps_mode", "passthrough",
    "-c:v", "libx264", "-bf", "3", "-x264-params", "b-adapt=0:scenecut=0", "-pix_fmt", "yuv420p", reordered]);
  const inspected = JSON.parse(run(ffprobe, ["-v", "error", "-select_streams", "v:0",
    "-show_entries", "frame=pts:stream=time_base,has_b_frames", "-of", "json", reordered]));
  const stream = inspected.streams[0];
  assert.ok(stream.has_b_frames > 0, "fixture must contain reordered H.264 frames");
  const [numerator, denominator] = stream.time_base.split("/").map(Number);
  const ticks = inspected.frames.map(frame => (frame.pts - inspected.frames[0].pts) * numerator);
  assert.ok(new Set(ticks.slice(1).map((value, index) => value - ticks[index])).size > 1,
    "fixture must retain variable presentation timestamps");
  const sourceLuma = spawnSync(ffmpeg, ["-v", "error", "-i", reordered, "-vf", "scale=1:1", "-fps_mode", "passthrough", "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
  assert.equal(sourceLuma.status, 0, sourceLuma.stderr.toString());
  assert.equal(sourceLuma.stdout.length, ticks.length);
  doc.assets.source.src = reordered;
  doc.layers[0] = { ...doc.layers[0], size: { width: 320, height: 180 }, anchor: "center", position: { x: 160, y: 90 },
    durationFrames: 18, offsetFrames: 3 };
  doc.composition.durationFrames = 18;
  const priorAsync = process.env.KAVIO_VT_ASYNC;
  try {
    for (const [mode, reverse] of [["sync", false], ["async", false], ["sync", true], ["async", true]]) {
      process.env.KAVIO_VT_ASYNC = mode === "async" ? "1" : "0";
      doc.layers[0].reverse = reverse;
      const hardware = await renderComposition(doc, { ...options, compositor: "cpu", outputName: `vt-reordered-${mode}-${reverse ? "reverse" : "forward"}.mp4` });
      assert.ok(hardware.ok, `${mode} ${reverse ? "reverse" : "forward"}: ${JSON.stringify(hardware.errors)}`);
      assert.equal(hardware.native.videoDecoder, "videotoolbox");
      assert.equal(hardware.native.compositor, "cpu");
      assert.equal(hardware.native.zeroCopyVideo, undefined, "standalone CPU output must not claim zero-copy video");
      assert.equal(hardware.native.fallbackReason, undefined, "required hardware decode must not fall back");
      const output = spawnSync(ffmpeg, ["-v", "error", "-i", hardware.outputPath, "-vf", "scale=1:1", "-pix_fmt", "gray", "-f", "rawvideo", "-"]);
      assert.equal(output.status, 0, output.stderr.toString());
      assert.equal(output.stdout.length, 18, `${mode} ${reverse ? "reverse" : "forward"} frame count`);
      for (let frame = 0; frame < 18; frame++) {
        const grid = 3 + (reverse ? 17 - frame : frame);
        const sourceFrame = ticks.findLastIndex(pts => pts * 30 <= grid * denominator);
        assert.ok(sourceFrame >= 0, `source sample for output frame ${frame}`);
        assert.ok(Math.abs(output.stdout[frame] - sourceLuma.stdout[sourceFrame]) <= 8,
          `${mode} ${reverse ? "reverse" : "forward"} frame ${frame}: expected source ${sourceFrame}`);
      }
    }
  } finally {
    if (priorAsync === undefined) delete process.env.KAVIO_VT_ASYNC;
    else process.env.KAVIO_VT_ASYNC = priorAsync;
  }

  const unsupported = join(directory, "vt-unsupported-mpeg4.mp4");
  run(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", "color=red:s=320x180:r=30:d=1", "-c:v", "mpeg4", unsupported]);
  doc.assets.source.src = unsupported;
  doc.layers[0].reverse = false;
  const rejected = await renderComposition(doc, { ...options, compositor: "cpu", outputName: "vt-unsupported-output.mp4" });
  assert.equal(rejected.ok, false, "required hardware decode must still reject unsupported codecs");
  assert.equal(rejected.native?.videoDecoder, undefined);
  assert.match(rejected.errors[0].message, /H\.264|HEVC|codec|VideoToolbox|hardware/i);
});

test("the first majority-white crossfade frame and mixed tone onset agree on the export clock",async()=>{
  const doc=fixture();
  doc.composition.background="#000";
  for(const [i,id] of ["black","white"].entries()){
    const src=join(directory,"sync-"+id+".mp4");
    run(ffmpeg,["-v","error","-f","lavfi","-i",`color=c=${id}:s=320x180:r=30:d=1`,"-c:v","libx264","-pix_fmt","yuv420p","-y",src]);
    doc.assets[id]={type:"video",src};
    doc.layers.push({id,type:"video",asset:id,size:{width:320,height:180},position:{x:0,y:0},
      startFrame:i*10,durationFrames:20,offsetFrames:3});
  }
  doc.tracks=[{id:"track",clips:doc.layers.map(({id,startFrame,durationFrames},i)=>({
    id:id+"-clip",layerId:id,startFrame,durationFrames,
    ...(i?{transitionFromPrevious:{presentation:{type:"crossfade"},timing:{type:"tween",durationFrames:10,easing:"linear"}}}:{})
  }))}];
  const tone=join(directory,"sync-tone.wav");
  run(ffmpeg,["-v","error","-f","lavfi","-i","sine=frequency=960:sample_rate=48000:duration=1","-y",tone]);
  doc.assets.tone={type:"audio",src:tone};
  doc.audio=[{id:"sync-tone",asset:"tone",startFrame:15,durationFrames:15}];
  const result=await renderComposition(doc,{preset:"test",renderMode:"native",nativeBinary:binary,outDir:directory,outputName:"track-sync.mp4"});
  assert.ok(result.ok,JSON.stringify(result.errors));
  const decode=(args)=>{
    const converted=spawnSync(ffmpeg,["-v","error","-i",result.outputPath,...args,"-"]);
    assert.equal(converted.status,0,converted.stderr.toString());
    return converted.stdout;
  };
  const gray=decode(["-map","0:v:0","-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo"]);
  assert.equal(gray.length,30);
  const visible=gray.findIndex(value=>value>=128);
  assert.equal(visible,15,JSON.stringify([...gray]));
  const pcm=decode(["-map","0:a:0","-ac","1","-ar","48000","-f","s16le"]);
  let onset=0;
  while(onset*2<pcm.length && Math.abs(pcm.readInt16LE(2*onset))<1000) onset++;
  assert.ok(Math.abs(onset-visible*1600)<=48,`audio onset sample ${onset}, visual frame ${visible}`);
});

test("direct FFmpeg RGB paints match equivalent hex over all decoded frames", async () => {
  const versions = [];
  for (const css of [true,false]) {
    const doc = fixture();
    doc.composition.background = css ? "rgb(16 32 48)" : "#102030";
    doc.layers.push({ ...rect, fill: css ? "rgba(255, 51, 0, 0.5)" : "#ff330080",
      stroke: { width: 4, color: css ? "rgb(0 204 255 / 75%)" : "#00ccffbf" } });
    const output = await renderComposition(doc, { preset:"test", renderMode:"ffmpeg-direct",
      outputName:css ? "rgb-direct.mp4" : "hex-direct.mp4", outDir:directory });
    assert.ok(output.ok,JSON.stringify(output.errors));
    assert.equal(output.timings.renderMode,"ffmpeg-direct");
    versions.push(run(ffmpeg,["-v","error","-i",output.outputPath,"-map","0:v","-f","framemd5","-"]));
  }
  assert.equal(versions[0].split("\n").filter(line=>line.startsWith("0,")).length,30);
  assert.equal(versions[0],versions[1]);
});

test("shared RGB tint coefficients match the browser SVG filter", async () => {
  const doc = fixture();
  doc.layers.push({ ...rect, effects:[{type:"tint",color:"rgb(0 255 255 / 50%)"}] });
  const { browser } = await compare(doc, "rgb-tint", 0.995);
  assert.equal(browser.timings.renderMode, "browser-overlay");
});
