// Independent expectations for interview-fixture.mjs only. Never run on partner media.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { renderEdit } from "../../packages/render/editor/index.mjs";
import { checksum } from "../../packages/render/editor/identity.mjs";

const dir = resolve(process.argv[2]);
const file = name => join(dir,name);
const read = async name => JSON.parse(await readFile(file(name),"utf8"));
const decode = (label,...args) => execFileSync("ffmpeg",["-nostdin","-v","error","-xerror","-i",
  file(label+".mp4"),...args,"-"],{maxBuffer:16*1024*1024});
const pcm = label => decode(label,"-ac","1","-ar","48000","-f","s16le");
const checks = [];
for (const [label,offset,count,origin] of [["clip1",0,96,0],["clip2",0,96,21600],["clip3",0,96,43104],["short",12,72,21600],["final",12,84,21600]]) {
  const rgb = decode(label,"-vf","crop=4:256:180:0,format=rgb24","-fps_mode","passthrough","-f","rawvideo");
  const audio = pcm(label);
  assert.equal(rgb.length,count*256*12);
  for (let n=0;n<count;n++) {
    const frame = offset+n;
    const pixel = y => (n*256+y)*12;
    const main = pixel(220);
    const side = frame < 48 ? 0 : 2;
    assert.ok(rgb[main+side]>190 && rgb[main+2-side]<55,label+" speaker "+frame);
    let code = 0;
    for (let i=0;i<16;i++) if (rgb[pixel(Math.round((i+0.5)*640/60))+1]>128) code |= 1<<i;
    assert.equal(code,origin+frame,label+" source frame "+frame);
    let peak = 0;
    for (let j=500;j<1500;j++) peak = Math.max(peak,Math.abs(audio.readInt16LE(2*(n*2000+j))));
    assert.ok(frame>=42 && frame<54 ? peak<100 : peak>1000,label+" pause "+frame+" peak "+peak);
  }
  checks.push({label,frames:count,firstFrame:origin+offset,lastFrame:origin+offset+count-1,speakerSwitch:48-offset,pauseFrames:12});
}
const evidence = await read("evidence.json");
assert.equal(evidence.duration,1800);
for (const [name,hash] of Object.entries(evidence.before)) assert.equal(await checksum(file(name)),hash);
const control = await read("final.json");
const correction=control.words.filter(w=>w.start===901);
assert.equal(correction.length,1);
assert.equal(correction[0].word,"Kai");
correction[0].word = "Kay";
await renderEdit(control,[file(control.source)],file(".scenes"),file("control.mp4"));
assert.ok(pcm("control").equals(pcm("final")));
const captions = label => decode(label,"-ss","0.625","-frames:v","1","-vf","crop=360:200:0:440,format=rgb24","-f","rawvideo");
const a = captions("control"), b = captions("final");
assert.equal(a.length,360*200*3);
assert.equal(a.length,b.length);
let changedPixels = 0;
for (let i=0;i<a.length;i+=3) if (Math.abs(a[i+1]-b[i+1])>60) changedPixels++;
assert.ok(changedPixels>40,"Expected visible caption correction");
console.log(JSON.stringify({fixture:"Generated 640x360 color regions and gated tone, supplied boxes, turns and words",
  durationSeconds:evidence.duration,output:"360x640 at 24 fps",checks,changedCaptionPixels:changedPixels,
  correctionAudioIdentical:true,originalArtifactsVerified:Object.keys(evidence.before).length,
  reviewIssues:evidence.rows.flatMap(r=>r.reviewIssues),humanReview:"pending"},null,2));
