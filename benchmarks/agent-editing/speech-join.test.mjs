import assert from "node:assert/strict";
import test from "node:test";
import { compareNeighbor } from "./speech-join.mjs";

test("speech alignment accepts a retained neighbor and rejects silence, substitution and two-frame drift",()=>{
  const word={start:0.5,end:0.7};
  const source=new Int16Array(8000);
  let seed=5;
  for(let i=4000;i<5600;i++) {
    seed=Math.imul(seed,1664525)+1013904223|0;
    source[i]=seed>>16;
  }
  const output=new Int16Array(8000);
  const measure=()=>compareNeighbor(source,output,word,0.2,30);
  assert.throws(measure,/speech mismatch/);
  output.set(source.subarray(4000,5600).slice().reverse(),2400);
  assert.throws(measure,/speech mismatch/);
  output.set(source.subarray(4000,5600),2400);
  assert.deepEqual(measure(),{correlation:1,offsetSamples:0});
  output.fill(0);
  output.set(source.subarray(4000,5600),2800);
  assert.throws(measure,/drift exceeds one frame/);
});
