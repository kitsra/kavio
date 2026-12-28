import { removeWords as cutWords } from "./word-cuts.mjs";
import { independentTracks, validateAudioClips } from "./audio-clips.mjs";
import { validateBrand } from "./brand.mjs";
import { framedLayers, validateFraming } from "./framing.mjs";
import { motionKit, motionLayers } from "./motion.mjs";
import { spawn } from "node:child_process";
import { validateComposition } from "@kitsra/kavio-schema";
import { captionCues, captionLayout, planCuts } from "./speech.mjs";

export async function execute(binary, args, onData) {
  const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
  let error = "",
    output = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    error = (error + chunk).slice(-4096);
  });
  if (!onData) child.stdout.setEncoding("utf8");
  child.stdout.on(
    "data",
    onData ??
      ((chunk) => {
        output += chunk;
      })
  );
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve(output) : reject(new Error(error || binary + " failed"))
    );
  });
}

// Do not let a disguised playlist or a remote protocol select another input.
export const restrictedInput = Object.freeze(["-protocol_whitelist", "file", "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm"]);

export async function probe(source, { allowAudioOnly = false, restricted = false } = {}) {
  const { streams, format } = JSON.parse(
    await execute("ffprobe", [
      "-v",
      "error",
      ...(restricted ? restrictedInput : []),
      "-show_entries",
      "stream=codec_type,width,height,start_time,duration,nb_frames:stream_side_data=rotation:format=duration",
      "-of",
      "json",
      source,
    ])
  );
  const video = streams.find((s) => s.codec_type === "video");
  const audio = streams.find((s) => s.codec_type === "audio");
  if (!video && audio && allowAudioOnly) return { audio: true, audioOffset: 0 };
  const duration = Number(video?.duration ?? format.duration);
  if (!video || !(duration > 0) || !Number.isFinite(duration))
    throw new Error("Expected a finite local video.");
  const rotated = video.side_data_list?.some((s) => Math.abs(s.rotation) === 90);
  return {
    duration,
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    audio: Boolean(audio),
    audioOffset: Number(audio?.start_time ?? 0) - Number(video.start_time ?? 0),
    audioDuration: Number(audio?.duration),
    frames: Number(video.nb_frames),
  };
}

// Stream mono PCM in 20 ms windows. Keep only the peak envelope, never the full recording.
export async function envelope(source, { restricted = false, duration } = {}) {
  const peaks = [];
  let peak = 0,
    count = 0,
    low;
  await execute(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      ...(restricted ? restrictedInput : []),
      "-i",
      source,
      ...(restricted ? ["-t", String(duration)] : []),
      "-map",
      "0:a:0",
      "-ac",
      "1",
      "-af",
      "aresample=8000:async=1:first_pts=0",
      "-f",
      "s16le",
      "-",
    ],
    (chunk) => {
      for (const byte of chunk) {
        if (low === undefined) {
          low = byte;
          continue;
        }
        peak = Math.max(peak, Math.abs(((byte << 24) >> 16) + low));
        low = undefined;
        if (++count === 160) {
          peaks.push(peak / 32768);
          peak = count = 0;
        }
      }
    }
  );
  if (count) peaks.push(peak / 32768);
  return peaks;
}

export function roughCut(words, duration, peaks, { minSilence, padding, removeWords, fps }) {
  if (removeWords?.length) {
    const scenes = roughCut(words,duration,peaks,{minSilence,padding,fps,removeWords:[]});
    const result = cutWords({words,duration,fps,scenes},removeWords,Infinity,true);
    return result.scenes.map(({start,end},i)=>({
      id:"scene-"+(minSilence && peaks.length ? String(i+1) : String(i+1).padStart(3,"0")),start,end
    }));
  }
  const cuts = planCuts(words, duration, { minSilence: Infinity, padding, removeWords });
  if (!minSilence || !peaks.length) return cuts.filter((s) => Math.round((s.end - s.start) * fps) > 0);
  // A quiet window overlapping a timed word is never a candidate for automatic removal.
  const loud = peaks.map((p) => p > 0.01);
  for (const word of words) loud.fill(true, Math.floor(word.start * 50), Math.ceil(word.end * 50));
  const gaps = [];
  for (let i = 0; i < loud.length; ) {
    if (loud[i]) {
      i++;
      continue;
    }
    const start = i;
    while (i < loud.length && !loud[i]) i++;
    if ((i - start) / 50 >= minSilence && i - start > 100 * padding) {
      gaps.push([start / 50 + (start ? padding : 0), i / 50 - (i < loud.length ? padding : 0)]);
    }
  }
  const scenes = [];
  function keep(start, end) {
    if ((end - start) * fps >= 1) scenes.push({ id: "scene-" + (scenes.length + 1), start, end });
  }
  let gap = 0;
  for (const cut of cuts) {
    let cursor = cut.start;
    while (gap < gaps.length && gaps[gap][1] <= cursor) gap++;
    for (let i = gap; i < gaps.length && gaps[i][0] < cut.end; i++) {
      keep(cursor, Math.min(gaps[i][0], cut.end));
      cursor = Math.max(cursor, gaps[i][1]);
    }
    keep(cursor, cut.end);
  }
  return scenes.length ? scenes : cuts;
}

export const sceneAudioFields = Object.freeze(["audioGain", "audioMuted", "audioPan", "audioEnvelope"]);

export function validateSceneAudio(scene, fps) {
  if (
    (scene.audioGain !== undefined &&
      (!Number.isFinite(scene.audioGain) || scene.audioGain < 0 || scene.audioGain > 1)) ||
    (scene.audioPan !== undefined &&
      (!Number.isFinite(scene.audioPan) || scene.audioPan < -1 || scene.audioPan > 1)) ||
    (scene.audioMuted !== undefined && typeof scene.audioMuted !== "boolean")
  )
    throw new Error("Invalid scene audio controls: " + scene.id);
  if (scene.audioEnvelope !== undefined) {
    const keys = scene.audioEnvelope;
    const durationFrames = Math.round((scene.end - scene.start) * fps);
    if (!Array.isArray(keys) || keys.length < 1 || keys.length > 64)
      throw new Error("Invalid scene audio envelope: " + scene.id);
    let previous = -1;
    for (const key of keys) {
      if (
        !key ||
        typeof key !== "object" ||
        Array.isArray(key) ||
        Object.keys(key).some((name) => name !== "frame" && name !== "value") ||
        !Number.isSafeInteger(key.frame) ||
        key.frame < 0 ||
        key.frame > durationFrames ||
        key.frame <= previous ||
        !Number.isFinite(key.value) ||
        key.value < 0 ||
        key.value > 1
      )
        throw new Error("Invalid scene audio envelope: " + scene.id);
      previous = key.frame;
    }
    return keys.length;
  }
  return 0;
}

export function validateProject(p) {
  if (
    ![1, 2].includes(p.version) ||
    !Number.isFinite(p.duration) ||
    p.duration <= 0 ||
    !Number.isInteger(p.fps) ||
    p.fps < 1 ||
    p.fps > 120 ||
    ![p.width, p.height].every((n) => Number.isInteger(n) && n > 0 && n <= 8192 && n % 2 === 0) ||
    !Array.isArray(p.words) ||
    !Array.isArray(p.scenes) ||
    !p.scenes.length
  )
    throw new Error("Invalid edit project, dimensions, fps or empty cut.");
  if (p.removedWordIndexes !== undefined && (!Array.isArray(p.removedWordIndexes) ||
      p.removedWordIndexes.some(i=>!Number.isSafeInteger(i) || i<0 || i>=p.words.length)))
    throw new Error("Invalid removed word index.");
  if (p.version === 1 && p.sources !== undefined) throw new Error("Version 1 has one source.");
  const sources = p.version === 1 ? [p] : p.sources;
  if (!Array.isArray(sources) || !sources.length) throw new Error("Missing edit sources.");
  let offset = 0;
  for (const item of sources) {
    if (
      typeof item.source !== "string" ||
      !item.source ||
      typeof item.audio !== "boolean" ||
      !Number.isFinite(item.duration) ||
      item.duration <= 0 ||
      (p.version === 2 && item.offset !== offset)
    )
      throw new Error("Invalid source or timeline offset.");
    offset += item.duration;
  }
  validateFraming(p, sources);
  if (p.brand !== undefined) validateBrand(p.brand);
  if (Math.abs(offset - p.duration) > 0.000001)
    throw new Error("Source durations disagree with project length.");
  const ids = new Set();
  let audioEnvelopeKeys = 0;
  for (const scene of p.scenes) {
    const index = p.version === 1 ? 0 : scene.sourceIndex;
    const item = sources[index];
    if (
      !Number.isInteger(index) ||
      !item ||
      (p.version === 1 && scene.sourceIndex !== undefined) ||
      scene.start < (item.offset ?? 0) ||
      scene.end > (item.offset ?? 0) + item.duration + 0.000001 ||
      !scene.id ||
      typeof scene.id !== "string" ||
      ids.has(scene.id) ||
      !Number.isFinite(scene.start) ||
      !Number.isFinite(scene.end) ||
      scene.start < 0 ||
      scene.end > p.duration + 0.001 ||
      Math.round((scene.end - scene.start) * p.fps) < 1
    )
      throw new Error("Duplicate ID or invalid scene range: " + scene.id);
    audioEnvelopeKeys += validateSceneAudio(scene, p.fps);
    if (scene.motion !== undefined) motionKit().validate(scene.motion);
    ids.add(scene.id);
  }
  validateAudioClips(p);
  if (audioEnvelopeKeys > 512) throw new Error("Too many scene audio envelope keys.");
  for (const w of p.words) {
    if (
      !Number.isFinite(w.start) ||
      !Number.isFinite(w.end) ||
      w.start < 0 ||
      w.end < w.start ||
      typeof w.word !== "string"
    )
      throw new Error("Invalid transcript word.");
  }
  if (p.markers !== undefined) {
    if (!Array.isArray(p.markers) || p.markers.length > 10_000)
      throw new Error("Invalid marker collection.");
    const markerIds = new Set();
    for (const marker of p.markers) {
      if (
        !marker ||
        typeof marker.id !== "string" ||
        !marker.id ||
        markerIds.has(marker.id) ||
        typeof marker.name !== "string" ||
        !marker.name.trim() ||
        marker.name.length > 120 ||
        !/^#[0-9a-f]{6}$/i.test(marker.color) ||
        !Number.isFinite(marker.start) ||
        marker.start < 0 ||
        marker.start > p.duration ||
        (marker.duration !== undefined &&
          (!Number.isFinite(marker.duration) || marker.duration <= 0 || marker.start + marker.duration > p.duration + 0.000001))
      )
        throw new Error("Invalid marker.");
      markerIds.add(marker.id);
    }
  }
}

export function composition(p, source, scenes = p.scenes, transcript = p.words) {
  const { width, height, fps } = p;
  const assets = {},
    layers = [],
    audio = [];
  // Assets identify files. Per-use source offsets belong on the layer and
  // audio track, so splitting or reordering a take never consumes more assets.
  const media = new Map();
  let durationFrames = 0;
  for (const [i, scene] of scenes.entries()) {
    const index = scene.sourceIndex ?? 0;
    const item = p.sources?.[index] ?? p;
    const path = Array.isArray(source) ? source[index] : source;
    if (!media.has(path)) media.set(path, media.size);
    const id = media.get(path);
    const timing = {
      startFrame: durationFrames,
      durationFrames: Math.round((scene.end - scene.start) * fps),
      offsetFrames: Math.round((scene.start - (item.offset ?? 0)) * fps),
    };
    assets["clip" + id] ??= { type: "video", src: path };
    layers.push(...framedLayers({ id: "video" + i, type: "video", asset: "clip" + id,
      fit: "contain", ...timing }, p.framing?.tracks[index]));
    if (item.audio) {
      assets["sound" + id] ??= { type: "audio", src: path };
      // These controls intentionally live on the edit scene rather than the
      // recording. A reordered or split take keeps its own reversible mix
      // decision, and the canonical document makes that decision cacheable.
      const gain = scene.audioMuted ? 0 : scene.audioGain ?? 1;
      audio.push({
        id: "audio" + i,
        role: "source",
        asset: "sound" + id,
        ...timing,
        ...(gain === 1 ? {} : { volume: gain }),
        ...(scene.audioEnvelope?.length ? { volumeEnvelope: scene.audioEnvelope } : {}),
        ...(scene.audioPan ? { pan: scene.audioPan } : {}),
      });
    }
    layers.push(...motionLayers(scene, p, durationFrames, i));
    durationFrames += timing.durationFrames;
  }
  for (const {track,asset} of independentTracks(p, Array.isArray(source) ? source : [source])) {
    assets[track.asset] = asset;
    audio.push(track);
  }
  const layout = captionLayout(p);
  const cues = p.captions === false ? [] : captionCues(transcript, scenes, fps, layout);
  if (cues.length)
    layers.push({
      id: "captions",
      type: "caption",
      startFrame: 0,
      durationFrames,
      z: 100,
      safeArea: "bottom",
      source: { kind: "inline", cues },
      style: {
        fontFamily: p.brand?.fontFamily ?? "sans-serif",
        fontWeight: 700,
        fontSize: layout.fontSize,
        align: "center",
        color: p.brand?.captionColor ?? "#ffffff",
        highlight: { mode: "word", color: p.brand?.highlightColor ?? "#ffda55" },
      },
    });
  const doc = {
    version: "0.1",
    composition: { width, height, fps, durationFrames },
    assets,
    layers,
    audio,
    ...(p.audioClips?.length && { audioMix: "sum" }),
    exports: [{ name: "cut", format: "mp4", width, height, fps }],
  };
  const result = validateComposition(doc);
  if (!result.ok) throw new Error(JSON.stringify(result.errors.slice(0, 3)));
  return doc;
}
