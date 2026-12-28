import { captionCues, indexWords } from "./speech.mjs";
import { motionFrameRange } from "./motion.mjs";

function addSceneFrames(add, position) {
  if (!position || position.durationFrames < 1) return;
  add(position.startFrame);
  add(position.startFrame + Math.floor((position.durationFrames - 1) / 2));
  add(position.startFrame + position.durationFrames - 1);
}

function addMotionFrames(add, scene, position, fps) {
  if (!scene?.motion?.length || !position) return;
  for (const item of scene.motion) {
    if (item.hidden) continue;
    const { first, end } = motionFrameRange(scene, item, fps);
    if (end <= first) continue;
    const last = end - 1;
    add(position.startFrame + first);
    add(position.startFrame + Math.floor((first + last) / 2));
    add(position.startFrame + last);
  }
}

function changedSceneIds(after, summary) {
  const diff = summary.diff;
  const ids = new Set(summary.estimatedInvalidatedScenes ?? []);
  for (const item of diff.trimmed ?? []) ids.add(item.id);
  for (const id of diff.added ?? []) ids.add(id);
  for (const id of diff.motionChanged ?? []) ids.add(id);
  for (const id of diff.sceneAudioChanged ?? []) ids.add(id);
  if (diff.brandChanged || diff.captionsChanged)
    for (const scene of after.scenes) ids.add(scene.id);
  return ids;
}

function changedJoinFrames(before, positions, total, diff, add, joins) {
  function addJoin(frame) {
    joins.add(frame);
    add(frame - 1);
    add(frame);
  }
  const previous = new Map(before.scenes.map((scene, i) => [scene.id, before.scenes[i - 1]?.id]));
  if (before.scenes[0].id !== positions[0].id) add(0);
  if (before.scenes.at(-1).id !== positions.at(-1).id) add(total - 1);
  for (let index = 1; index < positions.length; index += 1) {
    if (previous.get(positions[index].id) !== positions[index - 1].id)
      addJoin(positions[index].startFrame);
  }
  // A roll/ripple can retain both IDs and their order while changing either
  // picture at the cut. Review the adjacent output frames in that case too.
  const trimmed = new Set((diff.trimmed ?? []).map(item => item.id));
  for (const [index, position] of positions.entries()) {
    if (!trimmed.has(position.id)) continue;
    if (index > 0) addJoin(position.startFrame);
    if (index + 1 < positions.length) addJoin(position.startFrame + position.durationFrames);
  }
}

function addCorrectedWordFrames(after, positions, correctedWords, add) {
  if (!correctedWords.length || after.captions === false) return;
  const index = indexWords(correctedWords.map(i => after.words[i]).sort((a, b) => a.start - b.start));
  for (const position of positions) {
    for (const cue of captionCues(index, [position], after.fps)) {
      for (const word of cue.words) {
        add(position.startFrame + word.startFrame);
        add(position.startFrame + word.endFrame - 1);
      }
    }
  }
}

function addAudioClipFrames(before, after, changed, add) {
  if (!changed) return;
  const current = new Map((after.audioClips ?? []).map(clip => [clip.id, clip]));
  const previous = new Map((before.audioClips ?? []).map(clip => [clip.id, clip]));
  for (const id of new Set([...current.keys(), ...previous.keys()])) {
    const beforeClip = previous.get(id);
    const afterClip = current.get(id);
    if (JSON.stringify(beforeClip) === JSON.stringify(afterClip)) continue;
    // A deleted clip has no new content, but its old output position still
    // shows the now-exposed mix at that program time.
    const clip = afterClip ?? beforeClip;
    if (!clip) continue;
    add(clip.startFrame);
    add(clip.startFrame + Math.floor((clip.durationFrames - 1) / 2));
    add(clip.startFrame + clip.durationFrames - 1);
  }
}

function boundedFrames(frames, limit) {
  if (frames.length <= limit) return frames;
  if (limit === 1) return [frames[0]];
  return Array.from({length: limit}, (_, index) =>
    frames[Math.floor(index * (frames.length - 1) / (limit - 1))]
  );
}

/**
 * Return output-clock review frames for a completed planEdits operation.
 * `summary.scenes` and `summary.frames` are the canonical rounded program
 * clock, avoiding source-time ambiguity for repeated recordings and cuts.
 */
export function editReviewFrames(before, after, summary, limit = 24) {
  if (!summary || typeof summary !== "object" || !summary.diff || !Array.isArray(summary.scenes) ||
      !Number.isSafeInteger(summary.frames) || summary.frames < 1)
    throw new TypeError("Expected a validated planEdits summary.");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 120)
    throw new RangeError("Review frame limit must be an integer from 1 to 120.");

  const total = summary.frames;
  const candidates = new Set();
  const add = frame => {
    if (Number.isSafeInteger(frame) && frame >= 0 && frame < total) candidates.add(frame);
  };
  const positions = summary.scenes;
  const byId = new Map(positions.map(position => [position.id, position]));
  const scenes = new Map(after.scenes.map(scene => [scene.id, scene]));
  for (const id of changedSceneIds(after, summary)) {
    const position = byId.get(id);
    addSceneFrames(add, position);
    addMotionFrames(add, scenes.get(id), position, after.fps);
  }
  const joins = new Set();
  changedJoinFrames(before, positions, total, summary.diff, add, joins);
  addCorrectedWordFrames(after, positions, summary.diff.correctedWords ?? [], add);
  addAudioClipFrames(before, after, summary.diff.audioClipsChanged === true, add);

  const sorted = [...candidates].sort((left, right) => left - right);
  // Reserve changed cuts in pairs. A sparse sample of the entire frame
  // list could otherwise leave only one picture from every other cut.
  const selected = new Set();
  if (sorted.length > limit && limit >= 2 && joins.size) {
    for (const cut of boundedFrames([...joins].sort((a, b) => a - b), Math.floor(limit / 2))) {
      selected.add(cut - 1);
      selected.add(cut);
    }
  }
  if (selected.size < limit) {
    for (const frame of boundedFrames(sorted.filter(frame => !selected.has(frame)), limit - selected.size))
      selected.add(frame);
  }
  return {
    frames: [...selected].sort((a, b) => a - b),
    totalCandidates: sorted.length,
    truncated: sorted.length > limit
  };
}
