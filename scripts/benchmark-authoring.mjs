// Serial local CSS and React SSR exports of the same animated masked gradient.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { cpus } from "node:os";
import { join, resolve } from "node:path";
import { createLocalHtmlDriver, renderComposition } from "../packages/render/dist/index.js";
import { createReactPlaywrightDriver, useCurrentFrame } from "../packages/react/dist/index.js";

const { createElement } = createRequire(new URL("../packages/react/package.json", import.meta.url))("react");
const args = new Map(process.argv.slice(2).map(s => s.split("=")));
const height = Number(args.get("--height") ?? 720);
const width = height * 16 / 9;
const fps = Number(args.get("--fps") ?? 24);
const seconds = Number(args.get("--seconds") ?? 2);
assert.ok([720,1080,2160].includes(height) && [24,30,60].includes(fps));
assert.ok(Number.isInteger(seconds) && seconds >= 1 && seconds <= 30);
const durationFrames = fps * seconds;
const outDir = resolve(process.env.KAVIO_BENCHMARK_OUT ?? ".cache/authoring-benchmark", height+"p"+fps+"-"+seconds+"s");
await mkdir(outDir, { recursive: true });
const doc = { version: "0.1", composition: { width, height, fps, durationFrames, background: "#0b1922" },
  assets: {}, layers: [], exports: [{ name: "test", format: "mp4", width, height, codec: "h264", crf: 18 }] };
const distance = width / 2;
const common = `html,body{margin:0;width:100%;height:100%;overflow:hidden}main{background:#0b1922;width:100%;height:100%}
section{position:absolute;left:8%;top:20%;width:32%;height:60%;filter:drop-shadow(8px 14px 12px #020508)}
div{width:100%;height:100%;background:linear-gradient(130deg,#22cba1,#ffad55 60%,#e65935);
mask-image:radial-gradient(ellipse,#000 50%,transparent 71%);filter:blur(3px)}`;
const html = join(outDir, "index.html");
await writeFile(html, `<!doctype html><style>${common}
@keyframes slide{from{transform:translateX(0px)}to{transform:translateX(${distance}px)}}
section{animation:slide ${seconds}s linear both}</style><main><section><div></div></section></main>`);
function Motion() {
  const x = useCurrentFrame() * distance / durationFrames;
  return createElement("main", null, createElement("section", { style: { transform: "translateX(" + x + "px)" } }, createElement("div")));
}
const modes = ["html", "react"];
const rows = [], comparisons = [];
const run = (binary, args) => execFileSync(binary, args, { encoding: "utf8" });
const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
for (let round = 0; round < 4; round++) {
  for (const mode of round % 2 ? [...modes].reverse() : modes) {
    const start = performance.now();
    const driver = mode === "html" ? await createLocalHtmlDriver(html) :
      createReactPlaywrightDriver({ component: Motion, props: {}, styles: common });
    const result = await renderComposition(doc, { preset: "test", renderMode: "browser-overlay", driver, outDir, outputName: mode + ".mp4" });
    const wall = (performance.now() - start) / 1000;
    assert.ok(result.ok, JSON.stringify(result.errors));
    const stream = JSON.parse(run("ffprobe", ["-v","error","-count_frames","-select_streams","v:0","-show_entries",
      "stream=width,height,nb_read_frames,bit_rate,r_frame_rate","-of","json",result.outputPath])).streams[0];
    assert.deepEqual([stream.width,stream.height,+stream.nb_read_frames,stream.r_frame_rate], [width,height,durationFrames,fps + "/1"]);
    const frameHashes = run(ffmpeg, ["-v","error","-i",result.outputPath,"-map","0:v:0","-f","framemd5","-"])
      .split("\n").filter(line => line && !line.startsWith("#")).map(line => line.split(",").at(-1).trim());
    assert.equal(new Set(frameHashes).size, durationFrames, "Expected movement on every frame");
    const previous = rows.find(row => row.mode === mode);
    if (previous) assert.deepEqual(frameHashes, previous.frameHashes, mode + " changed between repeated renders");
    if (rows.at(-1)?.round === round) {
      // Chromium can sample a composited CSS transform at different subpixel
      // coordinates from a frame-specific inline transform. Measure both.
      const probe = spawnSync(ffmpeg, ["-nostdin", "-i", join(outDir, "html.mp4"), "-i", join(outDir, "react.mp4"),
        "-lavfi", "ssim;[0:v][1:v]psnr", "-f", "null", "-"], { encoding: "utf8" });
      assert.equal(probe.status, 0, probe.stderr);
      const ssim = Number(probe.stderr.match(/All:([\d.]+)/)?.[1]);
      const psnr = probe.stderr.match(/average:([\d.]+|inf)/)?.[1];
      assert.ok(ssim >= 0.995 && (psnr === "inf" || Number(psnr) >= 45), "HTML and React fidelity below threshold");
      comparisons.push({ round, ssim, psnrDb: psnr === "inf" ? "inf" : Number(psnr) });
    }
    rows.push({ mode, round, warmup: round === 0, wall, stream, bytes: (await stat(result.outputPath)).size,
      timings: result.timings, frameHashes });
    console.log(mode, round, wall);
  }
}
const summary = modes.map(mode => {
  const times = rows.filter(r => r.mode === mode && !r.warmup).map(r => r.wall).sort((a,b) => a-b);
  const median = times[1];
  return { mode, median, mad: times.map(t => Math.abs(t-median)).sort((a,b) => a-b)[1], min: times[0], max: times[2], fps: durationFrames/median };
});
await writeFile(join(outDir,"results.json"), JSON.stringify({ cpu: cpus()[0].model, ffmpeg: run(ffmpeg,["-version"]).split("\n")[0],
  width, height, fps, seconds, summary, comparisons, rows }, null, 2));
console.table(summary);
