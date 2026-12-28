import { sliceScene, checkAudioBudget } from "./trim.mjs";

// Embedded verbatim in the offline editor. Times refer to the cumulative source
// clock, so a word decision applies to every occurrence of its source range.
export function removeWords(project, indexes, maxBytes = Infinity, initial = false) {
  if (!Array.isArray(indexes) || !indexes.length || indexes.some(i =>
    !Number.isSafeInteger(i) || i < 0 || i >= project.words.length))
    throw new Error("Choose valid source transcript indices.");
  const intervals = [];
  const selected = [...new Set(indexes)];
  for (const word of selected.map(i => project.words[i]).sort((a, b) => a.start - b.start)) {
    if (!Number.isFinite(word.start) || !Number.isFinite(word.end) || word.end <= word.start)
      throw new Error("Invalid source transcript timing.");
    const tail = intervals.at(-1);
    if (tail && word.start <= tail.end) tail.end = Math.max(tail.end, word.end);
    else intervals.push({ start: word.start, end: word.end });
  }
  const ids = new Set(project.scenes.map(s => s.id));
  const scenes = [];
  let size = 0;
  let changed = false;
  let serial = 1;
  for (const source of project.scenes) {
    const {fps} = project;
    const item = project.sources?.[source.sourceIndex] ?? project;
    const origin = item.offset ?? 0;
    const first = Math.round((source.start-origin)*fps);
    const stop = first + Math.round((source.end-source.start)*fps);
    // Inspect both the nominal edit and the actual compiled playback interval.
    const from = Math.max(origin,Math.min(source.start,origin+first/fps));
    const until = Math.min(origin+item.duration,Math.max(source.end,origin+stop/fps));
    let cursor = first, clipped = false;
    let retained = false;
    function keep(after, final = false) {
      if (after <= cursor) return;
      const start = clipped ? Math.max(source.start,origin+cursor/fps) : source.start;
      let end = final ? source.end : Math.min(source.end,origin+after/fps);
      // Changing the in point changes the fractional phase of the duration.
      // Keep the original last picture without adding a frame at a cut.
      const length = Math.round((end-start)*fps);
      if (length > after-cursor) end = start+(after-cursor)/fps;
      if (final && length < after-cursor) end = Math.min(origin+item.duration,origin+after/fps);
      if (Math.round((end-start)*fps) < 1) return;
      let id = source.id;
      if (retained) {
        while (ids.has("word-cut-" + serial)) serial++;
        id = "word-cut-" + serial++;
        ids.add(id);
      }
      const part = { ...sliceScene(source, start, end, fps, origin), id };
      if (Number.isFinite(maxBytes)) {
        size += JSON.stringify(part).length;
        if (size > maxBytes) throw new Error("Word cuts exceed the project size limit.");
      }
      scenes.push(retained ? structuredClone(part) : part);
      retained = true;
    }
    let lo = 0, hi = intervals.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (intervals[mid].end <= from+1e-9) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < intervals.length && intervals[i].start < until-1e-9; i++) {
      changed = true;
      const interval = intervals[i];
      keep(Math.min(stop,Math.floor((interval.start-origin)*fps+1e-8)));
      clipped = true;
      cursor = Math.max(cursor,Math.ceil((interval.end-origin)*fps-1e-8));
    }
    keep(stop,true);
  }
  if (!initial && !changed) throw new Error("Selected words are already outside the cut.");
  if (!initial && !scenes.length) throw new Error("Removal would leave an empty cut.");
  checkAudioBudget(scenes);
  const removed = new Set([...(project.removedWordIndexes ?? []), ...selected]);
  return { scenes, removedWordIndexes: [...removed].sort((a, b) => a - b) };
}

// Review the final cut, including older projects and tracks added after a
// removal. Keep source strings and transcript text out of the report.
export function reviewWordCuts(project) {
  if (!project.removedWordIndexes?.length) return;
  const {fps,words} = project;
  const removed = new Set(project.removedWordIndexes);
  const sources = project.sources ?? [project];
  const byMedia = new Map(), windows = [];
  function merge(ranges,start,end) {
    if (end<=start) return;
    const tail = ranges.at(-1);
    if (tail && start<=tail.end) tail.end = Math.max(tail.end,end);
    else ranges.push({start,end});
  }
  // Coalesce before crossing recording boundaries so even many nested word
  // timestamps require only a single sweep through the source list.
  const intervals = [];
  for (const w of [...removed].map(i=>words[i]).sort((a,b)=>a.start-b.start))
    merge(intervals,w.start,w.end);
  let cursor = 0;
  for (const item of sources) {
    const origin = item.offset ?? 0, stop = origin+item.duration;
    while (cursor<intervals.length && intervals[cursor].end<=origin) cursor++;
    for (let i=cursor;i<intervals.length && intervals[i].start<stop;i++) {
      const first = Math.max(0,Math.floor((intervals[i].start-origin)*fps+1e-8));
      const after = Math.ceil((Math.min(stop,intervals[i].end)-origin)*fps-1e-8);
      if (after<=first) continue;
      merge(windows,origin+first/fps,Math.min(stop,origin+after/fps));
      if (!byMedia.has(item.source)) byMedia.set(item.source,[]);
      byMedia.get(item.source).push({start:first,end:after});
    }
  }
  // A file can be registered more than once at different timeline offsets.
  for (const [path,rows] of byMedia) {
    const local = [];
    for (const row of rows.sort((a,b)=>a.start-b.start)) merge(local,row.start,row.end);
    byMedia.set(path,local);
  }
  function overlap(ranges,start,end,epsilon=0) {
    let lo=0, hi=ranges.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (ranges[mid].end<=start+epsilon) lo=mid+1;
      else hi=mid;
    }
    if (ranges[lo]?.start<end-epsilon) return ranges[lo];
  }

  const sharedWordIndexes=[], replays=[];
  let sharedWordCount=0, replayCount=0;
  for (const [index,word] of words.entries()) {
    if (removed.has(index) || word.end<=word.start || !overlap(windows,word.start,word.end,1e-9)) continue;
    sharedWordCount++;
    if (sharedWordIndexes.length<32) sharedWordIndexes.push(index);
  }
  function check(lane,index,sourceIndex,offset,length,at) {
    const ranges=byMedia.get(sources[sourceIndex].source);
    if (!ranges) return;
    const hit=overlap(ranges,offset,offset+length);
    if (!hit) return;
    replayCount++;
    if (replays.length<32) replays.push({lane,index,sourceIndex,
      startFrame:at+Math.max(0,hit.start-offset),endFrame:at+Math.min(length,hit.end-offset)});
  }
  // Report independent tracks first so repeated scenes cannot hide them.
  for (const [i,clip] of (project.audioClips??[]).entries()) {
    if (!clip.muted && clip.volume!==0)
      check("audioClip",i,clip.sourceIndex,clip.offsetFrames,clip.durationFrames,clip.startFrame);
  }
  let at=0;
  for (const [i,scene] of project.scenes.entries()) {
    const sourceIndex=scene.sourceIndex??0, item=sources[sourceIndex];
    const length=Math.round((scene.end-scene.start)*fps);
    if (item.audio && !scene.audioMuted && scene.audioGain!==0 && !scene.audioEnvelope?.every(k=>k.value===0))
      check("scene",i,sourceIndex,Math.round((scene.start-(item.offset??0))*fps),length,at);
    at+=length;
  }
  if (sharedWordCount || replayCount) return {sharedWordCount,sharedWordIndexes,replayCount,replays};
}
