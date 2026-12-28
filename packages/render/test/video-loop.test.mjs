import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {validateComposition} from "@kitsra/kavio-schema";
import {videoSourceFrame} from "@kitsra/kavio-core";
import {streamNativeFrames,compileNativeScene,getDirectRenderSupport,getNativeDecoderError,getNativeRenderSupport,
  renderComposition} from "../dist/index.js";

const size={width:160,height:90};
function fixture(src,rate=1,reverse=false) {
  return {version:"0.1",composition:{...size,durationFrames:13,fps:30,background:"#000000"},
    assets:{take:{type:"video",src,trimStartFrames:1,trimEndFrames:7,loop:true}},
    layers:[{id:"take",type:"video",asset:"take",fit:"fill",size,position:{x:0,y:0},
      startFrame:0,durationFrames:13,offsetFrames:1,playbackRate:rate,reverse}],
    exports:[{name:"clip",format:"mp4",...size,fps:30,crf:12}]};
}
const ff=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-nostdin","-v","error",...args]);
async function source(t) {
  const dir=await mkdtemp(join(tmpdir(),"kavio-loop-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"input.mp4");
  ff("-f","lavfi","-i","nullsrc=s=160x90:r=30,geq=lum='30+16*N':cb=128:cr=128",
    "-frames:v","12","-c:v","libx264","-bf","3","-x264-params","b-adapt=0:scenecut=0","-crf","10",src);
  return {src,dir};
}
function verify(result,expected,label) {
  assert.ok(result.ok,label+JSON.stringify(result.errors));
  const bytes=ff("-i",result.outputPath,"-vf","extractplanes=y","-fps_mode","passthrough","-f","rawvideo","-");
  assert.equal(bytes.length,expected.length*160*90,label);
  for (const [i,index] of expected.entries()) {
    const actual=bytes[i*160*90+420], want=30+16*index;
    assert.ok(Math.abs(actual-want)<=6,`${label} frame ${i} wanted sample ${index} (Y=${want}), got Y=${actual}`);
  }
}
function order(rate,reverse) {
  const forward=Array.from({length:13},(_,i)=>2+Math.floor(i*rate)%5);
  return reverse?forward.reverse():forward;
}
test("looped layers use a half-open interval after source and per-layer offsets",()=>{
  for (const rate of [0,0.5,1,1.5,2,7]) for(const reverse of [false,true]) {
    const doc=fixture("/tmp/source.mp4",rate,reverse),layer=doc.layers[0];
    assert.deepEqual(order(rate,reverse).map((_,i)=>videoSourceFrame(layer,i,1,7,true)),order(rate,reverse));
    const scene=compileNativeScene(doc);
    assert.equal(scene.layers[0].content.looped,rate ? true : undefined);
    assert.equal(scene.layers[0].content.offset_frames,2);
    if (rate || reverse) assert.match(getNativeDecoderError(scene,"software-prefetch"),/forward/i);
  }
  const doc=fixture("/tmp/source.mp4");
  assert.equal(validateComposition(doc).ok,true);
  doc.assets.take.trimEndFrames=2;
  assert.ok(validateComposition(doc).errors.some(e=>e.message.includes("loop trim end")));
  assert.equal(getNativeRenderSupport(doc).ok,false);
  assert.throws(()=>videoSourceFrame(doc.layers[0],0,1,2,true),/trim end/);
});
for (const mode of ["native","ffmpeg-direct","browser-overlay"]) {
  test(mode+" repeats a trimmed B-frame interval before rate conversion and reversal",async t=>{
    const {dir,src}=await source(t);
    for(const [rate,reverse] of [[1,false],[1,true],[1.5,true],[2,false],[0.5,false],[0,false],[7,false]]) {
      const doc=fixture(src,rate,reverse), label=mode+"-"+rate+"-"+reverse;
      const result=await renderComposition(doc,{outDir:dir,outputName:label+".mp4",renderMode:mode,preset:"clip"});
      verify(result,order(rate,reverse),label);
    }
  });
}
test("VideoToolbox loops use standalone decoding with CPU or Metal by default",{
  skip:process.platform!=="darwin" || process.env.KAVIO_VIDEOTOOLBOX_E2E!=="1"
},async t=>{
  const {dir,src}=await source(t);
  const old=process.env.KAVIO_ZERO_COPY;
  t.after(()=>{if(old===undefined)delete process.env.KAVIO_ZERO_COPY;else process.env.KAVIO_ZERO_COPY=old;});
  delete process.env.KAVIO_ZERO_COPY;
  const doc=fixture(src,1.5);
  for (const compositor of ["cpu","metal"]) {
    const result=await renderComposition(doc,{outDir:dir,preset:"clip",renderMode:"native",compositor,
      outputName:compositor+".mp4",decoder:"videotoolbox",encoder:"videotoolbox"});
    verify(result,order(1.5,false),compositor);
    assert.equal(result.native.videoDecoder,"videotoolbox");
    assert.equal(result.native.zeroCopyVideo,undefined);
    assert.equal(result.native.compositor,compositor);
  }
  process.env.KAVIO_ZERO_COPY="1";
  assert.equal(getNativeDecoderError(compileNativeScene(doc),"videotoolbox"),undefined);
  doc.assets.take.trimEndFrames=123;
  assert.match(getNativeDecoderError(compileNativeScene(doc),"videotoolbox"),/loop.*zero-copy/i);
});

test("direct admission counts only needed loop frames and combines queues across cuts",()=>{
  const doc=fixture("/tmp/source.mp4");
  const layer=doc.layers[0],asset=doc.assets.take;
  const full={width:1920,height:1080};
  Object.assign(doc.composition,full,{durationFrames:60});
  Object.assign(doc.exports[0],full);
  Object.assign(layer,{size:full,durationFrames:60});
  asset.trimEndFrames=22;
  assert.match(getDirectRenderSupport(doc).reason,/loop buffer exceeds 128 MiB/);
  layer.playbackRate=0;
  assert.equal(getDirectRenderSupport(doc).ok,true);
  layer.playbackRate=1;
  asset.trimEndFrames=62;
  assert.equal(getDirectRenderSupport(doc).ok,true);
  asset.trimEndFrames=16;
  layer.durationFrames=20;
  doc.layers=[0,1,2].map(i=>({...layer,id:"v"+i,startFrame:i*20}));
  assert.match(getDirectRenderSupport(doc).reason,/256 MiB/);
});

test("whole-file repeats exclude any extra audio tail on all three video paths",async t=>{
  const {dir,src}=await source(t);
  const withAudio=join(dir,"different-lengths.mp4");
  ff("-i",src,"-f","lavfi","-i","anullsrc=r=48000:cl=mono:d=1","-c:v","copy","-c:a","aac",withAudio);
  for (const mode of ["native","ffmpeg-direct","browser-overlay"]) {
    const doc=fixture(withAudio);
    delete doc.assets.take.trimStartFrames;
    delete doc.assets.take.trimEndFrames;
    delete doc.layers[0].offsetFrames;
    doc.layers[0].durationFrames=doc.composition.durationFrames=27;
    const result=await renderComposition(doc,{outDir:dir,outputName:"whole-"+mode+".mp4",renderMode:mode,preset:"clip"});
    verify(result,Array.from({length:27},(_,i)=>i%12),mode);
  }
});

test("a native frame window keeps independent loop clocks for overlapping pictures",async t=>{
  const {src}=await source(t);
  const doc=fixture(src,1.5,true);
  doc.layers.push({...doc.layers[0],id:"inset",offsetFrames:2,reverse:false,playbackRate:1,
    size:{width:80,height:44},position:{x:0,y:0},startFrame:2,durationFrames:10});
  const binary=process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
  const render=async frameWindow=>{
    const chunks=[];
    await streamNativeFrames({binary,scene:compileNativeScene(doc),compositor:"cpu",frameWindow,
      onChunk:async chunk=>chunks.push(chunk)});
    return Buffer.concat(chunks);
  };
  const full=await render(), stride=160*90*3;
  assert.equal(full.length,13*stride);
  assert.deepEqual(await render([5,12]),full.subarray(5*stride,12*stride));
  const check=(i,x,y,sample)=>{
    const actual=full[i*stride+(160*y+x)*3];
    assert.ok(Math.abs(actual-(30+16*sample-16)*255/219)<6,"frame "+i+" at "+x+","+y+" got "+actual);
  };
  for (let i=2;i<12;i++){
    check(i,20,20,3+(i-2)%4);
    check(i,120,70,order(1.5,true)[i]);
  }
});

test("short reversed clips do not predecode unused loop tail pictures",async t=>{
  const {dir,src}=await source(t);
  const doc=fixture(src,1.5,true);
  doc.assets.take.trimEndFrames=50;
  doc.layers[0].durationFrames=doc.composition.durationFrames=3;
  const result=await renderComposition(doc,{outDir:dir,outputName:"short.mp4",renderMode:"native",preset:"clip"});
  verify(result,[5,3,2],"short reverse");
});

test("unknown whole-video duration fails explicitly and a declared end avoids the probe",async t=>{
  const {dir,src}=await source(t);
  const doc=fixture(src);
  delete doc.assets.take.trimStartFrames;
  delete doc.assets.take.trimEndFrames;
  delete doc.layers[0].offsetFrames;
  const previous=process.env.KAVIO_FFPROBE_PATH;
  t.after(()=>{
    if(previous===undefined)delete process.env.KAVIO_FFPROBE_PATH;
    else process.env.KAVIO_FFPROBE_PATH=previous;
  });
  process.env.KAVIO_FFPROBE_PATH=join(dir,"unavailable-ffprobe");
  const opts={outDir:dir,outputName:"probe.mp4",renderMode:"native",preset:"clip"};
  const failed=await renderComposition(doc,opts);
  assert.equal(failed.ok,false);
  assert.match(JSON.stringify(failed.errors),/explicit trimEndFrames/);
  doc.assets.take.trimEndFrames=5;
  verify(await renderComposition(doc,opts),Array.from({length:13},(_,i)=>i%5),"explicit interval");
});

test("forced zero-copy fails closed when an older native executable confirms only the encoder",{
  skip:process.platform!=="darwin"
},async t=>{
  const {writeFile,readFile}=await import("node:fs/promises");
  const {dir,src}=await source(t);
  const old=process.env.KAVIO_ZERO_COPY;
  t.after(()=>{if(old===undefined)delete process.env.KAVIO_ZERO_COPY;else process.env.KAVIO_ZERO_COPY=old;});
  process.env.KAVIO_ZERO_COPY="1";
  const binary=join(dir,"test-renderer");
  const stats={protocol:2,filmcraftRevision:"f03e21556d8e3a7155b91892d958debd5255d7af",
    rasterizations:0,composites:13,transfer:"shared-video",compositor:"metal",videoDecoder:"videotoolbox"};
  await writeFile(binary,`#!/bin/sh
echo call >> "$0.calls"
echo '${JSON.stringify(stats)}' >&2
`,{mode:0o700});
  const result=await renderComposition(fixture(src),{outDir:dir,outputName:"fail.mp4",preset:"clip",
    nativeBinary:binary,compositor:"metal",decoder:"videotoolbox",encoder:"videotoolbox",renderMode:"native"});
  assert.equal(result.ok,false);
  assert.equal(result.errors[0].code,"BINARY_INCOMPATIBLE");
  assert.match(result.errors[0].message,/confirm required zero-copy/);
  assert.equal(await readFile(binary+".calls","utf8"),"call\n");
});
