import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fingerprint } from "./freeze.mjs";

test("the reviewed candidate, runtime types, validator and fixtures move together",()=>{
  const expected=JSON.parse(readFileSync(new URL("./rc.9.sha256.json",import.meta.url)));
  assert.deepEqual(fingerprint(),expected);
});

test("each earlier candidate schema still matches its original review",()=>{
  const current=fingerprint();
  for (const n of [1,2,3,4,5,6,7,8]) {
    const reviewed=JSON.parse(readFileSync(new URL("./rc."+n+".sha256.json",import.meta.url)));
    const path="experiments/composition-1/kavio-1.0-rc."+n+".schema.json";
    assert.match(reviewed[path],/^[a-f0-9]{64}$/);
    assert.equal(current[path],reviewed[path],path);
  }
});
