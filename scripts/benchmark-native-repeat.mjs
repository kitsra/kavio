// Verify the CPU renderer before encoding. The input is a resolved local
// benchmark fixture. This stores only the checksum, never a raw frame dump.
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {cpus} from "node:os";
import {compileNativeScene,streamNativeFrames} from "../packages/render/dist/index.js";
import {validateComposition} from "../packages/schema/dist/index.js";

const [file,output,decoder="software"] = process.argv.slice(2);
assert.ok(file && output && ["software","software-prefetch"].includes(decoder),
  "Expected composition.json, new report path and optional software or software-prefetch.");
const document=JSON.parse(await readFile(resolve(file),"utf8"));
const validation=validateComposition(document);
assert.ok(validation.ok,JSON.stringify(validation.errors));
assert.equal(document.exports.length,1,"Use a resolved fixture with a single export.");
const scene=compileNativeScene(document);
const rows=[];
for(let round=0;round<=3;round++) {
  const hash=createHash("sha256");
  let bytes=0;
  const start=performance.now();
  const result=await streamNativeFrames({scene,decoder,compositor:"cpu",
    timeoutMs:Math.max(120000,scene.frames*200),
    onChunk:async chunk=>{bytes+=chunk.length;hash.update(chunk);}});
  const seconds=(performance.now()-start)/1000;
  assert.equal(bytes,scene.width*scene.height*3*scene.frames);
  const row={round,warmup:round===0,seconds,bytes,sha256:hash.digest("hex"),decoder:result.native.videoDecoder};
  console.log(JSON.stringify(row));
  rows.push(row);
}
const times=rows.slice(1).map(r=>r.seconds).sort((a,b)=>a-b);
const summary={cpu:cpus()[0].model,frames:scene.frames,width:scene.width,height:scene.height,
  medianSeconds:times[1],madSeconds:times.map(t=>Math.abs(t-times[1])).sort((a,b)=>a-b)[1],
  identical:new Set(rows.map(r=>r.sha256)).size===1};
await writeFile(resolve(output),JSON.stringify({summary,rows},null,2)+"\n",{flag:"wx"});
assert.ok(summary.identical,"Raw RGB frames differed between renders.");
