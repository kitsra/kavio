import test from "node:test";
import assert from "node:assert/strict";
import {createExcerptSelector,inspectEdit,planEdits} from "../editor/index.mjs";

const project={
  version:2,duration:8,width:320,height:180,fps:24,
  sources:["private.mp4","second.mp4"].map((source,i)=>({source,offset:i*4,audio:true,duration:4})),
  scenes:[{id:"b",sourceIndex:1,start:4,end:8},{id:"a",sourceIndex:0,start:0,end:4},
    {id:"repeat",sourceIndex:1,start:4,end:8}],
  words:[
    {word:"Grants",start:0.1,end:0.4},{word:"helped.",start:0.5,end:0.9},
    {word:"Extra.",start:1.6,end:1.9},{word:"Last",start:3.7,end:3.9},
    {word:"New",start:4.1,end:4.4},{word:"team!",start:4.5,end:4.9}
  ]
};
const revision=inspectEdit(project).revision;
const make=(p,queries,options)=>createExcerptSelector(p,inspectEdit(p).revision,queries,options);
const invalid={code:"INVALID_EDIT"};
const stale={code:"STALE_REVISION"};

test("excerpt IDs expose only matching text and resolve to independent cuts across reordered sources",()=>{
  const selector=make(project,["new","grants"]);
  assert.deepEqual(selector.choices,[{choice:1,text:"Grants helped."},{choice:2,text:"New team!"}]);
  const cuts=selector.select(project,[2,1]);
  assert.deepEqual(cuts.map(c=>[c.sourceIndex,c.start,c.end]),[[1,4,5],[0,0,1]]);
  for (const [i,cut] of cuts.entries()) {
    const plan=planEdits(project,{baseRevision:revision,operations:cut.operations},["private.mp4","second.mp4"]);
    assert.equal(plan.summary.frames,24);
    assert.deepEqual(plan.project.scenes,[{id:i?"a":"b",sourceIndex:i?0:1,start:i?0:4,end:i?1:5}]);
  }
  assert.equal(inspectEdit(project).revision,revision);
});

test("reject stale, duplicate, malformed and invented choices, even after the caller mutates inputs",()=>{
  const queries=["helped","team"];
  const selector=make(project,queries);
  queries.pop();
  selector.choices[0].text="substitute";
  for (const ids of [[],[1],[1,1],[1,3],[1,"2"],[1,2.1],{choices:[1,2]},[1,{start:0,end:8}]])
    assert.throws(()=>selector.select(project,ids),invalid);
  assert.throws(()=>selector.select({...project,captions:false},[1,2]),stale);
  assert.throws(()=>createExcerptSelector(project,"stale",["team"]),stale);
  assert.equal(selector.select(project,[1,2])[0].end,1);
});

test("do not expose a partial sentence across removals, trims, long gaps, punctuation or a recording boundary",()=>{
  assert.deepEqual(make({...project,removedWordIndexes:[1]},["grants"]).choices,[]);
  assert.deepEqual(make({...project,scenes:[{...project.scenes[1],end:0.45}]},["grants"]).choices,[]);
  for (const phrase of ["last new","helped extra"]) assert.deepEqual(make(project,[phrase]).choices,[]);
  const gap=structuredClone(project);
  gap.words[2].word="Extra";
  assert.deepEqual(make(gap,["extra last"]).choices,[]);
  const overlap=structuredClone(project);
  overlap.words[0].end=1.8;
  assert.deepEqual(make(overlap,["extra"]).choices,[]);
});

test("limit search breadth, text volume and overlapping padding",()=>{
  for (const options of [{paddingSeconds:-1},{maxGapSeconds:Infinity}])
    assert.throws(()=>make(project,["new"],options),invalid);
  assert.throws(()=>make(project,Array(13).fill("new")),invalid);
  const large=structuredClone(project);
  large.words[1].word="x".repeat(65536)+".";
  assert.throws(()=>make(large,["grants"]),invalid);
  assert.throws(()=>make(project,["grants","extra"],{paddingSeconds:1}).select(project,[1,2]),invalid);
});

test("selection retains only intersecting independent audio and rebases it on the excerpt",()=>{
  // The chosen sentence occurs at output frames 96–119 in this reordered timeline.
  const source={...project,audioClips:[
    {id:"early",sourceIndex:0,startFrame:0,offsetFrames:0,durationFrames:24},
    {id:"cross",sourceIndex:1,startFrame:90,offsetFrames:10,durationFrames:48,volume:0.6,
      pan:-0.2,fadeInFrames:4,fadeOutFrames:5},
    {id:"late",sourceIndex:1,startFrame:110,offsetFrames:5,durationFrames:8,fadeInFrames:2},
    {id:"after",sourceIndex:1,startFrame:120,offsetFrames:0,durationFrames:24}
  ]};
  const selector=make(source,["grants"]);
  const [{operations}]=selector.select(source,[1]);
  const plan=planEdits(source,{baseRevision:selector.revision,operations});
  assert.equal(plan.summary.frames,24);
  assert.deepEqual(plan.project.audioClips,[
    {...source.audioClips[1],startFrame:0,offsetFrames:16,durationFrames:24,fadeInFrames:0,fadeOutFrames:0},
    {...source.audioClips[2],startFrame:14}
  ]);
  assert.equal(source.audioClips[1].offsetFrames,10);
  for (const change of [{fadeInFrames:7},{fadeOutFrames:19}]) {
    const changed={...source,audioClips:[{...source.audioClips[1],...change}]};
    assert.throws(()=>make(changed,["grants"]).select(changed,[1]),/audio fade/);
  }
  const empty={...source,audioClips:[source.audioClips[0]]};
  const other=make(empty,["grants"]);
  assert.equal(planEdits(empty,{baseRevision:other.revision,operations:other.select(empty,[1])[0].operations}).project.audioClips,undefined);
});

test("excerpt trims retain interpolated scene gain at both edges and throughout the selected audio",async()=>{
  const {evaluateKeyframes}=await import("@kitsra/kavio-core");
  const source=structuredClone(project);
  const scene=source.scenes[1];
  scene.audioEnvelope=[{frame:0,value:0.1},{frame:42,value:0.9},{frame:96,value:0.3}];
  const selector=make(source,["Extra"],{paddingSeconds:0.25});
  const [cut]=selector.select(source,[1]);
  const left=Math.round(cut.start*24);
  const plan=planEdits(source,{baseRevision:selector.revision,operations:cut.operations});
  const keys=plan.project.scenes[0].audioEnvelope;
  assert.deepEqual(keys.map(k=>k.frame),[0,42-left,plan.summary.frames]);
  for (let frame=0;frame<=plan.summary.frames;frame+=0.125) {
    const expected=evaluateKeyframes(scene.audioEnvelope,left+frame,1);
    assert.ok(Math.abs(evaluateKeyframes(keys,frame,1)-expected)<1e-10);
  }
  for (const [start,end] of [[0,0.5],[1,1.25],[3,4]]) {
    const trimmed=planEdits(source,{baseRevision:selector.revision,operations:[{op:"trim_scene",id:"a",start,end}]});
    const envelope=trimmed.project.scenes[1].audioEnvelope;
    for (let frame=0;frame<=(end-start)*24;frame++)
      assert.ok(Math.abs(evaluateKeyframes(envelope,frame,1)-evaluateKeyframes(scene.audioEnvelope,start*24+frame,1))<1e-10);
  }
});

function bySpeaker(sourceIndex,turns) {
  return {sourceIndex,speaker:"guest",analysis:{version:1,revision,
    recordings:project.sources.map(({duration},i)=>({sourceIndex:i,duration,sha256:"a".repeat(64),
      speakers:{id:"review",version:"1",turns}}))}};
}

test("speaker scope uses recording-local clocks, excludes competing voices, and keeps labels private",()=>{
  const turns=[{start:0.1,end:0.5,speaker:"guest"},{start:0.5,end:0.9,speaker:"guest"}];
  const options=bySpeaker(1,turns);
  const menu=make(project,["new","grants"],options);
  assert.deepEqual(menu.choices,[{choice:1,text:"New team!"}]);
  assert.equal(make(project,["new"],options).select(project,[1])[0].sourceIndex,1);
  for (const [start,end] of [[0,0.06],[0.2,0.3],[0.4,0.5],[0.95,1]])
    assert.deepEqual(make(project,["new"],bySpeaker(1,[...turns,{speaker:"host",start,end}])).choices,[]);
  assert.deepEqual(make(project,["new"],bySpeaker(1,[turns[0]])).choices,[]);
  assert.deepEqual(make(project,["new"],bySpeaker(1,[])).choices,[]);
  assert.equal(make(project,["new"],bySpeaker(1,[...turns,{speaker:"host",start:1,end:2}])).choices.length,1);
  for (const change of [{sourceIndex:undefined},{speaker:""},{analysis:undefined},{sourceIndex:2}])
    assert.throws(()=>make(project,["new"],{...options,...change}),invalid);
  assert.throws(()=>make(project,["new"],bySpeaker(1,[{speaker:"bad",start:-1,end:1}])),invalid);
  options.analysis.revision="stale";
  assert.throws(()=>make(project,["new"],options),stale);
});

test("speaker changes cannot transfer a choice ID to another occurrence of identical text",async()=>{
  const {excerptRequests}=await import("../editor/index.mjs");
  const source=structuredClone(project);
  source.words=[{word:"Yes.",start:0.1,end:0.4},{word:"Yes.",start:1.1,end:1.4}];
  const rev=inspectEdit(source).revision;
  const input={queries:["yes"],...bySpeaker(0,[{speaker:"guest",start:0,end:1}])};
  input.analysis.revision=rev;
  const menu=excerptRequests(source,rev,input);
  const request={...input,shortlistId:menu.shortlistId,ids:[1]};
  const labels=input.analysis.recordings[0].speakers;
  labels.reused=true;
  assert.equal(excerptRequests(source,rev,request).excerpts[0].first,0);
  labels.turns=[{speaker:"guest",start:1,end:2}];
  assert.deepEqual(excerptRequests(source,rev,input).choices,menu.choices);
  assert.throws(()=>excerptRequests(source,rev,request),invalid);
});

test("unrelated speakers cannot exhaust the 100-hit shortlist budget",()=>{
  const source=structuredClone(project);
  source.words=Array.from({length:101},(_,i)=>({word:"Yes.",start:i*0.03,end:i*0.03+0.02}));
  source.words.push({word:"Yes.",start:4.1,end:4.5});
  const options=bySpeaker(1,[{speaker:"guest",start:0,end:1}]);
  options.analysis.revision=inspectEdit(source).revision;
  assert.equal(make(source,["yes"],options).select(source,[1])[0].first,101);
});

test("speaker scope checks the compiled frame interval at fractional scene edges",()=>{
  const source=structuredClone(project);
  source.scenes=[{id:"edge",sourceIndex:0,start:0.01,end:1}];
  const options=bySpeaker(0,[{speaker:"guest",start:0.1,end:0.9}]);
  options.analysis.revision=inspectEdit(source).revision;
  assert.equal(make(source,["grants"],options).choices.length,1);
  // The scene starts at 10 ms but its actual first source frame begins at zero.
  options.analysis.recordings[0].speakers.turns.push({speaker:"host",start:0,end:0.01});
  assert.deepEqual(make(source,["grants"],options).choices,[]);
  source.scenes[0].start=0.1;
  source.scenes[0].end=0.9;
  options.analysis.revision=inspectEdit(source).revision;
  // At 24 fps the rounded end falls short of the end of "helped".
  assert.deepEqual(make(source,["grants"],options).choices,[]);
});

test("every shortlist protects complete words and excludes neighbors after frame rounding",()=>{
  const source=structuredClone(project);
  source.words=[
    {word:"Before.",start:0,end:0.21},
    {word:"Keep.",start:0.26,end:0.74},
    {word:"After.",start:0.79,end:1}
  ];
  const [cut]=make(source,["keep"]).select(source,[1]);
  assert.deepEqual([cut.start,cut.end],[0.25,0.75]);
  // The preceding word and the quote now share a frame. No clean cut exists.
  source.words[0].end=0.251;
  assert.deepEqual(make(source,["keep"]).choices,[]);
  source.words[0].end=0.21;
  source.words[2].start=0.749;
  assert.deepEqual(make(source,["keep"]).choices,[]);
  source.words=project.words;
  source.scenes=[{id:"edge",sourceIndex:0,start:0.1,end:0.9}];
  assert.deepEqual(make(source,["grants"]).choices,[]);
  // Prefer the first usable occurrence if a later repeat kept the full sentence.
  source.scenes.push(project.scenes[1]);
  assert.equal(make(source,["grants"]).select(source,[1])[0].operations.at(-1).id,"a");
});

test("padding uses the recording frame grid after a fractional-duration source",()=>{
  const origin=2.02;
  const source={...project,duration:origin+4,
    sources:[{...project.sources[0],duration:origin},{...project.sources[1],offset:origin}],
    scenes:[{id:"b",sourceIndex:1,start:origin,end:origin+4}],
    words:[{word:"Keep.",start:origin+0.25,end:origin+0.75}]};
  const [cut]=make(source,["keep"],{paddingSeconds:0}).select(source,[1]);
  assert.deepEqual([cut.start,cut.end],[origin+0.25,origin+0.75]);
  const plan=planEdits(source,{baseRevision:inspectEdit(source).revision,operations:cut.operations});
  assert.equal(plan.summary.frames,12);
});

test("independent audio and gain follow the compiled scene even at a half-frame tie",()=>{
  const source={...project,scenes:[{id:"tie",sourceIndex:0,start:1/48,end:2,
    audioEnvelope:[{frame:0,value:0},{frame:24,value:1}]}],
    words:[{word:"Keep.",start:0.25,end:0.75}],
    audioClips:[{id:"lane",sourceIndex:1,startFrame:0,offsetFrames:0,durationFrames:24}]};
  const selector=make(source,["keep"],{paddingSeconds:0});
  const [cut]=selector.select(source,[1]);
  const plan=planEdits(source,{baseRevision:selector.revision,operations:cut.operations});
  // The original picture begins at source frame 1. The quote begins at 6.
  assert.equal(plan.project.audioClips[0].offsetFrames,5);
  assert.equal(plan.project.scenes[0].audioEnvelope[0].value,5/24);
});

test("decoded excerpt keeps an independent sync track aligned to the picture",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
    const {mkdtemp,rm}=await import("node:fs/promises");
    const {join}=await import("node:path");
    const {tmpdir}=await import("node:os");
    const {recording,verify}=await import("../../../benchmarks/agent-editing/cuts.mjs");
    const {renderEdit}=await import("../editor/index.mjs");
    const root=await mkdtemp(join(tmpdir(),"kavio-excerpt-clock-"));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path=join(root,"take.mp4"),output=join(root,"cut.mp4");
    const checks={audioClock:true};
    recording(path,0,2,checks);
    const source={version:2,width:320,height:180,fps:24,duration:2,captions:false,
      sources:[{source:"take.mp4",duration:2,offset:0,audio:true}],
      scenes:[{id:"take",sourceIndex:0,start:1/48,end:1.75,audioMuted:true}],
      words:[{word:"Keep.",start:0.25,end:0.75}],
      audioClips:[{id:"sync",sourceIndex:0,startFrame:0,offsetFrames:1,durationFrames:24}]};
    const selector=make(source,["keep"],{paddingSeconds:0});
    const [cut]=selector.select(source,[1]);
    const plan=planEdits(source,{baseRevision:selector.revision,operations:cut.operations});
    await renderEdit(plan.project,[path],join(root,"cache"),output);
    assert.equal(verify(output,[[0,6,12]],false,checks),12);
  });
