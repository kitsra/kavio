import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const dir = process.argv[2];
await mkdir(dir, { mode: 0o700 });
const ff = (...args) => execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args], { cwd: dir });
// Two speaker regions and sixteen stripes encode absolute frame 0..43199.
const bars = Array.from({ length: 16 }, (_, i) =>
  `drawbox=x=0:y=${i*6}:w=iw:h=6:c=white:t=fill:enable='bitand(n,${2**i})'`);
ff("-f","lavfi","-i","color=red:s=640x360:r=24:d=1800","-f","lavfi","-i",
  "aevalsrc='if(between(mod(t,4),1.75,2.25),0,0.12*sin(2*PI*440*t))':s=48000:d=1800",
  "-vf",["drawbox=x=320:y=0:w=320:h=360:c=blue:t=fill", ...bars].join(","),
  "-c:v","libx264","-preset","ultrafast","-g","24","-c:a","aac","interview.mp4");
const clips = [0,900,1796].map((start,i)=>({ start, end:start+4, title:["Opening","Context","Closing"][i] }));
const words = clips.flatMap(({start:t}) => ["Here","is","Kay","speaking","again"].map((word,i)=>{
  const start = t + [0.1,0.6,1,2.25,3.55][i];
  return { word, start, end:start+0.35 };
}));
const samples = clips.flatMap(({start}) => Array.from({length:16},(_,i)=>({ time:start+i/4,
  faces:["host","guest"].map((speaker,j)=>({x:0.19+j/2,y:0.3,width:0.12,height:0.24,speaker})) })));
const turns = clips.flatMap(({start})=>["host","guest"].map((name,i)=>
  `SPEAKER interview 1 ${start+i*2} 2 <NA> <NA> ${name} <NA> <NA>`));
const brand = { fontFamily:"sans-serif", captionScale:1.2, captionColor:"#ffffff", highlightColor:"#00ff88",
  lowerColor:"#ffdddd", lowerBackground:"#221144" };
await writeFile(join(dir,"brief.json"),JSON.stringify({ media:"interview.mp4", words, rttm:turns.join("\n"),
  framing:{samples}, brand, clips, revision:{ start:900.5,end:903.5,index:7,word:"Kai" } },null,2));
