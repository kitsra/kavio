import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile, copyFile, appendFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { syntheticInterview,topics } from "./select-interview.mjs";
import { digest,selectInterview } from "./interview-selection.mjs";
import { reviewInterview,scoreReview } from "./interview-review.mjs";

function fixture(response={choices:[1,7,12]}) {
  const project=syntheticInterview(),reports=[],messages=[];
  const briefBytes=Buffer.from(JSON.stringify({media:"private-file.mp4",brand:{title:"internal-brand"},
    clips:[0,900,1796].map(start=>({start,end:start+4,title:"secret-title"})),
    words:project.words,localSelection:{topics,queries:["grant","recruited","plastic"]}}));
  const approval={version:1,kind:"generated",allowLocalQuotes:true,model:"local",modelDigest:digest("local"),
    briefSha256:digest(briefBytes),sourceSha256:digest("recording")};
  const options={briefBytes,approval,sourceSha256:approval.sourceSha256,project,
    record:report=>reports.push(report),loadModel:async()=>({metadata:{digest:digest("local")},predictJson:async request=>{
      messages.push(request);
      return {content:JSON.stringify(response)};
    }})};
  return {options,messages,reports};
}

test("only the approved questions and shortlisted text reach local inference",async()=>{
  const {options,messages,reports}=fixture();
  const result=await selectInterview(options);
  assert.deepEqual(result.map(c=>[c.start,c.end]),[[0,4],[900,904],[1796,1800]]);
  assert.equal(messages.length,1);
  const input=JSON.parse(messages[0][1].content);
  assert.deepEqual(Object.keys(input),["topics","choices"]);
  assert.equal(input.choices.length,12);
  for(const choice of input.choices) assert.deepEqual(Object.keys(choice),["choice","text"]);
  for(const privateText of ["private-file.mp4","internal-brand","secret-title","regional office",options.project.source])
    assert.ok(!JSON.stringify(messages).includes(privateText));
  assert.equal(reports[0].status,"passed");
  assert.ok(!JSON.stringify(reports).includes("Kay"));
});

test("approval, transcript, brand, model and recording drift block prediction",async()=>{
  for(const change of [
    o=>{delete o.approval.allowLocalQuotes;},o=>{o.approval.kind="unchecked";},
    o=>{o.approval.modelDigest=digest("replacement");},o=>{o.sourceSha256=digest("different recording");},
    o=>{o.project.words[0].word="different";},
    o=>{o.briefBytes=Buffer.from(o.briefBytes.toString().replace("internal-brand","replacement"));}
  ]) {
    const {options,messages,reports}=fixture();
    change(options);
    await assert.rejects(selectInterview(options),/failed at/);
    assert.equal(messages.length,0);
    assert.equal(reports[0].requests,0);
    assert.equal(reports[0].status,"failed");
  }
});

test("wrong and malformed nominations stay failed without leaking the response",async()=>{
  for(const answer of [{choices:[7,1,12]},{choices:[1,1,12]},{choices:[1,7,22]},
    {choices:[1,7,12],reason:"private note"},{choices:["private note",7,12]}]) {
    const {options,reports}=fixture(answer);
    await assert.rejects(selectInterview(options),/failed at/);
    assert.equal(reports[0].requests,1);
    assert.equal(reports[0].status,"failed");
    if (answer.choices[0]===7) assert.deepEqual(reports[0].missedTopics,[1,2]);
    assert.ok(!JSON.stringify(reports).includes("private note"));
  }
});

const ratings={pacing:true,captions:true,framing:true,speaker:true,brand:true};
test("every cut needs a decision, failures need a bounded frame and interventions need notes",()=>{
  const rows=["clip1","clip2","clip3","short","final"].map(label=>({
    label,sha256:digest(label),revision:digest("project"+label),frames:72}));
  const evidence={kind:"generated",rows};
  const review={version:1,reviewer:"private",interventions:1,exports:rows.map(row=>({...row,...ratings}))};
  assert.throws(()=>scoreReview(review,evidence),/intervention/);
  review.interventionNotes="private manual correction";
  const item=review.exports[4];
  item.captions=null;
  assert.throws(()=>scoreReview(review,evidence),/criterion/);
  item.captions=false;
  item.notes="private rejection";
  item.issueFrame=72;
  assert.throws(()=>scoreReview(review,evidence),/frame/);
  item.issueFrame=71;
  const report=scoreReview(review,evidence);
  assert.equal(report.decision,"rejected");
  assert.equal(report.accepted,4);
  assert.equal(report.rejected.captions,1);
  assert.ok(!JSON.stringify(report).includes("private"));
  item.label="clip1";
  assert.throws(()=>scoreReview(review,evidence),/artifact/);
});

const generated=process.env.KAVIO_GENERATED_INTERVIEW_REVIEW;
test("a real five-export review detects substitution of the final video, project or selection",
  {skip:!generated},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-interview-score-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=name=>join(dir,name);
  const brief=join(generated,"brief.json"),approval=join(generated,"approval.json");
  assert.equal(JSON.parse(await readFile(approval)).kind,"generated");
  const copy=name=>copyFile(join(generated,"run",name),path(name));
  for (const name of ["review.json","evidence.json","selection.json"]) await copy(name);
  const score=()=>reviewInterview(dir,brief,approval);
  await assert.rejects(score(),/reviewer/);
  const review=JSON.parse(await readFile(path("review.json")));
  for(const item of review.exports) {
    Object.assign(item,ratings);
    for(const extension of ["json","mp4"]) await copy(item.label+"."+extension);
  }
  await writeFile(path("review.json"),JSON.stringify({...review,reviewer:"synthetic test",interventions:0}));
  assert.equal((await score()).accepted,5);
  for (const name of ["final.mp4","final.json","selection.json"]) {
    if(name==="final.json") {
      const current=JSON.parse(await readFile(path(name)));
      current.words[0].word="changed";
      await writeFile(path(name),JSON.stringify(current));
    } else await appendFile(path(name),name==="selection.json"?" ":"changed");
    await assert.rejects(score(),/changed|selection/);
    await copy(name);
  }
});
