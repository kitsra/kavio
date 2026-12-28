// Verify motion as well as stream metadata. A paused or missing title can
// otherwise score well on full-frame SSIM because the background dominates.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
const dir = resolve(process.env.KAVIO_BENCHMARK_OUT ?? fileURLToPath(new URL("../../.cache/three-engine-motion", import.meta.url)));
const { durationFrames, width } = JSON.parse(await readFile(join(dir, "summary.json"), "utf8"));
const paths = ["native", "hyperframes", "remotion"].map(engine => join(dir, engine + "-3.mp4"));
const metrics = [];
for (const path of paths) {
  const centroids = [];
  for (const index of [0, Math.floor(durationFrames / 2), durationFrames - 1]) {
    const { stdout, status } = spawnSync("ffmpeg", ["-v","error","-i",path,"-vf",`select=eq(n\\,${index}),scale=320:180`,
      "-frames:v","1","-pix_fmt","gray","-f","rawvideo","-"]);
    assert.equal(status, 0);
    let sum = 0, count = 0;
    for (let pixel = 0; pixel < stdout.length; pixel++) {
      if (stdout[pixel] < 130) continue;
      sum += pixel % 320;
      count++;
    }
    assert.ok(count > 20, `Missing visible title in ${path} at ${index}`);
    centroids.push(sum / count * width / 320);
  }
  assert.ok(centroids[2] - centroids[0] > width * 0.45, `Title did not animate in ${path}`);
  const result = { file: path.split("/").at(-1), centroids };
  if (path !== paths[0]) {
    const { stderr, status } = spawnSync("ffmpeg", ["-nostdin", "-i", paths[0], "-i", path, "-lavfi",
      "[0:v]split=2[a][b];[1:v]split=2[c][d];[a][c]ssim[s];[b][d]psnr[p]", "-map","[s]","-map","[p]","-f","null","-"], { encoding: "utf8" });
    assert.equal(status, 0, stderr);
    result.ssim = Number(stderr.match(/All:([\d.]+)/)?.[1]);
    result.psnr = Number(stderr.match(/average:([\d.]+)/)?.[1]);
    assert.ok(Number.isFinite(result.ssim) && Number.isFinite(result.psnr));
  }
  metrics.push(result);
}
await writeFile(join(dir, "quality.json"), JSON.stringify(metrics, null, 2));
console.table(metrics);
