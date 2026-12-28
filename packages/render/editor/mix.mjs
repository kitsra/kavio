import { planAudioMix, renderFfmpegArgs } from "@kitsra/kavio-ffmpeg";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { inspectAudioLoudness } from "@kitsra/kavio-render";
import { execute } from "./project.mjs";

export function mixSettings(options = {}) {
  const { targetLufs, joinFadeMs = 0 } = options;
  if (targetLufs !== undefined && (!Number.isFinite(targetLufs) || targetLufs < -30 || targetLufs > -12))
    throw new RangeError("Choose a target between -30 and -12 LUFS.");
  if (!Number.isInteger(joinFadeMs) || joinFadeMs < 0 || joinFadeMs > 50)
    throw new RangeError("Choose a whole number of milliseconds from 0 to 50.");
  return targetLufs === undefined && !joinFadeMs ? undefined : { targetLufs, joinFadeMs };
}

// Only touch the renderer's private, freshly assembled 48 kHz stereo s16 WAV.
// A linear ramp on either side of a join leaves all source clocks unchanged.
async function softenJoins(path, keys, ms) {
  const file = await open(path, "r+");
  try {
    const header = Buffer.alloc(4096);
    const { bytesRead } = await file.read(header, 0, header.length, 0);
    let pos = 12;
    while (pos + 8 <= bytesRead && header.toString("ascii", pos, pos + 4) !== "data") {
      const size = header.readUInt32LE(pos + 4);
      pos += 8 + size + size % 2;
    }
    if (pos + 8 > bytesRead || header.toString("ascii", 0, 4) !== "RIFF" ||
        header.toString("ascii", 8, 12) !== "WAVE") throw new Error("Unexpected PCM header.");
    const lengths = keys.map(key => Math.round(key.seconds * 48000));
    if (lengths.reduce((a,b) => a+b, 0) * 4 !== header.readUInt32LE(pos + 4))
      throw new Error("Assembled audio does not match scene sample counts.");
    let boundary = pos + 8;
    for (let i = 1; i < lengths.length; i++) {
      boundary += lengths[i - 1] * 4;
      const n = Math.min(ms * 48, Math.floor(Math.min(lengths[i-1], lengths[i]) / 2));
      if (n < 2) continue;
      const start = boundary - 4 * n;
      const block = Buffer.alloc(n * 8);
      const read = await file.read(block, 0, block.length, start);
      if (read.bytesRead !== block.length) throw new Error("Truncated audio at join.");
      for (let f = 0; f < 2*n; f++) {
        const gain = (f < n ? n - 1 - f : f - n) / (n - 1);
        for (const index of [f * 4, f * 4 + 2])
          block.writeInt16LE(Math.round(block.readInt16LE(index) * gain), index);
      }
      const result = await file.write(block, 0, block.length, start);
      if (result.bytesWritten !== block.length) throw new Error("Incomplete audio join.");
    }
  } finally { await file.close(); }
}

export async function masterSoundtrack(lists, keys, stage, settings, overlay) {
  let pcm = join(lists, "mix.wav");
  await execute("ffmpeg", ["-nostdin", "-v", "error", "-f", "concat", "-safe", "0", "-i",
    join(lists, "audio.wav.txt"), "-map", "0:a", "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", pcm]);
  if (settings.joinFadeMs && keys.length > 1) await softenJoins(pcm, keys, settings.joinFadeMs);
  if (overlay) {
    // Smooth only the primary cut joins. Independent audio maintains its
    // own fade and source clock, even across a picture edit.
    const {tracks,fps} = overlay;
    const base = {track:{id:"program",asset:"program",role:"source",startFrame:0},
      asset:{type:"audio",src:pcm}};
    const args = renderFfmpegArgs(planAudioMix({tracks:[base, ...tracks],fps,mixMode:"sum",normalizeLoudness:false}));
    const input = ["-nostdin", "-v", "error", ...args, "-map", "[audio_mix]", "-ar", "48000", "-ac", "2"];
    if (settings.targetLufs === undefined) {
      await execute("ffmpeg", [...input, "-c:a", "aac", "-b:a", "192k", stage]);
      return;
    }
    pcm = join(lists,"program.wav");
    await execute("ffmpeg", [...input, "-c:a","pcm_f32le",pcm]);
  }
  let gain = 0;
  if (settings.targetLufs !== undefined) {
    const input = await inspectAudioLoudness(pcm);
    if (input.integratedLufs !== null && input.truePeakDbtp !== null)
      gain = Math.min(settings.targetLufs - input.integratedLufs, -2 - input.truePeakDbtp, 18);
  }
  await execute("ffmpeg", ["-nostdin", "-v", "error", "-i", pcm, "-map", "0:a", "-af",
    "volume=" + gain.toFixed(4) + "dB", "-c:a", "aac", "-b:a", "192k", stage]);
}

export async function measureMix(path, settings) {
  const { integratedLufs, truePeakDbtp, silent } = await inspectAudioLoudness(path);
  const targetMet = settings.targetLufs === undefined ? null :
    integratedLufs !== null && Math.abs(integratedLufs - settings.targetLufs) <= 1;
  return { ...settings, integratedLufs, truePeakDbtp, silent, targetMet,
    reviewRequired: targetMet === false || (truePeakDbtp !== null && truePeakDbtp > -1) };
}
