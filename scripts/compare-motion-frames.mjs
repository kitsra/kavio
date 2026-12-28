// Untimed control for differences found after encoding a motion benchmark.
// Read the saved composition and stream CPU pixels without retaining a movie.
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import assert from "node:assert/strict";
import {compileNativeScene,streamNativeFrames} from "../packages/render/dist/index.js";
import {fileSha256,fixtureDigest} from "./media-regression.mjs";

const [fixture,...binaries]=process.argv.slice(2);
assert.ok(fixture && binaries.length===2,"Supply a benchmark fixture JSON, baseline binary and candidate binary");
const doc=JSON.parse(await readFile(fixture,"utf8"));
const scene=compileNativeScene(doc);
const rows=[];
for(const path of binaries) {
  const binary=resolve(path);
  const sha256=await fileSha256(binary);
  const digest=createHash("sha256");
  let bytes=0;
  await streamNativeFrames({binary,scene,compositor:"cpu",onChunk:async chunk=>{
    bytes+=chunk.byteLength;
    digest.update(chunk);
  }});
  assert.equal(bytes,scene.frames*scene.width*scene.height*3);
  assert.equal(await fileSha256(binary),sha256,"Binary changed during control");
  rows.push({sha256,bytes,rgbSha256:digest.digest("hex")});
}
console.log(JSON.stringify({fixtureSha256:await fixtureDigest(doc),frames:scene.frames,rows},null,2));
assert.equal(rows[0].rgbSha256,rows[1].rgbSha256,"Native motion RGB output differs");
