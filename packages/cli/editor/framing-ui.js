// Source-local framing keys are shared with the renderer; this module only
// edits the existing `state.framing` structure and never creates media data.
const framingInputs = [$("framingX"), $("framingY"), $("framingWide"), $("framingCut")];

function framingTrack(index) {
  return state.framing?.version === 1 && Array.isArray(state.framing.tracks) ? state.framing.tracks[index] : null;
}
function framingFrame() {
  return Math.max(0, Math.min(Math.ceil(sources[playingSource].duration * state.fps) - 1, Math.round(video.currentTime * state.fps)));
}
function framingMessage(message) {
  $("framingStatus").textContent = message;
}
function framingBaseline() {
  return { version: 1, tracks: sources.map(() => [{ frame: 0, wide: true }]) };
}
function renderFramingControls() {
  const index = playingSource;
  const source = sources[index];
  const enabled = Boolean(source && Number.isSafeInteger(index));
  const frame = enabled ? framingFrame() : 0;
  const track = enabled ? framingTrack(index) : null;
  let lo=0, hi=track?.length ?? 0;
  while (lo<hi) {
    const mid=(lo+hi)>>>1;
    if (track[mid].frame<frame) lo=mid+1;
    else hi=mid;
  }
  const exact = track?.[lo]?.frame === frame ? track[lo] : null;
  const focus = track ? focusAt(track, frame) : null;
  const wide = exact?.wide === true || (!exact && !focus);
  if (!framingInputs.some((input) => document.activeElement === input)) {
    $("framingX").value = String((exact?.x ?? focus?.x ?? 0.5).toFixed(4));
    $("framingY").value = String((exact?.y ?? focus?.y ?? 0.5).toFixed(4));
    $("framingWide").checked = wide;
    $("framingCut").checked = exact?.cut === true;
  }
  $("framingX").disabled = !enabled || $("framingWide").checked;
  $("framingY").disabled = !enabled || $("framingWide").checked;
  $("framingCut").disabled = !enabled || !frame || $("framingWide").checked;
  $("setFraming").disabled = !enabled;
  $("deleteFraming").disabled = !enabled || !exact;
  $("framingStatus").textContent = enabled ? `Recording ${index + 1}, source frame ${frame}` : "No recording selected.";
}
function updateFraming(wide) {
  const index = playingSource;
  if (!Number.isSafeInteger(index) || !sources[index]) return;
  const frame = framingFrame();
  const x = $("framingX").valueAsNumber, y = $("framingY").valueAsNumber;
  if (!wide && (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1)) {
    framingMessage("Focus X and Y must be between 0 and 1.");
    return;
  }
  const next = structuredClone(state.framing ?? framingBaseline());
  const track = next.tracks[index];
  const key = wide ? { frame, wide: true } : { frame, x, y };
  const existing = track.findIndex((candidate) => candidate.frame === frame);
  if (!wide && frame && $("framingCut").checked) key.cut = true;
  if (existing < 0 && track.length >= 100000) {
    framingMessage("Remove a framing key before adding another to this recording.");
    return;
  }
  if (existing >= 0) track[existing] = key;
  else track.push(key);
  track.sort((left, right) => left.frame - right.frame);
  remember();
  state.framing = next;
  renderFramingControls();
}
$("framingWide").onchange = renderFramingControls;
for (const input of framingInputs) input.onfocus = () => video.pause();
$("setFraming").onclick = () => updateFraming($("framingWide").checked);
$("deleteFraming").onclick = () => {
  const index = playingSource;
  const track = framingTrack(index);
  if (!track) return;
  const frame = framingFrame();
  const existing = track.findIndex((key) => key.frame === frame);
  if (existing < 0) return;
  const next = structuredClone(state.framing);
  // Every canonical track needs a frame-zero key. Deleting its manual focus
  // restores wide framing there; later keys can be removed entirely.
  if (frame === 0) next.tracks[index][existing] = { frame: 0, wide: true };
  else next.tracks[index].splice(existing, 1);
  remember();
  state.framing = next;
  renderFramingControls();
};
window.addEventListener("kavio-source-change", renderFramingControls);
video.addEventListener("timeupdate", renderFramingControls);
