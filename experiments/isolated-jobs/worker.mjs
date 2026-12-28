// Runs inside the disposable Linux container. No caller-supplied filenames.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { renderEdit } from "@kitsra/kavio-render/editor";
import { probe } from "@kitsra/kavio-render/editor/project";

const source = resolve("input.mp4");
const info = await probe(source,{restricted:true});
if (info.duration > 600 || info.width*info.height > 3840*2160) throw Error("Input outside pilot bounds");
if (!Number.isSafeInteger(info.frames) || info.frames < 1 || info.frames > 14400 ||
    info.frames!==Math.round(info.duration*24)) throw Error("Expected a 24 fps MP4 recording");
// Bound probing inside the guest. Sorting by presentation time accommodates
// decode-order B-frames. Nominal and average rates can both hide local slips.
const {streams:[video],packets} = JSON.parse(execFileSync("ffprobe",[
  "-v","error","-protocol_whitelist","file","-format_whitelist","mov,mp4,m4a,3gp,3g2,mj2",
  "-select_streams","v:0","-show_entries",
  "stream=r_frame_rate,avg_frame_rate,time_base,start_pts,duration_ts:packet=pts","-of","json",source
],{maxBuffer:2*1024*1024,timeout:15000}));
if (video?.r_frame_rate!=="24/1" || video.avg_frame_rate!=="24/1" ||
    packets?.length!==info.frames || !Number.isSafeInteger(video.start_pts))
  throw Error("Expected one packet per frame of a 24 fps MP4 recording");
const [num,den]=video.time_base.split("/").map(Number);
const tick=num*24;
if (!Number.isSafeInteger(tick) || !Number.isSafeInteger(den) || tick<=0 || den<tick)
  throw Error("Invalid MP4 time base");
function atFrame(offset,index) {
  // Permit at most half a clock tick for MP4 timescale rounding.
  const actual=offset*tick, expected=index*den;
  return Number.isSafeInteger(offset) && Number.isSafeInteger(actual) &&
    Number.isSafeInteger(expected) && Math.abs(actual-expected)<=tick/2;
}
const times=packets.map(p=>p.pts).sort((a,b)=>a-b);
if (!atFrame(video.duration_ts,info.frames) || times.some((pts,i)=>
    !Number.isSafeInteger(pts) || (i>0 && pts<=times[i-1]) || !atFrame(pts-video.start_pts,i)))
  throw Error("Expected constant 24 fps presentation timestamps");
const ranges = JSON.parse(await readFile("cuts.json","utf8"));
if (ranges.some(([start,length])=>start+length>info.frames)) throw Error("Cut exceeds recording");
const project = {version:1,width:320,height:180,fps:24,source,duration:info.duration,audio:info.audio,
  words:[],captions:false,scenes:ranges.map(([start,length],i)=>({
    id:"cut-"+i,start:start/24,end:(start+length)/24,
  }))};
const output = resolve("result.mp4");
await renderEdit(project,[source],resolve("scratch"),output,false,false);
process.stdout.write(await readFile(output));
