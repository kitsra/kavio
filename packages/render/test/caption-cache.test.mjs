import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { renderComposition } from "../dist/index.js";
import { captionCache } from "../dist/caption-cache.js";

test("identical caption overlays reuse one screenshot through video changes, gaps and overlapping highlights",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-caption-cache-"));
  t.after(()=>rm(dir,{force:true,recursive:true}));
  const src=join(dir,"input.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","testsrc2=s=320x180:r=30:d=1","-c:v","libx264",src]);
  const video={type:"video",id:"v",asset:"v",startFrame:0,durationFrames:30};
  const caption={type:"caption",id:"c",startFrame:2,durationFrames:26,safeArea:"bottom",
    source:{kind:"inline",cues:[{startFrame:2,endFrame:20,text:"first second",words:[
      {text:"first",startFrame:2,endFrame:12},{text:"second",startFrame:10,endFrame:18}]}]},
    style:{fontFamily:"sans-serif",fontSize:21,color:"#fff",highlight:{mode:"word",color:"#ff0000"}}};
  const doc={version:"0.1",composition:{width:320,height:180,fps:30,durationFrames:30},
    assets:{v:{type:"video",src}},layers:[video,caption],exports:[{name:"test",format:"mp4",width:320,height:180}]};
  const render=async reuseCaptionFrames=>{
    const result=await renderComposition(doc,{outDir:dir,outputName:String(reuseCaptionFrames)+".mp4",
      preset:"test",renderMode:"browser-overlay",captureParallelism:1,reuseCaptionFrames});
    assert.equal(result.ok,true,JSON.stringify(result));
    return result;
  };
  const reference=await render(false), fast=await render(true);
  assert.equal(reference.timings.reusedCaptionFrames,undefined);
  assert.equal(fast.timings.reusedCaptionFrames,22);
  assert.deepEqual(await readFile(fast.outputPath),await readFile(reference.outputPath));
  assert.equal(captionCache({}, {...doc,layers:[video,{...caption,transitionIn:{type:"fade",durationFrames:3}}]}),undefined);
  assert.equal(captionCache({}, {...doc,layers:[video,{...caption,keyframes:{opacity:[{frame:0,value:0}]}}]}),undefined);
});

test("caption cache follows the core default and ignores word boundaries for line or plain paint",async()=>{
  for(const mode of [undefined,"word","none","line"]) {
    const calls=[];
    const caption={type:"caption",id:"words",startFrame:1,durationFrames:5,
      style:mode?{highlight:{mode}}:{},source:{kind:"inline",cues:[
        {startFrame:1,endFrame:4,text:"one two",words:[{text:"one",startFrame:1,endFrame:2},
          {text:"two",startFrame:2,endFrame:4}]}]}};
    const cache=captionCache({async renderFrame(frame) {
      calls.push(frame);
      return {frame,omitBackground:true};
    }},{layers:[{type:"video"},caption]});
    for(let i=0;i<7;i++) await cache.driver.renderFrame(i);
    assert.deepEqual(calls,mode==="none"||mode==="line"?[0,1,2,5,6]:[0,1,2,3,5,6]);
  }
});
