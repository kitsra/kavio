// Embedded in the offline editor. The bin intentionally exposes only project
// sources: browser file drops cannot safely persist a local path in revision JSON.
let mediaSourceIndex = Math.max(0, playingSource);
let sourceRangeClipboard = null;
const sourceMonitor = $("sourceMonitor");
let monitoredSourceIndex = -1;
let sourceAudioSolo = false;
let programAudioBeforeSolo = null;

// The source monitor is intentionally muted even for recordings with audio.
// Program playback remains the only audible preview, so selecting/browsing a
// source cannot create doubled audio.
sourceMonitor.muted = true;
sourceMonitor.defaultMuted = true;
sourceMonitor.volume = 0;

function renderSourceMonitorAudio() {
  const source = sources[monitoredSourceIndex];
  const control = $("sourceMonitorAudio");
  const available = Boolean(source?.audio);
  control.disabled = !available;
  control.setAttribute("aria-pressed", String(sourceAudioSolo));
  control.textContent = sourceAudioSolo ? "Stop source audio solo" : "Solo source audio";
  control.title = available
    ? sourceAudioSolo ? "Restore program audio and mute the source monitor." : "Mute program preview and monitor this source audio."
    : "This selected source has no audio stream.";
}

function stopSourceAudioSolo() {
  if (!sourceAudioSolo) return;
  sourceAudioSolo = false;
  sourceMonitor.muted = true;
  sourceMonitor.volume = 0;
  if (programAudioBeforeSolo) {
    video.muted = programAudioBeforeSolo.muted;
    video.volume = programAudioBeforeSolo.volume;
  }
  programAudioBeforeSolo = null;
  renderSourceMonitorAudio();
}

function setSourceAudioSolo(next) {
  const source = sources[monitoredSourceIndex];
  if (!next) return stopSourceAudioSolo();
  if (!source?.audio) {
    stopSourceAudioSolo();
    $("sourceMonitorTime").textContent = "This source has no audio stream to solo.";
    return;
  }
  if (sourceAudioSolo) return;
  programAudioBeforeSolo = { muted: video.muted, volume: video.volume };
  sourceAudioSolo = true;
  video.muted = true;
  video.volume = 0;
  sourceMonitor.muted = false;
  if (sourceMonitor.volume === 0) sourceMonitor.volume = 1;
  renderSourceMonitorAudio();
}

function sourceUrl(source) {
  return reviewMedia[sources.indexOf(source)] ?? source.source.split("/").map(encodeURIComponent).join("/");
}

function monitorFrame() {
  return Math.round(sourceMonitor.currentTime * state.fps);
}

function renderSourceMonitor() {
  const source = sources[monitoredSourceIndex];
  $("sourceMonitorName").textContent = source ? `· ${source.source.split("/").at(-1)}` : "";
  $("sourceMonitorTime").textContent = source
    ? `Source frame ${monitorFrame()} / ${Math.max(0, Math.round(source.duration * state.fps) - 1)}`
    : "No recording selected.";
  const disabled = !source;
  $("sourceMonitorBack").disabled = disabled;
  $("sourceMonitorForward").disabled = disabled;
  $("sourceMonitorMarkIn").disabled = disabled;
  $("sourceMonitorMarkOut").disabled = disabled;
  renderSourceMonitorAudio();
}

function selectSourceMonitor(index, frame = 0) {
  const source = sources[index];
  if (!Number.isSafeInteger(index) || !source) return;
  const localFrame = clamp(Math.round(frame), 0, Math.max(0, Math.round(source.duration * state.fps) - 1));
  if (monitoredSourceIndex !== index) {
    if (sourceAudioSolo && !source.audio) stopSourceAudioSolo();
    sourceMonitor.pause();
    monitoredSourceIndex = index;
    sourceMonitor.src = sourceUrl(source);
  }
  sourceMonitor.currentTime = localFrame / state.fps;
  renderSourceMonitor();
}

function stepSourceMonitor(delta) {
  const source = sources[monitoredSourceIndex];
  if (!source || !Number.isSafeInteger(delta)) return;
  sourceMonitor.pause();
  selectSourceMonitor(monitoredSourceIndex, monitorFrame() + delta);
}

function markSourceMonitor(boundary) {
  const source = sources[monitoredSourceIndex];
  if (!source) return;
  const frame = monitorFrame();
  if (boundary === "in") {
    selectMediaSource(monitoredSourceIndex, frame);
    $("rangeIn").value = String(frame);
    $("rangeResult").textContent = "Source monitor in point set.";
  } else {
    if (Number($("rangeSource").value) !== monitoredSourceIndex) {
      $("rangeResult").textContent = "Set an in point from this source monitor before setting its out point.";
      return;
    }
    const length = frame - $("rangeIn").valueAsNumber;
    if (!(length > 0)) {
      $("rangeResult").textContent = "Choose a source-monitor frame after the in point.";
      return;
    }
    $("rangeLength").value = String(length);
    $("rangeResult").textContent = "Source monitor out point set.";
  }
  renderMediaBin();
}

function outputFrames() {
  return state.scenes.reduce((total, item) => total + Math.round((item.end - item.start) * state.fps), 0);
}

function selectedMediaRange() {
  const source = sources[mediaSourceIndex];
  const inFrame = $("rangeIn").valueAsNumber;
  const durationFrames = $("rangeLength").valueAsNumber;
  if (!source || !Number.isSafeInteger(inFrame) || !Number.isSafeInteger(durationFrames) || durationFrames < 1)
    throw new Error("Choose a whole-frame in point and positive length before inserting media.");
  if (inFrame < 0 || inFrame + durationFrames > Math.round(source.duration * state.fps))
    throw new Error("Selected media range must fit the chosen local recording.");
  return { source, inFrame, durationFrames };
}

function renderSourceRangeClipboard() {
  const paste = $("pasteSourceRange");
  const status = $("sourceClipboardStatus");
  if (!sourceRangeClipboard) {
    paste.disabled = true;
    paste.title = "Copy a source range before pasting it as an insert.";
    status.textContent = "";
    return;
  }
  const source = sources[sourceRangeClipboard.sourceIndex];
  const name = source?.source.split("/").at(-1) ?? "missing recording";
  paste.disabled = !source;
  paste.title = source
    ? "Insert the copied range at Sequence start."
    : "The copied recording is not available in this project.";
  status.textContent = source
    ? `Copied source ${name}: ${sourceRangeClipboard.inFrame} + ${sourceRangeClipboard.durationFrames} frames. Layer clipboard is separate.`
    : "Copied source range is unavailable in this project.";
}

function copySourceRange() {
  try {
    const { inFrame, durationFrames } = selectedMediaRange();
    sourceRangeClipboard = Object.freeze({ sourceIndex: mediaSourceIndex, inFrame, durationFrames });
    renderSourceRangeClipboard();
  } catch (error) {
    $("sourceClipboardStatus").textContent = error instanceof Error ? error.message : String(error);
  }
}

function pasteSourceRange() {
  if (!sourceRangeClipboard || !sources[sourceRangeClipboard.sourceIndex]) {
    $("sourceClipboardStatus").textContent = "Copy a range from an available project recording before pasting.";
    renderSourceRangeClipboard();
    return;
  }
  const atFrame = $("rangeAt").valueAsNumber;
  if (!Number.isSafeInteger(atFrame) || atFrame < 0 || atFrame > outputFrames()) {
    $("sourceClipboardStatus").textContent = "Choose a valid Sequence start frame before pasting.";
    return;
  }
  $("rangeIn").value = String(sourceRangeClipboard.inFrame);
  $("rangeLength").value = String(sourceRangeClipboard.durationFrames);
  selectMediaSource(sourceRangeClipboard.sourceIndex, sourceRangeClipboard.inFrame);
  if (applyRange("insert_source")) {
    $("sourceClipboardStatus").textContent = "Pasted source range as an insert. Undo restores the previous cut.";
  } else {
    $("sourceClipboardStatus").textContent = $("rangeResult").textContent || "Source range paste was refused.";
  }
}

function selectMediaSource(index, frame = 0) {
  if (!Number.isSafeInteger(index) || !sources[index]) return;
  mediaSourceIndex = index;
  $("rangeSource").value = String(index);
  selectSourceMonitor(index, frame);
  renderMediaBin();
}

function insertMediaRange(atFrame) {
  try {
    const { inFrame, durationFrames } = selectedMediaRange();
    if (!Number.isSafeInteger(atFrame) || atFrame < 0 || atFrame > outputFrames())
      throw new Error("Choose a valid timeline insertion frame.");
    $("rangeSource").value = String(mediaSourceIndex);
    $("rangeAt").value = String(atFrame);
    $("rangeIn").value = String(inFrame);
    $("rangeLength").value = String(durationFrames);
    if (applyRange("insert_source"))
      $("mediaResult").textContent = "Inserted selected source range. Undo restores the previous cut.";
    else $("mediaResult").textContent = $("rangeResult").textContent || "Source range insert was refused.";
  } catch (error) {
    $("mediaResult").textContent = error instanceof Error ? error.message : String(error);
  }
}

function outputFrameAtSourceTime(sourceTime) {
  const matches = [];
  let outputFrame = 0;
  for (const item of state.scenes) {
    const length = Math.round((item.end - item.start) * state.fps);
    if (sourceTime >= item.start && sourceTime < item.end) matches.push(outputFrame + Math.round((sourceTime - item.start) * state.fps));
    outputFrame += length;
  }
  if (matches.length !== 1)
    throw new Error(matches.length ? "Drop is ambiguous because this source time occurs in multiple output scenes." : "Drop falls in a source-clock gap; choose an existing output scene or use Insert selected range.");
  return matches[0];
}

const thumbnailCache = new Map(), thumbnailQueue = [];
let thumbnailBusy = false, thumbnailActive = -1;
const thumbnailVideo = document.createElement("video");
thumbnailVideo.muted = true;
thumbnailVideo.playsInline = true;
thumbnailVideo.preload = "metadata";
function requestThumbnail(index) {
  if (!Number.isSafeInteger(index) || thumbnailCache.has(index) || thumbnailActive === index || thumbnailQueue.includes(index)) return;
  thumbnailQueue.push(index);
  if (thumbnailBusy) return;
  const next = () => {
    const queued = thumbnailQueue.shift();
    if (queued === undefined) { thumbnailBusy = false; thumbnailActive = -1; return; }
    const source = sources[queued];
    if (!source || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(source.source)) return next();
    thumbnailActive = queued;
    let settled = false, timer = setTimeout(finish, 5000);
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer); timer = 0;
      thumbnailVideo.onloadedmetadata = null;
      thumbnailVideo.onloadeddata = null;
      thumbnailVideo.onseeked = null;
      thumbnailVideo.onerror = null;
      thumbnailVideo.removeAttribute("src"); thumbnailVideo.load();
      requestAnimationFrame(next);
    }
    thumbnailVideo.onloadedmetadata = () => {
      thumbnailVideo.currentTime = Math.min(Math.max(0, thumbnailVideo.duration * 0.15), Math.max(0, thumbnailVideo.duration - 1 / state.fps));
    };
    const capture = () => {
      if (settled || thumbnailVideo.seeking || thumbnailVideo.readyState < 2) return;
      const canvas = document.createElement("canvas");
      const sourceWidth = thumbnailVideo.videoWidth || 160;
      const sourceHeight = thumbnailVideo.videoHeight || 90;
      const scale = Math.min(1, 160 / sourceWidth, 90 / sourceHeight);
      const width = Math.max(1, Math.round(sourceWidth * scale));
      const height = Math.max(1, Math.round(sourceHeight * scale));
      canvas.width = width; canvas.height = height;
      try {
        canvas.getContext("2d").drawImage(thumbnailVideo, 0, 0, width, height);
        canvas.setAttribute("aria-hidden", "true");
        thumbnailCache.set(queued, canvas);
      } catch {
        finish();
        return;
      }
      while (thumbnailCache.size > 24) {
        const oldest = thumbnailCache.keys().next().value;
        thumbnailCache.get(oldest).remove();
        thumbnailCache.delete(oldest);
      }
      $("mediaBin").querySelector(`[data-source-index="${queued}"] .media-thumbnail`)?.replaceChildren(canvas);
      finish();
    };
    thumbnailVideo.onloadeddata = capture;
    thumbnailVideo.onseeked = capture;
    thumbnailVideo.onerror = finish;
    thumbnailVideo.src = sourceUrl(source);
  };
  thumbnailBusy = true;
  requestAnimationFrame(next);
}
const thumbnailObserver = new IntersectionObserver((entries) => {
  for (const entry of entries) {
    if (!entry.target.isConnected) continue;
    const index = Number(entry.target.dataset.sourceIndex);
    if (entry.isIntersecting) requestThumbnail(index);
    else {
      const queued = thumbnailQueue.indexOf(index);
      if (queued >= 0) thumbnailQueue.splice(queued, 1);
    }
  }
}, { rootMargin: "160px" });

function renderMediaBin() {
  const bin = $("mediaBin");
  thumbnailObserver.disconnect();
  thumbnailQueue.length = 0;
  bin.replaceChildren();
  sources.forEach((source, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.draggable = true;
    button.dataset.sourceIndex = String(index);
    button.setAttribute("aria-pressed", String(index === mediaSourceIndex));
    const image = document.createElement("span");
    image.className = "media-thumbnail";
    if (thumbnailCache.has(index)) image.append(thumbnailCache.get(index));
    const label = document.createElement("span");
    label.textContent = `${index + 1} · ${source.source.split("/").at(-1)}`;
    button.append(image, label);
    button.title = `${source.source} — ${fmt(source.duration)}`;
    button.onclick = () => selectMediaSource(index);
    button.ondragstart = event => {
      event.dataTransfer?.setData("application/x-kavio-source-index", String(index));
      if (event.dataTransfer) event.dataTransfer.effectAllowed = "copy";
    };
    button.onpointerenter = () => requestThumbnail(index);
    button.onfocus = () => requestThumbnail(index);
    bin.append(button);
    thumbnailObserver.observe(button);
  });
}

$("rangeSource").addEventListener("change", () => {
  const index = Number($("rangeSource").value);
  if (Number.isSafeInteger(index) && sources[index]) {
    mediaSourceIndex = index;
    selectSourceMonitor(index);
    renderMediaBin();
  }
});
$("mediaInsert").onclick = () => insertMediaRange($("rangeAt").valueAsNumber);
$("mediaAppend").onclick = () => insertMediaRange(outputFrames());
$("copySourceRange").onclick = copySourceRange;
$("pasteSourceRange").onclick = pasteSourceRange;
wave.ondragover = event => {
  if (!event.dataTransfer?.types.includes("application/x-kavio-source-index")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  wave.classList.add("media-drop-target");
};
wave.ondragleave = () => wave.classList.remove("media-drop-target");
wave.ondrop = event => {
  wave.classList.remove("media-drop-target");
  if (!event.dataTransfer?.types.includes("application/x-kavio-source-index")) return;
  const sourceValue = event.dataTransfer.getData("application/x-kavio-source-index");
  if (!/^(0|[1-9]\d*)$/.test(sourceValue)) return;
  const index = Number(sourceValue);
  if (!Number.isSafeInteger(index) || !sources[index]) return;
  event.preventDefault();
  selectMediaSource(index);
  try {
    insertMediaRange(outputFrameAtSourceTime(pointerTime(event)));
  } catch (error) {
    $("mediaResult").textContent = error instanceof Error ? error.message : String(error);
  }
};
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.altKey !== true || event.ctrlKey || event.metaKey || editableTarget(event.target)) return;
  const key = event.key.toLowerCase();
  if (key !== "i" && key !== "a" && key !== "c" && key !== "v") return;
  event.preventDefault();
  if (key === "c") copySourceRange();
  else if (key === "v") pasteSourceRange();
  else insertMediaRange(key === "a" ? outputFrames() : $("rangeAt").valueAsNumber);
});
renderMediaBin();
renderSourceRangeClipboard();
selectSourceMonitor(mediaSourceIndex);
sourceMonitor.addEventListener("timeupdate", renderSourceMonitor);
sourceMonitor.addEventListener("loadedmetadata", renderSourceMonitor);
sourceMonitor.addEventListener("volumechange", () => {
  if (!sourceAudioSolo && (!sourceMonitor.muted || sourceMonitor.volume !== 0)) {
    sourceMonitor.muted = true;
    sourceMonitor.volume = 0;
  }
});
sourceMonitor.addEventListener("error", () => {
  $("sourceMonitorTime").textContent = "Cannot play this recording in the source monitor.";
});
$("sourceMonitorBack").onclick = () => stepSourceMonitor(-1);
$("sourceMonitorForward").onclick = () => stepSourceMonitor(1);
$("sourceMonitorMarkIn").onclick = () => markSourceMonitor("in");
$("sourceMonitorMarkOut").onclick = () => markSourceMonitor("out");
$("sourceMonitorAudio").onclick = () => setSourceAudioSolo(!sourceAudioSolo);
window.addEventListener("kavio-source-change", stopSourceAudioSolo);
video.addEventListener("play", stopSourceAudioSolo);
