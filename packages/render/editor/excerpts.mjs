import { createHash } from "node:crypto";
import { inspectEdit } from "./operations.mjs";
import { searchMatches } from "./search.mjs";
import { speakerTurns } from "./analysis.mjs";

function invalid(message) {
  throw Object.assign(new Error(message), {code:"INVALID_EDIT"});
}

// Labels belong to one recording. Require coverage for every word and
// exclude competing speech even in a pause or the padded handles.
function speakerFilter(sources,revision,words,{analysis,speaker,sourceIndex}) {
  if (analysis===undefined && speaker===undefined && sourceIndex===undefined) return;
  if (!Number.isSafeInteger(sourceIndex) || sourceIndex<0 || sourceIndex>=sources.length ||
      typeof speaker!=="string" || !speaker.trim() || speaker.length>128 ||
      analysis?.version!==1 || !Array.isArray(analysis.recordings) || analysis.recordings.length!==sources.length)
    invalid("Choose one recording, speaker label and matching analysis report.");
  if (analysis.revision!==revision)
    throw Object.assign(new Error("Reanalyze the current edit."),{code:"STALE_REVISION"});
  const row=analysis.recordings[sourceIndex];
  const {duration,offset=0}=sources[sourceIndex];
  if (row?.sourceIndex!==sourceIndex || row.duration!==duration || typeof row.sha256!=="string" ||
      !/^[a-f0-9]{64}$/.test(row.sha256) || !row.speakers)
    invalid("Missing or mismatched speaker analysis.");
  let turns;
  try { turns=speakerTurns(row.speakers.turns,duration); }
  catch { invalid("Invalid speaker turns."); }
  const target=[],other=[];
  for (const turn of turns) {
    const list=turn.speaker===speaker ? target : other;
    const start=offset+turn.start, end=offset+turn.end;
    const last=list.at(-1);
    if (last && last.end>=start) last.end=Math.max(last.end,end);
    else list.push({start,end});
  }
  function at(list,time) {
    let lo=0, hi=list.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (list[mid].end<=time) lo=mid+1;
      else hi=mid;
    }
    return list[lo];
  }
  function solo(start,end) {
    const competing=at(other,start);
    return !competing || competing.start>=end;
  }
  function eligible(index,first,last) {
    if (index!==sourceIndex) return false;
    for (let i=first;i<=last;i++) {
      const {start,end}=words[i], interval=at(target,start);
      if (!interval || interval.start>start || interval.end<end || !solo(start,end)) return false;
    }
    return true;
  }
  return {eligible,solo};
}

// Source offsets and durations are rounded independently by composition().
// Check the actual replay interval before offering an occurrence to the agent.
function placement(scenes,sourceIndex,origin,fps,begin,finish,previous,next,padding,filter) {
  const floor = time=>Math.floor((time-origin)*fps+1e-8);
  const ceil = time=>Math.ceil((time-origin)*fps-1e-8);
  const left = Math.max(ceil(previous),floor(begin-padding));
  const right = Math.min(floor(next),ceil(finish+padding));
  for (const scene of scenes) {
    if (scene.sourceIndex!==sourceIndex || scene.start>begin || scene.end<finish) continue;
    const sceneOffset=Math.round((scene.start-origin)*fps);
    const start=Math.max(scene.start,origin+left/fps);
    const end=Math.min(scene.end,origin+right/fps);
    const offset=Math.round((start-origin)*fps);
    const length=Math.round((end-start)*fps);
    if (length<1 || offset<sceneOffset || offset+length>sceneOffset+scene.durationFrames) continue;
    const renderedStart=origin+offset/fps, renderedEnd=origin+(offset+length)/fps;
    if (Math.max(start,renderedStart)>begin+1e-8 || Math.min(end,renderedEnd)<finish-1e-8 ||
        renderedStart<previous-1e-8 || renderedEnd>next+1e-8) continue;
    if (filter && !filter.solo(Math.min(start,renderedStart),Math.max(end,renderedEnd))) continue;
    return {scene,start,end,from:scene.startFrame+offset-sceneOffset};
  }
}

// A host can show choices to a model without granting access to the project,
// recording paths, or any ability to invent source ranges.
export function createExcerptSelector(project, baseRevision, queries, options = {}) {
  const {revision,scenes,fps,frames,audioClips}=inspectEdit(project);
  const check=current=>{
    if (current!==revision)
      throw Object.assign(new Error("Rebuild the shortlist for the current edit."),{code:"STALE_REVISION"});
  };
  check(baseRevision);
  const {paddingSeconds=0.1,maxGapSeconds=1.5}=options;
  if (!Array.isArray(queries) || !queries.length || queries.length>12 ||
      !Number.isFinite(paddingSeconds) || paddingSeconds<0 || paddingSeconds>1 ||
      !Number.isFinite(maxGapSeconds) || maxGapSeconds<=0 || maxGapSeconds>10)
    invalid("Choose 1–12 search phrases, 0–1 seconds of padding and a positive gap up to 10 seconds.");
  const {words}=project;
  if (words.length>100000 || scenes.length>2000) invalid("Shortlist a smaller project.");
  const count=queries.length;
  const removed=new Set(project.removedWordIndexes);
  const previousEnd=[0];
  for (const word of words) previousEnd.push(Math.max(previousEnd.at(-1),word.end));
  const ranges=new Map();
  const sources=project.sources??[project];
  const filter=speakerFilter(sources,revision,words,options);
  const boundary=i=>/[.!?。！？]["’”')\]]*$/u.test(words[i].word.trim()) ||
    words[i+1].start-words[i].end>maxGapSeconds;
  let bytes=0;
  for (const phrase of queries) {
    const page=searchMatches(project,revision,phrase,{limit:100,maxBytes:512*1024},filter?.eligible);
    if (page.nextOffset!==null) invalid("Narrow the search to at most 100 matches per phrase.");
    for (const match of page.matches) {
      if (!match.occurrences.length) continue;
      const source=sources[match.sourceIndex];
      const origin=source.offset??0, stop=origin+source.duration;
      let {first,last}=match;
      if (words.slice(first,last).some((_,i)=>boundary(first+i))) continue;
      while (first>0 && words[first-1].start>=origin && !boundary(first-1) && last-first<80) first--;
      while (last+1<words.length && words[last+1].start<stop && !boundary(last) && last-first<80) last++;
      if (last-first>=80 || ranges.has(first)) continue;
      const sentence=words.slice(first,last+1);
      if (sentence.some((_,i)=>removed.has(first+i))) continue;
      const begin=words[first].start, finish=Math.max(...sentence.map(w=>w.end));
      if (filter && !filter.eligible(match.sourceIndex,first,last)) continue;
      const cut=placement(scenes,match.sourceIndex,origin,fps,begin,finish,previousEnd[first],
        Math.min(stop,words[last+1]?.start??stop),paddingSeconds,filter);
      if (!cut) continue;
      const text=sentence.map(w=>w.word).join(" ");
      bytes+=Buffer.byteLength(text);
      if (bytes>65536 || ranges.size>=100) invalid("Narrow the shortlist to 100 excerpts and 64 KiB of text.");
      ranges.set(first,{first,last,...cut,text,sourceIndex:match.sourceIndex});
    }
  }
  const rows=[...ranges.values()].sort((a,b)=>a.first-b.first);
  const choices=rows.map(({text},i)=>({choice:i+1,text}));
  return {revision,choices,select(current,selection) {
    check(inspectEdit(current).revision);
    if (!Array.isArray(selection) || selection.length!==count ||
        new Set(selection).size!==selection.length)
      invalid("Select one distinct excerpt per requested topic.");
    const chosen=Array.from(selection,n=>{
      if (!Number.isSafeInteger(n) || n<1 || n>rows.length) invalid("Unknown excerpt choice.");
      return rows[n-1];
    });
    return chosen.map(({scene,start,end,from,first,last,sourceIndex},i)=>{
      if (chosen.slice(0,i).some(other=>other.start<end && other.end>start))
        invalid("Selected excerpts overlap.");
      // Ripple-delete other scenes at whole-scene boundaries, tail first
      // so the prefix offset and ID survive even in a reordered project.
      const operations=[];
      const after=scene.startFrame+scene.durationFrames;
      if (after<frames) operations.push({op:"extract_range",atFrame:after,durationFrames:frames-after});
      if (scene.startFrame) operations.push({op:"extract_range",atFrame:0,durationFrames:scene.startFrame});
      operations.push({op:"set_scene_range",id:scene.id,start,end});
      if (audioClips?.length) {
        const until=from+Math.round((end-start)*fps);
        const clips=[];
        for (const clip of audioClips) {
          const left=Math.max(0,from-clip.startFrame);
          const right=Math.max(0,clip.startFrame+clip.durationFrames-until);
          const durationFrames=clip.durationFrames-left-right;
          if (durationFrames<=0) continue;
          const fadeIn=clip.fadeInFrames??0, fadeOut=clip.fadeOutFrames??0;
          if ((left>0 && left<fadeIn) || (right>0 && right<fadeOut) ||
              (left===0 && fadeIn>durationFrames) || (right===0 && fadeOut>durationFrames))
            invalid("An excerpt crosses an audio fade. Adjust its boundaries or review the audio lane first.");
          clips.push({...clip,startFrame:clip.startFrame+left-from,
            offsetFrames:clip.offsetFrames+left,durationFrames,
            ...(left && fadeIn ? {fadeInFrames:0} : {}),...(right && fadeOut ? {fadeOutFrames:0} : {})});
        }
        operations.push({op:"set_audio_clips",clips});
      }
      return {first,last,sourceIndex,start,end,operations};
    });
  }};
}

// Stateless transports rebuild the same choices on the second request.
// Bind IDs to the exact search, options, snapshot and returned quote order.
export function excerptRequests(project,baseRevision,input) {
  if (!input || typeof input!=="object" || Array.isArray(input) ||
      Object.keys(input).some(k=>!["queries","paddingSeconds","maxGapSeconds","shortlistId","ids","analysis","speaker","sourceIndex"].includes(k)))
    invalid("Expected an excerpt request with search phrases.");
  const {queries,paddingSeconds=0.1,maxGapSeconds=1.5,shortlistId,ids}=input;
  if ((shortlistId===undefined)!==(ids===undefined))
    invalid("Supply both shortlistId and ids to resolve excerpts.");
  if (!Array.isArray(queries) || queries.length>12 || queries.some(q=>{
    if (typeof q!=="string" || q.length>512) return true;
    const tokens=q.normalize("NFKC").match(/[\p{L}\p{M}\p{N}]+/gu);
    return !tokens || tokens.length>32;
  })) invalid("Provide search phrases of 1–32 words up to 512 characters.");
  const {analysis,speaker,sourceIndex}=input;
  const selector=createExcerptSelector(project,baseRevision,queries,{paddingSeconds,maxGapSeconds,analysis,speaker,sourceIndex});
  // Bind the label map even when two different passages have identical text.
  // Cache reuse metadata is deliberately excluded.
  const row=analysis?.recordings[sourceIndex];
  const digest=createHash("sha256").update(JSON.stringify([
    "excerpt-v2",baseRevision,queries,paddingSeconds,maxGapSeconds,selector.choices,
    ...(row ? [sourceIndex,speaker,row.sha256,row.speakers.id,row.speakers.version,row.speakers.turns] : [])
  ])).digest("hex");
  const common={revision:selector.revision,shortlistId:digest};
  if (shortlistId===undefined) return {...common,choices:selector.choices};
  if (digest!==shortlistId) invalid("Shortlist changed. Request fresh choices before selecting excerpts.");
  const excerpts=selector.select(project,ids).map(({operations,...range})=>({
    ...range,request:{baseRevision,operations}
  }));
  return {...common,excerpts};
}
