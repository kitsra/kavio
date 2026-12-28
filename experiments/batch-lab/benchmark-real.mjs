import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { MemoryBudgetedBatch, estimateNativeJobBytes } from "./memory-budgeted-batch.mjs";

const root = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const cli = join(root, "packages/cli/dist/index.js");
const jobs = Number(process.env.KAVIO_BATCH_LAB_JOBS ?? 3);
const concurrency = Number(process.env.KAVIO_BATCH_LAB_PARALLEL ?? 2);
const width = 640;
const height = 360;
const frames = 60;
const estimatedBytes = estimateNativeJobBytes({
  width, height, retainedSurfacePixels: width * height, encoderHeadroomBytes: 24 * 1024 * 1024
});

function command(args) {
  return new Promise((resolveResult, reject) => {
    execFile(process.execPath, [cli, ...args], { maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${error.message}\n${stdout}\n${stderr}`));
      else resolveResult({ stdout, stderr });
    });
  });
}

async function probe(path) {
  const { stdout } = await new Promise((resolveResult, reject) => execFile("ffprobe", [
    "-v", "error", "-count_frames", "-show_entries", "stream=codec_name,codec_type,nb_read_frames",
    "-of", "json", path
  ], (error, stdout, stderr) => error ? reject(new Error(stderr)) : resolveResult({ stdout })));
  const stream = JSON.parse(stdout).streams.find(candidate => candidate.codec_type === "video");
  assert.equal(stream.codec_name, "h264");
  assert.equal(Number(stream.nb_read_frames), frames);
}

function documentFor(name, color) {
  return {
    version: "0.1",
    composition: { width, height, fps: 30, durationFrames: frames, background: "#102030" },
    assets: {}, audio: [],
    layers: [{ id: "shape", type: "shape", shape: "rect", fill: color, startFrame: 0, durationFrames: frames,
      position: { x: width / 2, y: height / 2 }, size: { width: width - 40, height: height - 40 }, anchor: "center" }],
    exports: [{ name, format: "mp4", codec: "h264", width, height, crf: 18 }]
  };
}

async function runMode(mode, base) {
  const input = join(base, `${mode}.json`);
  await writeFile(input, JSON.stringify(documentFor("clip", "#e05030")));
  const render = async index => {
    const out = join(base, `${mode}-${index}`);
    await command(["--json", "render", input, "--render-mode", "ffmpeg-direct", "--out", out]);
    const files = (await readdir(out)).filter(file => file.endsWith(".mp4"));
    assert.equal(files.length, 1);
    await probe(join(out, files[0]));
  };
  const start = performance.now();
  let peakReservedBytes = estimatedBytes;
  if (mode === "serial") {
    for (let i = 0; i < jobs; i++) await render(i);
  } else {
    const batch = new MemoryBudgetedBatch({ maxConcurrent: concurrency, memoryBudgetBytes: estimatedBytes * concurrency });
    const report = await batch.run(Array.from({ length: jobs }, (_, index) => ({ id: index, estimatedBytes, run: () => render(index) })));
    peakReservedBytes = report.peakReservedBytes;
  }
  return { elapsedMs: Math.round(performance.now() - start), peakReservedMiB: +(peakReservedBytes / 1024 / 1024).toFixed(1) };
}

const base = await mkdtemp(join(tmpdir(), "kavio-batch-lab-"));
try {
  const serial = await runMode("serial", base);
  const budgeted = await runMode("budgeted", base);
  console.log(JSON.stringify({ jobs, resolution: `${width}x${height}`, frames, serial, budgeted }));
} finally {
  await rm(base, { recursive: true, force: true });
}
