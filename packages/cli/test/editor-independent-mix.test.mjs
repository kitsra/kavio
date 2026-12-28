import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFile,mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {applyEdits,editIdentity,editDiff,inspectEdit,composition,validateProject} from "../../render/editor/index.mjs";
import {renderEdit} from "../../render/editor/incremental.mjs";
import {renderComposition} from "@kitsra/kavio-render";
import {evaluateAudioFrame} from "@kitsra/kavio-core";
import {planAudioMix} from "../../ffmpeg/dist/index.js";
import {validateComposition} from "@kitsra/kavio-schema";
const clip={id:"bed",sourceIndex:1,startFrame:15,offsetFrames:30,durationFrames:30,volume:0.5,pan:-1,fadeInFrames:3,fadeOutFrames:3};
const fixture=()=>({version:2,width:160,height:90,duration:4,fps:30,words:[],captions:false,
  sources:["a.mp4","b.mp4"].map((source,i)=>({source,offset:i*2,duration:2,audio:true})),
  scenes:[{id:"one",sourceIndex:0,start:1,end:2,audioMuted:true},{id:"two",sourceIndex:0,start:0,end:1,audioMuted:true}],
  audioClips:[{...clip}]});

test("independent lanes retain output timing and revision-safe controls",()=>{
  const p=fixture();
  assert.throws(()=>planAudioMix({fps:30,tracks:[],mixMode:"surprise"}),/mixMode/);
  validateProject(p);
  const doc=composition(p,["a.mp4","b.mp4"]);
  assert.equal(doc.audioMix,"sum");
  assert.equal(validateComposition({...doc,audioMix:"unknown"}).ok,false);
  const lane=frame=>evaluateAudioFrame(doc,frame).find(v=>v.src==="b.mp4");
  assert.equal(lane(14),undefined);
  assert.equal(lane(15).volume,0);
  assert.equal(lane(30).volume,0.5);
  assert.equal(lane(30).sourceFrame,45);
  assert.equal(lane(45),undefined);
  const before=inspectEdit(p);
  const next=applyEdits(p,{baseRevision:before.revision,operations:[{op:"set_audio_clips",clips:[{...clip,muted:true}]}]});
  assert.equal(inspectEdit(next).audioClips[0].muted,true);
  assert.equal(editDiff(p,next).audioClipsChanged,true);
  assert.equal(p.audioClips[0].muted,undefined);
  assert.throws(()=>applyEdits(next,{baseRevision:before.revision,operations:[{op:"set_audio_clips",clips:[]}]}),/changed/);
  const clear=applyEdits(next,{baseRevision:inspectEdit(next).revision,operations:[{op:"set_audio_clips",clips:[]}]});
  assert.equal(clear.audioClips,undefined);
  assert.equal(composition(clear,["a.mp4","b.mp4"]).audioMix,undefined);
  for(const patch of [{sourceIndex:2},{offsetFrames:31},{startFrame:31},{startFrame:1.5},{durationFrames:0},
    {muted:0},{pan:NaN},{volume:2},{fadeInFrames:31},{fadeOutFrames:-1},{id:""},{path:"/tmp/x"}]){
    assert.throws(()=>validateProject({...p,audioClips:[{...clip,...patch}]}),/audioClips/);
  }
  assert.throws(()=>validateProject({...p,audioClips:[clip,clip]}),/unique/);
  assert.throws(()=>validateProject({...p,audioClips:Array(33).fill(clip)}),/32/);
  assert.throws(()=>validateProject({...p,scenes:[p.scenes[0]]}),/picture timeline/);
});

const ffmpeg=args=>execFileSync("ffmpeg",["-nostdin","-v","error",...args]);
function levels(file){
  const pcm=ffmpeg(["-i",file,"-map","0:a:0","-ar","48000","-ac","2","-f","f32le","-"]);
  return (channel,frame)=>{
    let sum=0;
    for(let i=frame*1600; i<(frame+1)*1600;i++) sum+=pcm.readFloatLE(i*8+channel*4)**2;
    return Math.sqrt(sum/1600);
  };
}
test("a panned lane spans a reversed scene order and cache reuse isolates overlapping edits",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-independent-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const p=fixture();
  const paths=p.sources.map(({source})=>join(dir,source));
  for (const [i,path] of paths.entries()) ffmpeg(["-f","lavfi","-i","color=black:s=160x90:r=30:d=2",
    "-f","lavfi","-i",i?"aevalsrc=if(gte(t\\,1)\\,0.1*sin(440*2*PI*t)\\,0):s=48000:d=2":"sine=frequency=200:sample_rate=48000:duration=2",
    "-c:v","libx264","-c:a","aac",path]);
  const run=(name,clips,settings)=>renderEdit({...p,audioClips:clips},paths,join(dir,"cache"),join(dir,name+".mp4"),false,true,"software",settings);
  const {sourceDigest}=await editIdentity(p,paths);
  const pinned=name=>renderEdit(p,paths,join(dir,"cache"),join(dir,name+".mp4"),false,true,
    "software",undefined,"auto",sourceDigest);
  const verified=await pinned("verified");
  assert.equal(verified.sourceDigest,sourceDigest);
  assert.ok(levels(verified.output)(0,30)>0.05);
  const warm=await pinned("verified-warm");
  assert.deepEqual(warm.reused,["one","two"]);
  assert.equal(warm.soundtrackReused,true);
  const base=await run("base",[]);
  assert.deepEqual(base.rendered,["one","two"]);
  const first=await run("first",[clip],{joinFadeMs:30});
  assert.deepEqual(first.reused,["one","two"]);
  assert.equal(first.soundtrackReused,false);
  const read=levels(first.output);
  for (const n of [20,29,30,40]) {
    assert.ok(read(0,n)>0.05,"left channel should continue over the join at "+n);
    assert.ok(read(1,n)<0.002);
  }
  assert.ok(read(0,10)<0.001 && read(0,48)<0.001 && read(0,15)<read(0,20)*0.4);
  const other={...clip,id:"right",pan:1,volume:0.25};
  const mixed=await run("mixed",[clip,other]);
  assert.deepEqual(mixed.reused,["one","two"]);
  assert.equal(mixed.soundtrackReused,false);
  const both=levels(mixed.output);
  assert.ok(Math.abs(both(0,30)-read(0,30))<0.003);
  assert.ok(Math.abs(both(1,30)/both(0,30)-0.5)<0.05);
  assert.equal((await run("repeat",[clip,other])).soundtrackReused,true);
  const mastered=await run("mastered",[clip,other],{targetLufs:-20,joinFadeMs:20});
  assert.deepEqual(mastered.reused,["one","two"]);
  assert.equal(mastered.soundtrackReused,false);
  assert.ok(Math.abs(mastered.mix.integratedLufs+20)<1,JSON.stringify(mastered.mix));
  const masteredLevels=levels(mastered.output);
  assert.ok(Math.abs(masteredLevels(1,30)/masteredLevels(0,30)-0.5)<0.05);
  const muted=await run("muted",[clip,{...other,muted:true}]);
  assert.equal(muted.soundtrackReused,false);
  assert.ok(levels(muted.output)(1,30)<0.002);
  const rendered=await renderComposition(composition({...p,audioClips:[clip,other]},paths),
    {preset:"cut",renderMode:"ffmpeg-direct",outDir:dir,outputName:"canonical.mp4"});
  assert.ok(rendered.ok,JSON.stringify(rendered));
  const canonical=levels(rendered.outputPath);
  for (const n of [10,20,29,30,40,48]) for (const ch of [0,1])
    assert.ok(Math.abs(canonical(ch,n)-both(ch,n))<0.004,"canonical and incremental sample levels should agree");
  // Only the independent audio lane references the second recording.
  await copyFile(paths[0],paths[1]);
  await assert.rejects(pinned("wrong-sound"),{code:"SOURCE_MISMATCH"});
});
