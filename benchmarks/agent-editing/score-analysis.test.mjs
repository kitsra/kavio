import { execFileSync, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import assert from "node:assert/strict";
import { inspectEdit } from "../../packages/render/editor/operations.mjs";
import { analyzeEdit, rttmProvider } from "../../packages/render/editor/analysis.mjs";
import { assignSpeakers } from "./speaker-assignment.mjs";
import { scoreAnalysis } from "./score-analysis.mjs";

function optimum(matrix, i=0, used=new Set()) {
  if (i===matrix.length) return 0;
  let best=optimum(matrix,i+1,used);
  for (const [j,weight] of matrix[i].entries()) {
    if (used.has(j)) continue;
    used.add(j);
    best=Math.max(best,weight+optimum(matrix,i+1,used));
    used.delete(j);
  }
  return best;
}

test("anonymous assignments match exhaustive search including ties, empty and rectangular cases",()=>{
  function check(matrix) {
    const overlap=new Map(matrix.map((row,i)=>[String(i),new Map(row.map((v,j)=>[String(j),v]))]));
    const mapping=assignSpeakers(overlap);
    assert.equal(new Set(mapping.values()).size,mapping.size);
    let sum=0;
    for (const [actual,expected] of mapping) {
      assert.ok(matrix[expected][actual]>0);
      sum+=matrix[expected][actual];
    }
    assert.equal(sum,optimum(matrix));
  }
  check([]);
  check([[8,7],[7,0]]); // Greedy assignment would lose six seconds.
  for (let rows=1;rows<=5;rows++) for (let cols=1;cols<=5;cols++)
    for (let seed=0;seed<12;seed++)
      check(Array.from({length:rows},(_,i)=>Array.from({length:cols},(_,j)=>
        ((i+1)*(j+seed+2)+seed)%7)));
});

const sources=[0,2].map(offset=>({source:"take"+offset+".mp4",duration:2,offset,audio:true}));
const project={version:2,duration:4,sources,width:320,height:180,fps:30,
  scenes:[{id:"s1",start:0,end:2,sourceIndex:0},{id:"s2",start:2,end:4,sourceIndex:1}],
  words:[0,1,2,3].map(i=>({word:"private",start:i+0.2,end:i+0.4}))};
const revision=inspectEdit(project).revision;
const sha256=["a".repeat(64),"b".repeat(64)];
const turn=(speaker,start,end)=>({speaker,start,end});
function fixture() {
  const turns=[[turn("host",0,1),turn("guest",1,2)],[turn("guest",0,1),turn("host",1,2)]];
  const queries=[{query:"private",speaker:"host",spans:[[0,0],[3,3]]},
    {query:"private",speaker:"unknown-0",spans:[]}];
  const speakers={turns:rttmProvider(
    "SPEAKER take 1 0 1 <NA> <NA> cluster0 <NA> <NA>\nSPEAKER take 1 1 1 <NA> <NA> cluster1 <NA> <NA>"
  ).diarize()};
  const report={version:1,revision,recordings:sha256.map((hash,sourceIndex)=>({
    sourceIndex,duration:2,sha256:hash,speakers:structuredClone(speakers)
  }))};
  return {report,reference:{version:2,revision,sha256,turns,queries}};
}

test("source-local RTTM IDs can swap without hiding identity failures or exposing private data",()=>{
  const {reference,report}=fixture();
  const original=structuredClone(report);
  const score=scoreAnalysis(project,report,reference);
  assert.equal(score.speech.errorRate,1);
  assert.equal(score.retrieval.recall,0);
  assert.equal(score.anonymous.speech.errorRate,0);
  assert.deepEqual(score.anonymous.retrieval,{expected:2,found:2,correct:2,precision:1,recall:1});
  assert.deepEqual(original,report);
  assert.doesNotMatch(JSON.stringify(score),/private|host|guest|cluster|take|aaaa|bbbb/);
});

test("split speakers, duplicate turns, overlap, silence and unassigned IDs remain measurable",()=>{
  const {reference,report}=fixture();
  report.recordings[0].speakers.turns=[
    turn("cluster0",0,0.75),turn("cluster0",0.25,0.5),turn("host",0.75,1),
    turn("cluster1",1,2),turn("extra",1,1.5)
  ];
  const score=scoreAnalysis(project,report,reference).anonymous;
  assert.deepEqual(score.speech,{referenceSeconds:4,missed:0,falseAlarm:0.5,confusion:0.25,errorRate:0.1875});
  assert.equal(score.retrieval.precision,1);
  reference.turns=[[],[]];
  const silent=scoreAnalysis(project,report,reference).anonymous;
  assert.equal(silent.speech.errorRate,null);
  assert.equal(silent.speech.falseAlarm,4.5);
  assert.equal(silent.retrieval.found,0);
});

test("v2 refuses changed source order, revisions, incomplete hashes and oversized label sets",()=>{
  const {reference,report}=fixture();
  for (const patch of [{version:3},{sha256:[...sha256].reverse()},{sha256:[]},{revision:"old"}])
    assert.throws(()=>scoreAnalysis(project,report,{...reference,...patch}),/v2 reference/);
  assert.throws(()=>scoreAnalysis({...project,width:640},report,reference),{code:"STALE_REVISION"});
  report.recordings[0].speakers.turns=Array.from({length:129},(_,i)=>turn(String(i),0,1));
  assert.throws(()=>scoreAnalysis(project,report,reference),/Too many speakers/);
});

test("CLI checks actual mixed recordings against offline analysis before scoring",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"kavio-score-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {reference,report}=fixture();
  const paths=sources.map(s=>join(dir,s.source));
  for (const [i,path] of paths.entries()) {
    execFileSync("ffmpeg",["-nostdin","-v","error","-f","lavfi","-i",
      "color=c="+(i?"blue":"red")+":s=320x180:r=30:d=2","-f","lavfi","-i",
      "sine=f=440:d=1[a];sine=f=660:d=1[b];[a][b]concat=n=2:v=0:a=1",
      "-c:v","libx264","-c:a","aac",path]);
  }
  const providers=report.recordings.map(row=>({id:"synthetic",version:"1",diarize:()=>row.speakers.turns}));
  const analysis=await analyzeEdit(project,paths,join(dir,"cache"),{providers});
  reference.sha256=analysis.recordings.map(row=>row.sha256);
  const files=["project.json","analysis.json","reference.json"];
  for (const [i,value] of [project,analysis,reference].entries())
    await writeFile(join(dir,files[i]),JSON.stringify(value));
  const run=(...inputs)=>spawnSync(process.execPath,[
    fileURLToPath(new URL("./score-analysis.mjs",import.meta.url)),...files,...inputs
  ],{cwd:dir,encoding:"utf8"});
  const result=run(...paths);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).anonymous.retrieval.precision,1);
  assert.match(run(paths[0]).stderr,/each recording/);
  assert.match(run(...paths.slice().reverse()).stderr,/differs from the analyzed source/);
  await writeFile(paths[1],"replaced");
  const changed=run(...paths);
  assert.notEqual(changed.status,0);
  assert.equal(changed.stdout,"");
  assert.match(changed.stderr,/differs from the analyzed source at index 1/);
});

test("sweep agrees with independent quarter-second occupancy across overlaps and nested turns",()=>{
  let seed=427;
  const choose=n=>((seed=(1664525*seed+1013904223)>>>0)>>>8)%n;
  function sample() {
    return Array.from({length:choose(14)},()=>{
      const start=choose(8);
      return turn(String(choose(4)),start/4,(start+1+choose(8-start))/4);
    });
  }
  const at=(rows,tick)=>new Set(rows.filter(r=>r.start<=tick/4 && r.end>tick/4).map(r=>Number(r.speaker)));
  for (let trial=0;trial<100;trial++) {
    const {reference,report}=fixture();
    const truth=reference.turns[0]=sample(),estimated=report.recordings[0].speakers.turns=sample();
    reference.turns[1]=[];
    report.recordings[1].speakers.turns=[];
    const matrix=Array.from({length:4},()=>[0,0,0,0]);
    let shared=0,correct=0,missed=0,falseAlarm=0;
    for (let tick=0;tick<8;tick++) {
      const expected=at(truth,tick),actual=at(estimated,tick);
      shared+=Math.min(expected.size,actual.size);
      missed+=Math.max(0,expected.size-actual.size);
      falseAlarm+=Math.max(0,actual.size-expected.size);
      for (const i of expected) for (const j of actual) {
        matrix[i][j]++;
        if (i===j) correct++;
      }
    }
    const result=scoreAnalysis(project,report,reference);
    assert.equal(result.speech.confusion,(shared-correct)/4);
    assert.equal(result.anonymous.speech.confusion,(shared-optimum(matrix))/4);
    assert.equal(result.anonymous.speech.missed,missed/4);
    assert.equal(result.anonymous.speech.falseAlarm,falseAlarm/4);
  }
});
