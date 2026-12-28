import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { videoSourceFrame } from "../../core/dist/index.js";
import { compileNativeScene, getNativeRenderSupport, renderComposition } from "../dist/index.js";

function fixture(src) {
  return {version:"0.1", composition:{width:160,height:90,fps:30,durationFrames:8,background:"#000000"},
    assets:{input:{type:"video",src,trimStartFrames:1,trimEndFrames:6}},
    layers:[{id:"trimmed",type:"video",asset:"input",offsetFrames:1,startFrame:0,durationFrames:8,fit:"fill",
      position:{x:0,y:0},size:{width:160,height:90}}],
    exports:[{name:"sample",format:"mp4",width:160,height:90,crf:12}]};
}

test("trim end is exclusive and cannot precede the combined asset and layer start", () => {
  const doc = fixture("/tmp/example.mp4");
  const layer = doc.layers[0];
  assert.equal(compileNativeScene(doc).layers[0].content.trim_end_frames,6);
  assert.deepEqual(Array.from({length:8},(_,i)=>videoSourceFrame(layer,i,1,6)),[2,3,4,5,5,5,5,5]);
  assert.deepEqual(Array.from({length:8},(_,i)=>videoSourceFrame({...layer,playbackRate:2},i,1,6)),[2,4,4,4,4,4,4,4]);
  layer.reverse = true;
  assert.deepEqual(Array.from({length:8},(_,i)=>videoSourceFrame(layer,i,1,6)),[5,5,5,5,5,4,3,2]);
  doc.assets.input.trimEndFrames = 2;
  assert.throws(()=>videoSourceFrame(layer,0,1,2),/trim end/);
  assert.equal(getNativeRenderSupport(doc).ok,false);
});

test("native and FFmpeg hold the last allowed sample across forward and reverse trimmed tails", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kavio-trim-end-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src = join(dir,"input.mp4");
  const run = args=>execFileSync("ffmpeg",["-nostdin","-v","error",...args]);
  run(["-f","lavfi","-i","nullsrc=s=160x90:r=30,geq=lum='30+16*N':cb=128:cr=128",
    "-frames:v","12","-c:v","libx264","-bf","0","-crf","10",src]);
  const doc = fixture(src), layer = doc.layers[0];
  for (const [reverse,playbackRate] of [[false,1],[true,1],[false,0.5],[false,0],[false,2],[true,2],[true,1.5]]) {
    Object.assign(layer,{reverse,playbackRate});
    for (const renderMode of ["native","ffmpeg-direct"]) {
      const result = await renderComposition(doc,{renderMode,preset:"sample",outDir:dir,outputName:renderMode+reverse+playbackRate+".mp4"});
      assert.ok(result.ok,JSON.stringify(result.errors));
      const data = run(["-i",result.outputPath,"-vf","extractplanes=y","-f","rawvideo","-"]);
      assert.equal(data.length,8*160*90);
      for(let f=0;f<8;f++){
        const expected = 30+16*videoSourceFrame(layer,f,1,6);
        const actual = data[f*160*90+420];
        assert.ok(Math.abs(actual-expected)<6,JSON.stringify({f,renderMode,reverse,playbackRate,expected,actual}));
      }
    }
  }
});

test("VideoToolbox device surfaces stop before an exclusive source end", {
  skip: process.platform !== "darwin" || process.env.KAVIO_VIDEOTOOLBOX_E2E !== "1"
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),"kavio-trim-device-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src = join(dir,"input.mp4");
  const run = args=>execFileSync("ffmpeg",["-nostdin","-v","error",...args]);
  run(["-f","lavfi","-i","color=red:s=160x90:r=30:d=0.2",
    "-f","lavfi","-i","color=blue:s=160x90:r=30:d=0.2",
    "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0","-c:v","libx264","-bf","0",src]);
  const doc = fixture(src);
  const result = await renderComposition(doc, {renderMode:"native",compositor:"metal",
    decoder:"videotoolbox",encoder:"videotoolbox",preset:"sample",outDir:dir});
  assert.ok(result.ok,JSON.stringify(result.errors));
  assert.equal(result.native.zeroCopyVideo,true);
  assert.equal(result.native.transfer,"shared-video");
  const frames = run(["-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
  assert.equal(frames.length,8*160*90*3);
  for(let f=0;f<8;f++) {
    const at = (f*160*90+420)*3;
    assert.ok(frames[at]>210 && frames[at+2]<40,"leaked frame at "+f);
  }
});
