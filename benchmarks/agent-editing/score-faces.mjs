import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

function rectangles(sample,index) {
  if (sample?.time!==index/4 || !Array.isArray(sample.faces) || sample.faces.length>64)
    throw Error("Expected complete ordered 4 Hz annotations.");
  for (const {x,y,width,height} of sample.faces) {
    if (![x,y,width,height].every(Number.isFinite) || x<0 || y<0 || width<=0 || height<=0 ||
        width>1 || height>1 || x+width>1.000001 || y+height>1.000001)
      throw Error("Expected normalized upright rectangles.");
  }
  return sample.faces;
}

function overlaps(a,b) {
  const width=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
  const height=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
  const area=width*height;
  return area/(a.width*a.height+b.width*b.height-area)>=0.5;
}

// Maximum cardinality matching at a fixed IoU threshold. A detection may
// cover several nearby faces but can contribute at most one true positive.
function matches(expected,detected) {
  const owners=new Map();
  function assign(face,visited) {
    for (const [j,box] of detected.entries()) {
      if (visited.has(j) || !overlaps(face,box)) continue;
      visited.add(j);
      if (!owners.has(j) || assign(owners.get(j),visited)) {
        owners.set(j,face);
        return true;
      }
    }
    return false;
  }
  for (const face of expected) assign(face,new Set());
  return owners.size;
}

export function scoreFaces(reference,samples) {
  if (!Array.isArray(reference) || !reference.length || reference.length>100000 ||
      !Array.isArray(samples) || reference.length!==samples.length)
    throw Error("Label every sample, including empty frames.");
  let expected=0,detected=0,matched=0,empty=0,emptyFramesWithDetections=0;
  for (const [i,row] of reference.entries()) {
    const truth=rectangles(row,i), boxes=rectangles(samples[i],i);
    expected+=truth.length;
    detected+=boxes.length;
    matched+=matches(truth,boxes);
    if (!truth.length) {
      empty++;
      if (boxes.length) emptyFramesWithDetections++;
    }
  }
  return {version:1,hz:4,iou:0.5,samples:samples.length,expected,detected,matched,
    missed:expected-matched,extra:detected-matched,empty,emptyFramesWithDetections,
    precision:detected ? matched/detected : null,recall:expected ? matched/expected : null};
}

async function digest(file) {
  const hash=createHash("sha256");
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}

export async function evaluateVision(file,reference) {
  if (reference.version!==1 || reference.sha256!==await digest(file))
    throw Error("Check reference version and recording digest.");
  const detector=fileURLToPath(new URL("../../packages/render/editor/detect-faces.swift",import.meta.url));
  const {stdout}=await promisify(execFile)("/usr/bin/swift",[detector,resolve(file),"4"],{maxBuffer:64*1024*1024});
  if (reference.sha256!==await digest(file)) throw Error("Recording changed during analysis.");
  return scoreFaces(reference.samples,JSON.parse(stdout));
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.length!==4) throw Error();
    const reference=JSON.parse(await readFile(process.argv[3],"utf8"));
    console.log(JSON.stringify(await evaluateVision(process.argv[2],reference),null,2));
  } catch {
    // Detector errors can contain private paths. Keep them out of shared logs.
    console.error("Vision scoring failed. Check macOS Swift, recording digest and complete 4 Hz labels.");
    process.exitCode=1;
  }
}
