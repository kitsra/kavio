import { createHash } from "node:crypto";
import { link, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { editIdentity } from "./identity.mjs";
import { execute, probe, restrictedInput } from "./project.mjs";

const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const version = 1;

export function speakerTurns(rows, duration) {
  if (!Array.isArray(rows) || rows.length > 100000) throw new Error("Invalid speaker turn collection.");
  return rows.map(({ start, end, speaker }) => {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= end ||
        end > duration + 1e-6 || typeof speaker !== "string" || !speaker.trim() || speaker.length > 128)
      throw new Error("Invalid speaker label or turn outside recording.");
    return { start, end, speaker };
  }).sort((a, b) => a.start - b.start || a.end - b.end);
}

// One RTTM recording per adapter. Allow overlap and preserve every speaker.
export function rttmProvider(text) {
  const turns = [];
  let recording;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trimStart().startsWith(";;")) continue;
    const fields = line.trim().split(/\s+/);
    const [kind, id, , begin, length, , , speaker] = fields;
    if (kind !== "SPEAKER" || fields.length !== 10 || speaker === "<NA>" ||
        (recording && recording !== id)) throw new Error("Expected SPEAKER rows for a single RTTM recording.");
    recording = id;
    turns.push({ start: Number(begin), end: Number(begin) + Number(length), speaker });
  }
  return { id: "rttm", version: "1-" + digest(turns), diarize: () => turns };
}

async function shots(path, threshold, restricted) {
  // Retain original presentation timestamps, including variable frame intervals.
  const filter = "setpts=PTS-STARTPTS,settb=AVTB,scale=160:-2,select='gt(scene," + threshold +
    ")',metadata=mode=print:key=lavfi.scene_score:file=-";
  const output = await execute("ffmpeg", ["-nostdin", "-v", "error", ...(restricted ? restrictedInput : []), "-i", path, "-map", "0:v:0",
    "-vf", filter, "-an", "-f", "null", "-"]);
  const rows = [...output.matchAll(/pts:\s*(\d+)\s+pts_time:\S+\s+lavfi.scene_score=(\S+)/g)];
  if (rows.length !== (output.match(/pts_time:/g) ?? []).length) throw new Error("Invalid scene metadata.");
  return rows.map(([, time, score]) => ({ time: Number(time) / 1e6, score: Number(score) }));
}

export async function cached(dir, key, build) {
  const file = join(dir, key + ".json");
  async function read() {
    if (!(await lstat(file)).isFile()) throw new Error("Unsafe analysis cache entry.");
    const entry = JSON.parse(await readFile(file, "utf8"));
    if (entry.key !== key || digest(entry.data) !== entry.digest) throw new Error("Corrupt analysis cache entry.");
    return { data: entry.data, reused: true };
  }
  try { return await read(); } catch (error) { if (error.code !== "ENOENT") throw error; }
  const data = await build();
  const temp = await mkdtemp(join(dir, ".pending-"));
  try {
    const candidate = join(temp, "entry");
    await writeFile(candidate, JSON.stringify({ key, data, digest: digest(data) }), { mode: 0o600 });
    try { await link(candidate, file); } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return await read();
    }
    return { data, reused: false };
  } finally { await rm(temp, { recursive: true, force: true }); }
}

export async function analyzeEdit(project, paths, cache, { threshold = 0.3, providers = [], restricted = false } = {}) {
  if (!Number.isFinite(threshold) || threshold <= 0 || threshold >= 1)
    throw new Error("Choose a shot threshold between zero and one.");
  project = structuredClone(project);
  paths = [...paths];
  const sources = project.sources ?? [project];
  if (providers.length && providers.length !== sources.length) throw new Error("Provide one adapter per source.");
  const { revision, assets } = await editIdentity(project, paths);
  await mkdir(cache, { recursive: true, mode: 0o700 });
  if (!(await lstat(cache)).isDirectory()) throw new Error("Expected a private analysis cache directory.");
  const ffmpeg = (await execute("ffmpeg", ["-version"])).split("\n")[0];
  const recordings = [];
  for (const { sha256, sourceIndex } of assets) {
    const path = paths[sourceIndex];
    const { duration } = sources[sourceIndex];
    const provider = providers[sourceIndex];
    const verified = restricted ? await probe(path, { restricted: true }) : undefined;
    if (verified && (Math.abs(verified.duration - duration) > 0.05 || verified.width * verified.height > 3840 * 2160))
      throw new Error("Recording outside analysis bounds.");
    const key = digest([version, sha256, "shots-us", ffmpeg, threshold]);
    const scene = await cached(cache, key, async () => {
      const info = verified ?? await probe(path);
      return { duration: info.duration, cuts: await shots(path, threshold, restricted) };
    });
    if (Math.abs(scene.data.duration - duration) > 0.05) throw new Error("Project duration differs from recording.");
    const cuts = scene.data.cuts.map(({ time, score }, i, all) => {
      if (!(time > (all[i-1]?.time ?? 0) && time < duration && score >= 0 && score <= 1))
        throw new Error("Invalid shot boundary.");
      return { time, score };
    });
    let speakers = null;
    if (provider) {
      const { id, version: model } = provider;
      if (![id, model].every(s => typeof s === "string" && s.trim() && s.length <= 256))
        throw new Error("Expected provider ID and model version.");
      const result = await cached(cache, digest([version, sha256, "speakers", id, model, id === "isolated-channels" ? ffmpeg : null]), async () =>
        speakerTurns(await provider.diarize({ path, sha256, duration }), duration));
      speakers = { id, version: model, reused: result.reused, turns: speakerTurns(result.data, duration) };
    }
    recordings.push({ sourceIndex, sha256, duration, cuts, reused: scene.reused, speakers });
  }
  return { version, revision, threshold, recordings };
}

// For isolated microphones only. A shared mix needs an actual diarization model.
export function channelProvider(labels, { thresholdDb = -40, bridgeMs = 120, restricted = false } = {}) {
  if (!Array.isArray(labels) || !labels.length || labels.length > 16 ||
      labels.some(label => typeof label !== "string" || !label.trim() || label.length > 128) ||
      new Set(labels).size !== labels.length || !Number.isFinite(thresholdDb) || thresholdDb >= 0 ||
      thresholdDb < -90 || !Number.isSafeInteger(bridgeMs) || bridgeMs < 0 || bridgeMs > 2000)
    throw new Error("Provide distinct channel labels, a negative dBFS threshold and a valid gap.");
  labels = [...labels];
  return { id: "isolated-channels", version: "1-" + digest([labels, thresholdDb, bridgeMs]),
    async diarize({ path, duration }) {
      const { streams } = JSON.parse(await execute("ffprobe", ["-v", "error", ...(restricted ? restrictedInput : []), "-show_entries",
        "stream=codec_type,channels,start_time", "-of", "json", path]));
      const audio = streams.find(s => s.codec_type === "audio");
      const video = streams.find(s => s.codec_type === "video");
      if (audio?.channels !== labels.length) throw new Error("Match labels to the first audio stream's channel count.");
      const offset = Number(audio.start_time ?? 0) - Number(video?.start_time ?? 0);
      const channels = labels.length, bytes = 2 * channels;
      const rate = 16000, samples = 320;
      const threshold = 32768 ** 2 * 10 ** (thresholdDb / 10);
      let pending = Buffer.alloc(0), cursor = 0;
      const tracks = labels.map(() => []);
      function consume(data, pos, count) {
        const start = Math.max(0, offset + cursor / rate);
        cursor += count;
        const end = Math.min(duration, offset + cursor / rate);
        if (end <= start) return;
        for (let c = 0; c < channels; c++) {
          let sum = 0;
          for (let i = 0; i < count; i++) sum += data.readInt16LE(pos + bytes * i + 2 * c) ** 2;
          if (sum / count < threshold) continue;
          const previous = tracks[c].at(-1);
          if (previous && start - previous.end <= bridgeMs / 1000 + 1e-6) previous.end = end;
          else tracks[c].push({ speaker: labels[c], start, end });
        }
      }
      await execute("ffmpeg", ["-nostdin", "-v", "error", ...(restricted ? restrictedInput : []), "-i", path, "-map", "0:a:0", "-ar",
        String(rate), "-f", "s16le", "-"], chunk => {
        const data = pending.length ? Buffer.concat([pending, chunk]) : chunk;
        let pos = 0;
        for (; pos + bytes * samples <= data.length; pos += bytes * samples) consume(data, pos, samples);
        pending = data.subarray(pos);
      });
      if (pending.length % bytes) throw new Error("Truncated channel audio.");
      if (pending.length) consume(pending, 0, pending.length / bytes);
      return tracks.flat();
    } };
}
