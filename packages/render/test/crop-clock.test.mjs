import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { evaluateSubjectCropFocus } from "../../core/dist/index.js";
import { renderComposition } from "../dist/index.js";

const crop = {mode:"subject", keyframes:[{frame:1,x:0,y:0.5},{frame:5,x:1,y:0.5}]};

test("crop focus holds endpoints and interpolates unsorted keys without mutating them", () => {
  const keys = [...crop.keyframes].reverse();
  const focus = frame => evaluateSubjectCropFocus({...crop,keyframes:keys},frame).x;
  assert.deepEqual(Array.from({length:7},(_,i)=>focus(i)), [0,0,0.25,0.5,0.75,1,1]);
  assert.equal(keys[0].frame,5);
  assert.equal(evaluateSubjectCropFocus({...crop,keyframes:[{...keys[1],easing:"inQuad"},keys[0]]},3).x,0.25);
});

test("forward, reversed and frozen footage retain the output-local subject crop clock", async t => {
  const dir = await mkdtemp(join(tmpdir(),"kavio-crop-clock-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const src = join(dir,"input.mp4");
  const run = args=>execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",["-nostdin","-v","error",...args]);
  // Horizontal luma ramp identifies crop offset. Numbered brightness steps identify source time.
  run(["-f","lavfi","-i","nullsrc=s=320x90:r=30,geq=lum='30+X/2+4*N':cb=128:cr=128",
    "-frames:v","7","-c:v","libx264","-bf","0","-crf","0",src]);
  const layer = {id:"clip",type:"video",asset:"input",startFrame:0,durationFrames:7,
    position:{x:0,y:0},size:{width:160,height:90},fit:"cover",crop};
  const doc = {version:"0.1",composition:{width:160,height:90,fps:30,durationFrames:7,background:"#000000"},
    assets:{input:{type:"video",src}},layers:[layer],exports:[{name:"sample",format:"mp4",width:160,height:90,crf:10}]};
  for (const [reverse,playbackRate,easing] of [[false,1,"linear"],[true,1,"linear"],[true,0,"linear"],[true,1,"inQuad"],[false,0,"outCubic"],[true,1,"hold"],[false,0,"hold"]]) {
    layer.crop = {...crop,keyframes:[{...crop.keyframes[0],easing},crop.keyframes[1]]};
    Object.assign(layer,{reverse,playbackRate});
    const result = await renderComposition(doc,{renderMode:"ffmpeg-direct",preset:"sample",outDir:dir,outputName:`crop-${reverse}-${playbackRate}-${easing}.mp4`});
    assert.ok(result.ok,JSON.stringify(result.errors));
    const data = run(["-i",result.outputPath,"-vf","extractplanes=y","-f","rawvideo","-"]);
    assert.equal(data.length,7*160*90);
    for(let f=0;f<7;f++){
      const expected = 70 + 80*evaluateSubjectCropFocus(layer.crop,f).x + 4*(reverse ? 6-f : f)*playbackRate;
      const actual = data[f*160*90+45*160+80];
      assert.ok(Math.abs(expected-actual)<=3,JSON.stringify({reverse,playbackRate,f,expected,actual}));
    }
  }
});

test("prepared subject tracks support out-of-order seeks and snapshot their inputs",async()=>{
  const {createSubjectCropEvaluator}=await import("@kitsra/kavio-core");
  const crop={mode:"subject",keyframes:[{frame:20,x:1,y:0},{frame:0,x:0,y:1,easing:"inQuad"}]};
  const at=createSubjectCropEvaluator(crop);
  crop.keyframes[0].x=0;
  assert.deepEqual([at(22),at(10),at(-1),at(20)],[{x:1,y:0},{x:0.25,y:0.75},{x:0,y:1},{x:1,y:0}]);
});
