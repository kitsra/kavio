import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {execFileSync} from "node:child_process";
import {compileNativeScene,getNativeRenderSupport,planStaticHybrid,renderComposition} from "../dist/index.js";

const binary = process.env.KAVIO_NATIVE_BINARY ?? fileURLToPath(new URL("../../../native/target/release/kavio-native",import.meta.url));
const size = {width:160,height:162};
function fixture(source, invert=false, opacity=1) {
  return {version:"0.1",composition:{...size,durationFrames:1,fps:30,background:"#000"},assets:{},
    layers:[{id:"mask",type:"shape",shape:"rect",size,position:{x:0,y:0},fill:"#fff",startFrame:0,durationFrames:1,
      mask:{source:{kind:"procedural",seed:0,...source},invert,opacity}}],
    exports:[{name:"sample",format:"png",...size,frame:0}]};
}
test("native procedural mask planning resolves seeds, percent stops and pixel periods once",()=>{
  const plan = source => compileNativeScene(fixture(source)).layers[0].states[0].effects.mask;
  for (const [seed,direction] of ["right","left","down","up"].entries()) {
    assert.deepEqual(plan({type:"linearGradient",seed:seed+4}),{shape:"linearGradient",direction,edge:12,invert:false,opacity:1});
  }
  assert.equal(plan({type:"linearGradient",seed:3,direction:"left",softness:0.146}).edge,15);
  assert.equal(plan({type:"radialGradient",softness:1}).edge,49);
  assert.deepEqual(plan({type:"scanlines",frequency:6.7,seed:13}),{shape:"scanlines",period:7,offset:6,invert:false,opacity:1});
  assert.equal(plan({type:"scanlines",frequency:1}).period,2);
  assert.equal(planStaticHybrid(fixture({type:"scanlines"})).planes.length,0);
  for (const invalid of [{seed:-1},{seed:1.5},{direction:"north"},{frequency:257},{frequency:NaN},{softness:-1},{type:"unknown"}]) {
    const bad=getNativeRenderSupport(fixture({type:"linearGradient",...invalid}));
    assert.equal(bad.ok,false);
    assert.equal(bad.path,"layers.0.mask");
  }
});

for (const [source,invert,opacity] of [
  [{type:"linearGradient",seed:2},false,1],
  [{type:"linearGradient",direction:"left",softness:0},true,0.6],
  [{type:"radialGradient",softness:0.26},true,1],
  [{type:"scanlines",frequency:7,seed:13},false,1],
  [{type:"scanlines",frequency:256,seed:180},true,0.75]
]) {
  test("procedural mask pixels across renderers "+JSON.stringify(source),{skip:!existsSync(binary)},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"kavio-procedural-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const doc=fixture(source,invert,opacity);
    let reference;
    for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
      const result=await renderComposition(doc,{preset:"sample",outDir:dir,outputName:mode+".png",
        ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode,nativeBinary:binary})});
      assert.ok(result.ok,JSON.stringify(result.errors));
      if(mode!=="browser-overlay"){
        assert.equal(result.native.compositor,mode);
        assert.equal(result.metadata.tools.chromium.revision,"not-used");
      }
      const bytes=execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-"]);
      assert.equal(bytes.length,size.width*size.height);
      if (!reference) {
        reference=bytes;
        assert.ok(Math.max(...bytes)>100 && Math.min(...bytes)<10,"fixture must exercise both mask states");
      } else {
        const differences=bytes.map((value,i)=>Math.abs(value-reference[i]));
        const peak=Math.max(...differences);
        const mean=differences.reduce((sum,n)=>sum+n,0)/bytes.length;
        assert.ok(peak<=3 && mean<=1.1,JSON.stringify({mode,peak,mean,index:differences.indexOf(peak)}));
      }
    }
  });
}

test("inverted masks clip blur at the layer boundary before compositing",{skip:!existsSync(binary)},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-mask-clip-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture({type:"radialGradient",softness:0.1},true);
  Object.assign(doc.layers[0],{position:{x:30,y:31},size:{width:100,height:100},effects:[{type:"blur",radius:6}]});
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const result=await renderComposition(doc,{preset:"sample",outDir:dir,outputName:mode+".png",
      ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode,nativeBinary:binary})});
    assert.ok(result.ok,JSON.stringify(result.errors));
    const pixels=execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-"]);
    const at=(x,y)=>pixels[y*size.width+x];
    assert.ok(at(31,81)>100 && at(80,81)===0,mode);
    for(const [x,y] of [[29,81],[130,81],[80,30],[80,131]]) assert.equal(at(x,y),0,mode+" "+x+","+y);
  }
});

test("a half-pixel translation blends neighboring scanline samples",{skip:!existsSync(binary)},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-mask-half-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const doc=fixture({type:"scanlines",frequency:9,seed:13});
  Object.assign(doc.layers[0],{anchor:"center",position:{x:80,y:81},size:{width:120,height:135}});
  for(const mode of ["browser-overlay","cpu",...(process.platform==="darwin"?["metal"]:[])]) {
    const result=await renderComposition(doc,{preset:"sample",outDir:dir,outputName:mode+".png",
      ...(mode==="browser-overlay"?{renderMode:mode}:{renderMode:"native",compositor:mode,nativeBinary:binary})});
    assert.ok(result.ok,JSON.stringify(result.errors));
    const pixels=execFileSync(process.env.KAVIO_FFMPEG_PATH??"ffmpeg",["-v","error","-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-"]);
    const column=Array.from({length:7},(_,i)=>pixels[(16+i)*size.width+80]);
    assert.ok([0,128,255,255,255,128,0].every((v,i)=>Math.abs(v-column[i])<=2),JSON.stringify({mode,column}));
  }
});
