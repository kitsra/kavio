import { withVerifiedMedia } from "./verified-media.mjs";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { applyExportPreset } from "@kitsra/kavio-core";
import { validateComposition } from "@kitsra/kavio-schema";
import { DEFAULT_CHROMIUM_LAUNCH_OPTIONS } from "@kitsra/kavio-render-worker";
import { createRenderHarnessServer } from "@kitsra/kavio-render";
import { execute } from "./project.mjs";

const hints = {
  TEXT_OVERFLOW: "Increase the text box, allow wrapping, or reduce the font size.",
  COLLISION_LIMIT: "Only part of this frame was checked for text collisions. Inspect the rendered frame.",
  TEXT_COLLISION: "Separate the overlapping text layers or confirm the intended stacking.",
  OUTSIDE_CANVAS: "Move visible text into the output frame or confirm an intentional entrance.",
  SAFE_ZONE: "Move text inside the requested inset or review the framing.",
  FONT_MISSING: "Supply a local font asset or choose an installed font family.",
  MEDIA_MISSING: "Relink the asset to a readable local file.",
  REMOTE_ASSET: "Provide a local copy for an offline audit.",
  VIDEO_GAP: "Review this range for an unintended gap between video layers.",
  AV_DRIFT: "Align the start and end of both streams, then check sync markers.",
  AUDIO_GAP: "Restore missing audio or insert timed silence, then render again.",
  AUDIO_OVERLAP: "Check overlapping audio timestamps and render a continuous soundtrack.",
  AUDIO_CLIPPING: "Reduce the mix gain and listen to the indicated samples.",
};
function issue(code, severity, element, startFrame, endFrame, details = {}) {
  return { code, severity, element, startFrame, endFrame, hint: hints[code], ...details };
}

function sampleFrames(doc, frames) {
  const count = doc.composition.durationFrames;
  if (frames !== undefined) {
    if (!Array.isArray(frames) || !frames.length || frames.length > 120 ||
        frames.some(f => !Number.isSafeInteger(f) || f < 0 || f >= count))
      throw new RangeError("Choose 1 to 120 in-range integer frame numbers.");
    return [...new Set(frames)].sort((a, b) => a - b);
  }
  const points = new Set([0, count - 1]);
  function span(start, duration) {
    for (const f of [start, start + Math.floor(duration / 2), start + duration - 1])
      if (f >= 0 && f < count) points.add(f);
  }
  for (const layer of doc.layers) {
    if (!["text", "caption"].includes(layer.type)) continue;
    span(layer.startFrame, layer.durationFrames);
    if (layer.source?.kind === "inline")
      for (const cue of layer.source.cues) span(layer.startFrame + cue.startFrame, cue.endFrame - cue.startFrame);
  }
  const sorted = [...points].sort((a, b) => a - b);
  if (sorted.length <= 120) return sorted;
  return Array.from({ length: 120 }, (_, i) => sorted[Math.round(i * (sorted.length - 1) / 119)]);
}

// Executed inside the same Chromium harness as overlay export. No project code is evaluated.
async function measure({ frame, inset }) {
  await window.__kavio.renderFrame(frame);
  await document.fonts.ready;
  const stage = document.querySelector("#stage").getBoundingClientRect();
  const results = [];
  const fonts = new Map();
  // Keep sampled visual QA bounded even for adversarial rich-text documents.
  const textLayers = [];
  let incomplete = false;
  for (const node of document.querySelectorAll('[data-kavio-layer-type="text"],[data-kavio-layer-type="caption"]')) {
    const style = getComputedStyle(node);
    if (!node.textContent.trim() || Number(style.opacity) === 0 || style.display === "none" ||
        style.visibility === "hidden" || !node.getClientRects().length) continue;
    const element = node.dataset.kavioLayerId;
    const overflowX = node.scrollWidth - node.clientWidth;
    const overflowY = node.scrollHeight - node.clientHeight;
    if (overflowX > 1 || overflowY > 1)
      results.push({ code: "TEXT_OVERFLOW", element, overflowX, overflowY });
    const range = document.createRange();
    range.selectNodeContents(node);
    const rect = range.getBoundingClientRect();
    if (element && Number(style.opacity) > 0.01) {
      if (textLayers.length >= 32) incomplete = true;
      else {
        const clip = node.getBoundingClientRect();
        const rects = range.getClientRects();
        if (rects.length > 16) incomplete = true;
        const fragments = [];
        for (let i = 0; i < Math.min(rects.length, 16); i++) {
          const fragment = rects[i];
          const left = Math.max(fragment.left, clip.left, stage.left);
          const top = Math.max(fragment.top, clip.top, stage.top);
          const right = Math.min(fragment.right, clip.right, stage.right);
          const bottom = Math.min(fragment.bottom, clip.bottom, stage.bottom);
          if (right - left > 0.5 && bottom - top > 0.5) fragments.push({ left, top, right, bottom });
        }
        if (fragments.length) textLayers.push({ element, fragments });
      }
    }
    const outside = margin => rect.left < stage.left + margin - 1 || rect.top < stage.top + margin - 1 ||
      rect.right > stage.right - margin + 1 || rect.bottom > stage.bottom - margin + 1;
    if (outside(0)) results.push({ code: "OUTSIDE_CANVAS", element });
    else if (inset && outside(inset)) results.push({ code: "SAFE_ZONE", element });
    // Computed CSS quotes a literal family that contains a comma.
    const primary = /^(?:"([^"]+)"|'([^']+)'|([^,]+))/.exec(style.fontFamily);
    const family = (primary?.[1] ?? primary?.[2] ?? primary?.[3] ?? "").trim();
    if (/^(serif|sans-serif|monospace|system-ui|cursive|fantasy|ui-.+|emoji|math|fangsong)$/i.test(family)) continue;
    if (!fonts.has(family)) {
      const loaded = [...document.fonts].some(face => face.family.replace(/^["']|["']$/g, "") === family && face.status === "loaded");
      let available = loaded;
      if (!loaded) {
        try {
          await new FontFace("KavioAuditProbe", "local(" + JSON.stringify(family) + ")").load();
          available = true;
        } catch { available = false; }
      }
      fonts.set(family, available);
    }
    if (!fonts.get(family)) results.push({ code: "FONT_MISSING", element, family });
  }
  let pairs = 0;
  layers: for (let first = 0; first < textLayers.length; first++) {
    const current = textLayers[first];
    for (let second = first + 1; second < textLayers.length; second++) {
      const other = textLayers[second];
      if (current.element === other.element) continue;
      let collision = false;
      for (const left of current.fragments) {
        for (const right of other.fragments) {
          if (Math.min(left.right, right.right) - Math.max(left.left, right.left) > 0.5 &&
              Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 0.5) {
            collision = true;
            break;
          }
        }
        if (collision) break;
      }
      if (collision && ++pairs > 16) {
        incomplete = true;
        break layers;
      }
      if (collision) results.push({ code: "TEXT_COLLISION", element: current.element, otherElement: other.element });
    }
  }
  if (incomplete) results.push({ code: "COLLISION_LIMIT", element: "stage" });
  return results;
}

export async function auditComposition(input, { frames, inset = 0, assetRoot = ".", preset } = {}) {
  if (preset !== undefined && (typeof preset !== "string" || !preset.trim()))
    throw new TypeError("Choose a named export preset.");
  const valid = validateComposition(input);
  if (!valid.ok) {
    if (valid.errors.some(e => e.code !== "SCHEMA_FONT_NOT_REGISTERED"))
      throw new Error(JSON.stringify(valid.errors.slice(0, 3)));
    const issues = valid.errors.map(error => {
      const match = /^layers\[(\d+)\]/.exec(error.path);
      const layer = match && input.layers[Number(match[1])];
      return issue("FONT_MISSING", "error", layer?.id ?? error.path, layer?.startFrame ?? 0,
        layer ? layer.startFrame + layer.durationFrames : input.composition.durationFrames);
    });
    return { backend: "browser-overlay", sampledFrames: [], issues, passed: false };
  }
  const doc = preset === undefined ? structuredClone(input) : applyExportPreset(input, preset);
  const target = {};
  let poster;
  if (preset !== undefined) {
    const applied = validateComposition(doc);
    if (!applied.ok) throw new Error(JSON.stringify(applied.errors.slice(0, 3)));
    const output = doc.exports[0];
    target.preset = preset;
    target.width = doc.composition.width;
    target.height = doc.composition.height;
    if (output.format === "png") {
      poster = output.frame ?? 0;
      if (frames !== undefined && (!Array.isArray(frames) || frames.length !== 1 || frames[0] !== poster))
        throw new RangeError("A PNG preset can only audit its selected frame.");
      frames = [poster];
    }
  }
  const { width, height, durationFrames } = doc.composition;
  if (!Number.isFinite(inset) || inset < 0 || inset * 2 >= Math.min(width, height))
    throw new RangeError("Inset must be nonnegative and leave room for content.");
  const samples = sampleFrames(doc, frames);
  const issues = [], sampledFrames = [];
  const report = () => ({
    backend: "browser-overlay", ...target, sampledFrames, issues,
    passed: !issues.some(item => item.severity === "error"),
  });
  for (const [id, asset] of Object.entries(doc.assets)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(asset.src) && !asset.src.startsWith("file:") && !/^[a-z]:[\\/]/i.test(asset.src)) {
      issues.push(issue("REMOTE_ASSET", "error", id, 0, durationFrames));
      continue;
    }
    try {
      asset.src = asset.src.startsWith("file:") ? fileURLToPath(asset.src) : resolve(assetRoot, asset.src);
      const info = await stat(asset.src);
      if (!info.isFile() || !info.size) throw new Error("Missing file.");
    } catch {
      issues.push(issue(asset.type === "font" ? "FONT_MISSING" : "MEDIA_MISSING", "error", id, 0, durationFrames));
    }
  }
  const videos = doc.layers.filter(l => l.type === "video").sort((a, b) => a.startFrame - b.startFrame);
  let end = 0;
  for (const layer of videos) {
    if (end > 0 && end < layer.startFrame) {
      if (poster === undefined) issues.push(issue("VIDEO_GAP", "review", layer.id, end, layer.startFrame));
      else if (poster >= end && poster < layer.startFrame)
        issues.push(issue("VIDEO_GAP", "review", layer.id, poster, poster + 1));
    }
    end = Math.max(end, layer.startFrame + layer.durationFrames);
  }
  if (issues.some(item => item.severity === "error") || !doc.layers.some(l => ["text", "caption"].includes(l.type)))
    return report();
  const { chromium } = await import("playwright");
  const server = await createRenderHarnessServer({ composition: doc });
  let browser;
  try {
    browser = await chromium.launch({
      ...DEFAULT_CHROMIUM_LAUNCH_OPTIONS,
      ...(process.env.KAVIO_CHROMIUM_PATH && { executablePath: process.env.KAVIO_CHROMIUM_PATH }),
    });
    const page = await browser.newPage({ viewport: { width, height }, serviceWorkers: "block" });
    await page.route("**/*", route => route.request().url().startsWith(server.url) ? route.continue() : route.abort());
    await page.goto(server.url);
    await page.waitForFunction(() => window.__kavioReady === true, undefined, { timeout: 10000 });
    for (const frame of samples) {
      const rows = await page.evaluate(measure, { frame, inset });
      sampledFrames.push(frame);
      for (const { code, element, ...details } of rows) {
        const severity = ["SAFE_ZONE", "OUTSIDE_CANVAS", "TEXT_COLLISION", "COLLISION_LIMIT"].includes(code) ? "review" : "error";
        issues.push(issue(code, severity, element, frame, frame + 1, details));
      }
    }
    return report();
  } finally {
    try { await browser?.close(); } finally { await server.close(); }
  }
}

// A container can report matching stream boundaries despite missing audio
// packets. Inspect decoded sample counts because muxers may stretch a packet's
// declared duration across the hole. Keep only the largest finding per sign.
async function auditAudioClock(path, inputOptions, audio, video, fps, first, last) {
  const [num,den] = (audio.time_base ?? "").split("/").map(Number);
  const tick = num / den, rate = Number(audio.sample_rate);
  if (!Number.isFinite(tick) || tick <= 0) throw new Error("Missing audio time base.");
  const largest = new Map();
  let decoded = 0, expected, firstFrame, lastFrame, invalid = false;
  const frame = seconds => Math.max(0, Math.floor(seconds * fps + 1e-8));
  function block(line) {
    if (!line.trim()) return;
    const timestamp = Number(/(?:^|\|)best_effort_timestamp=(-?\d+)(?:\||$)/.exec(line)?.[1]);
    const count = Number(/(?:^|\|)nb_samples=(\d+)(?:\||$)/.exec(line)?.[1]);
    if (!Number.isSafeInteger(timestamp) || !Number.isSafeInteger(count) || count <= 0) {
      invalid = true;
      return;
    }
    const start = timestamp * tick - Number(video.start_time ?? 0);
    expected ??= start;
    const delta = start - expected;
    // Keep sub-frame offsets in the running clock so consecutive small
    // timestamp slips cannot hide a larger displacement.
    if (Math.abs(delta) > 1 / fps + 1e-6) {
      const code = delta > 0 ? "AUDIO_GAP" : "AUDIO_OVERLAP";
      const previous = largest.get(code);
      const occurrences = (previous?.occurrences ?? 0) + 1;
      if (!previous || Math.abs(delta) > Math.abs(previous.deltaSeconds)) {
        const from = frame(Math.min(expected,start));
        const to = Math.max(from + 1, Math.ceil(Math.max(expected,start) * fps - 1e-8));
        largest.set(code,issue(code,"error","audio:0",from,to,{occurrences,deltaSeconds:delta}));
      } else previous.occurrences = occurrences;
      expected = start;
    }
    function locate(index) {
      const within = Math.floor(index / audio.channels) - decoded;
      if (within >= 0 && within < count) return frame(start + within / rate);
    }
    firstFrame ??= locate(first);
    lastFrame ??= locate(last);
    expected += count / rate;
    decoded += count;
  }
  let pending = "";
  await execute("ffprobe", [...inputOptions, "-v","error","-select_streams","a:0",
    "-show_entries","frame=best_effort_timestamp,nb_samples","-of","compact=p=0",resolve(path)], chunk => {
    const lines = (pending + chunk.toString("utf8")).split("\n");
    pending = lines.pop();
    if (pending.length > 4096) { invalid = true; pending = ""; }
    for (const line of lines) block(line);
  });
  block(pending);
  if (invalid || !decoded || (last >= 0 && (firstFrame === undefined || lastFrame === undefined)))
    throw new Error("Cannot verify decoded audio timestamps.");
  return { issues:[...largest.values()], firstFrame, lastFrame };
}

// Analyze decoded, interleaved samples without downmixing channels or retaining the soundtrack.
export async function auditMedia(path, { expectedSha256 } = {}) {
  if (expectedSha256 !== undefined)
    return withVerifiedMedia(path, expectedSha256, undefined, async snapshot =>
      ({ ...await auditMedia(snapshot), sha256: expectedSha256 }));
  const inputOptions = ["-protocol_whitelist", "file", "-format_whitelist",
    "mov,matroska,webm,avi,mpegts,flv,ogg,mxf,mpeg"];
  const { streams } = JSON.parse(await execute("ffprobe", [
    ...inputOptions,
    "-v", "error", "-show_entries", "stream=codec_type,start_time,duration,avg_frame_rate,channels,sample_rate,time_base",
    "-of", "json", resolve(path),
  ]));
  const video = streams.find(s => s.codec_type === "video");
  const audio = streams.find(s => s.codec_type === "audio");
  const [num, den] = (video?.avg_frame_rate ?? "").split("/").map(Number);
  const fps = num / den;
  if (!video || !audio || !Number.isFinite(fps) || fps <= 0 ||
      !Number.isInteger(audio.channels) || !(audio.channels > 0) || !(Number(audio.sample_rate) > 0))
    throw new Error("Expected video and audio streams with known frame and sample rates.");
  const issues = [];
  const offset = Number(audio.start_time ?? 0) - Number(video.start_time ?? 0);
  const tail = offset + Number(audio.duration) - Number(video.duration);
  const known = Number.isFinite(tail);
  const durationFrames = Math.ceil(Number(video.duration) * fps);
  if (!known || !Number.isFinite(offset))
    throw new Error("Cannot verify stream boundaries without timing metadata.");
  if (Math.max(Math.abs(offset), Math.abs(tail)) > 1 / fps + 1e-6)
    issues.push(issue("AV_DRIFT", "error", "audio:0", 0, durationFrames, { startDeltaSeconds: offset, endDeltaSeconds: tail }));
  let pending = Buffer.alloc(0), samples = 0, peak = 0, clippedSamples = 0;
  let first = Infinity, last = -1;
  await execute("ffmpeg", ["-v", "error", "-nostdin", "-xerror", ...inputOptions, "-i", resolve(path), "-map", "0:a:0", "-f", "f32le", "-"], chunk => {
    const bytes = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    let i = 0;
    for (; i + 4 <= bytes.length; i += 4, samples++) {
      const amplitude = Math.abs(bytes.readFloatLE(i));
      peak = Math.max(peak, amplitude);
      if (amplitude >= 1) {
        clippedSamples++;
        first = Math.min(first, samples);
        last = samples;
      }
    }
    pending = bytes.subarray(i);
  });
  if (!samples || pending.length || !Number.isFinite(peak)) throw new Error("Invalid decoded audio.");
  const clock = await auditAudioClock(path,inputOptions,audio,video,fps,first,last);
  issues.push(...clock.issues);
  if (clippedSamples)
    issues.push(issue("AUDIO_CLIPPING", "review", "audio:0", clock.firstFrame,
      Math.max(clock.firstFrame,clock.lastFrame) + 1, { clippedSamples }));
  return { backend: "ffmpeg", fps, peak, clippedSamples, startDeltaSeconds: offset, endDeltaSeconds: tail,
    issues, passed: !issues.some(item => item.severity === "error") };
}
