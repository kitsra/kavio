import test from "node:test";
import assert from "node:assert/strict";
import {predictExcerpts} from "./select-interview.mjs";

function model(answer) {
  return {async predictJson(messages) {
    const {choices,topics}=JSON.parse(messages[1].content);
    assert.equal(choices.length,12);
    assert.equal(topics.length,3);
    for (const quote of choices) assert.deepEqual(Object.keys(quote),["choice","text"]);
    return {content:JSON.stringify(answer)};
  }};
}

test("predicting distinct but incorrect statements cannot start delivery",async()=>{
  for (const [answer,stage] of [
    [{choices:[1,6,12]},"range"], // a negation
    [{choices:[1,4,12]},"range"], // the wrong number
    [{choices:[1,7,8]},"range"],  // buying instead of selling
    [{choices:[1,7,7]},"selection"],
    [{choices:[1,7,12],start:0},"shape"]
  ]) {
    const result=await predictExcerpts(model(answer));
    assert.equal(result.report.stage,stage);
    assert.equal(result.report.status,"failed");
    assert.equal(result.clips,undefined);
  }
});

test("reordered topics must select the same exact word spans in the requested order",async()=>{
  const first=await predictExcerpts(model({choices:[1,7,12]}));
  const second=await predictExcerpts(model({choices:[12,1,7]}),true);
  assert.equal(first.report.status,"passed");
  assert.deepEqual(second.clips,first.clips);
  assert.deepEqual(first.clips.map(c=>[c.start,c.end]),[[0,4],[900,904],[1796,1800]]);
  const wrong=await predictExcerpts(model({choices:[1,7,12]}),true);
  assert.equal(wrong.report.errors.length,3);
});
