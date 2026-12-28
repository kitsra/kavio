// macOS integration test. No legacy decoder helpers are present in the test directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { compileNativeScene, renderComposition, streamNativeFrames } from "../dist/index.js";

const ffmpeg = process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const native = resolve(process.env.KAVIO_NATIVE_BINARY ??
  fileURLToPath(new URL("../../../native/target/release/kavio-native", import.meta.url)));
const run = (...args) => execFileSync(ffmpeg, ["-v", "error", ...args], {maxBuffer: 8*1024*1024});

test("device video keeps source clocks, layer order, frame reuse and the explicit soundtrack", {
  skip: process.platform !== "darwin"
}, async t => {
  const dir = await mkdtemp(join(tmpdir(),"kavio-device-video-"));
  t.after(() => rm(dir,{recursive:true,force:true}));
  // Copy only the compositor and Rust executable. A CPU video pipe cannot
  // silently satisfy these assertions if the integrated decoder is broken.
  await copyFile(native,join(dir,"kavio-native"));
  for (const file of ["kavio-metal","composite.metal"]) {
    await copyFile(join(dirname(native),file),join(dir,file));
  }
  const src = join(dir,"video.mp4"), pip = join(dir,"pip.mp4"), tone = join(dir,"sound.wav");
  run("-f","lavfi","-i","color=red:s=320x180:r=30:d=0.5",
    "-f","lavfi","-i","color=blue:s=320x180:r=30:d=0.5",
    "-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0","-c:v","libx264","-bf","0",src);
  run("-f","lavfi","-i","color=yellow:s=64x64:r=30:d=0.1","-c:v","libx264","-bf","0",pip);
  run("-f","lavfi","-i","sine=frequency=880:duration=1:sample_rate=48000",tone);
  const base = {id:"base",type:"video",asset:"source",fit:"fill",startFrame:0,durationFrames:30,
    anchor:"center",position:{x:160,y:90},size:{width:320,height:180},offsetFrames:10,playbackRate:0.5};
  const doc = {
    version:"0.1",composition:{width:320,height:180,fps:30,durationFrames:30,background:"#102030"},
    assets:{source:{type:"video",src},pip:{type:"video",src:pip},tone:{type:"audio",src:tone}},
    layers:[base,
      {id:"green",type:"shape",shape:"rect",fill:"#00ff00",position:{x:160,y:90},anchor:"center",
        size:{width:80,height:80},startFrame:0,durationFrames:30},
      {...base,id:"overlay",asset:"pip",size:{width:64,height:64},startFrame:12,durationFrames:10,
        offsetFrames:1,playbackRate:0,keyframes:{x:[{frame:0,value:160},{frame:9,value:240}]}}],
    audio:[{id:"sound",asset:"tone",startFrame:6,durationFrames:24}],
    exports:[{name:"clip",format:"mp4",width:320,height:180}]
  };
  const opts = {preset:"clip",renderMode:"native",compositor:"metal",decoder:"videotoolbox",
    encoder:"videotoolbox",nativeBinary:join(dir,"kavio-native"),outDir:dir,outputName:"result.mp4"};
  const result = await renderComposition(doc,opts);
  assert.ok(result.ok,JSON.stringify(result));
  assert.equal(result.native.zeroCopyVideo,true);
  assert.equal(result.native.transfer,"shared-video");
  assert.equal(result.native.fallbackReason,undefined);
  assert.ok(result.native.composites<30,"unchanged frames should reuse the previous surface");
  const frames = run("-i",result.outputPath,"-map","0:v","-pix_fmt","rgb24","-f","rawvideo","-");
  assert.equal(frames.length,320*180*30*3);
  function check(frame,x,expected) {
    const start=((frame*180+90)*320+x)*3;
    const pixel=frames.subarray(start,start+3);
    assert.ok(expected.every((c,i)=>Math.abs(pixel[i]-c)<35),`frame ${frame} x=${x}: ${pixel}`);
  }
  check(9,20,[255,0,0]); check(10,20,[0,0,255]);
  check(11,160,[0,255,0]); check(12,160,[255,255,0]);
  check(21,160,[0,255,0]); check(21,240,[255,255,0]); check(22,240,[0,0,255]);
  const audio=run("-i",result.outputPath,"-map","0:a","-ar","48000","-ac","1","-f","s16le","-");
  const peak = start => {
    let v=0;
    for (let i=start;i<start+4800;i++) v=Math.max(v,Math.abs(audio.readInt16LE(2*i)));
    return v;
  };
  assert.ok(peak(0)<50 && peak(18000)>500);
  // An early EOF must not be hidden by repeating the last decoded surface.
  const short = {...doc,layers:[{...base,offsetFrames:20,playbackRate:1}]};
  const sharedOnly = (view, name) => streamNativeFrames({
    scene:compileNativeScene(view), binary:opts.nativeBinary, compositor:"metal", decoder:"videotoolbox",
    fps:30, metalOutput:join(dir,name), onChunk:async () => assert.fail("unexpected video bytes on stdout")
  });
  await assert.rejects(sharedOnly(short,"eof.mp4"), e=>/ended before requested frame/.test(e.message));
  const scaled = {...doc,layers:[{...base,size:{width:160,height:90}}]};
  const resized=await sharedOnly(scaled,"scaled.mp4");
  assert.equal(resized.native.zeroCopyVideo,true);
  run("-i",src,"-c:v","mpeg4","-bf","0",join(dir,"unsupported.mp4"));
  await assert.rejects(sharedOnly({...scaled,assets:{...scaled.assets,source:{type:"video",src:join(dir,"unsupported.mp4")}}},"unsupported-codec.mp4"),
    e=>/expected H.264 or HEVC/i.test(e.message));
  const irregular = join(dir,"irregular.mp4");
  // Move just one PTS by half a frame, keeping the track length and average rate.
  run("-i",src,"-c:v","copy","-bsf:v","setts=pts=PTS+if(eq(N\\,5)\\,DURATION/2\\,0)",irregular);
  const irregularDoc = {...doc,assets:{...doc.assets,source:{type:"video",src:irregular}}};
  assert.equal((await sharedOnly(irregularDoc,"irregular-out.mp4")).native.zeroCopyVideo,true);
  const failed = await renderComposition(short,{...opts,outputName:"short.mp4"});
  assert.equal(failed.ok,false);
  // No hardware decoding request means no device-video confirmation.
  const software = await renderComposition(doc,{...opts,decoder:"software",outputName:"reference.mp4"});
  assert.ok(software.ok,JSON.stringify(software));
  assert.equal(software.native.zeroCopyVideo,undefined);
  assert.equal(software.native.transfer,"shared-video");
});

for (const codec of ["h264", "hevc"]) {
  test(`zero-copy ${codec} displays B-frames in order through the final GOP`, {
    skip: process.platform !== "darwin"
  }, async t => {
    const dir = await mkdtemp(join(tmpdir(),"kavio-reorder-"));
    t.after(() => rm(dir,{recursive:true,force:true}));
    const src = join(dir,"input.mp4");
    // Unique luminance per frame catches swaps and repeats even inside a GOP.
    const options = codec === "hevc"
      ? ["-c:v","libx265","-tag:v","hvc1","-pix_fmt","yuv420p10le",
         "-x265-params","bframes=8:b-adapt=0:scenecut=0:log-level=error"]
      : ["-c:v","libx264","-x264-params","bframes=3:b-adapt=0:scenecut=0"];
    run("-f","lavfi","-i","nullsrc=s=320x180:r=30,geq=lum='44+5*N':cb=128:cr=128",
      "-frames:v","30","-g","15",...options,src);
    const probe = file => JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0",
      "-show_entries","stream=codec_name,has_b_frames,nb_frames","-of","json",file])).streams[0];
    assert.ok(probe(src).has_b_frames>0);
    const packets = JSON.parse(execFileSync("ffprobe",["-v","error","-select_streams","v:0",
      "-show_entries","packet=pts","-of","json",src])).packets;
    assert.ok(packets.some((packet,i) => i>0 && packet.pts<packets[i-1].pts),
      "fixture must have a different decode and presentation order");
    const doc = {
      version:"0.1",composition:{width:320,height:180,fps:30,durationFrames:30,background:"#000000"},
      assets:{source:{type:"video",src}},
      layers:[{id:"clip",type:"video",asset:"source",fit:"fill",startFrame:0,durationFrames:30,
        anchor:"center",position:{x:160,y:90},size:{width:320,height:180}}],
      audio:[],exports:[{name:"clip",format:"mp4",width:320,height:180,codec}]
    };
    const result = await renderComposition(doc,{preset:"clip",renderMode:"native",compositor:"metal",
      decoder:"videotoolbox",encoder:"videotoolbox",nativeBinary:native,outDir:dir,outputName:"result.mp4"});
    assert.ok(result.ok,JSON.stringify(result));
    assert.equal(result.native.zeroCopyVideo,true);
    assert.equal(result.native.fallbackReason,undefined);
    const video = probe(result.outputPath);
    assert.equal(video.codec_name,codec);
    assert.equal(+video.nb_frames,30);
    const levels = run("-i",result.outputPath,"-vf","scale=1:1,format=gray","-f","rawvideo","-");
    assert.equal(levels.length,30);
    for (let i=1;i<levels.length;i++) {
      assert.ok(levels[i]>levels[i-1],`frame ${i} out of order: ${levels.join(",")}`);
    }
  });
}

test("shared decode and encode keep independent image mattes attached to moving video", {
  skip: process.platform!=="darwin"
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-device-mattes-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const assets={}, layers=[];
  for(const [index,color] of ["red","blue"].entries()) {
    const src=join(dir,color+".mp4");
    const mask=join(dir,color+".png");
    run("-f","lavfi","-i","color="+color+":s=96x64:r=30:d=0.2","-c:v","libx264","-bf","0",src);
    const alpha=index===1;
    const bg=alpha?"white@0":"black";
    const left=0;
    run("-f","lavfi","-i","color="+bg+":s=96x64,format=rgba,drawbox=x="+left+":y=0:w=48:h=64:t=fill:color=white:replace=1",
      "-frames:v","1",mask);
    assets[color]={type:"video",src};
    assets[color+"Mask"]={type:"image",src:mask};
    layers.push({id:color,type:"video",asset:color,fit:"fill",startFrame:0,durationFrames:6,anchor:"top-left",
      position:{x:0,y:0},size:{width:96,height:64},keyframes:{x:[{frame:0,value:0},{frame:5,value:48}]},
      mask:{invert:alpha,source:{kind:"asset",asset:color+"Mask",mode:alpha?"alpha":"luminance"}}});
  }
  const doc={version:"0.1",composition:{width:160,height:64,fps:30,durationFrames:6,background:"#000000"},
    assets,layers,exports:[{name:"video",format:"mp4",width:160,height:64}]};
  const result=await renderComposition(doc,{outDir:dir,renderMode:"native",compositor:"metal",
    decoder:"videotoolbox",encoder:"videotoolbox",nativeBinary:native,preset:"video"});
  assert.ok(result.ok,JSON.stringify(result.errors));
  assert.equal(result.native.zeroCopyVideo,true);
  assert.equal(result.native.transfer,"shared-video");
  assert.equal(result.native.fallbackReason,undefined);
  assert.equal(result.metadata.tools.chromium.revision,"not-used");
  const frames=run("-i",result.outputPath,"-pix_fmt","rgb24","-f","rawvideo","-");
  assert.equal(frames.length,160*64*6*3);
  const check=(frame,x,color)=>{
    const start=((frame*64+32)*160+x)*3;
    const actual=[...frames.subarray(start,start+3)];
    assert.ok(actual.every((value,i)=>Math.abs(value-color[i])<30),JSON.stringify({frame,x,actual,color}));
  };
  for(let f=0;f<6;f++) {
    const x=Math.round(48*f/5);
    check(f,x+24,[255,0,0]);
    check(f,x+72,[0,0,255]);
    check(f,154,[0,0,0]);
  }
  check(5,24,[0,0,0]);
});
