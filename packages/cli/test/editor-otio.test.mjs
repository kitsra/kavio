import test from "node:test";
import assert from "node:assert/strict";
import { exportOtio, importOtio, inspectEdit } from "@kitsra/kavio-render/editor";
import { tasks } from "../../../benchmarks/agent-editing/cuts.mjs";

const recordings = [0,1,2].map(i=>({source:"private/"+i+".mp4",url:"media/"+i+".mp4",duration:2,audio:true}));
const urls = recordings.map(r=>r.url);
const options = {recordings,width:320,height:180,fps:24};
function project(ranges) {
  return {version:2,width:320,height:180,fps:24,duration:6,words:[],captions:false,
    sources:recordings.map(({url,...recording},i)=>({...recording,offset:i*2})),
    scenes:ranges.map(([sourceIndex,start,length],i)=>({sourceIndex,id:"scene-"+i,
      start:2*sourceIndex+start/24,end:2*sourceIndex+(start+length)/24}))};
}

test("all twenty comparison lists survive serialized OTIO with recording-local frame offsets",()=>{
  for (const {ranges} of tasks) {
    const input = project(ranges);
    const {timeline,losses} = exportOtio(input,urls);
    assert.deepEqual(losses,["embedded_audio_only"]);
    const json = JSON.stringify(timeline);
    assert.ok(!json.includes("private/"));
    const clips = timeline.tracks.children[0].children;
    assert.deepEqual(clips.map(c=>[urls.indexOf(c.media_references.DEFAULT_MEDIA.target_url),
      c.source_range.start_time.value,c.source_range.duration.value]),ranges);
    const result = importOtio(JSON.parse(json),options);
    assert.deepEqual(result.losses,["metadata:timeline","audio_from_catalog"]);
    assert.deepEqual(inspectEdit(result.project).scenes,inspectEdit(input).scenes);
  }
});

test("v1 export reports transcript, caption and rounding loss without modifying input",()=>{
  const input = {version:1,width:320,height:180,fps:24,duration:2,source:"private/0.mp4",audio:false,
    words:[{word:"test",start:0.25,end:0.5}],scenes:[{id:"a",start:0.01,end:1.01}]};
  const copy = structuredClone(input);
  const {timeline,losses} = exportOtio(input,[urls[0]]);
  assert.deepEqual(losses,["transcript","captions","rounded_to_frames:a"]);
  assert.deepEqual(input,copy);
  assert.equal(importOtio(timeline,options).project.scenes[0].start,0);
});

test("reject unsupported timing, effects, unapproved references and ambiguous recording maps",()=>{
  const input = project([[1,0,24]]);
  assert.throws(()=>exportOtio(input,[urls[0],urls[0],urls[2]]),/unique/);
  for (const change of [
    (c,t)=>t.tracks.children.push(t.tracks.children[0]),
    c=>c.OTIO_SCHEMA="Gap.1", c=>c.enabled=false, c=>c.effects.push({}),
    c=>c.source_range.duration.rate=30, c=>c.source_range.duration.value=1.5,
    c=>c.source_range.start_time.value=-1, c=>c.source_range.duration.value=49,
    c=>c.media_references.DEFAULT_MEDIA.target_url="file:///private/unknown",
    c=>c.media_references.DEFAULT_MEDIA.available_range.start_time.value=1,
  ]) {
    const {timeline} = exportOtio(input,urls);
    change(timeline.tracks.children[0].children[0],timeline);
    assert.throws(()=>importOtio(timeline,options),{code:"OTIO_UNSUPPORTED"});
  }
});

test("OTIO round-trips overlapping audio trims, program gaps and bounded mix metadata",()=>{
  const input=project([[0,0,24],[2,5,30]]);
  input.audioClips=[
    {id:"commentary",sourceIndex:1,startFrame:0,offsetFrames:2,durationFrames:40,muted:false,volume:0.4,pan:-0.8},
    {id:"ambience",sourceIndex:2,startFrame:10,offsetFrames:11,durationFrames:28,fadeInFrames:2,fadeOutFrames:5,muted:true}
  ];
  const {timeline,losses}=exportOtio(input,urls);
  assert.deepEqual(losses,["embedded_audio_only","independent_mix_metadata_only"]);
  const json=JSON.stringify(timeline);
  assert.ok(!json.includes("private/"));
  const [,first,second]=timeline.tracks.children;
  assert.equal(first.kind,"Audio");
  assert.equal(first.children.length,1);
  assert.equal(second.children[0].OTIO_SCHEMA,"Gap.1");
  assert.equal(second.children[0].source_range.duration.value,10);
  assert.equal(second.children[1].source_range.start_time.value,11);
  const restored=importOtio(JSON.parse(json),options);
  assert.deepEqual(restored.project.audioClips,input.audioClips);
  assert.deepEqual(restored.losses,["metadata:timeline","audio_from_catalog"]);
  for(const mutate of [
    lane=>delete lane.metadata.kavio, lane=>lane.metadata.kavio.controls.sourceIndex=0,
    lane=>lane.metadata.kavio.controls.volume=-1, lane=>lane.enabled=false,
    lane=>lane.children[0].source_range.duration.value=100,
    lane=>lane.children[0].source_range.start_time.value=1,
    lane=>lane.children[1].media_references.DEFAULT_MEDIA.target_url="file:///not-approved",
    lane=>lane.children[1].name="commentary",lane=>lane.children[1].effects.push({})
  ]) {
    const bad=JSON.parse(json);
    mutate(bad.tracks.children[2]);
    assert.throws(()=>importOtio(bad,options),{code:"OTIO_UNSUPPORTED"});
  }
});

test("OTIO picture controls follow reordered clips, preserve explicit defaults and reject stale edits",()=>{
  const input=project([[0,4,24],[0,4,24],[1,0,24]]);
  Object.assign(input.scenes[0],{audioMuted:true,audioPan:0,audioGain:0.3,
    audioEnvelope:[{frame:0,value:0},{frame:24,value:1}]});
  Object.assign(input.scenes[1],{audioMuted:false,audioPan:-1,audioGain:0});
  const original=structuredClone(input);
  const {timeline,losses}=exportOtio(input,urls);
  assert.deepEqual(losses,["embedded_audio_only","clip_mix_metadata_only"]);
  assert.ok(!JSON.stringify(timeline).includes("private/"));
  const clips=timeline.tracks.children[0].children;
  assert.equal(clips[0].metadata.kavio.clipAudio.first,4);
  const imported=importOtio(JSON.parse(JSON.stringify(timeline)),options);
  assert.deepEqual(imported.project.scenes,input.scenes);
  assert.deepEqual(imported.losses,["metadata:timeline","audio_from_catalog"]);
  clips.reverse();
  const reordered=importOtio(timeline,options);
  assert.deepEqual(reordered.project.scenes,[...input.scenes].reverse());
  reordered.project.scenes[2].audioEnvelope[0].value=1;
  assert.equal(clips[2].metadata.kavio.clipAudio.controls.audioEnvelope[0].value,0);
  clips.reverse();
  for (const change of [
    (tag,clip)=>delete clip.metadata.kavio, (tag,clip)=>clip.metadata.kavio.clipAudio=null,
    tag=>delete tag.controls.audioMuted, tag=>tag.version=2, tag=>tag.controls={motion:[]}, tag=>tag.controls.audioPan=1.5,
    tag=>tag.controls.audioEnvelope[1].frame=25,tag=>tag.controls.audioMuted="false",
    tag=>tag.controls.audioEnvelope[0].extra="bad",tag=>tag.controls.audioGain=-0.2,
    (tag,clip)=>clip.source_range.start_time.value++, (tag,clip)=>clip.source_range.duration.value--,
    (tag,clip)=>clip.media_references.DEFAULT_MEDIA.target_url=urls[1],
    (tag,clip,copy)=>copy.metadata.kavio.clipAudioCount=1
  ]) {
    const copy=structuredClone(timeline),clip=copy.tracks.children[0].children[0];
    change(clip.metadata.kavio.clipAudio,clip,copy);
    assert.throws(()=>importOtio(copy,options),{code:"OTIO_UNSUPPORTED"});
  }
  clips[0].metadata.vendor={note:"additional metadata"};
  assert.ok(importOtio(timeline,options).losses.includes("metadata:clips[0]"));
  clips[0].metadata.kavio.clipAudio.controls.audioEnvelope[0].value=1;
  assert.deepEqual(input,original);
});

test("v1 scene audio retains all 512 envelope keys and rejects a 513th on import",()=>{
  const keys=Array.from({length:64},(_,frame)=>({frame,value:frame/64}));
  const input={version:1,width:320,height:180,fps:24,duration:3,source:"private/0.mp4",audio:true,words:[],
    scenes:Array.from({length:8},(_,i)=>({id:"scene-"+i,start:0,end:3,audioEnvelope:keys}))};
  const {timeline}=exportOtio(input,[urls[0]]);
  const catalog={...options,recordings:[{...recordings[0],duration:3}]};
  const result=importOtio(timeline,catalog);
  assert.deepEqual(result.project.scenes.map(s=>s.audioEnvelope),input.scenes.map(s=>s.audioEnvelope));
  const clips=timeline.tracks.children[0].children;
  const extra=structuredClone(clips[0]);
  extra.name="extra";
  extra.metadata.kavio.clipAudio.controls.audioEnvelope=[{frame:0,value:1}];
  clips.push(extra);
  timeline.metadata.kavio.clipAudioCount++;
  assert.throws(()=>importOtio(timeline,catalog),/Too many scene audio envelope keys/);
});
