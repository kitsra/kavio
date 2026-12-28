// Source-clock J/K/L shuttle. Reverse playback is frame-stepped because media
// elements cannot decode backwards reliably or deterministically.
let shuttleDirection = 0;
let shuttleSpeed = 1;
let reverseRequest = 0;
let reverseLast = 0;
let reverseFrames = 0;
let shuttleGeneration = 0;
const shuttleLadder = [1, 2, 4, 8];

function stopShuttle({ resetRate = true } = {}) {
  shuttleGeneration += 1;
  shuttleDirection = 0;
  reverseFrames = 0;
  if (reverseRequest) cancelAnimationFrame(reverseRequest);
  reverseRequest = 0;
  video.pause();
  if (resetRate) video.playbackRate = 1;
}

function shuttleStatus() {
  if (!shuttleDirection) return "Paused";
  return `${shuttleDirection < 0 ? "Reverse" : "Forward"} ${shuttleSpeed}×`;
}

function nextShuttleSpeed(direction) {
  if (shuttleDirection !== direction) return 1;
  return shuttleLadder[Math.min(shuttleLadder.length - 1, shuttleLadder.indexOf(shuttleSpeed) + 1)];
}

function runReverse(timestamp, generation) {
  if (shuttleDirection !== -1 || generation !== shuttleGeneration) return;
  const source = sources[playingSource];
  if (!source) return stopShuttle();
  if (!reverseLast) reverseLast = timestamp;
  const elapsed = timestamp - reverseLast;
  reverseLast = timestamp;
  // rAF can pause for minutes in a background tab. Resume without converting
  // the paused wall time into a destructive source-clock jump.
  if (elapsed > 250) {
    reverseFrames = 0;
    reverseRequest = requestAnimationFrame(time => runReverse(time, generation));
    return;
  }
  reverseFrames += (Math.max(0, elapsed) * shuttleSpeed * state.fps) / 1000;
  const frames = Math.floor(reverseFrames);
  if (frames > 0) {
    reverseFrames -= frames;
    const local = Math.max(0, Math.round(video.currentTime * state.fps) - frames);
    video.currentTime = local / state.fps;
    if (local === 0) return stopShuttle({ resetRate: false });
  }
  reverseRequest = requestAnimationFrame(time => runReverse(time, generation));
}

function startShuttle(direction) {
  stopSourceAudioSolo();
  playCut = false;
  shuttleSpeed = nextShuttleSpeed(direction);
  stopShuttle({ resetRate: false });
  const generation = ++shuttleGeneration;
  shuttleDirection = direction;
  $("status").textContent = shuttleStatus();
  if (direction > 0) {
    video.playbackRate = shuttleSpeed;
    video.play().catch(() => {
      if (generation === shuttleGeneration && shuttleDirection > 0) stopShuttle();
    });
  } else {
    video.playbackRate = 1;
    reverseLast = 0;
    reverseFrames = 0;
    reverseRequest = requestAnimationFrame(time => runReverse(time, generation));
  }
}

function stepSourceFrame(delta) {
  stopSourceAudioSolo();
  playCut = false;
  stopShuttle();
  const source = sources[playingSource];
  if (!source) return;
  const last = Math.max(0, Math.round(source.duration * state.fps) - 1);
  const frame = clamp(Math.round(video.currentTime * state.fps) + delta, 0, last);
  video.currentTime = frame / state.fps;
  $("status").textContent = `Source frame ${frame}`;
}

// Browser preferences are independent of project, media and undo history.
const transportActions = [
  ["backward", "Reverse", "j", () => startShuttle(-1)],
  ["stop", "Pause", "k", () => { stopShuttle(); $("status").textContent = shuttleStatus(); }],
  ["forward", "Forward", "l", () => startShuttle(1)],
  ["prev", "Previous frame", ",", () => stepSourceFrame(-1)],
  ["next", "Next frame", ".", () => stepSourceFrame(1)],
  ["in", "Mark in", "i", () => $("markIn").click()],
  ["out", "Mark out", "o", () => $("markOut").click()]
];
const transportStorage = "kavio.transport.v1";
const transportDefaults = Object.fromEntries(transportActions.map(([id,, key]) => [id, key]));
const transportInputs = new Map();
let transportBindings = new Map();
for (const [id, name] of transportActions) {
  const label = document.createElement("label");
  const input = document.createElement("input");
  input.id = "shortcut-" + id;
  input.type = "text";
  input.autocomplete = "off";
  input.spellcheck = false;
  label.append(name + " ", input);
  $("shortcutFields").append(label);
  transportInputs.set(id, input);
}

function bindTransport(values) {
  const keys = new Map();
  for (const [id, name, , run] of transportActions) {
    const value = values?.[id];
    const key = typeof value === "string" ? value.toLowerCase() : "";
    if (!/^[a-z,.]$/.test(key)) return { id, error: name + " needs one letter, comma or period." };
    if (keys.has(key)) return { id, error: "Shortcut conflict between " + keys.get(key).name + " and " + name + "." };
    keys.set(key, { id, name, run });
  }
  transportBindings = keys;
  for (const [key, { id }] of keys) {
    const input = transportInputs.get(id);
    input.value = key;
    input.removeAttribute("aria-invalid");
    if (id === "in" || id === "out")
      $(id === "in" ? "markIn" : "markOut").setAttribute("aria-keyshortcuts", key.toUpperCase());
  }
}
function saveTransport(reset) {
  const values = reset ? transportDefaults : Object.fromEntries(
    Array.from(transportInputs, ([id, field]) => [id, field.value.toLowerCase()]));
  for (const field of transportInputs.values()) field.removeAttribute("aria-invalid");
  const issue = bindTransport(values);
  if (issue) {
    const field = transportInputs.get(issue.id);
    field.setAttribute("aria-invalid", "true");
    field.focus();
    $("shortcutStatus").textContent = issue.error + " Previous shortcuts still apply.";
    return;
  }
  try {
    if (reset) localStorage.removeItem(transportStorage);
    else localStorage.setItem(transportStorage, JSON.stringify(values));
    $("shortcutStatus").textContent = reset ? "Default shortcuts restored." : "Shortcuts saved.";
  } catch {
    $("shortcutStatus").textContent = "Shortcuts applied to this page only. Browser storage is unavailable.";
  }
}
bindTransport(transportDefaults);
try {
  const saved = localStorage.getItem(transportStorage);
  if (saved !== null && bindTransport(JSON.parse(saved))) $("shortcutStatus").textContent = "Invalid saved shortcuts. Using defaults.";
} catch {
  $("shortcutStatus").textContent = "Saved shortcuts unavailable. Using defaults.";
}
$("shortcutApply").onclick = () => saveTransport(false);
$("shortcutReset").onclick = () => saveTransport(true);
document.addEventListener("keydown", event => {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || editableTarget(event.target) || event.target === $("sourceMonitor")) return;
  const action = transportBindings.get(event.key.toLowerCase());
  if (!action) return;
  event.preventDefault();
  action.run();
});
window.addEventListener("kavio-source-change", () => stopShuttle());
video.addEventListener("pause", () => {
  if (shuttleDirection) stopShuttle();
});
video.addEventListener("play", () => {
  if (shuttleDirection === -1) stopShuttle();
  else if (!shuttleDirection && video.playbackRate !== 1) video.playbackRate = 1;
});
video.addEventListener("ended", () => {
  if (shuttleDirection > 0) stopShuttle({ resetRate: false });
});
