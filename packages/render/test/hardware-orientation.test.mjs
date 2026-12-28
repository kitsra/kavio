import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { renderComposition } from "../dist/index.js";

const enabled=process.platform==="darwin" && process.env.KAVIO_VIDEOTOOLBOX_E2E==="1";
const binary=process.env.KAVIO_NATIVE_BINARY??fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const ff=(...args)=>execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error",...args],{maxBuffer:8*1024*1024});

test("VideoToolbox orients three independent phone recordings before fit and blur",{skip:!enabled},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-orientation-"));
  const old=process.env.KAVIO_VT_ASYNC;
  t.after(async()=>{
    if(old===undefined) delete process.env.KAVIO_VT_ASYNC;
    else process.env.KAVIO_VT_ASYNC=old;
    await rm(dir,{recursive:true,force:true});
  });
  const base=join(dir,"base.mp4");
  ff("-f","lavfi","-i","color=red:s=320x160:r=24:d=0.5",
    "-vf","drawbox=x=160:y=0:w=160:h=80:color=blue:t=fill,drawbox=x=0:y=80:w=160:h=80:color=lime:t=fill,drawbox=x=160:y=80:w=160:h=80:color=white:t=fill",
    "-c:v","libx264","-bf","0","-pix_fmt","yuv420p",base);
  const assets={},layers=[],expected=[];
  for(const [i,degrees] of [90,180,270].entries()){
    const src=join(dir,degrees+".mp4"),id="v"+degrees;
    ff("-display_rotation:v:0",String(degrees),"-i",base,"-c","copy",src);
    assets[id]={type:"video",src};
    layers.push({id,type:"video",asset:id,startFrame:0,durationFrames:4,fit:"contain",
      size:{width:192,height:192},position:{x:i*192,y:0},...(i===2&&{effects:[{type:"blur",radius:2}]})});
    expected.push(ff("-i",src,"-frames:v","1","-vf",
      "scale=192:192:force_original_aspect_ratio=decrease,pad=192:192:(ow-iw)/2:(oh-ih)/2:color=yellow",
      "-f","rawvideo","-pix_fmt","rgb24","-"));
  }
  const size={width:576,height:192};
  const doc={version:"0.1",composition:{...size,fps:30,durationFrames:4,background:"#ffff00"},
    assets,layers,audio:[],exports:[{name:"clip",format:"mp4",...size,fps:30}]};
  for(const mode of ["metal","sync","async"]){
    process.env.KAVIO_VT_ASYNC=mode==="async"?"1":"0";
    const result=await renderComposition(doc,{renderMode:"native",nativeBinary:binary,decoder:"videotoolbox",
      encoder:"videotoolbox",compositor:mode==="metal"?"metal":"cpu",preset:"clip",outDir:dir,outputName:mode+".mp4"});
    assert.ok(result.ok,mode+JSON.stringify(result.errors));
    assert.equal(result.native.zeroCopyVideo===true,mode==="metal");
    assert.equal(result.native.videoDecoder,"videotoolbox");
    assert.equal(result.native.fallbackReason,undefined);
    const pixels=ff("-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-");
    assert.equal(pixels.length,4*576*192*3);
    for(const frame of [0,3]) for(let i=0;i<3;i++) for(const y of [20,68,124,172]) for(const x of [20,68,124,172]){
      const src=(y*192+x)*3,dst=((frame*192+y)*576+i*192+x)*3;
      const actual=Array.from(pixels.subarray(dst,dst+3)),want=Array.from(expected[i].subarray(src,src+3));
      assert.ok(actual.every((v,c)=>Math.abs(v-want[c])<32),JSON.stringify({mode,i,frame,x,y,want,actual}));
    }
  }
});

test("quarter-turn readback matches both byte orders and reflected input fails before output",{skip:!enabled},async t=>{
  const {spawnSync}=await import("node:child_process");
  const {dirname}=await import("node:path");
  const {compileNativeScene,streamNativeFrames}=await import("../dist/index.js");
  const dir=await mkdtemp(join(tmpdir(),"kavio-turn-bytes-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const base=join(dir,"base.mp4"),rotated=join(dir,"turned.mp4"),mirror=join(dir,"mirror.mp4");
  ff("-f","lavfi","-i","testsrc2=s=322x178:r=24:d=0.25","-c:v","libx264","-bf","0",base);
  ff("-display_rotation:v:0","90","-i",base,"-c","copy",rotated);
  ff("-display_hflip:v:0","-i",base,"-c","copy",mirror);
  const run=(input,helper,...flags)=>spawnSync(join(dirname(binary),helper),[
    "--input",input,"--width",input===mirror?"322":"178","--height",input===mirror?"178":"322",
    "--fps","24",...flags],{timeout:15000,maxBuffer:2*1024*1024});
  const rgba=run(rotated,"kavio-vt-decode");
  assert.equal(rgba.status,0,rgba.stderr.toString());
  assert.equal(rgba.stdout.length,322*178*4*6);
  for(const flag of ["--rgba","--verify"]){
    const async=run(rotated,"kavio-vt-async","--async",flag);
    assert.equal(async.status,0,async.stderr.toString());
    if(flag==="--verify") for(let i=0;i<async.stdout.length;i+=4){
      const red=async.stdout[i]; async.stdout[i]=async.stdout[i+2]; async.stdout[i+2]=red;
    }
    assert.ok(async.stdout.equals(rgba.stdout),flag);
  }
  for(const result of [run(mirror,"kavio-vt-decode"),run(mirror,"kavio-vt-async","--async","--rgba")]){
    assert.notEqual(result.status,0);
    assert.equal(result.stdout.length,0);
    assert.match(result.stderr.toString(),/unmirrored|rotation|transform/i);
  }
  const size={width:322,height:178};
  const scene=compileNativeScene({version:"0.1",composition:{...size,fps:24,durationFrames:3,background:"#000"},
    assets:{v:{type:"video",src:mirror}},layers:[{id:"v",type:"video",asset:"v",size,fit:"fill",
      position:{x:0,y:0},startFrame:0,durationFrames:3}],audio:[],exports:[{name:"clip",format:"mp4",...size}]});
  await assert.rejects(streamNativeFrames({scene,binary,compositor:"metal",decoder:"videotoolbox",
    fps:24,metalOutput:join(dir,"reject.mp4"),onChunk:async()=>assert.fail("Unexpected fallback")}),
    e=>/unsupported video rotation or display transform/.test(e.message));
});
