import { locateProgramFrame } from "./program-position.mjs";

// A cut lies between two program pictures. Use the same independently
// rounded source offsets and clip durations as composition() and playback.
export function previewRollEdit(project, index, deltaFrames = 0) {
  if (!Number.isSafeInteger(index) || index < 0 || !project.scenes[index + 1])
    throw new RangeError("Choose a scene with a following cut.");
  const scenes = deltaFrames === 0 ? project.scenes.slice() :
    trimByFrames(project, index, "roll_edit", deltaFrames);
  let cut = 0;
  for (let i = 0; i <= index; i++) {
    cut += Math.round((scenes[i].end - scenes[i].start) * project.fps);
  }
  const candidate = { ...project, scenes };
  return {
    scenes,
    outgoing: locateProgramFrame(candidate, cut - 1),
    incoming: locateProgramFrame(candidate, cut)
  };
}

// Embedded in the offline editor by reviewHtml. Build a complete candidate
// before replacing any scene, so a failed neighbor never leaves a half edit.
export function trimByFrames(project, index, mode, deltaFrames) {
  const { fps, scenes } = project;
  if (!Number.isSafeInteger(deltaFrames) || deltaFrames === 0)
    throw new Error("Choose a nonzero whole-frame adjustment.");
  if (!Number.isSafeInteger(index) || !scenes[index]) throw new Error("Select an existing scene.");
  const changes = [];
  switch (mode) {
    case "ripple_in": changes.push([index, 1, 0]); break;
    case "ripple_out": changes.push([index, 0, 1]); break;
    case "roll_edit": changes.push([index, 0, 1], [index + 1, 1, 0]); break;
    case "slip_scene": changes.push([index, 1, 1]); break;
    case "slide_scene": changes.push([index - 1, 0, 1], [index + 1, 1, 0]); break;
    default: throw new Error("Unknown trim mode.");
  }
  const next = scenes.slice();
  for (const [i, moveIn, moveOut] of changes) {
    const scene = scenes[i];
    if (!scene) throw new Error("This trim needs an adjacent scene.");
    const start = scene.start + moveIn * deltaFrames / fps;
    const end = scene.end + moveOut * deltaFrames / fps;
    const expected = Math.round((scene.end - scene.start) * fps) + (moveOut - moveIn) * deltaFrames;
    next[i] = sceneRange(project, scene, start, end, expected);
  }
  checkAudioBudget(next);
  return next;
}

// Validate only the newly exposed intervals. A disjoint move must not
// temporarily expose material in the gap between the old and new ranges.
export function sceneRange(project, scene, start, end, expected = Math.round((end - start) * project.fps)) {
  const { fps } = project;
  if (!Number.isFinite(start) || !Number.isFinite(end)) throw new Error("Expected finite source times.");
  const source = project.sources?.[scene.sourceIndex] ?? project;
  const min = source.offset ?? 0;
  const max = min + source.duration;
  if (start < min - 1e-9 || end > max + 1e-9)
    throw new Error("Trim exceeds the source recording for scene " + scene.id + ".");
  const adjusted = { ...scene, start: Math.max(min, start), end: Math.min(max, end) };
  if (expected < 1 || Math.round((adjusted.end - adjusted.start) * fps) !== expected)
    throw new Error("Trim must retain at least one frame and preserve frame rounding.");
  const playbackStart = time => min + Math.round((time-min)*fps)/fps;
  const before = playbackStart(scene.start), after = playbackStart(adjusted.start);
  const oldEnd = Math.min(max,before+Math.round((scene.end-scene.start)*fps)/fps);
  const newEnd = Math.min(max,after+expected/fps);
  for (const wordIndex of project.removedWordIndexes ?? []) {
    const word = project.words[wordIndex];
    if (!word) continue;
    const overlaps = (a,b) => Math.min(b,word.end) - Math.max(a,word.start) > 1e-9;
    if (overlaps(adjusted.start, Math.min(scene.start, adjusted.end)) ||
        overlaps(Math.max(scene.end, adjusted.start), adjusted.end) ||
        overlaps(after, Math.min(before,newEnd)) || overlaps(Math.max(oldEnd,after),newEnd))
      throw new Error("Trim would restore removed speech. Undo that removal first.");
  }
  return sliceScene(scene, adjusted.start, adjusted.end, fps, min);
}

// Shared by trims, splits, word removal and program range edits.
export function sliceScene(scene, start, end, fps, origin = scene.start) {
  const adjusted = { ...scene, start, end };
  const expected = Math.round((end - start) * fps);
  // Audio automation is scene-local. Keep the existing curve over a
  // retained subrange, interpolating only where a cut crosses a segment.
  const keys = scene.audioEnvelope;
  // A slip moves the recording beneath a fixed-length local curve.
  // Extending a boundary holds the nearest retained gain.
  if (keys?.length && expected !== Math.round((scene.end - scene.start) * fps)) {
    // Absolute trims follow the two source offsets compiled for playback.
    const left = Math.round((start - origin) * fps) - Math.round((scene.start - origin) * fps);
    const right = left + expected;
    const kept = keys.filter(k => k.frame >= left && k.frame <= right)
      .map(k => ({ frame: k.frame - left, value: k.value }));
    function edge(frame) {
      const i = keys.findIndex(k => k.frame >= frame);
      if (i <= 0) return keys[i === 0 ? 0 : keys.length - 1].value;
      const a = keys[i-1], b = keys[i];
      return a.value + (b.value - a.value) * ((frame - a.frame) / (b.frame - a.frame));
    }
    if (left > keys[0].frame && kept[0]?.frame !== 0)
      kept.unshift({frame:0, value:edge(left)});
    if (right < keys.at(-1).frame && kept.at(-1)?.frame !== expected)
      kept.push({frame:expected, value:edge(right)});
    adjusted.audioEnvelope = kept;
  }
  return adjusted;
}

export function checkAudioBudget(scenes) {
  if (scenes.some(scene => (scene.audioEnvelope?.length ?? 0) > 64) ||
      scenes.reduce((n,scene) => n + (scene.audioEnvelope?.length ?? 0), 0) > 512)
    throw new Error("Too many scene audio envelope keys. Use up to 64 per clip and 512 in total.");
}

// Scene IDs are stable across retries and independent of the wall clock.
export function sceneCuts(project, index) {
  const { scenes, fps } = project;
  const left = scenes[index], right = scenes[index+1];
  function attributes(scene) {
    const { id, start, end, audioEnvelope, ...rest } = scene;
    function canonical(value) {
      if (value === null || typeof value !== "object") return JSON.stringify(value);
      if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
      return "{" + Object.keys(value).sort().map(key => JSON.stringify(key) + ":" + canonical(value[key])).join(",") + "}";
    }
    return canonical(rest);
  }
  const frames = scene => Math.round((scene.end - scene.start) * fps);
  function joinedKeys() {
    const a = left.audioEnvelope, b = right.audioEnvelope;
    if (!a && !b) return undefined;
    // The value holds outside the first and last key. A jump at the join
    // cannot be represented by one linear envelope at the same frame.
    if ((a?.at(-1).value ?? 1) !== (b?.[0].value ?? 1)) return null;
    const at = frames(left);
    const keys = [...(a ?? [{ frame: at, value: 1 }])];
    const tail = (b ?? [{ frame: 0, value: 1 }]).map(k => ({ frame: k.frame + at, value: k.value }));
    if (keys.at(-1).frame === at && tail[0].frame === at) {
      tail.shift();
      const p = keys.at(-2), q = tail[0];
      if (p && q && keys.at(-1).value === p.value + (q.value-p.value)*((at-p.frame)/(q.frame-p.frame)))
        keys.pop();
    }
    return keys.concat(tail);
  }
  function joinError() {
    if (!left || !right) return "No following scene to join.";
    if ((left.sourceIndex ?? 0) !== (right.sourceIndex ?? 0)) return "Scenes use different source recordings.";
    if (Math.abs(left.end - right.start) > 1e-9) return "Scenes are not contiguous in the source timeline.";
    if (left.motion?.length || right.motion?.length)
      return "Scenes with animation cannot be joined because the animation would restart differently.";
    if (attributes(left) !== attributes(right)) return "Scenes have different motion or scene attributes.";
    const keys = joinedKeys();
    if (keys === null) return "Scene audio levels jump at this join. Match the boundary values first.";
    if (keys?.length > 64) return "Joining would exceed 64 audio envelope keys.";
    if (frames(left) + frames(right) !== Math.round((right.end - left.start) * fps)) return "Joining would change frame rounding.";
    return "";
  }
  function copiesWithFreshIds(sources) {
    const ids = new Set(scenes.map(s => s.id));
    let n = 1;
    return sources.map(source => {
      while (ids.has("scene-copy-" + n)) n++;
      return { ...structuredClone(source), id: "scene-copy-" + n++ };
    });
  }
  // Transcript removals can change after a copy. Scan in source-time
  // order, then clone in sequence order so repeats remain distinct.
  function insertCopies(sources, toIndex = index + 1) {
    if (!Array.isArray(sources) || !sources.length || sources.some(source => !source) || !Number.isSafeInteger(toIndex) ||
        toIndex < 0 || toIndex > scenes.length)
      throw new Error("Choose a valid scene insertion index.");
    if (project.removedWordIndexes?.length) {
      const byStart = (a,b) => a.start - b.start;
      const removed = project.removedWordIndexes.map(i => project.words[i]).filter(word => word && word.end - word.start > 1e-9).sort(byStart);
      let i = 0;
      const ranges = sources.map(source=>{
        const item = project.sources?.[source.sourceIndex] ?? project;
        const origin = item.offset ?? 0;
        const start = origin + Math.round((source.start-origin)*fps)/fps;
        const end = Math.min(origin+item.duration,start+frames(source)/fps);
        return {start:Math.min(start,source.start),end:Math.max(end,source.end)};
      });
      for (const range of ranges.sort(byStart)) {
        while (i < removed.length && removed[i].end <= range.start + 1e-9) i++;
        if (i < removed.length && removed[i].start < range.end - 1e-9)
          throw new Error("Paste would restore removed speech. Undo that removal first.");
      }
    }
    const next = scenes.slice(0,toIndex).concat(copiesWithFreshIds(sources), scenes.slice(toIndex));
    checkAudioBudget(next);
    return next;
  }
  function insertCopy(source, toIndex) {
    return insertCopies([source], toIndex);
  }
  function apply(op, frame) {
    if (!left) throw new Error("Select an existing scene.");
    const next = scenes.slice();
    if (op === "join_scene") {
      const problem = joinError();
      if (problem) throw new Error(problem);
      const keys = joinedKeys();
      next.splice(index, 2, { ...left, end: right.end, ...(keys && {audioEnvelope:keys}) });
      checkAudioBudget(next);
      return next;
    }
    if (op === "duplicate_scene") return insertCopy(left);
    if (op !== "split_scene") throw new Error("Unknown scene cut.");
    if (!Number.isSafeInteger(frame) || frame < 1 || frame >= frames(left))
      throw new Error("Choose a local split frame strictly inside the scene.");
    const [copy] = copiesWithFreshIds([left]);
    const point = left.start + frame / fps;
    Object.assign(copy, sliceScene(copy, point, left.end, fps));
    next[index] = sliceScene(left, left.start, point, fps);
    if (frames(next[index]) + frames(copy) !== frames(left)) throw new Error("Split would change frame rounding.");
    next.splice(index+1, 0, copy);
    checkAudioBudget(next);
    return next;
  }
  return { apply, joinError, insertCopy, insertCopies };
}

// Half-open frame ranges. Source frames are local to one recording, while
// atFrame refers to the current assembled sequence, including repeated scenes.
export function editRange(project, action) {
  const { fps, scenes } = project;
  const { op, atFrame, durationFrames, sourceIndex, inFrame } = action;
  const extract = op === "extract_range";
  if (!extract && op !== "insert_source" && op !== "overwrite_source") throw new Error("Unknown range edit.");
  const length = scene => Math.round((scene.end - scene.start) * fps);
  const total = scenes.reduce((n, scene) => n + length(scene), 0);
  const until = atFrame + (op === "insert_source" ? 0 : durationFrames);
  if (!Number.isSafeInteger(atFrame) || atFrame < 0 || !Number.isSafeInteger(durationFrames) ||
      durationFrames < 1 || !Number.isSafeInteger(until) || until > total || (extract && durationFrames === total))
    throw new Error("Choose a valid sequence range and retain at least one frame.");
  const ids = new Set(scenes.map(s => s.id));
  let n = 1;
  function freshId() {
    while (ids.has("scene-range-" + n)) n++;
    return "scene-range-" + n++;
  }
  let inserted;
  if (!extract) {
    const source = (project.sources ?? [project])[sourceIndex];
    if (!Number.isSafeInteger(sourceIndex) || !source || !Number.isSafeInteger(inFrame) || inFrame < 0 ||
        !Number.isSafeInteger(inFrame + durationFrames) || inFrame + durationFrames > Math.round(source.duration * fps))
      throw new Error("Choose an in point and duration within one source.");
    const offset = source.offset ?? 0;
    const start = offset + inFrame / fps;
    const end = offset + Math.min(source.duration,(inFrame + durationFrames) / fps);
    for (const i of project.removedWordIndexes ?? []) {
      const word = project.words[i];
      if (word && Math.min(end,word.end) - Math.max(start,word.start) > 1e-9)
        throw new Error("Range would restore removed speech. Undo that removal first.");
    }
    inserted = { id:freshId(), ...(project.version === 2 ? { sourceIndex } : {}), start, end };
  }
  const before = [], after = [];
  let cursor = 0;
  for (const scene of scenes) {
    const stop = cursor + length(scene);
    if (stop <= atFrame) before.push(scene);
    else if (cursor >= until) after.push(scene);
    else {
      const head = cursor < atFrame, tail = stop > until;
      if ((head || tail) && scene.motion?.length)
        throw new Error("A boundary crosses an animated scene. Choose its edge to preserve keyframe timing.");
      if (head) before.push(sliceScene(scene, scene.start, scene.start + (atFrame - cursor) / fps, fps));
      if (tail) after.push({ ...sliceScene(scene, scene.start + (until - cursor) / fps, scene.end, fps), id:head ? freshId() : scene.id });
    }
    cursor = stop;
  }
  const next = [...before, ...(inserted ? [inserted] : []), ...after];
  if (next.reduce((n,s) => n + length(s),0) !== total - (until-atFrame) + (inserted ? durationFrames : 0))
    throw new Error("Range edit would change frame rounding.");
  checkAudioBudget(next);
  return { scenes:next, index:Math.min(before.length,next.length-1) };
}
