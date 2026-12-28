// Local, serial native media benchmark. No downloads or transcription required.
import {avcPictureDigest,observePackets,requireRepeatable} from "./encoder-observation.mjs";
import {videoPackets} from "./packet-comparison.mjs";
import {retainDistinctVideo} from "./retained-output.mjs";
import {resolveNativeBinary} from "../packages/render/dist/native-stream.js";
import {fileSha256,fixtureDigest, mediaRegression, hashEncoderInput, observeYuv, yuvDigest} from "./media-regression.mjs";
import {beginIsolationCheck} from "./benchmark-isolation.mjs";
import {decodedVideoStats} from "./decoded-video-stats.mjs";
import assert from "node:assert/strict";
import { sampleResources, sampleGpu } from "./benchmark-resources.mjs";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { dirname, join, resolve } from "node:path";
import { renderComposition, createFfmpegRunner } from "../packages/render/dist/index.js";

const args = new Map(process.argv.slice(2).map(arg => arg.split("=")));
const strictRepeat = args.has("--verify-repeatability");
if (strictRepeat) assert.ok(args.has("--check-isolation") && args.has("--hash-yuv") && !args.has("--compare-prefetch"),
  "--verify-repeatability requires --check-isolation, --hash-yuv and a single decoder");
const retainDistinct = args.has("--retain-distinct");
assert.ok(!retainDistinct || !args.has("--retain-all"),"Choose either --retain-distinct or --retain-all.");
const nativeBinary = resolveNativeBinary();
const nativeBinarySha256 = await fileSha256(nativeBinary);
const reference = args.has("--baseline") ? JSON.parse(await readFile(resolve(args.get("--baseline")),"utf8")) : undefined;
const height = Number(args.get("--height") ?? 1080);
const fps = Number(args.get("--fps") ?? 30);
const seconds = Number(args.get("--seconds") ?? 10);
const pip = args.has("--pip");
const reverse = args.has("--reverse");
const loopFrames = Number(args.get("--loop-frames") ?? 0);
if (args.has("--loop-frames")) assert.ok(Number.isSafeInteger(loopFrames) && loopFrames > 0 && loopFrames < fps*seconds,
  "Choose a positive --loop-frames shorter than the export");
const encoder = args.get("--encoder") ?? "software";
const decoder = args.get("--decoder") ?? "software";
assert.ok(["software", "software-prefetch", "videotoolbox"].includes(decoder));
if ((reverse || loopFrames) && !pip && (decoder === "software-prefetch" || args.has("--compare-prefetch") || process.env.KAVIO_SOFTWARE_PREFETCH==="1"))
  throw new Error("Buffered video prefetch comparison requires --pip for a forward layer.");
if (decoder === "videotoolbox" && (args.has("--compare-prefetch") || process.env.KAVIO_SOFTWARE_PREFETCH==="1"))
  throw new Error("VideoToolbox cannot be combined with software prefetch.");
const helper = decoder === "videotoolbox"
  ? (process.env.KAVIO_VT_ASYNC==="1" ? "kavio-vt-async" : "kavio-vt-decode") : undefined;
const helperPath = helper && join(dirname(nativeBinary),helper);
const decoderHelperSha256 = helperPath && await fileSha256(helperPath);
async function verifyTools() {
  assert.equal(await fileSha256(nativeBinary), nativeBinarySha256, "Native binary changed during benchmark");
  if (helperPath) assert.equal(await fileSha256(helperPath),decoderHelperSha256,"VideoToolbox helper changed during benchmark");
}
const matched = decoder === "videotoolbox" || args.has("--matched-input");
const bframes = args.has("--bframes");
assert.ok(!bframes || (matched && !args.has("--source")), "--bframes requires a generated matched input");
const codecOptions = bframes ? ["-bf", "3", "-x264-params", "b-adapt=0:scenecut=0",
  "-pix_fmt","yuv420p","-colorspace","bt709","-color_primaries","bt709","-color_trc","bt709"] : matched ? ["-bf", "0"] : [];
assert.ok([720, 1080, 2160].includes(height) && [24, 30, 60].includes(fps));
assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 1800);
assert.ok(["software", "videotoolbox"].includes(encoder));
const width = height * 16 / 9;
const durationFrames = fps * seconds;
const outDir = resolve(process.env.KAVIO_BENCHMARK_OUT ?? ".cache/video-benchmark", `${height}p${fps}-${seconds}s-${pip ? "pip" : "single"}${reverse ? "-reverse" : ""}${bframes ? "-bframes" : ""}${loopFrames ? "-loop"+loopFrames : ""}-${encoder}${matched ? "-matched-" + decoder : ""}`);
await mkdir(outDir, { recursive: true });
const run = (binary, args) => execFileSync(binary, args, { encoding: "utf8" });
const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const source = args.has("--source") ? resolve(args.get("--source")) : join(outDir, "source.mp4");
if (!args.has("--source")) {
  run(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", `testsrc2=s=${matched ? width + "x" + height : "640x360"}:r=${fps}:d=${seconds}`,
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${seconds}`,
    "-c:v", "libx264", ...codecOptions, "-threads", "4", "-preset", "veryfast", "-b:v", "1M", "-c:a", "aac", "-y", source]);
}
if (bframes) {
  const delay = run(process.env.KAVIO_FFPROBE_PATH ?? "ffprobe", ["-v","error","-select_streams","v:0",
    "-show_entries","stream=has_b_frames","-of","csv=p=0",source]);
  assert.ok(Number(delay)>0,"Fixture encoder did not produce reordered H.264");
}
const assets = { source: { type: "video", src: source }, sound: { type: "audio", src: source } };
if (loopFrames) Object.assign(assets.source,{loop:true,trimEndFrames:loopFrames});
const base = { type: "video", id: "base", asset: "source", startFrame: 0, durationFrames,
  position: { x: width / 2, y: height / 2 }, anchor: "center", size: { width, height }, fit: "cover" };
const layers = [base];
if (pip) {
  const inset = join(outDir, "inset.mp4");
  run(ffmpeg, ["-nostdin", "-v", "error", "-f", "lavfi", "-i", `smptebars=s=${matched ? width / 4 + "x" + height / 4 : "320x180"}:r=${fps}:d=${seconds}`,
    "-c:v", "libx264", ...codecOptions, "-threads", "2", "-y", inset]);
  assets.inset = { type: "video", src: inset };
  layers.push({ ...base, id: "inset", asset: "inset", size: { width: width / 4, height: height / 4 },
    position: { x: width / 4, y: height / 4 }, keyframes: { x: [{ frame: 0, value: width / 4 }, { frame: durationFrames - 1, value: width * 0.75 }] } });
}
// Reverse the main picture only. Captions, sound and the optional inset retain program time.
if (reverse) base.reverse = true;
const cues = Array.from({ length: seconds }, (_, i) => {
  const startFrame = i * fps;
  const words = ["Local", "frame", String(startFrame)].map((text, j) => ({ text,
    startFrame: startFrame + Math.floor(j * fps / 3), endFrame: startFrame + Math.floor((j + 1) * fps / 3) }));
  return { startFrame, endFrame: startFrame + fps, text: words.map(w => w.text).join(" "), words };
});
layers.push({ type: "caption", id: "words", startFrame: 0, durationFrames, anchor: "center",
  size: { width, height: Math.round(height / 6) }, position: { x: width / 2, y: Math.round(height * 0.85) },
  source: { kind: "inline", cues }, style: { fontFamily: "Inter", fontSize: Math.round(height / 18), align: "center",
    color: "#ffffff", highlight: { mode: "word", color: "#ffcd00" } } });
const doc = { version: "0.1", composition: { width, height, durationFrames, fps, background: "#111111" }, assets, layers,
  audio: [{ id: "sound", asset: "sound", startFrame: 0, durationFrames }],
  exports: [{ name: "video", format: "mp4", codec: "h264", width, height, bitrate: height === 2160 ? "32M" : "8M" }] };
await writeFile(join(outDir, "composition.json"), JSON.stringify(doc, null, 2));
const fixtureSha256 = await fixtureDigest(doc);
const comparePrefetch = args.has("--compare-prefetch");
if (reference && comparePrefetch) throw new Error("Use one decoder profile with --baseline.");
const retainAll = args.has("--retain-all");
if (comparePrefetch) assert.equal(decoder,"software","Prefetch comparison needs software decoding");
const isolated = args.has("--check-isolation");
const hashYuv = args.has("--hash-yuv");
const hashNative = hashYuv || args.has("--hash-native");
const observationDir = hashYuv ? await mkdtemp(join(outDir,"yuv-")) : undefined;
let packetReference;
const rows = [], exclusions = [];
const warmupHashes = new Map();
for (let round = 0; round < 4; round++) {
  const pending = comparePrefetch ? (round % 2 ? [true,false] : [false,true]) : [decoder === "software-prefetch" || process.env.KAVIO_SOFTWARE_PREFETCH==="1"];
  while (pending.length) {
  const prefetch = pending.shift();
  const selectedDecoder = prefetch ? "software-prefetch" : decoder;
  if (comparePrefetch) process.env.KAVIO_SOFTWARE_PREFETCH = "0";
  await verifyTools();
  const finishMonitor = isolated ? await beginIsolationCheck() : undefined;
  const finishGpu = sampleGpu(args.has("--sample-gpu"));
  const finishResources = sampleResources(args.has("--sample-resources"),nativeBinary);
  let resources, interference;
  const sidecar = hashYuv ? join(observationDir, `frames-${round}-${selectedDecoder}-${exclusions.length}.sha256`) : undefined;
  const observer = hashNative ? hashEncoderInput(hashYuv ? observeYuv(createFfmpegRunner(),sidecar) : createFfmpegRunner(),width*height*3*durationFrames) : undefined;
  const start = performance.now();
  const outputName = retainAll ? `video-${round}-${selectedDecoder}.mp4` : "video.mp4";
  const result = await renderComposition(doc, { ...(observer && {ffmpegRunner:observer.runner}), preset: "video", renderMode: "native", encoder, decoder: selectedDecoder, outDir, outputName, nativeTimeoutMs: Math.max(120000, seconds * 4000) }).finally(() => { resources = {...finishResources(), ...finishGpu()}; interference = finishMonitor?.() ?? []; });
  const wall = (performance.now() - start) / 1000;
  assert.ok(result.ok, JSON.stringify(result.errors));
  assert.equal(result.native.videoDecoder, selectedDecoder);
  if (interference.length) {
    exclusions.push({round,selectedDecoder,wall,interference,...resources});
    await writeFile(join(outDir,"excluded.json"),JSON.stringify(exclusions,null,2));
    if (exclusions.length > 10) throw new Error("Too many competing jobs. See excluded.json.");
    pending.unshift(prefetch);
    console.warn("Retrying overlapped sample",round,selectedDecoder,interference);
    continue;
  }
  const { streams } = JSON.parse(run(process.env.KAVIO_FFPROBE_PATH ?? "ffprobe", ["-v", "error", "-show_entries",
    "stream=codec_type,width,height,duration,bit_rate,start_time", "-of", "json", result.outputPath]));
  const audio = streams.find(s => s.codec_type === "audio");
  const video = streams.find(s => s.codec_type === "video");
  const {decodedHash,decodedFrames} = decodedVideoStats(result.outputPath,ffmpeg);
  assert.deepEqual([video.width, video.height, decodedFrames], [width, height, durationFrames]);
  const startDeltaMs = (+video.start_time - +audio.start_time) * 1000;
  assert.ok(Math.abs(startDeltaMs) <= 1000 / fps);
  const durationDriftMs = (+video.duration - +audio.duration) * 1000;
  assert.ok(Math.abs(durationDriftMs) <= 1000 / fps);
  if (comparePrefetch && rows.at(-1)?.round === round) assert.equal(decodedHash, rows.at(-1).decodedHash, "Decoded video changed with prefetch");
  let yuv;
  if (hashYuv) {
    const {frameHashes,...stats} = yuvDigest(await readFile(sidecar,"utf8"),width,height,durationFrames,fps,warmupHashes.get(selectedDecoder));
    if (round === 0) warmupHashes.set(selectedDecoder,frameHashes);
    yuv=stats;
  }
  const row = { round, prefetch, decodedHash, ...yuv, ...(observer && observer.finish()), ...(retainAll && {outputName}),
    ...resources, warmup: round === 0, wall, fps: durationFrames / wall, startDeltaMs, durationDriftMs, decodedFrames,
    bytes: (await stat(result.outputPath)).size, videoBitrate: +video.bit_rate, timings: result.timings, native: result.native };
  if (strictRepeat) {
    const current = videoPackets(result.outputPath);
    row.avcPictureSha256 = avcPictureDigest(result.outputPath);
    packetReference ??= current;
    Object.assign(row, observePackets(packetReference,current,durationFrames));
  }
  if (retainDistinct) row.outputName = await retainDistinctVideo(outDir, rows, row);
  rows.push(row);
  await writeFile(join(outDir,"progress.json"),JSON.stringify({rows,exclusions},null,2));
  console.log(JSON.stringify(row));
  }
}
function stats(prefetch) {
  const values = rows.filter(r=>!r.warmup && r.prefetch===prefetch);
  const times = values.map(row=>row.wall).sort((a,b)=>a-b);
  const median = times[1];
  return {prefetch,...(hashYuv && {identicalYuvFrames:new Set(values.map(row=>row.yuvFrameHashesSha256)).size===1}),...(hashNative && {identicalNativeFrames:new Set(values.map(row=>row.nativeRgbSha256)).size===1}),identicalDecodedFrames:new Set(values.map(row=>row.decodedHash)).size===1,median,mad:times.map(t=>Math.abs(t-median)).sort((a,b)=>a-b)[1],
    min:times[0],max:times[2],throughput:durationFrames/median};
}
const summary = { fixtureSha256,hashNative,hashYuv,...(strictRepeat && {verifyRepeatability:true}),sampleResources:args.has("--sample-resources"),sampleGpu:args.has("--sample-gpu"), cpu:cpus()[0].model, ffmpeg:run(ffmpeg,["-version"]).split("\n")[0], height,fps,seconds,encoder,decoder,matched,pip,reverse,...(loopFrames && {loopFrames}),...(bframes && {bframes}),decoderHelper:helper,
  synthetic:!args.has("--source"),isolated,excluded:exclusions.length, ...(comparePrefetch ? {profiles:[stats(false),stats(true)]} : stats(rows[0].prefetch)) };
await verifyTools();
const results = {summary,rows,nativeBinarySha256,decoderHelperSha256,retention:retainDistinct?"distinct":retainAll?"all":"last"};
if (reference) results.regression = mediaRegression(reference, results);
await writeFile(join(outDir, "results.json"), JSON.stringify(results, null, 2));
if (results.regression) console.log(JSON.stringify(results.regression));
console.log(JSON.stringify(summary));
if (strictRepeat) requireRepeatable(rows);
