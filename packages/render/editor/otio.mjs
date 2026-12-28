import { inspectEdit } from "./operations.mjs";
import { sceneAudioFields as pictureControls, validateProject } from "./project.mjs";

const time = (value,rate) => ({ OTIO_SCHEMA:"RationalTime.1",value,rate });
const range = (start,length,rate) => ({
  OTIO_SCHEMA:"TimeRange.1",start_time:time(start,rate),duration:time(length,rate),
});
const item = (OTIO_SCHEMA,name) => ({ OTIO_SCHEMA,name,metadata:{},effects:[],markers:[],enabled:true });

function check(condition, message) {
  if (!condition) throw Object.assign(new Error(message),{code:"OTIO_UNSUPPORTED"});
}

function references(urls, count) {
  check(Array.isArray(urls) && urls.length === count && new Set(urls).size === count &&
    urls.every(url=>typeof url === "string" && url.trim().length > 0),"Supply a unique media URL per recording.");
}

const audioControls = ["volume","pan","muted","fadeInFrames","fadeOutFrames"];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

// These controls use the clip's local frame clock. A foreign edit can
// reorder whole clips, but a new trim needs a reviewed envelope.
function readPictureAudio(tag, path, url, first, length, fps) {
  check(record(tag) && tag.version===1 && tag.url===url && tag.first===first &&
    tag.length===length && tag.fps===fps && Object.keys(tag).length===6,
    "Unsupported or stale picture audio metadata at "+path);
  const controls=tag.controls;
  check(record(controls) && Object.keys(controls).length===pictureControls.length &&
    pictureControls.every(key=>Object.hasOwn(controls,key) && controls[key]!==undefined) &&
    pictureControls.some(key=>controls[key]!==null),
    "Unsupported picture audio controls at "+path);
  // validateProject checks values and the total envelope budget after import.
  return Object.fromEntries(pictureControls.filter(key=>controls[key]!==null)
    .map(key=>[key,structuredClone(controls[key])]));
}

function mediaClip(id,first,length,fps,source,url) {
  return {...item("Clip.2",id),source_range:range(first,length,fps),
    active_media_reference_key:"DEFAULT_MEDIA",
    media_references:{DEFAULT_MEDIA:{OTIO_SCHEMA:"ExternalReference.1",metadata:{},name:"",
      target_url:url,available_range:range(0,Math.ceil(source.duration*fps),fps)}}};
}

// Media URLs are explicit so an export never discloses a private source path by default.
export function exportOtio(project, urls) {
  const {fps,scenes,captions} = inspectEdit(project);
  const sources = project.version === 1 ? [project] : project.sources;
  references(urls,sources.length);
  const losses = [];
  if (sources.some(s=>s.audio)) losses.push("embedded_audio_only");
  if (project.audioClips?.some(clip=>audioControls.some(key=>clip[key] !== undefined)))
    losses.push("independent_mix_metadata_only");
  const tagged=project.scenes.filter(scene=>pictureControls.some(key=>scene[key]!==undefined)).length;
  if (tagged) losses.push("clip_mix_metadata_only");
  if (project.words.length || project.removedWordIndexes?.length) losses.push("transcript");
  if (captions && project.words.length) losses.push("captions");
  for (const key of ["brand","framing","markers","waveform"])
    if (project[key] && project[key].length !== 0) losses.push(key);
  if (project.scenes.some(s=>s.motion?.length)) losses.push("motion");
  const children = scenes.map(({id,start,end,sourceIndex,durationFrames},i)=>{
    const source = sources[sourceIndex];
    const local = (start-(source.offset ?? 0))*fps;
    const first = Math.round(local);
    if (Math.abs(first-local)>1e-6 || Math.abs((end-start)*fps-durationFrames)>1e-6)
      losses.push("rounded_to_frames:"+id);
    const url=urls[sourceIndex];
    const clip=mediaClip(id,first,durationFrames,fps,source,url);
    const scene=project.scenes[i];
    if (pictureControls.some(key=>scene[key]!==undefined)) {
      // Explicit null distinguishes absent controls from a partially stripped tag.
      const controls=Object.fromEntries(pictureControls.map(key=>[key,structuredClone(scene[key]??null)]));
      clip.metadata.kavio={clipAudio:{version:1,url,first,length:durationFrames,fps,controls}};
    }
    return clip;
  });
  // Independent lanes can overlap. A leading Gap on each lane expresses
  // its program offset without changing the source trim.
  const audio = (project.audioClips ?? []).map((clip,index)=>{
    const {id,startFrame,sourceIndex,offsetFrames,durationFrames}=clip;
    const take=mediaClip(id,offsetFrames,durationFrames,fps,sources[sourceIndex],urls[sourceIndex]);
    const controls=Object.fromEntries(audioControls.filter(key=>clip[key]!==undefined).map(key=>[key,clip[key]]));
    const gap={...item("Gap.1",""),source_range:range(0,startFrame,fps)};
    return {...item("Track.1","A"+(index+1)),kind:"Audio",source_range:null,
      metadata:{kavio:{independentAudio:1,controls}},children:startFrame ? [gap,take] : [take]};
  });
  const track = { ...item("Track.1","V1"),kind:"Video",source_range:null,children };
  const timeline = { OTIO_SCHEMA:"Timeline.1",name:"Kavio cut",global_start_time:null,
    metadata:{kavio:{width:project.width,height:project.height,fps,...(tagged && {clipAudioCount:tagged})}},
    tracks:{...item("Stack.1","tracks"),source_range:null,children:[track,...audio]} };
  return {timeline,losses};
}

// Only caller-approved local recording descriptors can reach an edit. Never open target_url.
export function importOtio(timeline, {width,height,fps,recordings}) {
  check(Array.isArray(recordings) && recordings.length,"Expected a recording catalog.");
  const urls = recordings.map(r=>r.url);
  references(urls,recordings.length);
  let duration = 0;
  const sources = recordings.map(({source,audio,duration:length})=>{
    const entry = {source,audio,duration:length,offset:duration};
    duration += length;
    return entry;
  });
  const losses = new Set();
  function inspect(node,schema,path) {
    check(node?.OTIO_SCHEMA === schema && node.enabled !== false && !node.effects?.length,
      "Unsupported, disabled or effected item at "+path);
    if (node.markers?.length) losses.add("markers:"+path);
    if (Object.keys(node.metadata ?? {}).length) losses.add("metadata:"+path);
    if (node.color != null) losses.add("color:"+path);
  }
  inspect(timeline,"Timeline.1","timeline");
  if (timeline.global_start_time != null) losses.add("global_start_time");
  const stack = timeline.tracks;
  inspect(stack,"Stack.1","stack");
  check(stack.source_range == null && Array.isArray(stack.children) && stack.children.length >= 1 && stack.children.length <= 33,
    "Expected one video track and up to 32 independent audio tracks.");
  const track = stack.children[0];
  inspect(track,"Track.1","track");
  check(track.kind === "Video" && track.source_range == null && Array.isArray(track.children),
    "Expected an untrimmed video track.");
  function frames(t) {
    check(t?.OTIO_SCHEMA === "RationalTime.1" && t.rate === fps && Number.isSafeInteger(t.value) && t.value >= 0,
      "Expected nonnegative whole frames at the project rate.");
    return t.value;
  }
  function readClip(clip,path,consumeAudio=false) {
    if (consumeAudio) {
      inspect({...clip,metadata:{}},"Clip.2",path);
      if (Object.keys(clip.metadata).length>1 || Object.keys(clip.metadata.kavio).length>1)
        losses.add("metadata:"+path);
    } else inspect(clip,"Clip.2",path);
    const refs = clip.media_references;
    const key = clip.active_media_reference_key;
    check(refs && Object.hasOwn(refs,key),"Missing active media at "+path);
    if (Object.keys(refs).length > 1) losses.add("alternate_media:"+path);
    const ref = refs[key];
    inspect(ref,"ExternalReference.1",path+".media");
    const sourceIndex = urls.indexOf(ref.target_url);
    check(sourceIndex >= 0,"Unmapped media at "+path);
    const source = sources[sourceIndex];
    if (ref.available_image_bounds != null) losses.add("image_bounds:"+path);
    check(clip.source_range?.OTIO_SCHEMA === "TimeRange.1","Expected explicit clip range at "+path);
    const first = frames(clip.source_range.start_time);
    const length = frames(clip.source_range.duration);
    if (ref.available_range != null) {
      const available = ref.available_range;
      check(available.OTIO_SCHEMA === "TimeRange.1" && frames(available.start_time) === 0 &&
        first+length <= frames(available.duration),"Unsupported media origin or bounds at "+path);
    }
    check(length > 0 && first+length <= Math.ceil(source.duration*fps),"Invalid recording range at "+path);
    return {source,sourceIndex,first,length};
  }
  const ids = new Set();
  let tagged=0;
  const scenes = track.children.map((clip,i)=>{
    const path = "clips["+i+"]";
    const tag=clip?.metadata?.kavio;
    const taggedClip=record(tag) && Object.hasOwn(tag,"clipAudio");
    const {source,sourceIndex,first,length}=readClip(clip,path,taggedClip);
    const controls=taggedClip ? readPictureAudio(tag.clipAudio,path,urls[sourceIndex],first,length,fps) : {};
    if (taggedClip) tagged++;
    let id = clip.name;
    if (typeof id !== "string" || !id || ids.has(id)) {
      id = "clip-"+(i+1);
      while (ids.has(id)) id += "-copy";
      losses.add("renamed:"+path);
    }
    ids.add(id);
    const end = Math.min(source.duration,(first+length)/fps);
    check(Math.round((end-first/fps)*fps) === length,"Insufficient media at "+path);
    return {id,sourceIndex,start:source.offset+first/fps,end:source.offset+end,...controls};
  });
  const expected=timeline.metadata?.kavio?.clipAudioCount;
  check(expected===undefined || expected===tagged,
    "Picture audio metadata was lost or duplicated. Review the original mix before importing.");
  const project = {version:2,width,height,fps,duration,sources,words:[],captions:false,scenes};
  if (stack.children.length>1) project.audioClips=stack.children.slice(1).map((lane,i)=>{
    const path="audio["+i+"]";
    const tag=lane?.metadata?.kavio;
    // Do not guess whether a foreign audio lane replaces embedded program
    // audio. Importing it as an overlay could double the soundtrack.
    check(lane?.kind==="Audio" && lane.source_range==null && tag?.independentAudio===1 &&
      Array.isArray(lane.children) && [1,2].includes(lane.children.length),
      "Expected an independent Kavio audio track at "+path);
    const {controls}=tag;
    check(controls && typeof controls==="object" && !Array.isArray(controls) &&
      Object.keys(controls).every(key=>audioControls.includes(key)),"Unsupported mix controls at "+path);
    inspect({...lane,metadata:{}},"Track.1",path);
    if (Object.keys(lane.metadata).length>1 || Object.keys(tag).length>2) losses.add("metadata:"+path);
    let startFrame=0;
    if (lane.children.length===2) {
      const gap=lane.children[0];
      inspect(gap,"Gap.1",path+".gap");
      check(gap.source_range?.OTIO_SCHEMA==="TimeRange.1" && frames(gap.source_range.start_time)===0,
        "Expected a leading gap at "+path);
      startFrame=frames(gap.source_range.duration);
    }
    const take=lane.children.at(-1);
    const {sourceIndex,first,length}=readClip(take,path+".clip");
    return {id:take.name,sourceIndex,offsetFrames:first,startFrame,durationFrames:length,...controls};
  });
  try { validateProject(project); }
  catch (error) { check(false,error.message); }
  if (sources.some(s=>s.audio)) losses.add("audio_from_catalog");
  return {project,losses:[...losses]};
}
