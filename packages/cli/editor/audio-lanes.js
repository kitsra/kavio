// Source lanes are read-only views over the canonical, concatenated waveform.
// Every lane uses the same source-clock x axis as the program waveform, so
// zoom and horizontal scrolling stay aligned without duplicating media data.
const audioLanes = $("audioLanes");

function audioLaneSourceName(source, index) {
  return `${index + 1} · ${source.source.split("/").at(-1)}${source.audio ? "" : " · no audio"}`;
}

function drawAudioLane(canvas, source) {
  // Rendering is deferred for layout. A source change may have replaced this
  // lane before its animation frame runs.
  if (!canvas.isConnected || !audioLanes.isConnected) return;
  const box = canvas.getBoundingClientRect();
  const ratio = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(box.width * ratio));
  const height = Math.max(1, Math.round(box.height * ratio));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext("2d");
  context.clearRect(0, 0, width, height);
  if (!source.audio) return;
  const waveform = state.waveform || [];
  const start = source.offset;
  const end = source.offset + source.duration;
  context.fillStyle = "#3a7770";
  for (let x = 0; x < width; x += 1) {
    const time = (x / Math.max(1, width - 1)) * state.duration;
    if (time < start || time >= end || waveform.length === 0) continue;
    const sampleIndex = Math.min(waveform.length - 1, Math.floor(time / state.duration * waveform.length));
    const sample = Math.max(0, Math.min(1, Number(waveform[sampleIndex]) || 0));
    const bar = Math.max(1 * ratio, Math.min(height, sample * height));
    context.fillRect(x, (height - bar) / 2, 1, bar);
  }
}

function selectAudioLane(index, event) {
  const source = sources[index];
  const lane = event.currentTarget;
  if (!source || !(lane instanceof HTMLElement) || !lane.isConnected) return;
  const box = lane.getBoundingClientRect();
  const projectTime = clamp(((event.clientX - box.left) / Math.max(1, box.width)) * state.duration, source.offset, source.offset + source.duration);
  // Source ranges are half-open. Seeking the visual far edge must select the
  // final frame of this lane, never the first frame of the following source.
  const finalFrame = Math.max(0, Math.round(source.duration * state.fps) - 1);
  const localFrame = clamp(Math.round((projectTime - source.offset) * state.fps), 0, finalFrame);
  selectMediaSource(index, localFrame);
  playCut = false;
  video.pause();
  seek(source.offset + localFrame / state.fps, true);
  renderAudioLanes();
}

// Keep controls mounted during resize, zoom and seeks. Replacing buttons
// between pointerdown and click drops the seek and also loses keyboard focus.
let audioLanePaint = 0;
function renderAudioLanes() {
  audioLanes.style.width = wave.style.width || "100%";
  sources.forEach((source, index) => {
    let lane = audioLanes.children[index];
    if (!lane) {
      lane = document.createElement("button");
      lane.type = "button";
      lane.className = "audio-lane";
      lane.dataset.sourceIndex = String(index);
      const label = document.createElement("span");
      label.className = "audio-lane-label";
      lane.append(document.createElement("canvas"), label);
      lane.onclick = (event) => selectAudioLane(index, event);
      audioLanes.append(lane);
    }
    const name = audioLaneSourceName(source, index);
    lane.setAttribute("aria-label", `Source audio lane: ${name}. Click to seek this source.`);
    lane.setAttribute("aria-pressed", String(index === playingSource));
    lane.title = source.audio ? "Click to seek this source on the program timeline." : "This source has no audio; click to select and seek it.";
    lane.lastElementChild.textContent = name;
  });
  while (audioLanes.children.length > sources.length) audioLanes.lastElementChild.remove();
  if (audioLanePaint) return;
  audioLanePaint = requestAnimationFrame(() => {
    audioLanePaint = 0;
    sources.forEach((source, index) => drawAudioLane(audioLanes.children[index].firstElementChild, source));
  });
}

window.addEventListener("kavio-source-change", renderAudioLanes);
new ResizeObserver(() => renderAudioLanes()).observe(audioLanes.parentElement);
renderAudioLanes();
