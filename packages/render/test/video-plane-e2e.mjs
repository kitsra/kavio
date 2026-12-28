import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderComposition, getDirectRenderSupport } from "../dist/index.js";
import { evaluateLayer } from "../../core/dist/index.js";

test("delayed browser video starts at sample zero, follows the shared easing and ends before the next frame",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-plane-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src=join(dir,"input.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=red:s=40x40:r=30:d=0.1",
    "-f","lavfi","-i","color=blue:s=40x40:r=30:d=0.1","-filter_complex","[0:v][1:v]concat=n=2:v=1:a=0","-c:v","libx264","-bf","0",src]);
  const plane={id:"inset",type:"video",asset:"input",startFrame:4,durationFrames:6,fit:"fill",
    position:{x:0,y:20},size:{width:40,height:40},keyframes:{x:[{frame:0,value:0},{frame:5,value:120,easing:"inOutCubic"}]}};
  const doc={version:"0.1",composition:{width:160,height:80,fps:30,durationFrames:12,background:"#000000"},
    assets:{input:{type:"video",src}},layers:[plane],exports:[{name:"plane",format:"mp4",width:160,height:80,crf:12}]};
  assert.equal(getDirectRenderSupport(doc).ok,false);
  for (const withBase of [false,true]) {
    if(withBase) {
      const base=join(dir,"base.mp4");
      execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=black:s=160x80:r=30:d=0.4",base]);
      doc.assets.base={type:"video",src:base};
      doc.layers.unshift({id:"base",type:"video",asset:"base",startFrame:0,durationFrames:12,size:{width:160,height:80}});
    }
    const result=await renderComposition(doc,{preset:"plane",renderMode:"browser-overlay",outDir:dir,outputName:String(withBase)+".mp4"});
    assert.ok(result.ok,JSON.stringify(result.errors));
    const data=execFileSync("ffmpeg",["-v","error","-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgb24","-"]);
    assert.equal(data.length,12*160*80*3);
    for(let frame=0;frame<12;frame++){
      const expected=evaluateLayer(plane,frame,doc.composition);
      const start=(frame*80+40)*160*3, row=data.subarray(start,start+160*3);
      if(!expected.visible) { assert.ok(Math.max(...row)<25,"gap frame "+frame); continue; }
      const channel=frame<7?0:2;
      const left=row.findIndex((v,i)=>i%3===channel && v>150)/3;
      assert.ok(left>=0 && Math.abs(left-Math.round(expected.topLeft.x))<2,"wrong source sample or position at "+frame+" got "+left+" expected "+expected.topLeft.x);
    }
  }
});

test("browser video rejects unsupported animation and direct rendering declines inset or incomplete coverage",async()=>{
  const {assembleRenderCommand}=await import("../dist/index.js");
  const layer={id:"v",type:"video",asset:"v",startFrame:0,durationFrames:12,size:{width:160,height:80}};
  const doc={version:"0.1",composition:{width:160,height:80,fps:30,durationFrames:12},
    assets:{v:{type:"video",src:"/video.mp4"}},layers:[layer],exports:[{name:"test",format:"mp4",width:160,height:80}]};
  assert.ok(getDirectRenderSupport(doc).ok);
  for(const patch of [{size:{width:80,height:80}},{position:{x:1,y:0}},{durationFrames:10}]) {
    assert.equal(getDirectRenderSupport({...doc,layers:[{...layer,...patch}]}).ok,false);
  }
  for(const patch of [{scale:1.2},{opacity:0.2},{keyframes:{rotation:[{frame:0,value:0},{frame:1,value:30}]}}]){
    assert.throws(()=>assembleRenderCommand({view:{...doc,layers:[{...layer,...patch}]},preset:doc.exports[0]}),
      error=>error.code==="ASSET_UNSUPPORTED");
  }
});

test("transparent MOV and WebM retain timed video, letterbox alpha and graphics", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kavio-alpha-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const src = join(dir, "source.mp4");
  execFileSync("ffmpeg", ["-v","error","-f","lavfi","-i","color=red:s=64x32:r=24:d=0.25",src]);
  for (const format of ["mov","webm"]) {
    const doc = {version:"0.1", composition:{width:128,height:96,fps:24,durationFrames:8},
      assets:{source:{type:"video",src}},
      layers:[
        {type:"video",id:"v",asset:"source",fit:"contain",position:{x:32,y:16},size:{width:64,height:64},startFrame:1,durationFrames:6},
        {type:"shape",shape:"rect",id:"g",fill:"#0000ff",position:{x:8,y:8},size:{width:16,height:16},startFrame:0,durationFrames:8}
      ], exports:[{name:"alpha",format,width:128,height:96,background:"transparent"}]};
    const result = await renderComposition(doc,{preset:"alpha",renderMode:"browser-overlay",outDir:dir});
    assert.ok(result.ok,JSON.stringify(result.errors));
    const data = execFileSync("ffmpeg",["-v","error",...(format==="webm"?["-c:v","libvpx-vp9"]:[]),
      "-i",result.outputPath,"-f","rawvideo","-pix_fmt","rgba","-"]);
    assert.equal(data.length,8*128*96*4);
    for(let frame=0;frame<8;frame++) {
      const pixel = (x,y) => (frame*128*96+y*128+x)*4;
      const at = pixel(64,48);
      assert.ok(data[pixel(64,22)+3]<8,format+" letterbox alpha");
      assert.ok(data[pixel(16,16)+2]>200 && data[pixel(16,16)+3]>245,format+" graphics");
      if(frame===0 || frame===7) assert.ok(data[at+3]<8,format+" gap "+frame);
      else assert.ok(data[at]>200 && data[at+3]>245,format+" clip "+frame);
    }
  }
});
