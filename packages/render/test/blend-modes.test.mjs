import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {blendModes,validateComposition} from "@kitsra/kavio-schema";
import {assembleRenderCommand,getDirectRenderSupport,getNativeRenderSupport,renderComposition} from "../dist/index.js";

const binary=process.env.KAVIO_NATIVE_BINARY ?? new URL("../../../native/target/release/kavio-native",import.meta.url);
const fixture=()=>({version:"0.1",composition:{width:180,height:64,durationFrames:1,fps:30,background:"#38a0db"},
  assets:{},layers:blendModes.map((blendMode,i)=>({id:"panel"+i,type:"shape",shape:"rect",startFrame:0,durationFrames:1,
    size:{width:20,height:64},position:{x:20*i,y:0},fill:"#e8683acc",blendMode,opacity:0.75})),
  exports:[{name:"poster",format:"png",width:180,height:64}]});
test("unsupported blend routes refuse before changing the backdrop",()=>{
  const doc=fixture();
  doc.exports[0].format="mp4";
  assert.match(getDirectRenderSupport(doc).reason,/blend/);
  doc.assets.movie={type:"video",src:"/video.mp4"};
  doc.layers.unshift({id:"v",type:"video",asset:"movie",startFrame:0,durationFrames:1,size:{width:180,height:64}});
  assert.throws(()=>assembleRenderCommand({view:doc,preset:doc.exports[0]}),error=>error.code==="ASSET_UNSUPPORTED"&&/blend/.test(error.message));
  doc.layers[1].blendMode="unimplemented";
  assert.equal(validateComposition(doc).ok,false);
  assert.equal(getNativeRenderSupport(doc).ok,false);
});
test("CPU and Metal blend modes match Chromium on a non-black backdrop with fractional alpha",async t=>{
  if(!existsSync(binary)) return t.skip("Build Rust first");
  const dir=await mkdtemp(join(tmpdir(),"kavio-blend-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const images={};
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]){
    const result=await renderComposition(fixture(),{preset:"poster",outDir:dir,outputName:mode+".png",
      ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode})});
    assert.ok(result.ok,JSON.stringify(result.errors));
    if(mode!=="browser-overlay") assert.equal(result.native.compositor,mode);
    images[mode]=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
  }
  for(const [index,name] of blendModes.entries()) {
    const pos=(32*180+index*20+10)*3;
    for(let i=pos;i<pos+3;i++) {
      const expected=images["browser-overlay"][i];
      assert.ok(Math.abs(images.cpu[i]-expected)<=2,JSON.stringify({name,expected,cpu:images.cpu[i]}));
      if(images.metal) assert.ok(Math.abs(images.cpu[i]-images.metal[i])<=1,JSON.stringify({name,metal:images.metal[i],cpu:images.cpu[i]}));
    }
  }
});
