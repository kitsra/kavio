import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {validateComposition} from "@kitsra/kavio-schema";
import {compileNativeScene,getCompositorError,planStaticHybrid,renderComposition} from "../dist/index.js";

const ffmpeg=process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
function document(src,mode) {
  const size={width:120,height:60};
  return {version:"0.1",composition:{...size,durationFrames:2,fps:30,background:"#000000"},
    assets:{matte:{type:"image",src}},layers:[{id:"panel",type:"shape",shape:"rect",size,fill:"white",
      position:{x:0,y:0},startFrame:0,durationFrames:2,mask:{source:{kind:"asset",asset:"matte",...(mode && {mode})}}}],
    exports:[{name:"sample",format:"mp4",...size,crf:10}]};
}
test("image mask validation and static hybrid local-only guard",()=>{
  for (const mode of [undefined,"alpha","luminance"]) {
    const doc=document("/matte.png",mode);
    assert.ok(validateComposition(doc).ok);
    assert.deepEqual(planStaticHybrid(doc).planes.map(layer=>layer.id),["panel"]);
    doc.layers[0].fill="#ffffff";
    assert.equal(planStaticHybrid(doc).planes.length,0);
    const scene=compileNativeScene(doc);
    assert.deepEqual(scene.layers[0].states[0].effects.mask,{shape:"asset",path:"/matte.png",mode:mode??"alpha",opacity:1,invert:false});
    if(process.platform==="darwin") assert.equal(getCompositorError("metal",scene),undefined);
    doc.layers[0].mask.invert=true;
    assert.equal(validateComposition(doc).ok,true);
    assert.equal(compileNativeScene(doc).layers[0].states[0].effects.mask.invert,true);
    doc.layers[0].fill="white";
    assert.deepEqual(planStaticHybrid(doc).planes.map(layer=>layer.id),["panel"]);
  }
  assert.equal(validateComposition(document("/matte.png","unknown")).ok,false);
  for (const path of ["https://example.com/image.png","../relative.png"])
    assert.throws(()=>planStaticHybrid(document(path,"luminance")),error=>error.path==="layers.0.mask");
});

test("luminance multiplies RGB brightness by alpha before hybrid animation",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"image-mattes-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"matte.png");
  const samples=[[0,0,0,255],[255,255,255,128],[255,0,0,255],[0,255,0,255],[0,0,255,255],[255,255,255,0]];
  execFileSync(ffmpeg,["-v","error","-f","rawvideo","-pix_fmt","rgba","-s","6x1","-i","pipe:0","-frames:v","1",src],{input:Buffer.from(samples.flat())});
  for (const invert of [true,false]) for (const mode of [undefined,"luminance"]) {
    const doc=document(src,mode);
    doc.layers[0].mask.invert=invert;
    doc.layers[0].keyframes={x:[{frame:0,value:0},{frame:1,value:8}]};
    for (const backend of ["browser-overlay","cpu","hybrid-cpu",...(process.platform==="darwin"?["metal","prefer-metal","hybrid-metal"]:[])]) {
      const hybrid = backend.startsWith("hybrid-");
      doc.layers[0].fill=hybrid?"white":"#ffffff";
      const result=await renderComposition(doc,{preset:"sample",outDir:dir,outputName:backend+"-"+mode+"-"+invert+".mp4",
        ...(backend==="browser-overlay"?{renderMode:backend}:{renderMode:"native",hybridStatic:hybrid,compositor:backend.replace("hybrid-","")})});
      assert.ok(result.ok,JSON.stringify(result.errors));
      if (backend!=="browser-overlay") {
        assert.deepEqual(result.native.browserLayers,hybrid?["panel"]:undefined);
        if(hybrid) assert.equal(result.timings.browserLaunches,1);
        else assert.equal(result.metadata.tools.chromium.revision,"not-used");
        assert.equal(result.native.compositor,backend.endsWith("metal")?"metal":"cpu");
        assert.equal(result.native.fallbackReason,undefined);
      }
      const bytes=execFileSync(ffmpeg,["-v","error","-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-"]);
      assert.equal(bytes.length,2*120*60);
      for(const frame of [0,1]) {
        const actual=samples.map((_,i)=>bytes[(60*frame+30)*120+10+20*i+8*frame]);
        const coverage=mode ? [0,128,54,182,18,0] : [255,128,255,255,255,0];
        const expected=invert ? coverage.map(v=>255-v) : coverage;
        assert.ok(actual.every((value,i)=>Math.abs(value-expected[i])<=12),JSON.stringify({backend,frame,mode,invert,actual}));
      }
    }
  }
});

test("CPU and Metal agree on bilinear matte coverage after rotation, scale and blur", {skip:process.platform!=="darwin"},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"matte-rotation-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"ramp.png");
  execFileSync(ffmpeg,["-v","error","-f","lavfi","-i","nullsrc=s=80x40,format=rgba,geq=r='255*X/W':g='255*Y/H':b='255*(W-X)/W':a='255*Y/H'","-frames:v","1",src]);
  const doc=document(src,"luminance");
  doc.exports=[{name:"still",format:"png",width:120,height:60,frame:1}];
  Object.assign(doc.layers[0],{fill:"#ffffff",anchor:"center",position:{x:60.5,y:30.25},
    size:{width:80,height:40},rotation:21.5,scale:1.13,effects:[{type:"blur",radius:3}]});
  const outputs=[];
  for(const compositor of ["cpu","metal"]) {
    const result=await renderComposition(doc,{outDir:dir,renderMode:"native",compositor,preset:"still",outputName:compositor+".png"});
    assert.ok(result.ok,JSON.stringify(result.errors));
    assert.equal(result.native.compositor,compositor);
    outputs.push(execFileSync(ffmpeg,["-v","error","-i",result.outputPath,"-pix_fmt","gray","-f","rawvideo","-"]));
  }
  const [cpu,metal]=outputs;
  assert.ok(Math.max(...cpu)>100 && cpu[0]===0);
  assert.equal(cpu.length,120*60);
  assert.equal(cpu.length,metal.length);
  const delta=cpu.map((v,i)=>Math.abs(v-metal[i]));
  assert.ok(Math.max(...delta)<=2,"peak channel difference "+Math.max(...delta));
});

test("transparent PNG sequence complements luminance before multiplying opacity alongside shape and procedural masks",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"transparent-mattes-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"matte.png");
  execFileSync(ffmpeg,["-v","error","-f","rawvideo","-pix_fmt","rgba","-s","2x1","-i","pipe:0","-frames:v","1",src],
    {input:Buffer.from([255,255,255,255,255,255,255,0])});
  const doc=document(src,"luminance");
  doc.composition.background="transparent";
  doc.exports=[{name:"frames",format:"png-sequence",width:120,height:60}];
  const base=doc.layers[0];
  doc.layers=[base.mask.source,{kind:"shape",shape:"circle"},{kind:"procedural",type:"linearGradient",seed:0,direction:"right"}]
    .map((source,i)=>({...base,id:"panel"+i,size:{width:40,height:60},position:{x:i*40,y:0},
      mask:{source,invert:i===0,opacity:0.5}}));
  const result=await renderComposition(doc,{outDir:dir,preset:"frames",renderMode:"browser-overlay"});
  assert.ok(result.ok,JSON.stringify(result.errors));
  for (const index of [0,1]) {
    const file=join(result.outputPath,`frame-0000${index}.png`);
    const data=execFileSync(ffmpeg,["-v","error","-i",file,"-pix_fmt","rgba","-f","rawvideo","-"]);
    const alpha=x=>data[(30*120+x)*4+3];
    assert.equal(alpha(2),0);
    assert.ok(Math.abs(alpha(37)-128)<=1);
    assert.ok(Math.abs(alpha(60)-128)<=1);
    assert.equal(alpha(41),0);
    assert.ok(Math.abs(alpha(81)-alpha(118))>85);
  }
});
