// Serial end-to-end rendering. The optional baseline must speak the same native protocol.
import assert from "node:assert/strict";
import { sampleResources, sampleGpu } from "./benchmark-resources.mjs";
import { beginIsolationCheck } from "./benchmark-isolation.mjs";
import { spawnSync } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { fileSha256, fixtureDigest } from "./media-regression.mjs";
import { cpus } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderComposition } from "../packages/render/dist/index.js";
import { motionKit, motionLayers } from "../packages/cli/editor/motion.mjs";
const root = fileURLToPath(new URL("../", import.meta.url));
const dir = resolve(process.env.KAVIO_BENCHMARK_OUT ?? join(root, ".cache/motion-benchmark"));
await mkdir(dir, { recursive: true });
const kit = motionKit();
const quick = process.argv.includes("--quick");
const baseline = process.env.KAVIO_BASELINE_BINARY;
const binary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
const runs = [...(baseline ? [["baseline", baseline, "software"]] : []), ["native", binary, "software"]];
if (process.platform === "darwin" && !process.argv.includes("--software-only"))
  runs.push(["hardware", binary, "videotoolbox"]);
const samplingControl = process.argv.includes("--sampling-control");
const regression = process.argv.includes("--regression") || samplingControl;
if (samplingControl) {
  assert.ok(!baseline, "Sampling control uses the same native binary on both sides. Unset KAVIO_BASELINE_BINARY.");
  assert.ok(process.argv.includes("--sample-resources") || process.argv.includes("--sample-gpu"),
    "Choose at least one resource probe for a sampling control");
}
const isolated = process.argv.includes("--check-isolation");
const measureVmaf = process.argv.includes("--vmaf");
if (measureVmaf) {
  assert.match(run("ffmpeg", ["-hide_banner", "-filters"]).stdout, /\blibvmaf\s/,
    "The selected FFmpeg build does not provide libvmaf.");
}
const exclusions = [];
const selectedHeight = process.argv.find(arg => arg.startsWith("--height="))?.slice(9);
const measuredRuns = Number(process.argv.find(arg => arg.startsWith("--runs="))?.slice(7) ?? 3);
assert.ok(!selectedHeight || ["1080", "2160"].includes(selectedHeight), "Expected --height=1080 or --height=2160");
assert.ok(Number.isInteger(measuredRuns) && measuredRuns >= 3 && measuredRuns <= 31 && measuredRuns % 2 === 1,
  "Choose an odd --runs count from 3 to 31");
if (regression) {
  assert.equal(process.platform, "darwin", "Regression fixtures require VideoToolbox");
  assert.ok(!process.argv.includes("--software-only"), "Choose one encoder profile");
  runs.length = 0;
  if (samplingControl) runs.push(["baseline",binary,"videotoolbox"]);
  else if (baseline) runs.push(["baseline", baseline, "videotoolbox"]);
  runs.push(["hardware", binary, "videotoolbox"]);
}
// Fail before accepting mixed samples if another local build replaces either executable.
const binaryHashes = new Map();
for (const [, path] of runs) {
  if (!binaryHashes.has(path)) binaryHashes.set(path, await fileSha256(path));
}
async function checkBinary(path) {
  assert.equal(await fileSha256(path), binaryHashes.get(path), "Native binary changed during motion benchmark");
}
const results = [];
const summaries = [];
const median = values => [...values].sort((a,b) => a-b)[Math.floor(values.length / 2)];
function run(bin, args) {
  const r = spawnSync(bin, args, { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr || r.error?.message);
  return r;
}
for (const [width, height, seconds, bitrate] of [
  [1920, 1080, 30, "8M"],
  [3840, 2160, 10, "32M"],
]) {
  if (selectedHeight && Number(selectedHeight) !== height) continue;
  const fps = 30,
    durationFrames = quick ? 12 : seconds * fps;
  const composition = { width, height, fps, durationFrames, background: "#0b1922" };
  const scene = { start: 0, end: durationFrames / fps };
  scene.motion = ["panel", "title", "bar", "lower"].map((kind) => kit.make(kind, scene, fps));
  scene.motion[1].text = "Motion study";
  scene.motion[3].text = "KAVIO   /   " + height + "p";
  // Keep moving throughout the render, including after the entrance.
  for (const [i, item] of scene.motion.entries()) {
    const end = item.keys.at(-1);
    end.easing = "inOutCubic";
    for (let frame = end.frame + fps; frame < durationFrames; frame += fps) {
      const sign = Math.floor(frame / fps) % 2 ? 1 : -1;
      item.keys.push({
        ...end,
        frame,
        x: end.x + sign * (i + 1),
        rotation: sign * (i + 1),
        scale: 1 + sign * 0.025,
      });
    }
  }
  const layers = motionLayers(scene, composition, 0, 0);
  for (const l of layers) if (l.type === "text") l.style.fontFamily = "Inter";
  const doc = {
    version: "0.1",
    composition,
    assets: {},
    layers,
    audio: [],
    exports: [{ name: "motion", format: "mp4", codec: "h264", width, height, bitrate }],
  };
  const fixtureSha256 = await fixtureDigest(doc);
  await writeFile(join(dir, height + ".json"), JSON.stringify(doc, null, 2));
  for (let round = regression ? 0 : 1; round <= (regression ? measuredRuns : 1); round++) {
  let ref;
  const order = regression && round % 2 === 0 ? [...runs].reverse() : runs;
  const pending = [...order];
  while (pending.length) {
    const [name, nativeBinary, encoder] = pending.shift();
    const outputName = height + "-" + name + ".mp4";
    await checkBinary(nativeBinary);
    const finishMonitor = isolated ? await beginIsolationCheck() : undefined;
    const monitor = !samplingControl || name!=="baseline";
    const finishGpu = sampleGpu(monitor && process.argv.includes("--sample-gpu"));
    const finishResources = sampleResources(monitor && process.argv.includes("--sample-resources"),nativeBinary);
    const start = performance.now();
    const result = await renderComposition(doc, {
      renderMode: "native",
      nativeBinary,
      encoder,
      outDir: dir,
      outputName,
      preset: "motion",
    });
    const wall = (performance.now() - start) / 1000;
    const resources = {...finishResources(), ...finishGpu()};
    const interference = finishMonitor?.() ?? [];
    await checkBinary(nativeBinary);
    assert.ok(result.ok, JSON.stringify(result.errors));
    const path = result.outputPath;
    const streams = JSON.parse(
      run("ffprobe", [
        "-v",
        "error",
        "-count_frames",
        "-show_entries",
        "stream=codec_type,width,height,nb_read_frames,duration,codec_name,start_time,bit_rate",
        "-of",
        "json",
        path,
      ]).stdout
    ).streams;
    const stream = streams.find(s => s.codec_type === "video");
    const sound = streams.find(s => s.codec_type === "audio");
    assert.ok(stream && sound, "Motion exports must contain both picture and the silent track.");
    const startDeltaMs = 1000 * (Number(stream.start_time) - Number(sound.start_time));
    const durationDeltaMs = 1000 * (Number(stream.duration) - Number(sound.duration));
    assert.ok(Number.isFinite(startDeltaMs) && Number.isFinite(durationDeltaMs));
    assert.deepEqual(
      [stream.width, stream.height, +stream.nb_read_frames, stream.codec_name],
      [width, height, durationFrames, "h264"]
    );
    assert.ok(Math.abs(+stream.duration - durationFrames / fps) < 0.001);
    const row = {
      height,
      ...resources,
      ...(samplingControl && {samplingControl:monitor?"probes-on":"probes-off"}),
      name,
      encoder,
      bitrate,
      frames: durationFrames,
      round,
      warmup: round === 0,
      timings: result.timings,
      nativeFirstFrameMs: result.native.firstFrameMs,
      decodedFrames: +stream.nb_read_frames,
      startDeltaMs, durationDeltaMs,
      videoBitrate: Number(stream.bit_rate) || null,
      containerBitrate: (await stat(path)).size * 8 / +stream.duration,
      seconds: wall,
      fps: durationFrames / wall,
      bytes: (await stat(path)).size,
      fixtureSha256,
      sha256: binaryHashes.get(nativeBinary),
    };
    if (interference.length) {
      exclusions.push({ ...row, interference });
      await writeFile(join(dir, "excluded.json"), JSON.stringify(exclusions, null, 2));
      if (exclusions.length > 10) throw new Error("Too many competing jobs. See excluded.json.");
      console.warn("Retrying overlapped sample", name, round, interference);
      pending.unshift([name, nativeBinary, encoder]);
      continue;
    }
    if (ref) {
      // Compare only decoded video. All quality probes run outside the timed interval.
      const filters = measureVmaf ? ["ssim", "psnr", "libvmaf"] : ["ssim", "psnr"];
      const split = (stream, name) => `[${stream}:v]split=${filters.length}` + filters.map((_, i) => `[${name}${i}]`).join("");
      const graph = [split(0, "test"), split(1, "ref"),
        ...filters.map((name, i) => `[test${i}][ref${i}]${name}[q${i}]`)].join(";");
      // Alternating order changes which binary renders first. Always use
      // baseline as the VMAF reference even when it renders second.
      const [candidate, reference] = name === "baseline" ? [ref, path] : [path, ref];
      const metric = run("ffmpeg", ["-nostdin", "-nostats", "-i", candidate, "-i", reference, "-filter_complex", graph,
        ...filters.flatMap((_,i) => ["-map", `[q${i}]`]), "-f", "null", "-"]);
      row.ssim = Number(metric.stderr.match(/All:([\d.]+)/)?.[1]);
      const psnr = metric.stderr.match(/average:(inf|[\d.]+)/)?.[1];
      row.psnrDb = psnr === "inf" ? "inf" : Number(psnr);
      assert.ok(Number.isFinite(row.ssim) && (row.psnrDb === "inf" || Number.isFinite(row.psnrDb)));
      if (measureVmaf) {
        row.vmaf = Number(metric.stderr.match(/VMAF score: ([\d.]+)/)?.[1]);
        assert.ok(Number.isFinite(row.vmaf));
      }
    } else ref = path;
    results.push(row);
    console.log(JSON.stringify(row));
    await writeFile(
      join(dir, "results.json"),
      JSON.stringify(
        { isolated, excluded: exclusions.length, cpu: cpus()[0].model, ffmpeg: run("ffmpeg", ["-version"]).stdout.split("\n")[0], results },
        null,
        2
      )
    );
  }
  }
  for (const [name] of runs) {
    const rows = results.filter(r => r.height === height && r.name === name && !r.warmup);
    const times = rows.map(r => r.seconds);
    const seconds = median(times);
    const previous = summaries.find(r => r.height === height && r.name === "baseline");
    const reference = previous?.medianSeconds ?? (height === 1080 ? 7.62 : 7.16);
    const summary = { name, height, ...(samplingControl && {samplingControl:name==="baseline"?"probes-off":"probes-on"}), fixtureSha256, samples: times.length, medianSeconds: seconds,
      madSeconds: median(times.map(t => Math.abs(t - seconds))), min: Math.min(...times), max: Math.max(...times),
      fps: durationFrames / seconds, medianFirstFrameMs: median(rows.map(r => r.nativeFirstFrameMs)),
      ...(regression && !quick && name === "hardware" && { referenceSeconds: reference,
        regressionPercent: (seconds / reference - 1) * 100, investigate: seconds > reference * 1.05 }) };
    summaries.push(summary);
    console.log(JSON.stringify(summary));
  }
  await writeFile(join(dir, "summary.json"), JSON.stringify(summaries, null, 2));
}
