// The same RGB24 counter used by inspectVideoFrame is inlined by reviewHtml.
const liveScope = $("liveScopeCanvas"), liveScopeStatus = $("liveScopeStatus");
const scopeSample = document.createElement("canvas");
scopeSample.width = 96;
scopeSample.height = 54;
const scopeRGB = new Uint8Array(scopeSample.width * scopeSample.height * 3);
const scopeColors = ["#ff675d", "#65ea98", "#659fff"];
let liveScopeAt = -Infinity, scopeRefresh = 0;

// loadeddata and seeked may fire before Chromium paints a paused video.
// Refresh against the presented frame without a permanent playback loop.
function refreshPausedScope() {
  cancelAnimationFrame(scopeRefresh);
  scopeRefresh = requestAnimationFrame(() => {
    scopeRefresh = requestAnimationFrame(() => updateLiveScope(true));
  });
}

function clearLiveScope(message) {
  liveScope.getContext("2d").clearRect(0, 0, liveScope.width, liveScope.height);
  liveScopeStatus.textContent = message;
}
function drawLiveScope(scopes, kind) {
  const ctx = liveScope.getContext("2d");
  const {width, height} = liveScope;
  const {bins} = scopes;
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  if (kind === "histogram") {
    const channels = [scopes.histogram.red, scopes.histogram.green, scopes.histogram.blue];
    const peak = Math.max(...channels[0], ...channels[1], ...channels[2], 1);
    channels.forEach((counts, channel) => {
      ctx.fillStyle = scopeColors[channel];
      counts.forEach((count, x) => {
        if (count) ctx.fillRect(x * width / 256, height, width / 256, -height * count / peak);
      });
    });
  } else {
    const grid = scopes[kind];
    const peak = Math.log1p(Math.max(...grid, 1));
    const cols = kind === "parade" ? bins * 3 : bins;
    const plotWidth = kind === "vectorscope" ? height : width;
    grid.forEach((count, index) => {
      if (!count) return;
      const col = index % cols, row = Math.floor(index / cols);
      ctx.fillStyle = kind === "parade" ? scopeColors[Math.floor(col / bins)] : "#8be3c2";
      ctx.globalAlpha = Math.log1p(count) / peak;
      ctx.fillRect((width - plotWidth) / 2 + col * plotWidth / cols,
        height - (row + 1) * height / bins, plotWidth / cols, height / bins);
    });
  }
  ctx.restore();
}

function updateLiveScope(force = false) {
  if (!$("liveScopes").open) return;
  if (video.seeking || video.readyState < 2) return clearLiveScope("Waiting for a decoded frame.");
  if (!force && performance.now() - liveScopeAt < 250) return;
  liveScopeAt = performance.now();
  const ctx = scopeSample.getContext("2d", {willReadFrequently:true});
  let data;
  try {
    ctx.clearRect(0, 0, scopeSample.width, scopeSample.height);
    ctx.drawImage(video, 0, 0, scopeSample.width, scopeSample.height);
    data = ctx.getImageData(0, 0, scopeSample.width, scopeSample.height).data;
  } catch (error) {
    // Reset the canvas origin-clean flag for the next local recording.
    scopeSample.width = 96;
    clearLiveScope(error.name === "SecurityError"
      ? "Pixel access blocked. Serve the review and recordings from the same local origin."
      : "Scope unavailable for this frame. Seek to a decoded frame.");
    return;
  }
  for (let i=0, j=0; i<data.length; i+=4) {
    scopeRGB[j++] = data[i];
    scopeRGB[j++] = data[i+1];
    scopeRGB[j++] = data[i+2];
  }
  const scopes = sampleProgramScopes(scopeRGB, scopeSample.width, scopeSample.height);
  drawLiveScope(scopes, $("liveScopeKind").value);
  liveScopeStatus.textContent = `Ungraded source frame ${Math.round(video.currentTime * state.fps)} · 96×54 sample · Mean luma ${scopes.summary.meanLuma.toFixed(1)}`;
}
video.addEventListener("timeupdate", () => updateLiveScope());
video.addEventListener("seeked", () => {
  updateLiveScope(true);
  refreshPausedScope();
});
video.addEventListener("loadeddata", refreshPausedScope);
video.addEventListener("loadedmetadata", () => {
  video.requestVideoFrameCallback?.(() => updateLiveScope(true));
});
video.addEventListener("emptied", () => clearLiveScope("Waiting for a decoded frame."));
$("liveScopes").addEventListener("toggle", refreshPausedScope);
$("liveScopeKind").onchange = () => updateLiveScope(true);
