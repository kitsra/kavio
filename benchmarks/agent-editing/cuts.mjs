import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

// Input is an edit decision list. Each tuple is [recording index, in frame, length].
export const tasks = [
  ["Keep the entire first take", [0,0,48]],
  ["Remove a six-frame slate", [1,6,42]],
  ["Drop the final nine frames", [2,0,39]],
  ["Isolate an interior phrase", [0,11,24]],
  ["Use the last half second", [1,36,12]],
  ["Join two full recordings", [0,0,48],[1,0,48]],
  ["Lead with the second speaker", [1,12,24],[0,6,24]],
  ["Cut a pause from one recording", [0,0,16],[0,29,19]],
  ["Loop a reaction", [2,8,16],[2,8,16]],
  ["Reorder two halves", [1,24,24],[1,0,24]],
  ["Return to the presenter after a cutaway", [0,0,18],[2,4,12],[0,30,18]],
  ["Insert a quote without overwriting", [0,0,24],[1,3,18],[0,24,24]],
  ["Play three synchronized takes in sequence", [0,0,16],[1,16,16],[2,32,16]],
  ["Roll the first join five frames later", [0,0,21],[1,21,11],[2,32,16]],
  ["Slip the middle recording", [0,0,16],[1,19,16],[2,32,16]],
  ["Slide the middle shot left", [0,0,13],[1,16,16],[2,29,19]],
  ["Build a reverse-order highlight reel", [2,31,17],[1,13,18],[0,0,13]],
  ["Alternate speakers on odd boundaries", [0,2,11],[1,12,13],[0,15,15],[1,27,17]],
  ["Cut two pauses from a monologue", [2,0,10],[2,14,9],[2,32,16]],
  ["Close with a reprise of the opener", [1,6,12],[0,0,17],[2,19,23],[1,6,12]],
].map(([prompt,...ranges], i) => ({ id: String(i + 11), prompt, ranges }));

export const ff = (...args) => execFileSync("ffmpeg", ["-nostdin","-v","error","-xerror",...args],
  { timeout: 90000, maxBuffer: 32 * 1024 * 1024, stdio: "pipe" });
export const fps = 24;
const tones = [480, 960, 1440];
const markers = Array.from({length:72}, (_, frame) => 1920 + 120*frame);

export function fixtures(dir, options) {
  for (const source of tones.keys()) recording(join(dir,source+".mp4"),source,2,options);
}

// The three-second host scenario uses only source zero and all eight stripes.
export function recording(file, source, seconds, {audioClock = false} = {}) {
  assert.ok(tones[source] && (seconds===2 || (source===0 && seconds===3)));
  const hz = tones[source];
  const stripes = Array.from({length:8}, (_, bit) =>
    `drawbox=x=${bit*40}:y=0:w=40:h=180:color=white:t=fill:enable='bitand(n+${64*source},${2**bit})'`);
  // Whole cycles per frame and per 25 ms measurement window at 48 kHz.
  const signal = audioClock
    ? `aevalsrc=0.1*sin(2*PI*${hz}*t)+0.07*sin(2*PI*(1920+120*floor(n/2000))*t):s=48000:d=${seconds}`
    : `sine=f=${hz}:r=48000:d=${seconds}`;
  ff("-f","lavfi","-i",`color=black:s=320x180:r=24:d=${seconds}`,"-f","lavfi","-i",
    signal,"-vf",stripes.join(","),"-c:v","libx264","-g","12",
    "-pix_fmt","yuv420p","-c:a","aac",file);
}

function checkTiming(frames, stream, rate) {
  const [num,den] = stream.time_base.split("/").map(Number);
  const tick = num/den;
  let position = 0;
  const decoded = frames.filter(f => f.media_type === stream.codec_type);
  assert.ok(decoded.length, "missing decoded "+stream.codec_type);
  for (const f of decoded) {
    const delta = f.best_effort_timestamp*tick - position/rate;
    assert.ok(Math.abs(delta) <= tick + 1e-9,
      `${stream.codec_type} timestamp at ${position} differs by ${delta} seconds`);
    position += stream.codec_type === "audio" ? f.nb_samples : 1;
  }
}

// Goertzel magnitude for one frequency in the central 25 ms of a picture.
function magnitude(pcm, frame, hz) {
  const coefficient = 2*Math.cos(2*Math.PI*hz/48000);
  let prev = 0, older = 0;
  for (let i=400; i<1600; i++) {
    const next = pcm.readInt16LE(2*(frame*2000+i)) + coefficient*prev - older;
    older = prev;
    prev = next;
  }
  return Math.sqrt(prev*prev + older*older - coefficient*prev*older)/1200;
}

export function verify(path, ranges, native = false, {audioClock = false} = {}) {
  const details = audioClock ? ["-show_frames","-show_entries",
    "stream:frame=media_type,best_effort_timestamp,nb_samples"] : [];
  const {streams,frames:decoded} = JSON.parse(execFileSync("ffprobe",
    ["-v","error","-show_streams",...details,"-of","json",path],{maxBuffer:8*1024*1024}));
  const video = streams.find(s => s.codec_type === "video");
  const audio = streams.find(s => s.codec_type === "audio");
  assert.ok(video?.pix_fmt === "yuv420p" || (native && video?.pix_fmt === "yuvj420p"), "unexpected pixel format "+video?.pix_fmt);
  assert.deepEqual([streams.length,video?.width,video?.height,video?.r_frame_rate,
    video?.codec_name,audio?.codec_name], [2,320,180,"24/1","h264","aac"]);
  if (audioClock) {
    checkTiming(decoded,video,fps);
    checkTiming(decoded,audio,Number(audio.sample_rate));
  }
  const frames = ff("-i",path,"-vf","scale=8:1:flags=area","-fps_mode","passthrough","-pix_fmt","gray","-f","rawvideo","-");
  const pcm = ff("-i",path,"-ac","1","-ar","48000","-f","s16le","-");
  const bins = ranges.some(([,start,length])=>start+length>48) ? markers : markers.slice(0,48);
  let frame = 0;
  for (const [source, start, length] of ranges) {
    for (let j = 0; j < length; j++, frame++) {
      const row = frames.subarray(frame*8,frame*8+8);
      const value = row.reduce((sum, v, bit) => sum + ((v > 127 ? 1 : 0) << bit), 0);
      assert.equal(value, source*64+start+j, "wrong picture at frame "+frame);
      const power = tones.map(hz => magnitude(pcm,frame,hz));
      assert.ok(power[source] > 200 && power[source] > 2*Math.max(...power.filter((_,i)=>i!==source)),
        "wrong or missing audio at frame "+frame);
      if (audioClock) {
        const clock = bins.map(hz => magnitude(pcm,frame,hz));
        const peak = Math.max(...clock);
        assert.ok(peak > 200, "missing audio marker at frame "+frame);
        assert.equal(clock.indexOf(peak),start+j,"wrong audio marker at frame "+frame);
      }
    }
  }
  assert.equal(frames.length,frame*8,"picture duration");
  assert.ok(Math.abs(pcm.length/2-frame*2000) <= 1024,"audio duration exceeds one AAC packet tolerance");
  return frame;
}
