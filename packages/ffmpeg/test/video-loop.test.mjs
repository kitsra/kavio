import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import test from "node:test";
import {planBaseVideo, renderFfmpegArgs} from "../dist/index.js";

const ffmpeg=process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg";
const ff=(...args)=>execFileSync(ffmpeg,["-v","error",...args],{maxBuffer:8*1024*1024});

test("trimmed video loops select the combined source interval before rate conversion and reverse afterwards",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-ffmpeg-video-loop-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=join(dir,"source.mp4");
  // Four unambiguous source samples. The selected combined range is [2,4),
  // so its loop must be 110,150,110,150… rather than include source frame 0.
  ff("-f","lavfi","-i","nullsrc=s=32x18:r=30,geq=lum='30+40*N':cb=128:cr=128",
    "-frames:v","4","-c:v","libx264","-bf","0","-pix_fmt","yuv420p",source);
  const render=reverse=>{
    const plan=planBaseVideo({
      asset:{src:source,trimStartFrames:1,trimEndFrames:4,loop:true},
      layer:{id:"looped cut",asset:"source",durationFrames:6,offsetFrames:1,playbackRate:1,reverse,fit:"fill"},
      output:{width:32,height:18},fps:30
    });
    const output=join(dir,reverse?"reverse.mp4":"forward.mp4");
    ff(...renderFfmpegArgs(plan),"-map","[looped_cut_base]","-frames:v","6","-c:v","libx264","-bf","0",output);
    return ff("-i",output,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");
  };
  const close=(actual,expected,label)=>assert.ok(Math.abs(actual-expected)<=6,`${label}: expected ${expected}, got ${actual}`);
  const forward=render(false), reverse=render(true);
  assert.equal(forward.length,6);
  assert.equal(reverse.length,6);
  for(let frame=0;frame<6;frame++) {
    close(forward[frame],frame%2===0?110:150,`forward frame ${frame}`);
    close(reverse[frame],frame%2===0?150:110,`reverse frame ${frame}`);
  }
});

test("whole-file looping uses input repetition without losing H.264 B-frame presentation order",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-ffmpeg-whole-loop-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=join(dir,"bframes.mp4"), output=join(dir,"output.mp4");
  ff("-f","lavfi","-i","nullsrc=s=32x18:r=30,geq=lum='40+20*N':cb=128:cr=128",
    "-frames:v","4","-c:v","libx264","-bf","3","-x264-params","bframes=3:b-adapt=0:keyint=4:min-keyint=4:scenecut=0",
    "-pix_fmt","yuv420p",source);
  const plan=planBaseVideo({
    asset:{src:source,loop:true},
    layer:{id:"whole",asset:"source",durationFrames:8,playbackRate:1,fit:"fill"},
    output:{width:32,height:18},fps:30
  });
  const args=renderFfmpegArgs(plan);
  assert.deepEqual(args.slice(0,4),["-stream_loop","-1","-t","0.266667"],"whole-file loop is an input operation");
  ff(...args,"-map","[whole_base]","-frames:v","8","-c:v","libx264","-bf","0",output);
  const sourceFrames=ff("-i",source,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");
  const looped=ff("-i",output,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");
  assert.equal(sourceFrames.length,4);
  assert.equal(looped.length,8);
  for(let frame=0;frame<8;frame++)
    assert.ok(Math.abs(looped[frame]-sourceFrames[frame%4])<=6,`looped B-frame ${frame} presentation mismatch`);
});

test("finite trims avoid keyframe preroll for fractional rates and freeze frames without allocating a loop cache",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-ffmpeg-finite-clock-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const source=join(dir,"source.mp4");
  ff("-f","lavfi","-i","nullsrc=s=32x18:r=30,geq=lum='30+20*N':cb=128:cr=128",
    "-frames:v","8","-c:v","libx264","-bf","3","-x264-params","bframes=3:b-adapt=0:keyint=8:min-keyint=8:scenecut=0",
    "-pix_fmt","yuv420p",source);
  const reference=ff("-i",source,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");
  assert.equal(reference.length,8);
  const render=(id,layer,frames)=>{
    const plan=planBaseVideo({asset:{src:source,trimStartFrames:2,trimEndFrames:7,loop:true},layer:{id,asset:"source",fit:"fill",...layer},output:{width:32,height:18},fps:30});
    const args=renderFfmpegArgs(plan);
    assert(!args.join(" ").includes("loop=loop=-1:size=5:start=0"),`${id} must not allocate a loop cache when all requested source samples fit`);
    const output=join(dir,id+".mp4");
    ff(...args,"-map",`[${id}_base]`,`-frames:v`,String(frames),"-c:v","libx264","-bf","0",output);
    return ff("-i",output,"-vf","scale=1:1","-pix_fmt","gray","-f","rawvideo","-");
  };
  const fractional=render("fractional",{durationFrames:2,playbackRate:1.5},2);
  assert.equal(fractional.length,2);
  for(let frame=0;frame<2;frame++)
    assert.ok(Math.abs(fractional[frame]-reference[2+Math.floor(frame*1.5)])<=6,`fractional frame ${frame} must use exact finite-trim source index`);
  const frozen=render("freeze",{durationFrames:3,playbackRate:0},3);
  assert.equal(frozen.length,3);
  for(const sample of frozen)
    assert.ok(Math.abs(sample-reference[2])<=6,"freeze must hold the exact first trimmed source frame without preroll");
});
