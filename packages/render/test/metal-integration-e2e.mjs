// Requires macOS, KAVIO_NATIVE_BINARY, kavio-metal, FFmpeg and ffprobe.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { renderComposition } from "../dist/index.js";

const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const binary = process.env.KAVIO_NATIVE_BINARY ?? resolve(new URL("../../../native/target/release/kavio-native", import.meta.url).pathname);
const run = (args) => execFileSync(ffmpeg, ["-v", "error", ...args], { maxBuffer: 8 * 1024 * 1024 });

function fixture(dir) {
  const video = join(dir, "source.mp4");
  const tone = join(dir, "tone.wav");
  run(["-f", "lavfi", "-i", "color=red:s=160x90:r=24:d=0.5",
    "-f", "lavfi", "-i", "color=blue:s=160x90:r=24:d=1",
    "-filter_complex", "[0:v][1:v]concat=n=2:v=1:a=0", "-bf", "0", "-c:v", "libx264", video]);
  run(["-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000", tone]);
  const base = { type: "video", id: "base", asset: "video", offsetFrames: 2, fit: "fill",
    startFrame: 0, durationFrames: 24, size: { width: 160, height: 90 }, anchor: "center",
    position: { x: 80, y: 45 } };
  return {
    version: "0.1", composition: { width: 160, height: 90, fps: 24, durationFrames: 24, background: "#102030" },
    assets: { video: { type: "video", src: video }, tone: { type: "audio", src: tone } },
    layers: [base, { ...base, id: "pip", offsetFrames: 0, startFrame: 12, durationFrames: 8,
      playbackRate: 0, size: { width: 32, height: 32 },
      keyframes: { x: [{ frame: 0, value: 80 }, { frame: 7, value: 120 }] } }],
    audio: [{ id: "sound", asset: "tone", startFrame: 6, durationFrames: 18 }],
    exports: [{ name: "clip", format: "mp4", width: 160, height: 90 }]
  };
}

function checkOutput(path) {
  const { streams } = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-count_frames",
    "-show_entries", "stream=codec_name,avg_frame_rate,duration,nb_read_frames", "-of", "json", path]));
  const video = streams.find(s => s.codec_name === "h264");
  assert.equal(+video.nb_read_frames, 24);
  assert.equal(video.avg_frame_rate, "24/1");
  assert.ok(Math.abs(+streams.find(s => s.codec_name === "aac").duration - 1) < 1 / 24);
  const frames = run(["-i", path, "-map", "0:v", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
  function color(frame, x, channel) {
    const i = ((frame * 90 + 45) * 160 + x) * 3;
    assert.ok(frames[i+channel] > 200 && frames[i+2-channel] < 50, "wrong layer or source time at frame " + frame);
  }
  color(9, 10, 0);
  color(10, 10, 2);
  color(12, 80, 0);
  color(19, 80, 2);
  color(19, 120, 0);
  color(20, 120, 2);
  const audio = run(["-i", path, "-map", "0:a", "-ar", "48000", "-ac", "1", "-f", "s16le", "-"]);
  const loud = start => {
    let peak = 0;
    for (let i=start; i<start+4800; ++i) peak = Math.max(peak, Math.abs(audio.readInt16LE(i*2)));
    return peak;
  };
  assert.ok(loud(0) < 50 && loud(18000) > 500, "audio delay or tone was lost");
}

test("Metal video sampling and audio survive RGB, shared and missing-helper fallback paths", {skip: process.platform !== "darwin"}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-metal-test-"));
  t.after(() => rm(dir, { recursive:true, force:true }));
  const doc = fixture(dir);
  const solo = join(dir, "standalone");
  await copyFile(binary, solo);
  for (const [name, encoder, nativeBinary] of [
    ["rgb", "software", binary], ["shared", "videotoolbox", binary], ["fallback", "videotoolbox", solo]
  ]) {
    const result = await renderComposition(doc, { preset:"clip", renderMode:"native", compositor:name === "fallback" ? "prefer-metal" : "metal",
      encoder, nativeBinary, outDir:dir, outputName:name+".mp4" });
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(result.native.compositor, name === "fallback" ? "cpu" : "metal");
    if (name === "fallback") assert.ok(result.native.fallbackReason);
    assert.equal(result.native.transfer, name === "shared" ? "shared-video" : undefined);
    checkOutput(result.outputPath);
  }
  const strict = await renderComposition(doc, { preset:"clip", renderMode:"native", compositor:"metal",
    encoder:"software", nativeBinary:solo, outDir:dir, outputName:"strict.mp4" });
  assert.equal(strict.ok, false, "missing Metal helper must never produce a CPU success");
  assert.match(strict.errors[0].message, /metal|native renderer/i);
  // A repeated static frame uses the same encoder-pool buffer at distinct timestamps.
  const still = await renderComposition({ ...doc, layers: [], audio: [] }, {
    preset:"clip", renderMode:"native", compositor:"metal", encoder:"videotoolbox",
    nativeBinary:binary, outDir:dir, outputName:"static.mp4"
  });
  assert.ok(still.ok, JSON.stringify(still));
  assert.equal(still.native.composites, 1);
  assert.equal(still.native.transfer, "shared-video");
  assert.equal(+execFileSync("ffprobe", ["-v","error","-count_frames","-select_streams","v:0",
    "-show_entries","stream=nb_read_frames","-of","csv=p=0",still.outputPath]), 24);
  if (process.env.KAVIO_VT_ASYNC === "1") {
    const hardware = await renderComposition({ ...doc, layers:[doc.layers[0]] }, {
      preset:"clip", renderMode:"native", compositor:"metal", encoder:"videotoolbox",
      decoder:"videotoolbox", nativeBinary:binary, outDir:dir, outputName:"async.mp4"
    });
    assert.ok(hardware.ok, JSON.stringify(hardware));
    assert.equal(hardware.native.videoDecoder,"videotoolbox");
    assert.equal(hardware.native.transfer,"shared-video");
    const samples = run(["-i",hardware.outputPath,"-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","-"]);
    assert.equal(samples.length,24*3);
    assert.ok(samples[9*3]>200 && samples[10*3+2]>200);
  }
  const input = join(dir, "clip.json");
  await writeFile(input, JSON.stringify(doc));
  const cli = new URL("../../cli/dist/index.js", import.meta.url).pathname;
  const report = JSON.parse(execFileSync(process.execPath, [cli, "--json", "render", input,
    "--render-mode", "native", "--compositor", "metal", "--encoder", "videotoolbox", "--out", join(dir,"cli")],
    {env:{...process.env,KAVIO_NATIVE_BINARY:binary}}));
  assert.equal(report.outputs[0].native.transfer, "shared-video");
});

test("Metal retains a rounded panel and updates type-on glyphs on the CPU reference frames",
  {skip: process.platform !== "darwin"}, async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-metal-title-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const width = 240, height = 100, durationFrames = 6;
  const doc = { version:"0.1", composition:{width,height,fps:30,durationFrames,background:"#000"}, assets:{},
    layers:[
      { id:"panel", type:"shape", shape:"rect", startFrame:0, durationFrames, fill:"#182740",
        size:{width,height}, radius:38, stroke:{width:5,color:"#ff0000"} },
      { id:"title", type:"text", text:"A B C", startFrame:0, durationFrames, size:{width:200,height:70},
        position:{x:20,y:14}, style:{fontFamily:"Inter",fontSize:42,color:"#fff",align:"center"},
        textMotion:{type:"typeOn",split:"word",staggerFrames:2} }
    ], exports:[{name:"title",format:"mp4",width,height,crf:12}] };
  const observations = [];
  for (const compositor of ["cpu","metal"]) {
    const result = await renderComposition(doc,{renderMode:"native",nativeBinary:binary,compositor,
      outDir:dir,outputName:compositor+".mp4",preset:"title"});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.compositor,compositor);
    const bytes=run(["-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
    assert.equal(bytes.length,width*height*3*durationFrames);
    assert.ok(Math.max(...bytes.subarray(0,3))<15,"rounded corner must expose background");
    const border = 3*(50*width+2);
    assert.ok(bytes[border]>175 && bytes[border+1]<60,"inside red border expected");
    const ink = [];
    for (let frame=0; frame<durationFrames; ++frame) {
      let count=0;
      for (let i=frame*width*height*3;i<(frame+1)*width*height*3;i+=3)
        if (bytes[i]>180 && bytes[i+1]>180 && bytes[i+2]>180) ++count;
      ink.push(count);
    }
    assert.ok(ink[0]>0 && ink[2]>ink[1]+100 && ink[4]>ink[3]+100,JSON.stringify(ink));
    for (const frame of [1,3,5]) assert.ok(Math.abs(ink[frame]-ink[frame-1])<10,JSON.stringify(ink));
    observations.push(ink);
  }
  observations[0].forEach((value,i)=>assert.ok(Math.abs(observations[1][i]-value)<12, JSON.stringify(observations)));
});
