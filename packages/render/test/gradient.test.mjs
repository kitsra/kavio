import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {validateComposition} from "@kitsra/kavio-schema";
import {compileNativeScene, getDirectRenderSupport, getNativeRenderSupport,renderComposition} from "../dist/index.js";

const binary=process.env.KAVIO_NATIVE_BINARY ?? new URL("../../../native/target/release/kavio-native",import.meta.url);
const stops=[{offset:0,color:"#ff000000"},{offset:0.6,color:"#00ff00"},{offset:1,color:"#4433ff"}];
function document(gradient){
  return {version:"0.1",composition:{width:160,height:90,durationFrames:4,fps:30,background:"#102034"},
    assets:{},layers:[{id:"panel",type:"shape",shape:"rect",startFrame:0,durationFrames:4,
      size:{width:140,height:80},position:{x:10,y:5},fill:"#f00",gradient,radius:12,
      stroke:{color:"#88ccff88",width:2}}],
    exports:[{name:"poster",format:"png",width:160,height:90,frame:1}]};
}

test("schema and native compiler bound shape paints and never flatten gradients in direct mode",()=>{
  const doc=document({kind:"linear",stops});
  assert.ok(validateComposition(doc).ok);
  assert.equal(compileNativeScene(doc).layers[0].content.gradient.angle,180);
  assert.match(getDirectRenderSupport({...doc,exports:[{...doc.exports[0],format:"mp4"}]}).reason,/gradient/);
  for(const gradient of [{kind:"linear",stops:[]},{kind:"radial",stops,angle:10},{kind:"linear",angle:361,stops},
    {kind:"linear",stops:[stops[1],stops[0]]},{kind:"linear",stops:[stops[0],stops[0]]},
    {kind:"linear",stops:[stops[0],{offset:1,color:"url(bad)"}]},{kind:"linear",stops:Array(17).fill(stops[0])}]){
    const bad=document(gradient);
    assert.equal(validateComposition(bad).ok,false);
    assert.equal(getNativeRenderSupport(bad).ok,false);
  }
});

for(const gradient of [{kind:"linear",angle:90,stops},{kind:"linear",angle:-37,stops},{kind:"radial",stops}])
test("retained "+gradient.kind+" "+(gradient.angle??"")+" gradient matches Chromium, including translucent stops",async t=>{
  if(!existsSync(binary)) return t.skip("Build Rust first");
  const dir=await mkdtemp(join(tmpdir(),"kavio-gradient-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const images={};
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]){
    const result=await renderComposition(document(gradient),{preset:"poster",outDir:dir,outputName:mode+".png",
      ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode})});
    assert.ok(result.ok,JSON.stringify(result.errors));
    if(mode!=="browser-overlay") {
      assert.equal(result.native.compositor,mode);
      assert.equal(result.native.rasterizations,1);
    }
    const rgb=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
    images[mode]=rgb;
    const reference=images["browser-overlay"];
    const mae=rgb.reduce((sum,c,i)=>sum+Math.abs(c-reference[i]),0)/rgb.length;
    assert.ok(mae<1.6,mode+" mean absolute error "+mae);
    for(const [x,y] of [[15,45],[55,45],[80,45],[100,35],[132,50],[80,12]]){
      const offset=(y*160+x)*3;
      for(let i=offset;i<offset+3;i++) assert.ok(Math.abs(rgb[i]-reference[i])<=3,JSON.stringify({x,y,mode,value:rgb[i],reference:reference[i]}));
    }
  }
});
