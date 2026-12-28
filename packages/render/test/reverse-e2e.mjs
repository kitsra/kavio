import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { videoSourceFrame } from "../../core/dist/index.js";
import { validateComposition } from "../../schema/dist/index.js";
import { renderComposition, getDirectRenderSupport, assembleDirectRenderCommand } from "../dist/index.js";

function fixture(src) {
  return { version: "0.1", composition: { width: 160, height: 90, fps: 30, durationFrames: 130, background: "#000000" },
    assets: { input: { type:"video", src, trimStartFrames: 2 } },
    layers: [{ id:"reverse", type:"video", asset:"input", reverse:true, offsetFrames:3, startFrame:0,
      durationFrames:130, fit:"fill", size:{width:160,height:90}, position:{x:80,y:45}, anchor:"center" }],
    exports: [{ name:"clip", format:"mp4", width:160, height:90 }] };
}

test("video evaluation reverses the selected sample sequence, including fractional and zero rates", () => {
  const view = fixture("/tmp/example.mp4");
  const layer = view.layers[0];
  assert.ok(validateComposition(view).ok);
  layer.durationFrames = 5;
  layer.playbackRate = 1.5;
  assert.deepEqual([0,1,2,3,4].map(f => videoSourceFrame(layer,f,2)),[11,9,8,6,5]);
  layer.playbackRate = 0;
  assert.equal(videoSourceFrame(layer,0,2),5);
  layer.reverse = "yes";
  assert.equal(validateComposition(view).ok,false);
});

test("reverse video crosses native cache windows without repeating, skipping or inventing samples", async t => {
  const outDir = await mkdtemp(join(tmpdir(),"kavio-reverse-"));
  t.after(() => rm(outDir,{force:true,recursive:true}));
  const source = join(outDir,"source.mp4");
  const run = args => execFileSync("ffmpeg",["-nostdin","-v","error",...args]);
  run(["-f","lavfi","-i","color=red:s=160x90:r=30:d=0.5",
    "-f","lavfi","-i","color=blue:s=160x90:r=30:d=4",
    "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0","-c:v","libx264",source]);
  const view = fixture(source);
  const options = { outDir, preset:"clip" };
  for (const renderMode of ["native","ffmpeg-direct","browser-overlay"]) {
    const result = await renderComposition(view,{ ...options, renderMode, outputName:renderMode+".mp4" });
    assert.ok(result.ok, JSON.stringify(result));
    const data = run(["-i",result.outputPath,"-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","-"]);
    assert.equal(data.length,130*3);
    for(let i=0;i<130;i++) assert.ok(data[i*3+(i<120?2:0)]>220,renderMode+" frame "+i);
  }
  if (process.platform === "darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E === "1") {
    const hw = await renderComposition(view,{...options,renderMode:"native",decoder:"videotoolbox",outputName:"vt-reverse.mp4"});
    assert.ok(hw.ok,JSON.stringify(hw.errors));
    assert.equal(hw.native.videoDecoder,"videotoolbox");
    const pixels = run(["-i",hw.outputPath,"-vf","scale=1:1","-pix_fmt","rgb24","-f","rawvideo","-"]);
    assert.equal(pixels.length,130*3);
    for(let i=0;i<130;i++) assert.ok(pixels[i*3+(i<120?2:0)]>220,"hardware reverse frame "+i);
  }
  view.layers[0].offsetFrames++;
  const eof = await renderComposition(view,{...options,renderMode:"native",outputName:"eof.mp4"});
  assert.equal(eof.ok,false);
  assert.match(eof.errors[0].message,/cannot decode source frames/);
});

test("long reverse clips refuse unbounded FFmpeg buffering", () => {
  const view = fixture("/tmp/example.mp4");
  Object.assign(view.exports[0],{width:3840,height:2160});
  assert.throws(() => assembleDirectRenderCommand({ view,preset:view.exports[0] }),e => /reverse buffer/.test(e.message));
  assert.equal(getDirectRenderSupport(view).ok,false);
});
