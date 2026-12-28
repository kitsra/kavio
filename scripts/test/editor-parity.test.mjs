import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePackedCuts, checkPackedCaption } from "../editor-parity.mjs";

test("packed cut comparison rejects a changed frame, wrong tone and extra frame",t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-parity-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  function sample(name,filter,hz=600,frames=30) {
    const file=join(dir,name+".mp4");
    execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=320x180:r=30:d=1.1",
      "-f","lavfi","-i","sine=frequency="+hz+":sample_rate=48000:duration=1",
      "-vf",filter,"-frames:v",String(frames),"-c:v","libx264","-c:a","aac",file]);
    return file;
  }
  const ref=sample("ref","null");
  assert.deepEqual(comparePackedCuts(ref,ref),{frames:30,worstFrameMeanLumaError:0,samples:48000,relativeAudioRmsError:0});
  assert.throws(()=>comparePackedCuts(ref,sample("flash","negate=enable='eq(n,15)'")),/worstFrameMeanLumaError/);
  assert.throws(()=>comparePackedCuts(ref,sample("tone","null",440)),/relativeAudioRmsError/);
  assert.throws(()=>comparePackedCuts(ref,sample("long","null",600,31)),/strictly equal/);
});

test("the caption check rejects missing ink, a shifted boundary and changed sound", t => {
  const dir = mkdtempSync(join(tmpdir(),"kavio-cue-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  function sample(name, start, end, hz=600) {
    const file = join(dir,name+".mp4");
    execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","color=black:s=320x180:r=30:d=1",
      "-f","lavfi","-i","sine=frequency="+hz+":sample_rate=48000:duration=1",
      "-vf","drawbox=x=150:y=154:w=18:h=8:color=white:t=fill:enable='between(n,"+start+","+end+")'",
      "-c:v","libx264","-c:a","aac",file]);
    return file;
  }
  const ref = sample("off",31,32);
  const correct = sample("on",3,17);
  assert.equal(checkPackedCaption(ref,correct).minActivePixels,144);
  assert.throws(()=>checkPackedCaption(ref,ref),/frame 3/);
  assert.throws(()=>checkPackedCaption(ref,sample("early",2,17)),/frame 2/);
  assert.throws(()=>checkPackedCaption(ref,sample("late",3,18)),/frame 18/);
  assert.throws(()=>checkPackedCaption(ref,sample("changed",3,17,440)),/changed decoded audio/);
});
