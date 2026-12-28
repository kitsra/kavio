// Recheck a retained benchmark after timing. Emit bounded frame-level evidence
// for every distinct decoded hash pair against the first measured export.
import {execFileSync} from "node:child_process";
import assert from "node:assert/strict";
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
const [directory,report] = process.argv.slice(2);
assert.ok(directory && report,"Supply a benchmark results directory and new report path.");
const root = resolve(directory);
const {rows} = JSON.parse(await readFile(join(root,"results.json"),"utf8"));
const measured = rows.filter(row=>!row.warmup);
assert.ok(measured.length>=3);
const includeWarmup = process.argv.includes("--include-warmup");
const selected = includeWarmup ? [...measured,...rows.filter(row=>row.warmup)] : measured;
const files = new Map();
for (const row of selected) {
  assert.match(row.outputName ?? "",/^video-\d+-(software|software-prefetch|videotoolbox)\.mp4$/,"Run with --retain-all or --retain-distinct.");
  assert.equal(row.decodedFrames,measured[0].decodedFrames);
  assert.match(row.decodedHash,/^SHA256=[a-f0-9]{64}$/);
  if (!files.has(row.decodedHash)) files.set(row.decodedHash,row.outputName);
}
const reference = measured[0];
const comparisons=[];
for (const [hash,file] of files) {
  if (hash === reference.decodedHash) continue;
  const stats=execFileSync(process.env.KAVIO_FFMPEG_PATH ?? "ffmpeg",[
    "-nostdin","-v","error","-i",join(root,file),"-i",join(root,reference.outputName),
    "-filter_complex","[0:v][1:v]psnr=stats_file=-[q]","-map","[q]","-f","null","-"
  ],{encoding:"utf8",maxBuffer:64*1024*1024});
  let frames=0, changed=0, first=null, last=null, worst=null, sumError=0;
  for (const match of stats.matchAll(/n:\s*(\d+).*?psnr_avg:(inf|[\d.]+)/g)) {
    const frame=Number(match[1])-1;
    assert.equal(frame,frames++);
    if (match[2]==="inf") continue;
    const db=Number(match[2]);
    changed++;
    sumError += 10 ** (-db/10);
    first ??= frame;
    last = frame;
    if (!worst || db<worst.psnrDb) worst={frame,psnrDb:db};
  }
  assert.equal(frames,reference.decodedFrames);
  assert.ok(changed>0,"Different hashes without a matching PSNR difference. Check retained files.");
  comparisons.push({file,hash,frames,changed,first,last,worst,approxPsnrDb:-10*Math.log10(sumError/frames)});
}
const results={reference:reference.outputName,referenceHash:reference.decodedHash,
  measured:measured.length,checked:selected.length,distinctHashes:files.size,comparisons};
await writeFile(resolve(report),JSON.stringify(results,null,2)+"\n",{flag:"wx"});
console.log(JSON.stringify(results));
