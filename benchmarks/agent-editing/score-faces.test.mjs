import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync,readFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreFaces,evaluateVision } from "./score-faces.mjs";

const face=x=>({x,y:0.25,width:0.375,height:0.25});
const rows=(...frames)=>frames.map((faces,i)=>({time:i/4,faces}));
test("one-to-one matches include IoU 0.5 and work independently of detection order",()=>{
  const truth=rows([face(0.125),face(0.25)]);
  // First truth can take either box. Only the first detection fits the second.
  for (const boxes of [[face(0.25),face(0)],[face(0),face(0.25)]])
    assert.equal(scoreFaces(truth,rows(boxes)).matched,2);
  assert.equal(scoreFaces(truth,rows([face(0.25)])).missed,1);
  assert.equal(scoreFaces(rows([face(0)]),rows([face(0.126)])).matched,0);
});
test("duplicate detections, missed faces and detections on empty frames remain visible",()=>{
  const truth=rows([face(0)],[face(0.5)],[],[]);
  const actual=rows([face(0),face(0)],[],[face(0.25)],[]);
  assert.deepEqual(scoreFaces(truth,actual),{version:1,hz:4,iou:0.5,samples:4,expected:2,
    detected:3,matched:1,missed:1,extra:2,empty:2,emptyFramesWithDetections:1,precision:1/3,recall:0.5});
  const empty=scoreFaces(rows([]),rows([]));
  assert.equal(empty.recall,null);
  assert.equal(empty.precision,null);
});
test("incomplete labels, invalid rectangles and mismatched sources fail closed",async()=>{
  for (const bad of [[],rows([],[]),[{time:0.25,faces:[]}],rows([face(0.7)]),
    rows([face(NaN)]),rows(Array(65).fill(face(0)))]) {
    assert.throws(()=>scoreFaces(bad,rows([])));
    assert.throws(()=>scoreFaces(rows([]),bad));
  }
  await assert.rejects(evaluateVision(new URL(import.meta.url),{version:1,sha256:"a".repeat(64)}),/digest/);
});
test("Swift Vision samples an empty one-second recording four times",{
  skip:process.env.KAVIO_VISION_E2E!=="1" || process.platform!=="darwin"
},async t=>{
  const dir=mkdtempSync(join(tmpdir(),"kavio-score-faces-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"blank.mp4");
  execFileSync("ffmpeg",["-v","error","-f","lavfi","-i","color=blue:s=320x180:r=24:d=1","-c:v","libx264",file]);
  const sha256=createHash("sha256").update(readFileSync(file)).digest("hex");
  const result=await evaluateVision(file,{version:1,sha256,samples:rows([],[],[],[])});
  assert.equal(result.empty,4);
  assert.equal(result.detected,0);
  assert.equal(result.recall,null);
});
