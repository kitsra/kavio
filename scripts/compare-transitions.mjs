#!/usr/bin/env node
// Reproducible full-catalog parity check and local visual review. No installs.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { validateComposition } from "../packages/schema/dist/index.js";
import { renderComposition, nativeTransitionTypes } from "../packages/render/dist/index.js";

const trackMode = process.argv.includes("--tracks");
const variantMode = process.argv.includes("--variants");
const directory = resolve(process.env.KAVIO_TRANSITIONS_OUT ?? `.cache/transitions${trackMode ? "-tracks" : variantMode ? "-variants" : ""}`);
const recipes = variantMode ? [
  ...["up", "down", "left", "right"].flatMap(direction => ["wipe", "push", "clockWipe", "barWipe", "gridWipe", "tileReveal", "skewSlide", "cameraWhip"].map(type => ({ type, direction, rows: 2, columns: 2 }))),
  ...["x", "y"].flatMap(axis => ["flip", "stretch", "squeeze", "pageCurlLite", "letterboxReveal"].map(type => ({ type, axis }))),
  ...["top-left", "top-right", "bottom-left", "bottom-right"].map(corner => ({ type: "diagonalWipe", corner })),
  { type: "iris", shape: "diamond" }, { type: "expandMask", shape: "diamond" }, { type: "colorDissolve", color: "#30e08080" }
] : nativeTransitionTypes.map(type => ({type}));
const labels = recipes.map(r => [r.type,r.direction,r.axis,r.shape,r.color,r.corner].filter(Boolean).join(" "));
const ffmpeg = process.env.FFMPEG ?? "ffmpeg";
const width = 192, height = 128, segment = 24;
await mkdir(directory, { recursive: true });
function command(args, binary = ffmpeg) {
  const result = spawnSync(binary, args, { maxBuffer: 256 * 1024 * 1024 });
  assert.equal(result.status, 0, String(result.stderr || result.error?.message));
  return result.stdout;
}
const assets = {};
for (const [id, source] of [["a", "testsrc2"], ["b", "smptebars"]]) {
  const path = join(directory, `${id}.png`);
  command(["-v", "error", "-f", "lavfi", "-i", `${source}=s=${width}x${height}`, "-frames:v", "1", "-update", "1", "-y", path]);
  assets[id] = { type: "image", src: path };
}
const frames = recipes.length * segment;
const doc = {
  version: "0.1", composition: { width, height, fps: 24, durationFrames: frames, background: "#102030" }, assets,
  layers: [{ id: "background", type: "image", asset: "b", fit: "fill", startFrame: 0, durationFrames: frames, size: { width, height } },
    ...recipes.map((recipe, index) => ({ id: `transition-${index}`, type: "image", asset: "a", fit: "fill", startFrame: index * segment, durationFrames: segment,
      position: { x: width / 2, y: height / 2 }, anchor: "center", size: { width: 160, height: 96 },
      transitionIn: { ...recipe, durationFrames: segment / 2, easing: "linear" }, transitionOut: { ...recipe, durationFrames: segment / 2, easing: "linear" } }))],
  exports: [{ name: "comparison", format: "mp4", codec: "h264", width, height, crf: 0 }]
};
if (trackMode) {
  doc.layers = recipes.flatMap((recipe,index) => ["a","b"].map(asset => ({id:`${asset}-${index}`,type:"image",asset,fit:"fill",startFrame:index*segment,durationFrames:segment,position:{x:width/2,y:height/2},anchor:"center",size:{width:160,height:96}})));
  doc.tracks = recipes.map((recipe,index) => ({id:`track-${index}`,clips:[
    {id:`a-${index}-clip`,layerId:`a-${index}`,startFrame:index*segment,durationFrames:segment},
    {id:`b-${index}-clip`,layerId:`b-${index}`,startFrame:index*segment,durationFrames:segment,transitionFromPrevious:{presentation:recipe,timing:{type:"tween",durationFrames:segment,easing:"linear"}}}
  ]}));
}
assert.equal(validateComposition(doc).ok, true, JSON.stringify(validateComposition(doc)));
await writeFile(join(directory, "composition.json"), JSON.stringify(doc, null, 2));
const videos = {};
for (const mode of ["browser-overlay", "native"]) {
  if (process.argv.includes("--report-only")) { videos[mode] = join(directory, `${mode}.mp4`); continue; }
  const start = performance.now();
  const result = await renderComposition(doc, { preset: "comparison", renderMode: mode, outDir: directory, outputName: `${mode}.mp4` });
  assert.equal(result.ok, true, JSON.stringify(result));
  videos[mode] = result.outputPath;
  console.log(`${mode}: ${((performance.now()-start)/1000).toFixed(2)}s`);
}
const decode = path => command(["-v", "error", "-i", path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
const browser = decode(videos["browser-overlay"]), native = decode(videos.native);
const frameBytes = width * height * 3;
assert.equal(native.length, frames * frameBytes); assert.equal(browser.length, native.length);
const results = labels.map((type, index) => {
  const errors = [];
  for (let frame = 0; frame < segment; frame++) {
    let error = 0;
    const offset = (index*segment+frame)*frameBytes;
    for (let i=0;i<frameBytes;i++) error += Math.abs(browser[offset+i]-native[offset+i]);
    errors.push(error/frameBytes);
  }
  return { type, meanAbsoluteError: errors.reduce((a,b)=>a+b,0)/segment, worstFrameError: Math.max(...errors), frameErrors: errors };
});
await writeFile(join(directory, "comparison.json"), JSON.stringify({ width, height, frames, segment, results }, null, 2));
console.table(results.map(({frameErrors, ...row})=>row));
// Midpoints of both in/out phases, with browser/native next to each other.
command(["-v","error","-i",videos["browser-overlay"],"-i",videos.native,"-filter_complex",`[0:v]select='eq(mod(n,12),6)',setpts=N/FRAME_RATE/TB[a];[1:v]select='eq(mod(n,12),6)',setpts=N/FRAME_RATE/TB[b];[a][b]hstack,tile=4x${Math.ceil(recipes.length/2)}:padding=2:color=white`,"-frames:v","1","-update","1","-y",join(directory,"contact-sheet.png")]);
for (const [mode,path] of Object.entries(videos)) {
  command(["-v","error","-i",path,"-an","-c:v","libx264","-crf","0","-force_key_frames","expr:gte(t,n_forced*1)","-f","segment","-segment_time","1","-reset_timestamps","1","-y",join(directory,`${mode}-%02d.mp4`)]);
}
await writeFile(join(directory, "index.html"), `<!doctype html><meta charset="utf-8"><title>Kavio transition comparison</title>
<style>body{font:16px system-ui;background:#101820;color:#fff;max-width:1100px;margin:30px auto;padding:0 20px}video{width:100%;image-rendering:auto}.players{display:flex;gap:16px}figure{margin:0;flex:1;min-width:0}figcaption{margin-bottom:8px}@media(max-width:600px){.players{display:block}figure{margin-bottom:16px}}select,button{font:inherit;padding:8px}table{border-collapse:collapse;width:100%}td,th{padding:8px;text-align:left;border-bottom:1px solid #456}img{max-width:100%}</style>
<h1>${recipes.length} shared transition${trackMode ? " overlaps" : variantMode ? " variants" : "s"}</h1><p>Browser on the left, Rust on the right. Each second shows an entrance followed by an exit. These are Kavio recipes; the four new options are inspired by Remotion.</p>
<label for="transition">Transition </label><select id="transition">${labels.map((t,i)=>`<option value="${i}">${t}</option>`).join("")}</select> <button id="play">Play selected</button>
<div class="players"><figure><figcaption>Browser</figcaption><video id="browser" src="browser-overlay-00.mp4" controls muted playsinline></video></figure><figure><figcaption>Rust native</figcaption><video id="native" src="native-00.mp4" controls muted playsinline></video></figure></div>
<script>const videos=[document.querySelector('#browser'),document.querySelector('#native')],select=document.querySelector('select');function choose(){videos.forEach((v,i)=>{v.pause();v.src=(i?'native':'browser-overlay')+'-'+select.value.padStart(2,'0')+'.mp4';v.load()})}select.onchange=choose;document.querySelector('button').onclick=()=>{videos.forEach(v=>{v.currentTime=0;v.play().catch(()=>{})})};</script>
<p>Mean absolute RGB error (0–255), decoded from lossless H.264. Includes antialiasing differences. Contact sheet: each pair is browser / native, entrance then exit.</p>
<table><tr><th>Transition</th><th>Mean error</th><th>Worst frame</th></tr>${results.map(r=>`<tr><td>${r.type}</td><td>${r.meanAbsoluteError.toFixed(3)}</td><td>${r.worstFrameError.toFixed(3)}</td></tr>`).join("")}</table><p><img src="contact-sheet.png"></p>`);
console.log(`Review: ${join(directory,"index.html")}`);
// Geometry and blur have different rasterization. Fail on material divergence,
// and retain per-frame errors so a good average cannot hide a bad cut endpoint.
for (const row of results) {
  assert.ok(row.meanAbsoluteError < 3, `${row.type}: mean error ${row.meanAbsoluteError}`);
  assert.ok(row.worstFrameError < 8, `${row.type}: worst frame ${row.worstFrameError}`);
}
