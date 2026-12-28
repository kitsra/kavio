// These clips live on the output clock. Source selection and trims use the
// recording's own clock, independent of the order of the picture edits.
const fields = new Set(["id", "sourceIndex", "offsetFrames", "startFrame", "durationFrames",
  "volume", "pan", "muted", "fadeInFrames", "fadeOutFrames"]);
const frame = value => Number.isSafeInteger(value) && value >= 0;

export function validateAudioClips(project) {
  const clips = project.audioClips;
  if (clips === undefined) return;
  if (!Array.isArray(clips) || clips.length > 32) throw new Error("Expected at most 32 independent audio clips.");
  const length = project.scenes.reduce((n, scene) => n + Math.round((scene.end-scene.start)*project.fps), 0);
  const sources = project.sources ?? [project];
  const ids = new Set();
  for (const [i, clip] of clips.entries()) {
    const invalid = reason => { throw new Error("audioClips[" + i + "]: " + reason); };
    if (!clip || typeof clip !== "object" || Array.isArray(clip) || Object.keys(clip).some(key=>!fields.has(key)))
      invalid("Unexpected audio clip fields.");
    if (typeof clip.id !== "string" || !clip.id.trim() || clip.id.length > 128 || ids.has(clip.id))
      invalid("Expected a unique audio clip ID of 1 to 128 characters.");
    ids.add(clip.id);
    if (!frame(clip.sourceIndex) || !sources[clip.sourceIndex]?.audio)
      invalid("Choose a recording with audio.");
    if (!frame(clip.durationFrames) || clip.durationFrames < 1 || !frame(clip.offsetFrames) ||
        clip.offsetFrames + clip.durationFrames > Math.round(sources[clip.sourceIndex].duration * project.fps))
      invalid("Range exceeds the source recording.");
    if (!frame(clip.startFrame) || clip.startFrame + clip.durationFrames > length)
      invalid("Move or trim the audio clip to fit the picture timeline.");
    if ((clip.volume !== undefined && (!Number.isFinite(clip.volume) || clip.volume < 0 || clip.volume > 1)) ||
        (clip.pan !== undefined && (!Number.isFinite(clip.pan) || clip.pan < -1 || clip.pan > 1)) ||
        (clip.muted !== undefined && typeof clip.muted !== "boolean"))
      invalid("Invalid volume, pan or mute setting.");
    for (const key of ["fadeInFrames","fadeOutFrames"])
      if (clip[key] !== undefined && (!frame(clip[key]) || clip[key] > clip.durationFrames))
        invalid("Each fade must fit within its audio clip.");
  }
}

export function independentTracks(project, paths) {
  validateAudioClips(project);
  return (project.audioClips ?? []).map((clip,i) => {
    const {sourceIndex, offsetFrames, startFrame, durationFrames, pan, fadeInFrames, fadeOutFrames} = clip;
    const src = paths[sourceIndex];
    if (!src) throw new Error("Missing audio clip recording " + sourceIndex);
    const id = "independent" + i;
    const track = {id, asset:id, role:"source", offsetFrames, startFrame, durationFrames,
      volume:clip.muted ? 0 : clip.volume ?? 1, ...(pan && {pan}),
      ...(fadeInFrames && {fadeInFrames}), ...(fadeOutFrames && {fadeOutFrames})};
    return {track, asset:{type:"audio",src}};
  });
}
