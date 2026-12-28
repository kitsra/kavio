// A small, long local input for the pilot path. Distinct picture and tone
// levels across thirds expose seeking to the wrong part of the recording.
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const dir=process.argv[2];
await mkdir(dir,{mode:0o700});
const ff=(...args)=>execFileSync("ffmpeg",["-nostdin","-v","error","-xerror",...args],
  {cwd:dir,timeout:180000});
const segments=[];
for (let i=0;i<3;i++) {
  const name="part"+i+".mp4";
  ff("-f","lavfi","-i","nullsrc=s=32x18:r=25:d=2,geq=lum='"+(24+i*68)+"+mod(N,25)*2':cb=128:cr=128",
    "-vf","scale=1920:1080:flags=neighbor","-c:v","libx264","-preset","veryfast","-g","25",
    "-bf","0","-qp","12",name);
  for(let n=0;n<300;n++) segments.push("file "+name);
}
await writeFile(join(dir,"segments.txt"),segments.join("\n")+"\n");
ff("-f","concat","-safe","1","-i","segments.txt","-f","lavfi","-i",
  "aevalsrc=0.1*sin(2*PI*(400+100*floor(t/600))*t)*lt(mod(t\\,0.5)\\,0.3)|0.1*sin(2*PI*750*t)*gte(mod(t\\,0.5)\\,0.3):s=48000:d=1800",
  "-map","0:v:0","-map","1:a:0","-c:v","copy","-c:a","aac","-b:a","160k","pilot.mp4");
