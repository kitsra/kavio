// Three-engine comparison using only already installed runtimes and bundled Inter.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, copyFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { homedir, cpus } from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import { renderComposition, compileNativeScene } from "../../packages/render/dist/index.js";
const root = fileURLToPath(new URL("../../", import.meta.url));
const dir = resolve(process.env.KAVIO_BENCHMARK_OUT ?? join(root, ".cache/three-engine-motion"));
const browserExecutable = process.env.KAVIO_BENCHMARK_CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const hf = resolve(process.env.HYPERFRAMES_CLI ?? join(homedir(), ".codex/skills/video-editor/runtime/node_modules/hyperframes/bin/hyperframes.mjs"));
const options = new Map(process.argv.slice(2).map(s => s.split("=")));
const height = Number(options.get("--height") ?? 720);
const width = height * 16 / 9;
const fps = Number(options.get("--fps") ?? 24);
const seconds = Number(options.get("--seconds") ?? 2);
assert.ok([720,1080,2160].includes(height) && [24,30,60].includes(fps) && Number.isInteger(seconds) && seconds > 0 && seconds <= 30);
const durationFrames = fps * seconds;
const bitrate = height === 2160 ? "32M" : "8M";
const fontSize = Math.round(height / 8);
const box = { width: Math.round(width / 2), height: Math.round(height / 4) };
const font = join(root, "native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf");
const doc = { version: "0.1", composition: { width, height, fps, durationFrames, background: "#0b1922" },
  assets: { inter: { type: "font", family: "Inter", src: font } },
  layers: [{ id: "title", type: "text", text: "Kavio", size: box, startFrame: 0, durationFrames,
    anchor: "center", position: { x: width / 4, y: height / 2 },
    style: { fontFamily: "Inter", color: "#ffffff", fontSize, lineHeight: 1.2, align: "center" },
    keyframes: { x: [{ frame: 0, value: width / 4 }, { frame: durationFrames - 1, value: width * 0.75, easing: "inOutCubic" }] } }],
  audio: [], exports: [{ name: "motion", width, height, format: "mp4", codec: "h264", bitrate }] };
const states = compileNativeScene(doc).layers[0].states;
const frames = Array.from({ length: durationFrames }, (_, frame) => {
  const { x, y } = states.findLast(s => s.frame <= frame);
  return `translate(${x - box.width / 2}px,${y - box.height / 2}px)`;
});
const css = `@font-face{font-family:Inter;src:url("FONT_URL")}body{margin:0}.title{position:absolute;left:0;top:0;width:${box.width}px;height:${box.height}px;color:white;text-align:center;font:400 ${fontSize}px/1.2 Inter}`;
const inputProps = { frames, css, width, height, fps };
const hfDir = join(dir, "html");
const publicDir = join(dir, "public");
for (const path of [hfDir, publicDir]) {
  await mkdir(path, { recursive: true });
  await copyFile(font, join(path, "Inter.ttf"));
}
await writeFile(join(dir, "composition.json"), JSON.stringify(doc, null, 2));
await writeFile(join(hfDir, "index.html"), `<!doctype html><meta charset="utf-8"><style>${css.replace("FONT_URL","Inter.ttf")}</style>
<main data-composition-id="main" data-start="0" data-duration="${seconds}" data-width="${width}" data-height="${height}" data-no-timeline style="background:#0b1922;width:${width}px;height:${height}px;overflow:hidden;position:relative">
<div class="title">Kavio</div></main><script>document.querySelector('.title').animate({transform:${JSON.stringify(frames)}},{duration:${(durationFrames - 1) * 1000 / fps},fill:'both'}).pause()</script>`);
const start = performance.now();
const serveUrl = await bundle({ entryPoint: join(root, "benchmarks/remotion/Motion.jsx"), publicDir, outDir: join(dir,"bundle"), onProgress() {} });
const bundleMs = performance.now() - start;
const results = [];
const engines = ["native", "hyperframes", "remotion"];
const run = (bin, args, opts = {}) => execFileSync(bin, args, { encoding: "utf8", maxBuffer: 8 * 1024 * 1024, ...opts });
for (let round = 0; round < 4; round++) {
  for (let n = 0; n < engines.length; n++) {
    const engine = engines[(round + n) % engines.length];
    const outputName = `${engine}-${round}.mp4`;
    const path = join(dir, outputName);
    const begin = performance.now();
    let stages = {};
    if (engine === "native") {
      const result = await renderComposition(doc, { renderMode: "native", encoder: "videotoolbox", outDir: dir, outputName, preset: "motion" });
      assert.ok(result.ok, JSON.stringify(result.errors));
      stages = { ...result.timings, firstFrameMs: result.native.firstFrameMs };
    } else if (engine === "remotion") {
      const composition = await selectComposition({ serveUrl, id: "Motion", inputProps, browserExecutable, logLevel: "error" });
      stages.selectionMs = performance.now() - begin;
      await renderMedia({ serveUrl, composition, inputProps, browserExecutable, codec: "h264", videoBitrate: bitrate,
        pixelFormat: "yuv420p", hardwareAcceleration: "required", outputLocation: path, muted: true, logLevel: "error",
        onProgress: p => { stages.captureMs = p.renderedDoneIn; stages.encodeMs = p.encodedDoneIn; } });
    } else {
      const log = run(process.execPath, [hf,"render","--fps",String(fps),"--video-bitrate",bitrate,"--gpu","-o",path],
        { cwd: hfDir, env: { ...process.env, HYPERFRAMES_NO_TELEMETRY: "1", HYPERFRAMES_NO_UPDATE_CHECK: "1",
          HYPERFRAMES_BROWSER_PATH: browserExecutable, PUPPETEER_EXECUTABLE_PATH: browserExecutable } });
      stages.log = log.slice(-1600);
    }
    const wall = (performance.now() - begin) / 1000;
    const stream = JSON.parse(run("ffprobe", ["-v","error","-count_frames","-select_streams","v:0","-show_entries",
      "stream=width,height,nb_read_frames,bit_rate,codec_name,r_frame_rate","-of","json",path])).streams[0];
    assert.deepEqual([stream.width,stream.height,+stream.nb_read_frames,stream.codec_name,stream.r_frame_rate], [width,height,durationFrames,"h264",fps + "/1"]);
    const row = { engine, round, warmup: round === 0, wall, stages, stream, bytes: (await stat(path)).size };
    results.push(row);
    console.log(engine, round, wall);
    await writeFile(join(dir, "runs.json"), JSON.stringify(results, null, 2));
  }
}
const summary = engines.map(engine => {
  const times = results.filter(r => r.engine === engine && !r.warmup).map(r => r.wall).sort((a,b) => a-b);
  return { engine, median: times[1], min: times[0], max: times[2], fps: durationFrames / times[1] };
});
const require = createRequire(import.meta.url);
const report = { cpu: cpus()[0].model, width, height, fps, durationFrames, bitrate, bundleMs, summary,
  remotion: require("remotion/package.json").version, hyperframes: JSON.parse(await readFile(resolve(hf,"../../package.json"),"utf8")).version };
await writeFile(join(dir, "summary.json"), JSON.stringify(report, null, 2));
console.table(summary);
