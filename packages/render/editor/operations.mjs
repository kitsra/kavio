import { validateBrand } from "./brand.mjs";
import { motionKit } from "./motion.mjs";
import { removeWords, reviewWordCuts } from "./word-cuts.mjs";
import { sceneRange, trimByFrames, sceneCuts, editRange } from "./trim.mjs";
import { createHash } from "node:crypto";
import { sceneAudioFields, validateSceneAudio, validateProject } from "./project.mjs";

function fail(message, code = "INVALID_EDIT") {
  throw Object.assign(new Error(message), { code });
}

function fields(value, names) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some((key) => !names.includes(key)) ||
      names.some((key) => !Object.hasOwn(value, key)))
    fail("Expected exactly these fields: " + names.join(", "));
}

// Hash the entire parsed snapshot, including edits made in the browser.
function revision(project) {
  return createHash("sha256").update(JSON.stringify(project)).digest("hex");
}

export function inspectEdit(project) {
  validateProject(project);
  const wordCutReview = reviewWordCuts(project);
  let frames = 0;
  const scenes = project.scenes.map(scene => {
    const { id, sourceIndex = 0, start, end } = scene;
    const startFrame = frames;
    const durationFrames = Math.round((end - start) * project.fps);
    frames += durationFrames;
    const item = { id, sourceIndex, start, end, startFrame, durationFrames };
    for (const key of sceneAudioFields)
      if (scene[key] !== undefined) item[key] = structuredClone(scene[key]);
    return item;
  });
  return {
    ...(wordCutReview && {wordCutReview}),
    ...(project.audioClips?.length && {audioClips:structuredClone(project.audioClips)}),
    revision: revision(project), fps: project.fps, frames,
    captions: project.captions !== false, wordCount: project.words.length, scenes,
  };
}

function applyOne(project, action, limits) {
  if (action?.op === "set_audio_clips") {
    fields(action, ["op", "clips"]);
    if (!Array.isArray(action.clips) || action.clips.length > 32) fail("Expected up to 32 audio clips.");
    if (action.clips.length) project.audioClips = structuredClone(action.clips);
    else delete project.audioClips;
    return;
  }
  if (action?.op === "set_brand") {
    fields(action, ["op", "brand"]);
    if (action.brand === null) delete project.brand;
    else {
      validateBrand(action.brand);
      project.brand = structuredClone(action.brand);
    }
    return;
  }
  if (action?.op === "remove_words") {
    fields(action, ["op", "indexes"]);
    Object.assign(project, removeWords(project, action.indexes, limits?.maxBytes));
    return;
  }
  if (action?.op === "set_captions") {
    fields(action, ["op", "enabled"]);
    if (typeof action.enabled !== "boolean") fail("Expected boolean enabled.");
    project.captions = action.enabled;
    return;
  }
  if (action?.op === "correct_word") {
    fields(action, ["op", "index", "word"]);
    if (!Number.isInteger(action.index) || !project.words[action.index] ||
        typeof action.word !== "string" || !action.word.trim())
      fail("Expected a valid transcript index and nonempty word.");
    project.words[action.index].word = action.word;
    return;
  }
  if (["insert_source", "overwrite_source", "extract_range"].includes(action?.op)) {
    fields(action, ["op", "atFrame", "durationFrames", ...(action.op === "extract_range" ? [] : ["sourceIndex", "inFrame"])]);
    project.scenes = editRange(project, action).scenes;
    return;
  }
  const scenes = project.scenes;
  const index = scenes.findIndex((scene) => scene.id === action?.id);
  if (index < 0) fail("Unknown scene ID.");
  const scene = scenes[index];
  const count = Object.hasOwn(action, "count") ? action.count : 1;
  if (["duplicate_scene", "move_scene", "remove_scene"].includes(action.op) &&
      (!Number.isSafeInteger(count) || count < 1 || count > 100 || index + count > scenes.length))
    fail("Choose 1 to 100 consecutive scenes within the sequence.");
  switch (action.op) {
    case "set_scene_audio": {
      fields(action, ["op", "id", "controls"]);
      const { controls } = action;
      if (!controls || typeof controls !== "object" || Array.isArray(controls) ||
          !Object.keys(controls).length || Object.keys(controls).some(key =>
            !sceneAudioFields.includes(key) || controls[key] === undefined))
        fail("Supply scene audio controls. Use null to reset a field.");
      for (const key of sceneAudioFields) {
        if (!Object.hasOwn(controls, key)) continue;
        if (controls[key] === null) delete scene[key];
        else scene[key] = structuredClone(controls[key]);
      }
      validateSceneAudio(scene, project.fps);
      break;
    }
    case "add_lower_third": {
      fields(action, ["op", "id", "frame", "durationFrames", "text"]);
      const { frame, durationFrames, text } = action;
      if (!Number.isSafeInteger(frame) || frame < 0 || !Number.isSafeInteger(durationFrames) || durationFrames < 1 ||
          frame + durationFrames > Math.round((scene.end - scene.start) * project.fps) ||
          typeof text !== "string" || !text.trim() || text.length > 200 || (scene.motion?.length ?? 0) >= 32)
        fail("Choose a nonempty lower third of up to 200 characters inside the scene and leave room for a layer.");
      const item = motionKit().make("lower", { start: scene.start + frame / project.fps,
        end: scene.start + (frame + durationFrames) / project.fps }, project.fps);
      item.text = text;
      item.color = project.brand?.lowerColor ?? item.color;
      (scene.motion ??= []).push(item);
      break;
    }
    case "duplicate_scene": {
      fields(action, ["op", "id", ...["toIndex","count"].filter(key => Object.hasOwn(action, key))]);
      const toIndex = Object.hasOwn(action, "toIndex") ? action.toIndex : index + count;
      project.scenes = sceneCuts(project, index).insertCopies(scenes.slice(index, index + count), toIndex);
      break;
    }
    case "split_scene":
    case "join_scene":
      fields(action, action.op === "split_scene" ? ["op", "id", "frame"] : ["op", "id"]);
      project.scenes = sceneCuts(project, index).apply(action.op, action.frame);
      break;
    case "ripple_in":
    case "ripple_out":
    case "roll_edit":
    case "slip_scene":
    case "slide_scene":
      fields(action, ["op", "id", "deltaFrames"]);
      project.scenes = trimByFrames(project, index, action.op, action.deltaFrames);
      break;
    case "set_scene_range":
      fields(action, ["op", "id", "start", "end"]);
      scenes[index] = sceneRange(project, scene, action.start, action.end);
      break;
    case "trim_scene":
      fields(action, ["op", "id", "start", "end"]);
      if (!Number.isFinite(action.start) || !Number.isFinite(action.end) ||
          action.start < scene.start || action.end > scene.end ||
          Math.round((action.end - action.start) * project.fps) < 1)
        fail("Trim must stay inside the current scene and retain at least one frame. To restore material, use set_scene_range for absolute source times, slip_scene to move both edges together or ripple_in and ripple_out to move individual edges. Use signed deltaFrames, negative for earlier and positive for later.");
      scenes[index] = sceneRange(project, scene, action.start, action.end);
      break;
    case "move_scene":
      fields(action, ["op", "id", "toIndex", ...(Object.hasOwn(action,"count") ? ["count"] : [])]);
      if (!Number.isInteger(action.toIndex) || action.toIndex < 0 || action.toIndex > scenes.length - count)
        fail("Expected a valid destination index.");
      scenes.splice(action.toIndex, 0, ...scenes.splice(index, count));
      break;
    case "remove_scene":
      fields(action, ["op", "id", ...(Object.hasOwn(action,"count") ? ["count"] : [])]);
      if (scenes.length === count) fail("Cannot remove the last scene.");
      scenes.splice(index, count);
      break;
    default:
      fail("Unsupported edit operation.");
  }
}

export function applyEdits(project, request, limits) {
  validateProject(project);
  fields(request, ["baseRevision", "operations"]);
  if (request.baseRevision !== revision(project))
    fail("Project changed. Inspect it again before editing.", "STALE_REVISION");
  if (!Array.isArray(request.operations) || !request.operations.length || request.operations.length > 100)
    fail("Expected 1 to 100 operations.");
  const next = structuredClone(project);
  for (const [index, action] of request.operations.entries()) {
    try {
      applyOne(next, action, limits);
      if (limits?.maxBytes && ["set_scene_audio", "set_audio_clips", "remove_words", "duplicate_scene", "split_scene", "insert_source", "overwrite_source"].includes(action.op) &&
          Buffer.byteLength(JSON.stringify(next)) + 1 > limits.maxBytes)
        fail("Revision exceeds the project size limit.");
    } catch (error) {
      fail("operations[" + index + "]: " + error.message);
    }
  }
  try { validateProject(next); } catch (error) { fail(error.message); }
  return next;
}

// Compare final states so operations that cancel each other produce no changes.
export function editDiff(before, after) {
  const remaining = new Map(after.scenes.map(scene => [scene.id, scene]));
  const previous = new Set(before.scenes.map(s => s.id));
  const added = after.scenes.filter(s => !previous.has(s.id)).map(s => s.id);
  const removed = [], trimmed = [], correctedWords = [];
  const retained = [], motionChanged = [], sceneAudioChanged = [];
  for (const scene of before.scenes) {
    const next = remaining.get(scene.id);
    if (!next) {
      removed.push(scene.id);
      continue;
    }
    retained.push(scene.id);
    if (sceneAudioFields.some(key => JSON.stringify(scene[key]) !== JSON.stringify(next[key])))
      sceneAudioChanged.push(scene.id);
    if (JSON.stringify(scene.motion) !== JSON.stringify(next.motion)) motionChanged.push(scene.id);
    if (scene.start !== next.start || scene.end !== next.end)
      trimmed.push({ id: scene.id, from: [scene.start, scene.end], to: [next.start, next.end] });
  }
  before.words.forEach((word, i) => {
    if (word.word !== after.words[i].word) correctedWords.push(i);
  });
  const previousWords = new Set(before.removedWordIndexes ?? []);
  const removedWords = (after.removedWordIndexes ?? []).filter(i => !previousWords.has(i));
  return {
    ...(JSON.stringify(before.audioClips ?? []) !== JSON.stringify(after.audioClips ?? []) && {audioClipsChanged:true}),
    ...(JSON.stringify(before.brand) !== JSON.stringify(after.brand) && { brandChanged: true }),
    ...(sceneAudioChanged.length && { sceneAudioChanged }),
    ...(motionChanged.length && { motionChanged }),
    ...(removedWords.length && { removedWords }),
    ...(added.length && { added }), removed, trimmed, correctedWords,
    reordered: after.scenes.filter(s => previous.has(s.id)).some((scene, i) => scene.id !== retained[i]),
    captionsChanged: (before.captions !== false) !== (after.captions !== false),
  };
}
