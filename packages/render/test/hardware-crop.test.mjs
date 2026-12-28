import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {renderComposition} from "../dist/index.js";

const ff=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-nostdin","-v","error",...args]);
const hardware=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),"kavio-hardware-crop-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // Both sources have twice the required resolution. A source-frame change
  // shifts luma by three while the focus moves over an 80-level ramp.
  const assets={};
  for (const [asset,size,axis] of [["wide","320x128","X"],["tall","160x288","Y"]]) {
    const src=join(dir,asset+".mp4");
    ff("-f","lavfi","-i",`nullsrc=s=${size}:r=30,geq=lum='30+${axis}/2+3*N':cb=128:cr=128`,
      "-frames:v","12","-c:v","libx264","-bf","0","-crf","10",src);
    assets[asset]={type:"video",src};
  }
  const moving={mode:"subject",keyframes:[
    {frame:0,x:0,y:0,easing:"hold"},{frame:2,x:1,y:1},{frame:6,x:0,y:0}
  ]};
  const base={type:"video",asset:"wide",fit:"cover",position:{x:0,y:0},size:{width:80,height:64},
    offsetFrames:2,startFrame:1,durationFrames:7,playbackRate:0,crop:moving};
  const doc={version:"0.1",composition:{width:240,height:64,fps:30,durationFrames:9,background:"#000000"},
    assets,layers:[{...base,id:"frozen"},
      {...base,id:"blur",asset:"tall",position:{x:80,y:0},effects:[{type:"blur",radius:2}]},
      {...base,id:"fixed",position:{x:160,y:0},playbackRate:1,crop:{mode:"subject",x:0.75,y:0.5}}],
    exports:[{name:"sample",format:"mp4",width:240,height:64}]};
  return {dir,doc};
}

for (const [decoder,compositor,encoder] of [
  ["software","cpu","software"],["software","metal","software"],
  ["videotoolbox","cpu","software"],["videotoolbox","metal","videotoolbox"]
]) {
  test(`${decoder}/${compositor} animates horizontal and blurred vertical focus on held pictures alongside a live crop`,
    {skip:decoder==="videotoolbox"?!hardware:compositor==="metal" && process.platform!=="darwin"},async t=>{
    const {dir,doc}=await fixture(t);
    const result=await renderComposition(doc,{renderMode:"native",decoder,compositor,encoder,preset:"sample",outDir:dir});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.videoDecoder,decoder);
    assert.equal(result.native.compositor,compositor);
    assert.equal(result.native.fallbackReason,undefined);
    assert.equal(result.metadata.tools.chromium.revision,"not-used");
    if (encoder==="videotoolbox") {
      assert.equal(result.native.transfer,"shared-video");
      assert.equal(result.native.zeroCopyVideo,true);
    }
    const pixels=ff("-i",result.outputPath,"-vf","extractplanes=y","-f","rawvideo","-");
    assert.equal(pixels.length,240*64*9);
    for(let frame=0;frame<9;frame++) {
      const focus=[0,0,1,0.75,0.5,0.25,0][frame-1];
      const expected=focus===undefined?[16,16,16]:[76+80*focus,68+80*focus,136+3*(frame-1)];
      for (let i=0;i<3;i++) {
        const sample=pixels[(frame*64+32)*240+40+i*80];
        assert.ok(Math.abs(sample-expected[i])<=5,JSON.stringify({frame,i,sample,expected}));
      }
    }
  });
}

test("a single frozen device texture redraws only when its subject focus changes", {skip:!hardware}, async t=>{
  const {dir,doc}=await fixture(t);
  const clip=doc.layers[0];
  doc.layers=[{...clip,startFrame:0,durationFrames:9}];
  const result=await renderComposition(doc,{renderMode:"native",decoder:"videotoolbox",
    compositor:"metal",encoder:"videotoolbox",preset:"sample",outDir:dir});
  assert.ok(result.ok,JSON.stringify(result.errors));
  assert.equal(result.native.zeroCopyVideo,true);
  assert.equal(result.native.composites,6);
  assert.ok(result.native.firstFrameMs>0);
  assert.ok(result.native.gpuMs>0);
  const pixels=ff("-i",result.outputPath,"-vf","extractplanes=y","-f","rawvideo","-");
  assert.equal(pixels.length,240*64*9);
  for (const [frame,expected] of [76,76,156,136,116,96,76,76,76].entries()) {
    const sample=pixels[(frame*64+32)*240+40];
    assert.ok(Math.abs(sample-expected)<=5,JSON.stringify({frame,sample,expected}));
  }
});

test("shared subject crop presents reordered frames in sequence through EOF", {skip:!hardware}, async t=>{
  const {dir,doc}=await fixture(t);
  const src=join(dir,"bframes.mp4");
  ff("-f","lavfi","-i","nullsrc=s=320x128:r=30,geq=lum='30+X/4+10*N':cb=128:cr=128",
    "-frames:v","9","-c:v","libx264","-bf","3","-x264-params","b-adapt=0","-crf","10",src);
  const bframes=execFileSync(process.env.KAVIO_FFPROBE_PATH??"ffprobe",["-v","error","-select_streams","v:0",
    "-show_entries","stream=has_b_frames","-of","csv=p=0",src]);
  assert.ok(Number(bframes)>0);
  doc.assets.wide.src=src;
  doc.layers=[{...doc.layers[0],startFrame:0,offsetFrames:0,durationFrames:9,playbackRate:1}];
  const result=await renderComposition(doc,{renderMode:"native",decoder:"videotoolbox",
    compositor:"metal",encoder:"videotoolbox",preset:"sample",outDir:dir});
  assert.ok(result.ok,JSON.stringify(result.errors));
  assert.equal(result.native.zeroCopyVideo,true);
  const pixels=ff("-i",result.outputPath,"-vf","extractplanes=y","-f","rawvideo","-");
  assert.equal(pixels.length,240*64*9);
  for (const [frame,focus] of [0,0,1,.75,.5,.25,0,0,0].entries()) {
    const sample=pixels[(frame*64+32)*240+40];
    const expected=50+40*focus+10*frame;
    assert.ok(Math.abs(sample-expected)<=5,JSON.stringify({frame,sample,expected}));
  }
});

test("explicit hardware crop rejects arbitrary-angle source metadata", {skip:!hardware}, async t=>{
  const {dir,doc}=await fixture(t);
  const src=join(dir,"rotated.mp4");
  ff("-display_rotation:v:0","45","-i",doc.assets.wide.src,"-c","copy",src);
  doc.assets.wide.src=src;
  doc.layers=[doc.layers[0]];
  for(const compositor of ["cpu","metal"]) {
    const result=await renderComposition(doc,{renderMode:"native",decoder:"videotoolbox",compositor,
      encoder:compositor==="metal"?"videotoolbox":"software",preset:"sample",outDir:dir});
    assert.equal(result.ok,false);
    assert.match(JSON.stringify(result.errors),/unrotated|upright|rotation/i);
  }
});

test("buffered hardware reverse keeps subject motion on the program clock across three layers",{skip:!hardware},async t=>{
  const {dir,doc}=await fixture(t);
  for(const layer of doc.layers.slice(0,2)) Object.assign(layer,{reverse:true,playbackRate:1});
  for(const compositor of ["cpu","metal"]) {
    const result=await renderComposition(doc,{renderMode:"native",decoder:"videotoolbox",
      compositor,encoder:"videotoolbox",preset:"sample",outDir:dir,outputName:"reverse-"+compositor+".mp4"});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.videoDecoder,"videotoolbox");
    assert.equal(result.native.compositor,compositor);
    assert.equal(result.native.zeroCopyVideo,undefined);
    const pixels=ff("-i",result.outputPath,"-vf","extractplanes=y","-f","rawvideo","-");
    assert.equal(pixels.length,240*64*9);
    for(let i=0;i<7;i++){
      const focus=[0,0,1,0.75,0.5,0.25,0][i];
      const offset=80*focus+3*(6-i);
      for(const [lane,expected] of [76+offset,68+offset,136+3*i].entries()){
        const sample=pixels[((i+1)*64+32)*240+40+lane*80];
        assert.ok(Math.abs(sample-expected)<=5,JSON.stringify({compositor,i,lane,sample,expected}));
      }
    }
  }
});
