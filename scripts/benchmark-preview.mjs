// Local DOM playback pacing and frame fidelity against the native CPU export.
// No browser downloads, imported project code, or network assets.
import { beginIsolationCheck } from "./benchmark-isolation.mjs";
import { fixtureDigest } from "./media-regression.mjs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cpus } from "node:os";
import assert from "node:assert/strict";
import { createRenderHarnessServer, renderComposition } from "../packages/render/dist/index.js";
const {chromium}=createRequire(import.meta.resolve("../packages/render/dist/index.js"))("playwright");
const dir=resolve(process.env.KAVIO_BENCHMARK_OUT ?? ".cache/preview-benchmark");
await mkdir(dir,{recursive:true});
const width=1280,height=720,fps=60,durationFrames=120;
const composition={version:"0.1",composition:{width,height,fps,durationFrames,background:"#102637"},
  assets:{},layers:Array.from({length:8},(_,i)=>({
    type:"shape",shape:"rect",id:"bar"+i,fill:["#ff6549","#f6d584","#4dc4b9","#6196ee"][i%4],
    position:{x:40,y:40+i*82},size:{width:180+i*33,height:52},startFrame:0,durationFrames,
    keyframes:{x:[{frame:0,value:40},{frame:59,value:800-i*24,easing:"inOutCubic"},{frame:119,value:40}]}
  })),exports:[{name:"sample",format:"mp4",width,height,codec:"h264",crf:18,background:"#102637"}]};
const multiVideo = process.argv.includes("--multitrack-video");
const roundedWebm = process.argv.includes("--rounded-webm");
const taggedSrgb = process.argv.includes("--tagged-srgb");
const rich = multiVideo || process.argv.includes("--editor-motion");
const isolated = process.argv.includes("--check-isolation");
const excluded = [];
if (rich) {
  composition.assets.inter = { type: "font", family: "Inter",
    src: fileURLToPath(new URL("../native/vendor/filmcraft/assets/fonts/Inter-Regular.ttf", import.meta.url)) };
  composition.layers.forEach((layer, i) => {
    layer.shape = "circle";
    layer.size.width = layer.size.height;
    layer.keyframes.x[1].value += 260;
    layer.opacity = 0.75;
  });
  const shared = { startFrame: 0, durationFrames, size: { width: 900, height: 110 },
    style: { fontFamily: "Inter", lineHeight: 1.3, align: "center", fontSize: 56, color: "#ffffff" } };
  const words = ["Cut", "to", "the", "next", "scene"].map((text, i) =>
    ({ text, startFrame: i * 24, endFrame: (i + 1) * 24 }));
  composition.layers.push(
    { ...shared, id: "title", type: "text", text: "The assembly edit", position: { x: 190, y: 205 },
      textMotion: { type: "cascade", split: "word", staggerFrames: 8, durationFrames: 30, amount: 12 } },
    { ...shared, id: "subtitle", type: "caption", position: { x: 190, y: 385 },
      style: { ...shared.style, fontSize: 42, highlight: { mode: "word", color: "#ffc75c" } },
      source: { kind: "inline", cues: [{ startFrame: 0, endFrame: durationFrames,
        text: words.map(word => word.text).join(" "), words }] } });
}
if (multiVideo) {
  // VP8 is supported by the existing local Chromium build without extra codecs.
  for (const [id, source] of [["wide", "testsrc2=s=640x360"], ["inset", "testsrc=s=320x180"]]) {
    let src = join(dir, id + ".webm");
    execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-f", "lavfi", "-i", source + ":r=" + fps,
      "-frames:v", String(durationFrames),
      // A WebM timestamp rounded up by 1/3 ms is still in the future at the
      // exact Kavio frame boundary. Floor PTS for the 120-sample workload.
      ...(roundedWebm ? [] : ["-vf", "settb=1/1000,setpts=floor(N*1000/" + fps + ")",
        "-fps_mode", "passthrough", "-enc_time_base", "1:1000"]),
      "-c:v", "libvpx", "-threads", "1", "-deadline", "realtime",
      "-cpu-used", "6", "-g", "12", "-b:v", "3M", "-pix_fmt", "yuv420p", "-y", src]);
    if (taggedSrgb) {
      // libvpx drops transfer and primary metadata on encode. Remux the same
      // packets and verify that the WebM actually carries all three labels.
      const tagged = join(dir, id + "-srgb.webm");
      execFileSync("ffmpeg", ["-nostdin", "-v", "error", "-i", src, "-c:v", "copy", "-colorspace", "smpte170m",
        "-color_primaries", "bt709", "-color_trc", "iec61966-2-1", "-y", tagged]);
      const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries",
        "stream=color_space,color_transfer,color_primaries", "-of", "json", tagged], { encoding: "utf8" }));
      assert.deepEqual(probe.streams[0], { color_space: "smpte170m", color_primaries: "bt709", color_transfer: "iec61966-2-1" });
      src = tagged;
    }
    const hashes = execFileSync("ffmpeg", ["-v", "error", "-i", src, "-vf",
      "fps=" + fps + ":start_time=0:round=up:eof_action=pass", "-f", "framemd5", "-"], { encoding: "utf8" });
    const samples = hashes.split("\n").filter(line => line.startsWith("0,"));
    assert.equal(samples.length, durationFrames);
    assert.equal(new Set(samples.map(line => line.split(",").at(-1))).size, roundedWebm ? 80 : durationFrames);
    composition.assets[id] = { type: "video", src };
  }
  composition.layers.unshift(
    { type: "video", id: "wide", asset: "wide", position: { x: 0, y: 0 }, size: { width, height },
      startFrame: 0, durationFrames, fit: "fill" },
    { type: "video", id: "inset", asset: "inset", position: { x: 920, y: 30 }, size: { width: 320, height: 180 },
      startFrame: 0, durationFrames, fit: "fill", keyframes: { x: [{ frame: 0, value: 920 }, { frame: 119, value: 40 }] } });
}
const fixtureSha256 = await fixtureDigest(composition);
await writeFile(join(dir,"fixture.json"),JSON.stringify(composition,null,2));
const output=await renderComposition(composition,{renderMode:"native",outDir:dir,preset:"sample",outputName:"sample.mp4"});
assert.ok(output.ok,JSON.stringify(output.errors));
const server=await createRenderHarnessServer({composition});
let browser;
const rows=[],quality=[];
try {
  browser=await chromium.launch();
  const page=await browser.newPage({viewport:{width,height}});
  await page.goto(server.url);
  await page.waitForFunction(()=>window.__kavioReady);
  await page.evaluate(async ()=>{
    const doc = await (await fetch("/composition.json")).json();
    const {createBrowserPreviewController}=await import("/vendor/browser-renderer/index.js");
    window.player=createBrowserPreviewController({root:document.getElementById("stage"),loop:false});
    await window.player.loadComposition(doc);
    await document.fonts.ready;
  });
  for(let round=0;round<=3;){
    const finish = isolated ? await beginIsolationCheck() : undefined;
    const row=await page.evaluate(async()=>{
      const player=window.player;
      await player.seekAndWait(0);
      const videos = Array.from(document.querySelectorAll("#stage video"));
      const counters = videos.map(video => {
        const times = new Set();
        let callback;
        const observe = (_, frame) => {
          times.add(frame.mediaTime);
          callback = video.requestVideoFrameCallback(observe);
        };
        callback = video.requestVideoFrameCallback(observe);
        return () => {
          video.cancelVideoFrameCallback(callback);
          return { presentedTimestamps: times.size, lastMediaTime: times.size ? [...times].at(-1) : null };
        };
      });
      const start=performance.now();
      let previous=-1,frames=0;
      const times=[];
      player.play();
      return await new Promise((ok,fail)=>{
        const timeout=setTimeout(()=>fail(new Error("Playback did not finish")),8000);
        const sample=()=>{
          if(previous!==player.state.frame) {
            frames++;
            previous=player.state.frame;
            times.push(performance.now()-start);
          }
          if(player.state.playing) return requestAnimationFrame(sample);
          clearTimeout(timeout);
          const elapsedMs=performance.now()-start;
          const gaps=times.slice(1).map((t,i)=>t-times[i]).sort((a,b)=>a-b);
          ok({elapsedMs, ...(counters.length && { video: counters.map(stop => stop()) }), observedFrames:frames,lastFrame:previous,observedFps:1000*frames/elapsedMs,
            p95GapMs:gaps[Math.floor(0.95*gaps.length)]});
        };
        requestAnimationFrame(sample);
      });
    });
    assert.equal(row.lastFrame,durationFrames-1);
    if (multiVideo) assert.equal(row.video?.length, 2, "Expected both video planes to remain active");
    const interference = finish?.() ?? [];
    if (interference.length) {
      excluded.push({ round, interference, ...row });
      assert.ok(excluded.length <= 10, "No quiet preview measurement window");
      continue;
    }
    rows.push({round,warmup:round===0,...row});
    round++;
  }
  for(const frame of [0,23,59,80,119]){
    await page.evaluate(f=>window.player.seekAndWait(f).then(()=>null),frame);
    const png=join(dir,frame+".png");
    await page.screenshot({path:png});
    const metric=name=>{
      const result=execFileSync("ffmpeg",["-v","error","-i",output.outputPath,"-i",png,
        "-filter_complex","[0:v]select=eq(n\\,"+frame+"),setpts=PTS-STARTPTS[ref];[1:v]format=yuv420p[shot];[ref][shot]"+name+"=stats_file=-",
        "-frames:v","1","-f","null","-"],{encoding:"utf8"});
      const value=Number(result.match(name==="ssim"?/All:([\d.]+)/:/psnr_avg:([\d.]+)/)?.[1]);
      assert.ok(Number.isFinite(value),result);
      return value;
    };
    quality.push({frame,ssim:metric("ssim"),psnrDb:metric("psnr")});
  }
  const median=values=>values.sort((a,b)=>a-b)[1];
  const rates=rows.slice(1).map(row=>row.observedFps),medianFps=median(rates);
  const summary={...(multiVideo && { distinctSourcePictures: roundedWebm ? 80 : durationFrames,
    timestampRounding: roundedWebm ? "nearest" : "floor", colorTags: taggedSrgb ? "smpte170m/bt709/iec61966-2-1" : "unspecified" }), fixture:multiVideo ? "multitrack-video" : rich ? "editor-motion" : "bars", fixtureSha256, isolated, cpu:cpus()[0].model,chromium:browser.version(),width,height,fps,durationFrames,
    medianFps,madFps:median(rates.map(x=>Math.abs(x-medianFps)))};
  await writeFile(join(dir,"results.json"),JSON.stringify({summary,rows,quality,excluded},null,2)+"\n");
  console.log({summary,quality});
  if (multiVideo) assert.ok(rows.every(row => row.video.every(video => video.presentedTimestamps > 1)),
    "At least one preview video never advanced. Check byte-range serving and media decoding.");
} finally { await browser?.close(); await server.close(); }
