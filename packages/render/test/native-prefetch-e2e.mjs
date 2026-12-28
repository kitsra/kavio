import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { renderComposition } from "../dist/index.js";

test("opt-in software prefetch preserves forward decoded frames", async t => {
  const root = resolve(new URL("../../../", import.meta.url).pathname);
  const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
  if (!existsSync(nativeBinary)) return t.skip("native release binary is unavailable");
  const directory = await mkdtemp(join(tmpdir(), "kavio-native-prefetch-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, "source.mp4");
  const generated = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc2=size=64x48:rate=30", "-frames:v", "12", "-pix_fmt", "yuv420p", "-y", source]);
  assert.equal(generated.status, 0, generated.stderr.toString());
  const document = {
    version: "0.1", composition: { width: 64, height: 48, fps: 30, durationFrames: 12, background: "#000" },
    assets: { video: { type: "video", src: source } },
    layers: [{ id: "video", type: "video", asset: "video", startFrame: 0, durationFrames: 12, position: { x: 0, y: 0 }, size: { width: 64, height: 48 }, fit: "fill" }],
    exports: [{ name: "test", format: "mp4", width: 64, height: 48 }]
  };
  const original = process.env.KAVIO_SOFTWARE_PREFETCH;
  let baseline, prefetched;
  try {
    delete process.env.KAVIO_SOFTWARE_PREFETCH;
    baseline = await renderComposition(document, { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "baseline.mp4" });
    prefetched = await renderComposition(document, { decoder: "software-prefetch", preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "prefetched.mp4" });
  } finally {
    if (original === undefined) delete process.env.KAVIO_SOFTWARE_PREFETCH;
    else process.env.KAVIO_SOFTWARE_PREFETCH = original;
  }
  assert.equal(baseline.ok, true, JSON.stringify(baseline));
  assert.equal(prefetched.ok, true, JSON.stringify(prefetched));
  assert.equal(prefetched.native.videoDecoder, "software-prefetch");
  const decode = path => {
    const result = spawnSync(process.env.FFMPEG ?? "ffmpeg", ["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], { maxBuffer: 64 * 48 * 3 * 12 + 1024 });
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  assert.deepEqual(decode(prefetched.outputPath), decode(baseline.outputPath));
  const automatic = await renderComposition(document, { decoder: "software-prefetch", preset: "test",
    renderMode: "auto", nativeBinary, outDir: directory, outputName: "auto.mp4" });
  assert.equal(automatic.ok, true, JSON.stringify(automatic.errors));
  assert.equal(automatic.timings.renderMode, "native");
  assert.equal(automatic.native.videoDecoder, "software-prefetch");
  assert.deepEqual(decode(automatic.outputPath), decode(baseline.outputPath));
  document.layers[0].offsetFrames = 16;
  process.env.KAVIO_SOFTWARE_PREFETCH = "1";
  try {
    const truncated = await renderComposition(document, { preset: "test", renderMode: "native", nativeBinary, outDir: directory, outputName: "truncated.mp4" });
    assert.equal(truncated.ok, false);
    assert.match(truncated.errors[0]?.message ?? "", /ended before source frame/);
  } finally {
    if (original === undefined) delete process.env.KAVIO_SOFTWARE_PREFETCH;
    else process.env.KAVIO_SOFTWARE_PREFETCH = original;
  }
});
