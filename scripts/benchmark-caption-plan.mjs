import { compileNativeScene } from "../packages/render/dist/index.js";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import assert from "node:assert/strict";
const fps = 60, seconds = 1800, durationFrames = fps * seconds;
const cues = Array.from({ length: seconds }, (_, i) => {
  const startFrame = i * fps;
  const words = ["Local", "cue", String(i)].map((text,j) => ({
    text, startFrame:startFrame+20*j, endFrame:startFrame+20*(j+1)
  }));
  return { startFrame, endFrame:startFrame+fps, text:words.map(w=>w.text).join(" "), words };
});
const doc = { version:"0.1", composition:{width:1920,height:1080,fps,durationFrames,background:"#000"}, assets:{},
  layers:[{id:"words",type:"caption",startFrame:0,durationFrames,size:{width:1600,height:120},position:{x:160,y:850},
    source:{kind:"inline",cues},style:{fontFamily:"Inter",fontSize:48,color:"#fff",highlight:{mode:"word",color:"#fd0"}}}],
  exports:[{name:"video",width:1920,height:1080,format:"mp4"}] };
const intrinsic = process.argv.includes("--intrinsic");
const gaps = intrinsic || process.argv.includes("--gaps");
if (gaps) {
  const layer = doc.layers[0];
  if (intrinsic) delete layer.size.height;
  else layer.size.height = 68;
  Object.assign(layer.style, {wrap:false, lineHeight:1.25, padding:4});
  for (const cue of cues) {
    cue.endFrame -= 5;
    cue.words.at(-1).endFrame = cue.endFrame;
  }
}
const rows = [];
for (let round=0; round<6; round++) {
  const start = performance.now();
  const scene = compileNativeScene(doc);
  const ms = performance.now()-start;
  const samples = scene.layers[0].content.captions;
  assert.equal(samples.length, gaps ? 7200 : 5400);
  if (intrinsic) {
    assert.equal(scene.layers[0].height,68);
    assert.ok(samples.every((sample,i)=>sample.boxHeight === (i%4 === 3 ? 8 : 68)));
  }
  const hash = createHash("sha256").update(JSON.stringify(scene)).digest("hex");
  if (round) assert.equal(hash, rows[0].hash);
  rows.push({ round, warmup:round===0, ms, hash });
}
const times = rows.slice(1).map(r=>r.ms).sort((a,b)=>a-b);
const median = times[2];
console.log(JSON.stringify({ cpu:cpus()[0].model, node:process.version, intrinsic, gaps, fps, seconds, durationFrames, cues:cues.length,
  median, mad:times.map(t=>Math.abs(t-median)).sort((a,b)=>a-b)[2], rows }, null, 2));
