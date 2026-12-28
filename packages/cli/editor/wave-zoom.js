// Zoom changes the visual source-clock strip only. Existing pointerTime() uses
// wave's rendered box, so seek, trim, marks, and media drops retain exact time.
const waveViewport = $("waveViewport");
const waveZoomSteps = [1, 1.5, 2, 3, 4, 6, 8, 12, 16];
let waveZoom = 1;

function renderWaveZoom() {
  wave.style.width = `${waveZoom * 100}%`;
  audioLanes.style.width = `${waveZoom * 100}%`;
  $("waveZoomLabel").textContent = `${Math.round(waveZoom * 100)}%`;
  $("waveZoomOut").disabled = waveZoom === waveZoomSteps[0];
  $("waveZoomIn").disabled = waveZoom === waveZoomSteps.at(-1);
  requestAnimationFrame(renderPeaks);
  requestAnimationFrame(renderAudioLanes);
}

function setWaveZoom(next, center = true) {
  const clamped = waveZoomSteps.reduce((best, value) => Math.abs(value - next) < Math.abs(best - next) ? value : best, waveZoomSteps[0]);
  if (waveZoom === clamped) return;
  waveZoom = clamped;
  renderWaveZoom();
  if (center) requestAnimationFrame(() => followWavePlayhead(true));
}

function followWavePlayhead(force = false) {
  if (waveZoom === 1 || (!force && video.paused && !playCut)) return;
  const width = wave.clientWidth;
  const position = clamp(now() / Math.max(0.001, state.duration), 0, 1) * width;
  const left = waveViewport.scrollLeft;
  const viewportWidth = waveViewport.clientWidth;
  if (!force && position >= left + viewportWidth * 0.2 && position <= left + viewportWidth * 0.8) return;
  waveViewport.scrollLeft = Math.max(0, position - viewportWidth / 2);
}

$("waveZoomOut").onclick = () => setWaveZoom(waveZoomSteps[Math.max(0, waveZoomSteps.indexOf(waveZoom) - 1)]);
$("waveZoomIn").onclick = () => setWaveZoom(waveZoomSteps[Math.min(waveZoomSteps.length - 1, waveZoomSteps.indexOf(waveZoom) + 1)]);
$("waveZoomReset").onclick = () => setWaveZoom(1, false);
waveViewport.addEventListener("scroll", () => {
  // Keep the source-clock viewport keyboard-accessible without changing trim shortcuts.
  waveViewport.setAttribute("aria-label", `Waveform viewport at ${Math.round(waveViewport.scrollLeft)} pixels`);
});
new ResizeObserver(() => renderPeaks()).observe(waveViewport);
renderWaveZoom();
