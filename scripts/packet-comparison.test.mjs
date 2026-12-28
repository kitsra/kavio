import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {comparePackets,videoPackets} from "./packet-comparison.mjs";

test("packet comparisons require aligned clocks and distinguish demux from display order",()=>{
  const a=[0,2,1].map((pts,i)=>({pts_time:String(pts),dts_time:String(i-1),data_hash:"a"}));
  const b=structuredClone(a);
  b[1].data_hash=b[2].data_hash="b";
  assert.deepEqual(comparePackets(a,b),{packets:3,changed:2,first:{index:1,ptsSeconds:2,dtsSeconds:0},earliestPtsSeconds:1});
  b[1].pts_time="3";
  assert.throws(()=>comparePackets(a,b),/timing diverged/);
  assert.throws(()=>comparePackets(a,b.slice(1)),/packet counts/);
});

test("video packet hashes survive container remuxing",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-packet-check-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const a=join(dir,"input.mp4"), b=join(dir,"copy.mov");
  execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i","testsrc2=s=96x64:r=10:d=1","-c:v","libx264",a]);
  execFileSync("ffmpeg",["-nostdin","-v","error","-i",a,"-c:v","copy","-metadata","title=remux",b]);
  assert.deepEqual(comparePackets(videoPackets(a),videoPackets(b)),{packets:10,changed:0,first:null,earliestPtsSeconds:null});
});
