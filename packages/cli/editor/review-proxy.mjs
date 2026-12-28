import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { lstat } from "node:fs/promises";
import { restrictedInput } from "./project.mjs";

const run = promisify(execFile);

async function metadata(file) {
  const {stdout}=await run("ffprobe",["-v","error",...restrictedInput,"-show_entries",
    "stream=codec_type,width,height,start_time,duration,sample_aspect_ratio:stream_side_data=rotation:format=duration",
    "-of","json",file],{timeout:15000,maxBuffer:256*1024});
  const {streams,format}=JSON.parse(stdout);
  const pictures=streams.filter(s=>s.codec_type==="video"), sound=streams.filter(s=>s.codec_type==="audio");
  if (pictures.length!==1 || sound.length>1) throw new Error("Proxy review requires one video and at most one audio track per file.");
  const [video]=pictures, [audio]=sound;
  const rotation=video.side_data_list?.find(s=>s.rotation!==undefined)?.rotation ?? 0;
  const duration=Number(video.duration ?? format.duration);
  const [num,den]=(video.sample_aspect_ratio ?? "1:1").split(":").map(Number);
  if (!(num>0 && den>0 && video.width>0 && video.height>0 && duration>0) ||
      !Number.isFinite(duration) || rotation%90!==0) throw new Error("Invalid proxy or source dimensions, orientation or duration.");
  const w=video.width*num/den,h=video.height;
  const audioOffset=Number(audio?.start_time??0)-Number(video.start_time??0);
  if (!Number.isFinite(audioOffset)) throw new Error("Unknown proxy or source audio offset.");
  return {duration,usesContainerDuration:video.duration===undefined,width:rotation%180?h:w,height:rotation%180?w:h,
    audio:Boolean(audio),audioOffset,audioDuration:Number(audio?.duration)};
}

// Compare presentation timestamps in display order. Reading packet metadata
// avoids decoding the source and still detects VFR drift and missing pictures.
async function pictureClock(file) {
  const { stdout } = await run("ffprobe", ["-v","error", ...restrictedInput, "-select_streams","v:0",
    "-show_entries","packet=pts_time", "-of","default=nw=1:nk=1", file],
    { timeout:120000, maxBuffer:16 * 1024 * 1024 });
  const lines=stdout.trim().split(/\r?\n/);
  if (!lines[0] || lines.length > 1_000_000) throw new Error("Proxy validation needs 1 to 1,000,000 video packets.");
  const times=Float64Array.from(lines, Number).sort();
  if (!Number.isFinite(times[0]) || !Number.isFinite(times.at(-1)))
    throw new Error("Cannot verify proxy presentation timestamps.");
  return times;
}

export async function reviewProxies(specs, sources, fps) {
  const replacements = new Map();
  for (const spec of specs) {
    const match=/^(0|[1-9]\d*)=(.+)$/.exec(spec);
    if (!match || Number(match[1]) >= sources.length) throw new Error("Expected --proxy index=file for a zero-based source index.");
    const index=Number(match[1]);
    if (replacements.has(index)) throw new Error("Duplicate proxy for source "+index+".");
    replacements.set(index,resolve(match[2]));
  }
  for (const [index,file] of replacements) {
    const source=sources[index];
    const before=await lstat(file);
    if (!before.isFile() || !/\.(mp4|webm|mov|m4v)$/i.test(file)) throw new Error("Choose a regular local video proxy.");
    const original=await metadata(source);
    const proxy=await metadata(file);
    const tolerance=Math.max(0.010,0.5/fps);
    // WebM commonly exposes only the container end, including audio codec
    // padding. The stricter per-picture check below still applies.
    const containerClock=original.usesContainerDuration || proxy.usesContainerDuration;
    const durationTolerance=containerClock && original.audio ? Math.max(tolerance,0.05) : tolerance;
    if (Math.abs(original.duration-proxy.duration)>durationTolerance)
      throw new Error("Proxy duration differs from source "+index+".");
    if (original.audio!==proxy.audio || Math.abs(original.audioOffset-proxy.audioOffset)>tolerance ||
        Math.abs(original.audioDuration-proxy.audioDuration)>0.05)
      throw new Error("Proxy audio or audio offset differs from source "+index+".");
    // Encoder rounding to even dimensions can shift either edge by two pixels.
    if (proxy.width>original.width || proxy.height>original.height ||
        Math.abs(proxy.width*original.height-proxy.height*original.width)>2*Math.max(original.width,original.height))
      throw new Error("Proxy aspect ratio or size does not match source "+index+".");
    const a=await pictureClock(source), b=await pictureClock(file);
    if (a.length!==b.length || a.some((time,i)=>Math.abs(time-b[i])>0.010))
      throw new Error("Proxy frame count or presentation clock differs from source "+index+".");
    const after=await lstat(file);
    if (before.dev!==after.dev || before.ino!==after.ino || before.size!==after.size || before.mtimeMs!==after.mtimeMs)
      throw new Error("Proxy changed during validation.");
    replacements.set(index,{file,dev:after.dev,ino:after.ino});
  }
  return replacements;
}
