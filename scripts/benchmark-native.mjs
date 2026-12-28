#!/usr/bin/env node
// Existing binaries only. No dependency installs. Run after building TS + Rust.
import assert from "node:assert/strict";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { spawnSync } from "node:child_process";
import { cpus, platform, arch } from "node:os";
import {inspectTypography} from "./typography-comparison.mjs";
import {beginIsolationCheck} from "./benchmark-isolation.mjs";
import {fileSha256,fixtureDigest} from "./media-regression.mjs";
import { renderComposition } from "../packages/render/dist/index.js";

const root = resolve(new URL("../", import.meta.url).pathname);
const directory = resolve(process.env.KAVIO_BENCHMARK_OUT ?? join(root, ".cache/native-benchmark"));
const quick = process.argv.includes("--quick");
const masked = process.argv.includes("--masked-graphics");
const compositor = process.argv.includes("--metal") ? "metal" : "cpu";
const animated = process.argv.includes("--fragment-motion");
assert.ok(!(animated && masked), "Choose a single fixture suite.");
const isolated = process.argv.includes("--check-isolation");
const rounds = 4;
const frames = quick ? 60 : 180;
const width = quick ? 640 : 960;
const height = quick ? 360 : 540;
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
const ffprobe = process.env.FFPROBE ?? "ffprobe";
const nativeBinary = process.env.KAVIO_NATIVE_BINARY ?? join(root, "native/target/release/kavio-native");
await mkdir(directory, { recursive: true });
function command(binary, args) {
  const r = spawnSync(binary, args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024 });
  assert.equal(r.status, 0, r.stderr || r.error?.message);
  return r.stdout;
}
const asset = {};
for (const [id, source] of animated || masked ? [] : [["a", "testsrc2"], ["b", "smptebars"]]) {
  const path = join(directory, `${id}.png`);
  command(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `${source}=s=${width}x${height}:r=30`, "-frames:v", "1", "-update", "1", "-y", path]);
  asset[id] = { type: "image", src: path };
}
function base() {
  return { version: "0.1", composition: { width, height, fps: 30, durationFrames: frames, background: "#102030" }, assets: {}, layers: [], audio: [], exports: [{ name: "benchmark", format: "mp4", codec: "h264", width, height, crf: 18 }] };
}
const title = { id: "title", type: "text", text: "Kavio native renderer", startFrame: 0, durationFrames: frames,
  position: { x: width / 2, y: height / 2 }, anchor: "center", size: { width: width - 80, height: 100 },
  style: { fontFamily: "Inter", fontSize: 42, color: "#ffffff", align: "center", lineHeight: 1.2 } };
function textScene(animated) {
  const doc = base();
  doc.assets.font = { type: "font", family: "Inter", src: join(root, "native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf") };
  doc.layers = [{ ...title, ...(animated ? { keyframes: { x: [{ frame: 0, value: width / 2 - 60 }, { frame: frames - 1, value: width / 2 + 60 }], scale: [{ frame: 0, value: 0.9 }, { frame: frames - 1, value: 1.05 }] }, transitionIn: { type: "fade", durationFrames: 15 } } : {}) }];
  return doc;
}
const images = base(); images.assets = asset;
images.layers = ["a", "b"].map((id) => ({ id, type: "image", asset: id, fit: "cover", startFrame: 0, durationFrames: frames,
  position: { x: width / 2, y: height / 2 }, anchor: "center", size: { width, height },
  ...(id === "b" ? { transitionIn: { type: "crossfade", durationFrames: frames } } : {}) }));
function fragmentScene() {
  const doc=textScene(false);
  const step=Math.round(height/5);
  doc.layers=["cascade","trackingIn","highlightSweep","typeOn","scramble"].map((type,index)=>({
    ...title,id:type,text:["Layer by layer","Title","Word by word","Timeline","Preview"][index],
    position:{x:width/2,y:Math.round((index+0.5)*step)},size:{width:width-40,height:step},
    style:{...title.style,fontSize:Math.round(step*0.42),lineHeight:1.3,padding:Math.round(step*0.18)},
    textMotion:{type,split:index===0 || index===2 ? "word" : "char",
      origin:index===1 ? "center" : "start", staggerFrames:index===3 ? 5 : 3,
      durationFrames:index===2 ? frames : Math.min(42,Math.round(frames/2)),
      amount:8,seed:42,easing:"linear",color:"#e45233"}
  }));
  return doc;
}
function maskedScene() {
  const doc = textScene(false);
  const panel = {type:"shape",shape:"rect",startFrame:0,durationFrames:frames,anchor:"center",
    size:{width:Math.round(width*0.75),height:Math.round(height*0.75)},position:{x:width/2,y:height/2},
    gradient:{kind:"linear",angle:90,stops:[{offset:0,color:"#1acdbd"},{offset:1,color:"#ed5b43"}]}};
  const move = (start,end) => ({x:[{frame:0,value:width*start},{frame:frames-1,value:width*end}]});
  const mask = (type,options={}) => ({source:{kind:"procedural",type,seed:13,...options}});
  doc.layers = [
    {...panel,id:"glow",effects:[{type:"blur",radius:10}],mask:mask("radialGradient",{softness:0.35}),keyframes:move(0.35,0.65)},
    {...panel,id:"ramp",opacity:0.7,mask:mask("linearGradient",{softness:0.27}),keyframes:move(0.6,0.4)},
    {...panel,id:"lines",opacity:0.3,mask:mask("scanlines",{frequency:9}),keyframes:move(0.4,0.6)},
    {...title,text:"Kavio",style:{...title.style,fontSize:56,shadow:{color:"#000000aa",x:4,y:6,blur:4}}}
  ];
  return doc;
}
const fixtures = masked ? {"masked-graphics":maskedScene()} : animated ? {"fragment-motion":fragmentScene()} : { "static-text": textScene(false), "animated-text": textScene(true), "image-dissolve": images };
const results = [];
const exclusions = [];
const binaryHash=await fileSha256(nativeBinary);
const helpers = compositor === "metal" ? ["kavio-metal","composite.metal"] : [];
const helperHashes = {};
for (const name of helpers) helperHashes[name] = await fileSha256(join(dirname(nativeBinary),name));
async function checkEngine() {
  assert.equal(await fileSha256(nativeBinary),binaryHash,"Native binary changed during measurement");
  for (const name of helpers)
    assert.equal(await fileSha256(join(dirname(nativeBinary),name)),helperHashes[name],name+" changed during measurement");
}
const outputs = {};
const fixtureHashes = {};
for (const [name, doc] of Object.entries(fixtures)) {
  fixtureHashes[name]=await fixtureDigest(doc);
  await writeFile(join(directory, `${name}.json`), JSON.stringify(doc, null, 2));
  for (let round = 0; round < rounds; round++) {
    const modes = round % 2 === 0 ? ["browser-overlay", "native"] : ["native", "browser-overlay"];
    while (modes.length) {
      const mode=modes.shift();
      await checkEngine();
      const finish=isolated ? await beginIsolationCheck() : undefined;
      const outputName = `${name}-${mode}-${round}.mp4`;
      const start = performance.now();
      let interference;
      const r = await renderComposition(doc, { preset: "benchmark", renderMode: mode, nativeBinary, outDir: directory, outputName, ...(mode==="native" && {compositor}) })
        .finally(()=>{interference=finish?.() ?? [];});
      const wallMs = performance.now() - start;
      assert.equal(r.ok, true, JSON.stringify(r));
      if (mode==="native") assert.equal(r.native.compositor,compositor);
      if (interference.length) {
        exclusions.push({name,mode,round,interference});
        await writeFile(join(directory,"excluded.json"), JSON.stringify(exclusions,null,2));
        assert.ok(exclusions.length<=10,"Too many competing jobs");
        modes.unshift(mode);
        continue;
      }
      const probe = JSON.parse(command(ffprobe, ["-v","error","-count_frames","-select_streams","v:0","-show_entries",
        "stream=width,height,nb_read_frames,bit_rate","-of","json",r.outputPath])).streams[0];
      assert.deepEqual([probe.width,probe.height,+probe.nb_read_frames],[width,height,frames]);
      const row = { fixture: name, mode, round, warmup: round === 0, wallMs,
        decodedFrames:+probe.nb_read_frames,videoBitrate:+probe.bit_rate,bytes:(await stat(r.outputPath)).size,timings: r.timings, ...(r.native ? { native: r.native } : {}) };
      results.push(row); outputs[`${name}:${mode}`] = r.outputPath;
      console.log(JSON.stringify(row));
      await writeFile(join(directory, "runs.json"), JSON.stringify(results, null, 2));
    }
  }
}
const median = values => { const v = values.toSorted((a, b) => a - b); return (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2; };
const summary = [];
for (const name of Object.keys(fixtures)) {
  const times = Object.fromEntries(["browser-overlay", "native"].map(mode => [mode, median(results.filter(r => r.fixture === name && r.mode === mode && !r.warmup).map(r => r.wallMs))]));
  const mad=mode=>median(results.filter(r=>r.fixture===name && r.mode===mode && !r.warmup)
    .map(r=>Math.abs(r.wallMs-times[mode])));
  const metric = spawnSync(ffmpeg, ["-i", outputs[`${name}:browser-overlay`], "-i", outputs[`${name}:native`], "-filter_complex",
    "[0:v]split=2[a][b];[1:v]split=2[c][d];[a][c]ssim[s];[b][d]psnr[p]",
    "-map","[s]","-map","[p]","-f", "null", "-"], { encoding: "utf8" });
  assert.equal(metric.status, 0, metric.stderr);
  const ssim = Number(metric.stderr.match(/All:([\d.]+)/)?.[1]);
  const average = metric.stderr.match(/average:(inf|[\d.]+)/)?.[1];
  assert.ok(average && (average==="inf" || Number.isFinite(Number(average))),"Missing decoded PSNR");
  assert.ok(Number.isFinite(ssim),"Missing decoded SSIM");
  summary.push({ fixture: name, fidelityPassed:ssim>=0.99, fixtureSha256:fixtureHashes[name],psnrDb:average==="inf"?"infinite":Number(average),
    nativeFps:1000*frames/times.native,browserFps:1000*frames/times["browser-overlay"],
    browserMadMs:mad("browser-overlay"),nativeMadMs:mad("native"),browserMs: times["browser-overlay"], nativeMs: times.native, speedup: times["browser-overlay"] / times.native, ssim });
}
await checkEngine();
const report = { compositor,helperHashes, isolated,excluded:exclusions.length,binaryHash, machine: { cpu: cpus()[0]?.model, platform: platform(), arch: arch() }, nativeVersion: command(nativeBinary, ["--version"]).trim(), ffmpegVersion: command(ffmpeg, ["-version"]).split("\n")[0], frames, width, height, measuredRuns: rounds - 1, summary,
  limitations: ["Warm-up excluded; modes alternate order; software H.264 CRF18 through the same FFmpeg.", "Full-frame SSIM includes background; text rasterization is not pixel-identical to Chromium.", masked ? "Synthetic motion, three procedural masks, linear fill, blur and text shadow. No footage or image mattes." : "This fixture does not exercise video, masks or general effects."] };
if (animated) await writeFile(join(directory,"ink.json"), JSON.stringify(await inspectTypography(directory),null,2));
await writeFile(join(directory, "summary.json"), JSON.stringify(report, null, 2));
console.table(summary);
console.log(`Benchmark artifacts: ${directory}`);
for(const row of summary) assert.ok(row.fidelityPassed,
  `${row.fixture}: unexpected decoded-frame difference (SSIM ${row.ssim})`);
