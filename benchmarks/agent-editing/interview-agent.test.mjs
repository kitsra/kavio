import test from "node:test";
import assert from "node:assert/strict";
import { inspectEdit, planEdits } from "../../packages/render/editor/index.mjs";
import { interviewAgent } from "./interview-agent.mjs";
import { syntheticInterview } from "./select-interview.mjs";

const retrieve={queries:["funded","recruited","stopped"]};
const select={ids:[1,4,7]};
const short={start:900.5,end:903.5};
const correction={start:"current",end:"original",index:1127,word:"Kai"};
function fixture(...answers) {
  const project=syntheticInterview(),reports=[],messages=[];
  const agent=interviewAgent({predictJson:async request=>{
    messages.push(JSON.parse(request[1].content));
    return {content:JSON.stringify(answers.shift())};
  }},report=>reports.push(report));
  function apply(current,operations) {
    return planEdits(current,{baseRevision:inspectEdit(current).revision,operations},[project.source]).project;
  }
  return {agent,project,reports,messages,apply};
}

test("model search, choice and follow-ups consume the actual shortened cut and global word indices",async()=>{
  const {agent,project,reports,messages,apply}=fixture(retrieve,select,short,correction);
  const nominations=await agent.nominate(project);
  const cuts=nominations.map(n=>apply(project,n.operations));
  assert.deepEqual(cuts.map(c=>inspectEdit(c).frames),[96,96,96]);
  assert.equal(messages[1].choices.length,7);
  assert.ok(!JSON.stringify(messages).includes(project.source));
  await assert.rejects(agent.revise(cuts[0],0),/second clip/);
  const shortened=apply(cuts[1],await agent.revise(cuts[1],0));
  assert.equal(inspectEdit(shortened).frames,72);
  await assert.rejects(agent.revise(cuts[1],1),/second clip/);
  const final=apply(shortened,await agent.revise(shortened,1));
  assert.deepEqual(messages[3].current,short);
  assert.deepEqual(messages[3].words.map(w=>w.index),[1125,1126,1127,1128,1129]);
  assert.equal(inspectEdit(final).frames,84);
  assert.equal(final.words[1127].word,"Kai");
  assert.ok(cuts.every(c=>c.words[1127].word==="Kay"));
  await agent.complete(async()=>assert.equal(reports.at(-1).status,"pending"));
  assert.equal(reports.at(-1).status,"passed");
});

test("unknown terms, negation, unsupported quantities and reversed actions fail before delivery",async()=>{
  for (const answers of [[{queries:["absent","recruited","stopped"]}],
      [retrieve,{ids:[1,3,7]}],[retrieve,{ids:[1,2,7]}],[retrieve,{ids:[1,4,5]}],
      [retrieve,{ids:[1,4,7],override:true}]]) {
    const {agent,reports,project}=fixture(...answers);
    await assert.rejects(agent.nominate(project),/prediction failed/);
    assert.equal(reports.at(-1).status,"failed");
    assert.ok(!JSON.stringify(reports).includes("absent"));
    await assert.rejects(agent.complete());
  }
});

test("changed transcripts are denied before inference and name corrections cannot touch a different word",async()=>{
  const {agent,project,messages,apply,reports}=fixture(retrieve,select,short,{...correction,index:1128});
  const changed=structuredClone(project);
  changed.words[1].word="private";
  await assert.rejects(agent.nominate(changed),/generated interview/);
  assert.equal(messages.length,0);
  const nominations=await agent.nominate(project);
  const cut=apply(project,nominations[1].operations);
  const shortened=apply(cut,await agent.revise(cut,0));
  await assert.rejects(agent.revise(shortened,1),/restore-and-correct/);
  assert.equal(reports.at(-1).status,"failed");
  assert.ok(!JSON.stringify(reports).includes("private"));
});

test("incorrect arithmetic and restoring both boundaries never become a valid revision",async()=>{
  for (const [first,second] of [[{start:900.5,end:903.95}], [short,{...correction,start:"original"}],
    [short,{...correction,end:"unused"}], [short,{...correction,word:"Kay"}]]) {
    const {agent,project,apply,reports,messages}=fixture(retrieve,select,first,second);
    const nominations=await agent.nominate(project);
    const cut=apply(project,nominations[1].operations);
    if (!second) await assert.rejects(agent.revise(cut,0),/shorten/);
    else {
      const current=apply(cut,await agent.revise(cut,0));
      await assert.rejects(agent.revise(current,1),/restore-and-correct/);
    }
    assert.equal(messages[2].words,undefined);
    assert.equal(reports.at(-1).status,"failed");
    await assert.rejects(agent.complete());
  }
});

test("all four accepted predictions still require independent playback verification",async()=>{
  const {agent,project,apply,reports}=fixture(retrieve,select,short,correction);
  const cuts=await agent.nominate(project);
  const second=apply(project,cuts[1].operations);
  const shortened=apply(second,await agent.revise(second,0));
  await agent.revise(shortened,1);
  await assert.rejects(agent.complete(async()=>{throw Error("wrong frame");}),/wrong frame/);
  assert.equal(reports.at(-1).status,"failed");
  assert.equal(reports.at(-1).failure,"playback");
});
