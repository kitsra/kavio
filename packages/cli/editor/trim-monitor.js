// Embedded after media-bin.js so sourceUrl is available. Preview state remains
// outside project JSON until Apply succeeds through previewRollEdit.
let trimMonitorDelta = 0;
let trimMonitorGeneration = 0;
let trimMonitorInvalid = false;
let trimMonitorCutSignature = "";

const trimOutgoing = $("trimOutgoing");
const trimIncoming = $("trimIncoming");

function trimMonitorAvailable() {
  return Number.isInteger(active) && active >= 0 && active + 1 < state.scenes.length;
}

function trimMonitorSignature() {
  const outgoing = state.scenes[active];
  const incoming = state.scenes[active + 1];
  return outgoing && incoming
    ? JSON.stringify([active, outgoing.id, outgoing.sourceIndex, outgoing.start, outgoing.end, incoming.id, incoming.sourceIndex, incoming.start, incoming.end])
    : "";
}

function trimMonitorLabel(kind, position) {
  const source = sources[position.sourceIndex];
  const name = source?.source.split("/").at(-1) ?? "unknown recording";
  const sourceTime = position.sourceFrame / state.fps;
  return `${kind} · ${name} · ${fmt(sourceTime)} · source frame ${position.sourceFrame} · program ${position.timecode}`;
}

function seekTrimMonitor(video, position, generation) {
  const source = sources[position.sourceIndex];
  if (!source) return;
  const local = clamp(position.sourceFrame / state.fps, 0, Math.max(0, source.duration));
  const token = `${generation}:${position.sourceIndex}:${position.sourceFrame}`;
  video.pause();
  video.dataset.trimMonitorToken = token;
  const seek = () => {
    if (video.dataset.trimMonitorToken !== token || generation !== trimMonitorGeneration) return;
    try {
      video.currentTime = local;
    } catch {
      // The matching error handler below reports a real decode failure. A
      // stale source event must not replace a newer cut preview.
    }
  };
  video.onloadedmetadata = seek;
  video.onerror = () => {
    if (video.dataset.trimMonitorToken === token && generation === trimMonitorGeneration)
      $("trimMonitorStatus").textContent = `Cannot preview ${source.source.split("/").at(-1)} in this browser.`;
  };
  if (video.dataset.trimMonitorSource !== String(position.sourceIndex)) {
    video.dataset.trimMonitorSource = String(position.sourceIndex);
    video.src = sourceUrl(source);
    video.load();
  } else if (video.readyState > 0) {
    seek();
  }
}

function previewTrimMonitor(delta) {
  if (!trimMonitorAvailable()) throw new RangeError("Choose a scene with a following cut.");
  return previewRollEdit(state, active, delta);
}

function renderTrimMonitor() {
  const available = trimMonitorAvailable();
  const signature = trimMonitorSignature();
  if (signature !== trimMonitorCutSignature) {
    trimMonitorCutSignature = signature;
    trimMonitorDelta = 0;
    trimMonitorInvalid = false;
  }
  for (const id of ["trimMonitorBack", "trimMonitorForward", "trimMonitorDelta", "trimMonitorCancel"])
    $(id).disabled = !available;
  $("trimMonitorApply").disabled = !available || trimMonitorInvalid || trimMonitorDelta === 0;
  if (!available || !$("trimMonitor").open) {
    trimMonitorDelta = 0;
    trimMonitorInvalid = false;
    trimMonitorGeneration += 1;
    for (const video of [trimOutgoing, trimIncoming]) {
      if (!video.hasAttribute("src")) continue;
      video.pause();
      video.onloadedmetadata = null;
      video.onerror = null;
      video.dataset.trimMonitorToken = "";
      video.dataset.trimMonitorSource = "";
      video.removeAttribute("src");
      video.load();
    }
    $("trimMonitorDelta").value = "0";
    if (available) return;
    $("trimOutgoingLabel").textContent = "Select a scene with a following cut.";
    $("trimIncomingLabel").textContent = "Select a scene with a following cut.";
    $("trimMonitorStatus").textContent = "No following cut to roll.";
    return;
  }
  // Keep the normal timeline redraw path free of hidden-video seeks and
  // previewRollEdit's program traversal. The monitor only resolves frames
  // while deliberately open.
  if (trimMonitorInvalid) return;
  $("trimMonitorDelta").value = String(trimMonitorDelta);
  let preview;
  try {
    preview = previewTrimMonitor(trimMonitorDelta);
  } catch (error) {
    trimMonitorInvalid = true;
    $("trimMonitorApply").disabled = true;
    $("trimMonitorStatus").textContent = error.message;
    return;
  }
  $("trimOutgoingLabel").textContent = trimMonitorLabel("Outgoing last", preview.outgoing);
  $("trimIncomingLabel").textContent = trimMonitorLabel("Incoming first", preview.incoming);
  $("trimMonitorStatus").textContent = trimMonitorDelta === 0
    ? "Showing the current cut."
    : `Previewing a ${trimMonitorDelta > 0 ? "+" : ""}${trimMonitorDelta}-frame roll.`;
  const generation = ++trimMonitorGeneration;
  seekTrimMonitor(trimOutgoing, preview.outgoing, generation);
  seekTrimMonitor(trimIncoming, preview.incoming, generation);
}

function setTrimMonitorDelta(value) {
  if (!Number.isSafeInteger(value)) {
    trimMonitorInvalid = true;
    $("trimMonitorApply").disabled = true;
    $("trimMonitorStatus").textContent = "Choose a whole number of frames.";
    return;
  }
  try {
    previewTrimMonitor(value);
  } catch (error) {
    trimMonitorInvalid = true;
    $("trimMonitorApply").disabled = true;
    $("trimMonitorStatus").textContent = error.message;
    return;
  }
  trimMonitorInvalid = false;
  trimMonitorDelta = value;
  renderTrimMonitor();
}

$("trimMonitor").addEventListener("toggle", () => {
  // Reopening intentionally starts at the saved cut, not an old uncommitted
  // draft that might no longer pass validation after another edit.
  if ($("trimMonitor").open) {
    trimMonitorDelta = 0;
    trimMonitorInvalid = false;
  }
  renderTrimMonitor();
});
$("trimMonitorBack").onclick = event => setTrimMonitorDelta(trimMonitorDelta - (event.shiftKey ? 5 : 1));
$("trimMonitorForward").onclick = event => setTrimMonitorDelta(trimMonitorDelta + (event.shiftKey ? 5 : 1));
$("trimMonitorDelta").oninput = () => setTrimMonitorDelta($("trimMonitorDelta").valueAsNumber);
$("trimMonitorCancel").onclick = () => {
  trimMonitorDelta = 0;
  trimMonitorInvalid = false;
  renderTrimMonitor();
};
$("trimMonitorApply").onclick = () => {
  if (trimMonitorInvalid) return;
  if (trimMonitorDelta === 0) {
    $("trimMonitorStatus").textContent = "No roll adjustment to apply.";
    return;
  }
  let preview;
  try {
    preview = previewTrimMonitor(trimMonitorDelta);
  } catch (error) {
    $("trimMonitorStatus").textContent = error.message;
    return;
  }
  const applied = trimMonitorDelta;
  remember();
  state.scenes = preview.scenes;
  trimMonitorDelta = 0;
  trimMonitorInvalid = false;
  clearSceneRange();
  selectScene(active);
  const source = sources[preview.outgoing.sourceIndex];
  seek(source.offset + preview.outgoing.sourceFrame / state.fps);
  $("trimResult").textContent = `Rolled the cut by ${applied} frame${Math.abs(applied) === 1 ? "" : "s"}.`;
  $("trimMonitorStatus").textContent = "Roll applied. Undo restores the previous cut.";
};
