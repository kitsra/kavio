import test from "node:test";
import assert from "node:assert/strict";
import {applyEdits,composition,inspectEdit,renderEdit} from "../editor/index.mjs";
import {sceneCuts} from "../editor/trim.mjs";
import {roughCut} from "../editor/project.mjs";

const source={version:1,width:320,height:180,fps:24,audio:true,duration:2,source:"take.mp4",
  captions:false,words:[{word:"um",start:0.244,end:0.507}],scenes:[{id:"s",start:0,end:2}]};
const edit=(project,...operations)=>applyEdits(project,{baseRevision:inspectEdit(project).revision,operations});
const remove={op:"remove_words",indexes:[0]};
const frames=p=>composition(p,p.sources?.map(s=>s.source)??p.source).layers.map(l=>[l.offsetFrames,l.durationFrames]);

test("ingest and later removal discard every touched frame, including a subframe word",()=>{
  for (const [word,expected] of [[source.words[0],[[0,5],[13,35]]],
    [{word:"short",start:0.251,end:0.252},[[0,6],[7,41]]]]) {
    const p={...source,words:[word]};
    const cut=edit(p,remove);
    assert.deepEqual(frames(cut),expected);
    for (const minSilence of [0,0.6]) {
      const scenes=roughCut(p.words,2,Array(100).fill(1),{fps:24,padding:0,minSilence,removeWords:[0]});
      assert.deepEqual(frames({...p,scenes}),expected);
    }
    assert.throws(()=>edit(cut,remove),/already outside/);
  }
});

test("repeats use recording-local frame offsets and a trim cannot reintroduce a removed fraction",()=>{
  const origin=2.02;
  const p={version:2,width:320,height:180,fps:24,duration:origin+2,captions:false,
    sources:[{source:"a",duration:origin,offset:0,audio:true},{source:"b",duration:2,offset:origin,audio:true}],
    scenes:[{id:"first",sourceIndex:1,start:origin,end:origin+2},
      {id:"other",sourceIndex:0,start:0,end:1},{id:"repeat",sourceIndex:1,start:origin+0.125,end:origin+1}],
    words:source.words.map(w=>({...w,start:w.start+origin,end:w.end+origin}))};
  const cut=edit(p,remove);
  assert.deepEqual(frames(cut),[[0,5],[13,35],[0,24],[3,2],[13,11]]);
  for (const [id,start,end] of [["first",origin,origin+0.244],["word-cut-1",origin+0.507,origin+2]])
    assert.throws(()=>edit(cut,{op:"set_scene_range",id,start,end}),/restore removed speech/);
});

test("removal includes speech reached only by rounding the scene offset",()=>{
  const p={...source,scenes:[{id:"s",start:0.01,end:1.01}],
    words:[{word:"short",start:0.001,end:0.009}]};
  assert.deepEqual(frames(edit(p,remove)),[[1,23]]);
});

test("pasting a nominally clear range cannot reintroduce a removed frame",()=>{
  const cut=edit(source,remove);
  const copies=sceneCuts(cut,0);
  for (const [start,end] of [[0,0.244],[0.507,2]])
    assert.throws(()=>copies.insertCopy({id:"old",start,end}),/restore removed speech/);
  assert.equal(copies.insertCopies(cut.scenes).length,4);
});

test("every retained frame is from the original scene and clear of all removed words",()=>{
  for (const fps of [24,25,30,60]) for (const phase of [0,0.25,0.5,0.75]) {
    const p={...source,fps,scenes:[{id:"s",start:phase/fps,end:1.75+phase/fps}],
      words:[[0.19,0.209],[0.207,0.218],[0.219,0.22],[0.97,1.022],[1.3,1.35]]
        .map(([start,end])=>({word:"removed",start,end}))};
    const expand=project=>frames(project).flatMap(([start,length])=>Array.from({length},(_,i)=>start+i));
    const retained=expand(p).filter(frame=>!p.words.some(w=>w.start<(frame+1)/fps && w.end>frame/fps));
    assert.deepEqual(expand(edit(p,{op:"remove_words",indexes:[4,0,1,1,3,2]})),retained,"fps "+fps+" phase "+phase);
  }
});

test("decoded picture and audio both exclude a fractional word across two occurrences",
  {skip:process.env.KAVIO_EDITOR_E2E!=="1"},async t=>{
    const {mkdtemp,rm}=await import("node:fs/promises");
    const {join}=await import("node:path");
    const {tmpdir}=await import("node:os");
    const {recording,verify}=await import("../../../benchmarks/agent-editing/cuts.mjs");
    const root=await mkdtemp(join(tmpdir(),"kavio-word-frames-"));
    t.after(()=>rm(root,{recursive:true,force:true}));
    const path=join(root,"take.mp4"),output=join(root,"cut.mp4"),checks={audioClock:true};
    recording(path,0,2,checks);
    const p={...source,scenes:[...source.scenes,{id:"repeat",start:0.125,end:1}]};
    await renderEdit(edit(p,remove),path,join(root,"cache"),output);
    assert.equal(verify(output,[[0,0,5],[0,13,35],[0,3,2],[0,13,11]],false,checks),53);
  });

test("review reports neighboring words and the first replay on each active track without text",()=>{
  const words=[...source.words,{word:"private",start:0.21,end:0.244},
    {word:"friend",start:0.507,end:0.53},{word:"outside",start:13/24,end:0.7}];
  const clip={sourceIndex:0,startFrame:3,offsetFrames:4,durationFrames:12};
  const p={...source,words,audioClips:[{...clip,id:"live"},{...clip,id:"muted",muted:true},
    {...clip,id:"silent",volume:0},{...clip,id:"after",offsetFrames:13}]};
  const cut=edit(p,remove);
  const review=inspectEdit(cut).wordCutReview;
  assert.deepEqual(review,{sharedWordCount:2,sharedWordIndexes:[1,2],replayCount:1,
    replays:[{lane:"audioClip",index:0,sourceIndex:0,startFrame:4,endFrame:12}]});
  assert.equal(inspectEdit(edit(p,remove,{op:"set_audio_clips",clips:[]})).wordCutReview.replayCount,0);
  assert.equal(inspectEdit(edit(source,remove)).wordCutReview,undefined);
  assert.throws(()=>inspectEdit({...source,removedWordIndexes:[5]}),/removed word index/);
});

test("repeated files use their own offsets and bound the number of replay examples",()=>{
  const origin=2.02;
  const p={version:2,width:320,height:180,fps:24,duration:origin+2,captions:false,
    sources:[{source:"same",duration:origin,offset:0,audio:true},{source:"same",duration:2,offset:origin,audio:true}],
    scenes:Array.from({length:40},(_,i)=>({id:String(i),sourceIndex:0,start:0,end:1})),
    words:source.words.map(w=>({...w,start:w.start+origin,end:w.end+origin})),removedWordIndexes:[0]};
  const review=inspectEdit(p).wordCutReview;
  assert.equal(review.replayCount,40);
  assert.equal(review.replays.length,32);
  assert.deepEqual(review.replays[1],{lane:"scene",index:1,sourceIndex:0,startFrame:29,endFrame:37});
  assert.equal(inspectEdit({...p,scenes:p.scenes.map(s=>({...s,audioMuted:true}))}).wordCutReview,undefined);
  p.sources[0].source="different";
  assert.equal(inspectEdit(p).wordCutReview,undefined);
});
