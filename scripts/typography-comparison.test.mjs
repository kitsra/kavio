import test from "node:test";
import assert from "node:assert/strict";
import {compareInk} from "./typography-comparison.mjs";

test("ink comparison separates translation, missing text and background color",()=>{
  const reference=Buffer.alloc(10*10*3);
  reference.set([255,255,255],33);
  reference.set([228,82,51],3);
  const candidate=Buffer.alloc(reference.length);
  candidate.set([255,255,255],102);
  const report=compareInk(reference,candidate,10,10);
  assert.deepEqual(report.reference.box,[1,1,2,2]);
  assert.deepEqual(report.best,{dx:3,dy:2,residual:0});
  assert.equal(report.unshifted,1);
  assert.equal(compareInk(reference,Buffer.alloc(reference.length),10,10).candidate.center,null);
  assert.throws(()=>compareInk(reference,candidate,9,10));
});
